// Peer collaboration methods mixed into Controller.prototype (see the bottom
// of controller.mjs). Keeping this logic in its own module avoids bloating the
// core vertical flow while still letting the peer layer drive the exact same
// createConversation / sendPrompt / replyPermission methods (so C's local UI
// and attached peers see one authoritative implementation).
//
// Roles:
//   C (owner): runs PeerServer, shares its workspaces/conversations, executes
//              prompts on its own HostAgent, broadcasts session events.
//   A (guest): runs PeerClient, keeps a read-only mirror of C's catalog and
//              messages, forwards prompt/cancel/permission/option requests.

import { createHash } from "node:crypto";
import { basename } from "node:path";
import { PeerStore } from "./peer-store.mjs";
import { PeerServer } from "./peer-gateway.mjs";
import { PeerClient } from "./peer-client.mjs";
import { scanPeers } from "./peer-discovery.mjs";
import { PeerError } from "./peer-protocol.mjs";
import { LOCAL_PROFILE_ID } from "../ssh.mjs";

const PEER_PREFIX = "peer:";

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeFilesSide(value) {
  return value === "B" ? "B" : "A";
}

function isPeerConversationId(id) {
  return typeof id === "string" && id.startsWith(PEER_PREFIX);
}

function parsePeerConversationId(id) {
  const rest = String(id).slice(PEER_PREFIX.length);
  const idx = rest.indexOf(":");
  if (idx <= 0) return null;
  return { peerId: rest.slice(0, idx), convId: rest.slice(idx + 1) };
}

export function workspaceKeyForConversation(conv) {
  if (conv.local) return `local|${conv.workspaceLocal || conv.workspaceRemote || ""}`;
  const path = normalizeFilesSide(conv.filesSide) === "B" ? conv.workspaceRemote : conv.workspaceLocal;
  return `${conv.profileId}|${path || ""}`;
}

export function workspaceIdForKey(key) {
  return `ws_${createHash("sha1").update(String(key)).digest("hex").slice(0, 10)}`;
}

export function conversationWorkspacePath(conv) {
  return normalizeFilesSide(conv?.filesSide) === "B" ? conv?.workspaceRemote || "" : conv?.workspaceLocal || "";
}

const peerMethods = {
  initPeer() {
    const log = (message, ...rest) => {
      try {
        process.stderr.write(`[peer] ${message}${rest.length ? " " + rest.map((x) => JSON.stringify(x)).join(" ") : ""}\n`);
      } catch {
        /* ignore */
      }
    };
    this.peerLog = log;
    this.peerStore = new PeerStore({ stateDir: this.stateDir, log }).load();
    this.peerServer = null;
    this.peerServerStarting = null;
    this.peerClient = new PeerClient({ store: this.peerStore, log });
    /** A side: peerId -> { status, error, hostName, harnesses, workspaces, shareMode, approve, lastSeenAt } */
    this.peerState = new Map();
    /** A side: "peer:<peerId>:<convId>" -> shared conversation object (with messages) */
    this.sharedConversations = new Map();
    /** A side: peerId -> discovered entry */
    this.discoveredPeers = new Map();
    this.peerRefreshTimers = new Map();
    /** A side: peerId -> in-flight refresh promise (coalesces concurrent syncs) */
    this.peerRefreshPromises = new Map();
    /** C side: conversationId -> Set<peerId> (attachments, informational for MVP) */
    this.peerAttachments = new Map();
    /** C side: turn completion waiters for peer session.prompt */
    this.turnWaiters = new Map();
    this.turnResults = new Map();
    this.peerClient.on("event", (event) => this.onPeerEvent(event));
    this.peerClient.on("disconnected", (info) => this.onPeerDisconnected(info));
    this.peerClient.on("peers", () => this.emitState());
    this.peerClient.on("connected", (info) => this.onPeerConnected(info));
  },

  afterPeerLoad() {
    if (this.peerStore.settings.enabled) {
      queueMicrotask(() => {
        this.syncPeerServer().catch((error) => this.peerLog("start failed", errorMessage(error)));
      });
    }
  },

  disposePeer() {
    for (const timer of this.peerRefreshTimers.values()) clearTimeout(timer);
    this.peerRefreshTimers.clear();
    this.peerRefreshPromises.clear();
    try {
      this.peerClient.stop();
    } catch {
      /* ignore */
    }
    const server = this.peerServer;
    this.peerServer = null;
    if (server) {
      try {
        void server.stop();
      } catch {
        /* ignore */
      }
    }
  },

  // -------------------------------------------------------------------------
  // C side (owner): workspace grouping + catalog
  // -------------------------------------------------------------------------

  peerWorkspaces() {
    const map = new Map();
    for (const conv of this.state.conversations) {
      const key = workspaceKeyForConversation(conv);
      const path = conversationWorkspacePath(conv);
      let ws = map.get(key);
      if (!ws) {
        ws = {
          id: workspaceIdForKey(key),
          name: basename(path) || conv.title || "工作区",
          path,
          machine: conv.local ? "本机" : conv.hostName || "服务器",
          profileId: conv.profileId,
          conversationCount: 0,
          updatedAt: conv.updatedAt || nowIso(),
        };
        map.set(key, ws);
      }
      ws.conversationCount += 1;
      if ((conv.updatedAt || "") > ws.updatedAt) ws.updatedAt = conv.updatedAt;
    }
    return [...map.values()];
  },

  peerConversationSummary(conv) {
    const { messages, ...meta } = conv;
    return {
      ...meta,
      workspaceId: workspaceIdForKey(workspaceKeyForConversation(conv)),
      running: Boolean(this.runtime.get(conv.id)?.running),
      blockedReason: this.conversationBlockedReason(conv),
      messageCount: Array.isArray(messages) ? messages.length : 0,
    };
  },

  peerActiveInfo() {
    const active = this.activeConnection();
    const info = active?.info;
    return {
      hostName: info?.hostname || null,
      harnesses: (info?.harnesses || []).map((h) => ({
        id: h.id,
        kind: h.kind,
        name: h.name,
        available: Boolean(h.available),
      })),
    };
  },

  peerInfo(ctx) {
    const peer = this.peerStore.getPeer(ctx?.peerId);
    return {
      peerId: this.peerStore.identity.peerId,
      name: this.peerStore.displayName(),
      platform: process.platform,
      shareMode: this.peerStore.settings.shareMode,
      approve: peer?.approve === "peer" ? "peer" : "owner",
      ...this.peerActiveInfo(),
      workspaces: this.peerWorkspaces(),
    };
  },

  peerCatalog(ctx) {
    const peer = this.peerStore.getPeer(ctx?.peerId);
    const shareMode = this.peerStore.settings.shareMode;
    const base = {
      shareMode,
      approve: peer?.approve === "peer" ? "peer" : "owner",
      ...this.peerActiveInfo(),
    };
    if (shareMode === "off") return { ...base, workspaces: [], conversations: [] };
    return {
      ...base,
      workspaces: this.peerWorkspaces(),
      conversations: this.state.conversations.map((conv) => this.peerConversationSummary(conv)),
    };
  },

  peerConversationHistory(params = {}) {
    const conv = this.findConversation(params.conversationId);
    if (!conv) throw new PeerError("ENOENT", "会话不存在");
    if (this.peerStore.settings.shareMode === "off") throw new PeerError("EPERM", "对方没有开启共享");
    const summary = this.peerConversationSummary(conv);
    const path = conversationWorkspacePath(conv);
    return {
      conversationId: conv.id,
      conversation: summary,
      workspace: {
        id: summary.workspaceId,
        name: basename(path) || conv.title || "工作区",
        path,
      },
      messages: conv.messages || [],
    };
  },

  peerAttach(params = {}, ctx = {}) {
    const conv = this.findConversation(params.conversationId);
    if (!conv) throw new PeerError("ENOENT", "会话不存在");
    if (this.peerStore.settings.shareMode === "off") throw new PeerError("EPERM", "对方没有开启共享");
    let set = this.peerAttachments.get(conv.id);
    if (!set) {
      set = new Set();
      this.peerAttachments.set(conv.id, set);
    }
    set.add(ctx.peerId);
    return { ok: true, conversationId: conv.id, shareMode: this.peerStore.settings.shareMode };
  },

  peerDetach(params = {}, ctx = {}) {
    const set = this.peerAttachments.get(params.conversationId);
    if (set) set.delete(ctx.peerId);
    return { ok: true };
  },

  async peerSessionPrompt(params = {}, ctx = {}) {
    const conv = this.findConversation(params.conversationId);
    if (!conv) throw new PeerError("ENOENT", "会话不存在");
    if (this.peerStore.settings.shareMode !== "continue") {
      throw new PeerError("EPERM", "对方以只读方式共享了此工作区，不能发送消息");
    }
    if (typeof params.text !== "string" || !params.text.trim()) throw new PeerError("EINVAL", "消息不能为空");
    const result = await this.sendPrompt(conv.id, params.text);
    if (!result.ok) {
      const code = /运行|busy/i.test(result.error || "") ? "EBUSY" : "EINVAL";
      throw new PeerError(code, result.error || "发送失败");
    }
    const outcome = await this.waitForTurn(conv.id, result.turnId, 31 * 60 * 1000);
    return { turnId: result.turnId, stopReason: outcome.stopReason ?? null, error: outcome.error || null };
  },

  async peerSessionCancel(params = {}) {
    if (this.peerStore.settings.shareMode !== "continue") {
      throw new PeerError("EPERM", "对方以只读方式共享了此工作区，不能操作会话");
    }
    const result = await this.cancelTurn(params.conversationId);
    if (!result.ok) throw new PeerError("EINVAL", result.error || "取消失败");
    return { ok: true };
  },

  async peerSessionPermissionReply(params = {}, ctx = {}) {
    const peer = this.peerStore.getPeer(ctx.peerId);
    if (!peer || peer.approve !== "peer") {
      throw new PeerError("EPERM", "工具审批由对方电脑确认；可在对方电脑的「附近电脑」里改为“由对方确认”");
    }
    const result = await this.replyPermission(params.conversationId, params.requestId, params.optionId ?? null);
    if (!result.ok) throw new PeerError("EINVAL", result.error || "审批失败");
    return { ok: true };
  },

  async peerSessionSetOption(params = {}) {
    if (this.peerStore.settings.shareMode !== "continue") {
      throw new PeerError("EPERM", "对方以只读方式共享了此工作区，不能修改会话配置");
    }
    const result = await this.setOption(params.conversationId, params.configId, params.value);
    if (!result.ok) throw new PeerError("EINVAL", result.error || "设置失败");
    const conv = this.findConversation(params.conversationId);
    return { ok: true, configOptions: conv?.configOptions || [] };
  },

  async peerCreateConversation(params = {}, ctx = {}) {
    if (this.peerStore.settings.shareMode !== "continue") {
      throw new PeerError("EPERM", "对方以只读方式共享了此工作区，不能新建会话");
    }
    const ws = this.peerWorkspaces().find((w) => w.id === params.workspaceId);
    if (!ws) throw new PeerError("ENOENT", "共享工作区不存在");
    if (ws.profileId !== this.state.activeProfileId) {
      throw new PeerError("EUNSUPPORTED", "共享方当前未连接这个工作区所属的服务器，请让对方先切换服务器");
    }
    const sibling = this.state.conversations.find(
      (conv) => workspaceIdForKey(workspaceKeyForConversation(conv)) === ws.id,
    );
    const harnessId = params.harnessId || sibling?.harnessId;
    if (!harnessId) throw new PeerError("EINVAL", "请选择 Harness");
    const local = ws.profileId === LOCAL_PROFILE_ID;
    let result;
    if (local) {
      result = await this.createConversation({
        harnessId,
        localWorkspace: ws.path,
        filesSide: "A",
        envAllow: "A",
        title: params.title,
      });
    } else if (sibling && normalizeFilesSide(sibling.filesSide) === "B") {
      result = await this.createConversation({
        harnessId,
        remoteWorkspace: ws.path,
        filesSide: "B",
        envAllow: "B",
        title: params.title,
      });
    } else {
      result = await this.createConversation({
        harnessId,
        localWorkspace: ws.path,
        filesSide: normalizeFilesSide(sibling?.filesSide),
        envAllow: sibling?.envAllow || "AB",
        title: params.title,
      });
    }
    if (!result.ok) throw new PeerError("EINTERNAL", result.error || "创建会话失败");
    return { conversationId: result.id };
  },

  peerHandlers() {
    return {
      "peer.info": (params, ctx) => this.peerInfo(ctx),
      "catalog.pull": (params, ctx) => this.peerCatalog(ctx),
      "conversation.history": (params) => this.peerConversationHistory(params),
      "conversation.attach": (params, ctx) => this.peerAttach(params, ctx),
      "conversation.detach": (params, ctx) => this.peerDetach(params, ctx),
      "session.prompt": (params, ctx) => this.peerSessionPrompt(params, ctx),
      "session.cancel": (params, ctx) => this.peerSessionCancel(params, ctx),
      "session.permissionReply": (params, ctx) => this.peerSessionPermissionReply(params, ctx),
      "session.setOption": (params, ctx) => this.peerSessionSetOption(params, ctx),
      "conversation.create": (params, ctx) => this.peerCreateConversation(params, ctx),
    };
  },

  async syncPeerServer() {
    const want = Boolean(this.peerStore.settings.enabled);
    if (want && !this.peerServer) {
      if (this.peerServerStarting) {
        await this.peerServerStarting;
        return;
      }
      this.peerServerStarting = (async () => {
        const server = new PeerServer({
          store: this.peerStore,
          handlers: this.peerHandlers(),
          log: this.peerLog,
        });
        server.on("state", () => this.emitState());
        server.on("connected", () => {
          this.emitState();
          this.broadcastPeerEvent("catalog.changed", {});
        });
        server.on("disconnected", () => this.emitState());
        server.on("paired", () => this.emitState());
        this.peerServer = server;
        try {
          await server.start();
          await server.refresh().catch(() => {});
        } catch (error) {
          this.peerServer = null;
          try {
            await server.stop();
          } catch {
            /* ignore */
          }
          throw error;
        }
      })();
      try {
        await this.peerServerStarting;
      } finally {
        this.peerServerStarting = null;
      }
    } else if (!want && this.peerServer) {
      const server = this.peerServer;
      this.peerServer = null;
      await server.stop();
    } else if (want && this.peerServer) {
      await this.peerServer.refresh().catch(() => {});
    }
    this.emitState();
  },

  broadcastPeerEvent(method, params = {}) {
    if (!this.peerServer) return;
    if (this.peerStore.settings.shareMode === "off" && method !== "catalog.changed") return;
    try {
      this.peerServer.broadcastEvent(method, params);
    } catch (error) {
      this.peerLog("broadcast failed", errorMessage(error));
    }
  },

  broadcastPeerCatalog() {
    if (!this.peerServer) return;
    try {
      // Even when shareMode is off, connected peers should learn about the change.
      this.peerServer.broadcastEvent("catalog.changed", {});
    } catch (error) {
      this.peerLog("catalog broadcast failed", errorMessage(error));
    }
  },

  // -------------------------------------------------------------------------
  // Snapshot
  // -------------------------------------------------------------------------

  peerList() {
    const result = [];
    for (const record of this.peerStore.peers) {
      const live = this.peerState.get(record.id);
      const outgoing = Boolean(this.peerClient.connection(record.id));
      const incoming = Boolean(this.peerServer?.isConnected(record.id));
      const online = this.peerClient.isConnected(record.id) || incoming;
      const isOwner = record.role === "owner" || incoming;
      // On the owner side, capabilities shown for an attached guest are our own
      // active Host's (the guest sees us through our Host); on the guest side
      // they come from the owner's peer.info response.
      const own = isOwner ? this.peerActiveInfo() : null;
      result.push({
        id: record.id,
        name: live?.name || record.name || "未知电脑",
        platform: live?.platform || record.platform || "unknown",
        address: this.peerClient.connection(record.id)?.address || live?.address || record.address || "",
        port: this.peerClient.connection(record.id)?.port || live?.port || (isOwner ? 0 : record.port || 0),
        online,
        // A side: catalog/history sync is still in flight right after connecting.
        syncing: online && live?.status === "syncing",
        // On C's side the policy lives in our store; on A's side it comes from C's peer.info.
        approve: isOwner ? (record.approve === "peer" ? "peer" : "owner") : live?.approve === "peer" ? "peer" : "owner",
        role: isOwner ? "owner" : "guest",
        lastSeenAt: live?.lastSeenAt || record.lastSeenAt || null,
        hostName: (isOwner ? own?.hostName : live?.hostName) || null,
        harnesses: (isOwner ? own?.harnesses : live?.harnesses) || [],
        workspaces: isOwner ? [] : live?.workspaces || [],
        outgoing,
      });
    }
    return result;
  },

  async autoConnectPeers() {
    // Reconnect previously paired peers on startup; best effort only.
    for (const record of this.peerStore.peers) {
      if (!record.address || !record.port) continue;
      try {
        await this.peerClient.connect(record.id);
        await this.refreshPeer(record.id);
      } catch (error) {
        this.peerLog("auto connect failed", record.id, errorMessage(error));
      }
    }
    this.emitState();
    return { ok: true };
  },

  peerSettingsSnapshot() {
    return {
      enabled: Boolean(this.peerStore.settings.enabled),
      discoverable: Boolean(this.peerStore.settings.discoverable),
      port: this.peerServer?.boundPort || this.peerStore.settings.port || 45872,
      shareMode: this.peerStore.settings.shareMode || "off",
      name: this.peerStore.displayName(),
    };
  },

  pendingPeerPairings() {
    const incoming = this.peerServer ? this.peerServer.pendingIncoming() : [];
    const outgoing = this.peerClient.pendingPairings();
    return [...incoming, ...outgoing];
  },

  publicSharedConversation(conv) {
    const shared = conv.shared || {};
    const online = this.peerClient.isConnected(shared.peerId);
    const peerLive = this.peerState.get(shared.peerId);
    const readOnly = shared.mode !== "continue" || !online;
    const publicShared = {
      ...shared,
      online,
      readOnly,
      canApprove: online && peerLive?.approve === "peer",
      attached: Boolean(this.runtime.get(conv.id)?.running),
    };
    const blockedReason = !online
      ? "对方电脑当前离线，只能查看已缓存的历史；重新连接后才能继续。"
      : shared.mode !== "continue"
        ? "对方以只读方式共享了此工作区，只能查看历史；如需继续对话，请让对方把共享模式改为“可继续”。"
        : null;
    return {
      ...conv,
      shared: publicShared,
      // The owner's summary carries running=true while its turn is active; the
      // local runtime flag covers a turn this guest started.
      running: Boolean(this.runtime.get(conv.id)?.running || conv.running),
      hostSessionActive: Boolean(this.runtime.get(conv.id)?.hostSessionId || conv.running),
      blockedReason,
    };
  },

  peerSnapshotFields() {
    const now = Date.now();
    const discovered = [...this.discoveredPeers.values()]
      .filter((entry) => entry.expiresAt > now)
      .map((entry) => ({
        peerId: entry.peerId,
        name: entry.name,
        hostname: entry.hostname,
        platform: entry.platform,
        address: entry.address,
        port: entry.port,
        paired: Boolean(this.peerStore.getPeer(entry.peerId)),
        expiresAt: entry.expiresAt,
      }));
    return {
      peers: this.peerList(),
      discoveredPeers: discovered,
      sharedConversations: [...this.sharedConversations.values()].map((conv) =>
        this.publicSharedConversation(conv),
      ),
      pendingPeerPairings: this.pendingPeerPairings(),
      peerSettings: this.peerSettingsSnapshot(),
    };
  },

  // -------------------------------------------------------------------------
  // Actions (called from IPC)
  // -------------------------------------------------------------------------

  async scanPeers(input = {}) {
    try {
      const found = await scanPeers({
        selfPeerId: this.peerStore.identity.peerId,
        discoveryPort: Number(input?.discoveryPort) || this.peerStore.settings.discoveryPort,
        timeoutMs: Number(input?.timeoutMs) || 1500,
        log: this.peerLog,
      });
      const now = Date.now();
      for (const entry of found) {
        this.discoveredPeers.set(entry.peerId, { ...entry, expiresAt: entry.expiresAt || now + 15000 });
      }
      // Drop expired entries.
      for (const [id, entry] of this.discoveredPeers) {
        if (!entry.expiresAt || entry.expiresAt <= now) this.discoveredPeers.delete(id);
      }
      this.emitState();
      return { ok: true, count: found.length };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async beginPeerPair(input = {}) {
    try {
      const result = await this.peerClient.beginPair({ address: input.address, port: input.port });
      this.emitState();
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async confirmPeerPair(input = {}) {
    try {
      const peer = await this.peerClient.confirmPair({ pairingId: input.pairingId, code: input.code });
      // Pairing completes the trust relationship; immediately open the
      // connection so the user does not have to click "连接" a second time.
      // The workspace catalog is then pulled automatically (see refreshPeer).
      let connected = false;
      let connectError = null;
      try {
        await this.peerClient.connect(peer.id);
        await this.refreshPeer(peer.id);
        connected = this.peerClient.isConnected(peer.id);
      } catch (error) {
        connectError = errorMessage(error);
        this.peerLog("auto connect after pairing failed", peer.id, connectError);
      }
      this.emitState();
      return { ok: true, peerId: peer.id, peerName: peer.name, connected, connectError };
    } catch (error) {
      this.emitState();
      return { ok: false, error: errorMessage(error) };
    }
  },

  approvePeerPairing(pairingId) {
    if (!this.peerServer) return { ok: false, error: "共享服务尚未开启；请先打开“允许被发现/共享”" };
    const result = this.peerServer.approvePairing(pairingId);
    if (result.ok) this.emitState();
    return result;
  },

  rejectPeerPairing(pairingId) {
    const incoming = this.peerServer?.rejectPairing(pairingId);
    if (incoming?.ok) {
      this.emitState();
      return incoming;
    }
    this.peerClient.cancelPair(pairingId);
    this.emitState();
    return { ok: true };
  },

  async connectPeer(peerId) {
    try {
      if (!this.peerStore.getPeer(peerId)) return { ok: false, error: "尚未与这台电脑配对" };
      await this.peerClient.connect(peerId);
      await this.refreshPeer(peerId);
      this.emitState();
      return { ok: true };
    } catch (error) {
      this.emitState();
      return { ok: false, error: errorMessage(error) };
    }
  },

  disconnectPeer(peerId) {
    this.peerClient.disconnect(peerId);
    this.onPeerDisconnected({ peerId, error: null });
    return { ok: true };
  },

  unpairPeer(peerId) {
    try {
      this.peerServer?.kickPeer(peerId);
    } catch {
      /* ignore */
    }
    try {
      this.peerClient.disconnect(peerId);
    } catch {
      /* ignore */
    }
    this.peerStore.removePeer(peerId);
    this.peerState.delete(peerId);
    for (const [id, conv] of [...this.sharedConversations]) {
      if (conv.shared?.peerId === peerId) this.sharedConversations.delete(id);
    }
    this.emitState();
    return { ok: true };
  },

  setPeerApprove(peerId, approve) {
    const record = this.peerStore.getPeer(peerId);
    if (!record) return { ok: false, error: "未找到这台电脑" };
    if (record.role !== "owner") return { ok: false, error: "只有共享方可以设置工具审批方式" };
    const next = approve === "peer" ? "peer" : "owner";
    this.peerStore.updatePeer(peerId, { approve: next });
    try {
      this.peerServer?.sendEvent(peerId, "catalog.changed", {});
    } catch {
      /* ignore */
    }
    this.emitState();
    return { ok: true };
  },

  async setPeerSettings(patch = {}) {
    if (typeof patch === "object" && patch !== null && ("enabled" in patch || "discoverable" in patch)) {
      // Turning discovery on also requires the server; keep both flags coherent
      // only when the caller explicitly sets them.
    }
    const before = { ...this.peerStore.settings };
    const next = this.peerStore.setSettings(patch || {});
    if (patch && patch.discoverable === true && !patch.enabled && next.enabled === false) {
      // The UI may toggle discoverable before enabled; allow it independently.
    }
    try {
      await this.syncPeerServer();
    } catch (error) {
      this.emitState();
      return { ok: false, error: errorMessage(error) };
    }
    if (before.shareMode !== next.shareMode || before.name !== next.name) {
      this.broadcastPeerCatalog();
    }
    this.emitState();
    return { ok: true };
  },

  async createSharedConversation(input = {}) {
    const peerId = input.peerId;
    if (!peerId || !this.peerClient.isConnected(peerId)) {
      return { ok: false, error: "请先连接到对方电脑" };
    }
    try {
      const result = await this.peerClient.request(
        peerId,
        "conversation.create",
        { workspaceId: input.workspaceId, harnessId: input.harnessId, title: input.title },
        120000,
      );
      await this.refreshPeer(peerId);
      return { ok: true, conversationId: `peer:${peerId}:${result.conversationId}` };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  // -------------------------------------------------------------------------
  // A side: mirror C's catalog and messages
  // -------------------------------------------------------------------------

  /**
   * Pull the owner's info, shared workspace catalog and every shared
   * conversation history. This is the "auto sync after connect" entry point:
   * the connected hook calls it, pairing auto-connect awaits it, and
   * catalog.changed / manual refreshes reuse the same in-flight promise.
   */
  refreshPeer(peerId) {
    if (!this.peerClient.isConnected(peerId)) return Promise.resolve();
    const inflight = this.peerRefreshPromises?.get(peerId);
    if (inflight) return inflight;
    const promise = this.performPeerRefresh(peerId).finally(() => {
      if (this.peerRefreshPromises?.get(peerId) === promise) this.peerRefreshPromises.delete(peerId);
    });
    this.peerRefreshPromises?.set(peerId, promise);
    return promise;
  },

  async performPeerRefresh(peerId) {
    if (!this.peerClient.isConnected(peerId)) return;
    try {
      const info = await this.peerClient.request(peerId, "peer.info", {}, 10000);
      const state = this.peerState.get(peerId) || {};
      Object.assign(state, {
        status: "online",
        error: null,
        name: info.name || state.name || peerId,
        platform: info.platform || state.platform || "unknown",
        hostName: info.hostName || null,
        harnesses: Array.isArray(info.harnesses) ? info.harnesses : [],
        workspaces: Array.isArray(info.workspaces) ? info.workspaces : [],
        shareMode: info.shareMode || "off",
        approve: info.approve === "peer" ? "peer" : "owner",
        lastSeenAt: nowIso(),
      });
      this.peerState.set(peerId, state);
      const catalog = await this.peerClient.request(peerId, "catalog.pull", {}, 15000);
      await this.applyPeerCatalog(peerId, catalog, state);
      this.emitState();
    } catch (error) {
      this.peerLog("refresh failed", peerId, errorMessage(error));
      const state = this.peerState.get(peerId) || {};
      const stillConnected = this.peerClient.isConnected(peerId);
      state.status = stillConnected ? "online" : "offline";
      state.error = errorMessage(error);
      this.peerState.set(peerId, state);
      if (stillConnected) {
        // Keep the connection and cached mirrors; the next catalog.changed or
        // manual refresh can recover without forcing a reconnect.
        this.emitState();
      } else {
        this.onPeerDisconnected({ peerId, error: errorMessage(error) });
      }
    }
  },

  async applyPeerCatalog(peerId, catalog = {}, live = null) {
    const record = this.peerStore.getPeer(peerId);
    const peerName = live?.name || record?.name || peerId;
    const shareMode = catalog.shareMode || "off";
    const workspaces = Array.isArray(catalog.workspaces) ? catalog.workspaces : [];
    const wsById = new Map(workspaces.map((ws) => [ws.id, ws]));
    const conversations = Array.isArray(catalog.conversations) ? catalog.conversations : [];
    const seen = new Set();
    for (const item of conversations) {
      if (!item?.id) continue;
      const id = `peer:${peerId}:${item.id}`;
      seen.add(id);
      const ws = wsById.get(item.workspaceId) || {
        id: item.workspaceId || "",
        name: basename(conversationWorkspacePath(item)) || item.title || "工作区",
        path: conversationWorkspacePath(item),
      };
      let conv = this.sharedConversations.get(id);
      const messages = conv?.messages || [];
      const next = { ...(conv || {}), ...item, id, messages };
      next.hostName = live?.hostName || peerName;
      next.profileId = `peer:${peerId}`;
      next.local = false;
      next.filesSide = normalizeFilesSide(item.filesSide);
      next.envAllow = item.envAllow || "A";
      next.workspaceLocal = item.workspaceLocal || item.workspaceRemote || ws.path || "";
      next.workspaceRemote = item.workspaceRemote || item.workspaceLocal || ws.path || "";
      next.shared = {
        peerId,
        peerName,
        workspaceId: ws.id || item.workspaceId || "",
        workspaceName: ws.name || basename(ws.path || "") || "工作区",
        workspacePath: ws.path || "",
        mode: shareMode,
        attached: Boolean(this.runtime.get(id)?.running),
        readOnly: shareMode !== "continue",
        online: this.peerClient.isConnected(peerId),
      };
      this.sharedConversations.set(id, next);
    }
    for (const [id, conv] of [...this.sharedConversations]) {
      if (conv.shared?.peerId !== peerId) continue;
      if (!seen.has(id) && !this.runtime.get(id)?.running) this.sharedConversations.delete(id);
    }
    await Promise.all(
      conversations.map(async (item) => {
        try {
          const result = await this.peerClient.request(
            peerId,
            "conversation.history",
            { conversationId: item.id },
            15000,
          );
          const conv = this.sharedConversations.get(`peer:${peerId}:${item.id}`);
          if (!conv || this.runtime.get(conv.id)?.running) return;
          if (result?.conversation) {
            Object.assign(conv, result.conversation, { id: conv.id, messages: conv.messages });
          }
          if (Array.isArray(result?.messages)) conv.messages = result.messages;
          if (result?.workspace) {
            conv.shared.workspaceId = result.workspace.id;
            conv.shared.workspaceName = result.workspace.name;
            conv.shared.workspacePath = result.workspace.path;
          }
        } catch {
          /* a single history failure must not drop the rest of the catalog */
        }
      }),
    );
  },

  async refreshSharedConversation(peerId, convId, { skipIfRunning = true } = {}) {
    if (!this.peerClient.isConnected(peerId)) return;
    const id = `peer:${peerId}:${convId}`;
    try {
      const result = await this.peerClient.request(peerId, "conversation.history", { conversationId: convId }, 15000);
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      if (skipIfRunning && this.runtime.get(id)?.running) return;
      if (result?.conversation) {
        Object.assign(conv, result.conversation, { id, messages: conv.messages });
      }
      if (Array.isArray(result?.messages)) conv.messages = result.messages;
      if (result?.workspace) {
        conv.shared.workspaceId = result.workspace.id;
        conv.shared.workspaceName = result.workspace.name;
        conv.shared.workspacePath = result.workspace.path;
      }
      conv.shared.online = true;
      conv.updatedAt = nowIso();
      this.emitState();
    } catch (error) {
      this.peerLog("conversation refresh failed", convId, errorMessage(error));
    }
  },

  schedulePeerRefresh(peerId, fn) {
    const key = `${peerId}:${fn}`;
    if (this.peerRefreshTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.peerRefreshTimers.delete(key);
      if (fn === "catalog") void this.refreshPeer(peerId);
    }, 60);
    timer.unref?.();
    this.peerRefreshTimers.set(key, timer);
  },

  onPeerEvent(event) {
    const { peerId, method, params = {} } = event || {};
    if (!peerId || !method) return;
    if (method === "peer.revoked") {
      this.peerLog("peer revoked us", peerId);
      this.peerClient.disconnect(peerId);
      this.peerStore.removePeer(peerId);
      this.peerState.delete(peerId);
      for (const [id, conv] of [...this.sharedConversations]) {
        if (conv.shared?.peerId === peerId) this.sharedConversations.delete(id);
      }
      this.onPeerDisconnected({ peerId, error: "对方已取消配对" });
      return;
    }
    if (method === "catalog.changed") {
      this.schedulePeerRefresh(peerId, "catalog");
      return;
    }
    if (method === "conversation.changed") {
      if (params.conversationId) void this.refreshSharedConversation(peerId, params.conversationId);
      else this.schedulePeerRefresh(peerId, "catalog");
      return;
    }
    if (method === "session.event") {
      const id = `peer:${peerId}:${params.conversationId}`;
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      let entry = this.runtime.get(id);
      if (!entry) {
        entry = {
          hostSessionId: `peer:${params.conversationId}`,
          turnId: params.turnId || null,
          running: true,
          bridgeId: null,
        };
        this.runtime.set(id, entry);
      }
      if (!entry.running) {
        entry.running = true;
        entry.hostSessionId = `peer:${params.conversationId}`;
        entry.bridgeId = null;
      }
      if (params.turnId) entry.turnId = params.turnId;
      conv.running = true;
      conv.status = "running";
      conv.statusText = "正在执行…";
      this.applyUpdate(conv, params.turnId, params.update);
      return;
    }
    if (method === "session.permission") {
      const conv = this.sharedConversations.get(`peer:${peerId}:${params.conversationId}`);
      if (!conv) return;
      conv.pendingPermission = {
        requestId: params.requestId,
        turnId: params.turnId,
        toolCall: params.toolCall || {},
        options: Array.isArray(params.options) ? params.options : [],
      };
      conv.updatedAt = nowIso();
      this.emitState();
      return;
    }
    if (method === "session.exited") {
      const id = `peer:${peerId}:${params.conversationId}`;
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      this.runtime.delete(id);
      if (conv.status === "running") conv.error = "Harness 进程已退出";
      else if (conv.status === "idle") conv.status = "disconnected";
      this.emitState();
      return;
    }
  },

  onPeerConnected({ peerId } = {}) {
    if (!peerId) return;
    const state = this.peerState.get(peerId) || {};
    state.status = "syncing";
    state.error = null;
    this.peerState.set(peerId, state);
    this.emitState();
    // Connecting equals "sync the owner's workspaces and conversations".
    // refreshPeer coalesces with a caller that is already awaiting it.
    void this.refreshPeer(peerId).finally(() => {
      const current = this.peerState.get(peerId);
      if (current && current.status === "syncing") {
        current.status = this.peerClient.isConnected(peerId) ? "online" : "offline";
        this.emitState();
      }
    });
  },

  onPeerDisconnected({ peerId, error } = {}) {
    const state = this.peerState.get(peerId);
    if (state) {
      state.status = "offline";
      state.error = error || null;
    }
    for (const [id, conv] of this.sharedConversations) {
      if (conv.shared?.peerId !== peerId) continue;
      if (this.runtime.get(id)?.running) {
        this.runtime.delete(id);
        conv.running = false;
        conv.status = "disconnected";
        conv.statusText = null;
        conv.pendingPermission = null;
        conv.cancelling = false;
      }
    }
    this.emitState();
  },

  // -------------------------------------------------------------------------
  // A side: request forwarding for shared conversations
  // -------------------------------------------------------------------------

  async sendSharedPrompt(conversationId, text) {
    if (typeof text !== "string" || !text.trim()) return { ok: false, error: "消息不能为空" };
    const conv = this.sharedConversations.get(conversationId);
    const ids = parsePeerConversationId(conversationId);
    if (!conv || !ids) return { ok: false, error: "共享会话不存在" };
    if (!this.peerClient.isConnected(ids.peerId)) return { ok: false, error: "对方电脑未连接，无法发送消息" };
    if (conv.shared?.mode !== "continue") {
      return { ok: false, error: "对方以只读方式共享了此工作区，不能发送消息" };
    }
    if (this.runtime.get(conversationId)?.running || conv.running) {
      return { ok: false, error: "对方电脑上此会话的回合仍在运行，请等它结束后再发送" };
    }
    const assistant = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      role: "assistant",
      blocks: [],
      at: nowIso(),
    };
    const userMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      role: "user",
      text,
      at: nowIso(),
    };
    conv.messages.push(userMessage, assistant);
    conv.error = null;
    conv.cancelling = false;
    conv.status = "running";
    conv.statusText = "正在执行…";
    conv.updatedAt = nowIso();
    this.runtime.set(conversationId, {
      hostSessionId: `peer:${ids.convId}`,
      turnId: null,
      running: true,
      bridgeId: null,
    });
    this.emitState();
    // Like the local sendPrompt, return immediately; the turn runs in the
    // background so the UI can receive streamed events and permission prompts.
    this.runSharedTurn(conversationId, ids, conv).catch(() => {});
    return { ok: true, turnId: null };
  },

  async runSharedTurn(conversationId, ids, conv) {
    try {
      const result = await this.peerClient.request(
        ids.peerId,
        "session.prompt",
        { conversationId: ids.convId, text: conv.messages[conv.messages.length - 2]?.text || "" },
        31 * 60 * 1000,
      );
      const entry = this.runtime.get(conversationId);
      if (entry) {
        entry.running = false;
        entry.turnId = null;
      }
      conv.running = false;
      conv.pendingPermission = null;
      conv.cancelling = false;
      if (result?.stopReason === "cancelled" || result?.stopReason === "canceled") {
        conv.messages.push({ id: `s-${Date.now()}`, role: "system", text: "已停止本轮生成。", at: nowIso() });
      }
      if (result?.error) {
        conv.error = result.error;
        conv.status = "error";
        conv.messages.push({
          id: `s-${Date.now()}-err`,
          role: "system",
          text: `远程执行失败：${result.error}`,
          at: nowIso(),
        });
      } else {
        conv.status = "idle";
      }
      conv.statusText = null;
      conv.updatedAt = nowIso();
      await this.refreshSharedConversation(ids.peerId, ids.convId, { skipIfRunning: false });
    } catch (error) {
      const entry = this.runtime.get(conversationId);
      if (entry) {
        entry.running = false;
        entry.turnId = null;
      }
      conv.running = false;
      conv.status = "error";
      conv.statusText = null;
      conv.error = errorMessage(error);
      conv.pendingPermission = null;
      conv.cancelling = false;
      conv.updatedAt = nowIso();
      // Resync the mirror with the owner's history so a failed/raced send does
      // not leave an optimistic user/assistant message in the local cache.
      void this.refreshSharedConversation(ids.peerId, ids.convId, { skipIfRunning: false });
      this.emitState();
    }
  },

  async cancelSharedTurn(conversationId) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: "共享会话不存在" };
    try {
      await this.peerClient.request(ids.peerId, "session.cancel", { conversationId: ids.convId }, 10000);
      conv.cancelling = true;
      conv.statusText = "正在停止…";
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async replySharedPermission(conversationId, requestId, optionId) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: "共享会话不存在" };
    const live = this.peerState.get(ids.peerId);
    if (live?.approve !== "peer") {
      return {
        ok: false,
        error: "工具审批由对方电脑确认；可在对方电脑的「附近电脑」里把审批方式改为“由对方确认”",
      };
    }
    try {
      await this.peerClient.request(
        ids.peerId,
        "session.permissionReply",
        { conversationId: ids.convId, requestId, optionId: optionId || null },
        15000,
      );
      if (conv.pendingPermission?.requestId === requestId) conv.pendingPermission = null;
      conv.updatedAt = nowIso();
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async setSharedOption(conversationId, configId, value) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: "共享会话不存在" };
    try {
      const result = await this.peerClient.request(
        ids.peerId,
        "session.setOption",
        { conversationId: ids.convId, configId, value },
        30000,
      );
      if (Array.isArray(result?.configOptions)) conv.configOptions = result.configOptions;
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  // -------------------------------------------------------------------------
  // C side: turn completion + event fan-out hooks
  // -------------------------------------------------------------------------

  waitForTurn(convId, turnId, timeoutMs = 31 * 60 * 1000) {
    const existing = this.turnResults.get(convId);
    if (existing && existing.turnId === turnId) return Promise.resolve(existing);
    return new Promise((resolve) => {
      let set = this.turnWaiters.get(convId);
      if (!set) {
        set = new Set();
        this.turnWaiters.set(convId, set);
      }
      const timer = setTimeout(() => {
        finish({ turnId, stopReason: null, error: "等待回合结束超时" });
      }, timeoutMs);
      timer.unref?.();
      const finish = (value) => {
        clearTimeout(timer);
        set.delete(entry);
        if (!set.size) this.turnWaiters.delete(convId);
        resolve(value);
      };
      const entry = { turnId, finish };
      set.add(entry);
    });
  },

  resolvePeerTurnWaiters(convId, result) {
    this.turnResults.set(convId, result);
    // Bound the cache so long-lived controllers don't accumulate results.
    if (this.turnResults.size > 200) {
      const oldest = this.turnResults.keys().next().value;
      this.turnResults.delete(oldest);
    }
    const set = this.turnWaiters.get(convId);
    if (!set) return;
    for (const waiter of [...set]) {
      if (!waiter.turnId || waiter.turnId === result.turnId) waiter.finish(result);
    }
  },
};

export { peerMethods, isPeerConversationId, parsePeerConversationId };
