#!/usr/bin/env node
// SmartRouter ACP adapter: exposes a SmartRouter conversation as an ordinary
// ACP agent harness for ACP Remote.
//
// ACP (stdio, newline-delimited JSON-RPC)  <->  SmartRouter gateway REST + WS
//
// One adapter process normally serves one ACP Remote conversation. The
// SmartRouter cf2. Key and defaults live in ~/.acp-remote/smartrouter/config.json
// (written with mode 0600 by the official SmartRouter plugin). The gateway
// connection uses ?client=mobile so the adapter does not displace the user's
// SmartRouter desktop client and works without a folder bound in SmartRouter.

import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { SmartRouterClient, SmartRouterError, frameErrorText, insecureAllowed, parseTicket } from "./client.mjs";

export const ADAPTER_VERSION = "0.1.0";
export const DEFAULT_CONFIG_PATH = join(homedir(), ".acp-remote", "smartrouter", "config.json");

const PROVIDERS = new Set(["claude", "codex", "agy"]);
const PERMISSION_MODES = [
  { value: "default", name: "默认（需要时询问）" },
  { value: "acceptEdits", name: "自动接受编辑" },
  { value: "plan", name: "计划模式" },
  { value: "bypassPermissions", name: "完全放行" },
];
const PERMISSION_MODE_VALUES = new Set(PERMISSION_MODES.map((mode) => mode.value));

export function textOf(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  if (typeof value === "object" && "text" in value) return textOf(value.text);
  if (typeof value === "object" && "content" in value) return textOf(value.content);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolResultOf(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  return { content: textOf(raw.content), isError: Boolean(raw.isError) };
}

function toolKind(name) {
  const value = String(name ?? "").toLowerCase();
  if (/bash|shell|exec|command|terminal/.test(value)) return "execute";
  if (/read|view|cat/.test(value)) return "read";
  if (/write|edit|patch|create/.test(value)) return "edit";
  if (/grep|glob|search|find/.test(value)) return "search";
  if (/fetch|web|http|browser/.test(value)) return "fetch";
  return "other";
}

function toolContent(text) {
  return text ? [{ type: "content", content: { type: "text", text } }] : [];
}

function historyUpdate(m, index) {
  if (!m || typeof m !== "object") return null;
  if (m.kind === "text") {
    const role = m.role === "user" ? "user" : "assistant";
    const text = textOf(role === "user" ? m.displayText ?? m.content : m.content);
    if (!text) return null;
    return {
      sessionUpdate: role === "user" ? "user_message_chunk" : "agent_message_chunk",
      content: { type: "text", text },
    };
  }
  if (m.kind === "thinking") {
    const text = textOf(m.content);
    return text ? { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } } : null;
  }
  if (m.kind === "tool_use") {
    const toolCallId = String(m.toolId ?? m.id ?? `tool-${index}`);
    const result = m.toolResult !== undefined ? toolResultOf(m.toolResult) : undefined;
    const update = {
      sessionUpdate: "tool_call",
      toolCallId,
      title: String(m.toolName ?? "工具"),
      kind: toolKind(m.toolName),
      status: result ? (result.isError ? "failed" : "completed") : "pending",
    };
    if (m.toolInput !== undefined) update.rawInput = m.toolInput;
    if (result) update.content = toolContent(result.content);
    return update;
  }
  if (m.kind === "tool_result") {
    const result = toolResultOf(m.toolResult ?? m) ?? { content: "", isError: Boolean(m.isError) };
    return {
      sessionUpdate: "tool_call_update",
      toolCallId: String(m.toolId ?? m.id ?? "tool"),
      status: result.isError ? "failed" : "completed",
      content: toolContent(result.content),
    };
  }
  if (m.kind === "error") {
    const text = textOf(m.content ?? m.error);
    return text
      ? { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n[错误] ${text}\n` } }
      : null;
  }
  return null;
}

export { historyUpdate };

function projectNameFromCwd(cwd) {
  let name = basename(String(cwd ?? "").trim()) || "acp-remote";
  name = name.replace(/[\0\r\n]/g, "").trim();
  if (!name || name === "." || name === "..") name = "acp-remote";
  return name.slice(0, 64);
}

function windowsFolder(value) {
  const text = String(value ?? "").trim();
  if (!text || text.length > 260) return undefined;
  return /^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/.test(text + "\\") ? text.replace(/[\\/]+$/, "") || text : undefined;
}

function providerOf(details) {
  const value = details && typeof details === "object" ? details.provider : undefined;
  return PROVIDERS.has(value) ? value : "claude";
}

function normalizeSelected(selected) {
  return {
    model: typeof selected?.model === "string" ? selected.model : undefined,
    effort: typeof selected?.effort === "string" ? selected.effort : undefined,
    permissionMode: PERMISSION_MODE_VALUES.has(selected?.permissionMode) ? selected.permissionMode : "default",
  };
}

export function buildConfigOptions(provider, modelsRaw, selectedInput) {
  const selected = normalizeSelected(selectedInput);
  const models = (Array.isArray(modelsRaw) ? modelsRaw : []).filter(
    (model) => model && typeof model === "object" && typeof model.value === "string",
  );
  const model = models.find((item) => item.value === selected.model) ?? models[0] ?? null;
  const effortValues = Array.isArray(model?.effort?.values)
    ? model.effort.values.filter((item) => item && typeof item.value === "string")
    : [];
  const effort =
    effortValues.find((item) => item.value === selected.effort)?.value ??
    effortValues.find((item) => item.value === model?.effort?.default)?.value ??
    effortValues[0]?.value;
  const configOptions = [];
  if (model) {
    configOptions.push({
      id: "model",
      name: "模型",
      category: "model",
      type: "select",
      currentValue: model.value,
      options: models.map((item) => ({
        value: item.value,
        name: typeof item.label === "string" && item.label ? item.label : item.value,
        ...(item.description ? { description: String(item.description) } : {}),
      })),
    });
  }
  if (effort) {
    configOptions.push({
      id: "effort",
      name: "推理强度",
      category: "thought_level",
      type: "select",
      currentValue: effort,
      options: effortValues.map((item) => ({ value: item.value, name: item.value })),
    });
  }
  configOptions.push({
    id: "permission_mode",
    name: "权限模式",
    category: "permission_mode",
    type: "select",
    currentValue: selected.permissionMode ?? "default",
    options: PERMISSION_MODES.map((mode) => ({ value: mode.value, name: mode.name })),
  });
  return {
    configOptions,
    selected: {
      ...(model ? { model: model.value } : {}),
      ...(effort ? { effort } : {}),
      permissionMode: selected.permissionMode ?? "default",
    },
  };
}

class AcpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function readConfigFile(path) {
  if (!existsSync(path)) return null;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new AcpError(-32000, `无法读取 SmartRouter 配置文件 ${path}：${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AcpError(-32000, `SmartRouter 配置文件格式无效：${path}`);
  }
  return parsed;
}

function writeConfigAtomic(path, config) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export class SmartRouterAcpAgent {
  constructor({ input = process.stdin, output = process.stdout, configPath = process.env.ACP_SMARTROUTER_CONFIG || DEFAULT_CONFIG_PATH, allowInsecure = insecureAllowed(), log } = {}) {
    this.input = input;
    this.output = output;
    this.configPath = configPath;
    this.allowInsecure = allowInsecure;
    this.log = log || ((line) => process.stderr.write(`[smartrouter-acp] ${line}\n`));
    this.client = null;
    this.clientKey = "";
    this.sessions = new Map();
    this.turns = new Map();
    this.pendingPermissions = new Map();
    this.pendingPromptResponses = new Map();
    this.nextClientRequestId = 1_000_000;
    this.queuedControlFrames = [];
    this.running = false;
  }

  start() {
    this.running = true;
    const rl = createInterface({ input: this.input, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        this.send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      void this.handleMessage(msg).catch((error) => {
        this.log(`message handling failed: ${error?.stack || error}`);
      });
    });
    rl.on("close", () => this.dispose());
  }

  dispose() {
    this.running = false;
    for (const turn of [...this.turns.values()]) this.finishTurn(turn, "cancelled", { abort: true });
    if (this.client) {
      this.client.close();
      this.client = null;
    }
  }

  send(message) {
    try {
      this.output.write(JSON.stringify(message) + "\n");
    } catch {
      /* parent is gone */
    }
  }

  sendResult(id, result) {
    this.send({ jsonrpc: "2.0", id, result });
  }

  sendError(id, code, message) {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  emitUpdate(sessionId, update) {
    if (!update) return;
    this.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
  }

  loadConfig() {
    const config = readConfigFile(this.configPath);
    if (!config) {
      throw new AcpError(
        -32000,
        "尚未配置 SmartRouter Key：请在 ACP Remote 的「设置 → 插件 → SmartRouter」中粘贴 Key 并保存",
      );
    }
    if (typeof config.ticket !== "string" || !config.ticket.trim()) {
      throw new AcpError(-32000, "SmartRouter Key 尚未保存，请在 ACP Remote 的 SmartRouter 插件面板中配置");
    }
    return config;
  }

  ensureClient(config = this.loadConfig()) {
    const ticket = parseTicket(config.ticket, { allowInsecure: this.allowInsecure });
    const key = ticket.origin + "|" + ticket.secret;
    if (this.client && this.clientKey === key) return this.client;
    if (this.client) {
      this.client.close();
      this.client = null;
    }
    const client = new SmartRouterClient(ticket, { allowInsecure: this.allowInsecure });
    this.client = client;
    this.clientKey = key;
    client.on("frame", (frame) => this.onFrame(frame));
    client.on("ready", () => this.onClientReady(client));
    client.on("fatal", (error) => this.onClientFatal(error));
    client.connect();
    return client;
  }

  onClientReady(client) {
    if (this.client !== client) return;
    const queued = this.queuedControlFrames.splice(0);
    for (const frame of queued) client.sendFrame(frame);
    for (const turn of this.turns.values()) {
      if (turn.terminal) continue;
      if (!turn.acked) {
        client.sendFrame(turn.frame);
      }
      const alreadyQueued = queued.some(
        (frame) => frame.type === "chat.abort" && frame.sessionId === turn.sessionId,
      );
      if (turn.abortRequested && !alreadyQueued) {
        client.sendFrame({ type: "chat.abort", sessionId: turn.sessionId });
      }
    }
  }

  onClientFatal(error) {
    for (const turn of [...this.turns.values()]) {
      this.failTurn(turn, error?.message || "SmartRouter 连接已终止");
    }
  }

  sendControlFrame(frame) {
    if (!this.client || !this.client.sendFrame(frame)) {
      this.queuedControlFrames.push(frame);
      return false;
    }
    return true;
  }

  async handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;
    if (method === undefined) {
      if (isRequest) this.handleClientResponse(msg);
      return;
    }
    if (!isRequest) {
      if (method === "session/cancel") this.cancelSession(params);
      return;
    }
    try {
      let result;
      switch (method) {
        case "initialize":
          result = this.initialize();
          break;
        case "session/new":
          result = await this.newSession(params);
          break;
        case "session/resume":
          result = await this.resumeSession(params, { replay: false });
          break;
        case "session/load":
          result = await this.resumeSession(params, { replay: true });
          break;
        case "session/set_config_option":
          result = this.setConfigOption(params);
          break;
        case "session/close":
          result = this.closeSession(params);
          break;
        case "session/prompt":
          // Doesn't resolve until the SmartRouter turn completes; answer separately.
          this.prompt(id, params);
          return;
        default:
          this.sendError(id, -32601, `Method not found: ${method}`);
          return;
      }
      this.sendResult(id, result);
    } catch (error) {
      const code = Number.isInteger(error?.code) ? error.code : -32000;
      this.sendError(id, code, error?.message ? String(error.message) : String(error));
    }
  }

  initialize() {
    return {
      protocolVersion: 1,
      agentInfo: { name: "smartrouter-acp", title: "SmartRouter", version: ADAPTER_VERSION },
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
        mcpCapabilities: { http: false, sse: false },
        sessionCapabilities: { resume: {}, close: {} },
      },
      authMethods: [],
    };
  }

  async loadModels(client, provider) {
    try {
      return await client.models(provider);
    } catch (error) {
      this.log(`fetching models failed for ${provider}: ${error?.message || error}`);
      return [];
    }
  }

  makeSessionState(sessionId, provider, cwd, models, selected = {}) {
    const built = buildConfigOptions(provider, models, selected);
    return {
      sessionId,
      provider,
      cwd,
      models,
      configOptions: built.configOptions,
      selected: built.selected,
      turn: null,
      closed: false,
    };
  }

  async resolveProject(client, config, cwd) {
    const projects = await client.projects();
    if (typeof config.projectId === "string" && config.projectId.trim()) {
      const wanted = config.projectId.trim();
      const project = projects.find((p) => p && p.projectId === wanted);
      if (!project) {
        throw new AcpError(-32000, `SmartRouter 项目不存在或不属于这把 Key：${wanted}`);
      }
      return project;
    }
    const name = projectNameFromCwd(cwd);
    const existing = projects.find((p) => p && (p.displayName === name || p.name === name));
    if (existing) return existing;
    const folder = typeof config.folder === "string" && config.folder.trim()
      ? config.folder.trim()
      : windowsFolder(cwd);
    const created = await client.createProject(name, folder);
    if (!created || typeof created.projectId !== "string") {
      throw new AcpError(-32000, "SmartRouter 创建项目失败：网关没有返回项目 ID");
    }
    return created;
  }

  async ensureProviderAllowed(client, provider) {
    const me = await client.me();
    if (Array.isArray(me?.providers) && !me.providers.includes(provider)) {
      const label = provider === "codex" ? "Codex" : provider === "agy" ? "Antigravity" : "Claude";
      throw new AcpError(-32000, `这把 SmartRouter Key 没有开通 ${label}`);
    }
    return me;
  }

  async newSession(params) {
    if (!params || typeof params.cwd !== "string" || !params.cwd) {
      throw new AcpError(-32602, "session/new 需要 cwd");
    }
    const config = this.loadConfig();
    const client = this.ensureClient(config);
    let sessionId;
    let provider;
    let cwd = params.cwd;
    let models;
    let selected = {};
    let details = null;

    const attach = typeof config.attachSessionId === "string" ? config.attachSessionId.trim() : "";
    if (attach) {
      try {
        details = await client.session(attach);
      } catch (error) {
        throw new AcpError(-32000, `无法接入已有 SmartRouter 会话 ${attach}：${error?.message || error}`);
      }
      sessionId = attach;
      provider = providerOf(details);
      models = await this.loadModels(client, provider);
      // Consume the one-shot attach request so later conversations create new sessions.
      try {
        const latest = readConfigFile(this.configPath) || config;
        delete latest.attachSessionId;
        writeConfigAtomic(this.configPath, latest);
      } catch (error) {
        this.log(`clearing attachSessionId failed: ${error?.message || error}`);
      }
    } else {
      await this.ensureProviderAllowed(client, PROVIDERS.has(config.provider) ? config.provider : "claude");
      const project = await this.resolveProject(client, config, cwd);
      provider = PROVIDERS.has(config.provider) ? config.provider : "claude";
      const created = await client.createSession(project.projectId, provider);
      if (!created || typeof created.sessionId !== "string" || !created.sessionId) {
        throw new AcpError(-32000, "SmartRouter 创建会话失败：网关没有返回 sessionId");
      }
      sessionId = created.sessionId;
      if (PROVIDERS.has(created.provider)) provider = created.provider;
      models = await this.loadModels(client, provider);
    }

    const state = this.makeSessionState(sessionId, provider, cwd, models, selected);
    this.sessions.set(sessionId, state);
    client.watch(sessionId);
    return { sessionId, configOptions: state.configOptions };
  }

  async resumeSession(params, { replay }) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : "";
    if (!sessionId) throw new AcpError(-32602, "缺少 sessionId");
    const config = this.loadConfig();
    const client = this.ensureClient(config);
    let details;
    try {
      details = await client.session(sessionId);
    } catch (error) {
      throw new AcpError(-32000, `无法恢复 SmartRouter 会话 ${sessionId}：${error?.message || error}`);
    }
    const provider = providerOf(details);
    const models = await this.loadModels(client, provider);
    const cwd = typeof params.cwd === "string" && params.cwd ? params.cwd : this.sessions.get(sessionId)?.cwd || "";
    if (replay) {
      const messages = await this.loadHistory(client, sessionId);
      messages.forEach((message, index) => {
        const update = historyUpdate(message, index);
        if (update) this.emitUpdate(sessionId, update);
      });
    }
    const existing = this.sessions.get(sessionId);
    const state = this.makeSessionState(sessionId, provider, cwd, models, existing?.selected || {});
    this.sessions.set(sessionId, state);
    client.watch(sessionId);
    return { configOptions: state.configOptions };
  }

  async loadHistory(client, sessionId, { maxPages = 5, pageSize = 500 } = {}) {
    const pages = [];
    for (let page = 0; page < maxPages; page += 1) {
      const data = await client.messages(sessionId, { limit: pageSize, offset: page * pageSize });
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      pages.push(messages);
      if (!data?.hasMore || messages.length === 0) break;
    }
    return pages.reverse().flat();
  }

  setConfigOption(params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : "";
    const configId = params && typeof params.configId === "string" ? params.configId : "";
    const value = params?.value;
    const state = this.sessions.get(sessionId);
    if (!state) throw new AcpError(-32000, "会话不存在");
    if (typeof value !== "string") throw new AcpError(-32602, "配置值必须是字符串");
    if (configId === "model") state.selected = { ...state.selected, model: value };
    else if (configId === "effort") state.selected = { ...state.selected, effort: value };
    else if (configId === "permission_mode") {
      if (!PERMISSION_MODE_VALUES.has(value)) throw new AcpError(-32602, `未知的权限模式：${value}`);
      state.selected = { ...state.selected, permissionMode: value };
    } else {
      throw new AcpError(-32602, `未知的配置项：${configId}`);
    }
    const built = buildConfigOptions(state.provider, state.models, state.selected);
    state.configOptions = built.configOptions;
    state.selected = built.selected;
    return { configOptions: state.configOptions };
  }

  closeSession(params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : "";
    const state = this.sessions.get(sessionId);
    if (state?.turn) this.finishTurn(state.turn, "cancelled", { abort: true });
    this.sessions.delete(sessionId);
    if (this.client) this.client.unwatch(sessionId);
    return {};
  }

  cancelSession(params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : "";
    const state = this.sessions.get(sessionId);
    const turn = state?.turn;
    if (!turn || turn.terminal) return;
    turn.abortRequested = true;
    if (!this.sendControlFrame({ type: "chat.abort", sessionId })) {
      /* onClientReady re-sends the abort */
    }
    clearTimeout(turn.abortTimer);
    turn.abortTimer = setTimeout(() => {
      if (!turn.terminal) this.finishTurn(turn, "cancelled");
    }, 30_000);
    turn.abortTimer.unref?.();
  }

  prompt(id, params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : "";
    const state = this.sessions.get(sessionId);
    if (!state) {
      this.sendError(id, -32000, "会话不存在，请先新建或恢复会话");
      return;
    }
    if (state.turn) {
      this.sendError(id, -32000, "这个会话仍在运行上一个回合");
      return;
    }
    const parts = Array.isArray(params?.prompt) ? params.prompt : [];
    const text = parts
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        if (part.type === "text") return typeof part.text === "string" ? part.text : "";
        return textOf(part);
      })
      .join("\n")
      .trim();
    if (!text) {
      this.sendError(id, -32602, "消息不能为空");
      return;
    }
    let client;
    try {
      client = this.ensureClient();
    } catch (error) {
      this.sendError(id, -32000, error?.message || String(error));
      return;
    }
    const options = {};
    if (state.selected.model) options.model = state.selected.model;
    if (state.selected.effort) options.effort = state.selected.effort;
    if (state.selected.permissionMode) options.permissionMode = state.selected.permissionMode;
    const turn = {
      sessionId,
      acpId: id,
      clientMessageId: randomUUID(),
      content: text,
      options,
      frame: null,
      acked: false,
      dispatched: false,
      terminal: false,
      abortRequested: false,
      abortTimer: null,
      streamed: "",
      permissions: new Map(),
    };
    turn.frame = { type: "chat.send", sessionId, content: text, options, clientMessageId: turn.clientMessageId };
    state.turn = turn;
    this.turns.set(turn.clientMessageId, turn);
    client
      .waitReady(15_000)
      .then(() => {
        if (turn.terminal) return;
        client.watch(sessionId);
        if (!client.sendFrame(turn.frame)) {
          // onClientReady resends unacknowledged prompts
          this.sendControlFrame({ type: "chat.subscribe", sessions: [{ sessionId, lastSeq: client.watched.get(sessionId) || 0 }] });
        }
      })
      .catch((error) => {
        if (!turn.terminal) this.failTurn(turn, error?.message || "无法连接 SmartRouter 网关");
      });
  }

  finishTurn(turn, stopReason, { abort = false } = {}) {
    if (!turn || turn.terminal) return;
    turn.terminal = true;
    clearTimeout(turn.abortTimer);
    this.turns.delete(turn.clientMessageId);
    const state = this.sessions.get(turn.sessionId);
    if (state?.turn === turn) state.turn = null;
    if (abort && this.client) this.sendControlFrame({ type: "chat.abort", sessionId: turn.sessionId });
    this.cancelPendingPermissions(turn, abort);
    this.sendResult(turn.acpId, { stopReason });
  }

  failTurn(turn, message) {
    if (!turn || turn.terminal) return;
    turn.terminal = true;
    clearTimeout(turn.abortTimer);
    this.turns.delete(turn.clientMessageId);
    const state = this.sessions.get(turn.sessionId);
    if (state?.turn === turn) state.turn = null;
    this.cancelPendingPermissions(turn, true);
    this.sendError(turn.acpId, -32000, message);
  }

  cancelPendingPermissions(turn, notifyServer) {
    if (!turn || !turn.permissions) return;
    for (const [requestId, entry] of [...this.pendingPermissions.entries()]) {
      if (entry.turn !== turn) continue;
      this.pendingPermissions.delete(requestId);
      turn.permissions.delete(requestId);
      this.send({ jsonrpc: "2.0", id: entry.acpId, result: { outcome: { outcome: "cancelled" } } });
      if (notifyServer) {
        this.sendControlFrame({ type: "chat.permission-response", requestId, allow: false, message: "已取消" });
      }
    }
  }

  turnFor(sessionId) {
    const state = this.sessions.get(sessionId);
    return state?.turn && !state.turn.terminal ? state.turn : null;
  }

  onFrame(frame) {
    if (!frame || typeof frame !== "object") return;
    const kind = typeof frame.kind === "string" ? frame.kind : "";
    const sessionId = typeof frame.sessionId === "string" ? frame.sessionId : "";
    const turn = sessionId ? this.turnFor(sessionId) : null;

    if (kind === "chat_subscribed" && Array.isArray(frame.pendingPermissions)) {
      for (const item of frame.pendingPermissions) {
        if (item && typeof item.requestId === "string" && turn) this.requestPermission(turn, item);
      }
    }
    if (!turn) return;

    if (kind === "cf_queued" || kind === "cf_dispatched" || kind === "cf_duplicate") {
      if (typeof frame.clientMessageId === "string" && frame.clientMessageId !== turn.clientMessageId) return;
      if (kind === "cf_dispatched") {
        turn.dispatched = true;
        turn.streamed = "";
      }
      turn.acked = true;
      return;
    }
    if (kind === "protocol_error") {
      const matches = typeof frame.clientMessageId === "string"
        ? frame.clientMessageId === turn.clientMessageId
        : !frame.code || !["NO_SUCH_TASK"].includes(frame.code);
      if (!matches) return;
      this.failTurn(turn, frameErrorText(frame));
      return;
    }
    if (kind === "cf_canceled") {
      if (typeof frame.clientMessageId === "string" && frame.clientMessageId !== turn.clientMessageId) return;
      this.finishTurn(turn, "cancelled");
      return;
    }
    if (kind === "chat_subscribed") {
      if (turn.dispatched && !frame.isProcessing) {
        // Reconnected after the turn finished: replay may have been missed.
        this.finishTurn(turn, turn.abortRequested ? "cancelled" : "end_turn");
      }
      return;
    }
    if (kind === "stream_delta") {
      const text = textOf(frame.content);
      if (text) {
        turn.streamed += text;
        this.emitUpdate(turn.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
      }
      return;
    }
    if (kind === "text") {
      if (frame.role === "user") return;
      const text = textOf(frame.content);
      if (text) {
        let delta = "";
        if (!turn.streamed) delta = text;
        else if (text === turn.streamed) delta = "";
        else if (text.startsWith(turn.streamed)) delta = text.slice(turn.streamed.length);
        else delta = text;
        if (delta) {
          this.emitUpdate(turn.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: delta } });
        }
      }
      turn.streamed = "";
      return;
    }
    if (kind === "thinking") {
      const text = textOf(frame.content);
      if (text) this.emitUpdate(turn.sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
      return;
    }
    if (kind === "tool_use") {
      turn.streamed = "";
      const toolCallId = String(frame.toolId ?? frame.id ?? frame.toolName ?? "tool");
      const result = frame.toolResult !== undefined ? toolResultOf(frame.toolResult) : undefined;
      const update = {
        sessionUpdate: "tool_call",
        toolCallId,
        title: String(frame.toolName ?? "工具"),
        kind: toolKind(frame.toolName),
        status: result ? (result.isError ? "failed" : "completed") : "in_progress",
      };
      if (frame.toolInput !== undefined) update.rawInput = frame.toolInput;
      if (result) update.content = toolContent(result.content);
      this.emitUpdate(turn.sessionId, update);
      return;
    }
    if (kind === "tool_result") {
      const result = toolResultOf(frame.toolResult ?? frame) ?? { content: "", isError: false };
      this.emitUpdate(turn.sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: String(frame.toolId ?? frame.id ?? "tool"),
        status: result.isError ? "failed" : "completed",
        content: toolContent(result.content),
      });
      return;
    }
    if (kind === "permission_request") {
      const requestId = typeof frame.requestId === "string" ? frame.requestId : "";
      if (requestId) this.requestPermission(turn, frame);
      return;
    }
    if (kind === "permission_resolved" || kind === "permission_cancelled") {
      const requestId = typeof frame.requestId === "string" ? frame.requestId : "";
      const entry = requestId ? this.pendingPermissions.get(requestId) : null;
      if (entry && entry.turn === turn) {
        this.pendingPermissions.delete(requestId);
        turn.permissions.delete(requestId);
        this.send({ jsonrpc: "2.0", id: entry.acpId, result: { outcome: { outcome: "cancelled" } } });
      }
      return;
    }
    if (kind === "complete") {
      const stopReason = frame.aborted || turn.abortRequested ? "cancelled" : "end_turn";
      this.finishTurn(turn, stopReason);
      return;
    }
    if (kind === "error") {
      const text = textOf(frame.content ?? frame.error);
      if (text) this.emitUpdate(turn.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n[SmartRouter 错误] ${text}\n` } });
      return;
    }
  }

  requestPermission(turn, frame) {
    const requestId = typeof frame.requestId === "string" ? frame.requestId : "";
    if (!requestId || this.pendingPermissions.has(requestId)) return;
    const acpId = this.nextClientRequestId++;
    this.pendingPermissions.set(requestId, { turn, acpId });
    turn.permissions.set(requestId, { acpId });
    this.send({
      jsonrpc: "2.0",
      id: acpId,
      method: "session/request_permission",
      params: {
        sessionId: turn.sessionId,
        toolCall: {
          toolCallId: requestId,
          title: typeof frame.toolName === "string" && frame.toolName ? frame.toolName : "SmartRouter 权限请求",
          kind: "other",
          status: "pending",
          rawInput: frame.input ?? frame.rawInput ?? null,
        },
        options: [
          { optionId: "allow", name: "允许", kind: "allow_once" },
          { optionId: "reject", name: "拒绝", kind: "reject_once" },
        ],
      },
    });
  }

  handleClientResponse(msg) {
    const id = msg.id;
    const entry = [...this.pendingPermissions.entries()].find(([, value]) => value.acpId === id);
    if (!entry) return;
    const [requestId, value] = entry;
    this.pendingPermissions.delete(requestId);
    value.turn.permissions.delete(requestId);
    let allow = false;
    let message = "用户拒绝了授权";
    if (msg.error) {
      message = "权限请求失败";
    } else {
      const outcome = msg.result?.outcome;
      if (outcome?.outcome === "selected" && typeof outcome.optionId === "string") {
        allow = outcome.optionId === "allow";
        if (allow) message = "";
      } else {
        message = "用户取消了授权";
      }
    }
    const frame = { type: "chat.permission-response", requestId, allow };
    if (!allow && message) frame.message = message;
    this.sendControlFrame(frame);
  }
}

async function main() {
  if (process.argv.includes("--version") || process.argv.includes("-V")) {
    process.stdout.write(`${ADAPTER_VERSION}\n`);
    return;
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write("SmartRouter ACP adapter\n\nReads configuration from ~/.acp-remote/smartrouter/config.json (or ACP_SMARTROUTER_CONFIG).\n");
    return;
  }
  const agent = new SmartRouterAcpAgent({});
  agent.start();
  const shutdown = () => {
    agent.dispose();
    process.exit(0);
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

const isDirectRun = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`[smartrouter-acp] fatal: ${error?.stack || error}\n`);
    process.exitCode = 1;
  });
}
