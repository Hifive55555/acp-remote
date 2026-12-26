// Minimal zero-dependency client for the SmartRouter gateway (cf2. Key).
//
// Shared by the official SmartRouter plugin panel (which validates the Key and
// shows projects / sessions / quota) and by the SmartRouter ACP adapter that
// turns SmartRouter conversations into a regular ACP harness.
//
// Protocol reference (SmartRouter 2.5.0, AGPL-3.0):
//   - Key: "cf2." + base64url(JSON { u: origin, k: secret, n: name })
//   - REST:  /v1/me, /v1/projects, /v1/sessions, /v1/sessions/:id/messages, ...
//   - WS:    /v1/ws?client=mobile with the key in the "key.<secret>" subprotocol
// The gateway itself performs all CloudCLI work; this client never talks to
// CloudCLI directly.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

export class SmartRouterError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.name = "SmartRouterError";
    this.status = status;
    this.code = code;
  }
}

export const ALLOW_INSECURE_ENV = "ACP_SMARTROUTER_INSECURE";

export function insecureAllowed(env = process.env) {
  return env[ALLOW_INSECURE_ENV] === "1";
}

/**
 * Parse a SmartRouter cf2. Key. Mirrors the SmartRouter desktop client's
 * validation: the gateway address must be an IP literal because SmartRouter
 * issues Let's Encrypt certificates for the IP itself. Tests may opt into
 * plain-http loopback origins with ACP_SMARTROUTER_INSECURE=1.
 */
export function parseTicket(raw, { allowInsecure = false } = {}) {
  const text = String(raw ?? "").trim();
  if (text.startsWith("cf1.")) {
    throw new SmartRouterError("这是旧版 SmartRouter Key（cf1.）；请在 SmartRouter 管理端重新复制 cf2. Key");
  }
  if (!text.startsWith("cf2.")) {
    throw new SmartRouterError("这不是 SmartRouter 签发的 Key（应以 cf2. 开头）");
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(text.slice(4), "base64url").toString("utf8"));
  } catch {
    throw new SmartRouterError("SmartRouter Key 内容损坏，请完整复制后重试");
  }
  const { u, k, n } = data || {};
  const httpsOrigin = /^https:\/\/\d{1,3}(\.\d{1,3}){3}(:\d+)?$/;
  const insecureOrigin = /^https?:\/\/127\.0\.0\.1(:\d+)?$/;
  const originOk = typeof u === "string" && (httpsOrigin.test(u) || (allowInsecure && insecureOrigin.test(u)));
  if (!originOk) {
    throw new SmartRouterError("SmartRouter Key 中的网关地址无效（应为 https://<IP>）");
  }
  if (typeof k !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(k)) {
    throw new SmartRouterError("SmartRouter Key 中的秘密无效");
  }
  return {
    origin: u.replace(/\/+$/, ""),
    secret: k,
    name: typeof n === "string" ? n : "",
    id: createHash("sha256").update(k).digest("hex").slice(0, 16),
  };
}

export function makeTicket(origin, secret, name = "") {
  return "cf2." + Buffer.from(JSON.stringify({ u: origin, k: secret, n: name })).toString("base64url");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function frameErrorText(frame) {
  if (typeof frame?.error === "string" && frame.error) return frame.error;
  if (typeof frame?.message === "string" && frame.message) return frame.message;
  return typeof frame?.code === "string" ? frame.code : "SmartRouter 请求失败";
}

/**
 * Reliable SmartRouter gateway client.
 *
 * REST: one JSON request per call, errors carry the gateway's code/message.
 * WS:   reconnect with backoff, resubscribe watched sessions from their last
 *       seen seq (using the gateway/CloudCLI replay), and emit frames to
 *       listeners. It deliberately stays small: the ACP adapter owns prompt
 *       correlation and permission UI; this class owns transport and replay.
 */
export class SmartRouterClient extends EventEmitter {
  constructor(ticket, { allowInsecure = false, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket } = {}) {
    super();
    this.ticket = ticket;
    this.allowInsecure = allowInsecure;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.closed = true;
    this.ready = false;
    this.attempts = 0;
    this.retryTimer = null;
    this.lastError = "";
    this.fatal = null;
    /** sessionId -> last received seq for resubscription */
    this.watched = new Map();
    this.hello = null;
  }

  get origin() {
    return this.ticket.origin;
  }

  // ── REST ─────────────────────────────────────────────────────────────────

  async request(method, path, body, { timeoutMs = 30_000 } = {}) {
    let response;
    const url = this.origin + path;
    const headers = { Authorization: "Bearer " + this.ticket.secret, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      response = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never follow redirects: the Authorization header carries the Key.
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const reason = error?.name === "TimeoutError" ? "请求超时" : error?.message || String(error);
      throw new SmartRouterError(`无法连接 SmartRouter 网关：${reason}`);
    }
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const err = data && typeof data === "object" ? data.error : null;
      const message = (err && typeof err === "object" ? err.message : typeof err === "string" ? err : "") || `SmartRouter 网关错误（HTTP ${response.status}）`;
      const code = err && typeof err === "object" && typeof err.code === "string" ? err.code : "";
      throw new SmartRouterError(message, { status: response.status, code });
    }
    return data;
  }

  me() {
    return this.request("GET", "/v1/me");
  }

  projects() {
    return this.request("GET", "/v1/projects").then((data) => (Array.isArray(data?.projects) ? data.projects : []));
  }

  providers() {
    return this.request("GET", "/v1/providers").then((data) => (Array.isArray(data?.providers) ? data.providers : []));
  }

  async models(provider = "claude") {
    const query = provider && provider !== "claude" ? `?provider=${encodeURIComponent(provider)}` : "";
    const data = await this.request("GET", `/v1/models${query}`);
    const list = data?.models?.OPTIONS;
    return Array.isArray(list) ? list : [];
  }

  quota() {
    return this.request("GET", "/v1/quota");
  }

  refreshQuota() {
    // The gateway runs a Claude /usage probe on the server; allow it more time.
    return this.request("POST", "/v1/quota/refresh", undefined, { timeoutMs: 90_000 });
  }

  createProject(name, folder) {
    const body = { name };
    if (typeof folder === "string" && folder.trim()) body.folder = folder.trim();
    return this.request("POST", "/v1/projects", body).then((data) => data?.project);
  }

  setFolder(projectId, folder) {
    return this.request("PUT", `/v1/projects/${encodeURIComponent(projectId)}/folder`, { folder });
  }

  createSession(projectId, provider = "claude") {
    const body = { projectId };
    if (provider && provider !== "claude") body.provider = provider;
    return this.request("POST", "/v1/sessions", body);
  }

  session(sessionId) {
    return this.request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  messages(sessionId, { limit = 100, offset = 0 } = {}) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return this.request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/messages?${query}`, undefined, { timeoutMs: 60_000 });
  }

  renameSession(sessionId, summary) {
    return this.request("PUT", `/v1/sessions/${encodeURIComponent(sessionId)}`, { summary: String(summary ?? "").slice(0, 200) });
  }

  archiveSession(sessionId) {
    return this.request("DELETE", `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  // ── WebSocket ────────────────────────────────────────────────────────────

  wsUrl() {
    const base = this.origin.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
    return `${base}/v1/ws?client=mobile`;
  }

  connect() {
    if (!this.closed) return;
    this.closed = false;
    this.fatal = null;
    this.connectOnce();
  }

  close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ready = false;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  connectOnce() {
    if (this.closed) return;
    if (!this.WebSocketImpl) {
      this.fatal = new SmartRouterError("当前 Node.js 没有内置 WebSocket，需要 Node.js 22 以上");
      this.emit("fatal", this.fatal);
      return;
    }
    const ws = new this.WebSocketImpl(this.wsUrl(), ["smartrouter", "key." + this.ticket.secret]);
    this.ws = ws;
    let opened = false;
    ws.addEventListener("open", () => {
      opened = true;
    });
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        return;
      }
      this.onFrame(frame);
    });
    ws.addEventListener("error", () => {
      // The WebSocket API does not expose handshake status codes; close() follows.
    });
    ws.addEventListener("close", (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
      if (this.closed) return;
      if (event?.code === 4001) {
        this.fatal = new SmartRouterError("SmartRouter Key 已被撤销", { code: "KEY_REVOKED" });
        this.closed = true;
        this.emit("fatal", this.fatal);
        return;
      }
      if (opened) this.attempts = 0;
      const delay = Math.min(15_000, 1000 * 2 ** Math.min(this.attempts, 4));
      this.attempts += 1;
      this.lastError = event?.reason ? String(event.reason) : "连接已断开";
      this.emit("status", { status: "disconnected", error: this.lastError });
      this.retryTimer = setTimeout(() => this.connectOnce(), Math.round(delay / 2 + Math.random() * delay / 2));
      this.retryTimer.unref?.();
    });
  }

  onFrame(frame) {
    if (!frame || typeof frame !== "object") return;
    if (frame.kind === "cf_hello") {
      this.attempts = 0;
      this.ready = true;
      this.hello = frame;
      this.lastError = "";
      this.resubscribe();
      this.emit("ready", frame);
    }
    const sessionId = typeof frame.sessionId === "string" ? frame.sessionId : null;
    if (sessionId && this.watched.has(sessionId)) {
      if (frame.kind === "complete" || (frame.kind === "chat_subscribed" && !frame.isProcessing)) {
        this.watched.set(sessionId, 0);
      } else if (typeof frame.seq === "number") {
        this.watched.set(sessionId, frame.seq);
      }
    }
    this.emit("frame", frame);
  }

  resubscribe() {
    if (this.watched.size === 0) return;
    this.sendFrame({
      type: "chat.subscribe",
      sessions: [...this.watched].map(([sessionId, lastSeq]) => ({ sessionId, lastSeq })),
    });
  }

  watch(sessionId, lastSeq = 0) {
    if (!this.watched.has(sessionId)) this.watched.set(sessionId, Number(lastSeq) || 0);
    if (this.ready) {
      this.sendFrame({ type: "chat.subscribe", sessions: [{ sessionId, lastSeq: this.watched.get(sessionId) || 0 }] });
    }
  }

  unwatch(sessionId) {
    this.watched.delete(sessionId);
  }

  /** Send a JSON frame if the socket is ready. Returns false when it was not sent. */
  sendFrame(frame) {
    if (!this.ready || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  /** Resolve when the gateway has sent cf_hello (ready to send frames). */
  waitReady(timeoutMs = 15_000) {
    if (this.ready) return Promise.resolve();
    if (this.fatal) return Promise.reject(this.fatal);
    this.connect();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new SmartRouterError(`连接 SmartRouter 网关超时${this.lastError ? `：${this.lastError}` : ""}`, { code: "TIMEOUT" }));
      }, timeoutMs);
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onFatal = (error) => {
        cleanup();
        reject(error);
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.off("ready", onReady);
        this.off("fatal", onFatal);
      };
      this.once("ready", onReady);
      this.once("fatal", onFatal);
    });
  }
}

/** Ask the gateway to validate the ticket and return the account summary. */
export async function verifyTicket(rawTicket, { allowInsecure = false, timeoutMs = 20_000 } = {}) {
  const ticket = parseTicket(rawTicket, { allowInsecure });
  const client = new SmartRouterClient(ticket, { allowInsecure });
  const me = await client.request("GET", "/v1/me", undefined, { timeoutMs });
  return { ticket, me };
}

export { frameErrorText, sleep };
