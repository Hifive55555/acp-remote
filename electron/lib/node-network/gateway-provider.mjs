// Built-in transport provider for the production remote gateway.
//
// This module runs inside the dedicated transport worker and speaks the
// existing `/acp-peer/v2` WebSocket protocol: Ed25519 challenge auth using the
// legacy `acp-gateway/2:<challenge>` transcript, `{list}` directory updates,
// and 35-byte framed channels (18-byte remote node id + 16-byte nonce + type).
//
// Peer channels keep an empty OPEN payload so older ACP Remote clients remain
// compatible. New non-peer channels (for example node-rpc capability calls)
// carry a small JSON header in the OPEN payload; old peers never dial these.

import WebSocket from "../../../gateway/vendor/ws/wrapper.mjs";
import { randomBytes } from "node:crypto";

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;
const NODE_ID_RE = /^p_[0-9a-f]{16}$/;
const MAX_CHANNELS = 48;

function channelKey(remoteId, nonce) {
  return `${remoteId}:${Buffer.from(nonce).toString("hex")}`;
}

export default function activate(ctx) {
  let env = null;
  let ws = null;
  let stopped = false;
  let address = "";
  let identity = null;
  let localNode = null;
  let nodes = [];
  let lastAnnounceState = "";
  let authReady = false;
  let reconnectTimer = null;
  let retryAttempt = 0;
  let announceTimer = null;
  let probeTimer = null;
  let deadlineTimer = null;
  let lastSeen = 0;
  const channels = new Map();

  function setStatus(status) {
    try {
      env?.setStatus?.(status);
    } catch {
      /* ignore */
    }
  }

  function setNodes(next) {
    nodes = next;
    try {
      env?.setNodes?.(nodes);
    } catch {
      /* ignore */
    }
  }

  function sendFrame(targetId, nonce, type, data = Buffer.alloc(0)) {
    const socket = ws;
    if (!socket || socket.readyState !== 1) return false;
    if (socket.bufferedAmount > 16 * 1024 * 1024) return false;
    const header = Buffer.alloc(35);
    header.write(String(targetId).slice(0, 18).padEnd(18, "\0"), 0, 18, "utf8");
    Buffer.from(nonce).copy(header, 18, 0, 16);
    header[34] = type;
    const frame = data && data.length ? Buffer.concat([header, Buffer.from(data)]) : header;
    socket.send(frame);
    return true;
  }

  function closeChannelEntry(entry, notifyCore = true) {
    if (!entry) return;
    channels.delete(entry.key);
    try {
      if (notifyCore) entry.channel.close();
    } catch {
      /* ignore */
    }
  }

  function closeAllChannels() {
    for (const entry of [...channels.values()]) closeChannelEntry(entry, true);
  }

  function normalizeNodes(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    const selfId = identity?.nodeId;
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      if (typeof raw.id !== "string" || !NODE_ID_RE.test(raw.id) || raw.id === selfId) continue;
      const capabilities = [];
      if (Array.isArray(raw.capabilities)) {
        for (const capability of raw.capabilities) {
          if (!capability || typeof capability !== "object") continue;
          const id = typeof capability.id === "string" ? capability.id : "";
          const kind = typeof capability.kind === "string" ? capability.kind : "";
          if (!id || !kind) continue;
          capabilities.push({
            pluginId: typeof capability.pluginId === "string" ? capability.pluginId : "",
            id,
            kind,
            title: typeof capability.title === "string" ? capability.title : id,
            description: typeof capability.description === "string" ? capability.description : "",
          });
        }
      }
      out.push({
        id: raw.id,
        name: typeof raw.name === "string" && raw.name ? raw.name.slice(0, 160) : raw.id,
        platform: typeof raw.platform === "string" ? raw.platform.slice(0, 32) : "unknown",
        enabled: raw.enabled === true,
        ...(typeof raw.publicKey === "string" && raw.publicKey ? { publicKey: raw.publicKey } : {}),
        ...(typeof raw.tenant === "string" && raw.tenant ? { tenant: raw.tenant } : {}),
        capabilities,
      });
    }
    return out;
  }

  function handleFrame(buffer) {
    if (!buffer || buffer.length < 35 || !env) return;
    const remoteId = buffer.toString("utf8", 0, 18);
    if (!NODE_ID_RE.test(remoteId)) return;
    if (!nodes.some((node) => node.id === remoteId)) return;
    const nonce = buffer.subarray(18, 34);
    const type = buffer[34];
    const key = channelKey(remoteId, nonce);
    if (type === OPEN) {
      if (channels.has(key) || channels.size >= MAX_CHANNELS) return;
      let kind = "peer";
      const payload = buffer.subarray(35);
      if (payload.length) {
        try {
          const meta = JSON.parse(payload.toString("utf8"));
          if (meta && meta.v === 1 && typeof meta.kind === "string") kind = meta.kind;
        } catch {
          /* Unknown/open payload from a newer peer: treat as peer data. */
        }
      }
      let channel;
      try {
        channel = env.accept(remoteId, { kind });
      } catch {
        return;
      }
      const entry = { key, channel, remoteId, nonce: Buffer.from(nonce) };
      channels.set(key, entry);
      channel.onData((data) => {
        sendFrame(remoteId, entry.nonce, DATA, data);
      });
      channel.onClose(() => {
        channels.delete(key);
        sendFrame(remoteId, entry.nonce, CLOSE);
      });
    } else if (type === DATA) {
      const entry = channels.get(key);
      if (entry) entry.channel.write(buffer.subarray(35));
    } else if (type === CLOSE) {
      const entry = channels.get(key);
      if (entry) closeChannelEntry(entry, true);
    }
  }

  function announce(signature) {
    const socket = ws;
    if (!socket || socket.readyState !== 1 || !identity) return;
    const node = localNode || env?.localNode || {};
    const info = {
      name: node.name || identity.name || "ACP Remote",
      enabled: node.enabled !== false,
      platform: node.platform || identity.platform || process.platform,
    };
    const state = JSON.stringify(info);
    if (!signature && state === lastAnnounceState) return;
    lastAnnounceState = state;
    const message = { ...info, pub: identity.publicKey };
    if (signature) message.signature = signature;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      /* close handler will reconnect */
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    // Limit background wakeups when a mobile device stays offline.
    const delay = Math.min(30000, 1200 * 2 ** retryAttempt) + Math.random() * 1000;
    retryAttempt = Math.min(retryAttempt + 1, 5);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
    reconnectTimer.unref?.();
  }

  function connect() {
    if (stopped || !address) return;
    let url;
    try {
      url = new URL(address);
      if (url.protocol === "https:") url.protocol = "wss:";
      else if (url.protocol === "http:" || url.protocol === "ws:") url.protocol = "ws:";
      else throw new Error("Unsupported gateway protocol");
      url.pathname = url.pathname.replace(/\/$/, "") + "/v2";
    } catch (error) {
      setStatus({ online: false, error: error?.message || String(error) });
      return;
    }
    let socket;
    try {
      socket = new WebSocket(url, {
        handshakeTimeout: 10000,
        maxPayload: 9 * 1024 * 1024,
        perMessageDeflate: false,
      });
    } catch (error) {
      setStatus({ online: false, error: error?.message || String(error) });
      scheduleReconnect();
      return;
    }
    ws = socket;
    authReady = false;
    lastAnnounceState = "";
    lastSeen = Date.now();
    deadlineTimer = setTimeout(() => {
      if (ws === socket) socket.terminate();
    }, 12000);
    deadlineTimer.unref?.();
    probeTimer = setInterval(() => {
      if (ws !== socket || socket.readyState !== 1) return;
      if (Date.now() - lastSeen > 15000) {
        socket.terminate();
        return;
      }
      try {
        socket.ping();
      } catch {
        /* ignore */
      }
    }, 6000);
    probeTimer.unref?.();
    socket.on("pong", () => {
      lastSeen = Date.now();
    });
    socket.on("ping", () => {
      lastSeen = Date.now();
    });
    socket.on("message", (buffer, isBinary) => {
      if (ws !== socket) return;
      try {
        lastSeen = Date.now();
        if (isBinary) {
          handleFrame(buffer);
          return;
        }
        const message = JSON.parse(buffer.toString("utf8"));
        if (message && typeof message.challenge === "string") {
          if (!/^[0-9a-f]{64}$/.test(message.challenge)) throw new Error("网关握手失败");
          void ctx.network
            .signTransportChallenge("gateway", message.challenge, { scheme: "gateway-v2" })
            .then((signed) => {
              if (ws !== socket) return;
              authReady = true;
              announce(signed.signature);
              clearInterval(announceTimer);
              announceTimer = setInterval(() => announce(), 5000);
              announceTimer.unref?.();
            })
            .catch((error) => {
              setStatus({ online: false, error: error?.message || String(error) });
              socket.terminate();
            });
        } else if (message && Array.isArray(message.list)) {
          retryAttempt = 0;
          clearTimeout(deadlineTimer);
          deadlineTimer = null;
          setNodes(normalizeNodes(message.list));
          setStatus({ online: true, error: null });
          for (const entry of [...channels.values()]) {
            if (!nodes.some((node) => node.id === entry.remoteId)) closeChannelEntry(entry, true);
          }
        }
      } catch (error) {
        setStatus({ online: false, error: error?.message || String(error) });
        socket.terminate();
      }
    });
    socket.on("error", (error) => {
      if (ws !== socket) return;
      setStatus({ online: false, error: error?.message || String(error) });
    });
    socket.on("close", () => {
      if (ws !== socket) return;
      ws = null;
      authReady = false;
      clearTimeout(deadlineTimer);
      clearInterval(probeTimer);
      clearInterval(announceTimer);
      deadlineTimer = null;
      probeTimer = null;
      announceTimer = null;
      closeAllChannels();
      setNodes([]);
      setStatus({ online: false, ...(stopped ? {} : { error: "连接中断，正在重试" }) });
      if (!stopped) scheduleReconnect();
    });
  }

  const provider = {
    id: "gateway",
    name: "Remote gateway transport",
    description: "Existing ACP Remote gateway protocol over WebSocket.",
    async start(providerEnv) {
      env = providerEnv;
      stopped = false;
      localNode = providerEnv.localNode || null;
      const config = providerEnv.config || {};
      address = typeof config.address === "string" ? config.address : "";
      if (!address) throw new Error("Missing gateway address");
      identity = await ctx.network.identity();
      connect();
      return true;
    },
    async stop() {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearTimeout(deadlineTimer);
      clearInterval(probeTimer);
      clearInterval(announceTimer);
      deadlineTimer = null;
      probeTimer = null;
      announceTimer = null;
      closeAllChannels();
      const socket = ws;
      ws = null;
      authReady = false;
      setNodes([]);
      try {
        socket?.terminate?.();
      } catch {
        /* ignore */
      }
      env = null;
      return true;
    },
    async listNodes() {
      return nodes;
    },
    updateLocalNode(node) {
      localNode = node || null;
      if (authReady) announce();
    },
    async dial(remoteNodeId, options, channel) {
      if (!ws || ws.readyState !== 1) throw new Error("网关连接中断");
      const target = nodes.find((node) => node.id === remoteNodeId);
      if (!target || !target.enabled) throw new Error("目标设备未在线或未开启共享");
      if (channels.size >= MAX_CHANNELS) throw new Error("网关通道数量已达上限");
      const nonce = randomBytes(16);
      const key = channelKey(remoteNodeId, nonce);
      if (channels.has(key)) throw new Error("重复的网关通道");
      const entry = { key, channel, remoteId: remoteNodeId, nonce };
      channels.set(key, entry);
      channel.onData((data) => {
        sendFrame(remoteNodeId, entry.nonce, DATA, data);
      });
      channel.onClose(() => {
        channels.delete(key);
        sendFrame(remoteNodeId, entry.nonce, CLOSE);
      });
      const kind =
        options && typeof options === "object" && typeof options.kind === "string"
          ? options.kind
          : "peer";
      const payload =
        kind && kind !== "peer"
          ? Buffer.from(JSON.stringify({ v: 1, kind }), "utf8")
          : Buffer.alloc(0);
      sendFrame(remoteNodeId, nonce, OPEN, payload);
      return true;
    },
  };

  return ctx.transports.register(provider);
}
