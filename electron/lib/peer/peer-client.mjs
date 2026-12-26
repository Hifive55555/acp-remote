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

const PAIR_TIMEOUT_MS = 15000;
const HELLO_TIMEOUT_MS = 10000;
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
    if (!peer) throw new PeerError("ENOTRUSTED", "尚未与这台电脑配对，请先完成配对");
    const identity = this.store.identity;
    await new Promise((resolve, reject) => {
      const socket = netConnect({ host: this.address, port: this.port });
      this.socket = socket;
      socket.setEncoding("utf8");
      socket.setNoDelay?.(true);
      const timer = setTimeout(() => {
        fail(new PeerError("ETIMEDOUT", "连接对端超时"));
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
          fail(new PeerError("EPROTO", "对端发送了过大的帧"));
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
        if (this.mode !== "encrypted") fail(new PeerError("ECONN", `连接失败: ${error.message}`));
      });
      socket.on("close", () => {
        clearTimeout(timer);
        this.alive = false;
        this.clearHeartbeat();
        if (this.mode !== "encrypted") {
          fail(new PeerError("ECONN", "对端关闭了连接"));
          return;
        }
        this.closed = true;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new PeerError("EDISCONNECTED", "与对端的连接已断开"));
        }
        this.pending.clear();
        this.emit("close", { error: new PeerError("EDISCONNECTED", "与对端的连接已断开") });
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
        fail(new PeerError("EAUTH", "握手确认解密失败"));
        return;
      }
    }
    if (msg.t === "hello.error") {
      clearTimer();
      fail(new PeerError(msg.code || "EAUTH", msg.message || "对端拒绝连接"));
      return;
    }
    if (msg.t === "hello.challenge" && hs.phase === "hello") {
      const peer = hs.peer;
      if (msg.peerId !== peer.id || msg.identityPub !== peer.identityPub) {
        clearTimer();
        fail(new PeerError("EIDENTITY_CHANGED", "对端身份密钥与配对时不一致，请重新配对"));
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
        fail(new PeerError("EAUTH", "对端签名校验失败"));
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
        fail(new PeerError("EINVAL", "握手密钥协商失败"));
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
        fail(new PeerError("EAUTH", "对端握手确认失败"));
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
      if (msg.error) entry.reject(new PeerError(msg.error.code || "EINTERNAL", msg.error.message || "对端请求失败"));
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

  request(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive || this.mode !== "encrypted" || this.closed) {
        reject(new PeerError("EDISCONNECTED", "与对端的连接已断开"));
        return;
      }
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PeerError("ETIMEDOUT", `${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message = { t: "req", id, method, params };
      try {
        assertMessageSize(message, { encrypted: true });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
        return;
      }
      if (!this.sendEncrypted(message)) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new PeerError("EDISCONNECTED", "与对端的连接已断开"));
      }
    });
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
    const host = String(address || "").trim();
    const tcpPort = Number(port) || 0;
    if (!host) throw new PeerError("EINVAL", "请填写对方电脑的地址");
    if (!Number.isInteger(tcpPort) || tcpPort < 1 || tcpPort > 65535) {
      throw new PeerError("EINVAL", "端口必须是 1-65535 的整数");
    }
    const identity = this.store.identity;
    const eph = generateEphemeral();
    const pairingId = randomUUID();
    const socket = netConnect({ host, port: tcpPort });
    socket.setEncoding("utf8");
    socket.setNoDelay?.(true);
    socket.setTimeout(Math.max(timeoutMs * 2, PAIR_TIMEOUT_MS));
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
          this.rejectPairWaiters(session, new PeerError("EPROTO", "配对挑战格式无效"));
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
        const error = new PeerError(msg.code || "EPAIR", msg.message || "配对失败");
        // "Not approved yet" and "wrong code" are retryable: keep the pending
        // session so the user can approve on the other computer or correct the
        // 6-digit code without starting over. A code locked out after too many
        // attempts ends the pairing session instead.
        const lockedOut = Boolean(msg.message && /错误次数过多/.test(msg.message));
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
        this.rejectPairWaiters(session, new PeerError("EPROTO", "对端发送了过大的帧"));
        this.finishPair(session);
        return;
      }
      const msg = parseFrame(line);
      if (msg) onMessage(msg);
    });
    socket.on("data", (chunk) => splitter(chunk));
    socket.on("error", (error) => {
      this.rejectPairWaiters(session, new PeerError("ECONN", `连接对端失败: ${error.message}`));
      this.finishPair(session);
    });
    socket.on("close", () => {
      if (this.pending.has(pairingId)) {
        this.rejectPairWaiters(session, new PeerError("ECONN", "对端关闭了连接"));
        this.finishPair(session);
      }
    });
    socket.on("timeout", () => {
      this.rejectPairWaiters(session, new PeerError("ETIMEDOUT", "配对连接空闲超时"));
      this.finishPair(session);
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new PeerError("ETIMEDOUT", "连接对端超时，请检查地址、端口和防火墙");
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
        const wrapped = new PeerError("ECONN", `连接对端失败: ${error.message}`);
        this.rejectPairWaiters(session, wrapped);
        this.finishPair(session);
        reject(wrapped);
      });
    });
    // Wait for the challenge so the caller can show the peer's name.
    const challenge = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new PeerError("ETIMEDOUT", "等待对方响应超时");
        this.rejectPairWaiters(session, error);
        this.finishPair(session);
        reject(error);
      }, timeoutMs);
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
      peerName: challenge.name || "未知电脑",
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
    if (!session || !session.challenge) throw new PeerError("EPAIR", "配对会话不存在或已过期，请重新发起配对");
    const challenge = session.challenge;
    const cleanCode = String(code || "").trim();
    if (!/^\d{6}$/.test(cleanCode)) throw new PeerError("EINVAL", "请输入对方屏幕上显示的 6 位配对码");
    let key;
    try {
      const shared = sharedSecret(session.eph.privateKey, challenge.ephPub);
      key = pairKey(shared, pairingId);
    } catch {
      this.finishPair(session);
      throw new PeerError("EINVAL", "配对密钥协商失败");
    }
    const accepted = new Promise((resolve, reject) => {
      session.acceptedWaiters = session.acceptedWaiters || new Set();
      const timer = setTimeout(() => {
        session.acceptedWaiters.delete(entry);
        reject(new PeerError("ETIMEDOUT", "等待对方确认配对超时"));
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
      throw new PeerError("EAUTH", "对方确认信息校验失败");
    }
    if (payload.peerId !== peerIdFromPublicKey(challenge.identityPub) || payload.identityPub !== challenge.identityPub) {
      this.finishPair(session);
      throw new PeerError("EIDENTITY_CHANGED", "对方身份与配对请求不一致");
    }
    const peer = this.store.addPeer({
      id: payload.peerId,
      name: payload.name || challenge.name || "未知电脑",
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
      waiter.reject(new PeerError("EPAIR", "配对已取消"));
    }
    for (const waiter of [...(session.acceptedWaiters || [])]) {
      waiter.reject(new PeerError("EPAIR", "配对已取消"));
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
        peerName: s.challenge.name || "未知电脑",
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
    if (!peer) throw new PeerError("ENOTRUSTED", "尚未与这台电脑配对");
    const existing = this.connections.get(peerId);
    if (existing && existing.alive && existing.mode === "encrypted" && !existing.closed) {
      return existing;
    }
    const target = dialTarget(peer, fallbackPort);
    if (!target.address) {
      throw new PeerError("ENOENT", "还没有对方电脑的地址；请让对方先连接本机，或重新配对");
    }
    if (!target.port) {
      throw new PeerError("EOFFLINE", "对方电脑未开启“允许配对与连接”，暂时无法连接；请让对方打开共享设置");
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

  request(peerId, method, params = {}, timeoutMs = 30000) {
    const conn = this.connections.get(peerId);
    if (!conn || !conn.alive || conn.mode !== "encrypted" || conn.closed) {
      return Promise.reject(new PeerError("EDISCONNECTED", "尚未连接到对方电脑"));
    }
    return conn.request(method, params, timeoutMs);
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
