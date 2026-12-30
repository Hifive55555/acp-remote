// PeerServer: the listening side of LAN collaboration. Runs inside the
// application whose user enabled "nearby computers / sharing" on its client.
// It handles pairing requests, authenticated reconnects (Ed25519 identity +
// HMAC token proof + X25519 ephemeral ECDH), the encrypted frame layer, and
// dispatches requests to handlers provided by the Controller (which owns the
// HostAgent, conversations and their logs).
//
// The Host protocol (host/host.mjs) is NOT exposed directly: this gateway is
// the policy enforcement point and only exposes a small, purpose-built API.

import { createServer } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { hostname as osHostname } from "node:os";
import { t } from "../i18n.mjs";
import {
  PEER_PROTOCOL,
  PeerError,
  assertMessageSize,
  authProof,
  buildTranscript,
  createLineSplitter,
  decryptJson,
  directionKeys,
  encodeFrame,
  encryptJson,
  generateEphemeral,
  hmacHex,
  makePairCode,
  normalizeListen,
  okProof,
  pairAcceptedProof,
  pairConfirmProof,
  pairKey,
  parseFrame,
  peerIdFromPublicKey,
  safeEqual,
  sealWithKey,
  sessionKey,
  sharedSecret,
  signText,
  verifyText,
} from "./peer-protocol.mjs";
import { PeerResponder } from "./peer-discovery.mjs";

const PAIR_TTL_MS = 120000;
const PAIR_LIMIT = 16;
const PAIR_LIMIT_PER_IP = 4;
const PAIR_CODE_ATTEMPTS = 5;
const MAX_CONNECTIONS = 128;
const MAX_CONNECTIONS_PER_IP = 32;
const CONN_RATE_PER_SECOND = 20;
const CONN_RATE_BURST = 60;
const MESSAGE_RATE_PER_SECOND = 500;
const MESSAGE_RATE_BURST = 1000;
const PREAUTH_IDLE_MS = 20000;
const HELLO_IDLE_MS = 30000;
const HEARTBEAT_IDLE_MS = 45000;
const MAX_FIELD_CHARS = 1024;

export class PeerServer extends EventEmitter {
  /**
   * @param {object} options
   * @param {import("./peer-store.mjs").PeerStore} options.store
   * @param {Record<string, (params:any, ctx:{peerId:string, address:string}) => Promise<any>|any>} options.handlers
   * @param {(message:string, ...rest:any[])=>void} [options.log]
   */
  constructor({ store, handlers = {}, log, getListen } = {}) {
    super();
    this.store = store;
    this.handlers = handlers;
    this.log = log || (() => {});
    // Reports this computer's own listening endpoint ("I am on port N").
    this.getListen = typeof getListen === "function" ? getListen : null;
    this.server = null;
    this.responder = null;
    this.boundPort = null;
    this.sessions = new Map(); // peerId -> conn
    this.pending = new Map(); // pairingId -> pending pairing
    /** Every accepted socket, including pre-auth / pairing connections. */
    this.sockets = new Set();
    this.ipCounts = new Map();
    this.connectionBuckets = new Map();
    this.stopping = false;
    this.expiryTimer = null;
  }

  /** This server's listening endpoint as announced to peers. */
  listenInfo() {
    return this.getListen ? normalizeListen(this.getListen()) : null;
  }

  async start() {
    if (this.server) return { port: this.boundPort };
    const requested = this.store.settings.port || 0;
    const listen = (port) =>
      new Promise((resolve, reject) => {
        const server = createServer((socket) => this.onConnection(socket));
        server.once("error", reject);
        server.listen(port, "0.0.0.0", () => {
          server.removeListener("error", reject);
          server.on("error", (error) => this.log("peer server error", error?.message));
          resolve(server);
        });
      });
    try {
      this.server = await listen(requested);
    } catch (error) {
      if (error?.code === "EADDRINUSE" && requested !== 0) {
        this.log("peer port in use, falling back to an ephemeral port", requested);
        this.server = await listen(0);
      } else {
        throw error;
      }
    }
    const address = this.server.address();
    this.boundPort = typeof address === "object" && address ? address.port : requested;
    // Keep `settings.port` as the user's preferred port. When it is in use we
    // fall back to an ephemeral port for this run only; the next start must
    // try the preferred port again.
    if (this.store.settings.discoverable) await this.startResponder();
    this.expiryTimer = setInterval(() => this.prunePairings(), 5000);
    this.expiryTimer.unref?.();
    this.emit("state");
    return { port: this.boundPort };
  }

  async startResponder() {
    if (this.responder) return;
    const responder = new PeerResponder({
      peerId: this.store.identity.peerId,
      name: this.store.displayName(),
      hostname: osHostname(),
      platform: process.platform,
      tcpPort: this.boundPort,
      discoveryPort: this.store.settings.discoveryPort,
      identityPriv: this.store.identity.identityPriv,
      log: this.log,
    });
    this.responder = responder;
    let started = false;
    try {
      started = await responder.start();
    } catch (error) {
      this.log("peer discovery responder start failed", error?.message);
    }
    if (!started) {
      if (this.responder === responder) this.responder = null;
      try {
        responder.stop();
      } catch {
        /* ignore */
      }
      throw new PeerError(
        "EDISCOVERY",
        t(
          "Cannot listen on the LAN discovery port. Check whether the port is in use or reserved by the system.",
        ),
      );
    }
  }

  stopResponder() {
    try {
      this.responder?.stop();
    } catch {
      /* ignore */
    }
    this.responder = null;
  }

  /** Apply a settings change while running (e.g. discoverable toggled). */
  async refresh() {
    if (!this.server) return;
    if (this.store.settings.discoverable) await this.startResponder();
    else this.stopResponder();
    this.emit("state");
  }

  async stop() {
    this.stopping = true;
    if (this.expiryTimer) clearInterval(this.expiryTimer);
    this.expiryTimer = null;
    this.stopResponder();
    for (const pending of this.pending.values()) {
      try {
        pending.conn?.socket?.destroy();
      } catch {
        /* ignore */
      }
    }
    for (const session of this.sessions.values()) {
      try {
        session.socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sessions.clear();
    this.pending.clear();
    for (const socket of this.sockets) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sockets.clear();
    this.ipCounts.clear();
    this.connectionBuckets.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 2000);
        timer.unref?.();
        try {
          server.close(finish);
          // Node >= 18.2: make sure no half-open socket keeps close() pending.
          server.closeAllConnections?.();
        } catch {
          finish();
        }
      });
    }
    this.stopping = false;
    this.emit("state");
  }

  // -------------------------------------------------------------------------
  // Pairing (incoming requests)
  // -------------------------------------------------------------------------

  pendingIncoming() {
    this.prunePairings();
    return [...this.pending.values()].map((p) => ({
      pairingId: p.pairingId,
      direction: "incoming",
      // Stable device identity derived from the requester's Ed25519 key.
      peerId: p.peerId,
      deviceId: p.peerId,
      peerName: p.name,
      address: p.address,
      port: 0,
      code: p.code,
      approved: p.approved,
      expiresAt: new Date(p.expiresAt).toISOString(),
    }));
  }

  approvePairing(pairingId) {
    const p = this.pending.get(pairingId);
    if (!p) return { ok: false, error: t("The pairing request does not exist or has expired") };
    p.approved = true;
    this.emit("state");
    return { ok: true };
  }

  rejectPairing(pairingId) {
    const p = this.pending.get(pairingId);
    if (!p) return { ok: false, error: t("The pairing request does not exist or has expired") };
    try {
      p.conn?.socket?.write(
        encodeFrame({ t: "pair.error", code: "EREJECTED", message: t("The other computer rejected the pairing request") }),
      );
    } catch {
      /* ignore */
    }
    this.pending.delete(pairingId);
    if (p.conn) p.conn.pair = null;
    // Close the requester's pairing socket after the error frame has flushed.
    if (p.conn?.socket) setTimeout(() => p.conn.socket.end(), 50).unref?.();
    this.emit("state");
    return { ok: true };
  }

  prunePairings() {
    const now = Date.now();
    let changed = false;
    for (const [id, p] of this.pending) {
      if (p.expiresAt <= now) {
        this.pending.delete(id);
        try {
          p.conn?.socket?.destroy();
        } catch {
          /* ignore */
        }
        changed = true;
      }
    }
    if (changed) this.emit("state");
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  /** Per-IP connection token bucket (bounds pre-auth connection floods). */
  allowConnection(address) {
    const now = Date.now();
    const key = String(address || "");
    let bucket = this.connectionBuckets.get(key);
    if (!bucket) {
      if (this.connectionBuckets.size > 512) {
        const oldest = this.connectionBuckets.keys().next().value;
        this.connectionBuckets.delete(oldest);
      }
      bucket = { tokens: CONN_RATE_BURST, last: now };
      this.connectionBuckets.set(key, bucket);
    }
    const elapsed = Math.max(0, now - bucket.last);
    bucket.tokens = Math.min(CONN_RATE_BURST, bucket.tokens + (elapsed / 1000) * CONN_RATE_PER_SECOND);
    bucket.last = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  allowMessage(conn) {
    const now = Date.now();
    const elapsed = Math.max(0, now - conn.msgLast);
    conn.msgTokens = Math.min(
      MESSAGE_RATE_BURST,
      conn.msgTokens + (elapsed / 1000) * MESSAGE_RATE_PER_SECOND,
    );
    conn.msgLast = now;
    if (conn.msgTokens < 1) return false;
    conn.msgTokens -= 1;
    return true;
  }

  /** Arm an idle timeout appropriate for the connection's current phase. */
  armTimeout(conn) {
    if (conn.closed) return;
    let ms = PREAUTH_IDLE_MS;
    if (conn.mode === "encrypted") ms = conn.heartbeat ? HEARTBEAT_IDLE_MS : 0;
    else if (conn.hello) ms = HELLO_IDLE_MS;
    else if (conn.pair) ms = PAIR_TTL_MS;
    try {
      conn.socket.setTimeout(ms);
    } catch {
      /* ignore */
    }
  }

  onConnection(socket) {
    const address = normalizeAddress(socket.remoteAddress);
    if (this.stopping) {
      socket.destroy();
      return;
    }
    const perIp = this.ipCounts.get(address) || 0;
    if (this.sockets.size >= MAX_CONNECTIONS || perIp >= MAX_CONNECTIONS_PER_IP || !this.allowConnection(address)) {
      this.log("peer connection rejected", address || "unknown");
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    this.ipCounts.set(address, perIp + 1);
    socket.setEncoding("utf8");
    socket.setNoDelay?.(true);
    const conn = {
      socket,
      mode: "plain",
      closed: false,
      address,
      peerId: null,
      pair: null,
      hello: null,
      heartbeat: false,
      inKey: null,
      outKey: null,
      seqIn: 0,
      seqOut: 0,
      msgTokens: MESSAGE_RATE_BURST,
      msgLast: Date.now(),
    };
    const splitter = createLineSplitter((line) => {
      if (line === null) {
        socket.destroy();
        return;
      }
      if (!this.allowMessage(conn)) {
        this.log("peer message rate limit exceeded", conn.peerId || conn.address);
        socket.destroy();
        return;
      }
      const msg = parseFrame(line);
      if (msg) this.onMessage(conn, msg);
    });
    socket.on("data", (chunk) => splitter(chunk));
    socket.on("error", (error) => this.log("peer socket error", error?.message));
    socket.on("timeout", () => {
      // No keepalive/heartbeat within the phase's idle limit: drop the socket.
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    });
    socket.on("close", () => {
      conn.closed = true;
      this.sockets.delete(socket);
      const count = this.ipCounts.get(address) || 0;
      if (count <= 1) this.ipCounts.delete(address);
      else this.ipCounts.set(address, count - 1);
      if (conn.peerId && this.sessions.get(conn.peerId) === conn) {
        this.sessions.delete(conn.peerId);
        this.emit("disconnected", { peerId: conn.peerId });
      }
      if (conn.pair) {
        // The requester went away: drop its pending pairing request now.
        const pending = this.pending.get(conn.pair);
        if (pending && pending.conn === conn) this.pending.delete(conn.pair);
        conn.pair = null;
        this.emit("state");
      }
      if (conn.hello) conn.hello = null;
    });
    this.armTimeout(conn);
  }

  onMessage(conn, msg) {
    if (conn.mode === "plain") {
      this.onPlainMessage(conn, msg);
      return;
    }
    if (conn.mode === "encrypted") {
      this.onEncryptedFrame(conn, msg);
      return;
    }
    // Unknown mode: ignore.
  }

  onPlainMessage(conn, msg) {
    switch (msg.t) {
      case "pair.begin":
        this.onPairBegin(conn, msg);
        return;
      case "pair.confirm":
        this.onPairConfirm(conn, msg);
        return;
      case "hello":
        this.onHello(conn, msg);
        return;
      case "hello.auth":
        this.onHelloAuth(conn, msg);
        return;
      case "bye":
        conn.socket.end();
        return;
      default:
        // Tolerate stray plaintext before pairing: ignore.
        return;
    }
  }

  sendPlain(conn, msg) {
    if (conn.closed) return;
    try {
      conn.socket.write(encodeFrame(msg));
    } catch {
      /* socket went away */
    }
  }

  sendEncrypted(conn, msg) {
    if (conn.closed || conn.mode !== "encrypted") return false;
    try {
      // Reject oversized messages before consuming a sequence number, so the
      // encrypted stream stays in sync and the far side is not disconnected.
      assertMessageSize(msg, { encrypted: true });
      conn.seqOut += 1;
      const frame = encryptJson(conn.outKey, msg, { seq: conn.seqOut, dir: "s2c" });
      const line = encodeFrame(frame);
      conn.socket.write(line);
      return true;
    } catch (error) {
      if (error?.code === "ETOOBIG") conn.seqOut -= 1;
      this.log("peer send failed", error?.code || "", error?.message);
      return false;
    }
  }

  onEncryptedFrame(conn, frame) {
    if (typeof frame?.n !== "number" || frame.n !== conn.seqIn + 1) {
      this.log("peer frame sequence mismatch", conn.peerId, frame?.n, conn.seqIn);
      conn.socket.destroy();
      return;
    }
    let msg;
    try {
      msg = decryptJson(conn.inKey, frame, { dir: "c2s" });
    } catch (error) {
      this.log("peer frame decrypt failed", error?.message);
      conn.socket.destroy();
      return;
    }
    conn.seqIn = frame.n;
    if (msg.t === "req") this.handleRequest(conn, msg);
    else if (msg.t === "bye") conn.socket.end();
    else if (msg.t === "ping") this.sendEncrypted(conn, { t: "pong" });
    else if (msg.t === "evt") this.emit("peer-event", { peerId: conn.peerId, address: conn.address, method: msg.method, params: msg.params });
  }

  // -------------------------------------------------------------------------
  // Pairing handlers
  // -------------------------------------------------------------------------

  onPairBegin(conn, msg) {
    const pairingId = typeof msg.pairingId === "string" ? msg.pairingId : "";
    if (
      !pairingId ||
      pairingId.length > 64 ||
      !isBoundedString(msg.identityPub, 32, MAX_FIELD_CHARS) ||
      !isBoundedString(msg.ephPub, 32, MAX_FIELD_CHARS) ||
      (msg.name !== undefined && !isBoundedString(msg.name, 0, 64)) ||
      (msg.platform !== undefined && !isBoundedString(msg.platform, 0, 24))
    ) {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: t("Invalid pairing request format") });
      return;
    }
    if (this.pending.size >= PAIR_LIMIT && !this.pending.has(pairingId)) {
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EBUSY",
        message: t("Too many pending pairing requests. Try again later."),
      });
      return;
    }
    if (this.pending.has(pairingId)) {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: t("Duplicate pairing id") });
      return;
    }
    const incomingPeerId = peerIdFromPublicKey(msg.identityPub);
    // A device is allowed to have only one pending pairing request. This
    // handles retries after a network rejoin without creating duplicate cards
    // or leaving an older socket able to complete a second pairing.
    for (const [existingId, existing] of this.pending) {
      if (existing.peerId !== incomingPeerId) continue;
      this.pending.delete(existingId);
      if (existing.conn) existing.conn.pair = null;
      try {
        existing.conn?.socket?.destroy();
      } catch {
        /* ignore */
      }
    }
    let pendingFromIp = 0;
    for (const pending of this.pending.values()) {
      if (pending.address === conn.address) pendingFromIp += 1;
    }
    if (pendingFromIp >= PAIR_LIMIT_PER_IP) {
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EBUSY",
        message: t("Too many pending pairing requests. Try again later."),
      });
      return;
    }
    const eph = generateEphemeral();
    const listen = normalizeListen(msg.listen) || { enabled: false, port: 0 };
    const pending = {
      pairingId,
      code: makePairCode(),
      approved: false,
      peerId: incomingPeerId,
      name:
        typeof msg.name === "string" && msg.name.trim()
          ? msg.name.trim().slice(0, 64)
          : t("Unknown computer"),
      platform: typeof msg.platform === "string" ? msg.platform.slice(0, 24) : "unknown",
      identityPub: msg.identityPub,
      ephPriv: eph.privateKey,
      ephPub: eph.publicKey,
      clientEphPub: msg.ephPub,
      address: conn.address,
      listen,
      conn,
      failedAttempts: 0,
      createdAt: Date.now(),
      expiresAt: Date.now() + PAIR_TTL_MS,
    };
    this.pending.set(pairingId, pending);
    conn.pair = pairingId;
    this.armTimeout(conn);
    this.sendPlain(conn, {
      t: "pair.challenge",
      v: PEER_PROTOCOL,
      pairingId,
      peerId: this.store.identity.peerId,
      name: this.store.displayName(),
      platform: process.platform,
      identityPub: this.store.identity.identityPub,
      ephPub: pending.ephPub,
      listen: this.listenInfo() || undefined,
      expiresAt: pending.expiresAt,
    });
    this.emit("state");
  }

  onPairConfirm(conn, msg) {
    const pairingId = typeof msg.pairingId === "string" ? msg.pairingId : "";
    if (!pairingId || pairingId.length > 64) {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: t("Invalid pairing request format") });
      return;
    }
    const pending = this.pending.get(pairingId);
    if (!pending) {
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EPAIR_EXPIRED",
        message: t("The pairing request does not exist or has expired"),
      });
      return;
    }
    if (pending.expiresAt <= Date.now()) {
      this.pending.delete(pairingId);
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EPAIR_EXPIRED",
        message: t("The pairing request does not exist or has expired"),
      });
      try {
        pending.conn?.socket?.destroy();
      } catch {
        /* ignore */
      }
      this.emit("state");
      return;
    }
    if (pending.conn !== conn) {
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EINVAL",
        message: t("The pairing connection does not match the request"),
      });
      return;
    }
    if (!pending.approved) {
      this.sendPlain(conn, {
        t: "pair.error",
        code: "EPAIR_PENDING",
        message: t("The other computer has not allowed this pairing yet. Click “Allow” on it first."),
      });
      return;
    }
    let key;
    try {
      const shared = sharedSecret(pending.ephPriv, pending.clientEphPub);
      key = pairKey(shared, pairingId);
    } catch {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: t("Pairing key negotiation failed") });
      return;
    }
    const expected = pairConfirmProof(key, pairingId, pending.code);
    if (!isBoundedString(msg.proof, 0, 256) || !safeEqual(msg.proof, expected)) {
      pending.failedAttempts = (pending.failedAttempts || 0) + 1;
      if (pending.failedAttempts >= PAIR_CODE_ATTEMPTS) {
        // Brute forcing the 6-digit code invalidates the whole pairing request.
        this.pending.delete(pairingId);
        conn.pair = null;
        this.sendPlain(conn, {
          t: "pair.error",
          code: "EBADCODE",
          message: t("Too many incorrect pairing codes. Start pairing again."),
        });
        setTimeout(() => conn.socket.end(), 50).unref?.();
        this.emit("state");
        return;
      }
      this.sendPlain(conn, { t: "pair.error", code: "EBADCODE", message: t("Incorrect pairing code") });
      return;
    }
    const token = randomBytes(32).toString("base64url");
    const peer = this.store.addPeer({
      id: pending.peerId,
      name: pending.name,
      platform: pending.platform,
      identityPub: pending.identityPub,
      token,
      approve: "owner",
      address: pending.address,
      port: pending.listen?.enabled ? pending.listen.port : 0,
      listen: pending.listen || { enabled: false, port: 0 },
      lastSeenAt: null,
    });
    const payload = {
      token,
      peerId: this.store.identity.peerId,
      name: this.store.displayName(),
      platform: process.platform,
      identityPub: this.store.identity.identityPub,
      proof: pairAcceptedProof(key, pairingId, pending.code),
    };
    this.sendPlain(conn, { t: "pair.accepted", data: sealWithKey(key, payload) });
    this.pending.delete(pairingId);
    conn.pair = null;
    this.emit("paired", { peer });
    this.emit("state");
    // Give the socket a moment to flush before closing.
    setTimeout(() => conn.socket.end(), 50).unref?.();
  }

  // -------------------------------------------------------------------------
  // Hello / reconnect handshake
  // -------------------------------------------------------------------------

  onHello(conn, msg) {
    if (msg.v !== PEER_PROTOCOL) {
      this.sendPlain(conn, {
        t: "hello.error",
        code: "EPROTO",
        message: t("Incompatible peer protocol version: {version}", { version: msg.v }),
      });
      return;
    }
    if (
      !isBoundedString(msg.peerId, 1, 64) ||
      !isBoundedString(msg.identityPub, 32, MAX_FIELD_CHARS) ||
      !isBoundedString(msg.ephPub, 32, MAX_FIELD_CHARS) ||
      !isBoundedString(msg.nonce, 1, 128) ||
      (msg.listen !== undefined && (msg.listen === null || typeof msg.listen !== "object"))
    ) {
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: t("Incomplete handshake parameters") });
      return;
    }
    const trust = this.store.getPeer(msg.peerId);
    if (!trust || trust.identityPub !== msg.identityPub) {
      this.sendPlain(conn, {
        t: "hello.error",
        code: "ENOTRUSTED",
        message: t("This computer is not paired yet. Pair first."),
      });
      return;
    }
    const clientFeatures = Array.isArray(msg.features)
      ? msg.features.filter((f) => typeof f === "string" && f.length <= 32).slice(0, 32)
      : [];
    const eph = generateEphemeral();
    const nonceC = randomBytes(16).toString("base64");
    const transcript = buildTranscript({
      aPeerId: msg.peerId,
      bPeerId: this.store.identity.peerId,
      aEphPub: msg.ephPub,
      bEphPub: eph.publicKey,
      aNonce: msg.nonce,
      bNonce: nonceC,
    });
    conn.hello = {
      peerId: msg.peerId,
      trust,
      listen: normalizeListen(msg.listen),
      ephPriv: eph.privateKey,
      clientEphPub: msg.ephPub,
      aNonce: msg.nonce,
      bNonce: nonceC,
      transcript,
      clientFeatures,
    };
    this.armTimeout(conn);
    this.sendPlain(conn, {
      t: "hello.challenge",
      v: PEER_PROTOCOL,
      peerId: this.store.identity.peerId,
      identityPub: this.store.identity.identityPub,
      ephPub: eph.publicKey,
      nonce: nonceC,
      sig: signText(this.store.identity.identityPriv, transcript),
    });
  }

  onHelloAuth(conn, msg) {
    const pending = conn.hello;
    if (!pending) {
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: t("The handshake has not started") });
      return;
    }
    conn.hello = null;
    if (!isBoundedString(msg.proof, 0, 256) || !isBoundedString(msg.sig, 0, 512)) {
      this.sendPlain(conn, {
        t: "hello.error",
        code: "EINVAL",
        message: t("Invalid handshake verification parameters"),
      });
      try {
        conn.socket.end();
      } catch {
        /* ignore */
      }
      return;
    }
    let key;
    let keys;
    try {
      const shared = sharedSecret(pending.ephPriv, pending.clientEphPub);
      key = sessionKey(shared, pending.aNonce, pending.bNonce);
      keys = directionKeys(key);
    } catch {
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: t("Handshake key negotiation failed") });
      return;
    }
    const expectedProof = authProof(key, pending.transcript, pending.trust.token);
    const sigOk = verifyText(pending.trust.identityPub, pending.transcript, msg.sig);
    if (!safeEqual(msg.proof, expectedProof) || !sigOk) {
      this.sendPlain(conn, { t: "hello.error", code: "EAUTH", message: t("Peer identity verification failed") });
      setTimeout(() => conn.socket.end(), 30).unref?.();
      return;
    }
    // Replace an older connection from the same peer (e.g. after sleep/Wi-Fi switch).
    const previous = this.sessions.get(pending.peerId);
    if (previous && previous !== conn) {
      try {
        previous.socket.end();
      } catch {
        /* ignore */
      }
      this.sessions.delete(pending.peerId);
    }
    conn.mode = "encrypted";
    conn.peerId = pending.peerId;
    conn.inKey = keys.c2s;
    conn.outKey = keys.s2c;
    conn.seqIn = 0;
    conn.seqOut = 0;
    conn.heartbeat = pending.clientFeatures.includes("heartbeat");
    this.sessions.set(pending.peerId, conn);
    this.armTimeout(conn);
    this.sendEncrypted(conn, {
      t: "hello.ok",
      v: PEER_PROTOCOL,
      proof: okProof(key, pending.transcript, pending.trust.token),
      self: {
        peerId: this.store.identity.peerId,
        name: this.store.displayName(),
        platform: process.platform,
        listen: this.listenInfo() || undefined,
      },
      features: ["catalog", "attach", "host-share", "duplex", "heartbeat"],
    });
    this.store.updatePeer(pending.peerId, {
      address: conn.address,
      ...(pending.listen
        ? { listen: pending.listen, port: pending.listen.enabled ? pending.listen.port : 0 }
        : {}),
      lastSeenAt: new Date().toISOString(),
    });
    this.emit("connected", { peerId: pending.peerId, peer: this.store.getPeer(pending.peerId) });
    this.emit("state");
  }

  // -------------------------------------------------------------------------
  // Requests
  // -------------------------------------------------------------------------

  async handleRequest(conn, msg) {
    const id = msg.id;
    const method = String(msg.method || "");
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const handler = this.handlers[method];
    if (typeof handler !== "function") {
      this.sendEncrypted(conn, { t: "res", id, error: { code: "ENOTFOUND", message: `unknown method: ${method}` } });
      return;
    }
    try {
      const result = await handler(params, { peerId: conn.peerId, address: conn.address });
      const response = { t: "res", id, result: result ?? null };
      if (!this.sendEncrypted(conn, response)) {
        // An oversized response must not silently time out the requester.
        this.sendEncrypted(conn, {
          t: "res",
          id,
          error: {
            code: "ETOOBIG",
            message: t("The response exceeds the peer protocol's maximum frame size. Reduce the request scope."),
          },
        });
      }
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code : "EINTERNAL";
      const message = error?.message ? String(error.message) : String(error);
      this.sendEncrypted(conn, { t: "res", id, error: { code, message } });
    }
  }

  // -------------------------------------------------------------------------
  // Server -> peer events
  // -------------------------------------------------------------------------

  isConnected(peerId) {
    return this.sessions.has(peerId);
  }

  connectedPeerIds() {
    return [...this.sessions.keys()];
  }

  /** Snapshot of an inbound session (the other computer dialed us). */
  sessionInfo(peerId) {
    const conn = this.sessions.get(peerId);
    return conn ? { peerId, address: conn.address } : null;
  }

  sendEvent(peerId, method, params) {
    const conn = this.sessions.get(peerId);
    if (!conn) return false;
    return this.sendEncrypted(conn, { t: "evt", method, params });
  }

  broadcastEvent(method, params, { peerIds = null } = {}) {
    let sent = 0;
    const targets = peerIds === null ? [...this.sessions.keys()] : [...peerIds];
    for (const peerId of targets) {
      if (!this.sessions.has(peerId)) continue;
      if (this.sendEvent(peerId, method, params)) sent += 1;
    }
    return sent;
  }

  /**
   * End a peer's inbound session. Optionally send one last event first
   * (`peer.revoked` after unpairing, `peer.detached` after manually cutting
   * the other computer's access to this one).
   */
  endSession(peerId, { event = null, params = {} } = {}) {
    const conn = this.sessions.get(peerId);
    if (!conn) return false;
    if (event) {
      try {
        this.sendEvent(peerId, event, params);
      } catch {
        /* ignore */
      }
    }
    this.sessions.delete(peerId);
    // Mark closed first so in-flight requests/late broadcasts do not try to
    // write to a socket we are about to end.
    conn.closed = true;
    try {
      conn.socket.end();
    } catch {
      /* ignore */
    }
    this.emit("disconnected", { peerId });
    this.emit("state");
    return true;
  }

  /** End a peer's connection after unpairing/revoking; notifies the peer. */
  kickPeer(peerId) {
    return this.endSession(peerId, { event: "peer.revoked", params: {} });
  }

  /** End a peer's inbound session without revoking; tells it to pause auto-reconnect. */
  detachPeer(peerId) {
    return this.endSession(peerId, { event: "peer.detached", params: {} });
  }

  /** End a peer's inbound session silently (used when the peer revoked us). */
  dropPeer(peerId) {
    return this.endSession(peerId);
  }
}

function normalizeAddress(address) {
  if (!address) return "";
  return String(address).replace(/^::ffff:/, "");
}

function isBoundedString(value, min, max) {
  return typeof value === "string" && value.length >= min && value.length <= max;
}
