// Test helpers for the SmartRouter plugin/adapter: a tiny fake SmartRouter
// gateway (REST + minimal WebSocket server, zero dependencies) and an ACP
// stdio client for spawning the adapter in tests.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, data.length]);
  } else if (data.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([header, data]);
}

function parseWsFrames(state, chunk, onText, onClose) {
  state.buffer = Buffer.concat([state.buffer || Buffer.alloc(0), chunk]);
  for (;;) {
    const buf = state.buffer;
    if (buf.length < 2) return;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let length = buf[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) return;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return;
      length = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    if (masked) offset += 4;
    if (buf.length < offset + length) return;
    let payload = buf.subarray(offset, offset + length);
    if (masked) {
      const mask = buf.subarray(offset - 4, offset);
      payload = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
    }
    state.buffer = buf.subarray(offset + length);
    if (!fin) continue; // test client never fragments
    if (opcode === 0x1) onText(payload.toString("utf8"));
    else if (opcode === 0x8) {
      onClose();
      return;
    } else if (opcode === 0x9) {
      // ping from client: reply pong
      state.socket.write(encodeWsFrame(0x0a, payload));
    }
  }
}

class FakeWs {
  constructor(socket) {
    this.socket = socket;
    this.listeners = new Map();
    this.closed = false;
    socket.on("data", (chunk) =>
      parseWsFrames(
        this,
        chunk,
        (text) => this.emit("message", text),
        () => {
          if (this.closed) return;
          this.closed = true;
          try {
            socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
          } catch {
            /* ignore */
          }
          socket.end();
          this.emit("close");
        },
      ),
    );
    socket.on("close", () => {
      if (this.closed) return;
      this.closed = true;
      this.emit("close");
    });
    socket.on("error", () => undefined);
  }
  on(event, fn) {
    const list = this.listeners.get(event) || [];
    list.push(fn);
    this.listeners.set(event, list);
    return this;
  }
  emit(event, ...args) {
    for (const fn of this.listeners.get(event) || []) fn(...args);
  }
  send(value) {
    if (this.closed) return;
    this.socket.write(encodeWsFrame(0x1, typeof value === "string" ? value : JSON.stringify(value)));
  }
  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    try {
      this.socket.write(encodeWsFrame(0x8, payload));
    } catch {
      /* ignore */
    }
    this.socket.end();
    this.emit("close");
  }
}

export const FAKE_MODELS = {
  claude: [
    { value: "opus", label: "Opus", description: "Most capable", effort: { default: "high", values: [{ value: "low" }, { value: "high" }] } },
    { value: "sonnet", label: "Sonnet", effort: { default: "medium", values: [{ value: "low" }, { value: "medium" }] } },
  ],
  codex: [{ value: "gpt-5", label: "GPT-5", effort: { default: "medium", values: [{ value: "low" }, { value: "medium" }] } }],
  agy: [{ value: "gemini-pro", label: "Gemini Pro" }],
};

/**
 * Start a fake SmartRouter gateway. `behavior` can override the scripted
 * response for a chat.send (content, ws, send, state, onPermission...).
 */
export const TEST_HOST_PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl test@example.com";

export async function startFakeSmartRouter({
  secret = "K".repeat(43),
  keyName = "test-gw",
  behavior,
  hostPublicKey = null,
} = {}) {
  const projects = [];
  const sessions = new Map(); // id -> { id, project, provider, title, messages }
  const assets = [];
  const running = new Set();
  const requests = [];
  const frames = [];
  const sockets = new Set();
  const permissionWaiters = new Map();
  let nextProject = 0;
  let nextSession = 0;
  let quotaRefreshCount = 0;
  let quota = { state: "unavailable", reason: "额度还没有查询过", at: 0 };

  const json = (res, status, payload) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  const fail = (res, status, code, message) => json(res, status, { error: { code, message } });

  const makeSession = (project, provider = "claude", id = null, title = "测试会话", messages = []) => {
    const sessionId = id || `sess-${String(++nextSession).padStart(4, "0")}-test`;
    const session = { id: sessionId, project, provider, title, messages };
    sessions.set(sessionId, session);
    if (!project.sessions) project.sessions = [];
    project.sessions.unshift({ id: sessionId, summary: title, title, lastActivity: new Date().toISOString(), provider });
    return session;
  };

  const feed = (ws, frame) => {
    frames.push(frame);
    ws.send(frame);
  };

  const runScripted = async (ws, frame) => {
    const sessionId = frame.sessionId;
    const session = sessions.get(sessionId);
    if (!session) {
      feed(ws, { kind: "protocol_error", code: "SESSION_NOT_OWNED", error: "会话不存在", sessionId });
      return;
    }
    const content = String(frame.content ?? "");
    const base = { sessionId, clientMessageId: frame.clientMessageId };
    const dispatch = behavior?.dispatch;
    if (dispatch) {
      const handled = await dispatch({ frame, ws, send: (f) => feed(ws, { ...f, sessionId: sessionId }), session, gateway });
      if (handled) return;
    }
    feed(ws, { kind: "cf_dispatched", ...base });
    if (content.includes("permission")) {
      running.add(sessionId);
      feed(ws, { kind: "stream_delta", sessionId, content: "需要确认", seq: 1 });
      feed(ws, { kind: "permission_request", sessionId, requestId: "req-1", toolName: "Bash", input: { command: "ls" } });
      const answer = await new Promise((resolve) => permissionWaiters.set("req-1", resolve));
      feed(ws, { kind: "permission_resolved", sessionId, requestId: "req-1" });
      feed(ws, { kind: "stream_delta", sessionId, content: answer.allow ? "已允许" : "已拒绝", seq: 2 });
      running.delete(sessionId);
      session.messages.push({ id: randomUUID(), kind: "text", role: "user", content }, { id: randomUUID(), kind: "text", role: "assistant", content: answer.allow ? "已允许" : "已拒绝" });
      feed(ws, { kind: "complete", sessionId, seq: 3 });
      return;
    }
    if (content.includes("cancel")) {
      running.add(sessionId);
      feed(ws, { kind: "stream_delta", sessionId, content: "正在处理", seq: 1 });
      return;
    }
    running.add(sessionId);
    feed(ws, { kind: "stream_delta", sessionId, content: "Hello ", seq: 1 });
    feed(ws, { kind: "text", role: "assistant", sessionId, content: "Hello world" });
    feed(ws, { kind: "thinking", sessionId, content: "思考中" });
    feed(ws, { kind: "tool_use", sessionId, toolId: "tool-1", toolName: "Read", toolInput: { path: "a.txt" } });
    feed(ws, { kind: "tool_result", sessionId, toolId: "tool-1", toolResult: { content: "file contents", isError: false } });
    session.messages.push({ id: randomUUID(), kind: "text", role: "user", content }, { id: randomUUID(), kind: "text", role: "assistant", content: "Hello world" });
    running.delete(sessionId);
    feed(ws, { kind: "complete", sessionId, seq: 2 });
  };

  const gateway = {
    origin: "",
    ticket: "",
    secret,
    projects,
    sessions,
    assets,
    requests,
    frames,
    quotaRefreshCount: () => quotaRefreshCount,
    makeSession,
    wsClients: new Set(),
    emit(ws, frame) {
      feed(ws, frame);
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
    },
  };

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBuffer = Buffer.concat(chunks);
    const raw = rawBuffer.toString("utf8");
    let body = {};
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
    }
    const url = new URL(req.url || "/", "http://gateway");
    const path = url.pathname;
    requests.push({ method: req.method, path, query: url.search, body, headers: req.headers });
    const auth = String(req.headers.authorization || "");
    if (auth !== "Bearer " + secret) return fail(res, 401, "KEY_INVALID", "Key 无效或已撤销");

    if (req.method === "GET" && path === "/v1/me") {
      return json(res, 200, {
        keyId: "k-0123456789abcdef",
        note: keyName,
        providers: ["claude", "codex", "agy"],
        limits: { total: 4, perKey: 1, queue: 12 },
        server: { active: running.size, queued: 0 },
        mine: { active: running.size, queued: 0 },
      });
    }
    if (req.method === "GET" && path === "/v1/projects") {
      return json(res, 200, { projects });
    }
    if (req.method === "POST" && path === "/v1/projects") {
      const name = String(body.name ?? "").trim();
      if (!name || name.length > 64 || /[\\/\r\n]/.test(name)) return fail(res, 400, "INVALID_NAME", "项目名须为 1–64 个字符，不能包含斜杠或换行");
      const project = {
        projectId: `p${++nextProject}`,
        path: `/root/claudefans-projects/k-0123456789abcdef/${name}-abc123`,
        displayName: name,
        sessions: [],
        localFolder: typeof body.folder === "string" ? body.folder : null,
      };
      projects.unshift(project);
      return json(res, 201, { project });
    }
    let m = path.match(/^\/v1\/projects\/([\w-]+)\/folder$/);
    if (req.method === "PUT" && m) {
      const project = projects.find((p) => p.projectId === m[1]);
      if (!project) return fail(res, 404, "NOT_FOUND", "项目不存在或不属于此 Key");
      const folder = String(body.folder ?? "").trim();
      if (!folder || !/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/.test(folder + "\\")) {
        return fail(res, 400, "INVALID_FOLDER", "请选择本机的文件夹（Windows 绝对路径）");
      }
      project.localFolder = folder.replace(/[\\/]+$/, "");
      return json(res, 200, { project });
    }
    if (req.method === "GET" && path === "/v1/providers") {
      return json(res, 200, {
        providers: [
          { id: "claude", label: "Claude Code", ready: true },
          { id: "codex", label: "Codex", ready: true },
          { id: "agy", label: "Antigravity", ready: false, reason: "服务器上没有安装 Antigravity" },
        ],
      });
    }
    if (req.method === "GET" && path === "/v1/models") {
      const provider = url.searchParams.get("provider") === "codex" ? "codex" : url.searchParams.get("provider") === "agy" ? "agy" : "claude";
      return json(res, 200, { provider, models: { OPTIONS: FAKE_MODELS[provider] } });
    }
    if (req.method === "GET" && path === "/v1/quota") return json(res, 200, quota);
    if (req.method === "POST" && path === "/v1/quota/refresh") {
      quotaRefreshCount += 1;
      quota = { state: "available", fiveHourUsed: 25, sevenDayUsed: 60, fiveHourResetsAt: Date.now() + 3600_000, sevenDayResetsAt: Date.now() + 86400_000, at: Date.now() };
      return json(res, 200, quota);
    }
    if (req.method === "POST" && path === "/v1/assets") {
      // Raw byte upload: name/type travel in the query string, like SmartRouter 2.5.0.
      const name = (url.searchParams.get("name") ?? "file").slice(0, 200) || "file";
      const type = (url.searchParams.get("type") ?? "application/octet-stream").slice(0, 100);
      if (!rawBuffer.length) return fail(res, 400, "EMPTY", "附件为空");
      const isImage = /^image\/(png|jpeg|gif|webp)$/.test(type) && rawBuffer.length <= 5 * 1024 * 1024;
      const asset = {
        path: `/srv/smartrouter/assets/${isImage ? "images" : "files"}/${randomUUID()}-${name}`,
        name,
        size: rawBuffer.length,
        mimeType: type,
        kind: isImage ? "image" : "file",
      };
      assets.push(asset);
      return json(res, 201, asset);
    }
    if (req.method === "POST" && path === "/v1/sessions") {
      const project = projects.find((p) => p.projectId === String(body.projectId ?? ""));
      if (!project) return fail(res, 404, "NOT_FOUND", "项目不存在或不属于此 Key");
      const provider = body.provider === "codex" ? "codex" : body.provider === "agy" ? "agy" : "claude";
      const session = makeSession(project, provider);
      return json(res, 201, { sessionId: session.id, provider: session.provider, projectPath: project.path });
    }
    m = path.match(/^\/v1\/sessions\/([\w-]+)(\/messages)?$/);
    if (m) {
      const session = sessions.get(m[1]);
      if (!session) return fail(res, 404, "NOT_FOUND", "会话不存在或不属于此 Key");
      if (m[2] && req.method === "GET") {
        const limit = Math.min(500, Number(url.searchParams.get("limit") ?? 20) || 20);
        const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);
        const total = session.messages.length;
        const start = Math.max(0, total - offset - limit);
        const end = Math.max(0, total - offset);
        const messages = session.messages.slice(start, end);
        return json(res, 200, {
          messages,
          total,
          hasMore: start > 0,
          tokenUsage: session.tokenUsage ?? { used: 0, total: 0 },
        });
      }
      if (!m[2] && req.method === "GET") {
        return json(res, 200, { sessionId: session.id, provider: session.provider, project: { path: session.project.path } });
      }
      if (!m[2] && req.method === "PUT") {
        session.title = String(body.summary ?? "");
        return json(res, 200, { sessionId: session.id, summary: session.title });
      }
      if (!m[2] && req.method === "DELETE") {
        // SmartRouter archives a session: it disappears from the project's
        // session list (the record itself stays on the server).
        session.archived = true;
        session.project.sessions = (session.project.sessions || []).filter(
          (entry) => entry.id !== session.id,
        );
        return json(res, 200, { sessionId: session.id, archived: true });
      }
    }
    fail(res, 404, "NOT_FOUND", "接口不存在");
  });

  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url || "/", "http://gateway");
    if (url.pathname !== "/v1/ws") {
      socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n");
      return;
    }
    const offered = String(req.headers["sec-websocket-protocol"] || "").split(",").map((s) => s.trim());
    const keyToken = offered.find((p) => p.startsWith("key."))?.slice(4) || "";
    const authOk = keyToken === secret || req.headers.authorization === "Bearer " + secret;
    if (!authOk) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
      return socket.destroy();
    }
    const key = req.headers["sec-websocket-key"];
    if (!key) return socket.destroy();
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    const protocol = offered.includes("smartrouter") ? "smartrouter" : offered[0] || "";
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n` +
        (protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : "") +
        "\r\n",
    );
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const ws = new FakeWs(socket);
    gateway.wsClients.add(ws);
    req.headers; // keep reference
    ws.socket = socket;
    feed(ws, {
      kind: "cf_hello",
      keyId: "k-0123456789abcdef",
      limits: { total: 4, perKey: 1, queue: 12 },
      host: hostPublicKey && url.searchParams.get("client") !== "mobile" ? { publicKey: hostPublicKey } : null,
    });
    ws.on("close", () => gateway.wsClients.delete(ws));
    ws.on("message", (text) => {
      let frame;
      try {
        frame = JSON.parse(text);
      } catch {
        return;
      }
      frames.push({ inbound: true, ...frame });
      if (frame.type === "cf.ping") return ws.send({ kind: "cf_pong", at: Date.now() });
      if (frame.type === "cf.host.register") {
        feed(ws, { kind: "cf_host_ready", alias: "cf-test", port: 1 });
        return;
      }
      if (frame.type === "chat.subscribe") {
        for (const target of Array.isArray(frame.sessions) ? frame.sessions : []) {
          const sid = target?.sessionId;
          if (typeof sid !== "string" || !sessions.has(sid)) continue;
          ws.send({ kind: "chat_subscribed", sessionId: sid, isProcessing: running.has(sid), pendingPermissions: [] });
        }
        return;
      }
      if (frame.type === "chat.send") {
        void runScripted(ws, frame).catch(() => undefined);
        return;
      }
      if (frame.type === "chat.abort") {
        const sessionId = frame.sessionId;
        if (typeof sessionId === "string" && running.has(sessionId)) {
          running.delete(sessionId);
          feed(ws, { kind: "complete", sessionId, aborted: true });
        } else if (typeof sessionId === "string") {
          feed(ws, { kind: "cf_canceled", sessionId });
        }
        return;
      }
      if (frame.type === "chat.permission-response") {
        const waiter = permissionWaiters.get(String(frame.requestId));
        permissionWaiters.delete(String(frame.requestId));
        waiter?.({ allow: Boolean(frame.allow), message: frame.message });
        return;
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  gateway.origin = `http://127.0.0.1:${port}`;
  gateway.ticket = "cf2." + Buffer.from(JSON.stringify({ u: gateway.origin, k: secret, n: keyName })).toString("base64url");
  return gateway;
}

/** Minimal ACP stdio client used to drive the adapter in tests. */
export class FakeAcpClient {
  constructor(command, args, { env = {}, cwd } = {}) {
    this.child = spawn(command, args, {
      cwd,
      env: { ...process.env, ACP_SMARTROUTER_INSECURE: "1", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.stderr = "";
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
    this.nextId = 1;
    this.pending = new Map();
    this.notifications = [];
    /** Every JSON-RPC notification from the adapter, including $/cancel_request. */
    this.notificationLog = [];
    this.serverRequests = [];
    this.waiters = [];
    this.onServerRequest = null;
    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (line) => {
      const text = line.trim();
      if (!text) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      this.onMessage(msg);
    });
  }

  onMessage(msg) {
    if (msg.id !== undefined && msg.method !== undefined) {
      this.serverRequests.push(msg);
      if (this.onServerRequest) this.onServerRequest(msg);
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
      return;
    }
    if (typeof msg.method === "string") this.notificationLog.push(msg);
    if (msg.method === "session/update") {
      this.notifications.push(msg.params);
      for (const waiter of [...this.waiters]) {
        if (waiter.pred(msg.params)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(msg.params);
        }
      }
    }
  }

  request(method, params, timeoutMs = 20000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request timeout: ${method}${this.stderr ? ` (stderr: ${this.stderr.slice(-500)})` : ""}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  respond(id, result) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  }

  waitUpdate(predicate, timeoutMs = 10000) {
    const existing = this.notifications.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = {
        pred: predicate,
        resolve,
        timer: setTimeout(() => {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          reject(new Error(`waitUpdate timeout${this.stderr ? ` (stderr: ${this.stderr.slice(-500)})` : ""}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  async close() {
    try {
      this.child.stdin.end();
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => {
      if (this.child.exitCode !== null || this.child.killed) return resolve();
      const timer = setTimeout(() => {
        try {
          this.child.kill();
        } catch {
          /* ignore */
        }
        resolve();
      }, 2000);
      timer.unref?.();
      this.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
