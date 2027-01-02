// scripts/check-asar-imports.mjs: packaged-resources verification and the
// cross-platform direct-run guard.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkResources, isDirectRun } from "../scripts/check-asar-imports.mjs";

const SCRIPT_PATH = fileURLToPath(new URL("../scripts/check-asar-imports.mjs", import.meta.url));

const REQUIRED_RESOURCES = [
  "host/host.mjs",
  "icon.png",
  "plugin-host/plugin-host.mjs",
  "plugin-host/plugin-protocol.mjs",
  "plugin-host/theme-protocol.mjs",
  "plugin-host/i18n.mjs",
  "plugin-host/locale.mjs",
  "plugin-host/i18n/zh-CN/index.mjs",
  "plugin-host/electron/lib/node-network/transport-host.mjs",
  "plugin-host/electron/lib/node-network/gateway-provider.mjs",
  "plugin-host/gateway/vendor/ws/wrapper.mjs",
  "plugin-kit/acp-plugin-kit.tar.gz",
  "official-plugins/official.ssh-node-transport/plugin.json",
  "official-plugins/official.ssh-node-transport/index.mjs",
  "official-plugins/official.ssh-node-transport/transport.mjs",
  "windows-node-agent/windows-node-agent.mjs",
  "windows-node-agent/deploy-windows-node.mjs",
];

function tempDir(t, prefix = "acp-asar-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Build the minimal ASAR container layout consumed by readAsar(). */
function buildAsar(files) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [filePath, content] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const parts = filePath.split("/");
    let node = header;
    for (const part of parts.slice(0, -1)) {
      node.files[part] ??= { files: {} };
      node = node.files[part];
    }
    node.files[parts.at(-1)] = { size: buffer.length, offset: String(offset) };
    chunks.push(buffer);
    offset += buffer.length;
  }
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  // readAsar computes baseOffset = 8 + headerSize and starts JSON at 16.
  prefix.writeUInt32LE(8 + json.length, 4);
  prefix.writeUInt32LE(json.length, 8);
  prefix.writeUInt32LE(json.length, 12);
  return Buffer.concat([prefix, json, ...chunks]);
}

function writeResourcesLayout(resourcesDir, { asarFiles = {}, missing = [] } = {}) {
  mkdirSync(resourcesDir, { recursive: true });
  writeFileSync(join(resourcesDir, "app.asar"), buildAsar(asarFiles));
  for (const required of REQUIRED_RESOURCES) {
    if (missing.includes(required)) continue;
    const target = join(resourcesDir, required);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `// ${required}\n`);
  }
  return resourcesDir;
}

function makeResources(t, options = {}) {
  const root = tempDir(t);
  return writeResourcesLayout(join(root, "resources"), options);
}

test("check-asar-imports: accepts complete resources and resolves relative imports", async (t) => {
  const resources = makeResources(t, {
    asarFiles: {
      "main.mjs": [
        'import { start } from "./lib/start";',
        'export { helper } from "./lib/helper.js";',
        'const dynamic = await import("./lib/dynamic");',
        'import "pkg";',
        'import fs from "node:fs";',
      ].join("\n"),
      "lib/start.mjs": 'import { x } from "./inner";\nexport const start = 1;\n',
      "lib/inner.js": "export const x = 1;\n",
      "lib/helper.js": "export const helper = 1;\n",
      "lib/side-effect.mjs": 'import "./helper.js";\n',
      "lib/dynamic/index.mjs": "export default 1;\n",
      "lib/index-case.mjs": 'import "./dir";\n',
      "lib/dir/index.js": "export {};\n",
      "lib/cjs-file.cjs": 'const mod = require("node:path");\n',
      "assets/data.json": 'import "./missing.mjs"',
      "node_modules/highlight.js/lib/core.js": 'import "./html_renderer";\n',
    },
  });
  assert.deepEqual(await checkResources(resources), []);
});

test("check-asar-imports: reports missing external resources", async (t) => {
  const resources = makeResources(t, {
    asarFiles: { "main.mjs": "export const ok = 1;\n" },
    missing: ["icon.png", "plugin-host/locale.mjs"],
  });
  assert.deepEqual(await checkResources(resources), [
    "missing external resource: icon.png",
    "missing external resource: plugin-host/locale.mjs",
  ]);
});

test("check-asar-imports: reports escaping and unresolved relative imports", async (t) => {
  const resources = makeResources(t, {
    asarFiles: {
      "entry.mjs": ['import "../outside.mjs";', 'import "./missing.mjs";'].join("\n"),
      "lib/nested.mjs": ['const mod = import("../../escape.mjs");', 'import "./also-missing";'].join("\n"),
      "lib/html-user.mjs": 'import "./html_renderer";\n',
      "node_modules/highlight.js/other.js": 'import "./html_renderer";\n',
    },
  });
  assert.deepEqual(await checkResources(resources), [
    "entry.mjs: relative import escapes asar: ../outside.mjs",
    "entry.mjs: unresolved relative import: ./missing.mjs",
    "lib/nested.mjs: relative import escapes asar: ../../escape.mjs",
    "lib/nested.mjs: unresolved relative import: ./also-missing",
    "lib/html-user.mjs: unresolved relative import: ./html_renderer",
  ]);
});

test("check-asar-imports: rejects a resources directory without app.asar", async (t) => {
  const emptyResources = tempDir(t, "acp-asar-empty-");
  await assert.rejects(checkResources(emptyResources), { code: "ENOENT" });
});

test("check-asar-imports: isDirectRun compares file URLs with encoded paths", (t) => {
  assert.equal(isDirectRun(pathToFileURL(SCRIPT_PATH).href, SCRIPT_PATH), true);
  assert.equal(isDirectRun(pathToFileURL(SCRIPT_PATH).href, `${SCRIPT_PATH}.other`), false);
  assert.equal(isDirectRun(pathToFileURL(SCRIPT_PATH).href, ""), false);
  assert.equal(isDirectRun("file:///other/script.mjs", SCRIPT_PATH), false);

  const root = tempDir(t, "acp asar space-");
  const spacedDir = join(root, "dir with space");
  mkdirSync(spacedDir, { recursive: true });
  const spacedScript = join(spacedDir, "check-asar-imports.mjs");
  copyFileSync(SCRIPT_PATH, spacedScript);
  const spacedUrl = pathToFileURL(spacedScript).href;
  assert.notEqual(spacedUrl, `file://${spacedScript}`);
  assert.equal(isDirectRun(spacedUrl, spacedScript), true);
});

test("check-asar-imports: direct execution runs from a path with spaces and sets exit codes", (t) => {
  const root = tempDir(t, "acp asar run-");
  const spacedDir = join(root, "dir with space");
  mkdirSync(spacedDir, { recursive: true });
  const spacedScript = join(spacedDir, "check-asar-imports.mjs");
  copyFileSync(SCRIPT_PATH, spacedScript);

  const goodResources = writeResourcesLayout(join(root, "good resources"), {
    asarFiles: {
      "entry.mjs": 'import "./lib/a";\n',
      "lib/a.js": "export {};\n",
    },
  });
  const ok = spawnSync(process.execPath, [spacedScript, goodResources], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(ok.error, undefined);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /asar check passed:/);

  const badResources = writeResourcesLayout(join(root, "bad resources"), {
    asarFiles: { "entry.mjs": 'import "./missing.mjs";\n' },
    missing: ["icon.png"],
  });
  const bad = spawnSync(process.execPath, [spacedScript, badResources], {
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(bad.error, undefined);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /ERROR missing external resource: icon\.png/);
  assert.match(bad.stderr, /ERROR entry\.mjs: unresolved relative import: \.\/missing\.mjs/);
});

test("check-asar-imports: direct execution discovers release/*-unpacked and fails loudly without release", (t) => {
  const releaseRoot = tempDir(t, "acp-asar-release-");
  writeResourcesLayout(join(releaseRoot, "release", "linux-unpacked", "resources"), {
    asarFiles: {
      "entry.mjs": 'import "./lib/a.js";\n',
      "lib/a.js": "export {};\n",
    },
  });
  const auto = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: releaseRoot,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(auto.error, undefined);
  assert.equal(auto.status, 0, auto.stderr);
  assert.match(auto.stdout, /asar check passed: .*resources/);

  const noReleaseRoot = tempDir(t, "acp-asar-norelease-");
  const noRelease = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: noReleaseRoot,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(noRelease.error, undefined);
  assert.notEqual(noRelease.status, 0);
  assert.match(noRelease.stderr, /release|ENOENT/);

  const emptyReleaseRoot = tempDir(t, "acp-asar-emptyrelease-");
  mkdirSync(join(emptyReleaseRoot, "release"), { recursive: true });
  const noUnpacked = spawnSync(process.execPath, [SCRIPT_PATH], {
    cwd: emptyReleaseRoot,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(noUnpacked.error, undefined);
  assert.notEqual(noUnpacked.status, 0);
  assert.match(noUnpacked.stderr, /no \*-unpacked directory found/);
});
