#!/usr/bin/env node
// Dedicated transport-service worker for pluggable node network providers.
//
// This process/worker is deliberately separate from the generic plugin host:
// transport channels carry real peer traffic and use a binary length-prefixed
// protocol rather than base64 JSON lines. Plugins loaded here are trusted code
// that register only transport providers (`ctx.transports.register`).
//
// Frame format (both directions over stdin/stdout):
//   4 bytes  uint32 BE payload length (type byte + payload)
//   1 byte   type: 1 = JSON control message, 2 = channel data
//   JSON control payload: UTF-8 JSON object
//   Data payload: 4 bytes uint32 BE channel id + raw bytes

import { pathToFileURL } from "node:url";
import { parentPort } from "node:worker_threads";

// Worker stdio alone may not keep Node 22 alive while awaiting a core reply.
// Hold the worker until shutdown or EOF. Desktop child processes have no port.
parentPort?.ref();

const FRAME_JSON = 1;
const FRAME_DATA = 2;
const MAX_FRAME = 12 * 1024 * 1024;
const HOST_CHANNEL_BASE = 1_000_000_000;

function writeFrame(type, payload) {
  const length = payload.length + 1;
  if (length > MAX_FRAME) throw new Error("Transport frame too large");
  const frame = Buffer.allocUnsafe(4 + length);
  frame.writeUInt32BE(length, 0);
  frame[4] = type;
  payload.copy(frame, 5);
  process.stdout.write(frame);
}

function sendJson(message) {
  try {
    writeFrame(FRAME_JSON, Buffer.from(JSON.stringify(message), "utf8"));
  } catch {
    /* parent is gone */
  }
}

function sendData(channelId, data) {
  try {
    const payload = Buffer.allocUnsafe(4 + data.length);
    payload.writeUInt32BE(Number(channelId) >>> 0, 0);
    data.copy(payload, 4);
    writeFrame(FRAME_DATA, payload);
  } catch {
    /* frame too large or parent gone */
  }
}

function log(pluginId, level, message) {
  sendJson({
    op: "log",
    pluginId: pluginId || null,
    level: String(level || "info").slice(0, 20),
    message: String(message ?? "").slice(0, 4000),
  });
}

const plugins = new Map(); // pluginId -> { entry, transports: Map }
const channels = new Map(); // channelId (number) -> entry
const pendingCalls = new Map(); // core call id -> { resolve, reject, timer }
let callSeq = 0;
let incomingSeq = 0;
let shuttingDown = false;
let queue = Promise.resolve();

function enqueue(task) {
  queue = queue
    .then(task)
    .catch((error) => log(null, "error", `transport host task failed: ${error?.stack || error}`));
}

function callCore(pluginId, method, params) {
  return new Promise((resolve, reject) => {
    const id = `tcall-${++callSeq}`;
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(`Core call timed out: ${method}`));
    }, 30000);
    timer.unref?.();
    pendingCalls.set(id, { resolve, reject, timer });
    sendJson({ op: "call", id, pluginId, method, params });
  });
}

function findProvider(pluginId, transportId) {
  const state = plugins.get(pluginId);
  if (!state) return null;
  return state.transports.get(transportId || "default") || null;
}

function closeEntry(entry, reason, notifyCore) {
  if (!entry || entry.closed) return;
  entry.emitClose(reason);
  if (notifyCore) sendJson({ op: "stream", event: "close", channelId: entry.channelId });
}

function closeProviderChannels(pluginId, transportId, reason, notifyCore) {
  for (const entry of [...channels.values()]) {
    if (pluginId && entry.pluginId !== pluginId) continue;
    if (transportId && entry.transportId !== transportId) continue;
    closeEntry(entry, reason, notifyCore);
  }
}

function createChannel({ pluginId, transportId, channelId, remoteNodeId, kind, incoming }) {
  if (!Number.isInteger(channelId) || channelId < 0 || channelId > 0xffffffff) {
    throw new Error("Invalid channel id");
  }
  if (channels.has(channelId)) throw new Error("Duplicate channel id");
  const dataHandlers = new Set();
  const closeHandlers = new Set();
  let closed = false;
  const entry = {
    channelId,
    pluginId,
    transportId,
    remoteNodeId,
    kind,
    closed: false,
    emitData(buffer) {
      if (closed) return;
      for (const handler of [...dataHandlers]) {
        try {
          handler(buffer);
        } catch (error) {
          log(pluginId, "error", `channel data handler failed: ${error?.stack || error}`);
        }
      }
    },
    emitClose(reason) {
      if (closed) return;
      closed = true;
      entry.closed = true;
      channels.delete(channelId);
      for (const handler of [...closeHandlers]) {
        try {
          handler(reason);
        } catch (error) {
          log(pluginId, "error", `channel close handler failed: ${error?.stack || error}`);
        }
      }
    },
  };
  const channel = {
    id: channelId,
    remoteNodeId,
    kind,
    get closed() {
      return closed;
    },
    onData(handler) {
      if (typeof handler !== "function") return () => {};
      dataHandlers.add(handler);
      return () => dataHandlers.delete(handler);
    },
    onClose(handler) {
      if (typeof handler !== "function") return () => {};
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    write(data) {
      if (closed) return false;
      let buffer;
      if (typeof data === "string") buffer = Buffer.from(data, "utf8");
      else if (Buffer.isBuffer(data)) buffer = data;
      else if (data instanceof Uint8Array) buffer = Buffer.from(data);
      else throw new Error("Channel data must be a string, Buffer, or Uint8Array");
      sendData(channelId, buffer);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      entry.closed = true;
      channels.delete(channelId);
      sendJson({ op: "stream", event: "close", channelId });
    },
  };
  entry.channel = channel;
  channels.set(channelId, entry);
  if (incoming) {
    sendJson({
      op: "stream",
      event: "open",
      pluginId,
      transportId,
      channelId,
      remoteNodeId,
      kind: kind || "peer",
    });
  }
  return channel;
}

function makeContext(state, locale) {
  const pluginId = state.entry.id;
  const meta = Object.freeze({
    id: pluginId,
    name: state.entry.name || pluginId,
    version: state.entry.version || "0.0.0",
    dir: state.entry.dir || "",
  });
  const logger = Object.freeze({
    info: (...args) => log(pluginId, "info", args.join(" ")),
    warn: (...args) => log(pluginId, "warn", args.join(" ")),
    error: (...args) => log(pluginId, "error", args.join(" ")),
  });
  const registerTransport = (contribution) => {
    if (!contribution || typeof contribution !== "object" || Array.isArray(contribution)) {
      throw new Error("ctx.transports.register requires an object");
    }
    const id = typeof contribution.id === "string" && contribution.id ? contribution.id : "default";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
      throw new Error(`Invalid transport id: ${id}`);
    }
    if (state.transports.has(id)) throw new Error(`Duplicate transport id: ${id}`);
    const record = {
      id,
      pluginId,
      name:
        typeof contribution.name === "string" && contribution.name
          ? contribution.name
          : typeof contribution.title === "string" && contribution.title
            ? contribution.title
            : id,
      description:
        typeof contribution.description === "string" ? contribution.description : "",
      start: typeof contribution.start === "function" ? contribution.start.bind(contribution) : null,
      stop: typeof contribution.stop === "function" ? contribution.stop.bind(contribution) : null,
      listNodes:
        typeof contribution.listNodes === "function"
          ? contribution.listNodes.bind(contribution)
          : null,
      dial: typeof contribution.dial === "function" ? contribution.dial.bind(contribution) : null,
      updateLocalNode:
        typeof contribution.updateLocalNode === "function"
          ? contribution.updateLocalNode.bind(contribution)
          : null,
      env: null,
    };
    state.transports.set(id, record);
    return () => {
      state.transports.delete(id);
    };
  };
  return Object.freeze({
    plugin: meta,
    locale: Object.freeze({
      current: locale || "zh-CN",
      supported: ["zh-CN", "en"],
      text: (value) => (typeof value === "string" ? value : (value?.[locale] ?? value?.en ?? "")),
      t(value) {
        return this.text(value);
      },
    }),
    logger,
    on() {
      return () => {};
    },
    effect(fn) {
      if (typeof fn !== "function") throw new Error("ctx.effect requires a function");
      const cleanup = fn();
      if (typeof cleanup === "function") state.cleanups.push(cleanup);
    },
    network: Object.freeze({
      identity: () => callCore(pluginId, "network.identity", {}),
      signTransportChallenge: (providerId, challenge, options) =>
        callCore(pluginId, "network.signTransportChallenge", {
          providerId,
          challenge,
          ...(options && typeof options.scheme === "string" ? { scheme: options.scheme } : {}),
        }),
      nodes: () => callCore(pluginId, "network.nodes", {}),
      localNode: () => callCore(pluginId, "network.localNode", {}),
    }),
    storage: Object.freeze({
      get: (key) => callCore(pluginId, "storage.get", { key }),
      set: (key, value) => callCore(pluginId, "storage.set", { key, value }),
      delete: (key) => callCore(pluginId, "storage.delete", { key }),
    }),
    secrets: Object.freeze({
      get: (key) => callCore(pluginId, "secrets.get", { key }),
      set: (key, value) => callCore(pluginId, "secrets.set", { key, value }),
      delete: (key) => callCore(pluginId, "secrets.delete", { key }),
    }),
    transports: Object.freeze({ register: registerTransport }),
  });
}

async function loadEntry(entry, locale) {
  if (!entry || typeof entry.id !== "string" || !entry.id) throw new Error("Invalid transport plugin entry");
  if (typeof entry.mainPath !== "string" || !entry.mainPath) throw new Error("Missing transport entry file");
  if (plugins.has(entry.id)) throw new Error(`Duplicate transport plugin: ${entry.id}`);
  const state = {
    entry,
    transports: new Map(),
    cleanups: [],
    active: false,
  };
  const ctx = makeContext(state, locale);
  plugins.set(entry.id, state);
  try {
    const mod = await import(pathToFileURL(entry.mainPath).href);
    let activate = mod?.default;
    if (typeof activate !== "function") activate = mod?.activate;
    if (typeof activate !== "function") activate = mod?.apply;
    if (typeof activate !== "function") {
      throw new Error("Transport module must export an activate/apply/default function");
    }
    const cleanup = await activate(ctx);
    if (typeof cleanup === "function") state.cleanups.push(cleanup);
    state.active = true;
  } catch (error) {
    for (const cleanup of state.cleanups.splice(0).reverse()) {
      try {
        await cleanup();
      } catch {
        /* ignore */
      }
    }
    plugins.delete(entry.id);
    throw error;
  }
}

async function handleInit(message) {
  const locale = typeof message.locale === "string" ? message.locale : "zh-CN";
  const errors = [];
  const entries = [
    ...(Array.isArray(message.builtins) ? message.builtins : []),
    ...(Array.isArray(message.plugins) ? message.plugins : []),
  ];
  for (const entry of entries) {
    try {
      await loadEntry(entry, locale);
    } catch (error) {
      errors.push({
        id: entry?.id || null,
        error: error?.message ? String(error.message) : String(error),
      });
      log(entry?.id || null, "error", `failed to load transport module: ${error?.message || error}`);
    }
  }
  const transports = [];
  for (const state of plugins.values()) {
    for (const provider of state.transports.values()) {
      transports.push({
        pluginId: provider.pluginId,
        transportId: provider.id,
        id: provider.id,
        name: provider.name,
        description: provider.description,
      });
    }
  }
  sendJson({ op: "ready", transports, errors });
}

async function handleRequest(message) {
  const id = message.id;
  const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
  try {
    const pluginId = typeof payload.pluginId === "string" ? payload.pluginId : "";
    const transportId =
      typeof payload.transportId === "string" && payload.transportId
        ? payload.transportId
        : "default";
    const provider = findProvider(pluginId, transportId);
    let result;
    if (message.method === "transport.start") {
      if (!provider) throw new Error(`Transport not found: ${pluginId}/${transportId}`);
      const env = {
        localNode:
          payload.node && typeof payload.node === "object" && !Array.isArray(payload.node)
            ? payload.node
            : null,
        config:
          payload.config && typeof payload.config === "object" && !Array.isArray(payload.config)
            ? payload.config
            : null,
        setNodes: (nodes) =>
          sendJson({
            op: "stream",
            event: "nodes",
            pluginId,
            transportId,
            nodes: Array.isArray(nodes) ? nodes : [],
          }),
        setStatus: (status) =>
          sendJson({
            op: "stream",
            event: "status",
            pluginId,
            transportId,
            status: status && typeof status === "object" ? status : {},
          }),
        accept: (remoteNodeId, options) => {
          const channelId = HOST_CHANNEL_BASE + ++incomingSeq;
          const kind =
            options && typeof options === "object" && typeof options.kind === "string"
              ? options.kind
              : "peer";
          return createChannel({
            pluginId,
            transportId,
            channelId,
            remoteNodeId: typeof remoteNodeId === "string" ? remoteNodeId : "",
            kind,
            incoming: true,
          });
        },
      };
      provider.env = env;
      if (provider.start) await provider.start(env);
      result = true;
    } else if (message.method === "transport.stop") {
      if (provider) {
        if (provider.stop) await provider.stop();
        provider.env = null;
        closeProviderChannels(pluginId, transportId, "transport-stopped", true);
      }
      result = true;
    } else if (message.method === "transport.listNodes") {
      if (!provider || !provider.listNodes) result = [];
      else {
        const nodes = await provider.listNodes();
        result = Array.isArray(nodes) ? nodes : [];
      }
    } else if (message.method === "transport.dial") {
      if (!provider) throw new Error(`Transport not found: ${pluginId}/${transportId}`);
      if (!provider.dial) throw new Error(`Transport ${transportId} does not support dial`);
      const channelId = payload.channelId;
      if (!Number.isInteger(channelId)) throw new Error("Invalid channel id");
      const remoteNodeId = typeof payload.remoteNodeId === "string" ? payload.remoteNodeId : "";
      const kind =
        payload.options && typeof payload.options === "object" &&
        typeof payload.options.kind === "string"
          ? payload.options.kind
          : "node-rpc";
      const channel = createChannel({
        pluginId,
        transportId,
        channelId,
        remoteNodeId,
        kind,
        incoming: false,
      });
      try {
        const dialed = await provider.dial(
          remoteNodeId,
          payload.options && typeof payload.options === "object" ? payload.options : {},
          channel,
        );
        if (dialed === false) throw new Error("Transport provider refused the connection");
      } catch (error) {
        channel.close();
        throw error;
      }
      result = true;
    } else if (message.method === "transport.updateLocalNode") {
      if (provider && provider.env) {
        provider.env.localNode = payload.node || null;
        if (provider.updateLocalNode) await provider.updateLocalNode(payload.node || null);
      }
      result = true;
    } else {
      throw new Error(`Unknown transport host request: ${String(message.method)}`);
    }
    try {
      JSON.stringify(result === undefined ? null : result);
    } catch {
      throw new Error("Transport host result is not JSON serializable");
    }
    sendJson({ op: "response", id, ok: true, result: result === undefined ? null : result });
  } catch (error) {
    sendJson({
      op: "response",
      id,
      ok: false,
      error: error?.message ? String(error.message) : String(error),
    });
  }
}

function handleCoreStream(message) {
  if (!message || typeof message !== "object") return;
  if (message.event === "close") {
    const entry = channels.get(message.channelId);
    if (entry) entry.emitClose("core");
  }
}

function handleResult(message) {
  const pending = pendingCalls.get(message.id);
  if (!pending) return;
  pendingCalls.delete(message.id);
  clearTimeout(pending.timer);
  if (message.ok) pending.resolve(message.result ?? null);
  else pending.reject(new Error(message.error || "Core call failed"));
}

function dispatchFrame(type, payload) {
  if (type === FRAME_JSON) {
    let message;
    try {
      message = JSON.parse(payload.toString("utf8"));
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.op === "init") enqueue(() => handleInit(message));
    else if (message.op === "request") enqueue(() => handleRequest(message));
    else if (message.op === "result") handleResult(message);
    else if (message.op === "stream") handleCoreStream(message);
    else if (message.op === "localNode") {
      for (const state of plugins.values()) {
        for (const provider of state.transports.values()) {
          if (!provider.env) continue;
          provider.env.localNode = message.node || null;
          if (provider.updateLocalNode) {
            Promise.resolve(provider.updateLocalNode(message.node || null)).catch((error) =>
              log(provider.pluginId, "error", `updateLocalNode failed: ${error?.message || error}`),
            );
          }
        }
      }
    } else if (message.op === "shutdown") {
      void shutdown();
    }
    return;
  }
  if (type === FRAME_DATA) {
    if (payload.length < 4) return;
    const channelId = payload.readUInt32BE(0);
    const data = payload.subarray(4);
    const entry = channels.get(channelId);
    if (entry) entry.emitData(data);
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const state of plugins.values()) {
    for (const provider of state.transports.values()) {
      try {
        if (provider.stop) await provider.stop();
      } catch {
        /* ignore */
      }
      provider.env = null;
    }
  }
  closeProviderChannels(null, null, "shutdown", false);
  for (const pending of pendingCalls.values()) {
    clearTimeout(pending.timer);
    pending.reject(new Error("Transport host is shutting down"));
  }
  pendingCalls.clear();
  process.exit?.(0);
}

let rx = Buffer.alloc(0);
function fatal(error) {
  log(null, "error", error?.message ? String(error.message) : String(error));
  try {
    process.exit(1);
  } catch {
    /* ignore */
  }
}
process.stdin.on("data", (chunk) => {
  const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
  rx = rx.length ? Buffer.concat([rx, buffer]) : buffer;
  while (rx.length >= 4) {
    const length = rx.readUInt32BE(0);
    if (length < 1 || length > MAX_FRAME) {
      fatal(new Error(`Invalid transport frame length: ${length}`));
      return;
    }
    if (rx.length < 4 + length) break;
    const type = rx[4];
    const payload = rx.subarray(5, 4 + length);
    rx = rx.subarray(4 + length);
    try {
      dispatchFrame(type, payload);
    } catch (error) {
      log(null, "error", `dispatch failed: ${error?.stack || error}`);
    }
  }
});
process.stdin.on("end", () => void shutdown());
process.stdin.on("close", () => void shutdown());
process.stdin.resume();

process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.on("uncaughtException", (error) => log(null, "error", `uncaught exception: ${error?.stack || error}`));
process.on("unhandledRejection", (reason) => log(null, "error", `unhandled rejection: ${reason?.stack || reason}`));
