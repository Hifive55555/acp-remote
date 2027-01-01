// Automatic local Harness bootstrap:
// - the market entry's detection metadata is preserved;
// - a locally installed Harness CLI installs the matching official plugin;
// - a missing ACP adapter is installed through harness.install automatically.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { Controller } from "../electron/lib/controller.mjs";
import {
  autoInstallAttemptKey,
  extractHarnessVersion,
  findLocalCommands,
  harnessSetupComponentNeedsUpdate,
  harnessSetupComponentStatus,
  planHarnessAutoInstall,
  selectDetectedMarketPlugins,
} from "../electron/lib/harness-auto-setup.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

function writeOctal(buffer, offset, length, value) {
  buffer.write(value.toString(8).padStart(length - 1, "0").slice(-(length - 1)), offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  Buffer.from(name, "utf8").copy(header, 0);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write("ustar", 257, 5, "ascii");
  header[262] = 0;
  header.write("00", 263, 2, "ascii");
  header.write("root", 265, 4, "ascii");
  header.write("root", 297, 4, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function tarGz(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    chunks.push(tarHeader(name, data.length), data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function writeMarketPackage(marketDir, manifest, source) {
  const files = {
    "plugin.json": JSON.stringify({ ...manifest, main: "index.mjs" }, null, 2),
    "index.mjs": source,
  };
  const data = tarGz(files);
  const packagesDir = join(marketDir, "packages");
  mkdirSync(packagesDir, { recursive: true });
  const fileName = `${manifest.id}-${manifest.version}.tar.gz`;
  writeFileSync(join(packagesDir, fileName), data);
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description || "",
    apiVersion: manifest.apiVersion,
    main: "index.mjs",
    permissions: manifest.permissions || [],
    detection: manifest.detection,
    publisher: { id: "test", name: "Test Publisher" },
    download: {
      url: `packages/${fileName}`,
      sha256: createHash("sha256").update(data).digest("hex"),
      size: data.length,
    },
  };
}

function writeMarketIndex(marketDir, entries) {
  writeFileSync(
    join(marketDir, "index.json"),
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), plugins: entries }, null, 2),
  );
}

async function startMarketServer(marketDir, t) {
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const target = join(marketDir, decodeURIComponent(url.pathname).replace(/^\/+/, ""));
    if (!target.startsWith(marketDir) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": target.endsWith(".json") ? "application/json" : "application/octet-stream",
    });
    res.end(readFileSync(target));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}/index.json`;
}

function isolateEnv(t, { home, path } = {}) {
  const isolatedHome = home || mkdtempSync(join(tmpdir(), "acp-remote-auto-setup-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousPath = process.env.PATH;
  process.env.HOME = isolatedHome;
  process.env.USERPROFILE = isolatedHome;
  if (path !== undefined) process.env.PATH = path;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });
  return isolatedHome;
}

function writeExecutable(file, source) {
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

async function waitForSignal(promise, message, timeoutMs = 15000) {
  let timer;
  try {
    await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function writeFakeNpm(
  binDir,
  logPath,
  installedVersion = "codex-acp 1.2.3",
  delayMs = 0,
  gatePath = null,
) {
  return writeExecutable(
    join(binDir, "npm"),
    [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      "const args = process.argv.slice(2);",
      'const prefixIndex = args.indexOf("--prefix");',
      "if (prefixIndex < 0 || !args[prefixIndex + 1]) process.exit(2);",
      "const prefix = args[prefixIndex + 1];",
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(args) + "\\n");`,
      'const packages = args.filter((arg, index) => index !== prefixIndex && index !== prefixIndex + 1 && arg !== "install" && !arg.startsWith("--"));',
      'if (packages.some((spec) => spec.includes("fail-package"))) { console.error("fake npm failure: fail-package"); process.exit(1); }',
      'const delayMs = ' + JSON.stringify(delayMs) + ';',
      "const sleepCell = new Int32Array(new SharedArrayBuffer(4));",
      "const sleep = (ms) => Atomics.wait(sleepCell, 0, 0, ms);",
      "if (delayMs > 0) sleep(delayMs);",
      ...(gatePath
        ? [
            `const gatePath = ${JSON.stringify(gatePath)};`,
            "const gateDeadline = Date.now() + 15000;",
            "while (!fs.existsSync(gatePath) && Date.now() < gateDeadline) sleep(10);",
          ]
        : []),
      'const bin = path.join(prefix, "node_modules", ".bin");',
      "fs.mkdirSync(bin, { recursive: true });",
      "for (const spec of packages) {",
      "  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@');",
      "  const name = at === -1 ? spec : spec.slice(0, at);",
      "  const command = name.split('/').pop();",
      `  const version = ${JSON.stringify(installedVersion)};`,
      `  fs.writeFileSync(path.join(bin, command), ["#!${process.execPath}", 'if (process.argv.includes("--version")) { console.log(' + JSON.stringify(version) + '); process.exit(0); }', 'process.exit(0);', ''].join("\\n"), { mode: 0o755 });`,
      "}",
      'fs.writeFileSync(path.join(prefix, "installed.json"), JSON.stringify(args, null, 2));',
      "",
    ].join("\n"),
  );
}

const CODEX_PLUGIN_ID = "official.harness-codex";
const CODEX_MANIFEST = {
  id: CODEX_PLUGIN_ID,
  name: "Codex ACP",
  version: "0.2.0",
  description: "Codex ACP official Harness plugin",
  apiVersion: 1,
  engines: { acpRemote: ">=0.1.0-beta.2" },
  permissions: [],
  detection: { commands: ["codex-acp", "codex"], autoInstall: true },
};

const CODEX_PLUGIN_SOURCE = `
export default function activate(ctx) {
  ctx.harnesses.register({
    id: "codex",
    kind: "codex",
    name: "Codex ACP",
    command: "codex-acp",
    args: [],
    versionArgs: ["--version"],
    setup: {
      docs: "https://example.com/codex-acp",
      install: [
        {
          id: "codex-acp",
          label: "Codex ACP adapter",
          required: true,
          packages: ["@agentclientprotocol/codex-acp"],
        },
      ],
    },
  });
}
`;

const CODEX_PLUGIN_SOURCE_MIN_VERSION = CODEX_PLUGIN_SOURCE.replace(
  "          required: true,",
  '          required: true,\n          minVersion: "2.17.0",',
);

test("Harness auto-setup helpers: scan commands, select plugins, plan ACP installs", async () => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-auto-helper-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  writeExecutable(join(binDir, "codex"), "#!/bin/sh\nexit 0\n");
  const found = await findLocalCommands(["codex", "missing"], {
    env: { PATH: binDir },
    shellFallback: false,
  });
  assert.deepEqual(found.map((item) => item.command), ["codex"]);
  const entries = [
    {
      id: CODEX_PLUGIN_ID,
      detection: { commands: ["codex-acp", "codex"], autoInstall: true },
      compatible: true,
      installed: false,
    },
    {
      id: "official.harness-dsh",
      detection: { commands: ["dsh"], autoInstall: true },
      compatible: true,
      installed: false,
    },
  ];
  const detected = selectDetectedMarketPlugins(entries, found);
  assert.deepEqual(detected.map((entry) => entry.id), [CODEX_PLUGIN_ID]);

  const context = {
    plugin: { id: CODEX_PLUGIN_ID, version: "0.2.0", status: "active" },
    harnesses: [
      {
        id: "codex",
        setup: {
          install: [
            {
              id: "codex-acp",
              label: "Codex ACP adapter",
              required: true,
              packages: ["@agentclientprotocol/codex-acp"],
            },
          ],
        },
      },
    ],
  };
  assert.deepEqual(
    planHarnessAutoInstall(context, [{ id: "codex", pluginId: CODEX_PLUGIN_ID, available: false }]),
    [
      {
        harnessId: "codex",
        componentId: "codex-acp",
        label: "Codex ACP adapter",
        packages: ["@agentclientprotocol/codex-acp"],
      },
    ],
  );
  assert.deepEqual(
    planHarnessAutoInstall(context, [{ id: "codex", pluginId: CODEX_PLUGIN_ID, available: true }]),
    [],
  );
  // Adapter harnesses always run under Host Node; when they declare setup
  // packages, a missing version probe means the external CLI is not installed.
  const adapterContext = {
    plugin: { id: "test.adapter-setup", version: "1.0.0", status: "active" },
    harnesses: [
      {
        id: "adapter-harness",
        adapter: { entry: "adapter.mjs" },
        setup: {
          install: [
            {
              id: "cli",
              label: "Demo CLI",
              required: true,
              packages: ["@deepseek-ai/dsh"],
            },
          ],
        },
      },
    ],
  };
  assert.deepEqual(
    planHarnessAutoInstall(adapterContext, [
      { id: "adapter-harness", pluginId: "test.adapter-setup", available: true, version: null },
    ]),
    [
      {
        harnessId: "adapter-harness",
        componentId: "cli",
        label: "Demo CLI",
        packages: ["@deepseek-ai/dsh"],
      },
    ],
  );
  assert.deepEqual(
    planHarnessAutoInstall(adapterContext, [
      { id: "adapter-harness", pluginId: "test.adapter-setup", available: true, version: "0.4.0" },
    ]),
    [],
  );
  assert.equal(extractHarnessVersion("codex-acp 2.17.0"), "2.17.0");
  assert.equal(extractHarnessVersion("0.16.0"), "0.16.0");
  assert.equal(extractHarnessVersion("not a version"), null);
  const minVersionComponent = {
    id: "codex-acp",
    label: "Codex ACP adapter",
    required: true,
    minVersion: "2.17.0",
    packages: ["@agentclientprotocol/codex-acp"],
  };
  assert.deepEqual(
    harnessSetupComponentStatus(minVersionComponent, { version: "codex-acp 0.16.0" }),
    { installedVersion: "0.16.0", requirement: ">=2.17.0", versioned: true, satisfied: false },
  );
  assert.equal(
    harnessSetupComponentNeedsUpdate(minVersionComponent, { version: "codex-acp 0.16.0" }),
    true,
  );
  assert.equal(
    harnessSetupComponentNeedsUpdate(minVersionComponent, { version: "codex-acp 2.17.0" }),
    false,
  );
  const pinnedComponent = {
    id: "pinned",
    label: "Pinned",
    required: true,
    packages: ["@agentclientprotocol/codex-acp@2.17.0"],
  };
  assert.equal(
    harnessSetupComponentNeedsUpdate(pinnedComponent, { version: "2.16.9" }),
    true,
  );
  assert.equal(
    harnessSetupComponentNeedsUpdate(pinnedComponent, { version: "2.17.0" }),
    false,
  );
  const unpinnedComponent = {
    id: "unpinned",
    label: "Unpinned",
    required: true,
    packages: ["@agentclientprotocol/codex-acp"],
  };
  assert.equal(
    harnessSetupComponentNeedsUpdate(unpinnedComponent, { version: "0.16.0" }),
    false,
  );
  assert.equal(
    harnessSetupComponentNeedsUpdate(
      unpinnedComponent,
      { version: "0.16.0" },
      { refreshUnversioned: true },
    ),
    true,
  );
  assert.deepEqual(
    planHarnessAutoInstall(
      context,
      [{ id: "codex", pluginId: CODEX_PLUGIN_ID, available: true, version: "codex-acp 0.16.0" }],
      CODEX_PLUGIN_ID,
      { refreshUnversioned: true },
    ),
    [
      {
        harnessId: "codex",
        componentId: "codex-acp",
        label: "Codex ACP adapter",
        packages: ["@agentclientprotocol/codex-acp"],
      },
    ],
  );
  const minVersionContext = {
    plugin: { id: CODEX_PLUGIN_ID, version: "0.3.0", status: "active" },
    harnesses: [
      {
        id: "codex",
        setup: {
          install: [minVersionComponent],
        },
      },
    ],
  };
  assert.deepEqual(
    planHarnessAutoInstall(minVersionContext, [
      { id: "codex", pluginId: CODEX_PLUGIN_ID, available: true, version: "codex-acp 0.16.0" },
    ]),
    [
      {
        harnessId: "codex",
        componentId: "codex-acp",
        label: "Codex ACP adapter",
        packages: ["@agentclientprotocol/codex-acp"],
      },
    ],
  );
  assert.deepEqual(
    planHarnessAutoInstall(minVersionContext, [
      { id: "codex", pluginId: CODEX_PLUGIN_ID, available: true, version: "codex-acp 2.17.0" },
    ]),
    [],
  );
  assert.equal(
    autoInstallAttemptKey({
      pluginId: CODEX_PLUGIN_ID,
      pluginVersion: "0.2.0",
      harnessId: "codex",
      componentId: "codex-acp",
      packages: ["@agentclientprotocol/codex-acp"],
    }),
    "harness-auto|official.harness-codex|0.2.0|codex|codex-acp|@agentclientprotocol/codex-acp",
  );
});

test("Harness auto-setup: detects a local CLI, installs its plugin and ACP adapter", {
  skip: process.platform === "win32",
  timeout: 180000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-auto-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const npmLog = join(home, "npm.log");
  writeExecutable(join(binDir, "codex"), "#!/bin/sh\nexit 0\n");
  writeFakeNpm(binDir, npmLog);
  isolateEnv(t, { home, path: binDir });

  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-auto-market-"));
  writeMarketIndex(marketDir, [writeMarketPackage(marketDir, CODEX_MANIFEST, CODEX_PLUGIN_SOURCE)]);
  const marketUrl = await startMarketServer(marketDir, t);

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-auto-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  // Route the default catalog's requests to the fixture without trusting
  // custom markets that happen to publish an official.* ID.
  controller.pluginManager.fetchImpl = (url, options) =>
    fetch(new URL(new URL(url).pathname, marketUrl), options);
  assert.equal(controller.pluginManager.isOfficialMarketPlugin("third.party"), false);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  assert.deepEqual(listed.plugins[0].detection, {
    commands: ["codex-acp", "codex"],
    autoInstall: true,
  });

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const profileId = controller.getSnapshot().activeProfileId;

  const setup = await controller.autoSetupLocalHarnesses(profileId);
  assert.equal(setup.ok, true, setup.error);
  assert.deepEqual(setup.installedPlugins, [CODEX_PLUGIN_ID]);
  assert.deepEqual(setup.installedPackages, [
    { pluginId: CODEX_PLUGIN_ID, harnessId: "codex", componentId: "codex-acp" },
  ]);

  const plugin = controller.getSnapshot().plugins.find((item) => item.id === CODEX_PLUGIN_ID);
  assert.ok(plugin, "the detected plugin was installed from the market");
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.equal(plugin.origin, "market");
  assert.equal(plugin.publisher.name, "Test Publisher");
  assert.deepEqual(plugin.market, {
    url: "https://extension.hi55555.cn/index.json",
    official: true,
  });

  const managedDir = join(home, ".acp-remote", "harness-tools", CODEX_PLUGIN_ID, "codex");
  const managedCommand = join(managedDir, "node_modules", ".bin", "codex-acp");
  assert.ok(existsSync(managedCommand), "the ACP adapter was installed into the managed dir");
  const npmArgs = JSON.parse(readFileSync(join(managedDir, "installed.json"), "utf8"));
  assert.ok(npmArgs.includes("@agentclientprotocol/codex-acp"));
  const calls = readFileSync(npmLog, "utf8").trim().split("\n");
  assert.equal(calls.length, 1, "the adapter install ran exactly once");

  const hostHarness = controller
    .connectionFor(profileId)
    .info.harnesses.find((harness) => harness.id === "codex");
  assert.ok(hostHarness);
  assert.equal(hostHarness.available, true);
  assert.equal(hostHarness.command, managedCommand);
  assert.equal(hostHarness.version, "codex-acp 1.2.3");

  // A second pass must not reinstall a Harness that is already available.
  const second = await controller.autoSetupLocalHarnesses(profileId);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(second.installedPlugins, []);
  assert.deepEqual(second.installedPackages, []);
  assert.equal(readFileSync(npmLog, "utf8").trim().split("\n").length, 1);
});

test("Harness auto-update: managed tools take priority over an incompatible system CLI", {
  skip: process.platform === "win32",
  timeout: 180000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-auto-update-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const npmLog = join(home, "npm.log");
  writeExecutable(
    join(binDir, "codex-acp"),
    `#!${process.execPath}\nif (process.argv.includes("--version")) { console.log("codex-acp 0.16.0"); process.exit(0); }\nprocess.exit(0);\n`,
  );
  writeFakeNpm(binDir, npmLog, "codex-acp 2.17.0");
  isolateEnv(t, { home, path: binDir });

  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-auto-update-market-"));
  writeMarketIndex(marketDir, [
    writeMarketPackage(
      marketDir,
      { ...CODEX_MANIFEST, version: "0.2.0" },
      CODEX_PLUGIN_SOURCE_MIN_VERSION,
    ),
  ]);
  const marketUrl = await startMarketServer(marketDir, t);

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-auto-update-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.pluginManager.fetchImpl = (url, options) =>
    fetch(new URL(new URL(url).pathname, marketUrl), options);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const profileId = controller.getSnapshot().activeProfileId;
  const installed = await controller.installPluginFromMarket(CODEX_PLUGIN_ID, {
    confirm: () => true,
    awaitHarnessDependencies: true,
  });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.harnessInstalls.length, 1);
  assert.equal(installed.harnessInstalls[0].ok, true);
  let hostHarness = controller
    .connectionFor(profileId)
    .info.harnesses.find((harness) => harness.id === "codex");
  assert.equal(hostHarness.version, "codex-acp 2.17.0");
  assert.equal(existsSync(npmLog), true, "installing the plugin auto-installs the managed adapter");

  writeMarketIndex(marketDir, [
    writeMarketPackage(
      marketDir,
      { ...CODEX_MANIFEST, version: "0.3.0" },
      CODEX_PLUGIN_SOURCE_MIN_VERSION,
    ),
  ]);
  const updated = await controller.updatePluginFromMarket(CODEX_PLUGIN_ID, {
    confirm: () => true,
  });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.updated, true);
  assert.deepEqual(updated.harnessUpdates, []);
  const managedDir = join(home, ".acp-remote", "harness-tools", CODEX_PLUGIN_ID, "codex");
  const managedCommand = join(managedDir, "node_modules", ".bin", "codex-acp");
  hostHarness = controller
    .connectionFor(profileId)
    .info.harnesses.find((harness) => harness.id === "codex");
  assert.equal(hostHarness.command, managedCommand);
  assert.equal(hostHarness.version, "codex-acp 2.17.0");
  assert.equal(existsSync(managedCommand), true);

  writeMarketIndex(marketDir, [
    writeMarketPackage(
      marketDir,
      { ...CODEX_MANIFEST, version: "0.4.0" },
      CODEX_PLUGIN_SOURCE_MIN_VERSION,
    ),
  ]);
  const upToDateAdapter = await controller.updatePluginFromMarket(CODEX_PLUGIN_ID, {
    confirm: () => true,
  });
  assert.equal(upToDateAdapter.ok, true, upToDateAdapter.error);
  assert.equal(upToDateAdapter.updated, true);
  assert.deepEqual(upToDateAdapter.harnessUpdates, []);
  assert.equal(existsSync(npmLog), true, "the managed adapter remains available after a plugin update");
});

test("Harness auto-install exposes progress during CLI dependency installation", {
  skip: process.platform === "win32",
  timeout: 180000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-progress-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const npmLog = join(home, "npm.log");
  writeFakeNpm(binDir, npmLog, "codex-acp 1.2.3", 400);
  isolateEnv(t, { home, path: binDir });

  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-progress-market-"));
  writeMarketIndex(marketDir, [writeMarketPackage(marketDir, CODEX_MANIFEST, CODEX_PLUGIN_SOURCE)]);
  const marketUrl = await startMarketServer(marketDir, t);

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-progress-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.pluginManager.fetchImpl = (url, options) =>
    fetch(new URL(new URL(url).pathname, marketUrl), options);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  const observed = [];
  let markSeen;
  const seen = new Promise((resolve) => { markSeen = resolve; });
  controller.on("state", (snapshot) => {
    const running = (snapshot.harnessInstallProgress || []).find((entry) => entry.status === "installing");
    if (!running) return;
    observed.push(running);
    if (running.phase === "preparing" || running.phase === "installing") markSeen();
  });

  const installed = await controller.installPluginFromMarket(CODEX_PLUGIN_ID, { confirm: () => true });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.harnessInstallPending, true);
  await waitForSignal(seen, "no install progress state observed");
  const progress = observed.at(-1);
  assert.equal(progress.pluginId, CODEX_PLUGIN_ID);
  assert.equal(progress.harnessId, "codex");
  assert.equal(progress.status, "installing");
  assert.ok(progress.label, "progress includes the component label");
  assert.ok(progress.hostName, "progress includes the target Host");
  assert.ok(progress.packages.includes("@agentclientprotocol/codex-acp"));
  assert.ok(["queued", "preparing", "installing", "verifying"].includes(progress.phase));

  const installs = await controller.waitForPluginHarnessDependencies(CODEX_PLUGIN_ID);
  assert.equal(installs.length, 1);
  assert.equal(installs[0].ok, true);
  assert.equal(installed.harnessInstalls.length, 1);
  assert.equal(installed.harnessInstalls[0].ok, true);
  const finalSnapshot = controller.getSnapshot();
  assert.deepEqual(
    (finalSnapshot.harnessInstallProgress || []).filter((entry) => entry.status === "installing"),
    [],
  );
});

test("Harness dependency installation runs in the background without locking unrelated market operations", {
  skip: process.platform === "win32",
  timeout: 180000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-bg-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const npmLog = join(home, "npm.log");
  const gatePath = join(home, "npm-gate");
  writeFakeNpm(binDir, npmLog, "codex-acp 1.2.3", 0, gatePath);
  isolateEnv(t, { home, path: binDir });
  t.after(() => writeFileSync(gatePath, "release"));

  const helperId = "official.helper-tool";
  const helperManifest = {
    id: helperId,
    name: "Helper Tool",
    version: "1.0.0",
    description: "Unrelated market plugin",
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.2" },
    permissions: [],
  };
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-bg-market-"));
  writeMarketIndex(marketDir, [
    writeMarketPackage(marketDir, CODEX_MANIFEST, CODEX_PLUGIN_SOURCE),
    writeMarketPackage(marketDir, helperManifest, "export default function activate() {}\n"),
  ]);
  const marketUrl = await startMarketServer(marketDir, t);

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-bg-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.pluginManager.fetchImpl = (url, options) =>
    fetch(new URL(new URL(url).pathname, marketUrl), options);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  controller.on("state", (snapshot) => {
    if ((snapshot.harnessInstallProgress || []).some(
      (entry) => entry.pluginId === CODEX_PLUGIN_ID && entry.status === "installing",
    )) {
      markStarted();
    }
  });

  const firstStart = Date.now();
  const first = await controller.installPluginFromMarket(CODEX_PLUGIN_ID, { confirm: () => true });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.harnessInstallPending, true);
  assert.ok(
    Date.now() - firstStart < 10000,
    "plugin package installation returns before the background npm dependency install finishes",
  );
  await waitForSignal(started, "no background dependency progress observed");

  // The gated npm child keeps the Harness dependency install active while an
  // unrelated plugin is installed and removed through the market flow.
  const helper = await controller.installPluginFromMarket(helperId, { confirm: () => true });
  assert.equal(helper.ok, true, helper.error);
  assert.ok(
    controller.getSnapshot().plugins.some((plugin) => plugin.id === helperId),
    "an unrelated plugin installs while Harness dependencies are installing",
  );
  assert.ok(
    (controller.getSnapshot().harnessInstallProgress || []).some(
      (entry) => entry.pluginId === CODEX_PLUGIN_ID && entry.status === "installing",
    ),
    "the background Harness dependency install is still in progress",
  );
  writeMarketIndex(marketDir, [
    writeMarketPackage(marketDir, CODEX_MANIFEST, CODEX_PLUGIN_SOURCE),
    writeMarketPackage(
      marketDir,
      { ...helperManifest, version: "1.1.0" },
      "export default function activate() {}\n",
    ),
  ]);
  const updated = await controller.updatePluginFromMarket(helperId, { confirm: () => true });
  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.updated, true);
  assert.equal(
    controller.getSnapshot().plugins.find((plugin) => plugin.id === helperId).version,
    "1.1.0",
    "an unrelated plugin updates while Harness dependencies are installing",
  );
  const removed = await controller.removePlugin(helperId, { confirm: () => true });
  assert.equal(removed.ok, true, removed.error);
  assert.equal(
    controller.getSnapshot().plugins.some((plugin) => plugin.id === helperId),
    false,
    "an unrelated plugin can be removed while Harness dependencies are installing",
  );

  writeFileSync(gatePath, "release");
  const installs = await controller.waitForPluginHarnessDependencies(CODEX_PLUGIN_ID);
  assert.equal(installs.length, 1);
  assert.equal(installs[0].ok, true);
  assert.equal(first.harnessInstalls.length, 1);
  assert.equal(first.harnessInstalls[0].ok, true);
  assert.deepEqual(controller.getSnapshot().harnessInstallProgress || [], []);
});

test("Harness auto-install keeps a retryable failure entry with install output", {
  skip: process.platform === "win32",
  timeout: 180000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-progress-fail-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const npmLog = join(home, "npm.log");
  writeFakeNpm(binDir, npmLog);
  isolateEnv(t, { home, path: binDir });

  const failingId = "official.harness-failing";
  const failingManifest = {
    id: failingId,
    name: "Failing Harness",
    version: "0.1.0",
    description: "Harness fixture whose CLI dependency install fails",
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.2" },
    permissions: [],
  };
  const failingSource = `
export default function activate(ctx) {
  ctx.harnesses.register({
    id: "failing",
    kind: "failing",
    name: "Failing Harness",
    command: "failing-cli",
    args: [],
    versionArgs: ["--version"],
    setup: {
      install: [
        {
          id: "failing-cli",
          label: "Failing CLI",
          required: true,
          packages: ["fail-package@1.0.0"],
        },
      ],
    },
  });
}
`;
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-progress-fail-market-"));
  writeMarketIndex(marketDir, [writeMarketPackage(marketDir, failingManifest, failingSource)]);
  const marketUrl = await startMarketServer(marketDir, t);

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-progress-fail-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.pluginManager.fetchImpl = (url, options) =>
    fetch(new URL(new URL(url).pathname, marketUrl), options);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  const installed = await controller.installPluginFromMarket(failingId, { confirm: () => true });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.harnessInstallPending, true);
  const installs = await controller.waitForPluginHarnessDependencies(failingId);
  assert.equal(installs.length, 1);
  assert.equal(installs[0].ok, false);
  assert.equal(installed.harnessInstalls.length, 1);
  assert.equal(installed.harnessInstalls[0].ok, false);

  const failedEntry = controller
    .getSnapshot()
    .harnessInstallProgress.find((entry) => entry.pluginId === failingId);
  assert.ok(failedEntry, "failed dependency install is retained for the UI");
  assert.equal(failedEntry.status, "failed");
  assert.equal(failedEntry.canRetry, true);
  assert.match(failedEntry.error, /fail-package|fake npm failure|Harness/i);
  assert.ok(typeof failedEntry.log === "string" && failedEntry.log.length > 0);

  const retried = await controller.retryPluginHarnessDependencies(failingId);
  assert.equal(retried.ok, false);
  assert.ok(retried.harnessInstalls.some((item) => !item.ok));
  const retriedEntry = controller
    .getSnapshot()
    .harnessInstallProgress.find((entry) => entry.pluginId === failingId);
  assert.equal(retriedEntry.status, "failed");
  assert.equal(retriedEntry.canRetry, true);
});
