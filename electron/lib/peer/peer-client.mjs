// PeerClient: the connecting side (computer A) of LAN collaboration. It pairs
// with another computer (C), reconnects with identity + token + X25519, and
// speaks the encrypted peer protocol v1 to C's PeerServer.
//
// Like peer-gateway.mjs, this module knows nothing about conversations: it
// only exposes pairing/connection/request/event primitives.

import { connect as netConnect } from "node:net";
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
  normalizeListen,
  okProof,
  pairAcceptedProof,
  pairConfirmProof,
  pairKey,
  parseFrame,
  peerIdFromPublicKey,
  safeEqual,
  sessionKey,
  sharedSecret,
  signText,
  verifyText,
} from "./peer-protocol.mjs";

const PAIR_TIMEOUT_MS = 8000;
const HELLO_TIMEOUT_MS = 8000;
const HEARTBEAT_INTERVAL_MS = 15000;
const HEARTBEAT_TIMEOUT_MS = 45000;

/**
 * One authenticated, encrypted connection to a paired peer.
 * Emits: "event" ({method, params}), "close" ({error}), "ready".
 */
export class PeerConnection extends EventEmitter {
  constructor({ address, port, store, log, listen } = {}) {
    super();
    this.address = address;
    this.port = Number(port) || 0;
    this.store = store;
    this.log = log || (() => {});
    // This computer's own listening endpoint, announced in `hello`.
    this.listen = normalizeListen(listen);
    this.socket = null;
    this.mode = "connecting";
    this.peerId = null;
    this.peer = null;
    this.nextId = 0;
    this.pending = new Map();
    this.inKey = null;
    this.outKey = null;
    this.seqIn = 0;
    this.seqOut = 0;
    this.alive = false;
    this.closed = false;
    this.handshake = null;
    this.features = [];
    this.selfInfo = null;
    this.lastInboundAt = Date.now();
    this.heartbeatTimer = null;
  }

  /** Connect and complete the authenticated hello handshake. */
  async open(timeoutMs = HELLO_TIMEOUT_MS) {
    const peer = this.store.getPeer(this.peerId);
    if (!peer) throw new PeerError("ENOTRUSTED", t("This computer is not paired yet. Pair first."));
    const identity = this.store.identity;
    const socket = await dial(this.store, this.address, this.port);
    this.socket = socket;
    await new Promise((resolve, reject) => {
      socket.setEncoding("utf8");
      socket.setNoDelay?.(true);
      const timer = setTimeout(() => {
        fail(new PeerError("ETIMEDOUT", t("Timed out connecting to the peer")));
      }, timeoutMs);
      const fail = (error) => {
        clearTimeout(timer);
        try {
          socket.destroy();
        } catch {
          /* ignore */
        }
        reject(error);
      };
      const eph = generateEphemeral();
      const nonceA = randomBytes(16).toString("base64");
      this.handshake = { eph, nonceA, peer, phase: "hello", timer };
      const splitter = createLineSplitter((line) => {
        if (line === null) {
          fail(new PeerError("EPROTO", t("The peer sent an oversized frame")));
          return;
        }
        const msg = parseFrame(line);
        if (!msg) return;
        if (this.mode === "encrypted") {
          this.onEncrypted(msg);
          return;
        }
        this.onHandshake(msg, { resolve, fail });
      });
      socket.on("data", (chunk) => splitter(chunk));
      socket.on("error", (error) => {
        if (this.mode !== "encrypted") {
          fail(new PeerError("ECONN", t("Connection failed: {message}", { message: error.message })));
        }
      });
      socket.on("close", () => {
        clearTimeout(timer);
        this.alive = false;
        this.clearHeartbeat();
        if (this.mode !== "encrypted") {
          fail(new PeerError("ECONN", t("The peer closed the connection")));
          return;
        }
        this.closed = true;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new PeerError("EDISCONNECTED", t("The peer connection was lost")));
        }
        this.pending.clear();
        this.emit("close", { error: new PeerError("EDISCONNECTED", t("The peer connection was lost")) });
      });
      socket.on("connect", () => {
        this.mode = "hello";
        try {
          socket.write(
            encodeFrame({
              t: "hello",
              v: PEER_PROTOCOL,
              peerId: identity.peerId,
              identityPub: identity.identityPub,
              ephPub: eph.publicKey,
              nonce: nonceA,
              listen: this.listen || undefined,
              features: ["heartbeat"],
            }),
          );
        } catch (error) {
          fail(new PeerError("ECONN", error.message));
        }
      });
    });
    this.alive = true;
    this.startHeartbeat();
    this.emit("ready");
    return { peer: this.peer, self: this.selfInfo, features: this.features };
  }

  onHandshake(msg, { resolve, fail }) {
    const hs = this.handshake;
    if (!hs) return;
    const clearTimer = () => {
      if (hs.timer) clearTimeout(hs.timer);
      hs.timer = null;
    };
    // hello.ok is the first encrypted frame (n=1); decrypt it with the keys
    // derived during the hello challenge before the normal encrypted mode.
    if (hs.phase === "auth" && msg.t === undefined && typeof msg.d === "string") {
      try {
        msg = decryptJson(hs.keys.s2c, msg, { dir: "s2c" });
      } catch {
        clearTimer();
        fail(new PeerError("EAUTH", t("Failed to decrypt the handshake confirmation")));
        return;
      }
    }
    if (msg.t === "hello.error") {
      clearTimer();
      fail(new PeerError(msg.code || "EAUTH", msg.message || t("The peer refused the connection")));
      return;
    }
    if (msg.t === "hello.challenge" && hs.phase === "hello") {
      const peer = hs.peer;
      if (msg.peerId !== peer.id || msg.identityPub !== peer.identityPub) {
        clearTimer();
        fail(
          new PeerError(
            "EIDENTITY_CHANGED",
            t("The peer's identity key does not match the paired identity. Pair again."),
          ),
        );
        return;
      }
      const transcript = buildTranscript({
        aPeerId: this.store.identity.peerId,
        bPeerId: peer.id,
        aEphPub: hs.eph.publicKey,
        bEphPub: msg.ephPub,
        aNonce: hs.nonceA,
        bNonce: msg.nonce,
      });
      if (!verifyText(peer.identityPub, transcript, msg.sig)) {
        clearTimer();
        fail(new PeerError("EAUTH", t("Peer signature verification failed")));
        return;
      }
      let key;
      let keys;
      try {
        const shared = sharedSecret(hs.eph.privateKey, msg.ephPub);
        key = sessionKey(shared, hs.nonceA, msg.nonce);
        keys = directionKeys(key);
      } catch {
        clearTimer();
        fail(new PeerError("EINVAL", t("Handshake key negotiation failed")));
        return;
      }
      hs.key = key;
      hs.keys = keys;
      hs.transcript = transcript;
      hs.phase = "auth";
      try {
        this.socket.write(
          encodeFrame({
            t: "hello.auth",
            proof: authProof(key, transcript, peer.token),
            sig: signText(this.store.identity.identityPriv, transcript),
          }),
        );
      } catch (error) {
        fail(new PeerError("ECONN", error.message));
      }
      return;
    }
    if (msg.t === "hello.ok" && hs.phase === "auth") {
      if (!safeEqual(msg.proof, okProof(hs.key, hs.transcript, hs.peer.token))) {
        clearTimer();
        fail(new PeerError("EAUTH", t("Peer handshake confirmation failed")));
        return;
      }
      clearTimer();
      this.peer = hs.peer;
      this.peerId = hs.peer.id;
      this.inKey = hs.keys.s2c;
      this.outKey = hs.keys.c2s;
      // hello.ok was the first encrypted frame (server side n=1).
      this.seqIn = 1;
      this.seqOut = 0;
      this.mode = "encrypted";
      this.features = Array.isArray(msg.features) ? msg.features : [];
      this.selfInfo = msg.self || null;
      resolve();
    }
  }

  onEncrypted(frame) {
    if (typeof frame?.n !== "number" || frame.n !== this.seqIn + 1) {
      this.log("peer frame out of order", this.peerId, frame?.n, this.seqIn);
      try {
        this.socket?.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    let msg;
    try {
      msg = decryptJson(this.inKey, frame, { dir: "s2c" });
    } catch (error) {
      this.log("peer decrypt failed", error?.message);
      try {
        this.socket?.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    this.seqIn = frame.n;
    this.lastInboundAt = Date.now();
    if (msg.t === "res") {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new PeerError(msg.error.code || "EINTERNAL", msg.error.message || t("Peer request failed")),
        );
      }
      else entry.resolve(msg.result);
      return;
    }
    if (msg.t === "evt") {
      if (msg.method === "peer.revoked") {
        this.emit("event", { method: "peer.revoked", params: msg.params || {} });
        try {
          this.socket?.end();
        } catch {
          /* ignore */
        }
        return;
      }
      this.touchIdleRequests(msg);
      this.emit("event", { method: msg.method, params: msg.params || {} });
      return;
    }
    if (msg.t === "ping") {
      this.sendEncrypted({ t: "pong" });
    }
  }

  startHeartbeat() {
    this.clearHeartbeat();
    if (!this.features.includes("heartbeat")) return;
    this.lastInboundAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (!this.alive || this.mode !== "encrypted" || this.closed) return;
      if (Date.now() - this.lastInboundAt > HEARTBEAT_TIMEOUT_MS) {
        this.log("peer heartbeat timed out", this.peerId);
        this.clearHeartbeat();
        try {
          this.socket?.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      this.sendEncrypted({ t: "ping" });
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  clearHeartbeat() {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  sendEncrypted(msg) {
    if (!this.alive || this.mode !== "encrypted" || this.closed) return false;
    try {
      assertMessageSize(msg, { encrypted: true });
      const seq = this.seqOut + 1;
      const frame = encryptJson(this.outKey, msg, { seq, dir: "c2s" });
      const line = encodeFrame(frame);
      this.seqOut = seq;
      this.socket.write(line);
      return true;
    } catch (error) {
      this.log("peer send failed", error?.code || "", error?.message);
      return false;
    }
  }

  request(method, params = {}, timeoutMs = 30000, options = {}) {
    return new Promise((resolve, reject) => {
      if (!this.alive || this.mode !== "encrypted" || this.closed) {
        reject(new PeerError("EDISCONNECTED", t("The peer connection was lost")));
        return;
      }
      const id = ++this.nextId;
      const idle = options.idle === true;
      const conversationId = idle && typeof params.conversationId === "string" ? params.conversationId : null;
      const entry = { resolve, reject, timer: null, idle, conversationId };
      const armTimer = () => {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (this.pending.get(id) === entry) this.pending.delete(id);
          reject(new PeerError("ETIMEDOUT", t("{method} timed out", { method })));
        }, timeoutMs);
      };
      entry.armTimer = armTimer;
      armTimer();
      this.pending.set(id, entry);
      const message = { t: "req", id, method, params };
      try {
        assertMessageSize(message, { encrypted: true });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(error);
        return;
      }
      if (!this.sendEncrypted(message)) {
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(new PeerError("EDISCONNECTED", t("The peer connection was lost")));
      }
    });
  }

  /** Reset idle request timers after the peer reports conversation activity. */
  noteConversationActivity(conversationId) {
    if (typeof conversationId !== "string" || !conversationId) return;
    for (const entry of this.pending.values()) {
      if (entry.idle && entry.conversationId === conversationId) entry.armTimer?.();
    }
  }

  touchIdleRequests(msg) {
    if (!msg || typeof msg.method !== "string" || msg.method === "session.exited") return;
    const conversationId = msg.params && typeof msg.params.conversationId === "string" ? msg.params.conversationId : null;
    this.noteConversationActivity(conversationId);
  }

  close() {
    this.closed = true;
    this.alive = false;
    this.clearHeartbeat();
    try {
      this.socket?.end();
    } catch {
      /* ignore */
    }
  }
}

/**
 * A-side manager: pending pairing sessions, live connections and reconnects.
 * Emits "event" ({peerId, method, params}) and "peers" (state changed).
 */
export class PeerClient extends EventEmitter {
  constructor({ store, log, getListen } = {}) {
    super();
    this.store = store;
    this.log = log || (() => {});
    this.getListen = typeof getListen === "function" ? getListen : null;
    this.pending = new Map(); // pairingId -> {socket, eph, pairingId, challenge, timer}
    this.connections = new Map(); // peerId -> PeerConnection
    this.connecting = new Map(); // peerId -> in-flight connect() promise
    this.reconnectTimers = new Map();
    this.stopped = false;
  }

  /** This computer's own listening endpoint as announced to peers. */
  listenInfo() {
    return this.getListen ? normalizeListen(this.getListen()) : null;
  }

  // -----------------------------------------------------------------------
  // Pairing: beginPair() connects to the other computer and waits for its
  // challenge; confirmPair() sends the proof for the 6-digit code.
  // -----------------------------------------------------------------------

  async beginPair({ address, port, timeoutMs = PAIR_TIMEOUT_MS } = {}) {
    const deadline = Date.now() + timeoutMs;
    const host = String(address || "").trim();
    const tcpPort = Number(port) || 0;
    if (!host) throw new PeerError("EINVAL", t("Enter the other computer's address"));
    if (!Number.isInteger(tcpPort) || tcpPort < 1 || tcpPort > 65535) {
      throw new PeerError("EINVAL", t("The port must be an integer from 1 to 65535"));
    }
    const identity = this.store.identity;
    const eph = generateEphemeral();
    const pairingId = randomUUID();
    const socket = await dial(this.store, host, tcpPort);
    socket.setEncoding("utf8");
    socket.setNoDelay?.(true);
    // Keep the socket alive for the full code entry period after the challenge.
    socket.setTimeout(120000);
    const session = {
      pairingId,
      socket,
      eph,
      address: host,
      port: tcpPort,
      challenge: null,
      timer: null,
      challengeWaiter: null,
      acceptedWaiters: new Set(),
    };
    this.pending.set(pairingId, session);
    const onMessage = (msg) => {
      if (msg.t === "pair.challenge") {
        if (typeof msg.identityPub !== "string" || !msg.identityPub || typeof msg.ephPub !== "string" || !msg.ephPub) {
          this.rejectPairWaiters(session, new PeerError("EPROTO", t("Invalid pairing challenge format")));
          this.finishPair(session);
          return;
        }
        session.challenge = msg;
        const waiter = session.challengeWaiter;
        session.challengeWaiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        }
        return;
      }
      if (msg.t === "pair.accepted") {
        for (const waiter of [...session.acceptedWaiters]) waiter.resolve(msg);
        session.acceptedWaiters = new Set();
        return;
      }
      if (msg.t === "pair.error") {
        const error = new PeerError(msg.code || "EPAIR", msg.message || t("Pairing failed"));
        // "Not approved yet" and "wrong code" are retryable: keep the pending
        // session so the user can approve on the other computer or correct the
        // 6-digit code without starting over. A code locked out after too many
        // attempts ends the pairing session instead.
        const lockedOut = Boolean(
          msg.message && /错误次数过多|Too many incorrect pairing (?:codes|attempts)/.test(msg.message),
        );
        if ((msg.code === "EPAIR_PENDING" || msg.code === "EBADCODE") && !lockedOut) {
          for (const waiter of [...session.acceptedWaiters]) waiter.reject(error);
          session.acceptedWaiters = new Set();
          this.emit("peers");
          return;
        }
        this.rejectPairWaiters(session, error);
        this.finishPair(session);
      }
    };
    const splitter = createLineSplitter((line) => {
      if (line === null) {
        this.rejectPairWaiters(session, new PeerError("EPROTO", t("The peer sent an oversized frame")));
        this.finishPair(session);
        return;
      }
      const msg = parseFrame(line);
      if (msg) onMessage(msg);
    });
    socket.on("data", (chunk) => splitter(chunk));
    socket.on("error", (error) => {
      this.rejectPairWaiters(
        session,
        new PeerError("ECONN", t("Failed to connect to the peer: {message}", { message: error.message })),
      );
      this.finishPair(session);
    });
    socket.on("close", () => {
      if (this.pending.has(pairingId)) {
        this.rejectPairWaiters(session, new PeerError("ECONN", t("The peer closed the connection")));
        this.finishPair(session);
      }
    });
    socket.on("timeout", () => {
      this.rejectPairWaiters(session, new PeerError("ETIMEDOUT", t("The pairing connection went idle and timed out")));
      this.finishPair(session);
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new PeerError(
          "ETIMEDOUT",
          t("Timed out connecting to the peer. Check the address, port, and firewall."),
        );
        this.rejectPairWaiters(session, error);
        this.finishPair(session);
        reject(error);
      }, timeoutMs);
      session.timer = timer;
      socket.once("connect", () => {
        clearTimeout(timer);
        session.timer = null;
        try {
          socket.write(
            encodeFrame({
              t: "pair.begin",
              v: PEER_PROTOCOL,
              pairingId,
              identityPub: identity.identityPub,
              name: this.store.displayName(),
              platform: process.platform,
              ephPub: eph.publicKey,
              listen: this.listenInfo() || undefined,
            }),
          );
          resolve();
        } catch (error) {
          reject(new PeerError("ECONN", error.message));
        }
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        const wrapped = new PeerError(
          "ECONN",
          t("Failed to connect to the peer: {message}", { message: error.message }),
        );
        this.rejectPairWaiters(session, wrapped);
        this.finishPair(session);
        reject(wrapped);
      });
    });
    // Wait for the challenge so the caller can show the peer's name.
    const challenge = session.challenge || await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new PeerError("ETIMEDOUT", t("Timed out waiting for the peer to respond"));
        this.rejectPairWaiters(session, error);
        this.finishPair(session);
        reject(error);
      }, Math.max(1, deadline - Date.now()));
      session.challengeWaiter = {
        timer,
        resolve: (msg) => resolve(msg),
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
    return {
      pairingId,
      peerId: peerIdFromPublicKey(challenge.identityPub),
      peerName: challenge.name || t("Unknown computer"),
      platform: challenge.platform || "unknown",
      expiresAt: new Date(Number(challenge.expiresAt) || Date.now() + 120000).toISOString(),
    };
  }

  rejectPairWaiters(session, error) {
    if (session.timer) clearTimeout(session.timer);
    if (session.challengeWaiter) {
      const waiter = session.challengeWaiter;
      session.challengeWaiter = null;
      waiter.reject(error);
    }
    for (const waiter of [...session.acceptedWaiters]) waiter.reject(error);
    session.acceptedWaiters = new Set();
  }

  /** Send the 6-digit code proof; resolves with the stored peer record. */
  async confirmPair({ pairingId, code } = {}) {
    const session = this.pending.get(pairingId);
    if (!session || !session.challenge) {
      throw new PeerError("EPAIR", t("The pairing session does not exist or has expired. Start pairing again."));
    }
    const challenge = session.challenge;
    const cleanCode = String(code || "").trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new PeerError("EINVAL", t("Enter the 6-digit pairing code shown on the other computer"));
    }
    let key;
    try {
      const shared = sharedSecret(session.eph.privateKey, challenge.ephPub);
      key = pairKey(shared, pairingId);
    } catch {
      this.finishPair(session);
      throw new PeerError("EINVAL", t("Pairing key negotiation failed"));
    }
    const accepted = new Promise((resolve, reject) => {
      session.acceptedWaiters = session.acceptedWaiters || new Set();
      const timer = setTimeout(() => {
        session.acceptedWaiters.delete(entry);
        reject(new PeerError("ETIMEDOUT", t("Timed out waiting for the peer to confirm pairing")));
      }, 15000);
      const entry = { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      session.acceptedWaiters.add(entry);
    });
    try {
      session.socket.write(
        encodeFrame({ t: "pair.confirm", pairingId, proof: pairConfirmProof(key, pairingId, cleanCode) }),
      );
    } catch (error) {
      this.finishPair(session);
      throw new PeerError("ECONN", error.message);
    }
    const acceptedMsg = await accepted;
    const payload = decryptJson(key, { n: 0, d: acceptedMsg.data }, { aadOverride: "acp-peer/pair-accepted" });
    const expectedProof = pairAcceptedProof(key, pairingId, cleanCode);
    if (!safeEqual(payload.proof, expectedProof)) {
      this.finishPair(session);
      throw new PeerError("EAUTH", t("Peer confirmation verification failed"));
    }
    if (payload.peerId !== peerIdFromPublicKey(challenge.identityPub) || payload.identityPub !== challenge.identityPub) {
      this.finishPair(session);
      throw new PeerError("EIDENTITY_CHANGED", t("The peer identity does not match the pairing request"));
    }
    const peer = this.store.addPeer({
      id: payload.peerId,
      name: payload.name || challenge.name || t("Unknown computer"),
      platform: payload.platform || challenge.platform || "unknown",
      identityPub: payload.identityPub,
      token: payload.token,
      address: session.address,
      port: listenForRecord(challenge.listen, session.port).port,
      listen: listenForRecord(challenge.listen, session.port),
      approve: "owner",
    });
    this.finishPair(session);
    this.emit("peers");
    return peer;
  }

  resolvePairAccepted(session, msg) {
    for (const waiter of [...(session.acceptedWaiters || [])]) waiter.resolve(msg);
    session.acceptedWaiters = new Set();
  }

  finishPair(session) {
    if (!session || session.finished) return;
    session.finished = true;
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    if (session.challengeWaiter) {
      const waiter = session.challengeWaiter;
      session.challengeWaiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(new PeerError("EPAIR", t("Pairing cancelled")));
    }
    for (const waiter of [...(session.acceptedWaiters || [])]) {
      waiter.reject(new PeerError("EPAIR", t("Pairing cancelled")));
    }
    session.acceptedWaiters = new Set();
    this.pending.delete(session.pairingId);
    try {
      session.socket.destroy();
    } catch {
      /* ignore */
    }
    this.emit("peers");
  }

  pendingPairings() {
    return [...this.pending.values()]
      .filter((s) => s.challenge)
      .map((s) => ({
        pairingId: s.pairingId,
        direction: "outgoing",
        peerId: peerIdFromPublicKey(s.challenge.identityPub),
        deviceId: peerIdFromPublicKey(s.challenge.identityPub),
        peerName: s.challenge.name || t("Unknown computer"),
        address: s.address,
        port: s.port,
        code: null,
        approved: false,
        expiresAt: new Date(Number(s.challenge.expiresAt) || Date.now() + 120000).toISOString(),
      }));
  }

  cancelPair(pairingId) {
    const session = this.pending.get(pairingId);
    if (session) this.finishPair(session);
  }

  // -----------------------------------------------------------------------
  // Connections
  // -----------------------------------------------------------------------

  connection(peerId) {
    return this.connections.get(peerId) || null;
  }

  isConnected(peerId) {
    const conn = this.connections.get(peerId);
    return Boolean(conn?.alive && conn.mode === "encrypted" && !conn.closed);
  }

  async connect(peerId, { fallbackPort = 0 } = {}) {
    const inflight = this.connecting.get(peerId);
    if (inflight) return inflight;
    const peer = this.store.getPeer(peerId);
    if (!peer) throw new PeerError("ENOTRUSTED", t("This computer is not paired yet."));
    const existing = this.connections.get(peerId);
    if (existing && existing.alive && existing.mode === "encrypted" && !existing.closed) {
      return existing;
    }
    const target = dialTarget(peer, fallbackPort);
    if (this.store.gateway?.nodes.some(n => n.id === peerId && n.enabled)) {
      target.address = peerId + ".acp.invalid";
      target.port = 45872;
    }
    if (!target.address) {
      throw new PeerError(
        "ENOENT",
        t(
          "The other computer has no known address. Ask it to connect to this computer first, or pair again.",
        ),
      );
    }
    if (!target.port) {
      throw new PeerError(
        "EOFFLINE",
        t(
          "The other computer has not enabled “Allow pairing and connections” and cannot be reached right now. Ask it to turn on sharing settings.",
        ),
      );
    }
    if (existing) {
      try {
        existing.close();
      } catch {
        /* ignore */
      }
      this.connections.delete(peerId);
    }
    const conn = new PeerConnection({
      address: target.address,
      port: target.port,
      store: this.store,
      log: this.log,
      listen: this.listenInfo(),
    });
    conn.peerId = peerId;
    conn.on("event", (event) => this.emit("event", { peerId, ...event }));
    conn.on("close", (info) => this.handleConnectionClosed(peerId, conn, info));
    this.connections.set(peerId, conn);
    const promise = (async () => {
      try {
        await conn.open();
        // The listener's hello.ok reports its actual bound port; refresh our
        // record so later reconnects (and reverse dials) target the right port.
        const selfListen = normalizeListen(conn.selfInfo?.listen);
        if (selfListen) {
          this.store.updatePeer(peerId, {
            listen: selfListen,
            port: selfListen.enabled ? selfListen.port : 0,
          });
        }
        this.store.updatePeer(peerId, { lastSeenAt: new Date().toISOString() });
        this.emit("connected", { peerId, address: conn.address, port: conn.port });
        return conn;
      } catch (error) {
        if (this.connections.get(peerId) === conn) this.connections.delete(peerId);
        throw error;
      }
    })();
    this.connecting.set(peerId, promise);
    try {
      return await promise;
    } finally {
      if (this.connecting.get(peerId) === promise) this.connecting.delete(peerId);
    }
  }

  isConnecting(peerId) {
    return this.connecting.has(peerId);
  }

  /**
   * A replaced connection's late close event must never touch the state of the
   * connection that replaced it. Exposed for unit tests.
   */
  handleConnectionClosed(peerId, conn, info) {
    if (this.connections.get(peerId) !== conn) return;
    this.connections.delete(peerId);
    this.emit("disconnected", { peerId, error: info?.error || null });
  }

  disconnect(peerId, { quiet = false } = {}) {
    const conn = this.connections.get(peerId);
    if (!conn) return;
    this.connections.delete(peerId);
    try {
      conn.close();
    } catch {
      /* ignore */
    }
    // Removing the entry above makes the socket's later "close" event a no-op,
    // so this is the one and only disconnected emission for a manual cut.
    if (!quiet) this.emit("disconnected", { peerId, error: null });
  }

  request(peerId, method, params = {}, timeoutMs = 30000, options = {}) {
    const conn = this.connections.get(peerId);
    if (!conn || !conn.alive || conn.mode !== "encrypted" || conn.closed) {
      return Promise.reject(new PeerError("EDISCONNECTED", t("Not connected to the other computer")));
    }
    return conn.request(method, params, timeoutMs, options);
  }

  noteConversationActivity(peerId, conversationId) {
    const conn = this.connections.get(peerId);
    if (conn && conn.alive && conn.mode === "encrypted" && !conn.closed) {
      conn.noteConversationActivity(conversationId);
    }
  }

  stop() {
    this.stopped = true;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const peerId of [...this.connections.keys()]) this.disconnect(peerId);
    this.connecting.clear();
    for (const session of [...this.pending.values()]) this.finishPair(session);
  }
}

/** Where to dial a paired peer, based on its last announced listening endpoint. */
function dialTarget(peer, fallbackPort = 0) {
  const listen = normalizeListen(peer?.listen);
  // Legacy record without a `listen` field: fall back to address + port.
  const known = listen ? (listen.enabled ? listen.port : 0) : Number(peer?.port) || 0;
  const port = known > 0 ? known : Number(fallbackPort) || 0;
  return { address: peer?.address || "", port: port > 0 ? port : 0 };
}

/**
 * The peer record's `listen` after pairing. A new listener reports its bound
 * port in `pair.challenge`; an older listener does not, but it obviously was
 * listening at the port we just dialed.
 */
function listenForRecord(challengeListen, dialedPort) {
  const listen = normalizeListen(challengeListen);
  if (listen && listen.enabled) return listen;
  return { enabled: true, port: Number(dialedPort) || 0 };
}

async function dial(store, host, port) {
  if (!host.endsWith(".acp.invalid")) return netConnect({ host, port });
  if (!store.gateway) throw new PeerError("EOFFLINE", "请先连接共享网关");
  try {
    return await store.gateway.dial(host.split(".")[0]);
  } catch (error) {
    if (error instanceof PeerError) throw error;
    const message = error?.message ? String(error.message) : "共享网关连接失败";
    throw new PeerError(error?.code === "EOFFLINE" ? "EOFFLINE" : "ECONN", message);
  }
}
