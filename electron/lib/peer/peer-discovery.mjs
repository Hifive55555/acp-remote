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

/**
 * Host addresses inside the local IPv4 subnets (for a unicast sweep fallback).
 *
 * Why: a stateful firewall on the scanning computer (NixOS/ufw default) drops
 * the first unsolicited UDP reply to a broadcast probe, because the reply
 * comes from the responder's unicast address while conntrack remembers the
 * broadcast destination. Probing each host in the same subnet creates a
 * matching unicast flow, so the announce is accepted. Only /24 or smaller
 * subnets are swept (capped at maxHosts) and the scanner's own address is
 * skipped; large/VPN subnets are left to broadcast + manual pairing.
 */
export function unicastSweepTargets(interfaces = networkInterfaces(), { maxHosts = 512, selfAddresses = null } = {}) {
  const targets = [];
  const self = new Set(selfAddresses || []);
  for (const list of Object.values(interfaces || {})) {
    for (const info of list || []) {
      if (info.family !== "IPv4" || info.internal) continue;
      const ip = info.address;
      const mask = info.netmask;
      if (!ip || !mask || ip.startsWith("169.254.")) continue;
      const ipParts = ip.split(".").map(Number);
      const maskParts = mask.split(".").map(Number);
      if (ipParts.length !== 4 || maskParts.length !== 4 || ipParts.some(Number.isNaN) || maskParts.some(Number.isNaN)) continue;
      const prefix = maskParts.reduce((n, part) => n + ((part & 255).toString(2).split("1").length - 1), 0);
      // Only sweep reasonably small subnets (/24 or smaller); bigger networks
      // are common on corporate Wi-Fi/VPN and a sweep there would be abusive.
      if (prefix < 24) continue;
      const network = ipParts.map((part, i) => part & (maskParts[i] & 255));
      const broadcast = network.map((part, i) => part | (~maskParts[i] & 255));
      const networkNum = ((network[0] << 24) | (network[1] << 16) | (network[2] << 8) | network[3]) >>> 0;
      const broadcastNum = ((broadcast[0] << 24) | (broadcast[1] << 16) | (broadcast[2] << 8) | broadcast[3]) >>> 0;
      for (let n = networkNum + 1; n < broadcastNum; n++) {
        const host = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
        if (host === ip || self.has(host)) continue;
        if (targets.length >= maxHosts) return targets;
        targets.push(host);
      }
    }
  }
  return targets;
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

/**
 * Split `[target, port]` probe jobs across a small number of UDP sockets.
 *
 * Why: one UDP socket only buffers a few hundred queued datagrams by default
 * (Linux SO_SNDBUF is ~208 KiB, and datagrams to hosts without an ARP entry
 * stay queued until ARP settles). Sending a whole /24 sweep to both discovery
 * ports (500+ probes) from one socket overflows that queue: the tail waits for
 * seconds or is dropped, so a peer at a high address (e.g. 10.x.x.214) is
 * never reached. Each socket gets at most `jobsPerSocket` jobs, and the number
 * of sockets is capped so an explicit huge target list stays cheap.
 */
export function planProbeBatches(jobs, { jobsPerSocket = 64, maxSockets = 8 } = {}) {
  if (!jobs.length) return [];
  const socketCount = Math.min(maxSockets, Math.max(1, Math.ceil(jobs.length / jobsPerSocket)));
  const buckets = Array.from({ length: socketCount }, () => []);
  jobs.forEach((job, index) => buckets[index % socketCount].push(job));
  return buckets;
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
    if (this.socket) return Promise.resolve(true);
    // A fixed port can be taken (or reserved by Windows/Hyper-V, where bind
    // fails with EACCES), so try the configured port and a nearby fallback.
    const candidates = [...new Set([this.info.discoveryPort, this.info.discoveryPort + 2].filter((p) => p >= 1 && p <= 65535))];
    const tryPort = (index) => {
      if (index >= candidates.length) return Promise.resolve(false);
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
            if (this.socket === socket) this.socket = null;
            try {
              socket.close();
            } catch {
              /* ignore */
            }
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
        socket.bind(candidates[index], "0.0.0.0", () => {
          try {
            this.boundPort = socket.address().port;
          } catch {
            this.boundPort = candidates[index];
          }
          this.discoveryPort = this.boundPort;
          finish(true);
        });
      } catch (error) {
        this.log("peer discovery responder start failed", error?.message);
        finish(false);
      }
          });
    };
    return tryPort(0).then((ok) => (ok ? true : tryPort(1)));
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
  sweep = true,
  discoveryPort = PEER_DISCOVERY_PORT,
  timeoutMs = 1500,
  log,
} = {}) {
  const writeLog = log || (() => {});
  return new Promise((resolve) => {
    const found = new Map();
    const senders = [];
    let timer = null;
    let secondPass = null;
    let done = false;
    let sendErrors = 0;
    let firstSendError = "";
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (secondPass) clearTimeout(secondPass);
      for (const sender of senders) {
        sender.alive = false;
        try {
          sender.socket.close();
        } catch {
          /* ignore */
        }
      }
      if (sendErrors) writeLog("peer probe send failed", `${sendErrors} probes`, firstSendError);
      resolve([...found.values()]);
    };
    try {
      const probe = encodeProbe();
      const explicit = Boolean(targets && targets.length);
      const list = explicit ? targets : [...broadcastTargets(), ...(sweep ? unicastSweepTargets() : [])];
      // The responder falls back to discoveryPort + 2 when the primary port
      // cannot be bound (e.g. reserved on Windows), so probe both.
      const ports = [...new Set([discoveryPort, discoveryPort + 2].filter((p) => p >= 1 && p <= 65535))];
      const jobs = [];
      for (const target of list) {
        for (const port of ports) jobs.push([target, port]);
      }
      if (!jobs.length) {
        finish();
        return;
      }
      // One socket cannot hold a whole /24 sweep in its send queue (see
      // planProbeBatches), so split probes across a few sockets and merge the
      // replies into `found`.
      const buckets = planProbeBatches(jobs);

      const openSender = (bucket) =>
        new Promise((resolveOpen) => {
          let settled = false;
          const settle = () => {
            if (settled) return;
            settled = true;
            resolveOpen();
          };
          let socket;
          try {
            socket = createSocket({ type: "udp4", reuseAddr: true });
          } catch (error) {
            writeLog("peer scan start failed", error?.message);
            settle();
            return;
          }
          const sender = { socket, bucket, alive: true };
          senders.push(sender);
          socket.on("error", (error) => {
            writeLog("peer scan failed", error?.message);
            sender.alive = false;
            try {
              socket.close();
            } catch {
              /* ignore */
            }
            settle();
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
          try {
            socket.bind(0, "0.0.0.0", () => {
              // Required to send to 255.255.255.255 / subnet broadcast addresses
              // (Windows returns EACCES without SO_BROADCAST). Must be called after
              // bind: on Linux setBroadcast before bind fails with EBADF.
              try {
                socket.setBroadcast(true);
              } catch (error) {
                writeLog("peer scan setBroadcast failed", error?.message);
              }
              settle();
            });
          } catch (error) {
            writeLog("peer scan start failed", error?.message);
            sender.alive = false;
            settle();
          }
        });

      const sendAll = () => {
        for (const { socket, bucket, alive } of senders) {
          if (!alive) continue;
          for (const [target, port] of bucket) {
            try {
              socket.send(probe, port, target, (error) => {
                if (!error) return;
                sendErrors += 1;
                if (!firstSendError) firstSendError = `${target}:${port} ${error?.message || error}`;
              });
            } catch (error) {
              sendErrors += 1;
              if (!firstSendError) firstSendError = `${target}:${port} ${error?.message || error}`;
            }
          }
        }
      };

      Promise.all(buckets.map((bucket) => openSender(bucket))).then(() => {
        if (done) return;
        sendAll();
        // Broadcast + unicast sweep can both lose a packet on Wi-Fi; a second
        // pass after a short delay makes discovery reliable without flooding.
        secondPass = setTimeout(() => {
          if (done) return;
          sendAll();
        }, 350);
        secondPass.unref?.();
        timer = setTimeout(finish, timeoutMs);
        timer.unref?.();
      });
    } catch (error) {
      writeLog("peer scan start failed", error?.message);
      finish();
    }
  });
}
