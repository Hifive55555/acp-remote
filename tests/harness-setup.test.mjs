// Harness installation guidance and per-Host launch settings:
// setup metadata validation, the core-rendered settings page, overriding
// command/args/env for one Host, persistence, and end-to-end installation via
// a Host with a fake npm.

import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HARNESS_SETTINGS_ID,
} from "../electron/lib/plugin-protocol.mjs";
import {
  PluginManager,
  normalizeHarnessSetup,
  normalizePluginHarness,
} from "../electron/lib/plugins.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");
const mockAgentPath = join(repoRoot, "tests/mock-acp-agent.mjs");

function writePlugin(root, dirName, manifest, source, extraFiles = {}) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, main: manifest.main || "index.mjs" }, null, 2),
  );
  writeFileSync(join(dir, "index.mjs"), source || "export default function activate() {}\n");
  for (const [relativePath, content] of Object.entries(extraFiles)) {
    const target = join(dir, relativePath);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function pluginSource(descriptors) {
  return [
    "export default function activate(ctx) {",
    `  const specs = ${JSON.stringify(descriptors, null, 2)};`,
    "  for (const spec of specs) ctx.harnesses.register(spec);",
    "}",
    "",
  ].join("\n");
}

function writeEnabledState(stateDir, pluginIds) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify(
      { version: 1, enabled: Object.fromEntries(pluginIds.map((id) => [id, true])) },
      null,
      2,
    ),
  );
}

function isolateEnv(t, { home, path } = {}) {
  const isolatedHome = home || mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-home-"));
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

const DEMO_SETUP = {
  docs: "https://example.com/demo-harness",
  envHint: "例如 DEMO_HOME=/data/demo；不要填写密钥。",
  envTemplate: "# 示例\n# BASE_URL=https://api.example.com\n# LOG_LEVEL=info",
  install: [
    {
      id: "demo-cli",
      label: "Demo CLI",
      description: "通过 npm 安装 Demo CLI。",
      required: true,
      packages: ["demo-harness-cli"],
    },
  ],
};

function demoDescriptor(overrides = {}) {
  return {
    id: "demo",
    kind: "demo",
    name: "Demo Harness",
    description: "Demo Harness 官方 ACP 适配（demo --acp）",
    command: "demo-harness-missing-command",
    args: ["--acp"],
    versionArgs: ["--version"],
    setup: DEMO_SETUP,
    ...overrides,
  };
}

function writeDemoPlugin(stateDir, descriptor = demoDescriptor()) {
  const pluginId = "test.harness-demo";
  const pluginsRoot = join(stateDir, "plugins");
  writePlugin(
    pluginsRoot,
    "demo",
    {
      id: pluginId,
      name: "Demo Harness 插件",
      version: "1.2.3",
      description: "用于 Harness 设置测试",
      apiVersion: 1,
    },
    pluginSource([descriptor]),
  );
  writeEnabledState(stateDir, [pluginId]);
  return pluginId;
}

function createController(stateDir) {
  return new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
}

function writeFakeNpm(binDir) {
  const script = join(binDir, "npm");
  writeFileSync(
    script,
    [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      "const args = process.argv.slice(2);",
      'const prefixIndex = args.indexOf("--prefix");',
      "if (prefixIndex < 0 || !args[prefixIndex + 1]) {",
      '  console.error("missing --prefix");',
      "  process.exit(2);",
      "}",
      "const prefix = args[prefixIndex + 1];",
      'const bin = path.join(prefix, "node_modules", ".bin");',
      "fs.mkdirSync(bin, { recursive: true });",
      'fs.writeFileSync(path.join(prefix, "installed.json"), JSON.stringify(args, null, 2));',
      'const target = path.join(bin, "demo-harness");',
      'fs.writeFileSync(target, [`#!${process.execPath}`,',
      '  "if (process.argv.includes(\\"--version\\")) { console.log(\\"demo-harness 1.2.3\\"); process.exit(0); }",',
      '  "console.log(\\"demo harness started\\");",',
      '].join("\\n") + "\\n", { mode: 0o755 });',
      'console.log("installed demo-harness");',
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  return script;
}

function findSection(view, type) {
  return (view.sections || []).find((section) => section.type === type);
}

function findFormField(view, name) {
  const form = findSection(view, "form");
  return form?.fields?.find((field) => field.name === name);
}

function isInstallAction(action) {
  return action.id === "install" || String(action.id).startsWith("install:");
}

test("setup metadata: normalized, stripped from Host contributions, and exposes a core settings page", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-manager-"));
  const pluginId = writeDemoPlugin(stateDir);
  const manager = new PluginManager({
    stateDir,
    hostScriptPath: pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());

  const plugin = manager.list().find((item) => item.id === pluginId);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.ok(
    plugin.settings.some((item) => item.id === HARNESS_SETTINGS_ID),
    "command Harnesses get a synthetic Harness setup tab",
  );
  assert.deepEqual(plugin.harnesses, [
    { id: "demo", kind: "demo", name: "Demo Harness", supportsOnlyA: false, adapter: false },
  ]);

  const contributions = manager.harnessContributions();
  assert.equal(contributions.items.length, 1);
  assert.equal("setup" in contributions.items[0].harness, false, "setup is client-only");

  const context = manager.harnessSettingsContext(pluginId);
  assert.equal(context.harnesses.length, 1);
  assert.deepEqual(context.harnesses[0].setup, DEMO_SETUP);
  assert.equal(context.harnesses[0].command, "demo-harness-missing-command");
  assert.deepEqual(context.harnesses[0].args, ["--acp"]);

  // Invalid setup metadata rejects the Harness with an actionable error while
  // the plugin itself stays active.
  const bad = normalizePluginHarness(
    { id: "test.bad", dir: stateDir },
    {
      ...demoDescriptor({ setup: { install: [{ id: "bad", label: "Bad", packages: ["bad;rm"] }] } }),
      id: "bad",
      kind: "bad",
    },
  );
  assert.equal(bad.ok, false);
  assert.match(bad.error, /不是有效的 npm 包名/);

  assert.deepEqual(normalizeHarnessSetup(undefined), { ok: true, value: undefined });
  assert.equal(normalizeHarnessSetup({ docs: "file:///tmp/x" }).ok, false);
  assert.equal(normalizeHarnessSetup({ install: [{ id: "x" }] }).ok, false);
  assert.equal(
    normalizeHarnessSetup({ install: [{ id: "x", label: "X", packages: ["ok", "ok"] }] }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({
      install: [
        {
          id: "x",
          label: "X",
          packages: ["pkg@^1.2.3", "@scope/pkg@~1.0.0", "pkg@>=1.0.0", "pkg@*"],
        },
      ],
    }).ok,
    true,
    "semver range specs accepted by the Host are accepted by plugin metadata too",
  );
  assert.equal(
    normalizeHarnessSetup({ install: [{ id: "x", label: "X", minVersion: 2 }] }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({ install: [{ id: "x", label: "X", minVersion: "latest" }] }).ok,
    false,
  );
  const minVersionSetup = normalizeHarnessSetup({
    install: [{ id: "x", label: "X", minVersion: "v2.17.0", packages: ["pkg"] }],
  });
  assert.equal(minVersionSetup.ok, true);
  assert.equal(minVersionSetup.value.install[0].minVersion, "2.17.0");
});

test("Harness settings: offline guidance, save/load/reset of per-Host launch overrides", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-offline-"));
  const pluginId = writeDemoPlugin(stateDir);
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profileId = controller.getSnapshot().activeProfileId;
  const offline = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(offline.ok, true, offline.error);
  assert.equal(offline.view.title, "Harness 设置");
  const offlineNotice = findSection(offline.view, "notice");
  assert.match(offlineNotice.text, /当前离线/);
  assert.equal(
    offline.view.actions.some(isInstallAction),
    false,
    "install is unavailable while the Host is offline",
  );
  assert.equal(
    offline.view.actions.some((action) => action.id === "probe"),
    false,
  );
  const docsAction = offline.view.actions.find((action) => action.id === "docs");
  assert.equal(docsAction?.openUrl, DEMO_SETUP.docs);
  const list = findSection(offline.view, "list");
  assert.match(list.items[0].subtitle, /npm install -g demo-harness-cli/);
  assert.equal(findFormField(offline.view, "env").type, "textarea");

  // Invalid input is rejected without changing state.
  const invalid = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "save", values: { command: "", args: "", env: "NOT VALID" } },
    {},
  );
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /环境变量行无效/);
  assert.deepEqual(controller.state.harnessSettings, {});

  const saved = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: {
        command: "/opt/demo/bin/demo",
        args: "--profile\nacp --verbose",
        env: "DEMO_HOME=/tmp/demo-home\n# 注释\nEMPTY=\nDEMO_HOME=/tmp/other\n",
      },
    },
    {},
  );
  assert.equal(saved.ok, false, "duplicate env keys are rejected");

  const saved2 = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: {
        command: "/opt/demo/bin/demo",
        args: "--profile\nacp --verbose",
        env: "DEMO_HOME=/tmp/demo-home\n# 注释\nEMPTY=\n",
      },
    },
    {},
  );
  assert.equal(saved2.ok, true, saved2.error);
  assert.deepEqual(controller.state.harnessSettings[profileId], {
    [pluginId]: {
      demo: {
        command: "/opt/demo/bin/demo",
        args: ["--profile", "acp --verbose"],
        env: { DEMO_HOME: "/tmp/demo-home", EMPTY: "" },
      },
    },
  });
  const persisted = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(persisted.harnessSettings[profileId][pluginId].demo.command, "/opt/demo/bin/demo");

  const customized = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(customized.ok, true, customized.error);
  assert.equal(findFormField(customized.view, "command").value, "/opt/demo/bin/demo");
  assert.equal(findFormField(customized.view, "args").value, "--profile\nacp --verbose");
  assert.equal(findFormField(customized.view, "env").value, "DEMO_HOME=/tmp/demo-home\nEMPTY=");
  const statusRows = findSection(customized.view, "rows").items;
  assert.ok(statusRows.some((row) => row.label === "启动设置" && row.value === "已自定义"));
  assert.ok(customized.view.actions.some((action) => action.id === "reset"));

  // Overrides survive a controller restart (state.json).
  controller.dispose();
  const reloaded = createController(stateDir);
  reloaded.load();
  await reloaded.pluginManager.waitReady();
  t.after(() => reloaded.dispose());
  const afterRestart = await reloaded.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(findFormField(afterRestart.view, "command").value, "/opt/demo/bin/demo");

  const reset = await reloaded.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "reset", values: {} },
    {},
  );
  assert.equal(reset.ok, true, reset.error);
  assert.deepEqual(reloaded.state.harnessSettings, {});
  const afterReset = await reloaded.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(findFormField(afterReset.view, "command").value, "");
});

test("Harness settings: explicit automatic environment persists and renders as customized", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-env-auto-"));
  const pluginId = writeDemoPlugin(stateDir, demoDescriptor({ environment: "managed" }));
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profileId = controller.getSnapshot().activeProfileId;
  const before = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(before.ok, true, before.error);
  assert.equal(
    findFormField(before.view, "environment").value,
    "managed",
    "without an override the form shows the plugin default environment",
  );
  const beforeRows = findSection(before.view, "rows").items;
  assert.ok(beforeRows.some((row) => row.label === "启动设置" && row.value === "插件默认值"));
  assert.ok(beforeRows.some((row) => row.label === "运行环境" && row.value === "ACP Remote 托管环境"));

  // Saving the unchanged default must not create a redundant override.
  const unchanged = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "save", values: { environment: "managed", command: "", args: "", env: "" } },
    {},
  );
  assert.equal(unchanged.ok, true, unchanged.error);
  assert.equal(controller.state.harnessSettings[profileId], undefined);

  // Choosing automatic fallback differs from the managed plugin default and
  // must be persisted instead of being dropped.
  const savedAuto = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "save", values: { environment: "auto", command: "", args: "", env: "" } },
    {},
  );
  assert.equal(savedAuto.ok, true, savedAuto.error);
  assert.deepEqual(controller.state.harnessSettings[profileId][pluginId].demo, {
    environment: "auto",
  });
  const persisted = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.deepEqual(persisted.harnessSettings[profileId][pluginId].demo, {
    environment: "auto",
  });

  const after = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(after.ok, true, after.error);
  assert.equal(findFormField(after.view, "environment").value, "auto");
  const rows = findSection(after.view, "rows").items;
  assert.ok(rows.some((row) => row.label === "启动设置" && row.value === "已自定义"));
  assert.match(
    rows.find((row) => row.label === "运行环境")?.value || "",
    /^自动（优先使用 ACP Remote 托管环境/,
  );
  assert.ok(after.view.actions.some((action) => action.id === "reset"));

  const reset = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "reset", values: {} },
    {},
  );
  assert.equal(reset.ok, true, reset.error);
  const afterReset = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(findFormField(afterReset.view, "environment").value, "managed");
  assert.ok(
    findSection(afterReset.view, "rows").items.some(
      (row) => row.label === "启动设置" && row.value === "插件默认值",
    ),
  );
});

test("Harness settings: command and env overrides are pushed to the selected Host", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-host-"));
  isolateEnv(t, { home });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-override-"));
  const pluginId = writeDemoPlugin(
    stateDir,
    demoDescriptor({ env: { DEMO_PLUGIN_ONLY: "plugin", DEMO_SHARED: "plugin" } }),
  );
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  assert.equal(controller.getSnapshot().connection.harnessSyncError, null);
  const profileId = controller.getSnapshot().activeProfileId;
  let hostHarness = controller.connectionFor(profileId).info.harnesses.find((h) => h.id === "demo");
  assert.ok(hostHarness);
  assert.equal(hostHarness.available, false, "the demo command does not exist yet");

  // A missing custom command must not offer "install the default CLI": that
  // cannot fix the override and would loop forever.
  const customMissing = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: { command: "/definitely/missing/custom-demo", args: "", env: "" },
    },
    {},
  );
  assert.equal(customMissing.ok, true, customMissing.error);
  const customView = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(customView.ok, true, customView.error);
  assert.equal(
    customView.view.actions.some(isInstallAction),
    false,
    "one-click install is hidden while a custom command override is set",
  );
  const customNotice = findSection(customView.view, "notice");
  assert.match(customNotice.text, /自定义命令 \/definitely\/missing\/custom-demo/);
  assert.ok(
    customView.view.actions.some((action) => action.id === "reset"),
    "reset is offered for a broken custom command",
  );
  assert.match(
    findSection(customView.view, "list").hint,
    /自定义命令/,
    "the install section explains why one-click install is hidden",
  );

  const installedByHand = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: {
        command: process.execPath,
        args: mockAgentPath,
        env: "DEMO_HARNESS_MODE=acp\nDEMO_SHARED=override",
      },
    },
    {},
  );
  assert.equal(installedByHand.ok, true, installedByHand.error);
  const rt = controller.connectionFor(profileId);
  hostHarness = rt.info.harnesses.find((h) => h.id === "demo");
  assert.equal(hostHarness.command, process.execPath);
  assert.deepEqual(hostHarness.args, ["--acp", mockAgentPath]);
  assert.deepEqual(hostHarness.env, {
    DEMO_PLUGIN_ONLY: "plugin",
    DEMO_SHARED: "override",
    DEMO_HARNESS_MODE: "acp",
  });
  assert.equal(hostHarness.available, true);

  const view = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(view.ok, true, view.error);
  assert.equal(findFormField(view.view, "env").placeholder, DEMO_SETUP.envTemplate);
  const statusRows = findSection(view.view, "rows").items;
  assert.ok(statusRows.some((row) => row.label === "解析到的命令" && row.value === process.execPath));
  assert.ok(statusRows.some((row) => row.label === "状态" && row.value === "就绪"));

  const cleared = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "reset", values: {} },
    {},
  );
  assert.equal(cleared.ok, true, cleared.error);
  hostHarness = controller.connectionFor(profileId).info.harnesses.find((h) => h.id === "demo");
  assert.equal(hostHarness.command, "demo-harness-missing-command");
  assert.equal(hostHarness.available, false);
  assert.equal(existsSync(join(home, ".acp-remote", "harness-tools")), false);
});

test("Harness setup: one-click install runs npm on the Host and discovers the managed CLI", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-install-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  writeFakeNpm(binDir);
  isolateEnv(t, { home, path: binDir });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-install-state-"));
  // The fake npm package installs `demo-harness`; the plugin command must
  // match so Host discovery can resolve it after installation.
  const pluginId = writeDemoPlugin(stateDir, demoDescriptor({ command: "demo-harness" }));
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  assert.equal(controller.getSnapshot().connection.harnessSyncError, null);
  const profileId = controller.getSnapshot().activeProfileId;
  assert.equal(
    controller.connectionFor(profileId).info.capabilities.harnessInstall,
    true,
    "Host 0.6.0 advertises one-click install",
  );

  const before = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(before.ok, true, before.error);
  const installAction = before.view.actions.find(isInstallAction);
  assert.ok(installAction, "a missing Harness exposes its one-click install action");
  assert.match(installAction.label, /Demo CLI/);

  const installed = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: installAction.id,
      values: installAction.values,
    },
    {},
  );
  assert.equal(installed.ok, true, installed.error);

  const managedDir = join(home, ".acp-remote", "harness-tools", pluginId, "demo");
  assert.ok(existsSync(join(managedDir, "node_modules", ".bin", "demo-harness")));
  const npmArgs = JSON.parse(readFileSync(join(managedDir, "installed.json"), "utf8"));
  assert.ok(npmArgs.includes("--prefix"));
  assert.ok(npmArgs.includes("--no-audit"));
  assert.ok(npmArgs.includes("demo-harness-cli"));

  const hostHarness = controller
    .connectionFor(profileId)
    .info.harnesses.find((harness) => harness.id === "demo");
  assert.equal(hostHarness.available, true);
  assert.equal(
    hostHarness.command,
    join(managedDir, "node_modules", ".bin", "demo-harness"),
  );
  assert.equal(hostHarness.version, "demo-harness 1.2.3");

  const after = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(after.ok, true, after.error);
  assert.equal(
    after.view.actions.some(isInstallAction),
    false,
    "the install action disappears once the Harness is ready",
  );
  const rows = findSection(after.view, "rows").items;
  assert.ok(rows.some((row) => row.label === "状态" && row.value === "就绪"));
  const probe = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "probe", values: {} },
    {},
  );
  assert.equal(probe.ok, true, probe.error);
});

test("Harness settings: launch overrides are isolated per Host", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-perhost-"));
  const pluginId = writeDemoPlugin(stateDir);
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const localProfileId = controller.getSnapshot().activeProfileId;
  const secondProfile = {
    id: "second-host",
    name: "第二台 Host",
    mode: "manual",
    alias: "",
    host: "example.invalid",
    port: 22,
    user: "demo",
    identityFile: "/tmp/does-not-matter",
    knownHostsFile: "/tmp/known_hosts",
  };
  controller.state.profiles.push(secondProfile);
  const syncCalls = [];
  const fakeAgent = {
    async request(method, params) {
      if (method === "harness.sync") {
        syncCalls.push(params);
        return { ok: true, harnesses: params.harnesses.map((item) => item.harness.id) };
      }
      if (method === "harness.list") return { harnesses: [], warnings: [] };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  controller.connections.set(secondProfile.id, {
    status: "online",
    profile: secondProfile,
    agent: fakeAgent,
    info: { hostname: "second", platform: "linux", harnesses: [], warnings: [] },
    probe: null,
    harnessSyncError: null,
  });

  // The view exposes a Host selector and defaults to the active Host, while
  // explicit input.profileId targets the second Host.
  const defaultView = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  const hostControl = defaultView.view.controls.find((control) => control.id === "profileId");
  assert.ok(hostControl, "multiple Hosts produce a Host selector");
  assert.equal(hostControl.value, localProfileId);
  assert.equal(hostControl.options.length, 2);
  assert.match(hostControl.options[1].label, /第二台 Host/);

  const saved = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: { command: "/second/bin/demo", args: "--host\nsecond", env: "DEMO_HOST=second" },
    },
    { profileId: secondProfile.id, harnessId: "demo" },
  );
  assert.equal(saved.ok, true, saved.error);

  // Only the second Host's override is stored and synced.
  assert.deepEqual(controller.state.harnessSettings[localProfileId], undefined);
  assert.deepEqual(controller.state.harnessSettings[secondProfile.id], {
    [pluginId]: {
      demo: {
        command: "/second/bin/demo",
        args: ["--host", "second"],
        env: { DEMO_HOST: "second" },
      },
    },
  });
  assert.equal(syncCalls.length, 1);
  const synced = syncCalls[0].harnesses.find((item) => item.pluginId === pluginId);
  assert.equal(synced.harness.command, "/second/bin/demo");
  assert.deepEqual(synced.harness.args, ["--acp", "--host", "second"]);
  assert.equal(synced.harness.env.DEMO_HOST, "second");
  assert.equal("setup" in synced.harness, false, "setup is still stripped before sync");

  const secondView = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {
    profileId: secondProfile.id,
  });
  const rows = findSection(secondView.view, "rows").items;
  assert.ok(rows.some((row) => row.label === "目标 Host" && row.value.includes("第二台 Host")));
  assert.ok(rows.some((row) => row.label === "启动设置" && row.value === "已自定义"));

  // Opening settings on the second Host remembers it as the default target;
  // selecting the local Host explicitly still shows its (empty) override.
  const reopened = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(
    reopened.view.controls.find((control) => control.id === "profileId")?.value,
    secondProfile.id,
    "the last selected Host is remembered as the default",
  );
  assert.equal(findFormField(reopened.view, "command").value, "/second/bin/demo");
  const localView = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {
    profileId: localProfileId,
  });
  assert.equal(findFormField(localView.view, "command").value, "", "the local Host has no override");
  assert.ok(
    findSection(localView.view, "rows").items.some(
      (row) => row.label === "启动设置" && row.value === "插件默认值",
    ),
  );
});

test("Harness settings: a failed Host sync rolls back to the previous override", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-rollback-"));
  const pluginId = writeDemoPlugin(stateDir);
  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profile = {
    id: "flaky-host",
    name: "Flaky Host",
    mode: "manual",
    alias: "",
    host: "flaky.invalid",
    port: 22,
    user: "demo",
    identityFile: "/tmp/does-not-matter",
    knownHostsFile: "/tmp/known_hosts",
  };
  controller.state.profiles.push(profile);
  let failSync = false;
  const fakeAgent = {
    async request(method, params) {
      if (method === "harness.sync") {
        if (failSync) throw new Error("simulated sync failure");
        return { ok: true, harnesses: params.harnesses.map((item) => item.harness.id) };
      }
      if (method === "harness.list") return { harnesses: [], warnings: [] };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  controller.connections.set(profile.id, {
    status: "online",
    profile,
    agent: fakeAgent,
    info: { hostname: "flaky", platform: "linux", harnesses: [], warnings: [] },
    probe: null,
    harnessSyncError: null,
  });

  const saved = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: { command: "/flaky/bin/first", args: "", env: "" },
    },
    { profileId: profile.id, harnessId: "demo" },
  );
  assert.equal(saved.ok, true, saved.error);

  failSync = true;
  const rejected = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    {
      type: "submit",
      id: "save",
      values: { command: "/flaky/bin/second", args: "--broken", env: "BAD=1" },
    },
    { profileId: profile.id, harnessId: "demo" },
  );
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /simulated sync failure/);
  assert.equal(
    controller.state.harnessSettings[profile.id][pluginId].demo.command,
    "/flaky/bin/first",
    "the previously working override is restored after a rejected sync",
  );
  assert.deepEqual(
    controller.connectionFor(profile.id).harnessSyncError,
    "simulated sync failure",
  );
});

test("Harness setup page: generic fallback, adapter-only plugins and disabled plugins", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-fallback-"));
  const pluginsRoot = join(stateDir, "plugins");
  const commandPluginId = "test.command-no-setup";
  const adapterPluginId = "test.adapter-only";
  writePlugin(
    pluginsRoot,
    "command-no-setup",
    {
      id: commandPluginId,
      name: "No Setup Harness",
      version: "1.0.0",
      apiVersion: 1,
    },
    pluginSource([
      {
        id: "no-setup",
        kind: "no-setup",
        name: "No Setup Harness",
        command: "no-setup-missing",
        args: [],
        versionArgs: ["--version"],
      },
    ]),
  );
  writePlugin(
    pluginsRoot,
    "adapter-only",
    {
      id: adapterPluginId,
      name: "Adapter Only",
      version: "1.0.0",
      apiVersion: 1,
    },
    pluginSource([
      {
        id: "adapter-only",
        kind: "adapter-only",
        name: "Adapter Only",
        adapter: { entry: "adapter.mjs" },
      },
    ]),
    { "adapter.mjs": "export function apply() {}\n" },
  );
  writeEnabledState(stateDir, [commandPluginId, adapterPluginId]);

  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const plugins = new Map(controller.getSnapshot().plugins.map((plugin) => [plugin.id, plugin]));
  assert.ok(
    plugins.get(commandPluginId).settings.some((setting) => setting.id === HARNESS_SETTINGS_ID),
    "command Harnesses without setup still get the generic settings page",
  );
  assert.equal(
    plugins.get(adapterPluginId).settings.some((setting) => setting.id === HARNESS_SETTINGS_ID),
    false,
    "adapter-only Harnesses are managed by their own plugin settings",
  );

  const adapterPage = await controller.renderPluginSettings(
    adapterPluginId,
    HARNESS_SETTINGS_ID,
    {},
  );
  assert.equal(adapterPage.ok, false);
  assert.match(adapterPage.error, /没有可配置的 Harness/);

  const generic = await controller.renderPluginSettings(commandPluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(generic.ok, true, generic.error);
  assert.equal(findSection(generic.view, "list"), undefined, "no setup metadata means no install list");
  assert.equal(generic.view.actions.some(isInstallAction), false);
  assert.ok(
    generic.view.sections
      .filter((section) => section.type === "notice")
      .some((section) => /没有提供安装说明/.test(section.text)),
    "a missing command without setup metadata explains the manual fallback",
  );
  assert.ok(findFormField(generic.view, "command"), "launch settings are still editable");

  const disabled = await controller.setPluginEnabled(commandPluginId, false);
  assert.equal(disabled.ok, true, disabled.error);
  const afterDisable = controller.getSnapshot().plugins.find((plugin) => plugin.id === commandPluginId);
  assert.equal(
    afterDisable.settings.some((setting) => setting.id === HARNESS_SETTINGS_ID),
    false,
    "disabled plugins no longer advertise the Harness setup page",
  );
  const disabledPage = await controller.renderPluginSettings(
    commandPluginId,
    HARNESS_SETTINGS_ID,
    {},
  );
  assert.equal(disabledPage.ok, false);
  assert.match(disabledPage.error, /未启用|加载失败/);
});

test("Harness setup page: multi-component install actions and old Hosts without harnessInstall", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-setup-legacy-"));
  const pluginId = "test.two-components";
  const descriptor = demoDescriptor({
    setup: {
      docs: "https://example.com/two",
      install: [
        {
          id: "alpha",
          label: "Alpha CLI",
          description: "First component",
          packages: ["alpha-cli"],
        },
        {
          id: "beta",
          label: "Beta ACP",
          description: "Second component",
          packages: ["beta-acp"],
        },
      ],
    },
  });
  writePlugin(
    join(stateDir, "plugins"),
    "two-components",
    { id: pluginId, name: "Two Components", version: "1.0.0", apiVersion: 1 },
    pluginSource([descriptor]),
  );
  writeEnabledState(stateDir, [pluginId]);

  const controller = createController(stateDir);
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profile = {
    id: "legacy-host",
    name: "Legacy Host",
    mode: "manual",
    alias: "",
    host: "legacy.invalid",
    port: 22,
    user: "demo",
    identityFile: "/tmp/does-not-matter",
    knownHostsFile: "/tmp/known_hosts",
  };
  controller.state.profiles.push(profile);
  const hostHarness = {
    id: "demo",
    kind: "demo",
    name: "Demo Harness",
    pluginId,
    command: "demo-harness-missing-command",
    args: ["--acp"],
    available: false,
    error: "未找到命令 demo-harness-missing-command",
  };
  const rt = {
    status: "online",
    profile,
    agent: { stop() {}, async request() { throw new Error("should not be called"); } },
    info: {
      hostname: "legacy",
      platform: "linux",
      capabilities: { harnessInstall: true },
      harnesses: [hostHarness],
      warnings: [],
    },
    probe: null,
    harnessSyncError: null,
  };
  controller.connections.set(profile.id, rt);

  const multi = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {
    profileId: profile.id,
  });
  assert.equal(multi.ok, true, multi.error);
  const installActions = multi.view.actions.filter(isInstallAction);
  assert.deepEqual(
    installActions.map((action) => action.id),
    ["install:alpha", "install:beta"],
    "each install component gets a unique action id",
  );
  assert.equal(findSection(multi.view, "list").items.length, 2);

  // An old Host (no harnessInstall capability) hides one-click install and
  // explains the manual fallback; direct action calls are refused.
  rt.info.capabilities = {};
  const legacy = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {
    profileId: profile.id,
  });
  assert.equal(legacy.ok, true, legacy.error);
  assert.equal(legacy.view.actions.some(isInstallAction), false);
  assert.ok(legacy.view.actions.some((action) => action.id === "probe"));
  assert.ok(
    legacy.view.sections
      .filter((section) => section.type === "notice")
      .some((section) => section.text.includes("不支持一键安装")),
    "old Hosts show the one-click unsupported warning",
  );
  const denied = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "install:alpha", values: { componentId: "alpha" } },
    { profileId: profile.id },
  );
  assert.equal(denied.ok, false);
  assert.match(denied.error, /不支持包安装/);
});
