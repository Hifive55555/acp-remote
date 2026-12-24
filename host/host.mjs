#!/usr/bin/env node
// ACP Remote host agent. Runs on the remote server (invoked over SSH) and
// speaks newline-delimited JSON-RPC on stdio with the desktop client.
//
// It owns remote harness processes (ACP agents such as DSH), exposes the
// harness instances installed on this server, and proxies ACP session events
// and permission requests back to the client. No ports are opened and no
// files are served: the client uses separate SSH commands for workspace sync.
//
// Zero dependencies. Node.js >= 18.

import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, isAbsolute } from "node:path";
import { createInterface } from "node:readline";

export const HOST_VERSION = "0.1.0";

const KNOWN_HARNESSES = [
  {
    kind: "dsh",
    name: "DeepSeek Harness",
    command: "dsh",
    args: ["--profile", "acp"],
    versionArgs: ["--version"],
  },
  {
    kind: "codex",
    name: "Codex ACP",
    command: "codex-acp",
    args: [],
    versionArgs: ["--version"],
  },
  {
    kind: "claude",
    name: "Claude Agent ACP",
    command: "claude-agent-acp",
    args: [],
    versionArgs: ["--version"],
  },
  {
    kind: "antigravity",
    name: "Antigravity CLI",
    command: "agy",
    args: ["acp", "--app-data-dir", "appdata", "--disable-telemetry"],
    versionArgs: ["--version"],
  },
];

const log = (...parts) => {
  try {
    process.stderr.write(`[host] ${parts.join(" ")}\n`);
  } catch {
    /* ignore */
  }
};

function send(message) {
  try {
    process.stdout.write(JSON.stringify(message) + "\n");
  } catch {
    /* client went away */
  }
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function whichSync(command) {
  if (command.includes("/")) {
    return isAbsolute(command) && existsSync(command) ? command : null;
  }
  const path = process.env.PATH || "";
  for (const dir of path.split(":")) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  // Fall back to a login shell: npm/nix global bins often live on the profile
  // PATH, which a non-interactive SSH session may not include.
  try {
    const out = execFileSync("bash", ["-lc", `command -v ${shQuote(command)}`], {
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.split("\n").pop() || null;
  } catch {
    try {
      const out = execFileSync("sh", ["-lc", `command -v ${shQuote(command)}`], {
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return out.split("\n").pop() || null;
    } catch {
      return null;
    }
  }
}

/** Optional KEY=VALUE env file: ~/.acp-remote/env (e.g. DEEPSEEK_API_KEY=...). */
function loadEnvFile() {
  const file = join(homedir(), ".acp-remote", "env");
  if (!existsSync(file)) return;
  try {
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[match[1]] === undefined) process.env[match[1]] = value;
    }
  } catch (error) {
    log("failed to read env file", error.message);
  }
}

loadEnvFile();

function firstLine(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

function versionOf(binary, versionArgs) {
  try {
    const out = execFileSync(binary, versionArgs && versionArgs.length ? versionArgs : ["--version"], {
      timeout: 8000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    return firstLine(out) || null;
  } catch (error) {
    const out = firstLine(error?.stdout) || firstLine(error?.stderr);
    return out || null;
  }
}

function readCustomHarnesses() {
  const file = join(homedir(), ".acp-remote", "harnesses.json");
  if (!existsSync(file)) return { list: [], warnings: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.harnesses) ? parsed.harnesses : [];
    return { list, warnings: [] };
  } catch (error) {
    return { list: [], warnings: [`无法解析 ${file}: ${error.message}`] };
  }
}

export function discoverHarnesses() {
  const warnings = [];
  const custom = readCustomHarnesses();
  warnings.push(...custom.warnings);
  const definitions = [
    ...KNOWN_HARNESSES.map((def) => ({ ...def, source: "builtin" })),
    ...custom.list.map((item, index) => ({
      id: typeof item.id === "string" && item.id ? item.id : undefined,
      kind: typeof item.kind === "string" && item.kind ? item.kind : `custom-${index + 1}`,
      name: typeof item.name === "string" && item.name ? item.name : item.kind || `Custom ${index + 1}`,
      command: item.command,
      args: Array.isArray(item.args) ? item.args.map(String) : [],
      versionArgs: Array.isArray(item.versionArgs) ? item.versionArgs.map(String) : ["--version"],
      env: item.env && typeof item.env === "object" ? item.env : undefined,
      source: "custom",
    })),
  ];

  const used = new Set();
  const harnesses = [];
  for (const def of definitions) {
    if (typeof def.command !== "string" || !def.command) continue;
    let id = def.id || def.kind;
    let n = 2;
    while (used.has(id)) id = `${def.kind}-${n++}`;
    used.add(id);
    const target = whichSync(def.command);
    const available = Boolean(target);
    const harness = {
      id,
      kind: def.kind,
      name: def.name,
      source: def.source,
      command: target || def.command,
      args: def.args,
      available,
      version: available ? versionOf(target, def.versionArgs) : null,
      env: def.env,
    };
    if (!available) {
      harness.error = `未找到命令 ${def.command}`;
    }
    harnesses.push(harness);
  }
  return { harnesses, warnings };
}

function acpError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

class AcpSession {
  constructor({ id, harness, cwd }) {
    this.id = id;
    this.harness = harness;
    this.cwd = cwd;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.alive = false;
    this.acpSessionId = null;
    this.agentInfo = null;
    this.capabilities = null;
    this.configOptions = [];
    this.currentTurnId = null;
    this.permissions = new Map();
    this.buffer = "";
  }

  start() {
    const env = { ...process.env, ...(this.harness.env || {}) };
    this.proc = spawn(this.harness.command, this.harness.args || [], {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.alive = true;

    this.proc.on("error", (error) => {
      log("harness spawn error", error.message);
      this.failAll(acpError("EACP_SPAWN", `无法启动 ${this.harness.command}: ${error.message}`));
    });
    this.proc.on("exit", (code, signal) => {
      log("harness exited", code, signal);
      this.alive = false;
      const stderrTail = this.stderrTail || "";
      this.failAll(
        acpError(
          "EACP_DISCONNECTED",
          `harness 进程已退出 (code=${code ?? "null"}, signal=${signal ?? "null"})` +
            (stderrTail ? `: ${stderrTail.trim().slice(-400)}` : ""),
        ),
      );
      send({ method: "session.exited", params: { sessionId: this.id, code, signal } });
    });
    this.proc.stdin.on("error", () => {
      /* surfaced through exit/close */
    });
    this.proc.stdout.setEncoding("utf8");
    this.stderrTail = "";
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      // Keep only a small tail for diagnostics; never forward harness output
      // to the client unless a session dies unexpectedly.
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });

    // ACP servers can return Content-Length framed or newline-delimited JSON.
    // We accept both by scanning for complete JSON values.
    this.decoder = createInterface({ input: this.proc.stdout });
    this.decoder.on("line", (line) => this.onLine(line));
  }

  failAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    for (const perm of this.permissions.values()) {
      try {
        this.write({ jsonrpc: "2.0", id: perm.acpId, result: { outcome: { outcome: "cancelled" } } });
      } catch {
        /* ignore */
      }
    }
    this.permissions.clear();
  }

  write(message) {
    if (!this.alive || !this.proc?.stdin?.writable) {
      throw acpError("EACP_DISCONNECTED", "harness 连接已关闭");
    }
    this.proc.stdin.write(JSON.stringify(message) + "\n");
  }

  onLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    if (line.startsWith("Content-Length:")) return; // partial LSP headers unsupported
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    this.onMessage(msg);
  }

  onMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(acpError("EACP_RPC", msg.error.message || "harness RPC error"));
      } else {
        entry.resolve(msg.result ?? null);
      }
      return;
    }
    if (typeof msg.method !== "string") return;

    if (msg.id !== undefined && msg.id !== null) {
      // Server -> client request.
      if (msg.method === "session/request_permission") {
        const params = msg.params || {};
        const requestId = randomUUID();
        const toolCall = params.toolCall || {};
        const options = Array.isArray(params.options)
          ? params.options
              .filter((o) => o && typeof o.optionId === "string")
              .map((o) => ({
                optionId: o.optionId,
                name: typeof o.name === "string" ? o.name : o.optionId,
                kind: typeof o.kind === "string" ? o.kind : "unknown",
              }))
          : [];
        this.permissions.set(requestId, {
          acpId: msg.id,
          turnId: this.currentTurnId,
        });
        send({
          method: "session.permission",
          params: {
            sessionId: this.id,
            turnId: this.currentTurnId,
            requestId,
            toolCall: {
              toolCallId: toolCall.toolCallId ?? null,
              title: typeof toolCall.title === "string" ? toolCall.title : "请求权限",
              kind: typeof toolCall.kind === "string" ? toolCall.kind : "other",
              status: typeof toolCall.status === "string" ? toolCall.status : null,
              rawInput: truncateJson(toolCall.rawInput, 4000),
            },
            options,
          },
        });
        return;
      }
      this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } });
      return;
    }

    // Notification.
    if (msg.method === "session/update") {
      const params = msg.params || {};
      if (params.sessionId && params.sessionId !== this.acpSessionId) return;
      const update = params.update;
      if (update && typeof update === "object") {
        if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
          this.configOptions = normalizeConfigOptions(update.configOptions);
          update.configOptions = this.configOptions;
        }
      }
      send({
        method: "session.event",
        params: { sessionId: this.id, turnId: this.currentTurnId, update },
      });
      return;
    }
    // Other harness notifications (quota/status etc.): forward as opaque event.
    if (msg.method === "quota/status_update" || msg.method === "auth/status_update") {
      send({ method: "session.event", params: { sessionId: this.id, turnId: this.currentTurnId, update: { sessionUpdate: msg.method, ...msg.params } } });
    }
  }

  request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive || !this.proc?.stdin?.writable) {
        reject(acpError("EACP_DISCONNECTED", "harness 未运行"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(acpError("EACP_TIMEOUT", `${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  async initialize() {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          session: { configOptions: { boolean: {} } },
        },
        clientInfo: { name: "acp-remote", version: HOST_VERSION },
      },
      30000,
    );
    this.agentInfo = result?.agentInfo ?? null;
    this.capabilities = result?.agentCapabilities ?? null;
    return result;
  }

  async newSession() {
    const result = await this.request(
      "session/new",
      { cwd: this.cwd, mcpServers: [] },
      60000,
    );
    if (!result || typeof result.sessionId !== "string" || !result.sessionId) {
      throw acpError("EACP_PROTOCOL", "harness 的 session/new 未返回 sessionId");
    }
    this.acpSessionId = result.sessionId;
    this.configOptions = normalizeConfigOptions(result.configOptions);
    return result;
  }

  async resumeSession(nativeSessionId) {
    const capabilities = this.capabilities || {};
    const supported =
      (capabilities.sessionCapabilities && capabilities.sessionCapabilities.resume) ||
      capabilities.sessionCapabilities?.loadSession ||
      capabilities.loadSession;
    if (!supported) {
      throw acpError("EACP_UNSUPPORTED", "该 harness 不支持恢复会话");
    }
    const method = capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";
    const result = await this.request(
      method,
      { sessionId: nativeSessionId, cwd: this.cwd, mcpServers: [] },
      60000,
    );
    this.acpSessionId = nativeSessionId;
    this.configOptions = normalizeConfigOptions(result?.configOptions ?? []);
    return result || {};
  }

  async close() {
    this.alive = false;
    try {
      if (this.acpSessionId) {
        await this.request("session/close", { sessionId: this.acpSessionId }, 3000).catch(() => {});
      }
    } finally {
      try {
        this.proc?.kill("SIGTERM");
        setTimeout(() => {
          try {
            this.proc?.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }, 1500).unref?.();
      } catch {
        /* ignore */
      }
    }
  }
}

function truncateJson(value, limit) {
  if (value === undefined || value === null) return null;
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return null;
  }
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

export function normalizeConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option && typeof option === "object" && typeof option.id === "string")
    .map((option) => {
      const raw = Array.isArray(option.options) ? option.options : [];
      let choices = [];
      if (raw.length && raw[0] && raw[0].group !== undefined && raw[0].options) {
        for (const group of raw) {
          for (const item of Array.isArray(group.options) ? group.options : []) {
            if (item && typeof item.value === "string") {
              choices.push({
                value: item.value,
                name: `${group.name || group.group || ""}${group.name || group.group ? " · " : ""}${item.name || item.value}`,
                description: item.description ?? null,
              });
            }
          }
        }
      } else {
        for (const item of raw) {
          if (!item || typeof item !== "object") continue;
          const value = typeof item.value === "string" ? item.value : typeof item.id === "string" ? item.id : null;
          if (value === null) continue;
          choices.push({
            value,
            name: item.name || value,
            description: item.description ?? null,
          });
        }
      }
      return {
        id: option.id,
        name: typeof option.name === "string" ? option.name : option.id,
        type: typeof option.type === "string" ? option.type : "select",
        currentValue: option.currentValue ?? null,
        choices,
      };
    });
}

// ---------------------------------------------------------------------------
// Client protocol
// ---------------------------------------------------------------------------

const sessions = new Map();

function requireSession(id) {
  const session = sessions.get(id);
  if (!session) throw acpError("ENOENT", "会话不存在");
  return session;
}

function fail(message, id) {
  send({ id, error: { code: message?.code || "EINTERNAL", message: message?.message || String(message) } });
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg;
  try {
    switch (method) {
      case "hello": {
        const { harnesses, warnings } = discoverHarnesses();
        send({
          id,
          result: {
            hostId: process.env.HOSTNAME || "remote",
            hostname: (await import("node:os")).hostname(),
            platform: process.platform,
            arch: process.arch,
            node: process.version,
            home: homedir(),
            hostVersion: HOST_VERSION,
            harnesses,
            warnings,
          },
        });
        return;
      }
      case "harness.list": {
        const { harnesses, warnings } = discoverHarnesses();
        send({ id, result: { harnesses, warnings } });
        return;
      }
      case "session.create": {
        const { harnessId, cwd, resumeNativeId } = params;
        if (typeof harnessId !== "string" || !harnessId) throw acpError("EINVAL", "缺少 harnessId");
        if (typeof cwd !== "string" || !cwd) throw acpError("EINVAL", "缺少 cwd");
        const { harnesses } = discoverHarnesses();
        const harness = harnesses.find((h) => h.id === harnessId);
        if (!harness || !harness.available) throw acpError("EUNSUPPORTED", "指定的 harness 实例不可用");
        const sessionId = randomUUID();
        const session = new AcpSession({ id: sessionId, harness, cwd });
        session.start();
        try {
          const init = await session.initialize();
          let created;
          if (resumeNativeId) {
            await session.resumeSession(resumeNativeId);
            created = { sessionId: resumeNativeId };
          } else {
            created = await session.newSession();
          }
          sessions.set(sessionId, session);
          send({
            id,
            result: {
              sessionId,
              nativeSessionId: session.acpSessionId,
              agentInfo: session.agentInfo,
              capabilities: session.capabilities,
              configOptions: session.configOptions,
              initResult: init ?? null,
            },
          });
        } catch (error) {
          await session.close().catch(() => {});
          throw error;
        }
        return;
      }
      case "session.prompt": {
        const session = requireSession(params.sessionId);
        if (typeof params.text !== "string" || !params.text.trim()) throw acpError("EINVAL", "消息不能为空");
        if (session.currentTurnId) throw acpError("EBUSY", "当前会话正在执行一个回合");
        const turnId = params.turnId || randomUUID();
        session.currentTurnId = turnId;
        try {
          const result = await session.request(
            "session/prompt",
            {
              sessionId: session.acpSessionId,
              prompt: [{ type: "text", text: params.text }],
            },
            30 * 60 * 1000,
          );
          // Cancel any lingering permission prompts from this turn.
          for (const [requestId, perm] of session.permissions) {
            if (perm.turnId === turnId) {
              session.write({ jsonrpc: "2.0", id: perm.acpId, result: { outcome: { outcome: "cancelled" } } });
              session.permissions.delete(requestId);
            }
          }
          send({ id, result: { turnId, stopReason: result?.stopReason ?? null } });
        } catch (error) {
          send({ id, error: { code: error?.code || "EACP", message: error?.message || String(error) } });
        } finally {
          session.currentTurnId = null;
        }
        return;
      }
      case "session.cancel": {
        const session = requireSession(params.sessionId);
        if (!session.alive) throw acpError("EACP_DISCONNECTED", "会话已断开");
        try {
          session.notify("session/cancel", { sessionId: session.acpSessionId });
        } catch (error) {
          throw error;
        }
        send({ id, result: { ok: true } });
        return;
      }
      case "session.permissionReply": {
        const session = requireSession(params.sessionId);
        const perm = session.permissions.get(params.requestId);
        session.permissions.delete(params.requestId);
        if (!perm) throw acpError("ENOENT", "权限请求不存在或已结束");
        const optionId = typeof params.optionId === "string" && params.optionId ? params.optionId : null;
        session.write({
          jsonrpc: "2.0",
          id: perm.acpId,
          result: optionId
            ? { outcome: { outcome: "selected", optionId } }
            : { outcome: { outcome: "cancelled" } },
        });
        send({ id, result: { ok: true } });
        return;
      }
      case "session.setOption": {
        const session = requireSession(params.sessionId);
        const { configId, value } = params;
        if (typeof configId !== "string" || !configId) throw acpError("EINVAL", "缺少 configId");
        const payload = { sessionId: session.acpSessionId, configId, value };
        if (typeof value === "boolean") payload.type = "boolean";
        const result = await session.request("session/set_config_option", payload, 30000);
        if (result && Array.isArray(result.configOptions)) {
          session.configOptions = normalizeConfigOptions(result.configOptions);
        }
        send({ id, result: { configOptions: session.configOptions } });
        return;
      }
      case "session.close": {
        const session = requireSession(params.sessionId);
        sessions.delete(params.sessionId);
        await session.close().catch(() => {});
        send({ id, result: { ok: true } });
        return;
      }
      case "bye": {
        send({ id, result: { ok: true } });
        cleanupAndExit(0);
        return;
      }
      default:
        throw acpError("ENOTFOUND", `unknown method: ${method}`);
    }
  } catch (error) {
    fail(error, id);
  }
}

function cleanupAndExit(code) {
  for (const session of sessions.values()) {
    try {
      session.proc?.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
  sessions.clear();
  if (typeof process.exit === "function") process.exit(code);
}

function main() {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (typeof msg.method !== "string") return;
    handleRequest(msg).catch((error) => fail(error, msg.id));
  });
  rl.on("close", () => cleanupAndExit(0));
  process.on("SIGTERM", () => cleanupAndExit(0));
  process.on("SIGINT", () => cleanupAndExit(0));
  process.stdout.on("error", () => cleanupAndExit(0));
  log(`ready v${HOST_VERSION} node ${process.version}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
