// Local web/Android gateway: bridge handler contract, HTTP/WebSocket security
// boundaries, local-client preload adapter and the relay mailbox server.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import vm from "node:vm";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBridgeHandlers } from "../gateway/handlers.mjs";
import { serve } from "../gateway/local.mjs";
import { relay } from "../gateway/relay.mjs";
import { WebSocket } from "../gateway/vendor/ws/wrapper.mjs";
import {
  getLocale as getBackendLocale,
  setLocale as setBackendLocale,
} from "../electron/lib/i18n.mjs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_VERSION = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version;

const UPDATE_STATE = {
  platform: "linux",
  disabled: true,
  supported: false,
  status: "unsupported",
  currentVersion: PACKAGE_VERSION,
};

function tempDir(t, prefix = "acp-gateway-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withBackendLocale(t, locale) {
  const previous = getBackendLocale();
  setBackendLocale(locale);
  t.after(() => setBackendLocale(previous));
}

function makeController(overrides = {}) {
  const controller = new EventEmitter();
  Object.assign(controller, {
    getRendererSnapshot: () => ({ ok: true, state: { conversations: [], profiles: [] } }),
    setLocale: async (locale) => ({ ok: true, locale }),
    connectProfile: async (profile) => ({ ok: true, profile }),
    disconnect: async (id) => ({ ok: true, id }),
    refreshHarnesses: async (id) => ({ ok: true, id }),
    setLastHostProfile: async (id) => ({ ok: true, id }),
    createConversation: async (opts) => ({ ok: true, opts }),
    configureNewConversation: async (...args) => ({ ok: true, args }),
    listWorkspaceFiles: async (cid, path) => ({ ok: true, cid, path }),
    readWorkspaceFile: async (cid, path) => ({ ok: true, cid, path }),
    resolveWorkspaceFileForReveal: async (cid, path) => ({ ok: true, cid, path }),
    getConversationMessages: async (cid, options) => ({ ok: true, cid, options }),
    readMessageAttachment: async (cid, aid) => ({ ok: true, cid, aid }),
    switchConversationHost: async (cid, pid) => ({ ok: true, cid, pid }),
    connectSession: async (cid) => ({ ok: true, cid }),
    refreshConversationOptions: async (cid) => ({ ok: true, cid }),
    sendPrompt: async (cid, text, attachments) => ({ ok: true, cid, text, attachments }),
    cancelTurn: async (cid) => ({ ok: true, cid }),
    replyPermission: async (cid, rid, oid) => ({ ok: true, cid, rid, oid }),
    replyQuestion: async (cid, rid, action, content) => ({ ok: true, cid, rid, action, content }),
    setOption: async (cid, configId, value) => ({ ok: true, cid, configId, value }),
    markConversationRead: async (cid) => ({ ok: true, cid }),
    setConversationPinned: async (cid, pinned) => ({ ok: true, cid, pinned }),
    continueConversation: async (cid, text) => ({ ok: true, cid, text }),
    deleteConversation: async (cid) => ({ ok: true, cid }),
    renameConversation: async (cid, title) => ({ ok: true, cid, title }),
    listPluginMarket: async () => ({ ok: true, plugins: [] }),
    ...overrides,
  });
  return controller;
}

// ---------------------------------------------------------------------------
// createBridgeHandlers
// ---------------------------------------------------------------------------

test("gateway handlers: exposes safe own channels and passes through controller results", async (t) => {
  withBackendLocale(t, "en");
  const stateDir = tempDir(t);
  const controller = makeController({
    getRendererSnapshot: () => ({ ok: true, conversations: [{ id: "c1" }] }),
  });
  const handlers = createBridgeHandlers({ controller, stateDir, updateState: UPDATE_STATE });

  assert.equal(Object.hasOwn(handlers, "toString"), false);
  assert.equal(Object.hasOwn(handlers, "constructor"), false);
  assert.equal(Object.hasOwn(handlers, "tag:create"), false);

  assert.deepEqual(await handlers["app:state"](), { ok: true, conversations: [{ id: "c1" }] });
  assert.deepEqual(await handlers["app:updateState"](), UPDATE_STATE);
  assert.equal(await handlers["app:pickFile"](), null);
  assert.equal(await handlers["app:pickDirectory"](), null);
  assert.deepEqual(await handlers["app:openExternal"]("https://example.com/path?q=1"), { ok: true });

  for (const badUrl of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "//example.com/path",
    "",
    null,
    42,
  ]) {
    const result = await handlers["app:openExternal"](badUrl);
    assert.equal(result.ok, false, String(badUrl));
    assert.equal(result.error, "Only http or https links can be opened");
    assert.ok(result.errorInfo);
  }
});

test("gateway handlers: wraps thrown and explicit failures with classified errorInfo", async (t) => {
  withBackendLocale(t, "en");
  const stateDir = tempDir(t);
  const controller = makeController({
    getRendererSnapshot: () => {
      throw Object.assign(new Error("sshfs missing on server"), { code: "EMOUNT" });
    },
    connectProfile: async () => ({ ok: false, error: "invalid api key", errorCode: "E_AUTH" }),
    refreshHarnesses: async () => {
      throw "plain failure";
    },
    deleteConversation: async () => ({
      ok: false,
      error: "already classified",
      errorInfo: { kind: "custom" },
      errorCode: "E_CUSTOM",
    }),
  });
  const handlers = createBridgeHandlers({ controller, stateDir });

  const thrown = await handlers["app:state"]();
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, "sshfs missing on server");
  assert.equal(thrown.errorInfo.kind, "connection");
  assert.equal(thrown.errorInfo.code, "EMOUNT");
  assert.equal(thrown.errorInfo.detail, "sshfs missing on server");

  const explicit = await handlers["host:connect"]({ mode: "local" });
  assert.equal(explicit.ok, false);
  assert.equal(explicit.error, "invalid api key");
  assert.equal(explicit.errorCode, "E_AUTH");
  assert.equal(explicit.errorInfo.kind, "provider");
  assert.equal(explicit.errorInfo.code, "E_AUTH");

  const thrownString = await handlers["host:refresh"]();
  assert.equal(thrownString.ok, false);
  assert.equal(thrownString.error, "plain failure");
  assert.equal(thrownString.errorInfo.kind, "unknown");

  const preClassified = await handlers["conversation:delete"]("c1");
  assert.deepEqual(preClassified, {
    ok: false,
    error: "already classified",
    errorInfo: { kind: "custom" },
    errorCode: "E_CUSTOM",
  });
});

test("gateway handlers: drafts:set/get persist local, shared and workspace drafts", async (t) => {
  const stateDir = tempDir(t);
  const handlers = createBridgeHandlers({ controller: makeController(), stateDir });

  assert.deepEqual(await handlers["drafts:get"](), { ok: true, drafts: {} });
  assert.deepEqual(await handlers["drafts:set"]({ conversationId: "c1", text: "hello" }), { ok: true });
  assert.deepEqual(
    await handlers["drafts:set"]({ conversationId: "c2", shared: true, text: "shared" }),
    { ok: true },
  );
  assert.deepEqual(
    await handlers["drafts:set"]({ conversationId: "ws/path", shared: "workspace", text: "ws draft" }),
    { ok: true },
  );
  const expected = {
    "local:c1": "hello",
    "shared:c2": "shared",
    "workspace:ws/path": "ws draft",
  };
  assert.deepEqual(await handlers["drafts:get"](), { ok: true, drafts: expected });

  const reopened = createBridgeHandlers({ controller: makeController(), stateDir });
  assert.deepEqual(await reopened["drafts:get"](), { ok: true, drafts: expected });
  assert.ok(existsSync(join(stateDir, "drafts.json")));

  assert.deepEqual(await handlers["drafts:set"]({ conversationId: "c1", text: "" }), { ok: true });
  assert.deepEqual(await handlers["drafts:get"](), {
    ok: true,
    drafts: { "shared:c2": "shared", "workspace:ws/path": "ws draft" },
  });

  for (const invalidPayload of [
    null,
    { conversationId: "", text: "x" },
    { conversationId: "c1", text: 42 },
  ]) {
    const result = await handlers["drafts:set"](invalidPayload);
    assert.equal(result.ok, false, JSON.stringify(invalidPayload));
    assert.equal(typeof result.error, "string");
    assert.ok(result.errorInfo);
  }
});

test("gateway handlers: app:setLocale validates, updates environment and wraps failures", async (t) => {
  withBackendLocale(t, "en");
  const previousEnv = process.env.ACP_REMOTE_LOCALE;
  t.after(() => {
    if (previousEnv === undefined) delete process.env.ACP_REMOTE_LOCALE;
    else process.env.ACP_REMOTE_LOCALE = previousEnv;
  });
  const calls = [];
  const controller = makeController({
    setLocale: async (locale) => {
      calls.push(locale);
      return { ok: true, locale };
    },
  });
  const handlers = createBridgeHandlers({ controller, stateDir: tempDir(t) });

  assert.deepEqual(await handlers["app:setLocale"]("zh-CN"), { ok: true, locale: "zh-CN" });
  assert.equal(process.env.ACP_REMOTE_LOCALE, "zh-CN");
  assert.equal(getBackendLocale(), "zh-CN");
  assert.deepEqual(await handlers["app:setLocale"]("en-US"), { ok: true, locale: "en" });
  assert.equal(process.env.ACP_REMOTE_LOCALE, "en");
  assert.equal(getBackendLocale(), "en");

  const unsupported = await handlers["app:setLocale"]("fr-FR");
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error, "Unsupported interface language");
  assert.ok(unsupported.errorInfo);
  assert.deepEqual(calls, ["zh-CN", "en"]);

  const failing = createBridgeHandlers({
    controller: makeController({ setLocale: async () => ({ ok: false, error: "locale rejected" }) }),
    stateDir: tempDir(t),
  });
  const failed = await failing["app:setLocale"]("en");
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "locale rejected");
  assert.ok(failed.errorInfo);
});

test("gateway handlers: update channels report unsupported state or explicit reason", async (t) => {
  withBackendLocale(t, "en");
  const stateDir = tempDir(t);
  const handlers = createBridgeHandlers({ controller: makeController(), stateDir, updateState: UPDATE_STATE });
  assert.deepEqual(await handlers["app:updateState"](), UPDATE_STATE);
  for (const channel of ["app:updateCheck", "app:updateDownload", "app:updateInstall"]) {
    const result = await handlers[channel]();
    assert.equal(result.ok, false, channel);
    assert.equal(result.error, "Update service unavailable");
    assert.ok(result.errorInfo);
  }

  const withReason = createBridgeHandlers({
    controller: makeController(),
    stateDir,
    updateState: { ...UPDATE_STATE, reason: "No updates for this platform" },
  });
  const reasonResult = await withReason["app:updateCheck"]();
  assert.equal(reasonResult.ok, false);
  assert.equal(reasonResult.error, "No updates for this platform");

  const withoutUpdateState = createBridgeHandlers({ controller: makeController(), stateDir });
  assert.equal(await withoutUpdateState["app:updateState"](), undefined);
  assert.equal((await withoutUpdateState["app:updateInstall"]()).error, "Update service unavailable");
});

test("gateway handlers: peer:gateway exposes gateway status and validates addresses", async (t) => {
  withBackendLocale(t, "en");
  const handlers = createBridgeHandlers({ controller: makeController(), stateDir: tempDir(t) });
  assert.deepEqual(await handlers["peer:gateway"](), { active: false, nodes: [] });
  assert.deepEqual(await handlers["peer:gateway"](null), { active: false, nodes: [] });

  const insecure = await handlers["peer:gateway"]({ address: "http://gateway.example" });
  assert.equal(insecure.ok, false);
  assert.match(insecure.error, /HTTPS/);
  assert.ok(insecure.errorInfo);

  const noNetwork = await handlers["peer:gateway"]({ address: "https://gateway.example" });
  assert.equal(noNetwork.ok, false);
  assert.equal(noNetwork.error, "网络服务不可用");
  assert.ok(noNetwork.errorInfo);
});

test("gateway handlers: representative channels validate payloads and forward normalized arguments", async (t) => {
  withBackendLocale(t, "en");
  const calls = [];
  const controller = makeController({
    getConversationMessages: async (cid, options) => {
      calls.push(["getMessages", cid, options]);
      return { ok: true, messages: [] };
    },
    sendPrompt: async (cid, text, attachments) => {
      calls.push(["sendPrompt", cid, text, attachments]);
      return { ok: true };
    },
    replyQuestion: async (cid, rid, action, content) => {
      calls.push(["replyQuestion", cid, rid, action, content]);
      return { ok: true };
    },
    replyPermission: async (cid, rid, oid) => {
      calls.push(["replyPermission", cid, rid, oid]);
      return { ok: true };
    },
    listWorkspaceFiles: async (cid, path) => {
      calls.push(["listFiles", cid, path]);
      return { ok: true, entries: [] };
    },
    readWorkspaceFile: async (cid, path) => {
      calls.push(["readFile", cid, path]);
      return { ok: true, content: "x" };
    },
    resolveWorkspaceFileForReveal: async (cid, path) => {
      calls.push(["reveal", cid, path]);
      return { ok: true, path: `/abs/${path}` };
    },
    setConversationPinned: async (cid, pinned) => {
      calls.push(["pin", cid, pinned]);
      return { ok: true };
    },
    connectProfile: async (profile) => {
      calls.push(["connect", profile]);
      return { ok: true };
    },
    renameConversation: async (cid, title) => {
      calls.push(["rename", cid, title]);
      return { ok: true };
    },
  });
  const handlers = createBridgeHandlers({ controller, stateDir: tempDir(t) });

  assert.deepEqual(await handlers["conversation:getMessages"]("c1", { limit: 10 }), {
    ok: true,
    messages: [],
  });
  assert.deepEqual(await handlers["conversation:getMessages"]("c1", null), {
    ok: true,
    messages: [],
  });
  const badPaging = await handlers["conversation:getMessages"]("c1", { before: 1 });
  assert.equal(badPaging.ok, false);
  assert.equal(badPaging.error, "Paging options are missing limit");
  assert.ok(badPaging.errorInfo);
  const emptyId = await handlers["conversation:getMessages"]("", {});
  assert.equal(emptyId.ok, false);
  assert.equal(emptyId.error, "Argument cannot be empty: conversation ID");
  assert.ok(emptyId.errorInfo);

  assert.deepEqual(await handlers["conversation:prompt"]({ conversationId: "c1", text: "hello" }), {
    ok: true,
  });
  const badPrompt = await handlers["conversation:prompt"]({ conversationId: "c1", text: 42 });
  assert.equal(badPrompt.ok, false);
  assert.equal(badPrompt.error, "Invalid argument: message content");
  assert.ok(badPrompt.errorInfo);

  assert.deepEqual(
    await handlers["conversation:question"]({
      conversationId: "c1",
      requestId: "r1",
      action: "accept",
      content: { name: "Ada", flag: true, count: 2, tags: ["a", "b"], skip: null, gone: undefined },
    }),
    { ok: true },
  );
  assert.deepEqual(
    await handlers["conversation:question"]({
      conversationId: "c1",
      requestId: "r2",
      action: "decline",
    }),
    { ok: true },
  );
  const badAction = await handlers["conversation:question"]({
    conversationId: "c1",
    requestId: "r3",
    action: "submit",
  });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.error, "Invalid argument: answer action");
  assert.ok(badAction.errorInfo);

  assert.deepEqual(
    await handlers["conversation:permission"]({
      conversationId: "c1",
      requestId: "r1",
      optionId: null,
    }),
    { ok: true },
  );

  assert.deepEqual(await handlers["workspace:list"]({ conversationId: "c1", path: "sub" }), {
    ok: true,
    entries: [],
  });
  assert.deepEqual(await handlers["workspace:list"]({ conversationId: "c1" }), {
    ok: true,
    entries: [],
  });
  const badRead = await handlers["workspace:read"]({ conversationId: "c1", path: "" });
  assert.equal(badRead.ok, false);
  assert.equal(badRead.error, "Argument cannot be empty: file path");
  assert.ok(badRead.errorInfo);
  assert.deepEqual(await handlers["workspace:read"]({ conversationId: "c1", path: "a.txt" }), {
    ok: true,
    content: "x",
  });

  const revealed = await handlers["workspace:reveal"]({ conversationId: "c1", path: "a.txt" });
  assert.equal(revealed.ok, false);
  assert.equal(revealed.error, "Reveal in file manager is not available through the web gateway test.");
  assert.ok(revealed.errorInfo);

  assert.deepEqual(await handlers["conversation:setPinned"]({ conversationId: "c1", pinned: true }), {
    ok: true,
  });
  const badPinned = await handlers["conversation:setPinned"]({ conversationId: "c1", pinned: "yes" });
  assert.equal(badPinned.ok, false);
  assert.equal(badPinned.error, "Invalid argument: pinned");
  assert.ok(badPinned.errorInfo);

  assert.deepEqual(await handlers["host:connect"]({ mode: "local", ignored: true }), { ok: true });
  const badProfile = await handlers["host:connect"]({ mode: "bogus" });
  assert.equal(badProfile.ok, false);
  assert.equal(badProfile.error, "Invalid server connection mode");
  assert.ok(badProfile.errorInfo);

  assert.deepEqual(
    await handlers["conversation:rename"]({ conversationId: "c1", title: "New title" }),
    { ok: true },
  );
  assert.deepEqual(calls, [
    ["getMessages", "c1", { limit: 10 }],
    ["getMessages", "c1", {}],
    ["sendPrompt", "c1", "hello", undefined],
    ["replyQuestion", "c1", "r1", "accept", { name: "Ada", flag: true, count: 2, tags: ["a", "b"] }],
    ["replyQuestion", "c1", "r2", "decline", undefined],
    ["replyPermission", "c1", "r1", null],
    ["listFiles", "c1", "sub"],
    ["listFiles", "c1", ""],
    ["readFile", "c1", "a.txt"],
    ["reveal", "c1", "a.txt"],
    ["pin", "c1", true],
    ["connect", { mode: "local" }],
    ["rename", "c1", "New title"],
  ]);
});

test("gateway handlers: plugin:remove is only exposed for android plugin managers with confirmation", async (t) => {
  withBackendLocale(t, "en");
  const desktop = createBridgeHandlers({ controller: makeController(), stateDir: tempDir(t) });
  assert.equal(Object.hasOwn(desktop, "plugin:remove"), false);

  const calls = [];
  const androidController = makeController({
    pluginManager: { android: true },
    removePlugin: async (pluginId, options) => {
      calls.push([
        pluginId,
        options.confirm({ id: "p1", version: "1.0.0" }),
        options.confirm({ id: "p1", version: "2.0.0" }),
        options.confirm({ id: "other", version: "1.0.0" }),
      ]);
      return { ok: true };
    },
  });
  const handlers = createBridgeHandlers({ controller: androidController, stateDir: tempDir(t) });
  assert.equal(typeof handlers["plugin:remove"], "function");
  assert.deepEqual(
    await handlers["plugin:remove"]({ pluginId: "p1", confirmVersion: "1.0.0" }),
    { ok: true },
  );
  assert.deepEqual(calls, [["p1", true, false, false]]);

  const invalid = await handlers["plugin:remove"]({ pluginId: "", confirmVersion: "1.0.0" });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errorInfo);
});

// ---------------------------------------------------------------------------
// gateway/local.mjs serve()
// ---------------------------------------------------------------------------

function httpRequest({ port, path, method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: buffer,
            text: buffer.toString("utf8"),
          });
        });
      },
    );
    req.setTimeout(5000, () => req.destroy(new Error("http request timeout")));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function startLocalServer(t, { controller = makeController(), platform = "linux", stateDir } = {}) {
  const dir = stateDir ?? tempDir(t, "acp-gateway-state-");
  const originalListen = net.Server.prototype.listen;
  let server;
  net.Server.prototype.listen = function (...args) {
    server = this;
    return originalListen.apply(this, args);
  };
  let url;
  try {
    url = await serve(controller, dir, { platform });
  } finally {
    net.Server.prototype.listen = originalListen;
  }
  assert.ok(server, "serve() should listen on an HTTP server");
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  t.after(async () => {
    // http.Server#closeAllConnections does not close upgraded WebSocket
    // sockets, so destroy every tracked TCP connection before closing.
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  const parsed = new URL(url);
  return {
    url,
    server,
    controller,
    stateDir: dir,
    host: parsed.host,
    port: Number(parsed.port),
    prefix: parsed.pathname,
  };
}

function safeClose(ws) {
  try {
    ws.terminate();
  } catch {
    /* already closed */
  }
}

function waitForClose(ws, timeoutMs = 4000) {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("websocket did not close")), timeoutMs);
    ws.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function connectWs(t, server) {
  const ws = new WebSocket(`ws://${server.host}${server.prefix}rpc`, {
    origin: `http://${server.host}`,
  });
  t.after(() => safeClose(ws));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("websocket open timed out")), 5000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    ws.once("unexpected-response", (_req, res) => {
      clearTimeout(timer);
      reject(new Error(`unexpected websocket response ${res.statusCode}`));
    });
  });
  ws.on("error", () => {});

  const buffered = [];
  const waiters = new Set();
  ws.on("message", (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    for (const waiter of [...waiters]) {
      if (!waiter.predicate(message)) continue;
      waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
      return;
    }
    buffered.push(message);
  });

  function nextMessage(predicate = () => true, timeoutMs = 5000) {
    const index = buffered.findIndex(predicate);
    if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error("websocket message timed out"));
      }, timeoutMs);
      waiters.add(waiter);
    });
  }

  async function rpc(method, args, id) {
    const reply = nextMessage((message) => message.id === id);
    ws.send(JSON.stringify({ method, args, id }));
    return reply;
  }

  return { ws, nextMessage, rpc };
}

function attemptUpgrade({ port, path, host = `127.0.0.1:${port}`, origin, extraHeaders = {} }) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const headers = {
      host,
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": Buffer.from("0123456789abcdef").toString("base64"),
      ...extraHeaders,
    };
    if (origin !== undefined) headers.origin = origin;
    const req = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers, agent: false },
      (res) => {
        res.resume();
        done({ accepted: false, status: res.statusCode });
      },
    );
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      done({ accepted: true });
    });
    req.on("error", (error) => done({ accepted: false, error: error.code || error.message }));
    req.on("close", () => {
      if (!settled) setTimeout(() => done({ accepted: false, closed: true }), 0);
    });
    timer = setTimeout(() => {
      req.destroy();
      done({ accepted: false, timeout: true });
    }, 3000);
    req.end();
  });
}

function withTempDist(t, { html, assets = {} } = {}) {
  const distDir = join(REPO_ROOT, "dist");
  const assetsDir = join(distDir, "assets");
  const createdFiles = [];
  const createdDirs = [];
  let ownsIndex = false;
  t.after(() => {
    for (const file of createdFiles) {
      try {
        rmSync(file, { force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
    for (const dir of [...createdDirs].reverse()) {
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup failures */
      }
    }
  });
  if (!existsSync(distDir)) {
    mkdirSync(distDir, { recursive: true });
    createdDirs.push(distDir);
  }
  if (!existsSync(assetsDir)) {
    mkdirSync(assetsDir, { recursive: true });
    createdDirs.push(assetsDir);
  }
  const indexPath = join(distDir, "index.html");
  if (html !== undefined && !existsSync(indexPath)) {
    writeFileSync(indexPath, html);
    createdFiles.push(indexPath);
    ownsIndex = true;
  }
  for (const [name, content] of Object.entries(assets)) {
    const target = join(assetsDir, name);
    if (!existsSync(target)) {
      writeFileSync(target, content);
      createdFiles.push(target);
    }
  }
  return { distDir, assetsDir, ownsIndex };
}

test("gateway local server: binds loopback with a random prefix and enforces host, path and method", async (t) => {
  const controller = makeController();
  const primary = await startLocalServer(t, { controller });
  const second = await startLocalServer(t, { controller: makeController() });

  assert.match(primary.url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}\/$/);
  assert.equal(primary.prefix.length, 50);
  assert.equal(primary.server.address().address, "127.0.0.1");
  assert.ok(primary.server.address().port > 0);
  assert.notEqual(primary.prefix, second.prefix);

  const bridge = await httpRequest({ port: primary.port, path: `${primary.prefix}bridge.js` });
  assert.equal(bridge.status, 200);
  assert.equal(bridge.headers["content-type"], "text/javascript;charset=utf-8");
  assert.equal(bridge.headers["cache-control"], "no-store");
  assert.equal(bridge.headers["referrer-policy"], "no-referrer");
  assert.equal(bridge.headers["x-content-type-options"], "nosniff");
  const csp = bridge.headers["content-security-policy"];
  assert.ok(csp.includes("default-src 'self'"));
  assert.ok(csp.includes(`connect-src 'self' ws://${primary.host}`));
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(bridge.text.startsWith("(()=>{"));
  assert.ok(bridge.text.includes("contextBridge.exposeInMainWorld"));
  assert.ok(bridge.text.includes('platform: "linux"'));
  assert.ok(!bridge.text.includes("require(\"electron\")"));
  assert.ok(bridge.text.includes("new WebSocket('ws://'"));
  assert.ok(bridge.text.includes("location.pathname+'rpc'"));

  // Host header must match the listening loopback address and port.
  const wrongHost = await httpRequest({
    port: primary.port,
    path: `${primary.prefix}bridge.js`,
    headers: { host: "evil.example" },
  });
  assert.equal(wrongHost.status, 404);
  const wrongPort = await httpRequest({
    port: primary.port,
    path: `${primary.prefix}bridge.js`,
    headers: { host: `127.0.0.1:${primary.port + 1}` },
  });
  assert.equal(wrongPort.status, 404);

  // Every route must stay inside the random prefix.
  for (const path of [
    "/",
    "/bridge.js",
    `/${"0".repeat(48)}/bridge.js`,
    `${primary.prefix}other`,
    `${primary.prefix}bridge.js/extra`,
  ]) {
    const response = await httpRequest({ port: primary.port, path });
    assert.equal(response.status, 404, path);
  }

  // Only GET is served.
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
    const response = await httpRequest({
      port: primary.port,
      path: `${primary.prefix}bridge.js`,
      method,
    });
    assert.equal(response.status, 404, method);
  }

  // The injected platform follows the serve() option.
  const win = await startLocalServer(t, { controller: makeController(), platform: "win32" });
  const winBridge = await httpRequest({ port: win.port, path: `${win.prefix}bridge.js` });
  assert.equal(winBridge.status, 200);
  assert.ok(winBridge.text.includes('platform: "win32"'));
  assert.ok(!winBridge.text.includes("process.platform"));
});

test("gateway local server: serves html with bridge injection and static assets with traversal protection", async (t) => {
  const suffix = randomBytes(4).toString("hex");
  const assets = {
    [`gw-${suffix}.js`]: "console.log('js');",
    [`gw-${suffix}.mjs`]: "export const x = 1;",
    [`gw-${suffix}.css`]: "body{color:red}",
    [`gw-${suffix}.woff2`]: Buffer.from([0x77, 0x4f, 0x46, 0x32]),
    [`gw-${suffix}.svg`]: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
    [`gw-${suffix}.png`]: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
    [`gw-${suffix}.dat`]: Buffer.from([1, 2, 3, 4]),
  };
  const dist = withTempDist(t, {
    html: '<!doctype html><html><head><meta charset="utf-8"><title>Gateway</title></head><body><div id="root"></div></body></html>',
    assets,
  });
  const server = await startLocalServer(t);

  const shell = await httpRequest({ port: server.port, path: server.prefix });
  assert.equal(shell.status, 200);
  assert.equal(shell.headers["content-type"], "text/html;charset=utf-8");
  assert.equal(shell.headers["cache-control"], "no-store");
  assert.ok(shell.headers["content-security-policy"].includes(`ws://${server.host}`));
  assert.ok(shell.text.includes('<head><script src="./bridge.js"></script>'));
  if (dist.ownsIndex) assert.ok(shell.text.includes('<div id="root"></div>'));

  const expectedTypes = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".dat": "application/octet-stream",
  };
  for (const [name, content] of Object.entries(assets)) {
    const extension = name.slice(name.lastIndexOf("."));
    const response = await httpRequest({
      port: server.port,
      path: `${server.prefix}assets/${name}`,
    });
    assert.equal(response.status, 200, name);
    assert.equal(response.headers["content-type"], expectedTypes[extension], name);
    assert.equal(response.headers["cache-control"], "no-store", name);
    assert.equal(response.headers["x-content-type-options"], "nosniff", name);
    assert.deepEqual(response.body, Buffer.isBuffer(content) ? content : Buffer.from(content), name);
  }

  // Paths outside dist/assets, traversal attempts and missing files must 404
  // without leaking files from the repository root.
  const traversalPaths = [
    `${server.prefix}assets/../package.json`,
    `${server.prefix}assets/..%2fpackage.json`,
    `${server.prefix}assets/%2e%2e/package.json`,
    `${server.prefix}assets/..`,
    `${server.prefix}assets/`,
    `${server.prefix}assets\\..\\package.json`,
    `${server.prefix}assets/sub/${assets[`gw-${suffix}.js`]}`,
    `${server.prefix}assets/missing-${suffix}.js`,
    `${server.prefix}package.json`,
    `${server.prefix}index.html`,
  ];
  for (const path of traversalPaths) {
    const response = await httpRequest({ port: server.port, path });
    assert.equal(response.status, 404, path);
    assert.ok(!response.text.includes('"acp-remote"'), `${path} must not leak package.json`);
  }
});

test("gateway local server: rejects websocket upgrades with invalid host, origin or path", async (t) => {
  const server = await startLocalServer(t);
  const rpcPath = `${server.prefix}rpc`;

  const accepted = await attemptUpgrade({
    port: server.port,
    path: rpcPath,
    origin: `http://${server.host}`,
  });
  assert.equal(accepted.accepted, true);

  const cases = [
    { label: "wrong origin", origin: "http://evil.example" },
    { label: "missing origin", origin: undefined },
    { label: "https origin", origin: `https://${server.host}` },
    { label: "trailing slash origin", origin: `http://${server.host}/` },
    { label: "wrong host", origin: "http://evil.example", host: "evil.example" },
    { label: "wrong path", origin: `http://${server.host}`, path: `${server.prefix}rpc/` },
    { label: "other path", origin: `http://${server.host}`, path: `${server.prefix}other` },
    { label: "unprefixed rpc", origin: `http://${server.host}`, path: "/rpc" },
  ];
  for (const entry of cases) {
    const result = await attemptUpgrade({
      port: server.port,
      path: entry.path ?? rpcPath,
      host: entry.host ?? `127.0.0.1:${server.port}`,
      origin: entry.origin,
    });
    assert.equal(result.accepted, false, entry.label);
  }

  const stillAccepted = await attemptUpgrade({
    port: server.port,
    path: rpcPath,
    origin: `http://${server.host}`,
  });
  assert.equal(stillAccepted.accepted, true);

  const plainGet = await httpRequest({ port: server.port, path: rpcPath });
  assert.equal(plainGet.status, 404);
});

test("gateway local server: dispatches websocket RPCs, classifies errors and terminates malformed frames", async (t) => {
  withBackendLocale(t, "en");
  const calls = [];
  const controller = makeController({
    getRendererSnapshot: () => ({ ok: true, conversations: [{ id: "c1" }] }),
    connectProfile: async () => ({ ok: false, error: "invalid api key", errorCode: "E_AUTH" }),
    sendPrompt: async (cid, text, attachments) => {
      calls.push([cid, text, attachments]);
      return { ok: true };
    },
    cancelTurn: async () => {
      throw Object.assign(new Error("sshfs missing on server"), { code: "EMOUNT" });
    },
  });
  const server = await startLocalServer(t, { controller });
  const client = await connectWs(t, server);

  const update = await client.rpc("app:updateState", [], 1);
  assert.deepEqual(update, {
    id: 1,
    result: {
      platform: "linux",
      disabled: true,
      supported: false,
      status: "unsupported",
      currentVersion: PACKAGE_VERSION,
    },
  });
  assert.deepEqual((await client.rpc("app:state", [], 0)).result, {
    ok: true,
    conversations: [{ id: "c1" }],
  });
  assert.deepEqual(
    (await client.rpc("conversation:prompt", [{ conversationId: "c1", text: "hello" }], 2)).result,
    { ok: true },
  );
  assert.deepEqual(calls, [["c1", "hello", undefined]]);

  const validationError = await client.rpc("conversation:getMessages", ["", {}], 3);
  assert.equal(validationError.result.ok, false);
  assert.equal(validationError.result.error, "Argument cannot be empty: conversation ID");
  assert.ok(validationError.result.errorInfo);
  assert.equal(typeof validationError.result.errorInfo.kind, "string");

  const explicitError = await client.rpc("host:connect", [{ mode: "local" }], 4);
  assert.equal(explicitError.result.ok, false);
  assert.equal(explicitError.result.error, "invalid api key");
  assert.equal(explicitError.result.errorCode, "E_AUTH");
  assert.equal(explicitError.result.errorInfo.kind, "provider");

  const thrownError = await client.rpc("conversation:cancel", ["c1"], 5);
  assert.equal(thrownError.result.ok, false);
  assert.equal(thrownError.result.error, "sshfs missing on server");
  assert.equal(thrownError.result.errorInfo.kind, "connection");
  assert.equal(thrownError.result.errorInfo.code, "EMOUNT");

  // Unknown channels, including Object.prototype names, are never dispatched.
  for (const [id, method] of [
    [6, "tag:create"],
    [7, "toString"],
    [8, "constructor"],
    [9, "__proto__"],
  ]) {
    const reply = await client.rpc(method, [], id);
    assert.deepEqual(reply, { id, result: { ok: false, error: "该平台暂不支持此操作" } }, method);
  }

  // Malformed frames close only their own connection.
  const malformed = [
    "not json",
    "null",
    '{"method":1,"args":[],"id":1}',
    '{"method":"app:state","args":{},"id":1}',
    '{"method":"app:state","args":[],"id":1.5}',
    '{"method":"app:state","args":[],"id":"1"}',
    '{"method":"app:state","args":[]}',
    "[1,2]",
  ];
  for (const payload of malformed) {
    const malformedClient = await connectWs(t, server);
    const closed = waitForClose(malformedClient.ws);
    malformedClient.ws.send(payload);
    await closed;
  }
  const replacement = await connectWs(t, server);
  assert.deepEqual((await replacement.rpc("app:state", [], 10)).result, {
    ok: true,
    conversations: [{ id: "c1" }],
  });

  // Controller events are broadcast to connected clients.
  const stateEvent = client.nextMessage((message) => message.key === "state");
  controller.emit("state", { marker: 1 });
  assert.deepEqual(await stateEvent, { key: "state", data: { marker: 1 } });
  const messageEvent = client.nextMessage((message) => message.key === "conversation-message");
  controller.emit("conversation-message", { conversationId: "c1", event: { type: "message" } });
  assert.deepEqual(await messageEvent, {
    key: "conversation-message",
    data: { conversationId: "c1", event: { type: "message" } },
  });

  // Closing another client does not break broadcasts to remaining clients.
  const other = await connectWs(t, server);
  const otherClosed = waitForClose(other.ws);
  other.ws.close();
  await otherClosed;
  const afterClose = client.nextMessage((message) => message.key === "state" && message.data?.marker === 2);
  controller.emit("state", { marker: 2 });
  assert.deepEqual(await afterClose, { key: "state", data: { marker: 2 } });
});

test("gateway local server: android platform enables lazy history and installs android update handlers", async (t) => {
  withBackendLocale(t, "en");
  const controller = makeController();
  const android = await startLocalServer(t, { controller, platform: "android" });
  assert.equal(controller.peerLazyHistory, true);
  const client = await connectWs(t, android);
  const updateState = await client.rpc("app:updateState", [], 1);
  assert.equal(updateState.result.platform, "android");
  assert.equal(updateState.result.supported, true);
  assert.equal(updateState.result.status, "idle");
  assert.equal(updateState.result.currentVersion, PACKAGE_VERSION);
  const install = await client.rpc("app:updateInstall", [], 2);
  assert.deepEqual(install.result, { ok: false, error: "请先下载更新" });

  const bridge = await httpRequest({ port: android.port, path: `${android.prefix}bridge.js` });
  assert.equal(bridge.status, 200);
  assert.ok(bridge.text.includes('platform: "android"'));

  const linuxController = makeController();
  const linux = await startLocalServer(t, { controller: linuxController, platform: "linux" });
  assert.equal(linuxController.peerLazyHistory, undefined);
  const linuxInstall = await connectWs(t, linux).then((conn) => conn.rpc("app:updateInstall", [], 1));
  assert.equal(linuxInstall.result.ok, false);
  assert.equal(linuxInstall.result.error, "Update service unavailable");
});

// ---------------------------------------------------------------------------
// gateway/local-client.js (run in a VM with minimal DOM/window stubs)
// ---------------------------------------------------------------------------

const LOCAL_CLIENT_SOURCE = readFileSync(join(REPO_ROOT, "gateway/local-client.js"), "utf8");

function loadLocalClient(overrides = {}) {
  const state = {
    reloads: 0,
    scheduled: [],
    sockets: [],
    promptCalls: [],
    promptResult: overrides.promptResult ?? "/tmp/workspace",
    querySelectorCalls: [],
    dispatched: [],
    activeElement: overrides.activeElement ?? null,
  };
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.sent = [];
      this.onopen = null;
      this.onerror = null;
      this.onclose = null;
      this.onmessage = null;
      state.sockets.push(this);
    }
    send(data) {
      this.sent.push(data);
    }
    open() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }
    message(payload) {
      const data = typeof payload === "string" ? payload : JSON.stringify(payload);
      this.onmessage?.({ data });
    }
    error() {
      this.onerror?.();
    }
    close() {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.();
    }
  }
  const location = {
    host: overrides.host ?? "127.0.0.1:9999",
    pathname: overrides.pathname ?? "/0123456789abcdef/",
    reload() {
      state.reloads += 1;
    },
  };
  const windowObj = {
    prompt(message) {
      state.promptCalls.push(message);
      return state.promptResult;
    },
  };
  if (overrides.acpBars !== undefined) windowObj.acpBars = overrides.acpBars;
  const documentObj = {
    activeElement: state.activeElement,
    querySelector(selector) {
      state.querySelectorCalls.push(selector);
      return overrides.querySelector?.(selector) ?? null;
    },
    dispatchEvent(event) {
      state.dispatched.push({ target: "document", event });
      return true;
    },
  };
  class FakeKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.key = init.key;
      this.bubbles = init.bubbles;
      this.cancelable = init.cancelable;
    }
  }
  const context = vm.createContext({
    WebSocket: FakeWebSocket,
    location,
    window: windowObj,
    document: documentObj,
    KeyboardEvent: FakeKeyboardEvent,
    setTimeout(fn, ms) {
      state.scheduled.push({ fn, ms });
      return state.scheduled.length;
    },
    clearTimeout() {},
    console,
  });
  vm.runInContext(
    `${LOCAL_CLIENT_SOURCE}\n;globalThis.__ipcRenderer = ipcRenderer;`,
    context,
    { filename: "gateway/local-client.js" },
  );
  const ws = state.sockets[0];
  return {
    ipc: context.__ipcRenderer,
    ws,
    state,
    window: windowObj,
    document: documentObj,
    location,
    sentMessages: () => ws.sent.map((entry) => JSON.parse(entry)),
    tick: () => new Promise((resolve) => setImmediate(resolve)),
  };
}

// Values returned from the VM have a different Object.prototype realm; round
// trip them so assert.deepEqual compares plain data.
function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function invokeAndReply(env, method, result, ...args) {
  const promise = env.ipc.invoke(method, ...args);
  await env.tick();
  const sent = env.sentMessages().at(-1);
  env.ws.message({ id: sent.id, result });
  return { result: plain(await promise), sent };
}

test("local-client: opens the authenticated websocket and correlates RPC replies", async () => {
  const env = loadLocalClient();
  assert.equal(env.ws.url, "ws://127.0.0.1:9999/0123456789abcdef/rpc");

  const pending = env.ipc.invoke("app:state");
  await env.tick();
  assert.equal(env.ws.sent.length, 0, "invoke waits for the websocket to open");
  env.ws.open();
  await env.tick();
  assert.deepEqual(env.sentMessages(), [{ method: "app:state", args: [], id: 1 }]);
  env.ws.message({ id: 1, result: { ok: true, snapshot: 1 } });
  assert.deepEqual(plain(await pending), { ok: true, snapshot: 1 });

  const first = env.ipc.invoke("conversation:prompt", { conversationId: "c1", text: "hi" });
  const second = env.ipc.invoke("app:fonts");
  await env.tick();
  assert.deepEqual(
    env.sentMessages().slice(1),
    [
      { method: "conversation:prompt", args: [{ conversationId: "c1", text: "hi" }], id: 2 },
      { method: "app:fonts", args: [], id: 3 },
    ],
  );
  env.ws.message({ id: 3, result: { ok: true, fonts: [] } });
  env.ws.message({ id: 2, result: { ok: true, sent: true } });
  assert.deepEqual(plain(await second), { ok: true, fonts: [] });
  assert.deepEqual(plain(await first), { ok: true, sent: true });

  const noArgs = await invokeAndReply(env, "peer:gateway", { active: false, nodes: [] });
  assert.deepEqual(noArgs.sent.args, []);
  const explicitUndefined = await invokeAndReply(
    env,
    "peer:gateway",
    { active: false, nodes: [] },
    undefined,
  );
  assert.deepEqual(explicitUndefined.sent.args, []);
  const withOptions = await invokeAndReply(
    env,
    "peer:gateway",
    { active: false, nodes: [] },
    { address: "https://gateway.example" },
  );
  assert.deepEqual(withOptions.sent.args, [{ address: "https://gateway.example" }]);

  env.ws.readyState = 0;
  await assert.rejects(env.ipc.invoke("app:state"), /本机连接中断/);
});

test("local-client: app:pickDirectory prompts locally without using the websocket", async () => {
  const env = loadLocalClient({ promptResult: "/home/me/project" });
  assert.equal(await env.ipc.invoke("app:pickDirectory"), "/home/me/project");
  assert.deepEqual(env.state.promptCalls, ["输入工作区的绝对路径"]);
  assert.equal(env.ws.sent.length, 0);

  env.state.promptResult = null;
  assert.equal(await env.ipc.invoke("app:pickDirectory"), null);
});

test("local-client: openExternal and updateInstall run native hooks after replies", async () => {
  const links = [];
  let installError = null;
  let installCalls = 0;
  const env = loadLocalClient({
    acpBars: {
      openLink(url) {
        links.push(url);
      },
      installUpdate() {
        installCalls += 1;
        return installError;
      },
    },
  });
  env.ws.open();

  const opened = await invokeAndReply(env, "app:openExternal", { ok: true }, "https://example.com/a");
  assert.deepEqual(opened.result, { ok: true });
  assert.deepEqual(links, ["https://example.com/a"]);

  const rejected = await invokeAndReply(env, "app:openExternal", { ok: false, error: "blocked" }, "file:///etc/passwd");
  assert.deepEqual(rejected.result, { ok: false, error: "blocked" });
  assert.deepEqual(links, ["https://example.com/a"]);

  const installed = await invokeAndReply(env, "app:updateInstall", { ok: true });
  assert.deepEqual(installed.result, { ok: true });
  assert.equal(installCalls, 1);

  installError = "签名不一致";
  const installFailed = await invokeAndReply(env, "app:updateInstall", { ok: true });
  assert.deepEqual(installFailed.result, { ok: false, error: "签名不一致" });
  assert.equal(installCalls, 2);

  const serverFailed = await invokeAndReply(env, "app:updateInstall", { ok: false, error: "no update" });
  assert.deepEqual(serverFailed.result, { ok: false, error: "no update" });
  assert.equal(installCalls, 2);

  env.window.acpBars = {};
  const missingHook = await invokeAndReply(env, "app:updateInstall", { ok: true });
  assert.deepEqual(missingHook.result, { ok: false, error: "请在 Android 应用中安装" });
});

test("local-client: channel close rejects pending calls, blocks new calls and schedules reload", async () => {
  const env = loadLocalClient();
  env.ws.open();

  const first = env.ipc.invoke("app:state");
  const second = env.ipc.invoke("app:fonts");
  await env.tick();
  assert.equal(env.ws.sent.length, 2);

  env.ws.close();
  assert.deepEqual(plain(await first), { ok: false, error: "本机连接中断" });
  assert.deepEqual(plain(await second), { ok: false, error: "本机连接中断" });
  assert.equal(env.state.scheduled.length, 1);
  assert.equal(env.state.scheduled[0].ms, 1300);
  assert.equal(env.state.reloads, 0);
  env.state.scheduled[0].fn();
  assert.equal(env.state.reloads, 1);

  await assert.rejects(env.ipc.invoke("app:state"), /本机连接中断/);

  const errored = loadLocalClient();
  const pending = errored.ipc.invoke("app:state");
  errored.ws.error();
  await assert.rejects(pending, /无法连接本机 ACP Remote/);
});

test("local-client: keyed events fan out to listeners and support removal", async () => {
  const env = loadLocalClient();
  env.ws.open();
  const events = [];
  const stateOne = (_event, data) => events.push(["state-1", data]);
  const stateTwo = (_event, data) => events.push(["state-2", data]);
  const update = (_event, data) => events.push(["update", data]);
  env.ipc.on("state", stateOne);
  env.ipc.on("state", stateTwo);
  env.ipc.on("update-state", update);

  env.ws.message({ key: "state", data: { n: 1 } });
  env.ws.message({ key: "update-state", data: { percent: 50 } });
  env.ws.message({ key: "unknown", data: true });
  assert.deepEqual(plain(events), [
    ["state-1", { n: 1 }],
    ["state-2", { n: 1 }],
    ["update", { percent: 50 }],
  ]);

  env.ipc.removeListener("state", stateOne);
  events.length = 0;
  env.ws.message({ key: "state", data: { n: 2 } });
  assert.deepEqual(plain(events), [["state-2", { n: 2 }]]);
  env.ipc.removeListener("state", stateTwo);
  events.length = 0;
  env.ws.message({ key: "state", data: { n: 3 } });
  assert.deepEqual(events, []);

  assert.deepEqual(plain(env.ipc.sendSync("app:systemLanguages")), ["zh-CN"]);
});

test("local-client: acpBack dispatches Escape to the topmost layer", async () => {
  function target(name, calls) {
    return {
      name,
      dispatchEvent(event) {
        calls.push({ target: name, event });
        return true;
      },
    };
  }

  {
    const calls = [];
    const active = target("active", calls);
    const env = loadLocalClient({ activeElement: active });
    assert.equal(env.window.acpBack(), false, "no layer open leaves back unhandled");
    assert.equal(calls.length, 0);
    assert.ok(env.state.querySelectorCalls.some((selector) => selector.includes(".modal-overlay")));
    assert.ok(env.state.querySelectorCalls.includes(".show-left, .show-right"));
    assert.ok(env.state.querySelectorCalls.includes(".composer-suggestions"));
  }

  {
    const calls = [];
    const overlay = target("overlay", calls);
    const active = target("active", calls);
    const env = loadLocalClient({
      activeElement: active,
      querySelector: (selector) => (selector.includes(".modal-overlay") ? overlay : null),
    });
    assert.equal(env.window.acpBack(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target, "active");
    assert.equal(calls[0].event.type, "keydown");
    assert.equal(calls[0].event.key, "Escape");
    assert.equal(calls[0].event.bubbles, true);
    assert.equal(calls[0].event.cancelable, true);
  }

  {
    const calls = [];
    const env = loadLocalClient({
      querySelector: (selector) => (selector.includes(".modal-overlay") ? target("overlay", calls) : null),
    });
    assert.equal(env.window.acpBack(), true);
    assert.equal(calls.length, 0);
    assert.equal(env.state.dispatched.length, 1);
    assert.equal(env.state.dispatched[0].target, "document");
    assert.equal(env.state.dispatched[0].event.key, "Escape");
  }

  {
    const calls = [];
    const search = target("search", calls);
    const env = loadLocalClient({
      activeElement: target("active", calls),
      querySelector: (selector) => {
        if (selector === ".show-left, .show-right") return target("panel", calls);
        if (selector === ".show-left .sidebar-search-input") return search;
        return null;
      },
    });
    assert.equal(env.window.acpBack(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target, "search");
  }

  {
    const calls = [];
    const composer = target("composer", calls);
    const env = loadLocalClient({
      activeElement: target("active", calls),
      querySelector: (selector) => {
        if (selector === ".composer-suggestions") return target("suggestions", calls);
        if (selector === ".composer textarea") return composer;
        return null;
      },
    });
    assert.equal(env.window.acpBack(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target, "composer");
  }

  {
    const calls = [];
    const active = target("active", calls);
    const env = loadLocalClient({
      activeElement: active,
      querySelector: (selector) => (selector === ".composer-suggestions" ? target("suggestions", calls) : null),
    });
    assert.equal(env.window.acpBack(), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target, "active");
  }
});

// ---------------------------------------------------------------------------
// gateway/relay.mjs
// ---------------------------------------------------------------------------

async function startRelay(t) {
  const server = relay();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  return { server, port: server.address().port };
}

function relayPost(port, path, body, { method = "POST" } = {}) {
  return httpRequest({
    port,
    path,
    method,
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const relayPath = (room, id) => `/v1/${room}/${id}`;

test("relay: validates routes, methods, body size and malformed payloads", async (t) => {
  const { server, port } = await startRelay(t);
  assert.equal(server.maxConnections, 128);
  const room = "a".repeat(64);
  const id = "1".repeat(32);
  const path = relayPath(room, id);

  const getResponse = await httpRequest({ port, path });
  assert.equal(getResponse.status, 404);
  assert.equal(getResponse.headers["access-control-allow-origin"], "*");
  assert.equal(getResponse.headers["cache-control"], "no-store");

  for (const [method, requestPath] of [
    ["POST", "/v1/short/" + id],
    ["POST", relayPath(room, "A".repeat(32))],
    ["POST", relayPath(room, "1".repeat(31))],
    ["POST", `${path}/extra`],
    ["POST", "/"],
  ]) {
    const response = await relayPost(port, requestPath, {}, { method });
    assert.equal(response.status, 404, `${method} ${requestPath}`);
  }

  for (const body of ["not json", "", "null", "[]", "{}"]) {
    const response = await relayPost(port, path, body);
    assert.equal(response.status, 400, body);
  }

  const tooBig = JSON.stringify({ hello: "x", pad: "y".repeat(1_000_000) });
  const bigResponse = await relayPost(port, path, tooBig);
  assert.equal(bigResponse.status, 413);

  const exactlyMaxHello = relayPath(room, "2".repeat(32));
  const maxHello = await relayPost(port, exactlyMaxHello, { hello: "h".repeat(1024) });
  assert.equal(maxHello.status, 200);
  const tooLongHello = await relayPost(port, relayPath(room, "3".repeat(32)), { hello: "h".repeat(1025) });
  assert.equal(tooLongHello.status, 400);
  const nonStringHello = await relayPost(port, relayPath(room, "4".repeat(32)), { hello: 5 });
  assert.equal(nonStringHello.status, 400);
});

test("relay: registers peers per room and delivers queued frames on hello", async (t) => {
  const { port } = await startRelay(t);
  const room = "a".repeat(64);
  const otherRoom = "b".repeat(64);
  const id1 = "1".repeat(32);
  const id2 = "2".repeat(32);
  const id3 = "3".repeat(32);
  const idOther = "4".repeat(32);

  const hello1 = await relayPost(port, relayPath(room, id1), { hello: "alpha" });
  assert.equal(hello1.status, 200);
  assert.equal(hello1.headers["access-control-allow-origin"], "*");
  assert.equal(hello1.headers["cache-control"], "no-store");
  assert.deepEqual(JSON.parse(hello1.text), { directory: [], inbox: [] });

  const hello2 = await relayPost(port, relayPath(room, id2), { hello: "beta" });
  assert.deepEqual(JSON.parse(hello2.text), {
    directory: [[id1, "alpha"]],
    inbox: [],
  });

  const helloOtherRoom = await relayPost(port, relayPath(otherRoom, idOther), { hello: "other" });
  assert.deepEqual(JSON.parse(helloOtherRoom.text), { directory: [], inbox: [] });

  const updated = await relayPost(port, relayPath(room, id1), { hello: "alpha-2" });
  assert.deepEqual(JSON.parse(updated.text), {
    directory: [[id2, "beta"]],
    inbox: [],
  });

  const frame = await relayPost(port, relayPath(room, id2), { to: id1, frame: "frame-1" });
  assert.equal(frame.status, 200);
  assert.equal(frame.text, "{}");

  const polled = await relayPost(port, relayPath(room, id1), { hello: "alpha-2" });
  assert.deepEqual(JSON.parse(polled.text), {
    directory: [[id2, "beta"]],
    inbox: ["frame-1"],
  });
  const drained = await relayPost(port, relayPath(room, id1), { hello: "alpha-2" });
  assert.deepEqual(JSON.parse(drained.text), {
    directory: [[id2, "beta"]],
    inbox: [],
  });

  const reply = await relayPost(port, relayPath(room, id1), { to: id2, frame: "frame-2" });
  assert.equal(reply.status, 200);
  const polledId2 = await relayPost(port, relayPath(room, id2), { hello: "beta" });
  assert.deepEqual(JSON.parse(polledId2.text), {
    directory: [[id1, "alpha-2"]],
    inbox: ["frame-2"],
  });

  // Invalid frame requests and unregistered peers.
  const badTo = await relayPost(port, relayPath(room, id2), { to: "zz", frame: "x" });
  assert.equal(badTo.status, 400);
  const badToCase = await relayPost(port, relayPath(room, id2), { to: "A".repeat(32), frame: "x" });
  assert.equal(badToCase.status, 400);
  const badFrame = await relayPost(port, relayPath(room, id2), { to: id1, frame: 12 });
  assert.equal(badFrame.status, 400);
  const unknownTarget = await relayPost(port, relayPath(room, id2), { to: "f".repeat(32), frame: "x" });
  assert.equal(unknownTarget.status, 404);
  const unknownSender = await relayPost(port, relayPath(room, id3), { to: id1, frame: "x" });
  assert.equal(unknownSender.status, 404);
  const fromOtherRoom = await relayPost(port, relayPath(otherRoom, idOther), { to: id1, frame: "x" });
  assert.equal(fromOtherRoom.status, 404);
});

test("relay: enforces the per-peer queue limit and drains frames in order", async (t) => {
  const { port } = await startRelay(t);
  const room = "c".repeat(64);
  const sender = "1".repeat(32);
  const target = "2".repeat(32);
  await relayPost(port, relayPath(room, sender), { hello: "sender" });
  await relayPost(port, relayPath(room, target), { hello: "target" });

  for (let index = 0; index < 32; index += 1) {
    const response = await relayPost(port, relayPath(room, sender), {
      to: target,
      frame: `f${index}`,
    });
    assert.equal(response.status, 200, `frame ${index}`);
  }
  const overflow = await relayPost(port, relayPath(room, sender), { to: target, frame: "overflow" });
  assert.equal(overflow.status, 429);

  const drained = await relayPost(port, relayPath(room, target), { hello: "target" });
  assert.deepEqual(JSON.parse(drained.text).inbox, Array.from({ length: 32 }, (_, index) => `f${index}`));
  const empty = await relayPost(port, relayPath(room, target), { hello: "target" });
  assert.deepEqual(JSON.parse(empty.text).inbox, []);

  const afterDrain = await relayPost(port, relayPath(room, sender), { to: target, frame: "after" });
  assert.equal(afterDrain.status, 200);
  const polled = await relayPost(port, relayPath(room, target), { hello: "target" });
  assert.deepEqual(JSON.parse(polled.text).inbox, ["after"]);
});

test("relay: expires stale peers and discards their queued frames", async (t) => {
  const { port } = await startRelay(t);
  const room = "d".repeat(64);
  const idA = "1".repeat(32);
  const idB = "2".repeat(32);
  const idC = "3".repeat(32);

  await relayPost(port, relayPath(room, idA), { hello: "a" });
  await relayPost(port, relayPath(room, idB), { hello: "b" });
  const queued = await relayPost(port, relayPath(room, idB), { to: idA, frame: "old-frame" });
  assert.equal(queued.status, 200);

  const realNow = Date.now;
  const baseNow = realNow();
  Date.now = () => baseNow + 21_000;
  let registration;
  try {
    registration = await relayPost(port, relayPath(room, idC), { hello: "c" });
  } finally {
    Date.now = realNow;
  }
  assert.equal(registration.status, 200);
  assert.deepEqual(JSON.parse(registration.text), { directory: [], inbox: [] });

  const fresh = await relayPost(port, relayPath(room, idA), { hello: "a-again" });
  assert.deepEqual(JSON.parse(fresh.text), {
    directory: [[idC, "c"]],
    inbox: [],
  });
  const expiredSend = await relayPost(port, relayPath(room, idC), { to: idB, frame: "new-frame" });
  assert.equal(expiredSend.status, 404);

  const delivered = await relayPost(port, relayPath(room, idC), { to: idA, frame: "new-frame" });
  assert.equal(delivered.status, 200);
  const polled = await relayPost(port, relayPath(room, idA), { hello: "a-again" });
  assert.deepEqual(JSON.parse(polled.text).inbox, ["new-frame"]);
});
