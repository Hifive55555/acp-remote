// LAN discovery: UDP probe + unicast announce. No broadcast by default: the
// responder only answers when the user enabled "share / discoverable", and the
// scanner only sends when the user clicks "scan nearby computers". mDNS is a
// possible future adapter; this module deliberately uses only node:dgram.

import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import {
  PEER_PROTOCOL,
  PEER_DISCOVERY_PORT,
  encodeFrame,
  parseFrame,
  signText,
  verifyText,
} from "./peer-protocol.mjs";

const ANNOUNCE_TTL_MS = 15000;
const MAX_ANNOUNCE_AGE_MS = ANNOUNCE_TTL_MS;
const MAX_NONCE_CHARS = 64;
const MAX_PEER_ID_CHARS = 64;
const MAX_SIG_CHARS = 512;
const MAX_DISCOVERY_DATAGRAM_BYTES = 2048;

/** Text covered by an announce signature (the nonce binds the reply to one probe). */
export function announceSigningText({ peerId, port, nonce } = {}) {
  return `acp-peer-announce|${String(peerId || "")}|${Number(port) || 0}|${String(nonce || "")}`;
}

/** Verify an announcement signature against the paired peer's identity key. */
export function verifyAnnounceSignature(announce, identityPub) {
  if (!announce || (announce.t !== undefined && announce.t !== "announce")) return false;
  if (typeof announce.peerId !== "string" || !announce.peerId) return false;
  if (typeof announce.sig !== "string" || !announce.sig) return false;
  if (typeof identityPub !== "string" || !identityPub) return false;
  return verifyText(identityPub, announceSigningText(announce), announce.sig);
}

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

export function encodeAnnounce({ peerId, name, hostname, platform, port, nonce, expiresAt, identityPriv }) {
  const msg = {
    t: "announce",
    v: PEER_PROTOCOL,
    peerId,
    name,
    hostname,
    platform,
    port,
    nonce,
    expiresAt,
  };
  // Optional signature so paired computers can verify an announcement before
  // trusting an address/port update. Older responders simply omit it.
  if (typeof identityPriv === "string" && identityPriv) {
    msg.sig = signText(identityPriv, announceSigningText(msg));
  }
  return encodeFrame(msg);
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
  if (msg.t === "probe") {
    const nonce = typeof msg.nonce === "string" ? msg.nonce : "";
    if (!nonce || nonce.length > MAX_NONCE_CHARS) return null;
    return { t: "probe", nonce };
  }
  if (msg.t === "announce") {
    if (typeof msg.peerId !== "string" || !msg.peerId || msg.peerId.length > MAX_PEER_ID_CHARS) return null;
    if (!Number.isInteger(msg.port) || msg.port <= 0 || msg.port > 65535) return null;
    if (typeof msg.nonce !== "string" || !msg.nonce || msg.nonce.length > MAX_NONCE_CHARS) return null;
    if (msg.name !== undefined && typeof msg.name !== "string") return null;
    if (msg.hostname !== undefined && typeof msg.hostname !== "string") return null;
    if (msg.platform !== undefined && typeof msg.platform !== "string") return null;
    if (msg.sig !== undefined && (typeof msg.sig !== "string" || msg.sig.length > MAX_SIG_CHARS)) return null;
    const now = Date.now();
    const rawExpiry = Number.isFinite(msg.expiresAt) ? Math.max(0, Math.floor(msg.expiresAt)) : now + ANNOUNCE_TTL_MS;
    // Never trust a far-future expiry from the network.
    const expiresAt = Math.min(rawExpiry, now + MAX_ANNOUNCE_AGE_MS);
    const announce = {
      t: "announce",
      peerId: msg.peerId,
      name: typeof msg.name === "string" ? msg.name.slice(0, 80) : "ACP Remote",
      hostname: typeof msg.hostname === "string" ? msg.hostname.slice(0, 120) : "",
      platform: typeof msg.platform === "string" ? msg.platform.slice(0, 24) : "unknown",
      port: msg.port,
      expiresAt,
    };
    if (typeof msg.sig === "string") announce.sig = msg.sig;
    // Keep the nonce out of enumerable output so existing wire-shape callers
    // and snapshots stay unchanged, but expose it for signature verification.
    Object.defineProperty(announce, "nonce", { value: msg.nonce, enumerable: false });
    return announce;
  }
  return null;
}

/**
 * Listener side: answers probes with a unicast announce when enabled. One
 * instance per app; started only when the user turns on discovery.
 */
export class PeerResponder {
  constructor({
    peerId,
    name,
    hostname,
    platform,
    tcpPort,
    discoveryPort = PEER_DISCOVERY_PORT,
    identityPriv = null,
    log,
    maxProbesPerSecond = 20,
    maxProbeBurst = 40,
  } = {}) {
    this.info = { peerId, name, hostname, platform, tcpPort, discoveryPort };
    this.identityPriv = identityPriv;
    this.log = log || (() => {});
    this.socket = null;
    this.boundPort = null;
    this.maxProbesPerSecond = maxProbesPerSecond;
    this.maxProbeBurst = maxProbeBurst;
    this.probeBuckets = new Map();
    this.rejectedProbes = 0;
  }

  /** Per-source token bucket so the responder cannot be used as a UDP amplifier. */
  allowProbe(address, now = Date.now()) {
    const key = String(address || "");
    let bucket = this.probeBuckets.get(key);
    if (!bucket) {
      if (this.probeBuckets.size > 1024) {
        // Drop the oldest entry to keep the table bounded.
        const oldest = this.probeBuckets.keys().next().value;
        this.probeBuckets.delete(oldest);
      }
      bucket = { tokens: this.maxProbeBurst, last: now };
      this.probeBuckets.set(key, bucket);
    }
    const elapsed = Math.max(0, now - bucket.last);
    bucket.tokens = Math.min(this.maxProbeBurst, bucket.tokens + (elapsed / 1000) * this.maxProbesPerSecond);
    bucket.last = now;
    if (bucket.tokens < 1) {
      this.rejectedProbes += 1;
      return false;
    }
    bucket.tokens -= 1;
    return true;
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
          if (!buf || buf.length > MAX_DISCOVERY_DATAGRAM_BYTES) return;
          if (!this.allowProbe(rinfo.address)) return;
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
              expiresAt: Date.now() + ANNOUNCE_TTL_MS,
              identityPriv: this.identityPriv || undefined,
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
    this.probeBuckets.clear();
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
            if (!buf || buf.length > MAX_DISCOVERY_DATAGRAM_BYTES) return;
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
              ...(typeof msg.sig === "string" ? { sig: msg.sig } : {}),
              nonce: msg.nonce || "",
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
