// LAN discovery: UDP probe + unicast announce. No broadcast by default: the
// responder only answers when the user enabled "share / discoverable", and the
// scanner only sends when the user clicks "scan nearby computers". mDNS is a
// possible future adapter; this module deliberately uses only node:dgram.

import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import { PEER_PROTOCOL, PEER_DISCOVERY_PORT, encodeFrame, parseFrame } from "./peer-protocol.mjs";

/** Directed broadcast addresses for every non-internal IPv4 interface plus the limited broadcast. */
export function broadcastTargets(interfaces = networkInterfaces()) {
  const targets = new Set(["255.255.255.255", "127.0.0.1"]);
  for (const list of Object.values(interfaces || {})) {
    for (const info of list || []) {
      if (info.family !== "IPv4" || info.internal) continue;
      const ip = info.address;
      if (!ip || ip.startsWith("169.254.")) continue;
      const mask = info.netmask;
      if (!mask) continue;
      const ipParts = ip.split(".").map(Number);
      const maskParts = mask.split(".").map(Number);
      if (ipParts.length !== 4 || maskParts.length !== 4) continue;
      const broadcast = ipParts.map((part, i) => (part | (~maskParts[i] & 255)) & 255).join(".");
      targets.add(broadcast);
    }
  }
  return [...targets];
}

export function encodeProbe() {
  return encodeFrame({ t: "probe", v: PEER_PROTOCOL, nonce: randomBytes(8).toString("hex") });
}

export function encodeAnnounce({ peerId, name, hostname, platform, port, nonce, expiresAt }) {
  return encodeFrame({
    t: "announce",
    v: PEER_PROTOCOL,
    peerId,
    name,
    hostname,
    platform,
    port,
    nonce,
    expiresAt,
  });
}

export function parseDiscovery(raw) {
  const msg = parseFrame(String(raw || "").trim());
  if (!msg || msg.v !== PEER_PROTOCOL) return null;
  if (msg.t === "probe") return { t: "probe", nonce: String(msg.nonce || "") };
  if (msg.t === "announce") {
    if (typeof msg.peerId !== "string" || !msg.peerId) return null;
    if (!Number.isInteger(msg.port) || msg.port <= 0 || msg.port > 65535) return null;
    return {
      t: "announce",
      peerId: msg.peerId,
      name: typeof msg.name === "string" ? msg.name.slice(0, 80) : "ACP Remote",
      hostname: typeof msg.hostname === "string" ? msg.hostname.slice(0, 120) : "",
      platform: typeof msg.platform === "string" ? msg.platform : "unknown",
      port: msg.port,
      expiresAt: Number.isFinite(msg.expiresAt) ? msg.expiresAt : Date.now() + 15000,
    };
  }
  return null;
}

/**
 * Listener side: answers probes with a unicast announce when enabled. One
 * instance per app; started only when the user turns on discovery.
 */
export class PeerResponder {
  constructor({ peerId, name, hostname, platform, tcpPort, discoveryPort = PEER_DISCOVERY_PORT, log } = {}) {
    this.info = { peerId, name, hostname, platform, tcpPort, discoveryPort };
    this.log = log || (() => {});
    this.socket = null;
    this.boundPort = null;
  }

  start() {
    if (this.socket) return;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      try {
        const socket = createSocket({ type: "udp4", reuseAddr: true });
        this.socket = socket;
        socket.on("error", (error) => {
          this.log("peer discovery responder error", error?.message);
          this.socket = null;
          finish(false);
        });
        socket.on("message", (buf, rinfo) => {
          const msg = parseDiscovery(buf.toString("utf8"));
          if (!msg || msg.t !== "probe") return;
          try {
            const announce = encodeAnnounce({
              peerId: this.info.peerId,
              name: this.info.name,
              hostname: this.info.hostname,
              platform: this.info.platform,
              port: this.info.tcpPort,
              nonce: msg.nonce,
              expiresAt: Date.now() + 15000,
            });
            socket.send(announce, rinfo.port, rinfo.address, (error) => {
              if (error) this.log("peer announce failed", error?.message);
            });
          } catch (error) {
            this.log("peer announce failed", error?.message);
          }
        });
        socket.bind(this.info.discoveryPort, "0.0.0.0", () => {
          try {
            this.boundPort = socket.address().port;
          } catch {
            this.boundPort = this.info.discoveryPort;
          }
          finish(true);
        });
      } catch (error) {
        this.log("peer discovery responder start failed", error?.message);
        finish(false);
      }
    });
  }

  stop() {
    try {
      this.socket?.close();
    } catch {
      /* ignore */
    }
    this.socket = null;
  }
}

/**
 * Scanner side: sends probes to broadcast targets (and loopback for two
 * instances on the same computer), collects unicast announces until the
 * timeout, then resolves with the unique peers found.
 */
export function scanPeers({
  selfPeerId,
  targets,
  discoveryPort = PEER_DISCOVERY_PORT,
  timeoutMs = 1500,
  log,
} = {}) {
  const writeLog = log || (() => {});
  return new Promise((resolve) => {
    const found = new Map();
    let socket;
    let timer = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };
    try {
      socket = createSocket({ type: "udp4", reuseAddr: true });
      socket.on("error", (error) => {
        writeLog("peer scan failed", error?.message);
        finish();
      });
      socket.on("message", (buf, rinfo) => {
        const msg = parseDiscovery(buf.toString("utf8"));
        if (!msg || msg.t !== "announce") return;
        if (msg.peerId === selfPeerId) return;
        found.set(msg.peerId, {
          peerId: msg.peerId,
          name: msg.name,
          hostname: msg.hostname,
          platform: msg.platform,
          address: rinfo.address,
          port: msg.port,
          expiresAt: msg.expiresAt,
        });
      });
      socket.bind(0, "0.0.0.0", () => {
        // Required to send to 255.255.255.255 / subnet broadcast addresses
        // (Windows returns EACCES without SO_BROADCAST). Must be called after
        // bind: on Linux setBroadcast before bind fails with EBADF.
        try {
          socket.setBroadcast(true);
        } catch (error) {
          writeLog("peer scan setBroadcast failed", error?.message);
        }
        const probe = encodeProbe();
        const list = targets && targets.length ? targets : broadcastTargets();
        for (const target of list) {
          socket.send(probe, discoveryPort, target, (error) => {
            if (error) writeLog("peer probe send failed", target, error?.message);
          });
        }
        // A second probe after a short delay helps on lossy Wi-Fi; harmless on LAN.
        setTimeout(() => {
          if (done) return;
          for (const target of list) {
            socket.send(probe, discoveryPort, target, () => {});
          }
        }, 350).unref?.();
        timer = setTimeout(finish, timeoutMs);
        timer.unref?.();
      });
    } catch (error) {
      writeLog("peer scan start failed", error?.message);
      finish();
    }
  });
}
