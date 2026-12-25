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
import {
  PEER_PROTOCOL,
  PeerError,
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
    if (this.store.settings.port !== this.boundPort) {
      this.store.setSettings({ port: this.boundPort });
    }
    if (this.store.settings.discoverable) await this.startResponder();
    this.expiryTimer = setInterval(() => this.prunePairings(), 5000);
    this.expiryTimer.unref?.();
    this.emit("state");
    return { port: this.boundPort };
  }

  async startResponder() {
    if (this.responder) return;
    this.responder = new PeerResponder({
      peerId: this.store.identity.peerId,
      name: this.store.displayName(),
      hostname: osHostname(),
      platform: process.platform,
      tcpPort: this.boundPort,
      discoveryPort: this.store.settings.discoveryPort,
      log: this.log,
    });
    await this.responder.start();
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
    if (this.expiryTimer) clearInterval(this.expiryTimer);
    this.expiryTimer = null;
    this.stopResponder();
    for (const session of this.sessions.values()) {
      try {
        session.socket.destroy();
      } catch {
        /* ignore */
      }
    }
    this.sessions.clear();
    this.pending.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      await new Promise((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    }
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
    if (!p) return { ok: false, error: "配对请求不存在或已过期" };
    p.approved = true;
    this.emit("state");
    return { ok: true };
  }

  rejectPairing(pairingId) {
    const p = this.pending.get(pairingId);
    if (!p) return { ok: false, error: "配对请求不存在或已过期" };
    try {
      p.conn?.socket?.write(
        encodeFrame({ t: "pair.error", code: "EREJECTED", message: "对方拒绝了配对请求" }),
      );
    } catch {
      /* ignore */
    }
    this.pending.delete(pairingId);
    this.emit("state");
    return { ok: true };
  }

  prunePairings() {
    const now = Date.now();
    let changed = false;
    for (const [id, p] of this.pending) {
      if (p.expiresAt <= now) {
        this.pending.delete(id);
        changed = true;
      }
    }
    if (changed) this.emit("state");
  }

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  onConnection(socket) {
    socket.setEncoding("utf8");
    socket.setNoDelay?.(true);
    const conn = {
      socket,
      mode: "plain",
      closed: false,
      address: normalizeAddress(socket.remoteAddress),
      peerId: null,
      pair: null,
      hello: null,
      inKey: null,
      outKey: null,
      seqIn: 0,
      seqOut: 0,
    };
    const splitter = createLineSplitter((line) => {
      if (line === null) {
        socket.destroy();
        return;
      }
      const msg = parseFrame(line);
      if (msg) this.onMessage(conn, msg);
    });
    socket.on("data", (chunk) => splitter(chunk));
    socket.on("error", (error) => this.log("peer socket error", error?.message));
    socket.on("close", () => {
      conn.closed = true;
      if (conn.peerId && this.sessions.get(conn.peerId) === conn) {
        this.sessions.delete(conn.peerId);
        this.emit("disconnected", { peerId: conn.peerId });
      }
      if (conn.pair) {
        // Keep the pending request visible until approved/expired; the
        // pairing socket closing simply means the requester went away.
        this.emit("state");
      }
      if (conn.hello) conn.hello = null;
    });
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
    if (conn.closed || conn.mode !== "encrypted") return;
    try {
      conn.seqOut += 1;
      const frame = encryptJson(conn.outKey, msg, { seq: conn.seqOut, dir: "s2c" });
      conn.socket.write(encodeFrame(frame));
    } catch (error) {
      this.log("peer send failed", error?.message);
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
    else if (msg.t === "evt") this.emit("peer-event", { peerId: conn.peerId, address: conn.address, method: msg.method, params: msg.params });
  }

  // -------------------------------------------------------------------------
  // Pairing handlers
  // -------------------------------------------------------------------------

  onPairBegin(conn, msg) {
    const pairingId = typeof msg.pairingId === "string" ? msg.pairingId : "";
    if (!pairingId || typeof msg.identityPub !== "string" || typeof msg.ephPub !== "string") {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: "配对请求格式无效" });
      return;
    }
    if (this.pending.size >= PAIR_LIMIT && !this.pending.has(pairingId)) {
      this.sendPlain(conn, { t: "pair.error", code: "EBUSY", message: "待处理的配对请求过多，请稍后再试" });
      return;
    }
    if (this.pending.has(pairingId)) {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: "配对 id 重复" });
      return;
    }
    const eph = generateEphemeral();
    const listen = normalizeListen(msg.listen) || { enabled: false, port: 0 };
    const pending = {
      pairingId,
      code: makePairCode(),
      approved: false,
      peerId: peerIdFromPublicKey(msg.identityPub),
      name: typeof msg.name === "string" && msg.name.trim() ? msg.name.trim().slice(0, 64) : "未知电脑",
      platform: typeof msg.platform === "string" ? msg.platform.slice(0, 24) : "unknown",
      identityPub: msg.identityPub,
      ephPriv: eph.privateKey,
      ephPub: eph.publicKey,
      clientEphPub: msg.ephPub,
      address: conn.address,
      listen,
      conn,
      createdAt: Date.now(),
      expiresAt: Date.now() + PAIR_TTL_MS,
    };
    this.pending.set(pairingId, pending);
    conn.pair = pairingId;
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
    const pending = this.pending.get(pairingId);
    if (!pending || pending.expiresAt <= Date.now()) {
      this.pending.delete(pairingId);
      this.sendPlain(conn, { t: "pair.error", code: "EPAIR_EXPIRED", message: "配对请求不存在或已过期" });
      return;
    }
    if (!pending.approved) {
      this.sendPlain(conn, { t: "pair.error", code: "EPAIR_PENDING", message: "对方尚未允许这次配对，请先在对方电脑上点“允许”" });
      return;
    }
    let key;
    try {
      const shared = sharedSecret(pending.ephPriv, pending.clientEphPub);
      key = pairKey(shared, pairingId);
    } catch {
      this.sendPlain(conn, { t: "pair.error", code: "EINVAL", message: "配对密钥协商失败" });
      return;
    }
    const expected = pairConfirmProof(key, pairingId, pending.code);
    if (!safeEqual(msg.proof, expected)) {
      this.sendPlain(conn, { t: "pair.error", code: "EBADCODE", message: "配对码不正确" });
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
      this.sendPlain(conn, { t: "hello.error", code: "EPROTO", message: `不兼容的对等协议版本: ${msg.v}` });
      return;
    }
    const trust = typeof msg.peerId === "string" ? this.store.getPeer(msg.peerId) : null;
    if (!trust || trust.identityPub !== msg.identityPub) {
      this.sendPlain(conn, { t: "hello.error", code: "ENOTRUSTED", message: "尚未与这台电脑配对，请先完成配对" });
      return;
    }
    if (typeof msg.ephPub !== "string" || typeof msg.nonce !== "string") {
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: "握手参数不完整" });
      return;
    }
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
    };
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
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: "未开始握手" });
      return;
    }
    conn.hello = null;
    let key;
    let keys;
    try {
      const shared = sharedSecret(pending.ephPriv, pending.clientEphPub);
      key = sessionKey(shared, pending.aNonce, pending.bNonce);
      keys = directionKeys(key);
    } catch {
      this.sendPlain(conn, { t: "hello.error", code: "EINVAL", message: "握手密钥协商失败" });
      return;
    }
    const expectedProof = authProof(key, pending.transcript, pending.trust.token);
    const sigOk = verifyText(pending.trust.identityPub, pending.transcript, msg.sig);
    if (!safeEqual(msg.proof, expectedProof) || !sigOk) {
      this.sendPlain(conn, { t: "hello.error", code: "EAUTH", message: "对端身份校验失败" });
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
    this.sessions.set(pending.peerId, conn);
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
      features: ["catalog", "attach", "host-share", "duplex"],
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
      this.sendEncrypted(conn, { t: "res", id, result: result ?? null });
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
    this.sendEncrypted(conn, { t: "evt", method, params });
    return true;
  }

  broadcastEvent(method, params) {
    let sent = 0;
    for (const peerId of this.sessions.keys()) {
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
