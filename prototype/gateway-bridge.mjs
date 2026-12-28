// Reference gateway/hub server for the pluggable node-network prototype.
//
// It is deliberately small: authenticate a node identity, maintain a
// per-tenant directory, and relay 35-byte framed channels within the same
// tenant. It never parses application payloads.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "../gateway/vendor/ws/wrapper.mjs";
import { verifyText } from "../electron/lib/peer/peer-protocol.mjs";

const MAX_PAYLOAD = 9 * 1024 * 1024;
const MAX_CLIENTS = 128;

function nodeIdFromPublicKey(identityPub) {
  return `p_${createHash("sha256").update(String(identityPub || "")).digest("hex").slice(0, 16)}`;
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sanitizeCapabilities(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw.slice(0, 64)) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.slice(0, 128) : "";
    const kind = typeof entry.kind === "string" ? entry.kind.slice(0, 128) : "";
    if (!id || !kind) continue;
    out.push({
      pluginId: typeof entry.pluginId === "string" ? entry.pluginId.slice(0, 128) : "",
      id,
      kind,
      title: typeof entry.title === "string" ? entry.title.slice(0, 160) : id,
      description: typeof entry.description === "string" ? entry.description.slice(0, 500) : "",
    });
  }
  return out;
}

export function startGatewayBridge({ port = 0, host = "127.0.0.1", accounts = null, log } = {}) {
  return new Promise((resolve, reject) => {
    const peers = new Map();
    const logger = typeof log === "function" ? log : () => {};
    const server = new WebSocketServer({
      host,
      port,
      maxPayload: MAX_PAYLOAD,
      perMessageDeflate: false,
    });

    const send = (ws, data) => {
      try {
        if (ws.readyState === 1) ws.send(JSON.stringify(data));
      } catch {
        /* ignore */
      }
    };

    const broadcast = (tenant) => {
      for (const ws of peers.values()) {
        if (ws.readyState !== 1 || ws.info.tenant !== tenant) continue;
        const nodes = [...peers.values()]
          .filter((other) => other !== ws && other.info.tenant === tenant)
          .map((other) => ({
            id: other.info.id,
            name: other.info.name,
            platform: other.info.platform,
            enabled: other.info.enabled,
            publicKey: other.info.publicKey,
            tenant: other.info.tenant,
            capabilities: other.info.capabilities,
          }));
        send(ws, { type: "directory", nodes });
      }
    };

    server.on("connection", (ws) => {
      if (server.clients.size > MAX_CLIENTS) {
        ws.terminate();
        return;
      }
      const challenge = randomBytes(32).toString("hex");
      send(ws, { challenge });
      let registered = false;
      const timeout = setTimeout(() => {
        if (!registered) ws.terminate();
      }, 8000);
      timeout.unref?.();

      ws.on("error", () => ws.terminate());
      ws.on("message", (buffer, isBinary) => {
        try {
          if (isBinary) {
            if (!registered) {
              ws.terminate();
              return;
            }
            if (buffer.length < 35) return;
            const targetId = buffer.toString("utf8", 0, 18);
            const target = peers.get(targetId);
            if (!target || target === ws || target.readyState !== 1) return;
            if (target.info.tenant !== ws.info.tenant) return;
            if (target.bufferedAmount > 16 * 1024 * 1024) {
              ws.terminate();
              return;
            }
            buffer.write(ws.info.id, 0, 18);
            target.send(buffer);
            return;
          }
          if (buffer.length > 4000) {
            ws.terminate();
            return;
          }
          const message = JSON.parse(buffer.toString("utf8"));
          if (!message || typeof message !== "object") return;
          if (!registered) {
            if (message.type !== "register") {
              ws.terminate();
              return;
            }
            const pub = typeof message.pub === "string" ? message.pub : "";
            const signature = typeof message.signature === "string" ? message.signature : "";
            const expectedText = `acp-network-auth:gateway:${challenge}`;
            if (!pub || !signature || !verifyText(pub, expectedText, signature)) {
              send(ws, { type: "error", error: "invalid identity signature" });
              ws.close(4003, "invalid identity signature");
              return;
            }
            const id = nodeIdFromPublicKey(pub);
            if (typeof message.nodeId === "string" && message.nodeId && message.nodeId !== id) {
              send(ws, { type: "error", error: "node id mismatch" });
              ws.close(4003, "node id mismatch");
              return;
            }
            let tenant = "public";
            if (accounts) {
              if (typeof message.tenant !== "string" || !Object.hasOwn(accounts, message.tenant)) {
                send(ws, { type: "error", error: "unknown tenant" });
                ws.close(4003, "unknown tenant");
                return;
              }
              if (!safeEqual(message.accountToken, accounts[message.tenant])) {
                send(ws, { type: "error", error: "invalid account token" });
                ws.close(4003, "invalid account token");
                return;
              }
              tenant = message.tenant;
            }
            if (peers.has(id)) {
              send(ws, { type: "error", error: "duplicate identity" });
              ws.close(4009, "duplicate identity");
              return;
            }
            clearTimeout(timeout);
            registered = true;
            ws.info = {
              id,
              name:
                typeof message.name === "string" && message.name
                  ? message.name.slice(0, 160)
                  : id,
              platform:
                typeof message.platform === "string"
                  ? message.platform.slice(0, 32)
                  : "unknown",
              enabled: message.enabled !== false,
              publicKey: pub,
              tenant,
              capabilities: sanitizeCapabilities(message.capabilities),
            };
            peers.set(id, ws);
            broadcast(tenant);
            return;
          }
          const tenant = ws.info.tenant;
          if (message.type === "update") {
            if (typeof message.name === "string" && message.name) {
              ws.info.name = message.name.slice(0, 160);
            }
            if (typeof message.platform === "string") {
              ws.info.platform = message.platform.slice(0, 32);
            }
            if (typeof message.enabled === "boolean") ws.info.enabled = message.enabled;
            if (Array.isArray(message.capabilities)) {
              ws.info.capabilities = sanitizeCapabilities(message.capabilities);
            }
            broadcast(tenant);
          }
        } catch (error) {
          logger("gateway bridge message error", error?.message || error);
          ws.terminate();
        }
      });
      ws.on("close", () => {
        clearTimeout(timeout);
        if (ws.info && peers.get(ws.info.id) === ws) {
          const tenant = ws.info.tenant;
          peers.delete(ws.info.id);
          broadcast(tenant);
        }
      });
    });

    server.once("listening", () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({
        port: actualPort,
        url: `ws://${host}:${actualPort}/v2`,
        server,
        peerCount: () => peers.size,
        clients: () => [...peers.keys()],
        close: () =>
          new Promise((done) => {
            for (const ws of server.clients) {
              try {
                ws.terminate();
              } catch {
                /* ignore */
              }
            }
            server.close(() => done());
          }),
      });
    });
    server.once("error", reject);
  });
}
