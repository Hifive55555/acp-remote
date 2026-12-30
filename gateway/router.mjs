// The gateway authenticates directory entries. Pairing, encryption and
// authorization stay between the two ACP Remote controllers.
import { WebSocketServer } from "./vendor/ws/wrapper.mjs";
import { randomBytes, createHash, createPublicKey, verify } from "node:crypto";
import { pathToFileURL } from "node:url";

export function startGatewayRouter({
  host = "127.0.0.1",
  port = Number(process.env.PORT || 8788),
} = {}) {
  return new Promise((resolve, reject) => {
    const peers = new Map();
    const server = new WebSocketServer({
      host,
      port,
      maxPayload: 9 * 1024 * 1024,
      perMessageDeflate: false,
    });
    const send = (ws, data) => ws.send(JSON.stringify(data));
    function publish() {
      const list = Array.from(peers.values(), (s) => s.info);
      for (const ws of peers.values()) if (ws.readyState === 1) send(ws, { list });
    }
    server.on("connection", (ws) => {
      if (server.clients.size > 128) return ws.terminate();
      const challenge = randomBytes(32).toString("hex");
      send(ws, { challenge });
      const timeout = setTimeout(() => ws.terminate(), 8000);
      ws.on("error", () => ws.terminate());
      ws.alive = true;
      ws.on("pong", () => (ws.alive = true));
      let rate = 0;
      let reset = Date.now();
      ws.on("message", (buf, binary) => {
        try {
          if (Date.now() - reset > 1000) {
            rate = 0;
            reset = Date.now();
          }
          if (++rate > 600) return ws.terminate();
          if (binary) {
            if (!ws.info || buf.length < 35) return ws.terminate();
            const other = peers.get(buf.toString("utf8", 0, 18));
            if (!other || other === ws || other.readyState !== 1) return;
            if (other.bufferedAmount > 16777216) return ws.terminate();
            buf.write(ws.info.id, 0, 18);
            other.send(buf);
            return;
          }
          if (buf.length > 1500) return ws.terminate();
          const { pub, signature, name, enabled, platform } = JSON.parse(buf);
          if (!ws.info) {
            const key = createPublicKey({
              format: "der",
              type: "spki",
              key: Buffer.from(pub, "base64"),
            });
            if (
              key.asymmetricKeyType !== "ed25519" ||
              !verify(
                null,
                Buffer.from("acp-gateway/2:" + challenge),
                key,
                Buffer.from(signature, "base64"),
              )
            ) {
              return ws.terminate();
            }
            const id = "p_" + createHash("sha256").update(pub).digest("hex").slice(0, 16);
            if (peers.has(id)) return ws.close(4009, "Duplicate identity");
            clearTimeout(timeout);
            ws.info = { id };
            peers.set(id, ws);
          }
          if (typeof name !== "string" || name.length > 128 || Date.now() - (ws.updated || 0) < 200) {
            return ws.terminate();
          }
          ws.updated = Date.now();
          Object.assign(ws.info, { name, enabled: enabled === true, platform: String(platform).slice(0, 16) });
          publish();
        } catch {
          ws.terminate();
        }
      });
      ws.on("close", () => {
        clearTimeout(timeout);
        if (ws.info && peers.get(ws.info.id) === ws) {
          peers.delete(ws.info.id);
          publish();
        }
      });
    });
    const heartbeat = setInterval(() => {
      for (const ws of server.clients) {
        if (!ws.alive) ws.terminate();
        else {
          ws.alive = false;
          ws.ping();
        }
      }
    }, 15000);
    heartbeat.unref?.();
    server.once("listening", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : port,
        server,
        peerCount: () => peers.size,
        close: () =>
          new Promise((done) => {
            clearInterval(heartbeat);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startGatewayRouter().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
