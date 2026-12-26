#!/usr/bin/env node
// Extension host process: loads trusted plugins outside the Electron main and
// renderer processes. Communication with the core uses newline-delimited JSON
// objects on stdin/stdout. Plugins run with this process's full OS permissions.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { PLUGIN_EVENTS } from "./plugin-protocol.mjs";

const protocolWrite = process.stdout.write.bind(process.stdout);

function send(message) {
  try {
    protocolWrite(`${JSON.stringify(message)}\n`);
  } catch {
    /* parent is gone */
  }
}

function formatArg(value) {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || value.message;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function emitLog(pluginId, level, args) {
  const message = args.map(formatArg).join(" ").slice(0, 4000);
  send({ op: "log", pluginId: pluginId || null, level, message });
}

// Plugins commonly call console.log(); route whatever they write to stdout
// into protocol log messages so it cannot corrupt the JSON channel.
process.stdout.write = function (chunk, encoding, callback) {
  const text = typeof chunk === "string"
    ? chunk
    : Buffer.isBuffer(chunk)
      ? chunk.toString("utf8")
      : String(chunk);
  emitLog(null, "info", [text.replace(/\n$/, "")]);
  if (typeof encoding === "function") encoding();
  else if (typeof callback === "function") callback();
  return true;
};

const plugins = new Map();
const pendingCalls = new Map();
let callSeq = 0;
let shuttingDown = false;
let queue = Promise.resolve();

function enqueue(task) {
  queue = queue
    .then(task)
    .catch((error) => emitLog(null, "error", [`host task failed: ${formatArg(error)}`]));
}

function callCore(pluginId, method, params) {
  return new Promise((resolve, reject) => {
    const id = `call-${++callSeq}`;
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(`核心调用超时：${method}`));
    }, 30000);
    pendingCalls.set(id, { resolve, reject, timer });
    send({ op: "call", id, pluginId, method, params });
  });
}

function handleResult(msg) {
  const entry = pendingCalls.get(msg.id);
  if (!entry) return;
  pendingCalls.delete(msg.id);
  clearTimeout(entry.timer);
  if (msg.ok) entry.resolve(msg.result ?? null);
  else entry.reject(new Error(msg.error || "核心调用失败"));
}

function makeContext(state) {
  const { id } = state.entry;
  const meta = Object.freeze({
    id,
    name: state.entry.name || id,
    version: state.entry.version || "0.0.0",
    dir: state.entry.dir || "",
  });
  const logger = Object.freeze({
    info: (...args) => emitLog(id, "info", args),
    warn: (...args) => emitLog(id, "warn", args),
    error: (...args) => emitLog(id, "error", args),
  });
  return Object.freeze({
    plugin: meta,
    logger,
    on(event, handler) {
      if (typeof event !== "string" || !PLUGIN_EVENTS.includes(event)) {
        throw new Error(`未知的插件事件：${String(event)}`);
      }
      if (typeof handler !== "function") {
        throw new Error("事件处理器必须是函数");
      }
      let handlers = state.handlers.get(event);
      if (!handlers) {
        handlers = new Set();
        state.handlers.set(event, handlers);
      }
      handlers.add(handler);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        handlers.delete(handler);
        if (handlers.size === 0) state.handlers.delete(event);
      };
    },
    effect(fn) {
      if (typeof fn !== "function") throw new Error("ctx.effect 需要一个函数");
      const cleanup = fn();
      if (typeof cleanup === "function") state.cleanups.push(cleanup);
      else if (cleanup !== undefined && cleanup !== null) {
        throw new Error("ctx.effect 只能返回清理函数或 undefined");
      }
    },
    conversations: Object.freeze({
      rename: (conversationId, title) =>
        callCore(id, "conversations.rename", { conversationId, title }),
    }),
  });
}

async function disposeState(state) {
  const cleanups = state.cleanups.splice(0).reverse();
  for (const cleanup of cleanups) {
    try {
      await cleanup();
    } catch (error) {
      emitLog(state.id, "error", [`清理失败：${formatArg(error)}`]);
    }
  }
  state.handlers.clear();
  state.active = false;
}

async function loadPlugin(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id) {
    throw new Error("无效的插件条目");
  }
  if (typeof entry.main !== "string" || !entry.main) {
    throw new Error("插件缺少入口文件");
  }
  if (plugins.has(entry.id)) throw new Error(`插件已加载：${entry.id}`);
  const state = {
    entry,
    handlers: new Map(),
    cleanups: [],
    active: false,
  };
  const ctx = makeContext(state);
  plugins.set(entry.id, state);
  try {
    const mod = await import(pathToFileURL(entry.main).href);
    let activate = mod?.default;
    if (typeof activate !== "function") activate = mod?.activate;
    if (typeof activate !== "function") activate = mod?.apply;
    if (typeof activate !== "function") {
      throw new Error("入口模块必须导出 activate / apply 函数或 default 函数");
    }
    const cleanup = await activate(ctx);
    if (cleanup !== undefined && cleanup !== null && typeof cleanup !== "function") {
      throw new Error("activate 只能返回清理函数或 undefined");
    }
    if (typeof cleanup === "function") state.cleanups.push(cleanup);
    state.active = true;
  } catch (error) {
    await disposeState(state);
    plugins.delete(entry.id);
    throw error;
  }
}

async function handleInit(msg) {
  const results = [];
  const entries = Array.isArray(msg.plugins) ? msg.plugins : [];
  for (const entry of entries) {
    const id = entry && typeof entry.id === "string" ? entry.id : "";
    try {
      await loadPlugin(entry);
      results.push({ id, ok: true });
    } catch (error) {
      results.push({
        id,
        ok: false,
        error: error && error.message ? String(error.message) : String(error),
      });
    }
  }
  send({ op: "ready", results });
}

async function dispatchEvent(event, payload) {
  for (const state of [...plugins.values()]) {
    if (!state.active) continue;
    const handlers = state.handlers.get(event);
    if (!handlers || handlers.size === 0) continue;
    for (const handler of [...handlers]) {
      try {
        await handler(payload);
      } catch (error) {
        emitLog(state.entry.id, "error", [`事件 ${event} 处理失败：${formatArg(error)}`]);
      }
    }
  }
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const state of [...plugins.values()]) {
    await disposeState(state);
  }
  plugins.clear();
  for (const entry of pendingCalls.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error("插件宿主正在关闭"));
  }
  pendingCalls.clear();
  try {
    process.stdin.pause();
  } catch {
    /* ignore */
  }
  process.exit(code);
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.op === "init") enqueue(() => handleInit(msg));
  else if (msg.op === "event") enqueue(() => dispatchEvent(msg.event, msg.payload));
  else if (msg.op === "result") handleResult(msg);
  else if (msg.op === "shutdown") enqueue(() => shutdown(0));
});
rl.on("close", () => {
  void shutdown(0);
});

process.on("SIGTERM", () => void shutdown(0));
process.on("SIGINT", () => void shutdown(0));
process.on("uncaughtException", (error) => {
  emitLog(null, "error", [`uncaught exception: ${formatArg(error)}`]);
  setTimeout(() => process.exit(1), 20);
});
process.on("unhandledRejection", (reason) => {
  emitLog(null, "error", [`unhandled rejection: ${formatArg(reason)}`]);
});
