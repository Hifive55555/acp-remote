// Cross-branch integration: lifecycle claims and streaming message events
// must cooperate in the controller, and the hardened Electron main process
// must still expose (and validate) every IPC the preload calls, including the
// streaming additions (renderer snapshot, on-demand messages, message events).
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { buildContentSecurityPolicy } from "../electron/lib/security-policy.mjs";

const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function isolateHome(t, prefix) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  return home;
}

test("integration: concurrent sendPrompt still emits streaming message events", { timeout: 60000 }, async (t) => {
  isolateHome(t, "acp-remote-int-home-");
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-int-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: HOST_SCRIPT,
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: mkdtempSync(join(tmpdir(), "acp-remote-int-ws-")),
    title: "integration",
  });
  assert.equal(created.ok, true, created.error);

  const events = [];
  const states = [];
  controller.on("conversation-message", (event) => events.push(event));
  controller.on("state", (snapshot) => states.push(snapshot));

  const [first, second] = await Promise.all([
    controller.sendPrompt(created.id, "first message"),
    controller.sendPrompt(created.id, "second message"),
  ]);
  const results = [first, second];
  assert.equal(results.filter((r) => r.ok).length, 1, "only one concurrent prompt may start");
  const rejected = results.find((r) => !r.ok);
  assert.match(rejected.error || "", /正在启动/, "the duplicate prompt is rejected while starting");

  await waitFor(() => {
    const c = controller.findConversation(created.id);
    const assistant = (c?.messages || []).find(
      (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text" && b.text.length > 0),
    );
    return c && c.status === "idle" && assistant ? c : null;
  });
  const conv = controller.findConversation(created.id);
  const userMessages = conv.messages.filter((m) => m.role === "user");
  assert.equal(userMessages.length, 1, "the rejected prompt must not add a user message");
  const assistant = conv.messages.find(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );

  // Message events are coalesced and flushed on a short timer, so wait for the
  // streaming event before asserting on them.
  await waitFor(() =>
    events.some(
      (event) =>
        event.conversationId === created.id && event.message?.id === assistant.id,
    ),
  );

  // The winning prompt's user message and the streaming assistant updates
  // both reached the renderer event channel.
  assert.ok(
    events.some((event) => event.conversationId === created.id && event.message?.id === userMessages[0].id),
    "the user message was emitted as a message event",
  );
  assert.ok(
    events.some(
      (event) =>
        event.conversationId === created.id &&
        event.message?.id === assistant.id &&
        (event.message.blocks || []).some((b) => b.type === "text"),
    ),
    "the assistant message was emitted as it streamed",
  );

  // The renderer snapshot omits message bodies and carries their count; the
  // full snapshot / on-demand API still expose the complete history.
  const renderer = controller.getRendererSnapshot();
  const rendererConv = renderer.conversations.find((c) => c.id === created.id);
  assert.equal("messages" in rendererConv, false);
  assert.equal(rendererConv.messageCount, conv.messages.length);
  assert.ok(
    states.every((snapshot) =>
      snapshot.conversations.every((c) => !Array.isArray(c.messages) || c.messages.length === 0),
    ),
    "state events never carry full message histories",
  );
  const fetched = controller.getConversationMessages(created.id);
  assert.equal(fetched.ok, true);
  assert.equal(fetched.messages.length, conv.messages.length);
  assert.ok(fetched.revision > 0, "the message revision advanced");

  // Persisted-message cache entries stay compact fingerprints even while the
  // streaming event path runs (no second copy of full JSON per message).
  const cache = controller.persistedMessages.get(created.id);
  assert.ok(cache && cache.size > 0);
  for (const value of cache.values()) {
    assert.equal(typeof value, "string");
    assert.ok(value.length <= 32, `cache entry should be a short fingerprint, got ${value.length} chars`);
  }
});

// ---------------------------------------------------------------------------
// main.mjs + preload.cjs: exercise the real IPC wiring with a mocked Electron.
// ---------------------------------------------------------------------------

test(
  "integration: main.mjs IPC is validated, wired to streaming APIs, and guarded",
  {
    timeout: 60000,
    // module.registerHooks() landed in Node 22.15 / 23.5; older 22.x releases
    // that package.json still allows skip this Electron-main wiring test.
    skip: typeof nodeModule.registerHooks !== "function" ? "node:module registerHooks unavailable" : false,
  },
  async (t) => {
  const state = {
    handlers: new Map(),
    ipcOn: new Map(),
    appListeners: new Map(),
    windows: [],
    sent: [],
    userData: mkdtempSync(join(tmpdir(), "acp-remote-int-userdata-")),
    locked: false,
    opened: [],
    clipboardWrites: [],
    onHeaders: null,
    windowOptions: null,
    applicationMenu: undefined,
    controller: null,
    loadedFile: false,
  };
  globalThis.__acpTestElectron = state;

  const mockElectron = `
    const state = globalThis.__acpTestElectron;
    export const app = {
      setName() {},
      getVersion() { return "0.1.0-beta.1"; },
      getPath() { return state.userData; },
      getLocale() { return "en-US"; },
      getPreferredSystemLanguages() { return ["en-US"]; },
      get isPackaged() { return false; },
      requestSingleInstanceLock() { state.locked = true; return true; },
      whenReady() { return Promise.resolve(); },
      on(event, fn) {
        const list = state.appListeners.get(event) || [];
        list.push(fn);
        state.appListeners.set(event, list);
      },
      quit() {},
    };
    export const ipcMain = {
      handle(channel, fn) { state.handlers.set(channel, fn); },
      on(channel, fn) { state.ipcOn.set(channel, fn); },
    };
    export const session = {
      defaultSession: { webRequest: { onHeadersReceived(fn) { state.onHeaders = fn; } } },
    };
    export const shell = {
      openExternal: async (url) => { state.opened.push(url); },
    };
    export const clipboard = {
      readText() { return state.clipboardWrites.at(-1) || ""; },
      writeText(text) { state.clipboardWrites.push(text); },
    };
    export const safeStorage = {
      isEncryptionAvailable() { return false; },
    };
    export const Menu = {
      setApplicationMenu(menu) { state.applicationMenu = menu; },
      buildFromTemplate(template) { return template; },
    };
    export const dialog = {
      showOpenDialog: async (_, options) => {
        state.picker = options;
        return { canceled: !state.selection, filePaths: state.selection ? [state.selection] : [] };
      },
      showMessageBox: async (_, options) => {
        state.confirm = options;
        return { response: state.approvePlugin ? 1 : 0 };
      },
    };
    export class BrowserWindow {
      constructor(options) {
        state.windowOptions = options;
        this.webContents = {
          send(channel, payload) { state.sent.push([channel, payload]); },
          on() {},
          setWindowOpenHandler() {},
          loadFile() {},
          loadURL() {},
        };
        state.windows.push(this);
      }
      once() {}
      on() {}
      show() {}
      focus() {}
      restore() {}
      loadFile() { state.loadedFile = true; }
      loadURL() { state.loadedFile = true; }
      isMinimized() { return false; }
      isVisible() { return true; }
      isDestroyed() { return false; }
      static getAllWindows() { return state.windows; }
    }
  `;

  // Capture the Controller instance created by main.mjs while keeping the real
  // implementation, so the test can verify event forwarding to the window.
  const realControllerUrl = pathToFileURL(
    fileURLToPath(new URL("../electron/lib/controller.mjs", import.meta.url)),
  ).href;
  const wrapperDir = mkdtempSync(join(tmpdir(), "acp-remote-int-wrapper-"));
  const wrapperPath = join(wrapperDir, "controller-wrapper.mjs");
  writeFileSync(
    wrapperPath,
    `import { Controller as Base } from ${JSON.stringify(realControllerUrl)};\n` +
      `export class Controller extends Base {\n` +
      `  constructor(...args) {\n` +
      `    super(...args);\n` +
      `    globalThis.__acpTestElectron.controller = this;\n` +
      `  }\n` +
      `}\n`,
  );

  const hooks = nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "electron") return { url: "electron:mock", shortCircuit: true };
      if (
        specifier === "./lib/controller.mjs" &&
        String(context.parentURL || "").endsWith("/electron/main.mjs")
      ) {
        return { url: pathToFileURL(wrapperPath).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "electron:mock") {
        return { format: "module", source: mockElectron, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });

  const previousStateDir = process.env.ACP_REMOTE_STATE_DIR;
  const previousNoAuto = process.env.ACP_REMOTE_NO_AUTOCONNECT;
  const previousDevUrl = process.env.VITE_DEV_SERVER_URL;
  process.env.ACP_REMOTE_STATE_DIR = state.userData;
  process.env.ACP_REMOTE_NO_AUTOCONNECT = "1";
  delete process.env.VITE_DEV_SERVER_URL;
  isolateHome(t, "acp-remote-int-main-home-");

  t.after(() => {
    hooks.deregister?.();
    delete globalThis.__acpTestElectron;
    if (previousStateDir === undefined) delete process.env.ACP_REMOTE_STATE_DIR;
    else process.env.ACP_REMOTE_STATE_DIR = previousStateDir;
    if (previousNoAuto === undefined) delete process.env.ACP_REMOTE_NO_AUTOCONNECT;
    else process.env.ACP_REMOTE_NO_AUTOCONNECT = previousNoAuto;
    if (previousDevUrl === undefined) delete process.env.VITE_DEV_SERVER_URL;
    else process.env.VITE_DEV_SERVER_URL = previousDevUrl;
  });

  await import(pathToFileURL(fileURLToPath(new URL("../electron/main.mjs", import.meta.url))).href);
  await waitFor(
    () => state.handlers.size > 0 && state.controller && state.windows.length > 0 && state.loadedFile,
  );

  // Security policy: single instance lock, CSP header, sandboxed window,
  // navigation guard registered (will-navigate handler).
  assert.equal(state.locked, true, "the app takes the single-instance lock");
  assert.equal(state.windowOptions.webPreferences.sandbox, true, "renderer sandbox stays enabled");
  assert.equal(state.windowOptions.webPreferences.contextIsolation, true);
  assert.equal(state.windowOptions.webPreferences.nodeIntegration, false);
  assert.equal(
    state.windowOptions.minWidth,
    320,
    "the window minimum width matches the full-width sidebar layout",
  );
  assert.equal(state.applicationMenu, null, "production clears Electron's default menu accelerators");
  assert.equal(typeof state.onHeaders, "function", "CSP response hook is installed");
  let cspResponse = null;
  state.onHeaders(
    { resourceType: "mainFrame", responseHeaders: { "Content-Security-Policy": ["old-policy"] } },
    (result) => {
      cspResponse = result;
    },
  );
  assert.equal(
    cspResponse.responseHeaders["Content-Security-Policy"][0],
    buildContentSecurityPolicy({ devServerUrl: null }),
    "main frame gets the production CSP header",
  );

  // Every channel preload invokes must be registered, and every channel
  // preload listens on must be sent by main.mjs.
  const preload = readFileSync(fileURLToPath(new URL("../electron/preload.cjs", import.meta.url)), "utf8");
  const invokeChannels = [...preload.matchAll(/ipcRenderer\.invoke\("([^"]+)"/g)].map((m) => m[1]);
  assert.ok(invokeChannels.length > 10);
  for (const channel of invokeChannels) {
    assert.ok(state.handlers.has(channel), `preload invoke channel ${channel} has a main handler`);
  }
  assert.ok(invokeChannels.includes("conversation:getMessages"), "preload exposes the on-demand messages IPC");
  assert.ok(invokeChannels.includes("app:fonts"), "preload exposes the system fonts IPC");
  assert.ok(preload.includes("conversation-message"), "preload listens for message events");
  assert.ok(
    preload.includes('ipcRenderer.sendSync("app:systemLanguages")'),
    "preload reads the system language list synchronously before first paint",
  );
  const localeHandler = state.ipcOn.get("app:systemLanguages");
  assert.equal(typeof localeHandler, "function", "the locale sync channel has a main handler");
  const localeEvent = { returnValue: null };
  localeHandler(localeEvent);
  assert.ok(Array.isArray(localeEvent.returnValue));
  assert.ok(localeEvent.returnValue.includes("en-US"), "the mock system locale reaches the renderer");
  assert.equal(localeEvent.returnValue[0], "zh-CN", "the launch locale override is preserved");
  const listenChannels = [...preload.matchAll(/ipcRenderer\.on\("([^"]+)"/g)].map((m) => m[1]);
  const mainSource = readFileSync(
    fileURLToPath(new URL("../electron/main.mjs", import.meta.url)),
    "utf8",
  );
  for (const channel of listenChannels) {
    assert.ok(
      mainSource.includes(`webContents.send("${channel}"`),
      `main forwards the ${channel} event to the renderer`,
    );
  }

  const invoke = async (channel, ...args) => {
    const handler = state.handlers.get(channel);
    assert.ok(handler, `handler ${channel} exists`);
    return handler({}, ...args);
  };

  assert.equal((await invoke("app:setLocale", "en")).ok, true);
  const afterSwitch = { returnValue: null };
  localeHandler(afterSwitch);
  assert.deepEqual(
    afterSwitch.returnValue,
    localeEvent.returnValue,
    "switching the UI language does not replace the system language list",
  );
  assert.equal(process.env.ACP_REMOTE_LOCALE, "zh-CN");
  assert.equal((await invoke("app:setLocale", "zh-CN")).ok, true);

  // app:state returns the renderer snapshot (no message bodies, counts only).
  const snapshot = await invoke("app:state");
  assert.equal(typeof snapshot, "object");
  assert.ok(Array.isArray(snapshot.conversations));
  assert.ok(Array.isArray(snapshot.connections));
  for (const conv of snapshot.conversations) {
    assert.equal("messages" in conv, false, "renderer snapshot omits message bodies");
    assert.equal(typeof conv.messageCount, "number");
  }

  // conversation:getMessages validates its id argument before reaching the
  // controller, and returns a structured error for unknown ids.
  const badId = await invoke("conversation:getMessages", "\u0000bad");
  assert.equal(badId.ok, false);
  assert.match(badId.error || "", /无效字符/);
  assert.ok(badId.errorInfo, "validation errors are classified like other IPC errors");
  const tooLong = await invoke("conversation:getMessages", "x".repeat(600));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error || "", /过长/);
  const missing = await invoke("conversation:getMessages", "missing-conversation");
  assert.equal(missing.ok, false);
  assert.match(missing.error || "", /会话不存在/);

  // Other validated channels: malformed payloads are rejected with the same
  // { ok: false, error, errorInfo } contract instead of throwing.
  const badPrompt = await invoke("conversation:prompt", { conversationId: "@@@", text: 42 });
  assert.equal(badPrompt.ok, false);
  assert.ok(badPrompt.errorInfo);
  const badProfile = await invoke("host:connect", { mode: "manual", host: "bad host", user: "root" });
  assert.equal(badProfile.ok, false);
  assert.match(badProfile.error || "", /空白字符|无效/);
  const badUrl = await invoke("app:openExternal", "javascript:alert(1)");
  assert.equal(badUrl.ok, false);
  assert.equal(state.opened.length, 0, "non-http URLs never reach shell.openExternal");

  // Clipboard writes are validated before reaching Electron's clipboard.
  assert.ok(
    invokeChannels.includes("app:writeClipboard"),
    "preload exposes the clipboard write IPC",
  );
  assert.ok(
    preload.includes('writeClipboard: (text) => ipcRenderer.invoke("app:writeClipboard", text)'),
    "preload forwards clipboard text to app:writeClipboard",
  );
  assert.deepEqual(await invoke("app:writeClipboard", "ABCD-1234"), { ok: true });
  assert.deepEqual(state.clipboardWrites, ["ABCD-1234"], "the requested text reaches clipboard.writeText");
  const badClipboardType = await invoke("app:writeClipboard", { text: "ABCD-1234" });
  assert.equal(badClipboardType.ok, false);
  assert.ok(badClipboardType.error);
  assert.ok(badClipboardType.errorInfo, "clipboard validation errors are classified");
  const badClipboardLength = await invoke("app:writeClipboard", "x".repeat(4097));
  assert.equal(badClipboardLength.ok, false);
  assert.ok(badClipboardLength.error);
  assert.deepEqual(
    state.clipboardWrites,
    ["ABCD-1234"],
    "invalid clipboard arguments never reach clipboard.writeText",
  );
  const bridgeSource = readFileSync(
    fileURLToPath(new URL("../src/lib/bridge.ts", import.meta.url)),
    "utf8",
  );
  assert.ok(
    bridgeSource.includes("writeClipboard(text: string): Promise<ActionResult>"),
    "the bridge interface exposes writeClipboard",
  );
  assert.ok(
    bridgeSource.includes("writeClipboard: async () => ({ ok: true })"),
    "the demo bridge implements writeClipboard",
  );

  // The plugin form file field uses the same renderer bridge as the directory
  // field but asks the main process for one local file.
  state.selection = "/tmp/plugin-form-file.json";
  assert.equal(await invoke("app:pickFile"), "/tmp/plugin-form-file.json");
  assert.deepEqual(state.picker.properties, ["openFile"]);
  delete state.selection;
  delete state.picker;
  assert.equal(await invoke("app:pickFile"), null);
  delete state.picker;

  // Plugin IPC is registered and validated; the renderer snapshot still
  // carries the plugin list alongside the message-free conversation metadata.
  assert.ok(Array.isArray(snapshot.plugins), "renderer snapshot includes the plugin list");
  // Only the native picker supplies paths. Canceling either dialog leaves the plugin unloaded.
  assert.equal((await invoke("plugin:importLocal", { path: state.userData })).ok, false);
  assert.equal(state.picker, undefined);
  assert.equal((await invoke("plugin:importLocal", "archive")).cancelled, true);
  assert.deepEqual(state.picker.properties, ["openFile"]);
  const devDir = mkdtempSync(join(tmpdir(), "acp-import-plugin-"));
  const pluginId = "alice.local";
  writeFileSync(join(devDir, "plugin.json"), JSON.stringify({
    id: pluginId, name: "Local", main: "index.mjs", version: "1.0.0", apiVersion: 1,
  }));
  writeFileSync(join(devDir, "index.mjs"), "export function activate() {}");
  state.selection = devDir;
  const rejected = await invoke("plugin:importLocal", "folder");
  delete state.selection;
  assert.equal(rejected.cancelled, true, rejected.error);
  assert.deepEqual(state.picker.properties, ["openDirectory"]);
  assert.equal(state.confirm.defaultId, 0);
  assert.equal(state.confirm.cancelId, 0);
  assert.ok(state.confirm.detail.includes(devDir));
  assert.equal((await invoke("app:state")).plugins.some(p => p.id === pluginId), false);
  assert.equal((await invoke("plugin:setWatch", { pluginId, enabled: "yes" })).ok, false);
  assert.equal((await invoke("plugin:detachLocal", {})).ok, false);
  assert.deepEqual((await invoke("plugin:logs", { pluginId })).logs, []);
  state.selection = devDir;
  state.approvePlugin = true;
  const accepted = await invoke("plugin:importLocal", "folder");
  delete state.selection;
  delete state.approvePlugin;
  assert.equal(accepted.ok, true, accepted.error);
  const localPlugin = async () => (await invoke("app:state")).plugins.find(p => p.id === pluginId);
  assert.equal((await localPlugin()).development.watch, true);
  assert.equal((await invoke("plugin:setWatch", { pluginId, enabled: false })).ok, true);
  assert.equal((await localPlugin()).development.watch, false);
  assert.equal((await invoke("plugin:detachLocal", { pluginId })).ok, true);
  assert.equal(await localPlugin(), undefined);
  const [secondInstance] = state.appListeners.get("second-instance");
  state.approvePlugin = true;
  secondInstance({}, ["acp-remote", "--preview-plugin=" + devDir]);
  await waitFor(() => state.sent.some(([channel, id]) => channel === "plugin:preview" && id === pluginId));
  delete state.approvePlugin;
  assert.equal((await localPlugin()).development.watch, true);
  assert.equal((await invoke("plugin:detachLocal", { pluginId })).ok, true);
  for (const channel of ["plugin:setEnabled", "plugin:reload", "plugin:pet", "plugin:petAction"]) {
    assert.ok(state.handlers.has(channel), `plugin channel ${channel} has a main handler`);
  }
  const badPluginToggle = await invoke("plugin:setEnabled", { pluginId: "some.plugin", enabled: "yes" });
  assert.equal(badPluginToggle.ok, false);
  assert.ok(badPluginToggle.errorInfo, "plugin validation errors are classified");
  const missingPluginId = await invoke("plugin:setEnabled", { enabled: true });
  assert.equal(missingPluginId.ok, false);
  assert.match(missingPluginId.error || "", /插件 ID/);
  const unknownPlugin = await invoke("plugin:setEnabled", { pluginId: "no.such.plugin", enabled: true });
  assert.equal(unknownPlugin.ok, false);
  assert.match(unknownPlugin.error || "", /插件不存在/);
  // Desktop pet IPC validates its pet id and forwards to the controller.
  const badPet = await invoke("plugin:pet", { pluginId: "some.plugin", petId: "mochi", input: "nope" });
  assert.equal(badPet.ok, false);
  assert.ok(badPet.errorInfo, "pet validation errors are classified");
  const missingPetId = await invoke("plugin:petAction", { pluginId: "some.plugin", action: {} });
  assert.equal(missingPetId.ok, false);
  assert.match(missingPetId.error || "", /桌宠 ID/);
  const unknownPetPlugin = await invoke("plugin:pet", {
    pluginId: "no.such.plugin",
    petId: "mochi",
    input: {},
  });
  assert.equal(unknownPetPlugin.ok, false);
  assert.match(unknownPetPlugin.error || "", /插件不存在/);
  const unknownPetAction = await invoke("plugin:petAction", {
    pluginId: "no.such.plugin",
    petId: "mochi",
    action: { type: "pet", id: "pet" },
    input: {},
  });
  assert.equal(unknownPetAction.ok, false);
  assert.match(unknownPetAction.error || "", /插件不存在/);

  // Updater IPC: in an unpackaged build the manager reports unsupported and
  // manual check returns the reason instead of throwing.
  const updateState = await invoke("app:updateState");
  assert.equal(updateState.supported, false, "unpackaged build reports unsupported updater");
  assert.match(updateState.reason || "", /开发模式|打包/);
  const updateCheck = await invoke("app:updateCheck");
  assert.equal(updateCheck.ok, false);
  assert.match(updateCheck.error || "", /开发模式|打包/);

  // The controller's streaming events are forwarded to the window.
  const event = { conversationId: "conv", message: { id: "m1", role: "user", text: "hi" }, revision: 1 };
  state.controller.emit("conversation-message", event);
  state.controller.emit("state", state.controller.getRendererSnapshot());
  assert.ok(
    state.sent.some(([channel, payload]) => channel === "conversation-message" && payload === event),
    "conversation-message events are forwarded to the renderer",
  );
  assert.ok(
    state.sent.some(([channel]) => channel === "state"),
    "state snapshots are forwarded to the renderer",
  );

  // Fire before-quit so the controller persists and disposes cleanly.
  for (const listener of state.appListeners.get("before-quit") || []) listener();
  },
);
