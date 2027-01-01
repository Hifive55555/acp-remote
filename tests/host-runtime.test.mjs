// Host Node.js runtime probing, managed-runtime fallback and Harness health UX:
// - systemNodeRuntime probes the resolved `node --version` instead of process.version;
// - prerelease / too-old system Node runtimes do not satisfy minNodeVersion;
// - managed Node 24.22.3 is selected and used when the system Node is incompatible;
// - native Node/Electron runtime errors are replaced with localized guidance;
// - failed Harness health checks update the settings state immediately.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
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
import { Controller } from "../electron/lib/controller.mjs";
import { HARNESS_SETTINGS_ID } from "../electron/lib/plugin-protocol.mjs";
import { cleanupDir, waitForChildExit } from "./helpers.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");
const skipOnWindows = process.platform === "win32";

function writeExecutable(file, source) {
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function managedRuntimePaths(home, version = "24.22.3") {
  const osName =
    process.platform === "win32" ? "win" : process.platform === "darwin" ? "darwin" : "linux";
  const nodeArch =
    process.arch === "x64" || process.arch === "arm64"
      ? process.arch
      : process.arch === "arm" && process.platform === "linux"
        ? "armv7l"
        : null;
  if (!nodeArch) return null;
  const base = `node-v${version}-${osName}-${nodeArch}`;
  const root = join(home, ".acp-remote", "runtimes", "node", version, `${osName}-${nodeArch}`);
  const dir = join(root, base);
  const binDir = join(dir, "bin");
  return { root, dir, binDir, node: join(binDir, "node"), npm: join(binDir, "npm") };
}

function fakeNodeSource(version) {
  return [
    "#!/bin/sh",
    'case "$*" in',
    `  *--version*|-v) printf '%s\\n' ${JSON.stringify(version)}; exit 0 ;;`,
    "esac",
    "exit 0",
    "",
  ].join("\n");
}

function startHost({ home, pathDir, env = {} }) {
  const child = spawn(process.execPath, [hostScriptPath], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      PATH: pathDir,
      ACP_REMOTE_LOCALE: "zh-CN",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let sequence = 0;
  const pending = new Map();
  const rejectPending = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === undefined || !pending.has(message.id)) continue;
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const error = new Error(message.error.message || "Host request failed");
        error.code = message.error.code;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
    }
  });
  child.on("exit", (code, signal) => {
    rejectPending(new Error(`Host exited (${code ?? signal}): ${stderr.trim()}`));
  });
  child.on("error", (error) => rejectPending(error));

  const request = (method, params = {}, { timeoutMs = 60000 } = {}) =>
    new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        reject(new Error(`Host is not running: ${stderr.trim()}`));
        return;
      }
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Host request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        finish();
      }, 3000);
      timer.unref?.();
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });
  };
  return { request, stop, child, stderr: () => stderr };
}

test(
  "host probes the resolved system node --version and rejects prerelease runtimes below minNodeVersion",
  { skip: skipOnWindows, timeout: 60000 },
  async (t) => {
    // Keep the minimum above the Host's own Node runtime so the fallback to
    // process.execPath is also incompatible on every Node version.
    const minimumNodeVersion = `${Number(process.versions.node.split(".")[0]) + 1}.0.0`;
    const minimumNodePattern = new RegExp(minimumNodeVersion.replace(/\./g, "\\."));
    const home = mkdtempSync(join(tmpdir(), "acp-remote-runtime-probe-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    const fakeVersion = "v27.0.0-alpha.9.9.9";
    writeExecutable(join(binDir, "node"), fakeNodeSource(fakeVersion));
    const systemNpmLog = join(home, "system-npm.log");
    writeExecutable(
      join(binDir, "npm"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(systemNpmLog)}\nexit 9\n`,
    );
    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      await cleanupDir(home);
    });

    const host = startHost({ home, pathDir: binDir });
    hosts.push(host);
    const hello = await host.request("hello");
    assert.equal(hello.nodeRuntime.source, "system");
    assert.equal(hello.nodeRuntime.available, true);
    assert.equal(hello.nodeRuntime.node, join(binDir, "node"));
    assert.equal(
      hello.nodeRuntime.version,
      fakeVersion,
      "reported version must come from the resolved node binary, not process.version",
    );
    assert.notEqual(hello.nodeRuntime.version, process.version);

    const adapterSource = 'console.log("adapter");\n';
    await host.request("harness.sync", {
      harnesses: [
        {
          pluginId: "test.runtime",
          pluginVersion: "0.6.1",
          minNodeVersion: minimumNodeVersion,
          harness: {
            id: "dsh",
            kind: "dsh",
            name: "DeepSeek Harness",
            environment: "system",
            args: [],
            versionArgs: ["--version"],
            adapter: { entry: "adapter.mjs" },
            supportsOnlyA: false,
          },
          files: [
            {
              path: "adapter.mjs",
              content: adapterSource,
              sha256: sha256(adapterSource),
            },
          ],
        },
      ],
    });
    const listed = await host.request("harness.list");
    assert.equal(listed.nodeRuntime.available, false);
    assert.equal(listed.nodeRuntime.source, "system");
    assert.equal(listed.nodeRuntime.version, fakeVersion);
    assert.match(listed.nodeRuntime.error || "", minimumNodePattern);
    const listedDsh = listed.harnesses.find((harness) => harness.id === "dsh");
    assert.equal(listedDsh.runtime.compatible, false);
    assert.match(listedDsh.runtime.error || "", minimumNodePattern);

    await assert.rejects(
      host.request("harness.install", {
        pluginId: "test.runtime",
        harnessId: "dsh",
        packages: ["fake-pkg@1.0.0"],
        environment: "system",
        minNodeVersion: minimumNodeVersion,
      }),
      (error) => {
        assert.equal(error.code, "EUNSUPPORTED");
        assert.match(error.message, /v27\.0\.0-alpha\.9\.9\.9/);
        assert.match(error.message, minimumNodePattern);
        assert.match(error.message, /Node\.js/);
        return true;
      },
    );
    assert.equal(existsSync(systemNpmLog), false, "an incompatible system runtime must not run npm");
  },
);

test(
  "host prefers the managed Node runtime for minNodeVersion when system Node is incompatible",
  { skip: skipOnWindows, timeout: 60000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-runtime-managed-home-"));
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    writeExecutable(join(binDir, "node"), fakeNodeSource("v27.0.0-alpha.0.5.0"));
    const systemNpmLog = join(home, "system-npm.log");
    writeExecutable(
      join(binDir, "npm"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(systemNpmLog)}\nexit 9\n`,
    );
    const managed = managedRuntimePaths(home, "24.22.3");
    assert.ok(managed, "test platform has a supported managed Node target");
    mkdirSync(managed.binDir, { recursive: true });
    writeExecutable(managed.node, fakeNodeSource("v24.22.3"));
    const managedNpmLog = join(home, "managed-npm.log");
    writeExecutable(
      managed.npm,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(managedNpmLog)}\nexit 0\n`,
    );
    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      await cleanupDir(home);
    });

    const host = startHost({ home, pathDir: binDir });
    hosts.push(host);
    const pluginId = "test.runtime";
    const adapterSource = 'console.log("adapter");\n';
    await host.request("harness.sync", {
      harnesses: [
        {
          pluginId,
          pluginVersion: "0.6.1",
          minNodeVersion: "24.22.3",
          harness: {
            id: "dsh",
            kind: "dsh",
            name: "DeepSeek Harness",
            environment: "managed",
            args: [],
            versionArgs: ["--version"],
            adapter: { entry: "adapter.mjs" },
            supportsOnlyA: false,
          },
          files: [
            {
              path: "adapter.mjs",
              content: adapterSource,
              sha256: sha256(adapterSource),
            },
          ],
        },
      ],
    });

    const installed = await host.request("harness.install", {
      pluginId,
      harnessId: "dsh",
      packages: ["fake-pkg@1.0.0"],
    });
    assert.deepEqual(installed, {
      ok: true,
      dir: join(home, ".acp-remote", "harness-tools", pluginId, "dsh"),
      packages: ["fake-pkg@1.0.0"],
    });
    assert.equal(existsSync(systemNpmLog), false, "system npm must not be used");
    assert.ok(existsSync(managedNpmLog), "managed npm should be used for the install");
    assert.ok(readFileSync(managedNpmLog, "utf8").includes("--prefix"));

    const listed = await host.request("harness.list");
    assert.equal(listed.nodeRuntime.source, "managed");
    assert.equal(listed.nodeRuntime.available, true);
    assert.equal(listed.nodeRuntime.version, "24.22.3");
    const dsh = listed.harnesses.find((harness) => harness.id === "dsh");
    assert.equal(dsh.available, true);
    assert.equal(dsh.command, managed.node, "adapter must run under the managed Node binary");
    assert.equal(dsh.minNodeVersion, "24.22.3");
    assert.equal(dsh.runtime.source, "managed");
    assert.equal(dsh.runtime.compatible, true);
  },
);

test(
  "host replaces raw native adapter errors with localized runtime guidance",
  { skip: skipOnWindows, timeout: 60000 },
  async (t) => {
    const home = mkdtempSync(join(tmpdir(), "acp-remote-runtime-native-home-"));
    const emptyBin = join(home, "empty-bin");
    mkdirSync(emptyBin, { recursive: true });
    const hosts = [];
    t.after(async () => {
      for (const host of hosts) await host.stop();
      await cleanupDir(home);
    });

    const adapterSource = [
      "const raw = \"dsh: host preparation failed: node-addon-require-builtin unsupported: Unsupported/no-getter (x64 sysv getter is not a recognized this->field accessor (wide-window retry: x64 sysv getter is not a recognized this->field accessor)) } } }\";",
      "if (process.argv.includes(\"--version\")) { console.log(\"0.4.0-rc.2\"); process.exit(0); }",
      "process.stderr.write(raw + \"\\n\");",
      "process.exit(1);",
      "",
    ].join("\n");
    const host = startHost({ home, pathDir: emptyBin });
    hosts.push(host);
    const pluginId = "test.runtime-native";
    await host.request("harness.sync", {
      harnesses: [
        {
          pluginId,
          pluginVersion: "0.6.1",
          harness: {
            id: "dsh",
            kind: "dsh",
            name: "DeepSeek Harness",
            environment: "auto",
            args: [],
            versionArgs: ["--version"],
            adapter: { entry: "adapter.mjs" },
            supportsOnlyA: false,
          },
          files: [
            {
              path: "adapter.mjs",
              content: adapterSource,
              sha256: sha256(adapterSource),
            },
          ],
        },
      ],
    });
    const listed = await host.request("harness.list");
    const dsh = listed.harnesses.find((harness) => harness.id === "dsh");
    assert.equal(dsh.version, "0.4.0-rc.2");
    const workspace = join(home, "workspace");
    mkdirSync(workspace, { recursive: true });
    await assert.rejects(
      host.request("session.create", {
        harnessId: "dsh",
        cwd: workspace,
        envAllow: "B",
        clientBridge: false,
      }),
      (error) => {
        assert.equal(error.code, "EACP_DISCONNECTED");
        assert.match(error.message, /Node\.js/);
        assert.match(error.message, /不兼容/);
        assert.match(error.message, /Harness 设置/);
        assert.equal(error.message.includes("node-addon-require-builtin"), false);
        assert.equal(error.message.includes("x64 sysv getter"), false);
        assert.equal(error.message.includes("vptr_image"), false);
        return true;
      },
    );
  },
);

function writeRuntimeHealthPlugin(stateDir) {
  const pluginId = "test.runtime-health";
  const pluginsRoot = join(stateDir, "plugins");
  const dir = join(pluginsRoot, "runtime-health");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify(
      {
        id: pluginId,
        name: "Runtime Health Plugin",
        version: "1.0.0",
        apiVersion: 1,
        main: "index.mjs",
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(dir, "index.mjs"),
    [
      "export default function activate(ctx) {",
      "  ctx.harnesses.register({",
      "    environment: 'managed',",
      "    id: 'dsh',",
      "    kind: 'dsh',",
      "    name: 'DeepSeek Harness',",
      "    adapter: { entry: 'adapter.mjs' },",
      "    args: [],",
      "    versionArgs: ['--version'],",
      "    supportsOnlyA: false,",
      "    setup: {",
      "      install: [{",
      "        id: 'dsh-cli',",
      "        label: 'DSH CLI',",
      "        required: true,",
      "        minNodeVersion: '24.22.3',",
      "        packages: ['@deepseek-ai/dsh'],",
      "      }],",
      "    },",
      "  });",
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(join(dir, "adapter.mjs"), "export default {};\n");
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify({ version: 1, enabled: { [pluginId]: true } }, null, 2),
  );
  return pluginId;
}

function healthRows(view) {
  return view.sections.find((section) => section.type === "rows").items;
}

test("Harness health: incompatible runtime blocks health probes and updates the status row", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-health-home-"));
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-health-state-"));
  const pluginId = writeRuntimeHealthPlugin(stateDir);
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0-beta.12",
    locale: "zh-CN",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(async () => {
    const pluginHost = controller.pluginManager.child;
    controller.dispose();
    await waitForChildExit(pluginHost);
    await cleanupDir(home);
    await cleanupDir(stateDir);
  });

  const profileId = controller.getSnapshot().activeProfileId;
  const profile = controller.state.profiles.find((item) => item.id === profileId);
  let sessionCreateCalls = 0;
  const rawNativeError =
    "harness 进程已退出 (code=1, signal=null): vptr_image: '', status: 'Unsupported/no-getter', node-addon-require-builtin unsupported";
  let nextSessionError = null;
  let nextSessionErrorCode = "EACP_DISCONNECTED";
  const agent = {
    async request(method) {
      if (method === "session.create") {
        sessionCreateCalls += 1;
        throw Object.assign(new Error(nextSessionError || "unexpected session.create"), {
          code: nextSessionErrorCode,
        });
      }
      if (method === "session.close") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  const hostHarness = {
    id: "dsh",
    kind: "dsh",
    name: "DeepSeek Harness",
    source: "plugin",
    pluginId,
    command: "/system/bin/node",
    args: [],
    versionArgs: ["--version"],
    available: true,
    version: "0.4.0-rc.2",
    environment: "managed",
    minNodeVersion: "24.22.3",
    supportsOnlyA: false,
    runtime: {
      source: "system",
      version: "v27.0.0-alpha.0.5.0",
      available: true,
      compatible: false,
      requiredVersion: "24.22.3",
    },
  };
  const info = {
    hostname: "test-host",
    platform: "linux",
    arch: "x64",
    node: "v27.0.0-alpha.0.5.0",
    home,
    hostVersion: "0.7.0",
    protocol: 2,
    capabilities: { harnessInstall: true },
    nodeRuntime: {
      environment: "auto",
      source: "system",
      available: true,
      node: "/system/bin/node",
      npm: "/system/bin/npm",
      version: "v27.0.0-alpha.0.5.0",
      managedDir: join(home, ".acp-remote", "runtimes", "node", "24.22.3", "linux-x64"),
    },
    harnesses: [hostHarness],
    warnings: [],
  };
  controller.connections.set(profileId, {
    status: "online",
    profile,
    agent,
    info,
    probe: null,
    harnessSyncError: null,
  });

  const before = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  assert.equal(before.ok, true, before.error);
  const beforeRows = healthRows(before.view);
  assert.ok(beforeRows.some((row) => row.label === "状态" && row.value !== "就绪"));
  assert.ok(
    beforeRows.some(
      (row) => row.label === "Node.js 运行时" && row.value.includes("v27.0.0-alpha.0.5.0"),
    ),
    "the settings page reports the true probed system Node version",
  );
  assert.ok(beforeRows.some((row) => row.label === "健康状态" && row.value === "尚未检查"));
  assert.ok(
    before.view.sections.some(
      (section) =>
        section.type === "notice" &&
        /24\.22\.3/.test(section.text) &&
        /Node\.js/.test(section.text),
    ),
  );

  const health = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "health", values: {} },
    {},
  );
  assert.equal(health.ok, false);
  assert.equal(health.health.status, "degraded");
  assert.match(health.error, /24\.22\.3/);
  assert.match(health.error, /Node\.js/);
  assert.equal(sessionCreateCalls, 0, "an incompatible runtime must not launch the Harness");
  const stored = controller.state.harnessHealth;
  assert.equal(Object.values(stored)[0].status, "degraded");
  assert.ok(Object.values(stored)[0].checkedAt);

  const after = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  const afterRows = healthRows(after.view);
  const healthRow = afterRows.find((row) => row.label === "健康状态");
  assert.match(healthRow.value, /降级/);
  assert.match(healthRow.value, /24\.22\.3/);
  assert.equal(healthRow.value.includes("尚未检查"), false);

  const draft = await controller.configureNewConversation({ harnessId: "dsh" }, [], null);
  assert.equal(draft.ok, false);
  assert.match(draft.error, /24\.22\.3/);
  assert.equal(draft.errorInfo?.kind, "harness-runtime");
  assert.equal(sessionCreateCalls, 0);

  // With a compatible managed runtime the probe runs, and raw native errors
  // from the adapter are replaced by localized guidance in health state.
  info.nodeRuntime = {
    environment: "auto",
    source: "managed",
    available: true,
    node: "/managed/bin/node",
    npm: "/managed/bin/npm",
    version: "24.22.3",
    managedDir: join(home, ".acp-remote", "runtimes", "node", "24.22.3", "linux-x64"),
  };
  hostHarness.runtime = {
    source: "managed",
    version: "24.22.3",
    available: true,
    compatible: true,
    requiredVersion: "24.22.3",
  };
  nextSessionError = rawNativeError;
  const failed = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "health", values: {} },
    {},
  );
  assert.equal(failed.ok, false);
  assert.equal(sessionCreateCalls, 1);
  assert.equal(failed.health.status, "degraded");
  assert.match(failed.health.error, /Harness CLI 与当前 Node\.js 运行时版本不兼容/);
  assert.match(failed.health.error, /Harness 设置/);
  assert.equal(failed.health.error.includes("vptr_image"), false);
  assert.equal(failed.health.error.includes("node-addon-require-builtin"), false);
  const afterNative = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  const nativeHealthRow = healthRows(afterNative.view).find((row) => row.label === "健康状态");
  assert.match(nativeHealthRow.value, /降级/);
  assert.match(nativeHealthRow.value, /Harness CLI 与当前 Node\.js 运行时版本不兼容/);
  assert.equal(nativeHealthRow.value.includes("vptr_image"), false);

  // A DSH bridge activation failure surfaces its stderr diagnostics in the
  // health row and the first-conversation draft instead of a generic timeout.
  nextSessionErrorCode = "EACP_BRIDGE";
  nextSessionError =
    "Harness ACP 桥接入口未能激活：acp-remote-bridge: failed to import: Error [ERR_REQUIRE_ESM_RACE_CONDITION]: Cannot require() ES Module /tmp/node_modules/@deepseek-ai/dsh-agent/lib/index.js because it is not yet fully loaded.。请更新或重新安装 Harness 插件后重试。";
  const bridgeHealth = await controller.pluginSettingsAction(
    pluginId,
    HARNESS_SETTINGS_ID,
    { type: "submit", id: "health", values: {} },
    {},
  );
  assert.equal(bridgeHealth.ok, false);
  assert.equal(bridgeHealth.health.status, "degraded");
  assert.match(bridgeHealth.health.error, /桥接入口未能激活/);
  assert.match(bridgeHealth.health.error, /ERR_REQUIRE_ESM_RACE_CONDITION/);
  assert.equal(bridgeHealth.health.error.includes("initialize 超时"), false);
  const afterBridge = await controller.renderPluginSettings(pluginId, HARNESS_SETTINGS_ID, {});
  const bridgeHealthRow = healthRows(afterBridge.view).find((row) => row.label === "健康状态");
  assert.match(bridgeHealthRow.value, /降级/);
  assert.match(bridgeHealthRow.value, /桥接入口未能激活/);
  assert.match(bridgeHealthRow.value, /ERR_REQUIRE_ESM_RACE_CONDITION/);
  assert.equal(bridgeHealthRow.value.includes("initialize 超时"), false);
  const bridgeDraft = await controller.configureNewConversation({ harnessId: "dsh" }, [], null);
  assert.equal(bridgeDraft.ok, false);
  assert.equal(bridgeDraft.errorInfo?.kind, "harness-bridge");
  assert.match(bridgeDraft.errorInfo?.title || "", /桥接入口未能激活/);
  assert.match(bridgeDraft.errorInfo?.hint || "", /official\.harness-dsh/);
});
