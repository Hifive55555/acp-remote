import test from "node:test";
import assert from "node:assert/strict";
import {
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
  applyNetworkProxyEnv,
  hasHttpProxyEnv,
  isValidHttpProxyUrl,
  normalizeNetworkProxy,
  withNodeEnvProxy,
} from "../electron/lib/proxy-env.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { PluginManager } from "../electron/lib/plugins.mjs";
import { InProcessConnection } from "../electron/lib/transport.mjs";
import { cleanupDir, waitForChildExit } from "./helpers.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = fileURLToPath(
  new URL("../electron/lib/plugin-host.mjs", import.meta.url),
);

function setEnv(t, patch) {
  const previous = new Map();
  for (const [key, value] of Object.entries(patch)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function writePlugin(root, dirName, manifest, source) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, main: "index.mjs" }, null, 2),
  );
  writeFileSync(join(dir, "index.mjs"), source);
  return dir;
}

test("withNodeEnvProxy only enables Node's env proxy when a host HTTP(S) proxy is set", () => {
  assert.equal(hasHttpProxyEnv({}), false);
  assert.equal(hasHttpProxyEnv({ ALL_PROXY: "socks5://127.0.0.1:7893" }), false);
  assert.equal(hasHttpProxyEnv({ http_proxy: "  " }), false);
  assert.equal(hasHttpProxyEnv({ HTTPS_PROXY: "http://127.0.0.1:7891" }), true);
  assert.equal(hasHttpProxyEnv({ http_proxy: "http://127.0.0.1:7891" }), true);

  assert.deepEqual(withNodeEnvProxy({ HTTPS_PROXY: "http://127.0.0.1:7891" }), {
    HTTPS_PROXY: "http://127.0.0.1:7891",
    NODE_USE_ENV_PROXY: "1",
  });
  assert.deepEqual(
    withNodeEnvProxy({ HTTPS_PROXY: "http://127.0.0.1:7891", NODE_USE_ENV_PROXY: "0" }),
    { HTTPS_PROXY: "http://127.0.0.1:7891", NODE_USE_ENV_PROXY: "0" },
    "an explicit opt-out must be preserved",
  );
  assert.deepEqual(withNodeEnvProxy({ PATH: "/bin" }), { PATH: "/bin" });
});

test("network proxy settings normalize and apply manual/direct host environments", () => {
  assert.equal(isValidHttpProxyUrl("http://127.0.0.1:7891"), true);
  assert.equal(isValidHttpProxyUrl("https://proxy.example:8443/path"), true);
  assert.equal(isValidHttpProxyUrl("socks5://127.0.0.1:7893"), false);
  assert.equal(isValidHttpProxyUrl("not a url"), false);

  assert.deepEqual(normalizeNetworkProxy(undefined), { mode: "system", url: "" });
  assert.deepEqual(normalizeNetworkProxy({ mode: "manual", url: "http://127.0.0.1:7891" }), {
    mode: "manual",
    url: "http://127.0.0.1:7891",
  });
  assert.deepEqual(normalizeNetworkProxy({ mode: "system", url: "http://127.0.0.1:7891" }), {
    mode: "system",
    url: "http://127.0.0.1:7891",
  });
  assert.deepEqual(normalizeNetworkProxy({ mode: "manual", url: "socks5://127.0.0.1:7893" }), {
    mode: "system",
    url: "",
  });

  const base = {
    PATH: "/bin",
    NO_PROXY: "127.0.0.1,localhost",
    HTTP_PROXY: "http://system:7891",
    HTTPS_PROXY: "http://system:7891",
    http_proxy: "http://system:7891",
    https_proxy: "http://system:7891",
    ALL_PROXY: "socks5://127.0.0.1:7893",
    all_proxy: "socks5://127.0.0.1:7893",
    NODE_USE_ENV_PROXY: "1",
  };
  const systemEnv = { ...base };
  applyNetworkProxyEnv({ mode: "system", url: "" }, systemEnv);
  assert.deepEqual(systemEnv, base);

  const manualEnv = { ...base };
  applyNetworkProxyEnv({ mode: "manual", url: "http://manual:7891" }, manualEnv);
  assert.equal(manualEnv.HTTP_PROXY, "http://manual:7891");
  assert.equal(manualEnv.https_proxy, "http://manual:7891");
  assert.equal(manualEnv.NODE_USE_ENV_PROXY, "1");
  assert.equal(manualEnv.NO_PROXY, "127.0.0.1,localhost");
  assert.equal(manualEnv.ALL_PROXY, undefined);
  assert.equal(manualEnv.all_proxy, undefined);

  const directEnv = { ...base };
  applyNetworkProxyEnv({ mode: "direct", url: "" }, directEnv);
  assert.equal(directEnv.NODE_USE_ENV_PROXY, "0");
  assert.equal(directEnv.HTTP_PROXY, undefined);
  assert.equal(directEnv.https_proxy, undefined);
  assert.equal(directEnv.ALL_PROXY, undefined);
  assert.equal(directEnv.NO_PROXY, "127.0.0.1,localhost");
});

test("InProcessConnection enables the host proxy for local Node children", async (t) => {
  setEnv(t, {
    NODE_USE_ENV_PROXY: undefined,
    HTTPS_PROXY: "http://127.0.0.1:7891",
    NO_PROXY: "127.0.0.1,localhost",
  });
  const connection = new InProcessConnection(process.execPath);
  const child = connection.spawnLocal(process.execPath, [
    "-e",
    'process.stdout.write(JSON.stringify({ flag: process.env.NODE_USE_ENV_PROXY, proxy: process.env.HTTPS_PROXY }))',
  ]);
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => (stdout += chunk));
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout), {
    flag: "1",
    proxy: "http://127.0.0.1:7891",
  });
});

test("the plugin host receives the host proxy opt-in", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-proxy-plugin-"));
  const stateDir = join(root, "state");
  const reportPath = join(root, "plugin-host-env.json");
  const manager = new PluginManager({
    stateDir,
    hostScriptPath: pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  t.after(async () => {
    const hostExit = waitForChildExit(manager.child);
    manager.dispose();
    await hostExit;
    await cleanupDir(root);
  });
  setEnv(t, {
    NODE_USE_ENV_PROXY: undefined,
    HTTPS_PROXY: "http://127.0.0.1:7891",
    NO_PROXY: "127.0.0.1,localhost",
  });
  writePlugin(
    join(stateDir, "plugins"),
    "proxy-plugin",
    { id: "test.proxy", name: "Proxy Test", version: "1.0.0", apiVersion: 1 },
    `
      import { writeFileSync } from "node:fs";
      export default function activate() {
        writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({
          flag: process.env.NODE_USE_ENV_PROXY,
          proxy: process.env.HTTPS_PROXY,
        }));
      }
    `,
  );
  manager.load();
  await manager.waitReady();
  const enabled = await manager.setEnabled("test.proxy", true);
  assert.equal(enabled.ok, true, enabled.error);
  await waitFor(() => existsSync(reportPath));
  assert.deepEqual(JSON.parse(readFileSync(reportPath, "utf8")), {
    flag: "1",
    proxy: "http://127.0.0.1:7891",
  });
});

test("a saved manual proxy becomes part of the environment before the plugin host starts", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-proxy-saved-"));
  const stateDir = join(root, "state");
  const statePath = join(stateDir, "state.json");
  const reportPath = join(root, "controller-plugin-env.json");
  mkdirSync(join(stateDir, "plugins"), { recursive: true });
  writeFileSync(
    statePath,
    JSON.stringify(
      {
        version: 3,
        profiles: [],
        activeProfileId: null,
        connectedProfileIds: [],
        conversations: [],
        harnessSettings: {},
        harnessAutoInstall: {},
        networkProxy: { mode: "manual", url: "http://127.0.0.1:7891" },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify({ version: 1, enabled: { "test.proxy": true } }),
  );
  writePlugin(
    join(stateDir, "plugins"),
    "proxy-plugin",
    { id: "test.proxy", name: "Proxy Test", version: "1.0.0", apiVersion: 1 },
    `
      import { writeFileSync } from "node:fs";
      export default function activate() {
        writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({
          flag: process.env.NODE_USE_ENV_PROXY,
          proxy: process.env.HTTPS_PROXY,
        }));
      }
    `,
  );
  const previous = {
    NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY,
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
  };
  const controller = new Controller({
    statePath,
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  t.after(async () => {
    const hostExit = waitForChildExit(controller.pluginManager.child);
    controller.dispose();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await hostExit;
    await cleanupDir(root);
  });
  delete process.env.NODE_USE_ENV_PROXY;
  process.env.HTTP_PROXY = "http://system-proxy:7891";
  process.env.HTTPS_PROXY = "http://system-proxy:7891";
  controller.load();
  await waitFor(() => existsSync(reportPath));
  assert.deepEqual(JSON.parse(readFileSync(reportPath, "utf8")), {
    flag: "1",
    proxy: "http://127.0.0.1:7891",
  });
  assert.equal(process.env.HTTPS_PROXY, "http://127.0.0.1:7891");
});

test("network proxy settings persist and are exposed in snapshots", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-proxy-state-"));
  const statePath = join(root, "state", "state.json");
  const controller = new Controller({
    statePath,
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  t.after(async () => {
    const hostExit = waitForChildExit(controller.pluginManager.child);
    controller.dispose();
    await hostExit;
    await cleanupDir(root);
  });
  controller.load();
  await controller.pluginManager.waitReady();
  const result = controller.setNetworkProxy({ mode: "manual", url: "http://127.0.0.1:7891" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.networkProxy, { mode: "manual", url: "http://127.0.0.1:7891" });
  assert.deepEqual(controller.getRendererSnapshot().networkProxy, {
    mode: "manual",
    url: "http://127.0.0.1:7891",
  });
  const saved = JSON.parse(readFileSync(statePath, "utf8"));
  assert.deepEqual(saved.networkProxy, { mode: "manual", url: "http://127.0.0.1:7891" });
});
