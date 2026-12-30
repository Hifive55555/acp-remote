// Prototype transport provider plugin: WebSocket gateway directory + relay.
//
// Configuration is stored in `ctx.storage` key "config":
//   { url, tenant?, accountToken?, reconnect? }
//
// Frame format matches the existing remote gateway prototype:
//   [remote/target node id 18 bytes][nonce 16 bytes][type 1 byte][payload]
//   type 1 = OPEN, 2 = DATA, 3 = CLOSE.

import { randomBytes } from "node:crypto";

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;

function normalizeNodes(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const node of raw) {
    if (!node || typeof node !== "object" || typeof node.id !== "string") continue;
    out.push({
      id: node.id,
      name: typeof node.name === "string" ? node.name : node.id,
      platform: typeof node.platform === "string" ? node.platform : "unknown",
      enabled: node.enabled !== false,
      ...(typeof node.publicKey === "string" ? { publicKey: node.publicKey } : {}),
      ...(typeof node.tenant === "string" ? { tenant: node.tenant } : {}),
      capabilities: Array.isArray(node.capabilities)
        ? node.capabilities
            .filter((capability) => capability && typeof capability === "object")
            .map((capability) => ({
              pluginId: typeof capability.pluginId === "string" ? capability.pluginId : "",
              id: typeof capability.id === "string" ? capability.id : "",
              kind: typeof capability.kind === "string" ? capability.kind : "",
              title: typeof capability.title === "string" ? capability.title : "",
              description: typeof capability.description === "string" ? capability.description : "",
            }))
            .filter((capability) => capability.id && capability.kind)
        : [],
    });
  }
  return out;
}

export default async function activate(ctx) {
  const config = (await ctx.storage.get("config")) || {};
  const gatewayUrl = typeof config.url === "string" ? config.url : "";
  const tenant = typeof config.tenant === "string" && config.tenant ? config.tenant : "public";
  const accountToken = typeof config.accountToken === "string" ? config.accountToken : "";
  const shouldReconnect = config.reconnect !== false;

  let env = null;
  let ws = null;
  let stopped = false;
  let localId = null;
  let nodes = [];
  let reconnectTimer = null;
  const streams = new Map();

  function sendJson(value) {
    if (ws?.readyState === 1) ws.send(JSON.stringify(value));
  }

  function sendFrame(targetId, nonce, type, data = Buffer.alloc(0)) {
    if (!ws || ws.readyState !== 1) return false;
    const header = Buffer.alloc(35);
    header.write(String(targetId).slice(0, 18).padEnd(18, "\0"), 0, 18, "utf8");
    Buffer.from(nonce).copy(header, 18, 0, 16);
    header[34] = type;
    const payload = data && data.length ? Buffer.concat([header, Buffer.from(data)]) : header;
    ws.send(payload);
    return true;
  }

  function closeAllStreams() {
    for (const entry of [...streams.values()]) {
      streams.delete(entry.key);
      try {
        entry.channel.close();
      } catch {
        /* ignore */
      }
    }
  }

  function streamKey(remoteId, nonce) {
    return `${remoteId}:${Buffer.from(nonce).toString("hex")}`;
  }

  function handleFrame(buffer) {
    if (buffer.length < 35) return;
    const senderId = buffer.toString("utf8", 0, 18);
    const nonce = Buffer.from(buffer.subarray(18, 34));
    const type = buffer[34];
    const key = streamKey(senderId, nonce);
    if (type === OPEN) {
      if (streams.has(key) || !env) return;
      let kind = "peer";
      const payload = buffer.subarray(35);
      if (payload.length) {
        try {
          const meta = JSON.parse(payload.toString("utf8"));
          if (meta && meta.v === 1 && typeof meta.kind === "string") kind = meta.kind;
        } catch {
          /* treat unknown payload as peer data */
        }
      }
      const channel = env.accept(senderId, { kind });
      const entry = { channel, nonce, remoteId: senderId, key };
      streams.set(key, entry);
      channel.onData((data) => {
        sendFrame(senderId, entry.nonce, DATA, data);
      });
      channel.onClose(() => {
        streams.delete(key);
        sendFrame(senderId, entry.nonce, CLOSE);
      });
    } else if (type === DATA) {
      const entry = streams.get(key);
      if (entry) entry.channel.write(buffer.subarray(35));
    } else if (type === CLOSE) {
      const entry = streams.get(key);
      if (entry) {
        streams.delete(key);
        entry.channel.close();
      }
    }
  }

  function connect() {
    return new Promise((resolve, reject) => {
      if (!gatewayUrl) {
        reject(new Error("Gateway transport: missing url in plugin config"));
        return;
      }
      let settled = false;
      let timer = null;
      let registeredOnce = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      try {
        ws = new WebSocket(gatewayUrl);
      } catch (error) {
        reject(error);
        return;
      }
      ws.binaryType = "arraybuffer";
      timer = setTimeout(() => finish(new Error("Gateway transport: connect timed out")), 8000);
      timer.unref?.();
      ws.onopen = () => {};
      ws.onerror = () => {
        if (!settled && !stopped) finish(new Error("Gateway transport: WebSocket error"));
      };
      ws.onclose = (event) => {
        if (!stopped) finish(new Error(`Gateway transport: connection closed (${event?.code || 1006})`));
        closeAllStreams();
        nodes = [];
        env?.setNodes?.([]);
        ws = null;
        if (!stopped && registeredOnce && shouldReconnect) {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect().catch((error) => ctx.logger.warn(error?.message || String(error)));
          }, 1500);
          reconnectTimer.unref?.();
        }
      };
      ws.onmessage = async (event) => {
        try {
          if (typeof event.data === "string") {
            const message = JSON.parse(event.data);
            if (message && typeof message.challenge === "string") {
              const identity = await ctx.network.identity();
              localId = identity.nodeId;
              const signed = await ctx.network.signTransportChallenge(
                "gateway",
                message.challenge,
              );
              const localNode = env?.localNode || {};
              sendJson({
                type: "register",
                pub: identity.publicKey,
                signature: signed.signature,
                tenant,
                accountToken,
                name: localNode.name || identity.name,
                platform: localNode.platform || identity.platform,
                capabilities: Array.isArray(localNode.capabilities) ? localNode.capabilities : [],
              });
            } else if (message && message.type === "directory") {
              nodes = normalizeNodes(message.nodes).filter((node) => node.id !== localId);
              env?.setNodes?.(nodes);
              env?.setStatus?.({ online: true, error: null });
              registeredOnce = true;
              finish();
            } else if (message && message.type === "error") {
              finish(new Error(`Gateway transport: ${message.error || "rejected"}`));
            }
          } else {
            handleFrame(Buffer.from(event.data));
          }
        } catch (error) {
          ctx.logger.warn(`gateway transport message failed: ${error?.message || error}`);
        }
      };
    });
  }

  const provider = {
    id: "gateway",
    name: "WebSocket gateway",
    description: "Connects to a gateway for discovery and relayed channels.",
    async start(providerEnv) {
      env = providerEnv;
      stopped = false;
      await connect();
      return true;
    },
    async stop() {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      closeAllStreams();
      nodes = [];
      const socket = ws;
      ws = null;
      try {
        socket?.close?.(1000, "provider stopped");
      } catch {
        /* ignore */
      }
      env = null;
      return true;
    },
    async listNodes() {
      return nodes;
    },
    async dial(remoteNodeId, options, channel) {
      if (!ws || ws.readyState !== 1) throw new Error("Gateway transport is not connected");
      const target = nodes.find((node) => node.id === remoteNodeId);
      if (!target) throw new Error(`Gateway node is not online: ${remoteNodeId}`);
      if (target.enabled === false) throw new Error(`Gateway node is not sharing: ${remoteNodeId}`);
      const nonce = randomBytes(16);
      const key = streamKey(remoteNodeId, nonce);
      if (streams.has(key)) throw new Error("Duplicate gateway channel nonce");
      const entry = { channel, nonce, remoteId: remoteNodeId, key };
      streams.set(key, entry);
      channel.onData((data) => {
        sendFrame(remoteNodeId, entry.nonce, DATA, data);
      });
      channel.onClose(() => {
        streams.delete(key);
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
