#!/usr/bin/env node
// Extension host process: loads trusted plugins outside the Electron main and
// renderer processes. Communication with the core uses newline-delimited JSON
// objects on stdin/stdout. Plugins run with this process's full OS permissions.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import {
  addPluginCommand,
  HARNESS_ID_RE,
  PLUGIN_EVENTS,
} from "./plugin-protocol.mjs";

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

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assignOwn(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Copy a value into a JSON-transferable shape without validating it. Invalid
 * field shapes are preserved as best as possible so the plugin manager
 * (electron/lib/plugins.mjs) can report them per harness in
 * plugin.harnessErrors (the plugin stays active).
 */
function cloneTransferable(value, depth = 0) {
  if (value === null || value === undefined) return value;
  const type = typeof value;
  if (type === "string" || type === "number" || type === "boolean") return value;
  if (type === "bigint" || type === "function" || type === "symbol") return null;
  if (depth > 16) return null;
  if (Array.isArray(value)) return value.map((item) => cloneTransferable(item, depth + 1));
  if (isPlainObject(value)) {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      assignOwn(out, key, cloneTransferable(entry, depth + 1));
    }
    return out;
  }
  return null;
}

/**
 * Validate and normalize a harness contribution registered through
 * ctx.harnesses.register. Only structural problems throw synchronously so the
 * plugin author gets an actionable error: plain object, id/kind shape, required
 * name, duplicate id, adapter-vs-command exclusivity, and supportsOnlyA needing
 * a non-empty onlyA strategy. Field-level validation (limits, env/args/secrets
 * shapes, adapter path/realpath/size checks) and conflict checks happen in the
 * plugin manager so a bad single harness does not take the whole plugin down.
 */
function normalizeHarnessContribution(contribution) {
  if (!isPlainObject(contribution)) {
    throw new Error("ctx.harnesses.register 需要一个普通对象");
  }
  const id = contribution.id;
  if (typeof id !== "string" || !HARNESS_ID_RE.test(id)) {
    throw new Error(`Harness id 无效：${JSON.stringify(id)}（需匹配 ${HARNESS_ID_RE}）`);
  }
  const kind = contribution.kind;
  if (typeof kind !== "string" || !HARNESS_ID_RE.test(kind)) {
    throw new Error(`Harness "${id}" 的 kind 无效：${JSON.stringify(kind)}（需匹配 ${HARNESS_ID_RE}）`);
  }
  if (typeof contribution.name !== "string" || !contribution.name.trim()) {
    throw new Error(`Harness "${id}" 必须提供非空 name`);
  }
  const hasAdapter = contribution.adapter !== undefined && contribution.adapter !== null;
  let command;
  if (hasAdapter) {
    if (contribution.command !== undefined && contribution.command !== null) {
      throw new Error(`Harness "${id}" 使用 adapter 时不能同时提供 command`);
    }
  } else if (typeof contribution.command !== "string" || !contribution.command.trim()) {
    throw new Error(`Harness "${id}" 必须提供 adapter 或非空 command`);
  } else {
    command = contribution.command;
  }
  if (contribution.supportsOnlyA === true) {
    const onlyA = contribution.onlyA;
    const hasStrategy =
      isPlainObject(onlyA) &&
      ((Array.isArray(onlyA.args) && onlyA.args.length > 0) ||
        (isPlainObject(onlyA.env) && Object.keys(onlyA.env).length > 0));
    if (!hasStrategy) {
      throw new Error(
        `Harness "${id}" 声明 supportsOnlyA 为 true 时必须提供非空的 onlyA.args 或 onlyA.env`,
      );
    }
  }
  const normalized = { id, kind, name: contribution.name.trim() };
  if (contribution.description !== undefined && contribution.description !== null) {
    normalized.description = cloneTransferable(contribution.description);
  }
  if (command !== undefined) normalized.command = command;
  normalized.args =
    contribution.args === undefined || contribution.args === null
      ? []
      : cloneTransferable(contribution.args);
  if (contribution.versionArgs !== undefined && contribution.versionArgs !== null) {
    normalized.versionArgs = cloneTransferable(contribution.versionArgs);
  }
  if (contribution.version !== undefined && contribution.version !== null) {
    normalized.version = cloneTransferable(contribution.version);
  }
  if (contribution.pluginConnectionId !== undefined && contribution.pluginConnectionId !== null) {
    normalized.pluginConnectionId = cloneTransferable(contribution.pluginConnectionId);
  }
  if (contribution.env !== undefined && contribution.env !== null) {
    normalized.env = cloneTransferable(contribution.env);
  }
  normalized.supportsOnlyA =
    contribution.supportsOnlyA === undefined || contribution.supportsOnlyA === null
      ? false
      : cloneTransferable(contribution.supportsOnlyA);
  if (contribution.onlyA !== undefined && contribution.onlyA !== null) {
    normalized.onlyA = cloneTransferable(contribution.onlyA);
  }
  if (contribution.secrets !== undefined && contribution.secrets !== null) {
    normalized.secrets = cloneTransferable(contribution.secrets);
  }
  if (hasAdapter) {
    const adapter = cloneTransferable(contribution.adapter);
    if (isPlainObject(adapter) && typeof adapter.entry === "string" && adapter.entry) {
      if (adapter.files === undefined || adapter.files === null) {
        adapter.files = [adapter.entry];
      } else if (Array.isArray(adapter.files)) {
        if (!adapter.files.includes(adapter.entry)) adapter.files.push(adapter.entry);
      }
      // A non-array files value is preserved as-is so the manager rejects it.
    }
    normalized.adapter = adapter;
  }
  return normalized;
}

function registerHarness(state, contribution) {
  const normalized = normalizeHarnessContribution(contribution);
  if (state.harnesses.has(normalized.id)) {
    throw new Error(`Harness id 重复：${normalized.id}`);
  }
  state.harnesses.set(normalized.id, normalized);
  notifyHarnesses(state);
  return () => {
    if (state.harnesses.get(normalized.id) === normalized) {
      state.harnesses.delete(normalized.id);
      notifyHarnesses(state);
    }
  };
}

function notifyHarnesses(state) {
  if (!state.active || !readySent) return;
  send({
    op: "harnesses",
    pluginId: state.entry.id,
    harnesses: [...state.harnesses.values()],
  });
}

function registerCommand(state, contribution) {
  const key = addPluginCommand(state.commands, contribution);
  const command = state.commands.get(key);
  notifyCommands(state);
  return () => {
    if (state.commands.get(key) !== command) return;
    state.commands.delete(key);
    notifyCommands(state);
  };
}

function notifyCommands(state) {
  if (!state.active || !readySent || state.commandsPending) return;
  // Batch synchronous replacements to avoid publishing intermediate lists.
  state.commandsPending = true;
  queueMicrotask(() => {
    state.commandsPending = false;
    if (!state.active || shuttingDown) return;
    send({ op: "commands", pluginId: state.entry.id, commands: [...state.commands.values()] });
  });
}

const CONTRIBUTION_KINDS = Object.freeze({
  panels: "面板",
  sidebar: "侧栏组件",
  settings: "设置页",
  connections: "连接栏组件",
});

function contributionKindLabel(kind) {
  return CONTRIBUTION_KINDS[kind] || "贡献";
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
let readySent = false;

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
  const registerContribution = (kind, contribution) => {
    const label = contributionKindLabel(kind);
    if (!contribution || typeof contribution !== "object") {
      throw new Error(`ctx.${kind}.register 需要一个${label}对象`);
    }
    const contributionId =
      typeof contribution.id === "string" && contribution.id ? contribution.id : "default";
    const store = state[kind];
    if (store.has(contributionId)) {
      throw new Error(`${label} id 重复：${contributionId}`);
    }
    if (typeof contribution.render !== "function") {
      throw new Error(`${label}必须提供 render 函数`);
    }
    const record = {
      id: contributionId,
      title:
        typeof contribution.title === "string" && contribution.title
          ? contribution.title
          : contributionId,
      description:
        typeof contribution.description === "string" ? contribution.description : "",
      render: contribution.render.bind(contribution),
      action:
        typeof contribution.action === "function" ? contribution.action.bind(contribution) : null,
    };
    store.set(contributionId, record);
    return () => {
      store.delete(contributionId);
    };
  };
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
      list: () => callCore(id, "conversations.list", {}),
      sync: (input) =>
        callCore(id, "conversations.sync", input && typeof input === "object" ? input : {}),
    }),
    panels: Object.freeze({
      register: (panel) => registerContribution("panels", panel),
    }),
    sidebar: Object.freeze({
      register: (contribution) => registerContribution("sidebar", contribution),
    }),
    connections: Object.freeze({
      register: (contribution) => registerContribution("connections", contribution),
    }),
    settings: Object.freeze({
      register: (contribution) => registerContribution("settings", contribution),
    }),
    secrets: Object.freeze({
      get: (key) => callCore(id, "secrets.get", { key }),
      set: (key, value) => callCore(id, "secrets.set", { key, value }),
      delete: (key) => callCore(id, "secrets.delete", { key }),
    }),
    harnesses: Object.freeze({
      register: (contribution) => registerHarness(state, contribution),
    }),
    commands: Object.freeze({
      register: (contribution) => registerCommand(state, contribution),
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
  state.panels.clear();
  state.sidebar.clear();
  state.connections.clear();
  state.settings.clear();
  state.harnesses.clear();
  state.commands.clear();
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
    panels: new Map(),
    sidebar: new Map(),
    connections: new Map(),
    settings: new Map(),
    harnesses: new Map(),
    commands: new Map(),
    commandsPending: false,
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
      const loaded = plugins.get(entry.id);
      const summarize = (map) =>
        [...map.values()].map((item) => ({
          id: item.id,
          title: item.title,
          description: item.description,
        }));
      results.push({
        id,
        ok: true,
        panels: loaded ? summarize(loaded.panels) : [],
        sidebar: loaded ? summarize(loaded.sidebar) : [],
        connections: loaded ? summarize(loaded.connections) : [],
        settings: loaded ? summarize(loaded.settings) : [],
        harnesses: loaded ? [...loaded.harnesses.values()] : [],
      });
    } catch (error) {
      results.push({
        id,
        ok: false,
        error: error && error.message ? String(error.message) : String(error),
      });
    }
  }
  // An earlier plugin can update its commands while another is activating.
  for (const result of results) {
    if (result.ok) result.commands = [...plugins.get(result.id).commands.values()];
  }
  readySent = true;
  send({ op: "ready", results });
}

async function handleRequest(msg) {
  const id = msg.id;
  const payload = msg.payload && typeof msg.payload === "object" ? msg.payload : {};
  try {
    const pluginId = typeof payload.pluginId === "string" ? payload.pluginId : "";
    const kind =
      msg.method === "sidebar.render" || msg.method === "sidebar.action"
        ? "sidebar"
        : msg.method === "connections.render" || msg.method === "connections.action"
          ? "connections"
          : msg.method === "settings.render" || msg.method === "settings.action"
            ? "settings"
            : "panels";
    const itemId =
      kind === "sidebar"
        ? typeof payload.sidebarId === "string" && payload.sidebarId
          ? payload.sidebarId
          : "default"
        : kind === "connections"
          ? typeof payload.connectionId === "string" && payload.connectionId
            ? payload.connectionId
            : "default"
          : kind === "settings"
            ? typeof payload.settingsId === "string" && payload.settingsId
              ? payload.settingsId
              : "default"
            : typeof payload.panelId === "string" && payload.panelId
              ? payload.panelId
              : "default";
    const state = plugins.get(pluginId);
    if (!state || !state.active) throw new Error(`插件未运行：${pluginId}`);
    const item = state[kind].get(itemId);
    if (!item) {
      const label = contributionKindLabel(kind);
      throw new Error(
        `${label}不存在：${pluginId}/${itemId}`,
      );
    }
    let result;
    if (
      msg.method === "panel.render" ||
      msg.method === "sidebar.render" ||
      msg.method === "connections.render" ||
      msg.method === "settings.render"
    ) {
      result = await item.render(payload.input && typeof payload.input === "object" ? payload.input : {});
    } else if (
      msg.method === "panel.action" ||
      msg.method === "sidebar.action" ||
      msg.method === "connections.action" ||
      msg.method === "settings.action"
    ) {
      if (!item.action) {
        const label = contributionKindLabel(kind);
        throw new Error(
          `${label}不支持操作：${pluginId}/${itemId}`,
        );
      }
      result = await item.action(
        payload.action && typeof payload.action === "object" ? payload.action : {},
        payload.input && typeof payload.input === "object" ? payload.input : {},
      );
    } else {
      throw new Error(`未知的插件请求：${String(msg.method)}`);
    }
    const view = result === undefined ? null : result;
    try {
      JSON.stringify(view);
    } catch {
      throw new Error("插件返回的页面数据无法序列化");
    }
    send({ op: "response", id, ok: true, result: view });
  } catch (error) {
    send({
      op: "response",
      id,
      ok: false,
      error: error && error.message ? String(error.message) : String(error),
    });
  }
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
  else if (msg.op === "request") enqueue(() => handleRequest(msg));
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
