// Application state + vertical flow: connect to a remote server over SSH, list
// its harnesses, create a conversation backed by a local workspace mirrored to
// the server, stream ACP events, and write workspace changes back.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { EventEmitter } from "node:events";
import { HostAgent, ensureHostScript } from "./host-client.mjs";
import { listSshAliases, probeServer, profileLabel, publicProfile } from "./ssh.mjs";
import { pullWorkspace, pushWorkspace } from "./sync.mjs";
import { handleBridgeRpc } from "./bridge-a.mjs";

const STATUS_LABELS = {
  idle: "就绪",
};

function nowIso() {
  return new Date().toISOString();
}

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

/** Drop bogus version strings (e.g. a `--version` error line) saved by older hosts. */
function cleanHarnessLabel(label) {
  if (typeof label !== "string") return label;
  if (/·\s*(error:|WARNING:|unexpected argument)/i.test(label)) return label.split(" · ")[0].trim();
  return label;
}

function normalizeFilesSide(value) {
  return value === "B" ? "B" : "A";
}

function normalizeEnvAllow(value) {
  return value === "A" || value === "B" ? value : "AB";
}

function envIncludes(conv, side) {
  const env = normalizeEnvAllow(conv.envAllow);
  return env === "AB" || env === side;
}

/** Mirroring is only needed while the single workspace is on A and B may run commands. */
function usesWorkspaceSync(conv) {
  return normalizeFilesSide(conv.filesSide) === "A" && envIncludes(conv, "B");
}

function sessionCreateParams(conv, extra = {}) {
  const files = normalizeFilesSide(conv.filesSide);
  const env = normalizeEnvAllow(conv.envAllow);
  return {
    harnessId: conv.harnessId,
    cwd: conv.workspaceRemote,
    envAllow: env,
    clientBridge: files === "A" && env !== "B",
    ...extra,
  };
}

function normalizeToolStatus(raw) {
  switch (raw) {
    case "pending":
    case "in_progress":
    case "completed":
      return raw;
    case "failed":
    case "error":
    case "cancelled":
      return "failed";
    default:
      return "pending";
  }
}

function toolSummary(content) {
  if (!content) return null;
  if (typeof content === "string") return content.trim() || null;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const nested = item.content ?? item;
      if (typeof nested === "string") {
        parts.push(nested);
      } else if (nested && typeof nested === "object") {
        if (typeof nested.text === "string") parts.push(nested.text);
        else if (nested.type === "terminal" && typeof nested.terminalId === "string") {
          parts.push(`终端 ${nested.terminalId}`);
        }
      }
    }
    const text = parts.join("\n").trim();
    return text || null;
  }
  return null;
}

/** Friendlier labels for the MCP tools that run on the desktop computer A. */
function prettyToolTitle(title) {
  if (typeof title !== "string") return title;
  if (/a_shell\b/.test(title)) return "在电脑 A 上执行命令";
  if (/a_read_file\b/.test(title)) return "读取电脑 A 上的文件";
  if (/a_write_file\b/.test(title)) return "写入电脑 A 上的文件";
  if (/a_list_dir\b/.test(title)) return "列出电脑 A 上的目录";
  return title;
}

export class Controller extends EventEmitter {
  constructor({ statePath, hostScriptPath }) {
    super();
    this.statePath = statePath;
    this.hostScriptPath = hostScriptPath;
    this.state = { version: 1, profiles: [], activeProfileId: null, conversations: [] };
    this.connections = new Map(); // profileId -> runtime connection
    this.runtime = new Map(); // conversationId -> { hostSessionId, turnId, running }
    this.saveTimer = null;
    this.emitTimer = null;
    this.broadcastQueued = false;
    this.loaded = false;
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  load() {
    try {
      if (existsSync(this.statePath)) {
        const parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
        this.state = {
          version: 1,
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
          activeProfileId: parsed.activeProfileId ?? null,
          conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        };
      }
    } catch (error) {
      this.state = { version: 1, profiles: [], activeProfileId: null, conversations: [] };
      this.lastLoadError = errorMessage(error);
    }
    // Anything that was mid-flight when the previous process exited is not
    // running anymore.
    for (const conv of this.state.conversations) {
      conv.harnessLabel = cleanHarnessLabel(conv.harnessLabel);
      conv.filesSide = normalizeFilesSide(conv.filesSide);
      conv.envAllow = normalizeEnvAllow(conv.envAllow);
      if (["running", "starting", "syncing", "syncing-back"].includes(conv.status) || conv.status === "disconnected") {
        conv.status = "disconnected";
        conv.statusText = null;
        conv.cancelling = false;
      }
      conv.pendingPermission = null;
    }
    this.loaded = true;
    this.emitState();
  }

  saveNow() {
    if (!this.loaded) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      renameSync(tmp, this.statePath);
    } catch {
      /* persistence failures must not break the session */
    }
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 250);
    this.saveTimer.unref?.();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow();
  }

  // -------------------------------------------------------------------------
  // Public snapshot
  // -------------------------------------------------------------------------

  connectionSnapshot(profileId) {
    if (!profileId) {
      return { status: "offline", profileId: null, label: null, error: null, info: null, probe: null };
    }
    const rt = this.connections.get(profileId);
    const profile = this.state.profiles.find((p) => p.id === profileId);
    return {
      status: rt?.status || "offline",
      profileId,
      label: rt?.profile ? profileLabel(rt.profile) : profile ? profile.name || profileLabel(profile) : null,
      error: rt?.error || null,
      info: rt?.info ? publicHostInfo(rt.info) : null,
      probe: rt?.probe
        ? { nodeVersion: rt.probe.nodeVersion, rsync: Boolean(rt.probe.rsync), tar: Boolean(rt.probe.tar), uname: rt.probe.uname }
        : null,
    };
  }

  getSnapshot() {
    const activeProfileId = this.state.activeProfileId;
    return {
      profiles: this.state.profiles.map(publicProfile),
      activeProfileId,
      connection: this.connectionSnapshot(activeProfileId),
      conversations: this.state.conversations.map((conv) => this.publicConversation(conv)),
      sshAliases: listSshAliases(),
      loadError: this.lastLoadError || null,
    };
  }

  publicConversation(conv) {
    const rt = this.runtime.get(conv.id);
    return {
      ...conv,
      hostSessionActive: Boolean(rt?.hostSessionId),
      running: Boolean(rt?.running),
    };
  }

  emitState() {
    const snapshot = this.getSnapshot();
    // Throttle streaming updates so token chunks do not flood IPC.
    if (this.emitTimer) {
      this.broadcastQueued = true;
      return;
    }
    this.emit("state", snapshot);
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.broadcastQueued) {
        this.broadcastQueued = false;
        this.emit("state", this.getSnapshot());
      }
    }, 40);
    this.emitTimer.unref?.();
  }

  // -------------------------------------------------------------------------
  // Connection
  // -------------------------------------------------------------------------

  async connectProfile(input) {
    const profile = publicProfile(input);
    profile.mode = input.mode === "manual" ? "manual" : "alias";
    if (profile.mode === "alias" && !profile.alias) return { ok: false, error: "请选择 SSH 别名" };
    if (profile.mode === "manual" && !profile.host) return { ok: false, error: "请填写服务器地址" };
    profile.id = input.id || randomUUID();
    profile.name = input.name || profileLabel(profile);

    // Stop any existing agent to keep one active server connection. Old
    // agents' exit events are ignored by identity, but their remote sessions
    // die with them, so mark those conversations disconnected up front.
    for (const [id, rt] of this.connections) {
      const oldAgent = rt.agent;
      if (rt.agent) {
        try {
          rt.agent.stop();
        } catch {
          /* ignore */
        }
      }
      if (id !== profile.id) {
        this.markProfileDisconnected(id);
        this.connections.delete(id);
      } else if (oldAgent) {
        this.markProfileDisconnected(id);
      }
    }

    let entry = this.state.profiles.find((p) => p.id === profile.id);
    if (!entry) {
      entry = profile;
      this.state.profiles.push(entry);
    } else {
      Object.assign(entry, profile);
    }
    this.state.activeProfileId = profile.id;
    const rt = { status: "connecting", error: null, agent: null, info: null, probe: null, profile: entry };
    this.connections.set(profile.id, rt);
    this.save();
    this.emitState();

    try {
      const probe = await probeServer(entry);
      if (!probe.ok) throw new Error(probe.error || "SSH 连接失败");
      rt.probe = probe;

      const hostScript = readFileSync(this.hostScriptPath, "utf8");
      await ensureHostScript(entry, hostScript);

      const agent = new HostAgent(entry, probe.nodePath);
      rt.agent = agent;
      agent.on("notification", (msg) => this.onHostNotification(entry.id, msg));
      agent.on("rpc", (msg) => this.onHostRpc(agent, entry.id, msg));
      agent.on("exit", (info) => this.onAgentExit(entry.id, info, agent));
      agent.start();
      const info = await agent.hello();
      rt.info = info;
      rt.status = "online";
      rt.error = null;
      this.save();
      this.emitState();
      return { ok: true, info: publicHostInfo(info) };
    } catch (error) {
      const message = errorMessage(error);
      rt.status = "error";
      rt.error = message;
      if (rt.agent) {
        try {
          rt.agent.stop();
        } catch {
          /* ignore */
        }
        rt.agent = null;
      }
      this.save();
      this.emitState();
      return { ok: false, error: message };
    }
  }

  async refreshHarnesses() {
    const active = this.activeConnection();
    if (!active || active.status !== "online") return { ok: false, error: "尚未连接服务器" };
    try {
      const result = await active.agent.request("harness.list", {}, 20000);
      active.info = { ...active.info, harnesses: result.harnesses, warnings: result.warnings || [] };
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  activeConnection() {
    const id = this.state.activeProfileId;
    const rt = id ? this.connections.get(id) : null;
    return rt && rt.status === "online" ? rt : null;
  }

  connectionFor(profileId) {
    return this.connections.get(profileId) || null;
  }

  async disconnect() {
    const id = this.state.activeProfileId;
    const rt = id ? this.connections.get(id) : null;
    if (rt?.agent) {
      try {
        await rt.agent.request("bye", {}, 3000).catch(() => {});
      } catch {
        /* ignore */
      }
      try {
        rt.agent.stop();
      } catch {
        /* ignore */
      }
    }
    if (rt) {
      rt.status = "offline";
      rt.agent = null;
      rt.error = null;
    }
    for (const conv of this.state.conversations) {
      const running = this.runtime.get(conv.id);
      if (running) {
        this.runtime.delete(conv.id);
        if (conv.profileId === id) {
          conv.status = "disconnected";
          conv.statusText = null;
          conv.cancelling = false;
          conv.pendingPermission = null;
        }
      }
    }
    this.save();
    this.emitState();
    return { ok: true };
  }

  markProfileDisconnected(profileId) {
    for (const conv of this.state.conversations) {
      if (conv.profileId !== profileId) continue;
      const state = this.runtime.get(conv.id);
      if (state) {
        this.runtime.delete(conv.id);
        if (conv.status !== "error") conv.status = "disconnected";
        conv.statusText = null;
      }
      conv.cancelling = false;
      conv.pendingPermission = null;
      if (conv.status === "running") {
        conv.status = "disconnected";
        conv.statusText = null;
      }
    }
  }

  onAgentExit(profileId, { error }, agent) {
    const rt = this.connections.get(profileId);
    if (!rt) return;
    if (agent && rt.agent !== agent) return;
    rt.status = "offline";
    rt.error = errorMessage(error);
    rt.agent = null;
    this.markProfileDisconnected(profileId);
    this.save();
    this.emitState();
  }

  // -------------------------------------------------------------------------
  // Conversations
  // -------------------------------------------------------------------------

  findConversation(id) {
    return this.state.conversations.find((conv) => conv.id === id) || null;
  }

  async createConversation({ harnessId, localWorkspace, remoteWorkspace, filesSide, envAllow, title }) {
    const rt = this.activeConnection();
    if (!rt) return { ok: false, error: "尚未连接服务器，请先连接服务器 B" };
    const harness = (rt.info.harnesses || []).find((h) => h.id === harnessId);
    if (!harness) return { ok: false, error: "选择的 Harness 实例不存在" };
    if (!harness.available) return { ok: false, error: `Harness 不可用: ${harness.error || harness.name}` };
    const files = normalizeFilesSide(filesSide);
    const env = normalizeEnvAllow(envAllow);
    if (files === "B" && env !== "B") {
      return { ok: false, error: "工作区文件在服务器 B 时，目前只支持“仅 B 环境”" };
    }
    if (env === "A" && !harness.supportsOnlyA) {
      return {
        ok: false,
        error: `该 Harness（${harness.name}）无法隐藏服务器 B 的原生工具，不支持“仅 A 环境”`,
      };
    }
    let localDir = "";
    if (files === "A") {
      if (typeof localWorkspace !== "string" || !localWorkspace.trim()) return { ok: false, error: "请选择本地工作区目录" };
      localDir = localWorkspace.trim();
      if (!existsSync(localDir)) return { ok: false, error: `本地工作区不存在: ${localDir}` };
    }

    const id = randomUUID();
    let remoteDir = `${rt.info.home || "~"}/.acp-remote/workspaces/${id}`;
    if (files === "B" && typeof remoteWorkspace === "string" && remoteWorkspace.trim()) {
      remoteDir = remoteWorkspace.trim();
      if (!remoteDir.startsWith("/")) {
        return { ok: false, error: "服务器 B 上的工作区路径必须是绝对路径（以 / 开头）" };
      }
    }
    const sync = files === "A" && (env === "B" || env === "AB");
    const conv = {
      id,
      title: (title && title.trim()) || (localDir ? basename(localDir) : basename(remoteDir)) || "新会话",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      profileId: rt.profile.id,
      hostName: rt.info.hostname || rt.profile.name,
      harnessId,
      harnessKind: harness.kind,
      harnessLabel: `${harness.name}${harness.version ? ` · ${harness.version}` : ""}`,
      filesSide: files,
      envAllow: env,
      workspaceLocal: localDir,
      workspaceRemote: remoteDir,
      nativeSessionId: null,
      agentInfo: null,
      configOptions: [],
      usage: null,
      currentModeId: null,
      pendingPermission: null,
      status: sync ? "syncing" : "starting",
      statusText: sync ? "正在把工作区同步到服务器…" : "正在启动 Harness…",
      error: null,
      lastSyncedAt: null,
      messages: [],
    };
    this.state.conversations.unshift(conv);
    this.emitState();
    this.save();

    try {
      if (sync) await pushWorkspace(rt.profile, { localDir, remoteDir, remoteTools: rt.probe });
      conv.status = "starting";
      conv.statusText = "正在启动 Harness…";
      conv.updatedAt = nowIso();
      this.emitState();
      const result = await rt.agent.request("session.create", sessionCreateParams(conv), 120000);
      conv.nativeSessionId = result.nativeSessionId || null;
      conv.agentInfo = result.agentInfo || null;
      conv.configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
      conv.status = "idle";
      conv.statusText = null;
      conv.updatedAt = nowIso();
      this.runtime.set(id, {
        hostSessionId: result.sessionId,
        turnId: null,
        running: false,
        bridgeId: result.bridge?.id || null,
      });
      this.save();
      this.emitState();
      return { ok: true, id };
    } catch (error) {
      conv.status = "error";
      conv.statusText = null;
      conv.error = errorMessage(error);
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      return { ok: false, error: conv.error, id };
    }
  }

  /** Ensure a live remote session exists for a conversation, resuming if possible. */
  async ensureSession(conv) {
    const state = this.runtime.get(conv.id);
    if (state?.hostSessionId) {
      const rt = this.connectionFor(conv.profileId);
      if (rt && rt.status === "online" && rt.agent) return state.hostSessionId;
    }
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      throw new Error("Host 未连接，请先重新连接服务器");
    }
    conv.status = "starting";
    conv.statusText = conv.nativeSessionId ? "正在恢复会话…" : "正在启动 Harness…";
    this.emitState();
    try {
      if (usesWorkspaceSync(conv)) {
        await pushWorkspace(rt.profile, {
          localDir: conv.workspaceLocal,
          remoteDir: conv.workspaceRemote,
          remoteTools: rt.probe,
        });
      }
      let result;
      let resumed = false;
      if (conv.nativeSessionId) {
        try {
          result = await rt.agent.request(
            "session.create",
            sessionCreateParams(conv, { resumeNativeId: conv.nativeSessionId }),
            120000,
          );
          resumed = true;
        } catch {
          result = null;
        }
      }
      if (!result) {
        result = await rt.agent.request(
          "session.create",
          sessionCreateParams(conv),
          120000,
        );
        if (conv.nativeSessionId) {
          this.pushSystemMessage(conv, "旧会话无法恢复，已新建一个远程会话。");
        }
      }
      conv.nativeSessionId = result.nativeSessionId || conv.nativeSessionId;
      if (Array.isArray(result.configOptions) && result.configOptions.length) {
        conv.configOptions = result.configOptions;
      }
      if (result.agentInfo) conv.agentInfo = result.agentInfo;
      conv.status = "idle";
      conv.statusText = null;
      conv.error = null;
      const entry = {
        hostSessionId: result.sessionId,
        turnId: null,
        running: false,
        bridgeId: result.bridge?.id || null,
      };
      this.runtime.set(conv.id, entry);
      this.save();
      this.emitState();
      return result.sessionId;
    } catch (error) {
      conv.status = "error";
      conv.statusText = null;
      conv.error = errorMessage(error);
      this.save();
      this.emitState();
      throw error;
    }
  }

  pushSystemMessage(conv, text) {
    conv.messages.push({ id: randomUUID(), role: "system", text, at: nowIso() });
  }

  async sendPrompt(conversationId, text) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "消息不能为空" };
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: "Host 未连接，请先重新连接服务器" };
    }
    if (this.runtime.get(conv.id)?.running) return { ok: false, error: "当前回合仍在运行" };

    try {
      const hostSessionId = await this.ensureSession(conv);
      const turnId = randomUUID();
      const assistant = { id: randomUUID(), role: "assistant", blocks: [], at: nowIso() };
      conv.messages.push(
        { id: randomUUID(), role: "user", text, at: nowIso() },
        assistant,
      );
      conv.updatedAt = nowIso();
      conv.error = null;
      conv.cancelling = false;
      conv.status = "running";
      conv.statusText = "正在执行…";
      const entry = this.runtime.get(conv.id) || {};
      entry.hostSessionId = hostSessionId;
      entry.turnId = turnId;
      entry.running = true;
      this.runtime.set(conv.id, entry);
      this.save();
      this.emitState();

      const profile = rt.profile;
      const agent = rt.agent;
      const promptPromise = agent.request(
        "session.prompt",
        { sessionId: hostSessionId, text, turnId },
        31 * 60 * 1000,
      );
      this.runTurn(conv.id, turnId, promptPromise, profile, agent).catch(() => {});
      return { ok: true, turnId };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async runTurn(convId, turnId, promptPromise, profile, agent) {
    let promptError = null;
    let stopReason = null;
    try {
      const result = await promptPromise;
      stopReason = result?.stopReason ?? null;
    } catch (error) {
      promptError = errorMessage(error);
    }
    const conv = this.findConversation(convId);
    if (!conv) return;
    const entry = this.runtime.get(conv.id);
    if (entry) {
      entry.running = false;
      entry.turnId = null;
    }
    conv.pendingPermission = null;
    conv.cancelling = false;
    conv.updatedAt = nowIso();
    if (stopReason === "cancelled" || stopReason === "canceled") {
      this.pushSystemMessage(conv, "已停止本轮生成。");
    }
    if (promptError) {
      let message = promptError;
      if (/^internal error$/i.test(message.trim())) {
        message =
          "Internal error（Harness 内部错误；常见原因是当前所选模型不被服务端网关支持，可在输入框下方切换模型，或新建会话）";
      }
      conv.error = message;
      this.pushSystemMessage(conv, `远程执行失败：${message}`);
    }
    if (usesWorkspaceSync(conv)) {
      // Write workspace changes back even if the turn errored or was cancelled,
      // because the harness may already have modified files.
      conv.status = "syncing-back";
      conv.statusText = "正在把变更写回本地…";
      this.emitState();
      try {
        const rt = this.connectionFor(conv.profileId) || { probe: null };
        await pullWorkspace(profile, {
          localDir: conv.workspaceLocal,
          remoteDir: conv.workspaceRemote,
          remoteTools: rt.probe,
        });
        conv.lastSyncedAt = nowIso();
        conv.status = promptError ? "error" : "idle";
        conv.statusText = null;
      } catch (error) {
        conv.status = "error";
        conv.statusText = null;
        conv.error = `写回本地工作区失败：${errorMessage(error)}`;
        this.pushSystemMessage(conv, conv.error);
      }
    } else {
      conv.status = promptError ? "error" : "idle";
      conv.statusText = null;
    }
    conv.updatedAt = nowIso();
    this.save();
    this.emitState();
  }

  applyUpdate(conv, turnId, update) {
    if (!update || typeof update !== "object") return;
    if (update.sessionUpdate === "config_option_update") {
      if (Array.isArray(update.configOptions)) conv.configOptions = update.configOptions;
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      return;
    }
    if (update.sessionUpdate === "current_mode_update") {
      if (typeof update.currentModeId === "string") conv.currentModeId = update.currentModeId;
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      return;
    }
    if (conv.status !== "running" && conv.status !== "disconnected") return;
    if (!turnId) return;
    const entry = this.runtime.get(conv.id);
    if (!entry || entry.turnId !== turnId) return;
    const assistant = [...conv.messages].reverse().find((m) => m.role === "assistant");
    if (!assistant) return;
    if (!Array.isArray(assistant.blocks)) assistant.blocks = [];
    const blocks = assistant.blocks;
    const last = () => blocks[blocks.length - 1];

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const text = update.content?.text;
        if (typeof text !== "string" || !text) return;
        if (last()?.type === "text") last().text += text;
        else blocks.push({ type: "text", text });
        break;
      }
      case "agent_thought_chunk": {
        const text = update.content?.text;
        if (typeof text !== "string" || !text) return;
        if (last()?.type === "thought") last().text += text;
        else blocks.push({ type: "thought", text });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const toolCallId = update.toolCallId || "tool";
        let block = blocks.find((b) => b.type === "tool" && b.toolCallId === toolCallId);
        if (!block) {
          block = { type: "tool", toolCallId, title: "工具调用", status: "pending", kind: null, summary: null };
          blocks.push(block);
        }
        if (typeof update.title === "string" && update.title) block.title = prettyToolTitle(update.title);
        if (typeof update.kind === "string") block.kind = update.kind;
        if (update.status) block.status = normalizeToolStatus(update.status);
        if (update.rawInput !== undefined) block.rawInput = typeof update.rawInput === "string" ? update.rawInput : JSON.stringify(update.rawInput);
        const summary = toolSummary(update.content);
        if (summary) block.summary = summary;
        break;
      }
      case "plan": {
        const entries = Array.isArray(update.entries)
          ? update.entries.map((e) => ({
              content: typeof e.content === "string" ? e.content : "",
              priority: e.priority || "medium",
              status: e.status || "pending",
            }))
          : [];
        let plan = [...blocks].reverse().find((b) => b.type === "plan");
        if (plan) plan.entries = entries;
        else blocks.push({ type: "plan", entries });
        break;
      }
      case "usage_update": {
        conv.usage = {
          contextUsed: update.used ?? null,
          contextSize: update.size ?? null,
          cost: update.cost ?? null,
        };
        break;
      }
      default:
        return;
    }
    conv.updatedAt = nowIso();
    this.save();
    this.emitState();
  }

  onHostNotification(profileId, msg) {
    const params = msg.params || {};
    if (msg.method === "session.event") {
      const conv = this.conversationForHostSession(params.sessionId);
      if (conv) this.applyUpdate(conv, params.turnId, params.update);
      return;
    }
    if (msg.method === "session.permission") {
      const conv = this.conversationForHostSession(params.sessionId);
      if (!conv) return;
      conv.pendingPermission = {
        requestId: params.requestId,
        turnId: params.turnId,
        toolCall: params.toolCall || {},
        options: Array.isArray(params.options) ? params.options : [],
      };
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      return;
    }
    if (msg.method === "session.exited") {
      const conv = this.conversationForHostSession(params.sessionId);
      if (conv) {
        this.runtime.delete(conv.id);
        if (conv.status === "running") {
          conv.error = "Harness 进程已退出";
        } else if (conv.status === "idle") {
          conv.status = "disconnected";
        }
        this.save();
        this.emitState();
      }
    }
  }

  conversationForHostSession(hostSessionId) {
    for (const conv of this.state.conversations) {
      const rt = this.runtime.get(conv.id);
      if (rt?.hostSessionId === hostSessionId) return conv;
    }
    return null;
  }

  /**
   * A Host -> client RPC: the remote harness asked for a tool that must run on
   * computer A. The workspace is resolved from the bridged conversation so
   * both file tools and the shell stay inside that local workspace.
   */
  onHostRpc(agent, profileId, msg) {
    const { id, method, params } = msg;
    let workspace = null;
    const bridgeId = params?.bridgeId;
    for (const conv of this.state.conversations) {
      if (conv.profileId !== profileId) continue;
      const entry = this.runtime.get(conv.id);
      if (entry?.bridgeId && entry.bridgeId === bridgeId) {
        workspace = conv.workspaceLocal;
        break;
      }
    }
    handleBridgeRpc(method, params, () => workspace)
      .then((result) => agent.sendRpcResult(id, result ?? null))
      .catch((error) => agent.sendRpcError(id, error));
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async cancelTurn(conversationId) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: "没有正在运行的会话" };
    try {
      await rt.agent.request("session.cancel", { sessionId: entry.hostSessionId }, 10000);
      conv.cancelling = true;
      conv.statusText = "正在停止…";
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async replyPermission(conversationId, requestId, optionId) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: "会话未连接" };
    try {
      await rt.agent.request(
        "session.permissionReply",
        { sessionId: entry.hostSessionId, requestId, optionId: optionId || null },
        15000,
      );
      if (conv.pendingPermission?.requestId === requestId) conv.pendingPermission = null;
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async setOption(conversationId, configId, value) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: "会话未连接" };
    try {
      const result = await rt.agent.request(
        "session.setOption",
        { sessionId: entry.hostSessionId, configId, value },
        30000,
      );
      if (Array.isArray(result.configOptions)) conv.configOptions = result.configOptions;
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async syncBack(conversationId) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    const rt = this.connectionFor(conv.profileId);
    if (!rt) return { ok: false, error: "会话未连接" };
    if (this.runtime.get(conv.id)?.running) return { ok: false, error: "当前回合仍在运行" };
    if (!usesWorkspaceSync(conv)) {
      return { ok: false, error: "这个会话不使用同步副本，没有需要写回的内容" };
    }
    conv.status = "syncing-back";
    conv.statusText = "正在把变更写回本地…";
    this.emitState();
    try {
      await pullWorkspace(rt.profile, {
        localDir: conv.workspaceLocal,
        remoteDir: conv.workspaceRemote,
        remoteTools: rt.probe,
      });
      conv.lastSyncedAt = nowIso();
      conv.status = "idle";
      conv.statusText = null;
      conv.error = null;
    } catch (error) {
      conv.status = "error";
      conv.statusText = null;
      conv.error = errorMessage(error);
    }
    conv.updatedAt = nowIso();
    this.save();
    this.emitState();
    return { ok: conv.status === "idle", error: conv.error || null };
  }

  async deleteConversation(conversationId) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: "会话不存在" };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (entry?.hostSessionId && rt?.agent) {
      await rt.agent.request("session.close", { sessionId: entry.hostSessionId }, 10000).catch(() => {});
    }
    this.runtime.delete(conv.id);
    this.state.conversations = this.state.conversations.filter((c) => c.id !== conversationId);
    this.save();
    this.emitState();
    return { ok: true };
  }

  async autoConnect() {
    const id = this.state.activeProfileId;
    const profile = id ? this.state.profiles.find((p) => p.id === id) : null;
    if (!profile) return { ok: false, error: "没有已保存的服务器" };
    return this.connectProfile(profile);
  }

  dispose() {
    for (const rt of this.connections.values()) {
      try {
        rt.agent?.stop();
      } catch {
        /* ignore */
      }
    }
    this.flush();
  }
}

function publicHostInfo(info) {
  if (!info) return null;
  return {
    hostname: info.hostname,
    platform: info.platform,
    arch: info.arch,
    node: info.node,
    home: info.home,
    hostVersion: info.hostVersion,
    harnesses: (info.harnesses || []).map((h) => ({
      id: h.id,
      kind: h.kind,
      name: h.name,
      source: h.source,
      command: h.command,
      args: h.args,
      available: h.available,
      version: h.version,
      error: h.error || null,
      supportsOnlyA: Boolean(h.supportsOnlyA),
    })),
    warnings: info.warnings || [],
  };
}
