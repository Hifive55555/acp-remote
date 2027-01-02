import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PLUGIN_KIT_DIR,
  agentsGuide,
  developmentPrompt,
  preparePluginDevWorkspace,
  readKitArchive,
} from "../electron/lib/plugin-dev.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const kitPath = join(repoRoot, "plugin-kit", "acp-plugin-kit.tar.gz");
const prompt = developmentPrompt;

function writeExecutable(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o755 });
  chmodSync(path, 0o755);
}

test("bundled plugin kit extracts the skill, SDK, CLI and templates", () => {
  const files = readKitArchive(readFileSync(kitPath));
  for (const required of [
    "scripts/plugin.mjs",
    "scripts/template/starter.mjs",
    "sdk/API.md",
    "sdk/plugin.schema.json",
    "skills/acp-remote-plugin/SKILL.md",
    "docs/quickstart.md",
    "runtime/electron/lib/plugins.mjs",
  ]) {
    assert.ok(files.has(required), `kit contains ${required}`);
  }
  assert.throws(() => readKitArchive(Buffer.from("not a gzip archive")), /not a gzip archive/);
});

test("bundled plugin kit matches the sibling acp-remote-extensions sources", {
  skip: !existsSync(resolve(repoRoot, "..", "acp-remote-extensions", "scripts", "kit.mjs")),
}, async () => {
  const extensions = process.env.ACP_REMOTE_EXTENSIONS_DIR
    ? resolve(process.env.ACP_REMOTE_EXTENSIONS_DIR)
    : resolve(repoRoot, "..", "acp-remote-extensions");
  const { developerKit } = await import(pathToFileURL(join(extensions, "scripts", "kit.mjs")).href);
  const expected = developerKit(repoRoot);
  const actual = readFileSync(kitPath);
  assert.ok(
    actual.equals(expected),
    "plugin-kit/acp-plugin-kit.tar.gz is stale; run `node scripts/prepare-plugin-kit.mjs`",
  );
});

test("workspace guide and prompt explain the wrapper, events and safety boundary", () => {
  const guide = agentsGuide();
  assert.match(guide, /acp-plugin-kit\/skills\/acp-remote-plugin\/SKILL\.md/);
  assert.match(guide, /\.\/acp-remote-plugin/);
  assert.match(guide, /ACP_REMOTE_APP|桌面预览/);
  const zh = prompt("zh-CN");
  assert.match(zh, /acp-plugin-kit\/skills\/acp-remote-plugin\/SKILL\.md/);
  assert.match(zh, /\.\/acp-remote-plugin/);
  assert.match(zh, /turn\.completed/);
  assert.match(zh, /已完成 2 个回合/);
  assert.match(prompt("en"), /turn\.completed/);
});

test("prepared workspace runs the real plugin host through the POSIX wrapper and its managed Node", {
  skip: process.platform === "win32",
}, t => {
  const root = mkdtempSync(join(tmpdir(), "acp-plugin-dev-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "ACP Remote Plugins");
  const prepared = preparePluginDevWorkspace({
    kitPath,
    workspaceRoot: workspace,
    mode: "dev",
    desktopDir: repoRoot,
    locale: "zh-CN",
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.workspacePath, workspace);
  assert.ok(existsSync(join(workspace, PLUGIN_KIT_DIR, "scripts", "plugin.mjs")));
  assert.ok(existsSync(join(workspace, "AGENTS.md")));
  assert.ok(existsSync(join(workspace, "acp-remote-plugin.cmd")));

  // Simulate a fresh machine without system Node but with ACP Remote's managed
  // runtime, matching what users get after installing a Harness.
  const home = join(root, "home");
  const marker = join(root, "managed-node-used");
  const nodePath = join(home, ".acp-remote", "runtimes", "node", "24.22.3", "linux-x64", "bin", "node");
  const escapedNode = process.execPath.replace(/'/g, `'\\''`);
  writeExecutable(nodePath, `#!/bin/sh\nprintf '%s' "$1" > '${marker}'\nexec '${escapedNode}' "$@"\n`);
  const env = { ...process.env, HOME: home, PATH: "/usr/bin:/bin", ACP_REMOTE_TEST_MARKER: marker };
  delete env.ACP_REMOTE_NODE;
  delete env.ACP_REMOTE_APP;
  delete env.ACP_REMOTE_DIR;
  const wrapper = join(workspace, "acp-remote-plugin");
  const run = (...args) => execFileSync(wrapper, args, {
    cwd: workspace,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20000,
  });

  run("init", "local.counter", "--template", "counter");
  assert.equal(readFileSync(marker, "utf8"), join(workspace, PLUGIN_KIT_DIR, "scripts", "plugin.mjs"));
  assert.deepEqual(JSON.parse(run("check", "local.counter")).files, ["plugin.json", "index.mjs"]);
  const report = JSON.parse(run(
    "dev",
    "local.counter",
    "--event", "turn.completed",
    "--event", "turn.failed",
    "--event", "turn.cancelled",
    "--event", "turn.completed",
  ));
  assert.equal(report.status, "active");
  assert.equal(report.views.counter.sections[0].text, "已完成 2 个回合");

  // A second preparation refreshes the kit/guide but keeps existing plugins.
  preparePluginDevWorkspace({
    kitPath,
    workspaceRoot: workspace,
    mode: "dev",
    desktopDir: repoRoot,
    locale: "en",
  });
  assert.ok(existsSync(join(workspace, "local.counter", "plugin.json")));
  assert.match(readFileSync(join(workspace, "AGENTS.md"), "utf8"), /English:/);
});

test("packaged wrapper opens the desktop preview through the bundled executable", {
  skip: process.platform === "win32",
}, async t => {
  const root = mkdtempSync(join(tmpdir(), "acp-plugin-open-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, "workspace");
  const argsFile = join(root, "preview-args");
  const fakeApp = join(root, "ACP Remote");
  writeExecutable(fakeApp, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`);
  preparePluginDevWorkspace({
    kitPath,
    workspaceRoot: workspace,
    mode: "packaged",
    appPath: fakeApp,
    locale: "en",
  });
  const env = { ...process.env, ACP_REMOTE_NODE: process.execPath };
  delete env.ACP_REMOTE_APP;
  delete env.ACP_REMOTE_DIR;
  const wrapper = join(workspace, "acp-remote-plugin");
  execFileSync(wrapper, ["init", "local.counter", "--template", "hello"], {
    cwd: workspace,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync(wrapper, ["open", "local.counter"], {
    cwd: workspace,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const deadline = Date.now() + 5000;
  while (!existsSync(argsFile) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.ok(existsSync(argsFile), "fake desktop executable received the preview request");
  assert.equal(
    readFileSync(argsFile, "utf8").trim(),
    `--preview-plugin=${resolve(workspace, "local.counter")}`,
  );
  const batch = readFileSync(join(workspace, "acp-remote-plugin.cmd"), "utf8");
  assert.match(batch, /ACP_REMOTE_APP/);
  assert.match(batch, /plugin\.mjs/);
});
