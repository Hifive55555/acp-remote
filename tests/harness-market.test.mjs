// End-to-end tests for the official Harness plugins in the built
// acp-remote-extensions market: all 16 official.harness-* plugins install,
// surface as source:"plugin" harnesses on a Host, are PATH-discovered with
// their declared arguments, and official.harness-dsh's only-A strategy is
// exercised against a real dsh command over a loopback sshd Host.
//
// The market lives in an independent repository, so each test skips cleanly
// when no built market containing all 16 entries is available (same pattern
// as tests/smartrouter.test.mjs).

import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller } from "../electron/lib/controller.mjs";
import { closeSshControlMaster } from "../electron/lib/ssh.mjs";
import { resolveCommandOnPath } from "../host/host.mjs";
import { HARNESS_SETTINGS_ID } from "../electron/lib/plugin-protocol.mjs";
import { connectionHarnessRoot, findSshd, startSshd } from "./helpers.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

const OFFICIAL_HARNESS_PLUGINS = [
  {
    id: "official.harness-codex",
    version: "0.3.1",
    harness: {
      id: "codex",
      kind: "codex",
      name: "Codex ACP",
      description: "Codex ACP 官方 ACP 适配（codex-acp）",
      command: "codex-acp",
      args: [],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-claude",
    version: "0.3.1",
    harness: {
      id: "claude",
      kind: "claude",
      name: "Claude Agent ACP",
      description: "Claude Agent ACP 官方 ACP 适配（claude-agent-acp）",
      command: "claude-agent-acp",
      args: [],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-antigravity",
    version: "0.3.1",
    harness: {
      id: "antigravity",
      kind: "antigravity",
      name: "Antigravity CLI",
      description: "Antigravity CLI 官方 ACP 适配（agy acp）",
      command: "agy",
      args: ["acp", "--app-data-dir", "appdata", "--disable-telemetry"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-gemini",
    version: "0.3.1",
    harness: {
      id: "gemini",
      kind: "gemini",
      name: "Gemini CLI",
      description: "Gemini CLI 官方 ACP 适配（gemini --acp）",
      command: "gemini",
      args: ["--acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-qwen",
    version: "0.3.1",
    harness: {
      id: "qwen",
      kind: "qwen",
      name: "Qwen Code",
      description: "Qwen Code 官方 ACP 适配（qwen --acp）",
      command: "qwen",
      args: ["--acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-kimi",
    version: "0.3.1",
    harness: {
      id: "kimi",
      kind: "kimi",
      name: "Kimi CLI",
      description: "Kimi CLI / Kimi Code 官方 ACP 适配（kimi acp）",
      command: "kimi",
      args: ["acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-opencode",
    version: "0.3.1",
    harness: {
      id: "opencode",
      kind: "opencode",
      name: "OpenCode",
      description: "OpenCode 官方 ACP 适配（opencode acp）",
      command: "opencode",
      args: ["acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-cursor",
    version: "0.3.1",
    harness: {
      id: "cursor",
      kind: "cursor",
      name: "Cursor CLI",
      description: "Cursor CLI 官方 ACP 适配（cursor-agent acp）",
      command: "cursor-agent",
      args: ["acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-copilot",
    version: "0.3.1",
    harness: {
      id: "copilot",
      kind: "copilot",
      name: "GitHub Copilot CLI",
      description: "GitHub Copilot CLI 官方 ACP 适配（copilot --acp）",
      command: "copilot",
      args: ["--acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-kiro",
    version: "0.3.1",
    harness: {
      id: "kiro",
      kind: "kiro",
      name: "Kiro CLI",
      description: "Kiro CLI 官方 ACP 适配（kiro-cli acp）",
      command: "kiro-cli",
      args: ["acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-goose",
    version: "0.3.1",
    harness: {
      id: "goose",
      kind: "goose",
      name: "Goose",
      description: "Goose 官方 ACP 适配（goose acp）",
      command: "goose",
      args: ["acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-cline",
    version: "0.3.1",
    harness: {
      id: "cline",
      kind: "cline",
      name: "Cline",
      description: "Cline 官方 ACP 适配（cline --acp）",
      command: "cline",
      args: ["--acp"],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-auggie",
    version: "0.3.1",
    harness: {
      id: "auggie",
      kind: "auggie",
      name: "Auggie CLI",
      description: "Auggie CLI 官方 ACP 适配（auggie --acp）",
      command: "auggie",
      args: ["--acp"],
      versionArgs: ["--version"],
      environment: "managed",
      env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-mistral-vibe",
    version: "0.3.1",
    harness: {
      id: "mistral-vibe",
      kind: "mistral-vibe",
      name: "Mistral Vibe",
      description: "Mistral Vibe 官方 ACP 适配（vibe-acp）",
      command: "vibe-acp",
      args: [],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-factory-droid",
    version: "0.3.1",
    harness: {
      id: "factory-droid",
      kind: "factory-droid",
      name: "Factory Droid",
      description: "Factory Droid 官方 ACP 适配（droid exec --output-format acp-daemon）",
      command: "droid",
      args: ["exec", "--output-format", "acp-daemon"],
      versionArgs: ["--version"],
      environment: "managed",
      env: {
        DROID_DISABLE_AUTO_UPDATE: "true",
        FACTORY_DROID_AUTO_UPDATE_ENABLED: "false",
      },
      supportsOnlyA: false,
    },
  },
  {
    id: "official.harness-dsh",
    version: "0.6.2",
    harness: {
      id: "dsh",
      kind: "dsh",
      name: "DeepSeek Harness",
      description: "DeepSeek Harness 官方 ACP 适配（增强桥，基于 dsh --profile acp）",
      adapter: { entry: "adapter.mjs" },
      args: [],
      versionArgs: ["--version"],
      environment: "managed",
      supportsOnlyA: true,
      onlyA: { args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] },
      secrets: { DEEPSEEK_API_KEY: "deepseekApiKey" },
    },
  },
];
const HARNESS_PLUGIN_IDS = OFFICIAL_HARNESS_PLUGINS.map((plugin) => plugin.id);
const EXPECTED_BY_ID = new Map(OFFICIAL_HARNESS_PLUGINS.map((plugin) => [plugin.id, plugin]));
const DSH_PLUGIN = EXPECTED_BY_ID.get("official.harness-dsh");
const EXPECTED_HARNESS_IDS = OFFICIAL_HARNESS_PLUGINS.map(
  (plugin) => plugin.harness.id,
).sort();
// Every official Harness except dsh runs through a PATH stub in these tests;
// dsh intentionally keeps real command detection so only-A can be exercised
// against the real CLI.
const STUB_HARNESS_PLUGINS = OFFICIAL_HARNESS_PLUGINS.filter(
  (plugin) => plugin.harness.id !== "dsh",
);
const STUB_VERSIONS = {
  "codex-acp": "codex-acp 1.2.3",
  "claude-agent-acp": "claude-agent-acp 4.5.6",
  agy: "agy 7.8.9",
  gemini: "gemini 1.2.3",
  qwen: "qwen 1.2.3",
  kimi: "kimi 1.2.3",
  opencode: "opencode 1.2.3",
  "cursor-agent": "cursor-agent 1.2.3",
  copilot: "copilot 1.2.3",
  "kiro-cli": "kiro-cli 1.2.3",
  goose: "goose 1.2.3",
  cline: "cline 1.2.3",
  auggie: "auggie 1.2.3",
  "vibe-acp": "vibe-acp 1.2.3",
  droid: "droid 1.2.3",
};

/**
 * Resolve a built market whose index contains all 16 official.harness-*
 * entries. Candidate order: explicit env overrides, then the sibling
 * acp-remote-extensions checkout.
 */
function resolveMarketDir() {
  const candidates = [
    process.env.ACP_REMOTE_EXTENSIONS_MARKET_DIR,
    process.env.ACP_REMOTE_DSH_MARKET_DIR,
    join(repoRoot, "..", "acp-remote-extensions", "public"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const dir = resolve(candidate);
    const indexFile = join(dir, "index.json");
    if (!existsSync(indexFile)) continue;
    try {
      const parsed = JSON.parse(readFileSync(indexFile, "utf8"));
      const plugins = Array.isArray(parsed) ? parsed : parsed?.plugins;
      if (
        Array.isArray(plugins) &&
        HARNESS_PLUGIN_IDS.every((id) => plugins.some((entry) => entry?.id === id))
      ) {
        return dir;
      }
    } catch {
      /* try the next candidate */
    }
  }
  return null;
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
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}/index.json`;
}

/**
 * Isolate HOME (and optionally PATH) for one test, restoring both afterwards.
 * Nothing in these tests may read or write the developer's real ~/.acp-remote.
 */
function isolateEnv(t, { home, path } = {}) {
  const isolatedHome = home || mkdtempSync(join(tmpdir(), "acp-remote-harness-market-"));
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

function createController({ stateDir, marketUrl, appVersion }) {
  return new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    pluginMarketUrl: marketUrl,
    appVersion,
  });
}

function resolveOnPath(command, envPath) {
  return resolveCommandOnPath(command, {
    envPath,
    platform: process.platform,
    env: process.env,
    cwd: process.cwd(),
  });
}

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function assistantText(conv) {
  return (conv?.messages || [])
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      (message.blocks || []).filter((block) => block.type === "text").map((block) => block.text),
    )
    .join("");
}

// A deterministic ACP adapter stub. It answers --version and reports the argv
// it was started with as assistant text, so tests can assert the exact startup
// arguments without depending on real CLI installations.
function echoStubSource(version) {
  return [
    `#!${process.execPath}`,
    'import { createInterface } from "node:readline";',
    `const VERSION = ${JSON.stringify(version)};`,
    "const argv = process.argv.slice(2);",
    'if (argv.includes("--version")) {',
    '  process.stdout.write(VERSION + "\\n");',
    "  process.exit(0);",
    "}",
    "const report = JSON.stringify({ argv });",
    'const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");',
    "const rl = createInterface({ input: process.stdin });",
    'rl.on("line", (line) => {',
    "  if (!line.trim()) return;",
    "  let msg;",
    "  try { msg = JSON.parse(line); } catch { return; }",
    "  const id = msg.id;",
    "  const method = msg.method;",
    '  if (method === "initialize") {',
    '    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "stub-adapter", version: VERSION }, agentCapabilities: { sessionCapabilities: { resume: {}, loadSession: true } }, authMethods: [] } });',
    "    return;",
    "  }",
    '  if (method === "session/new") {',
    '    send({ jsonrpc: "2.0", id, result: { sessionId: "stub-session-1", configOptions: [] } });',
    "    return;",
    "  }",
    '  if (method === "session/resume" || method === "session/load") {',
    '    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });',
    "    return;",
    "  }",
    '  if (method === "session/close") {',
    '    send({ jsonrpc: "2.0", id, result: {} });',
    "    return;",
    "  }",
    '  if (method === "session/cancel") return;',
    '  if (method === "session/prompt") {',
    '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "stub-session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: report } } } });',
    '    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });',
    "    return;",
    "  }",
    '  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported: " + String(method) } });',
    "});",
    'rl.on("close", () => process.exit(0));',
    "",
  ].join("\n");
}

/** Write an executable command stub into binDir and return the command path. */
function writeCommandStub(binDir, name, version) {
  if (process.platform === "win32") {
    const script = join(binDir, `${name}.stub.mjs`);
    writeFileSync(script, echoStubSource(version));
    const wrapper = join(binDir, `${name}.cmd`);
    writeFileSync(wrapper, `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`);
    return wrapper;
  }
  const file = join(binDir, name);
  writeFileSync(file, echoStubSource(version));
  chmodSync(file, 0o755);
  return file;
}

function pluginHarnessMetadata(harness) {
  return {
    id: harness.id,
    kind: harness.kind,
    name: harness.name,
    supportsOnlyA: Boolean(harness.supportsOnlyA),
    adapter: Boolean(harness.adapter),
  };
}

/** Return [{ pid, argv }] for processes whose command line contains needle. */
function findProcessArgvContaining(needle) {
  if (process.platform !== "linux") return null;
  let entries;
  try {
    entries = readdirSync("/proc");
  } catch {
    return null;
  }
  const matches = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    let raw;
    try {
      raw = readFileSync(`/proc/${entry}/cmdline`, "utf8");
    } catch {
      continue;
    }
    if (!raw.includes(needle)) continue;
    matches.push({
      pid: Number(entry),
      argv: raw.split("\0").filter((part) => part.length > 0),
    });
  }
  return matches;
}

async function installAllHarnessPlugins(controller, t) {
  for (const pluginId of HARNESS_PLUGIN_IDS) {
    const installed = await controller.installPluginFromMarket(pluginId, { confirm: () => true });
    assert.equal(installed.ok, true, `${pluginId}: ${installed.error}`);
    assert.equal(installed.installed, true, pluginId);
    assert.equal(installed.version, EXPECTED_BY_ID.get(pluginId).version, pluginId);
  }
}

// ---------------------------------------------------------------------------
// 1. Market install -> contributions -> local Host listing
// ---------------------------------------------------------------------------

test("all 16 official harness plugins install from the built market and appear as plugin harnesses on the local Host", {
  timeout: 180000,
}, async (t) => {
  const marketDir = resolveMarketDir();
  if (!marketDir) {
    return t.skip("built acp-remote-extensions market with all 16 official.harness-* plugins not found");
  }

  const realPath = process.env.PATH || "";
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-market-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  for (const [name, version] of Object.entries(STUB_VERSIONS)) {
    writeCommandStub(binDir, name, version);
  }
  const isolatedPath = [binDir, realPath].filter(Boolean).join(delimiter);
  isolateEnv(t, { home, path: isolatedPath });
  // Beta12 official Harnesses are managed by ACP Remote. Put deterministic
  // stubs in each managed bin directory so this test exercises managed PATH
  // resolution instead of silently validating the legacy system PATH mode.
  for (const expected of STUB_HARNESS_PLUGINS) {
    const managedBin = join(
      home,
      ".acp-remote",
      "harness-tools",
      expected.id,
      expected.harness.id,
      "node_modules",
      ".bin",
    );
    mkdirSync(managedBin, { recursive: true });
    writeCommandStub(managedBin, expected.harness.command, STUB_VERSIONS[expected.harness.command]);
  }

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-market-state-"));
  const controller = createController({ stateDir, marketUrl, appVersion: "0.1.0-beta.12" });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  const marketById = new Map(listed.plugins.map((entry) => [entry.id, entry]));
  for (const plugin of OFFICIAL_HARNESS_PLUGINS) {
    const entry = marketById.get(plugin.id);
    assert.ok(entry, `market index includes ${plugin.id}`);
    assert.equal(entry.version, plugin.version, plugin.id);
    assert.equal(entry.installed, false, plugin.id);
    assert.equal(entry.compatible, true, `${plugin.id}: ${entry.incompatibleReason || ""}`);
    assert.equal(entry.incompatibleReason, null, plugin.id);
  }

  await installAllHarnessPlugins(controller, t);

  // Plugin metadata and contribution descriptors match the market packages.
  const plugins = new Map(controller.getSnapshot().plugins.map((plugin) => [plugin.id, plugin]));
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const plugin = plugins.get(expected.id);
    assert.ok(plugin, `${expected.id} is listed after install`);
    assert.equal(plugin.status, "active", `${expected.id}: ${plugin.error || ""}`);
    assert.equal(plugin.enabled, true, expected.id);
    assert.deepEqual(plugin.harnessErrors, [], expected.id);
    assert.deepEqual(plugin.harnesses, [pluginHarnessMetadata(expected.harness)], expected.id);
    assert.ok(
      plugin.settings.some((setting) => setting.id === HARNESS_SETTINGS_ID),
      `${expected.id} exposes the core Harness settings page`,
    );
  }

  const contributions = controller.pluginManager.harnessContributions();
  assert.deepEqual(contributions.errors, []);
  assert.equal(contributions.items.length, 16);
  const contributionByHarness = new Map(
    contributions.items.map((item) => [item.harness.id, item]),
  );
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const item = contributionByHarness.get(expected.harness.id);
    assert.ok(item, `${expected.id} contributes harness ${expected.harness.id}`);
    assert.equal(item.pluginId, expected.id);
    assert.equal(item.pluginVersion, expected.version);
    assert.deepEqual(item.harness, expected.harness, `${expected.id} descriptor`);
    if (expected.id === "official.harness-dsh") {
      assert.deepEqual(
        item.files.map((entry) => entry.path).sort(),
        ["adapter.mjs", "auth.mjs", "bridge.mjs", "dsh-loader.mjs", "version.mjs"],
        "official.harness-dsh ships the bundled ACP bridge adapter files",
      );
      assert.ok(
        item.files.some(
          (entry) =>
            entry.path === "bridge.mjs" &&
            entry.content.includes("deepseekharness-acp-interactive"),
        ),
        "the bridge source is part of the synced adapter files",
      );
    } else {
      assert.deepEqual(item.files, [], `${expected.id} ships no adapter files`);
    }
  }

  const afterInstall = await controller.listPluginMarket();
  assert.equal(afterInstall.ok, true, afterInstall.error);
  const installedById = new Map(afterInstall.plugins.map((entry) => [entry.id, entry]));
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const entry = installedById.get(expected.id);
    assert.equal(entry.installed, true, expected.id);
    assert.equal(entry.enabled, true, expected.id);
    assert.equal(entry.installedVersion, expected.version, expected.id);
    assert.equal(entry.updateAvailable, false, expected.id);
  }

  // Connect the local Host: harness.sync pushes all 16 descriptors.
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot.connection.info.capabilities, "harnessSync"),
    false,
    "Host no longer advertises the removed harnessSync capability",
  );

  const publicById = new Map(
    snapshot.connection.info.harnesses.map((harness) => [harness.id, harness]),
  );
  assert.deepEqual(
    [...publicById.keys()].sort(),
    EXPECTED_HARNESS_IDS,
    "local Host lists exactly the 16 plugin-contributed harnesses",
  );
  const realDshPath = resolveOnPath("dsh", realPath);
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const harness = expected.harness;
    const found = publicById.get(harness.id);
    assert.equal(found.source, "plugin", harness.id);
    assert.equal(found.pluginId, expected.id, harness.id);
    assert.equal(found.kind, harness.kind, harness.id);
    assert.equal(found.name, harness.name, harness.id);
    assert.equal(found.supportsOnlyA, Boolean(harness.supportsOnlyA), harness.id);
    assert.equal(found.onlyA, undefined, `${harness.id}: public snapshot hides the onlyA strategy`);
    assert.equal(found.env, undefined, `${harness.id}: public snapshot hides harness env`);
    if (harness.id === "dsh") {
      // The DSH adapter always runs under Host Node; dsh --version is probed
      // from the installed @deepseek-ai/dsh package.
      assert.equal(found.available, true, "the bundled DSH adapter is available");
      if (realDshPath) {
        assert.equal(typeof found.version, "string", "installed dsh CLI is probed");
        assert.ok(found.version.length > 0);
      } else {
        assert.equal(found.version, null, "missing dsh CLI leaves the adapter version unset");
      }
    } else {
      assert.deepEqual(found.args, harness.args, harness.id);
      assert.equal(found.available, true, `${harness.id}: stub on PATH is discovered`);
      const managedPath = join(
        home,
        ".acp-remote",
        "harness-tools",
        expected.id,
        harness.id,
        "node_modules",
        ".bin",
        process.platform === "win32" ? `${harness.command}.cmd` : harness.command,
      );
      assert.equal(found.command, managedPath, harness.id);
      assert.equal(found.version, STUB_VERSIONS[harness.command], harness.id);
    }
  }

  // Raw Host info still carries versionArgs/onlyA for the Controller.
  const profileId = snapshot.activeProfileId;
  const rawById = new Map(
    (controller.connectionFor(profileId).info.harnesses || []).map((harness) => [
      harness.id,
      harness,
    ]),
  );
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    assert.deepEqual(
      rawById.get(expected.harness.id).versionArgs,
      expected.harness.versionArgs,
      `${expected.harness.id} versionArgs`,
    );
  }
  assert.deepEqual(
    rawById.get("dsh").onlyA.args,
    ["--patch", "$HOME/.acp-remote/patches/only-a.yml"],
    "the Host keeps $HOME placeholders until session.create",
  );

  // The Host registry is the only Harness registry; no harnesses.json is used.
  const registryPath = join(connectionHarnessRoot(home), "plugin-harnesses.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  assert.equal(registry.version, 1);
  assert.equal(registry.harnesses.length, 16);
  const registryById = new Map(
    registry.harnesses.map((entry) => [entry.harness.id, entry]),
  );
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const entry = registryById.get(expected.harness.id);
    assert.ok(entry, `${expected.id} is registered on the Host`);
    assert.equal(entry.pluginId, expected.id, expected.harness.id);
    assert.equal(entry.pluginVersion, expected.version, expected.harness.id);
    assert.deepEqual(entry.harness, expected.harness, `${expected.id} registry descriptor`);
  }
  assert.equal(
    existsSync(join(home, ".acp-remote", "harnesses.json")),
    false,
    "plugin harnesses are never written to the removed custom registry",
  );
});

// ---------------------------------------------------------------------------
// 2. PATH discovery and declared startup arguments (all stub harnesses)
// ---------------------------------------------------------------------------

test("official harness stubs use PATH discovery and start with their declared arguments", {
  timeout: 180000,
}, async (t) => {
  const marketDir = resolveMarketDir();
  if (!marketDir) {
    return t.skip("built acp-remote-extensions market with all 16 official.harness-* plugins not found");
  }

  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-path-home-"));
  const emptyBin = join(home, "empty-bin");
  const binDir = join(home, "bin");
  mkdirSync(emptyBin, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  for (const [name, version] of Object.entries(STUB_VERSIONS)) {
    writeCommandStub(binDir, name, version);
  }
  isolateEnv(t, { home, path: emptyBin });

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-path-state-"));
  const controller = createController({ stateDir, marketUrl, appVersion: "0.1.0-beta.12" });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  await installAllHarnessPlugins(controller, t);

  // 1) A PATH without the commands reports all 16 harnesses unavailable.
  let connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  let snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  let byId = new Map(
    snapshot.connection.info.harnesses.map((harness) => [harness.id, harness]),
  );
  assert.deepEqual([...byId.keys()].sort(), EXPECTED_HARNESS_IDS);
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const harnessId = expected.harness.id;
    const harness = byId.get(harnessId);
    assert.ok(harness, `${harnessId} is listed on the local Host`);
    if (harnessId === "dsh") {
      assert.equal(harness.available, true, "the DSH adapter runs under Host Node even without dsh");
      assert.equal(harness.version, null, "missing dsh CLI is reported by the adapter --version probe");
      continue;
    }
    const command = expected.harness.command;
    assert.equal(harness.available, false, `${harnessId} is unavailable when ${command} is not on PATH`);
    assert.match(harness.error || "", new RegExp(`未找到命令 ${command}`), harnessId);
  }

  // The missing-command state exposes install guidance and one-click install
  // actions from the plugin's setup metadata (Host 0.6.0 advertises install).
  const geminiSettings = await controller.renderPluginSettings(
    "official.harness-gemini",
    HARNESS_SETTINGS_ID,
    {},
  );
  assert.equal(geminiSettings.ok, true, geminiSettings.error);
  assert.ok(
    geminiSettings.view.actions.some(
      (action) => action.id === "install" || String(action.id).startsWith("install:"),
    ),
    "missing Gemini shows a one-click install action",
  );
  assert.ok(
    JSON.stringify(geminiSettings.view).includes("@google/gemini-cli"),
    "the settings page includes the plugin's npm package",
  );

  // The adapter-based DSH harness keeps its setup page: dsh is missing from
  // this PATH, so the page explains the missing dependency and offers the
  // one-click npm install while omitting the command-path field.
  const dshSettings = await controller.renderPluginSettings(
    "official.harness-dsh",
    HARNESS_SETTINGS_ID,
    {},
  );
  assert.equal(dshSettings.ok, true, dshSettings.error);
  assert.ok(
    dshSettings.view.actions.some(
      (action) => action.id === "install" || String(action.id).startsWith("install:"),
    ),
    "missing dsh CLI shows a one-click install action for the adapter harness",
  );
  assert.ok(
    JSON.stringify(dshSettings.view).includes("@deepseek-ai/dsh"),
    "the DSH settings page includes @deepseek-ai/dsh",
  );
  const dshInstallList = dshSettings.view.sections.find((section) => section.type === "list");
  assert.ok(dshInstallList, "the DSH settings page renders the install list");
  const dshForm = dshSettings.view.sections.find((section) => section.type === "form" && section.id === "save");
  assert.equal(
    dshForm.fields.some((field) => field.name === "command"),
    false,
    "adapter harnesses do not offer a command path override",
  );
  assert.ok(
    dshForm.fields.some((field) => field.name === "args") &&
      dshForm.fields.some((field) => field.name === "env"),
    "adapter harnesses still allow extra arguments and environment overrides",
  );

  for (const expected of STUB_HARNESS_PLUGINS) {
    const managedBin = join(
      home,
      ".acp-remote",
      "harness-tools",
      expected.id,
      expected.harness.id,
      "node_modules",
      ".bin",
    );
    mkdirSync(managedBin, { recursive: true });
    writeCommandStub(managedBin, expected.harness.command, STUB_VERSIONS[expected.harness.command]);
  }

  // 2) Reconnect with only the ordinary system stub directory on PATH. The
  // managed Harnesses remain available because their managed bin directories
  // are injected by Host, while real dsh stays unavailable.
  const disconnected = await controller.disconnect();
  assert.equal(disconnected.ok, true, disconnected.error);
  process.env.PATH = binDir;
  connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  byId = new Map(snapshot.connection.info.harnesses.map((harness) => [harness.id, harness]));

  for (const expected of STUB_HARNESS_PLUGINS) {
    const harnessId = expected.harness.id;
    const harness = byId.get(harnessId);
    assert.ok(harness, `${harnessId} is listed after reconnect`);
    assert.equal(harness.available, true, `${harnessId} stub is discovered on PATH`);
    assert.equal(harness.source, "plugin", harnessId);
    assert.equal(harness.pluginId, expected.id, harnessId);
    const managedPath = join(
      home,
      ".acp-remote",
      "harness-tools",
      expected.id,
      harnessId,
      "node_modules",
      ".bin",
      process.platform === "win32" ? `${expected.harness.command}.cmd` : expected.harness.command,
    );
    assert.equal(harness.command, managedPath, harnessId);
    assert.equal(harness.version, STUB_VERSIONS[expected.harness.command], harnessId);
    assert.deepEqual(harness.args, expected.harness.args, harnessId);
  }
  const unavailableDsh = byId.get("dsh");
  assert.equal(unavailableDsh.available, true, "the DSH adapter is always runnable under Host Node");
  assert.equal(unavailableDsh.version, null, "dsh CLI is still missing from PATH");

  // 3) Run each stub harness through a session: the startup argv observed by
  // the stub must be exactly the harness's declared args.
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-harness-path-ws-"));
  writeFileSync(join(workspace, "hello.txt"), "workspace\n");
  for (const expected of STUB_HARNESS_PLUGINS) {
    const harnessId = expected.harness.id;
    const created = await controller.createConversation({
      harnessId,
      localWorkspace: workspace,
      title: `stub ${harnessId}`,
    });
    assert.equal(created.ok, true, `${harnessId}: ${created.error}`);
    const sent = await controller.sendPrompt(created.id, "report argv");
    assert.equal(sent.ok, true, `${harnessId}: ${sent.error}`);
    await waitFor(() => {
      const conv = controller.findConversation(created.id);
      return conv && conv.status === "idle" && assistantText(conv) ? conv : null;
    });
    const report = JSON.parse(assistantText(controller.findConversation(created.id)));
    assert.deepEqual(report.argv, expected.harness.args, `${harnessId} startup argv`);
  }
});

// ---------------------------------------------------------------------------
// 3. official.harness-dsh only-A on a real remote Host
// ---------------------------------------------------------------------------

test("official.harness-dsh only-A on a remote Host expands $HOME, writes the patches and passes both --patch overlays", {
  timeout: 180000,
  skip: process.platform === "win32" || !findSshd(),
}, async (t) => {
  const marketDir = resolveMarketDir();
  if (!marketDir) {
    return t.skip("built acp-remote-extensions market with all 16 official.harness-* plugins not found");
  }

  // DSH intentionally uses real command detection, so PATH is captured and
  // restored unchanged while HOME is swapped for an isolated directory.
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-dsh-home-"));
  isolateEnv(t, { home, path: process.env.PATH });
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  t.after(() => closeSshControlMaster(sshd.profile).catch(() => false));

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-dsh-state-"));
  const controller = createController({ stateDir, marketUrl, appVersion: "0.1.0-beta.12" });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const installed = await controller.installPluginFromMarket("official.harness-dsh", { confirm: () => true });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.version, DSH_PLUGIN.version);
  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.harness-dsh");
  assert.ok(plugin, "official.harness-dsh is installed");
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.deepEqual(plugin.harnesses, [pluginHarnessMetadata(DSH_PLUGIN.harness)]);
  controller.pluginManager.setSecret("official.harness-dsh", "deepseekApiKey", "test-deepseek-key");
  const contribution = controller.pluginManager.harnessContributions();
  assert.deepEqual(contribution.errors, []);
  assert.equal(contribution.items.length, 1);
  assert.equal(contribution.items[0].pluginId, "official.harness-dsh");
  assert.deepEqual(contribution.items[0].harness, DSH_PLUGIN.harness);

  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback official dsh host" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot.connection.info.capabilities, "harnessSync"),
    false,
    "Host no longer advertises the removed harnessSync capability",
  );
  const listedDsh = snapshot.connection.info.harnesses.find((harness) => harness.id === "dsh");
  assert.ok(listedDsh, "the plugin-contributed dsh harness is listed on the remote Host");
  assert.equal(listedDsh.source, "plugin");
  assert.equal(listedDsh.pluginId, "official.harness-dsh");
  assert.equal(listedDsh.kind, "dsh");
  assert.equal(listedDsh.name, "DeepSeek Harness");
  assert.equal(listedDsh.supportsOnlyA, true);
  assert.equal(listedDsh.onlyA, undefined, "public snapshot hides the onlyA strategy");

  if (!listedDsh.version) {
    // The adapter is always runnable under Host Node; without the dsh CLI its
    // version probe is null, so the session assertions need a real dsh.
    assert.equal(typeof listedDsh.command, "string", "the Host launches the adapter with its own Node");
    t.diagnostic("dsh CLI is not installed on PATH; skipping only-A session assertions");
    return;
  }
  assert.equal(typeof listedDsh.version, "string", "installed dsh CLI is probed by the adapter");

  // The Host registry keeps placeholders; expansion happens at session.create.
  const registryPath = join(connectionHarnessRoot(sshd.home), "plugin-harnesses.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8"));
  assert.equal(registry.harnesses.length, 1);
  assert.equal(registry.harnesses[0].pluginId, "official.harness-dsh");
  assert.deepEqual(registry.harnesses[0].harness.onlyA.args, [
    "--patch",
    "$HOME/.acp-remote/patches/only-a.yml",
  ]);
  assert.equal(
    existsSync(join(sshd.home, ".acp-remote", "harnesses.json")),
    false,
    "official.harness-dsh is not written to the removed custom registry",
  );

  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-harness-dsh-ws-"));
  writeFileSync(join(workspace, "only-a.txt"), "stays on A\n");
  const created = await controller.createConversation({
    harnessId: "dsh",
    localWorkspace: workspace,
    filesSide: "A",
    envAllow: "A",
    title: "official dsh onlyA",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
  assert.equal(conv.envAllow, "A");

  const patchPath = join(sshd.home, ".acp-remote", "patches", "only-a.yml");
  assert.ok(existsSync(patchPath), "the Host writes the only-a patch for the only-A DSH session");
  const patchText = readFileSync(patchPath, "utf8");
  assert.match(patchText, /Generated by acp-remote/);
  assert.match(patchText, /- id: tool-bash/);
  assert.match(patchText, /- id: tool-fs/);
  const modelPatchPath = join(sshd.home, ".acp-remote", "patches", "dsh-acp-model.yml");
  assert.equal(
    existsSync(modelPatchPath),
    false,
    "the adapter harness owns its bridge/model overlay and does not need the Host model patch",
  );
  assert.ok(
    conv.configOptions.some((option) => option.id === "permission"),
    "the enhanced bridge advertises the permission config option",
  );

  // Inspect the real dsh process argv where the OS exposes it: the adapter must
  // have expanded $HOME and forwarded the plugin-declared only-A overlay
  // after its own bridge overlay.
  const matches = findProcessArgvContaining(patchPath);
  if (matches) {
    assert.ok(
      matches.length >= 1,
      "the real dsh process is running with the expanded only-A patch path",
    );
    const dshMatches = matches.filter(
      (match) => match.argv.includes("--profile") && match.argv.includes("acp"),
    );
    assert.ok(dshMatches.length >= 1, "dsh was started with its declared --profile acp arguments");
    for (const match of dshMatches) {
      assert.equal(
        match.argv.filter((arg) => arg === "--patch").length,
        2,
        `pid ${match.pid}: bridge + only-A --patch overlays are passed`,
      );
      assert.equal(
        match.argv.filter((arg) => arg === patchPath).length,
        1,
        `pid ${match.pid}: the only-a patch path is passed once`,
      );
      assert.equal(
        match.argv.filter((arg) => arg === modelPatchPath).length,
        0,
        `pid ${match.pid}: no Host model patch is injected for the adapter harness`,
      );
      assert.ok(
        match.argv.some((arg) => arg.endsWith("bridge.yml")),
        `pid ${match.pid}: the bridge overlay patch is passed`,
      );
      assert.equal(
        match.argv.some((arg) => arg.includes("$HOME") || arg.includes("${HOME}")),
        false,
        `pid ${match.pid}: all $HOME placeholders are expanded before dsh starts`,
      );
    }
  } else {
    t.diagnostic(`process argv inspection is not supported on ${process.platform}`);
  }
});

// ---------------------------------------------------------------------------
// 4. Compatibility gate: engines.acpRemote >= 0.1.0-beta.2
// ---------------------------------------------------------------------------

test("the 16 official harness plugins are incompatible with ACP Remote 0.1.0-beta.1", {
  timeout: 120000,
}, async (t) => {
  const marketDir = resolveMarketDir();
  if (!marketDir) {
    return t.skip("built acp-remote-extensions market with all 16 official.harness-* plugins not found");
  }

  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-old-home-"));
  const emptyBin = join(home, "empty-bin");
  mkdirSync(emptyBin, { recursive: true });
  isolateEnv(t, { home, path: emptyBin });

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-old-state-"));
  const controller = createController({ stateDir, marketUrl, appVersion: "0.1.0-beta.1" });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  const marketById = new Map(listed.plugins.map((entry) => [entry.id, entry]));
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    const minimum = "0.1.0-beta.12";
    const escapedMinimum = minimum.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const entry = marketById.get(expected.id);
    assert.ok(entry, `market index includes ${expected.id}`);
    assert.equal(entry.compatible, false, `${expected.id} must reject 0.1.0-beta.1`);
    assert.match(entry.incompatibleReason || "", new RegExp(`>=\\s*${escapedMinimum}`), expected.id);
    assert.match(entry.incompatibleReason || "", /0\.1\.0-beta\.1/, expected.id);
    assert.equal(entry.installed, false, expected.id);

    const installed = await controller.installPluginFromMarket(expected.id, { confirm: () => true });
    assert.equal(installed.ok, false, `${expected.id} must not install on 0.1.0-beta.1`);
    assert.match(
      installed.error || "",
      new RegExp(`需要 ACP Remote >=${escapedMinimum}|0\\.1\\.0-beta\\.1`),
      expected.id,
    );
    assert.equal(
      controller.getSnapshot().plugins.some((plugin) => plugin.id === expected.id),
      false,
      `${expected.id}: an incompatible plugin is not installed`,
    );
  }
  const after = await controller.listPluginMarket();
  assert.equal(after.ok, true, after.error);
  const afterById = new Map(after.plugins.map((entry) => [entry.id, entry]));
  for (const expected of OFFICIAL_HARNESS_PLUGINS) {
    assert.equal(afterById.get(expected.id).installed, false, expected.id);
  }
});
