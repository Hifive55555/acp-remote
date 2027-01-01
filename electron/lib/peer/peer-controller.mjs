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

import { createHash, randomUUID } from "node:crypto";
import { basename } from "node:path";
import { peerContributions, runPeerContribution, publicForm } from "./contributions.mjs";
import { PeerStore } from "./peer-store.mjs";
import { PeerServer } from "./peer-gateway.mjs";
import { PeerClient } from "./peer-client.mjs";
import { scanPeers, verifyAnnounceSignature } from "./peer-discovery.mjs";
import { t } from "../i18n.mjs";
import { validateAttachments, validateDraftOptionSelection, validateDraftOptionSelections } from "../ipc-input.mjs";
import {
  PEER_DEFAULT_PORT,
  PEER_HISTORY_MAX_BYTES,
  PeerError,
  normalizeListen,
} from "./peer-protocol.mjs";
import { LOCAL_PROFILE_ID } from "../ssh.mjs";

// Keep host access, approval and sandbox policies on the owner.
const remoteOptionIds = new Set(["model", "effort", "reasoning_effort", "thought_level"]);

function remoteOptions(conv) {
  return (conv.configOptions || []).filter(o => remoteOptionIds.has(o.id));
}

function remoteCommands(commands) {
  return Array.isArray(commands)
    ? commands.filter(c => !/^(logout|login|permissions|sandbox|approvals)$/i.test(c.name))
    : null;
}

function validateRemoteDraftOptions(input, change) {
  let selections;
  let next;
  try {
    selections = validateDraftOptionSelections(input);
    if (change !== undefined) next = validateDraftOptionSelection(change);
  } catch (error) {
    throw new PeerError("EINVAL", errorMessage(error));
  }
  if (selections.some(o => !remoteOptionIds.has(o.id)) || (next && !remoteOptionIds.has(next.id))) {
    throw new PeerError("EPERM", t("This setting is managed by the session owner"));
  }
  return { selections, change: next };
}

function commandName(text) {
  return /^\/([^\s/]+)(?=\s|$)/u.exec(text)?.[1];
}

function checkCommand(name, caps) {
  if (!Array.isArray(caps.availableCommands)) throw new PeerError("EUNSUPPORTED", t("Session commands are not available yet"));
  if (!caps.availableCommands.some(item => item.name === name)) {
    throw new PeerError("EUNSUPPORTED", t("This shared session does not support /{name}", { name }));
  }
}

const PEER_PREFIX = "peer:";
const PEER_SCAN_COOLDOWN_MS = 3000;
const PEER_REVERSE_COOLDOWN_MS = 5000;
const PEER_RECONNECT_BASE_MS = 2000;
const PEER_RECONNECT_MAX_MS = 12000;
const PEER_HISTORY_CONCURRENCY = 4;
// Idle wait for a peer turn: Host idle timeout (30 min) plus cancel grace and
// margin, reset whenever the shared conversation reports session activity.
const PEER_PROMPT_IDLE_TIMEOUT_MS = 31 * 60 * 1000;
const PEER_DRAFT_OPTIONS_TIMEOUT_MS = 30000;
// Reading history subscribes to events on that connection. Never skip the
// first read after a reconnect, even if the conversation has not changed.
const syncedHistories = new WeakMap();
const peerDraftOptionProbes = new WeakMap();

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

/**
 * Error text worth showing on the peer card when the outgoing connection
 * dropped. A plain closed connection (peer quit, network lost, listener
 * stopped) is normal; only real failures keep a message.
 */
function describePeerDisconnect(error) {
  if (!error) return null;
  const message = errorMessage(error);
  if (error?.code === "EDISCONNECTED") return null;
  if (
    /The peer connection was lost|The peer closed the connection|Not connected to the other computer|与对端的连接已断开|对端关闭了连接|尚未连接到对方电脑/.test(
      message,
    )
  ) {
    return null;
  }
  return message;
}

function nowIso() {
  return new Date().toISOString();
}

function latestPeerUserMessageAt(previous, candidate) {
  if (typeof candidate !== "string") return previous;
  const candidateTime = Date.parse(candidate);
  if (!Number.isFinite(candidateTime)) return previous;
  const previousTime = Date.parse(previous);
  return !Number.isFinite(previousTime) || candidateTime > previousTime ? candidate : previous;
}

function peerHistoryUserMessageAt(conv, history) {
  const fromSummary = latestPeerUserMessageAt(conv.lastUserMessageAt, history?.conversation?.lastUserMessageAt);
  // Older peers send timestamps only in the message history.
  const lastUserMessage = Array.isArray(history?.messages)
    ? history.messages.findLast((message) => message?.role === "user")
    : null;
  return latestPeerUserMessageAt(fromSummary, lastUserMessage?.at);
}

/**
 * Merge a history snapshot with chunks that arrived while the request was in
 * flight. A peer can stream the first update before conversation.history
 * returns, so replacing the snapshot would regress the live assistant block.
 * Preserve message order from history, keep local-only optimistic messages,
 * and prefer the richer version when both sides have the same message id.
 */
function mergePeerHistoryMessages(current, incoming) {
  const live = Array.isArray(current) ? current : [];
  const snapshot = Array.isArray(incoming) ? incoming : [];
  if (!live.length) return snapshot;
  if (!snapshot.length) return live;
  // Very old peers may omit message IDs. Keep a richer live snapshot in that
  // case so a short history response cannot erase already streamed output.
  const hasLiveIds = live.some((message) => typeof message?.id === "string");
  const hasSnapshotIds = snapshot.some((message) => typeof message?.id === "string");
  if ((!hasLiveIds || !hasSnapshotIds) && live.length >= snapshot.length) return live;
  const currentById = new Map(
    live
      .filter((message) => typeof message?.id === "string")
      .map((message) => [message.id, message]),
  );
  const seen = new Set();
  const merged = snapshot.map((message) => {
    if (!message || typeof message.id !== "string") return message;
    seen.add(message.id);
    const existing = currentById.get(message.id);
    if (!existing) return message;
    let existingSize = 0;
    let snapshotSize = 0;
    try {
      existingSize = JSON.stringify(existing).length;
      snapshotSize = JSON.stringify(message).length;
    } catch {
      /* fall through to the snapshot */
    }
    return existingSize >= snapshotSize ? existing : message;
  });
  for (const message of live) {
    if (message && typeof message.id === "string" && !seen.has(message.id)) merged.push(message);
  }
  return merged;
}

/** Normalize an owner's forwarded `session.question` payload for the mirror. */
function normalizePeerQuestion(params = {}) {
  if (typeof params.requestId !== "string" || !params.requestId) return null;
  const schema = params.requestedSchema;
  return {
    requestId: params.requestId,
    turnId: typeof params.turnId === "string" ? params.turnId : null,
    mode: "form",
    message: typeof params.message === "string" && params.message ? params.message : t("Your answer is needed"),
    requestedSchema:
      schema && typeof schema === "object" && !Array.isArray(schema)
        ? schema
        : { type: "object", properties: {} },
    toolCallId: typeof params.toolCallId === "string" ? params.toolCallId : null,
  };
}

function normalizeFilesSide(value) {
  return value === "B" ? "B" : "A";
}

/**
 * Message count of a conversation as seen by the peer layer. Uses the
 * controller's lazy count helper (loading the log only when legacy metadata
 * lacks messageCount) and falls back to the in-memory array for lightweight
 * objects used in unit tests.
 */
function peerConversationMessageCount(owner, conv) {
  if (owner && typeof owner.conversationMessageCount === "function") {
    const count = owner.conversationMessageCount(conv, { load: true });
    if (typeof count === "number") return count;
  }
  return Array.isArray(conv?.messages) ? conv.messages.length : 0;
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

/**
 * Bound a conversation history to `maxBytes` of serialized messages, keeping
 * the most recent messages. Returns the kept messages and whether older ones
 * were dropped, so a long conversation cannot exceed the peer frame limit.
 */
export function boundConversationHistory(messages, maxBytes = PEER_HISTORY_MAX_BYTES) {
  const list = Array.isArray(messages) ? messages : [];
  const kept = [];
  let bytes = 0;
  let truncated = false;
  for (let i = list.length - 1; i >= 0; i--) {
    let size;
    try {
      size = Buffer.byteLength(JSON.stringify(list[i]), "utf8");
    } catch {
      size = 0;
    }
    if (bytes + size > maxBytes) {
      // Always return at least the newest message so the UI shows something.
      if (!kept.length) {
        kept.unshift(list[i]);
        truncated = i > 0;
      } else {
        truncated = true;
      }
      break;
    }
    kept.unshift(list[i]);
    bytes += size;
  }
  return { messages: kept, truncated };
}

const peerMethods = {
  peerContributions,
  runPeerContribution,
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
    this.peerClient = new PeerClient({ store: this.peerStore, log, getListen: () => this.peerLocalListen() });
    /** Outgoing (me -> peer) state: peerId -> { status, error, hostName, harnesses, workspaces, shareMode, approve, lastSeenAt } */
    this.peerState = new Map();
    /**
     * Peers whose outgoing auto-reconnect is paused:
     *   "manual"   - our user clicked "断开" on "我访问对方";
     *   "detached" - the peer cut our inbound access ("对方访问我" on its side).
     * A "detached" pause may be lifted by that peer's explicit peer.reconnect
     * request; a "manual" pause only by our own "重新连接" or an app restart.
     */
    this.peerPausedOutgoing = new Map();
    /** peerId -> last auto-reverse attempt timestamp (guards against storms). */
    this.peerReverseAttempts = new Map();
    /** A side: "peer:<peerId>:<convId>" -> shared conversation object (with messages) */
    this.sharedConversations = new Map();
    /** A side: peerId -> discovered entry */
    this.discoveredPeers = new Map();
    this.peerRefreshTimers = new Map();
    /** A side: peerId -> in-flight refresh promise (coalesces concurrent syncs) */
    this.peerRefreshPromises = new Map();
    /** A side: conversations whose full mirrored history is already loaded. */
    this.peerHistoryLoaded = new Map();
    /**
     * Android/gateway mirrors fetch shared histories on demand. Eagerly
     * fetching every conversation history over the single gateway link can
     * exceed its buffers and drop the connection during catalog sync.
     */
    this.peerLazyHistory = false;
    /**
     * C side: conversationId -> Set<peerId> of peers that attached (explicitly
     * or by fetching history). Session events are only broadcast to peers in
     * this set, so a peer cannot observe conversations it never pulled.
     */
    this.peerAttachments = new Map();
    /**
     * Guest-side per-conversation mutation sequence. A history request captures
     * this before awaiting the response; if live events changed the mirror in
     * the meantime, stale summary fields (running/pending interactions/status)
     * must not overwrite the newer live state.
     */
    this.peerConversationLive = new Map();
    /** Guest-side operations waiting for a peer connection. Each operation
     * carries a stable id so replay after reconnect is idempotent. */
    this.peerActionQueues = new Map();
    this.peerActionFlushes = new Set();
    /** Owner-side replay journal, keyed by peer identity and operation id. */
    this.peerOperationResults = new Map();
    /** peerId -> { attempt, timer } for outgoing reconnect with backoff. */
    this.peerReconnectStates = new Map();
    this.peerDisposed = false;
    /** Scan mutex/cooldown so back-to-back scans cannot flood the LAN. */
    this.peerScanAt = 0;
    this.peerScanInFlight = false;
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
      // Start the listener right away and remember the promise so startup
      // auto-connect can wait for it: the hello handshake must announce the
      // real listening endpoint, otherwise the peer thinks we are not
      // listening and does not dial back.
      this.peerServerReady = Promise.resolve()
        .then(() => this.syncPeerServer())
        .catch((error) => this.peerLog("start failed", errorMessage(error)));
    }
  },

  disposePeer() {
    this.peerDisposed = true;
    for (const timer of this.peerRefreshTimers.values()) clearTimeout(timer);
    this.peerRefreshTimers.clear();
    this.peerRefreshPromises.clear();
    for (const state of this.peerReconnectStates?.values() || []) {
      if (state.timer) clearTimeout(state.timer);
    }
    this.peerReconnectStates?.clear();
    this.peerPausedOutgoing?.clear();
    this.peerReverseAttempts?.clear();
    this.peerActionQueues?.clear();
    this.peerActionFlushes?.clear();
    this.peerOperationResults?.clear();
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

  /**
   * This computer's own listening endpoint, as announced to paired peers.
   * `enabled` reflects the actual listener, not just the saved setting.
   */
  peerLocalListen() {
    const port = Number(this.peerServer?.boundPort) || Number(this.peerStore.settings.port) || 45872;
    return { enabled: Boolean(this.peerServer), port };
  },

  peerWorkspaces() {
    const map = new Map();
    for (const conv of this.state.conversations) {
      const key = workspaceKeyForConversation(conv);
      const path = conversationWorkspacePath(conv);
      let ws = map.get(key);
      if (!ws) {
        const host = this.connectionFor(conv.profileId);
        ws = {
          id: workspaceIdForKey(key),
          name: basename(path) || conv.title || t("Workspace"),
          path,
          machine: conv.local ? t("This computer") : conv.hostName || t("Server"),
          profileId: conv.profileId,
          harnesses: (host?.status === "online" ? host.info?.harnesses || [] : []).map(({id, kind, name, available, creatable}) =>
            ({ id, kind, name, available: Boolean(available), creatable: creatable !== false })),
          forms: [],
          conversationCount: 0,
          updatedAt: conv.updatedAt || nowIso(),
        };
        map.set(key, ws);
      }
      for (const form of this.peerContributions(conv, "create")) {
        if (!ws.forms.some(f => f.key === form.key)) ws.forms.push({ ...form, conversationId: conv.id });
      }
      ws.conversationCount += 1;
      if ((conv.updatedAt || "") > ws.updatedAt) ws.updatedAt = conv.updatedAt;
    }
    return [...map.values()];
  },

  peerCapabilities(conv) {
    const rt = this.runtime.get(conv.id);
    const active = Boolean(rt?.hostSessionId);
    const commands = active ? rt.availableCommands : null;
    return {
      capabilityVersion: 1,
      hostSessionActive: active,
      availableCommands: remoteCommands(commands),
      promptCapabilities: active ? rt.promptCapabilities ?? null : null,
      configOptions: remoteOptions(conv),
      peerActions: this.peerContributions(conv, "session"),
    };
  },

  publishPeerCapabilities(conv) {
    if (!this.peerServer || conv.shared || !this.peerAttachments.get(conv.id)?.size) return;
    this.broadcastPeerEvent("session.capabilities", { conversationId: conv.id, capabilities: this.peerCapabilities(conv) });
  },

  peerConversationSummary(conv) {
    // Copy metadata without touching the lazy `messages` getter; the count is
    // resolved explicitly (loading the history only if the legacy metadata
    // predates messageCount).
    const meta = {};
    for (const key of Object.keys(conv)) {
      // Unread and pin state are per viewer; the guest tracks its own.
      if (key === "messages" || key === "unread" || key === "pinned") continue;
      meta[key] = conv[key];
    }
    const rt = this.runtime.get(conv.id);
    return {
      ...meta,
      workspaceId: workspaceIdForKey(workspaceKeyForConversation(conv)),
      running: Boolean(rt?.running),
      blockedReason: this.conversationBlockedReason(conv),
      messageCount: peerConversationMessageCount(this, conv),
      ...this.peerCapabilities(conv),
    };
  },

  peerActiveInfo() {
    const online = [...this.connections.values()].filter((rt) => rt.status === "online" && rt.info);
    const primary = this.activeConnection() || online[0] || null;
    const seen = new Set();
    const harnesses = [];
    for (const rt of online) {
      for (const h of rt.info?.harnesses || []) {
        if (h.creatable === false) continue;
        const key = `${h.id}\u0000${h.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        harnesses.push({
          id: h.id,
          kind: h.kind,
          name: h.name,
          available: Boolean(h.available),
        });
      }
    }
    return {
      hostName: primary?.info?.hostname || null,
      harnesses,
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
      workspaces: this.peerStore.settings.shareMode === "off" ? [] : this.peerWorkspaces(),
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

  peerPermissionPolicy(peerId) {
    const peer = peerId ? this.peerStore.getPeer(peerId) : null;
    return {
      shareMode: this.peerStore.settings.shareMode,
      approve: peer?.approve === "peer" ? "peer" : "owner",
    };
  },

  /**
   * Evaluate an existing paired-peer permission through the core Grant path.
   * The policy is still configured by the existing share-mode / approval UI;
   * this keeps Beta10 behavior identical while exercising signed grants.
   */
  authorizePeerAction(peerId, action) {
    const policy = this.peerPermissionPolicy(peerId);
    if (peerId && typeof this.network?.authorizePeerAction === "function") {
      return this.network.authorizePeerAction(peerId, action, policy);
    }
    // Lightweight controller doubles in unit tests may not construct a
    // NetworkService; mirror the same policy rules without signing a grant.
    const shareMode = policy.shareMode;
    const readable = shareMode === "read" || shareMode === "continue";
    if (
      action === "conversation.read" ||
      action === "workspace.read" ||
      action === "catalog.read" ||
      action === "conversation.attach" ||
      action === "conversation.detach"
    ) {
      return { ok: readable, reason: "policy-fallback" };
    }
    if (
      action === "conversation.write" ||
      action === "conversation.create" ||
      action === "session.prompt" ||
      action === "session.cancel" ||
      action === "session.setOption"
    ) {
      return { ok: shareMode === "continue", reason: "policy-fallback" };
    }
    if (action === "session.approve" || action === "session.question") {
      return {
        ok: shareMode === "continue" && policy.approve === "peer",
        reason: "policy-fallback",
      };
    }
    return { ok: readable, reason: "policy-fallback" };
  },

  requirePeerAction(peerId, action, message) {
    const decision = this.authorizePeerAction(peerId, action);
    if (!decision.ok) {
      throw new PeerError(
        "EPERM",
        t(message || "The other computer is not sharing"),
      );
    }
    return decision;
  },

  /**
   * Resolve a locally-owned conversation a peer is asking about, enforcing the
   * share policy on the listener side (not only in the UI). `write` requires
   * the "continue" share mode; read-only peers are refused here directly.
   */
  peerSharedConversation(params = {}, { write = false, peerId = null } = {}) {
    const conv = this.findConversation(params?.conversationId);
    if (!conv) throw new PeerError("ENOENT", t("Conversation not found"));
    const shareMode = this.peerStore.settings.shareMode;
    if (shareMode === "off") throw new PeerError("EPERM", t("The other computer is not sharing"));
    if (write && shareMode !== "continue") {
      throw new PeerError("EPERM", t("The other computer shared this workspace as read-only, so this action is not allowed"));
    }
    if (peerId) {
      const decision = this.authorizePeerAction(
        peerId,
        write ? "conversation.write" : "conversation.read",
      );
      if (!decision.ok) {
        if (write) {
          throw new PeerError("EPERM", t("The other computer shared this workspace as read-only, so this action is not allowed"));
        }
        throw new PeerError("EPERM", t("The other computer is not sharing"));
      }
    }
    return conv;
  },

  peerConversationHistory(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { peerId: ctx?.peerId });
    const summary = this.peerConversationSummary(conv);
    const path = conversationWorkspacePath(conv);
    const history = boundConversationHistory(conv.messages || []);
    // Fetching history subscribes the peer to this conversation's events; the
    // guest flow pulls history for every shared conversation after connect.
    if (ctx?.peerId) this.attachPeerConversation(conv.id, ctx.peerId);
    return {
      conversationId: conv.id,
      conversation: summary,
      workspace: {
        id: summary.workspaceId,
        name: basename(path) || conv.title || t("Workspace"),
        path,
      },
      messages: history.messages,
      truncated: history.truncated,
      messageCount: peerConversationMessageCount(this, conv),
    };
  },

  attachPeerConversation(conversationId, peerId) {
    if (!conversationId || !peerId) return;
    let set = this.peerAttachments.get(conversationId);
    if (!set) {
      set = new Set();
      this.peerAttachments.set(conversationId, set);
    }
    set.add(peerId);
  },

  markPeerConversationLive(conversationId) {
    if (!conversationId) return;
    if (!this.peerConversationLive) this.peerConversationLive = new Map();
    this.peerConversationLive.set(conversationId, (this.peerConversationLive.get(conversationId) || 0) + 1);
  },

  peerConversationLiveSeq(conversationId) {
    return this.peerConversationLive?.get(conversationId) || 0;
  },

  /**
   * Apply an owner history summary to a guest mirror without clobbering state
   * that live peer events updated while the history request was in flight.
   */
  applyPeerHistorySummary(conv, summary, liveSeqBefore) {
    if (!summary || typeof summary !== "object") return;
    const liveChanged = this.peerConversationLiveSeq(conv.id) !== liveSeqBefore;
    const preserved = liveChanged
      ? {
          status: conv.status,
          statusText: conv.statusText,
          running: conv.running,
          error: conv.error,
          errorCode: conv.errorCode,
          errorInfo: conv.errorInfo,
          cancelling: conv.cancelling,
          pendingPermission: conv.pendingPermission,
          pendingQuestions: conv.pendingQuestions,
          updatedAt: conv.updatedAt,
          unread: conv.unread,
          pinned: conv.pinned,
          messageCount: conv.messageCount,
          configOptions: conv.configOptions,
          availableCommands: conv.availableCommands,
          promptCapabilities: conv.promptCapabilities,
          peerActions: conv.peerActions,
          hostSessionActive: conv.hostSessionActive,
        }
      : null;
    Object.assign(conv, summary, { id: conv.id, messages: conv.messages });
    if (preserved) Object.assign(conv, preserved);
  },

  peerAttach(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { peerId: ctx?.peerId });
    this.attachPeerConversation(conv.id, ctx?.peerId);
    return { ok: true, conversationId: conv.id, shareMode: this.peerStore.settings.shareMode, capabilities: this.peerCapabilities(conv) };
  },

  peerDetach(params = {}, ctx = {}) {
    const set = this.peerAttachments.get(params.conversationId);
    if (set) {
      set.delete(ctx?.peerId);
      if (!set.size) this.peerAttachments.delete(params.conversationId);
    }
    return { ok: true };
  },

  async peerSessionCapabilities(params, ctx) {
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    if (!this.runtime.get(conv.id)?.hostSessionId) {
      const result = await this.connectSession(conv.id);
      if (!result.ok) throw new PeerError("EINVAL", result.error);
    }
    this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    this.attachPeerConversation(conv.id, ctx?.peerId);
    return this.peerCapabilities(conv);
  },

  async connectSharedSession(id) {
    const conv = this.sharedConversations.get(id);
    const ids = parsePeerConversationId(id);
    if (!ids || conv?.capabilityVersion !== 1 || conv.shared.mode !== "continue") {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    try {
      const connection = this.peerClient.connection(ids.peerId);
      const caps = await this.peerClient.request(ids.peerId, "session.capabilities", { conversationId: ids.convId }, 60000);
      if (!connection || this.peerClient.connection(ids.peerId) !== connection || !this.sharedConversations.has(id)) {
        throw new Error(t("Conversation disconnected"));
      }
      this.applySharedCapabilities(this.sharedConversations.get(id), caps);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  applySharedCapabilities(conv, caps) {
    if (caps?.capabilityVersion !== 1) return;
    for (const key of ["hostSessionActive", "availableCommands", "promptCapabilities", "configOptions", "peerActions"]) {
      conv[key] = caps[key];
    }
    this.emitState();
  },

  async peerSessionPrompt(params = {}, ctx = {}) {
    const opId = typeof params.opId === "string" && params.opId ? params.opId : null;
    if (!opId || !ctx?.peerId) return this.peerSessionPromptOnce(params, ctx);
    const key = `${ctx.peerId}:prompt:${opId}`;
    const existing = this.peerOperationResults.get(key);
    if (existing) return existing;
    const promise = this.peerSessionPromptOnce(params, ctx);
    this.peerOperationResults.set(key, promise);
    promise.catch(() => {
      this.peerOperationResults.delete(key);
    }).finally(() => {
      if (this.peerOperationResults.size > 512) {
        const first = this.peerOperationResults.keys().next().value;
        this.peerOperationResults.delete(first);
      }
    });
    return promise;
  },

  async peerSessionPromptOnce(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    // A prompt can arrive before the guest's async conversation.attach
    // request; subscribe the requesting peer here so permission/question
    // prompts and streamed updates are not dropped while the turn runs.
    if (ctx?.peerId) this.attachPeerConversation(conv.id, ctx.peerId);
    let attachments;
    try {
      attachments = validateAttachments(params.attachments);
    } catch (error) {
      throw new PeerError("EINVAL", errorMessage(error));
    }
    if (typeof params.text !== "string" || (!params.text.trim() && !attachments.length)) {
      throw new PeerError("EINVAL", t("Message cannot be empty"));
    }
    const name = commandName(params.text.trimStart());
    if (name) {
      await this.peerSessionCapabilities(params, ctx);
      this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
      checkCommand(name, this.peerCapabilities(conv));
    }
    const result = await this.sendPrompt(conv.id, params.text, attachments);
    if (!result.ok) {
      const code = /运行|busy|running/i.test(result.error || "") ? "EBUSY" : "EINVAL";
      throw new PeerError(code, result.error || t("Failed to send"));
    }
    const outcome = await this.waitForTurn(conv.id, result.turnId, PEER_PROMPT_IDLE_TIMEOUT_MS);
    return { turnId: result.turnId, stopReason: outcome.stopReason ?? null, error: outcome.error || null };
  },

  async peerSessionCancel(params = {}, ctx = {}) {
    const opId = typeof params.opId === "string" && params.opId ? params.opId : null;
    if (opId) {
      const key = `${ctx?.peerId || ""}:cancel:${opId}`;
      const existing = this.peerOperationResults.get(key);
      if (existing) return existing;
      const promise = this.peerSessionCancelOnce(params, ctx);
      this.peerOperationResults.set(key, promise);
      promise.catch(() => this.peerOperationResults.delete(key));
      return promise;
    }
    return this.peerSessionCancelOnce(params, ctx);
  },

  async peerSessionCancelOnce(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    const result = await this.cancelTurn(conv.id);
    if (!result.ok) throw new PeerError("EINVAL", result.error || t("Failed to cancel"));
    return { ok: true };
  },

  async peerSessionPermissionReply(params = {}, ctx = {}) {
    const opId = typeof params.opId === "string" && params.opId ? params.opId : null;
    if (opId && ctx?.peerId) {
      const key = `${ctx.peerId}:permission:${opId}`;
      const existing = this.peerOperationResults.get(key);
      if (existing) return existing;
      const promise = this.peerSessionPermissionReplyOnce(params, ctx);
      this.peerOperationResults.set(key, promise);
      promise.catch(() => this.peerOperationResults.delete(key));
      return promise;
    }
    return this.peerSessionPermissionReplyOnce(params, ctx);
  },

  async peerSessionPermissionReplyOnce(params = {}, ctx = {}) {
    // Approval requires the conversation to still be shared for continuation
    // and the peer to be the delegated approver; read-only shares cannot
    // approve tool calls even if approval was delegated earlier.
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    this.requirePeerAction(
      ctx?.peerId,
      "session.approve",
      "Tool approvals are confirmed on the other computer. On that computer, open “Nearby computers → Paired computers → Other computer accessing me” and change it to “The other computer can approve tools”.",
    );
    const result = await this.replyPermission(conv.id, params.requestId, params.optionId ?? null);
    if (!result.ok) throw new PeerError("EINVAL", result.error || t("Failed to approve"));
    return { ok: true };
  },

  async peerSessionQuestionReply(params = {}, ctx = {}) {
    const opId = typeof params.opId === "string" && params.opId ? params.opId : null;
    if (opId && ctx?.peerId) {
      const key = `${ctx.peerId}:question:${opId}`;
      const existing = this.peerOperationResults.get(key);
      if (existing) return existing;
      const promise = this.peerSessionQuestionReplyOnce(params, ctx);
      this.peerOperationResults.set(key, promise);
      promise.catch(() => this.peerOperationResults.delete(key));
      return promise;
    }
    return this.peerSessionQuestionReplyOnce(params, ctx);
  },

  async peerSessionQuestionReplyOnce(params = {}, ctx = {}) {
    // Answers require the conversation to still be shared for continuation and
    // the peer to be the delegated approver, same policy as tool approval.
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    this.requirePeerAction(
      ctx?.peerId,
      "session.question",
      "Questions are confirmed on the other computer. On that computer, open “Nearby computers → Paired computers → Other computer accessing me” and change it to “The other computer can approve tools”.",
    );
    const result = await this.replyQuestion(
      conv.id,
      params.requestId,
      params.action,
      params.content,
    );
    if (!result.ok) throw new PeerError("EINVAL", result.error || t("Failed to answer"));
    return { ok: true };
  },

  async peerSessionSetOption(params = {}, ctx = {}) {
    const opId = typeof params.opId === "string" && params.opId ? params.opId : null;
    if (opId) {
      const key = `${ctx?.peerId || ""}:option:${opId}`;
      const existing = this.peerOperationResults.get(key);
      if (existing) return existing;
      const promise = this.peerSessionSetOptionOnce(params, ctx);
      this.peerOperationResults.set(key, promise);
      promise.catch(() => this.peerOperationResults.delete(key));
      return promise;
    }
    return this.peerSessionSetOptionOnce(params, ctx);
  },

  async peerSessionSetOptionOnce(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    const allowed = () => remoteOptions(conv).some(o => o.id === params.configId && o.choices?.some(c => c.value === params.value));
    if (!allowed()) throw new PeerError("EPERM", t("This setting is managed by the session owner"));
    await this.peerSessionCapabilities(params, ctx);
    this.peerSharedConversation(params, { write: true, peerId: ctx?.peerId });
    if (!allowed()) throw new PeerError("EPERM", t("This setting is managed by the session owner"));
    const result = await this.setOption(conv.id, params.configId, params.value);
    if (!result.ok) throw new PeerError("EINVAL", result.error || t("Failed to apply the setting"));
    return { ok: true, configOptions: remoteOptions(conv) };
  },

  async peerReadAttachment(params = {}, ctx = {}) {
    const conv = this.peerSharedConversation(params, { peerId: ctx?.peerId });
    if (typeof params.attachmentId !== "string" || !params.attachmentId) {
      throw new PeerError("EINVAL", t("Missing attachment"));
    }
    const result = await this.readMessageAttachment(conv.id, params.attachmentId);
    if (!result?.ok) throw new PeerError("ENOENT", result?.error || t("Attachment not found"));
    return result;
  },

  peerConversationCreateTarget(params, ctx = {}) {
    if (this.peerStore.settings.shareMode !== "continue") {
      throw new PeerError("EPERM", t("The other computer shared this workspace as read-only, so a new conversation cannot be created"));
    }
    this.requirePeerAction(
      ctx?.peerId,
      "conversation.create",
      "The other computer shared this workspace as read-only, so a new conversation cannot be created",
    );
    const ws = this.peerWorkspaces().find((w) => w.id === params.workspaceId);
    if (!ws) throw new PeerError("ENOENT", t("The shared workspace does not exist"));
    const targetRt = this.connectionFor(ws.profileId);
    if (!targetRt || targetRt.status !== "online" || !targetRt.agent) {
      throw new PeerError(
        "EUNSUPPORTED",
        t("The sharing computer is not connected to the server that hosts this workspace. Ask it to connect to that server first."),
      );
    }
    const sibling = this.state.conversations.find(
      (conv) => workspaceIdForKey(workspaceKeyForConversation(conv)) === ws.id,
    );
    const targetHarnesses = targetRt.info?.harnesses || [];
    const available = targetHarnesses.filter(h => h.available && h.creatable !== false);
    const harnessId = params.harnessId
      ? available.find(h => h.id === params.harnessId)?.id
      : (available.find(h => h.id === sibling?.harnessId) || available[0])?.id;
    if (!harnessId) throw new PeerError("EINVAL", t("Select a Harness"));
    const target = { harnessId, profileId: ws.profileId, title: params.title };
    if (ws.profileId === LOCAL_PROFILE_ID) {
      return { ...target, localWorkspace: ws.path, filesSide: "A", envAllow: "A" };
    }
    if (sibling && normalizeFilesSide(sibling.filesSide) === "B") {
      return {
        ...target,
        remoteWorkspace: ws.path,
        filesSide: "B",
        envAllow: "B",
      };
    }
    return { ...target, localWorkspace: ws.path, filesSide: "A", envAllow: sibling?.envAllow || "AB" };
  },

  async peerConfigureConversation(params = {}, ctx = {}) {
    const target = this.peerConversationCreateTarget(params, ctx);
    const { selections, change } = validateRemoteDraftOptions(params.selections, params.change);
    let probes = peerDraftOptionProbes.get(this);
    if (!probes) peerDraftOptionProbes.set(this, probes = new Set());
    if (probes.has(ctx.peerId)) {
      throw new PeerError("EBUSY", t("Too many Harness option requests. Try again in a moment."));
    }
    probes.add(ctx.peerId);
    try {
      const result = await this.configureNewConversation(target, selections, change);
      this.peerConversationCreateTarget(params, ctx);
      if (!result.ok) throw new PeerError("EINTERNAL", result.error || t("Failed to apply the setting"));
      return {
        ok: true,
        configOptions: remoteOptions(result),
        ...(Array.isArray(result.availableCommands)
          ? { availableCommands: remoteCommands(result.availableCommands) ?? [] }
          : {}),
        ...(result.promptCapabilities ? { promptCapabilities: result.promptCapabilities } : {}),
        ...(result.agentInfo ? { agentInfo: result.agentInfo } : {}),
      };
    } finally {
      probes.delete(ctx.peerId);
    }
  },

  async peerCreateConversation(params = {}, ctx = {}) {
    const target = this.peerConversationCreateTarget(params, ctx);
    const { selections } = validateRemoteDraftOptions(params.initialOptions);
    const result = await this.createConversation({ ...target, initialOptions: selections });
    if (!result.ok) throw new PeerError("EINTERNAL", result.error || t("Failed to create the conversation"));
    return { conversationId: result.id };
  },

  peerHandlers() {
    return {
      "peer.info": (params, ctx) => this.peerInfo(ctx),
      "peer.endpoint": (params, ctx) => this.peerEndpoint(params, ctx),
      "peer.reconnect": (params, ctx) => this.peerReconnect(params, ctx),
      "catalog.pull": (params, ctx) => this.peerCatalog(ctx),
      "conversation.history": (params, ctx) => this.peerConversationHistory(params, ctx),
      "conversation.attach": (params, ctx) => this.peerAttach(params, ctx),
      "conversation.detach": (params, ctx) => this.peerDetach(params, ctx),
      "contribution.invoke": (params, ctx) => this.runPeerContribution(params, ctx),
      "session.capabilities": (params, ctx) => this.peerSessionCapabilities(params, ctx),
      "session.prompt": (params, ctx) => this.peerSessionPrompt(params, ctx),
      "session.cancel": (params, ctx) => this.peerSessionCancel(params, ctx),
      "session.permissionReply": (params, ctx) => this.peerSessionPermissionReply(params, ctx),
      "session.questionReply": (params, ctx) => this.peerSessionQuestionReply(params, ctx),
      "session.setOption": (params, ctx) => this.peerSessionSetOption(params, ctx),
      "conversation.attachment": (params, ctx) => this.peerReadAttachment(params, ctx),
      "conversation.configure": (params, ctx) => this.peerConfigureConversation(params, ctx),
      "conversation.create": (params, ctx) => this.peerCreateConversation(params, ctx),
      "workspace.list": (params, ctx) => this.peerWorkspaceList(params, ctx),
      "workspace.read": (params, ctx) => this.peerWorkspaceRead(params, ctx),
    };
  },

  async peerWorkspaceList(params = {}, ctx = {}) {
    if (this.peerStore.settings.shareMode === "off") {
      throw new PeerError("EPERM", t("The other computer is not sharing"));
    }
    this.requirePeerAction(ctx?.peerId, "workspace.read", "The other computer is not sharing");
    const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId : "";
    const conv = this.state.conversations.find(
      (item) => workspaceIdForKey(workspaceKeyForConversation(item)) === workspaceId,
    );
    if (!conv) throw new PeerError("ENOENT", t("Workspace does not exist"));
    const result = await this.listWorkspaceFiles(
      conv.id,
      typeof params.path === "string" ? params.path : "",
    );
    if (!result.ok) throw new PeerError("EIO", result.error || t("Failed to list workspace files"));
    return { path: result.path ?? "", entries: result.entries ?? [] };
  },

  async peerWorkspaceRead(params = {}, ctx = {}) {
    if (this.peerStore.settings.shareMode === "off") {
      throw new PeerError("EPERM", t("The other computer is not sharing"));
    }
    this.requirePeerAction(ctx?.peerId, "workspace.read", "The other computer is not sharing");
    if (typeof params.path !== "string" || !params.path.trim()) {
      throw new PeerError("EINVAL", t("Missing file path"));
    }
    const workspaceId = typeof params.workspaceId === "string" ? params.workspaceId : "";
    const conv = this.state.conversations.find(
      (item) => workspaceIdForKey(workspaceKeyForConversation(item)) === workspaceId,
    );
    if (!conv) throw new PeerError("ENOENT", t("Workspace does not exist"));
    const result = await this.readWorkspaceFile(conv.id, params.path);
    if (!result.ok) throw new PeerError("EIO", result.error || t("Failed to read the workspace file"));
    return { file: result.file };
  },

  sharedWorkspaceContext(conversationId) {
    const conv = this.sharedConversations?.get(conversationId);
    if (!conv) return { ok: false, error: t("The shared conversation does not exist") };
    const shared = conv.shared || {};
    if (!shared.peerId || !shared.workspaceId) {
      return {
        ok: false,
        error: t("The shared workspace information is incomplete. Refresh the peer catalog and try again."),
      };
    }
    if (!shared.online || !this.peerClient?.isConnected(shared.peerId)) {
      return {
        ok: false,
        error: t("The other computer ({name}) is offline, so shared files cannot be read", {
          name: shared.peerName || t("the other computer"),
        }),
      };
    }
    return { ok: true, peerId: shared.peerId, workspaceId: shared.workspaceId };
  },

  async listSharedWorkspaceFiles(conversationId, relativePath = "") {
    const ctx = this.sharedWorkspaceContext(conversationId);
    if (!ctx.ok) return ctx;
    try {
      const result = await this.peerClient.request(
        ctx.peerId,
        "workspace.list",
        { workspaceId: ctx.workspaceId, path: typeof relativePath === "string" ? relativePath : "" },
        30000,
      );
      return {
        ok: true,
        path: result?.path ?? "",
        entries: Array.isArray(result?.entries) ? result.entries : [],
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async readSharedWorkspaceFile(conversationId, relativePath) {
    if (typeof relativePath !== "string" || !relativePath.trim()) {
      return { ok: false, error: t("Missing file path") };
    }
    const ctx = this.sharedWorkspaceContext(conversationId);
    if (!ctx.ok) return ctx;
    try {
      const result = await this.peerClient.request(
        ctx.peerId,
        "workspace.read",
        { workspaceId: ctx.workspaceId, path: relativePath },
        30000,
      );
      return { ok: true, file: result?.file };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  /**
   * The other computer announces its listening endpoint over the authenticated
   * channel (or updated it after turning listening on/off). Remember it so we
   * can dial back, and turn the reverse direction on automatically.
   */
  peerEndpoint(params = {}, ctx = {}) {
    const peerId = ctx?.peerId;
    if (!peerId || !this.peerStore.getPeer(peerId)) {
      throw new PeerError("ENOTRUSTED", t("This computer is not paired yet."));
    }
    this.applyPeerListen(peerId, params.listen, ctx.address);
    this.maybeAutoReverse(peerId);
    this.emitState();
    return { ok: true };
  },

  /** The other computer asks us to connect back to it (its incoming direction). */
  peerReconnect(params = {}, ctx = {}) {
    const peerId = ctx?.peerId;
    if (!peerId || !this.peerStore.getPeer(peerId)) {
      throw new PeerError("ENOTRUSTED", t("This computer is not paired yet."));
    }
    this.maybeAutoReverse(peerId, { force: true });
    this.emitState();
    return { ok: true };
  },

  async syncPeerServer() {
    const want = Boolean(this.peerStore.settings.enabled);
    const hadServer = Boolean(this.peerServer);
    const beforePort = Number(this.peerServer?.boundPort) || 0;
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
          getListen: () => this.peerLocalListen(),
        });
        server.on("state", () => this.emitState());
        server.on("connected", ({ peerId } = {}) => {
          this.emitState();
          this.broadcastPeerEvent("catalog.changed", {});
          // The other computer just dialed us. If it reported that it is
          // listening/sharing too, connect back so both directions are up.
          this.maybeAutoReverse(peerId);
        });
        server.on("disconnected", () => this.emitState());
        server.on("paired", () => this.emitState());
        // Events sent by an inbound peer's client over the encrypted channel.
        server.on("peer-event", ({ peerId, address, method, params } = {}) => {
          this.onPeerInboundEvent(peerId, method, params || {}, address || "");
        });
        this.peerServer = server;
        try {
          await server.start();
          await server.refresh();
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
      await this.peerServer.refresh();
    }
    const lastPort = Number(this.peerServer?.boundPort) || 0;
    if (hadServer !== Boolean(this.peerServer) || beforePort !== lastPort) {
      // Our own listening endpoint changed: tell paired peers so they can
      // connect back / update the port saved for us.
      void this.notifyPeerEndpoints();
    }
    this.network?.refreshLocalNode?.();
    this.emitState();
  },

  /** Announce this computer's current listening endpoint to paired peers. */
  async notifyPeerEndpoints() {
    const listen = this.peerLocalListen();
    for (const peerId of [...this.peerClient.connections.keys()]) {
      if (!this.peerClient.isConnected(peerId)) continue;
      this.peerClient.request(peerId, "peer.endpoint", { listen }, 5000).catch(() => {});
    }
    if (!this.peerServer) return;
    for (const peerId of this.peerServer.connectedPeerIds()) {
      try {
        this.peerServer.sendEvent(peerId, "peer.endpoint", { listen });
      } catch {
        /* ignore */
      }
    }
  },

  /** Announce our listening endpoint on one outgoing connection. */
  announcePeerEndpoint(peerId) {
    if (!this.peerClient.isConnected(peerId)) return;
    const listen = this.peerLocalListen();
    this.peerClient.request(peerId, "peer.endpoint", { listen }, 5000).catch(() => {});
  },

  /**
   * "A connects B, so B also connects A." Called when a peer dials us or
   * reports its listening endpoint: if the peer is listening and we are not
   * connected to it (and auto-reconnect is not paused), dial it.
   */
  maybeAutoReverse(peerId, { force = false } = {}) {
    if (!peerId) return;
    const pausedReason = this.peerPausedOutgoing?.get(peerId);
    if (pausedReason) {
      // A local "断开" is respected even when the peer asks us to reconnect;
      // a "detached" pause is lifted when the peer explicitly asks us back.
      if (pausedReason === "manual" || !force) return;
      this.peerPausedOutgoing.delete(peerId);
    }
    const record = this.peerStore.getPeer(peerId);
    if (!record) return;
    const listen = normalizeListen(record.listen);
    if (!listen?.enabled || !listen.port) return;
    if (this.peerClient.isConnected(peerId) || this.peerClient.isConnecting(peerId)) return;
    const now = Date.now();
    const lastAttempt = this.peerReverseAttempts?.get(peerId) || 0;
    // Endpoint announcements can repeat (or be replayed); throttle automatic
    // reverse dials instead of hammering the peer. An explicit user request
    // (`force`) bypasses the cooldown.
    if (!force && now - lastAttempt < PEER_REVERSE_COOLDOWN_MS) return;
    this.peerReverseAttempts?.set(peerId, now);
    this.peerLog("auto reverse connect", peerId, listen.port);
    void this.connectPeer(peerId, { manual: false });
  },

  /**
   * Handle an event sent by an inbound peer's client (`peer.revoked` when it
   * unpairs us). Runs on the side that owns the listening server.
   */
  onPeerInboundEvent(peerId, method, params = {}, address = "") {
    if (!peerId || !method) return;
    if (method === "peer.revoked") {
      this.peerLog("inbound peer revoked pairing", peerId);
      this.dropPeerTrust(peerId, t("The other computer cancelled the pairing"));
      return;
    }
    if (method === "peer.endpoint") {
      this.applyPeerListen(peerId, params.listen, address);
      this.maybeAutoReverse(peerId);
      this.emitState();
    }
  },

  /** Update a peer's announced listening endpoint and mirror into legacy address/port. */
  applyPeerListen(peerId, rawListen, address = "") {
    const listen = normalizeListen(rawListen);
    if (!listen) return;
    const patch = {
      listen,
      port: listen.enabled ? listen.port : 0,
    };
    // The address the connection arrived from / dialed is authoritative for
    // where this peer currently lives on the LAN.
    if (address) patch.address = address;
    this.peerStore.updatePeer(peerId, patch);
  },

  /**
   * Remove trust and tear down both directions for a peer that revoked us or
   * that we are unpairing. Used by `peer.revoked` on either channel.
   */
  dropPeerTrust(peerId, reason = t("The other computer cancelled the pairing")) {
    this.peerPausedOutgoing?.delete(peerId);
    this.cancelPeerReconnect(peerId);
    this.forgetPeerState(peerId);
    // Remove trust before tearing down connections so the disconnect event
    // cannot schedule an automatic reconnect for an unpaired peer.
    this.peerStore.removePeer(peerId);
    try {
      this.peerServer?.dropPeer(peerId);
    } catch {
      /* ignore */
    }
    try {
      this.peerClient.disconnect(peerId, { quiet: true });
    } catch {
      /* ignore */
    }
    this.onPeerDisconnected({ peerId, error: reason });
  },

  /** Drop timers/in-flight sync and mirror/runtime state for a peer (after unpairing). */
  forgetPeerState(peerId) {
    for (const key of [`${peerId}:catalog`, `${peerId}:changed`]) {
      const timer = this.peerRefreshTimers?.get(key);
      if (timer) clearTimeout(timer);
      this.peerRefreshTimers?.delete(key);
    }
    this.peerRefreshPromises?.delete(peerId);
    this.peerState?.delete(peerId);
    for (const [id, conv] of [...(this.sharedConversations || [])]) {
      if (conv.shared?.peerId !== peerId) continue;
      this.sharedConversations.delete(id);
      this.peerHistoryLoaded?.delete(id);
      this.runtime?.delete(id);
    }
    // Drop this peer from every conversation's attachment set.
    for (const [id, set] of [...(this.peerAttachments || [])]) {
      if (!set) continue;
      set.delete(peerId);
      if (!set.size) this.peerAttachments.delete(id);
    }
  },

  broadcastPeerEvent(method, params = {}) {
    if (!this.peerServer) return;
    if (this.peerStore.settings.shareMode === "off" && method !== "catalog.changed") return;
    try {
      const conversationId = typeof params?.conversationId === "string" ? params.conversationId : null;
      if (!conversationId) {
        this.peerServer.broadcastEvent(method, params);
        return;
      }
      // Conversation events go only to peers that attached to (or fetched the
      // history of) that conversation; others must not learn about it.
      const attached = this.peerAttachments.get(conversationId);
      if (!attached || !attached.size) return;
      this.peerServer.broadcastEvent(method, params, { peerIds: attached });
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
      const live = this.peerState.get(record.id) || {};
      const conn = this.peerClient.connection(record.id);
      const outgoingOnline = this.peerClient.isConnected(record.id);
      const session = this.peerServer?.sessionInfo?.(record.id) || null;
      const incomingOnline = Boolean(session);
      const listen = normalizeListen(record.listen);
      result.push({
        id: record.id,
        deviceId: record.id,
        name: live?.name || record.name || t("Unknown computer"),
        platform: live?.platform || record.platform || "unknown",
        // Either direction being up counts as "connected" for the sidebar
        // summary; the card itself shows each direction separately.
        online: outgoingOnline || incomingOnline,
        lastSeenAt: live?.lastSeenAt || record.lastSeenAt || null,
        outgoing: {
          online: outgoingOnline,
          // Catalog/history sync is still in flight right after connecting.
          syncing: outgoingOnline && live?.status === "syncing",
          error: live?.error || null,
          paused: this.peerPausedOutgoing?.has(record.id) || false,
          address: conn?.address || record.address || "",
          port: conn?.port || (listen?.enabled ? listen.port : 0) || 0,
          // The peer's policy for our access to it comes from its peer.info.
          approve: live?.approve === "peer" ? "peer" : "owner",
          shareMode: live?.shareMode || "off",
          hostName: live?.hostName || null,
          harnesses: Array.isArray(live?.harnesses) ? live.harnesses : [],
          workspaces: Array.isArray(live?.workspaces) ? live.workspaces : [],
        },
        incoming: {
          online: incomingOnline,
          address: session?.address || "",
          // Our own policy for the peer's access to this computer.
          approve: record.approve === "peer" ? "peer" : "owner",
        },
      });
    }
    return result;
  },

  async autoConnectPeers() {
    // Reconnect previously paired peers on startup; best effort only. Each
    // side dials the other when it knows the other is listening, so if both
    // have sharing on, both directions come up independently.
    this.peerPausedOutgoing?.clear();
    // Let our own listener finish starting first so the hello handshake can
    // announce the real port (and the peer can dial back on its own).
    await Promise.resolve(this.peerServerReady).catch(() => {});
    for (const record of this.peerStore.peers) {
      const listen = normalizeListen(record.listen);
      const port = listen ? (listen.enabled ? listen.port : 0) : Number(record.port) || 0;
      if (!record.address || !port) continue;
      if (this.peerClient.isConnected(record.id)) continue;
      try {
        await this.peerClient.connect(record.id);
        await this.refreshPeer(record.id);
      } catch (error) {
        // A peer that is simply switched off is normal; log only so the card
        // does not show a red error for every offline paired computer.
        this.peerLog("auto connect failed", record.id, errorMessage(error));
      }
    }
    this.emitState();
    return { ok: true };
  },

  /** Record a failed outgoing connect/refresh without tearing down an inbound session. */
  setPeerOutgoingError(peerId, error) {
    const state = this.peerState.get(peerId) || {};
    state.status = this.peerClient.isConnected(peerId) ? state.status || "online" : "offline";
    state.error = error || null;
    this.peerState.set(peerId, state);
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
      ? t("The other computer is offline; only cached history is available. Reconnect to continue.")
      : shared.mode !== "continue"
        ? t(
            "The other computer shared this workspace as read-only, so only history is available. To continue the conversation, ask it to change the sharing mode to “Can continue”.",
          )
        : conv.blockedReason || null;
    return {
      ...conv,
      shared: publicShared,
      // The owner's summary carries running=true while its turn is active; the
      // local runtime flag covers a turn this guest started.
      running: Boolean(this.runtime.get(conv.id)?.running || conv.running),
      hostSessionActive: online && (conv.capabilityVersion === 1 ? conv.hostSessionActive : Boolean(conv.running)),
      availableCommands: blockedReason ? [] : conv.availableCommands ?? undefined,
      promptCapabilities: conv.promptCapabilities ?? undefined,
      peerActions: blockedReason ? [] : conv.peerActions,
      configOptions: blockedReason ? [] : remoteOptions(conv),
      blockedReason,
    };
  },

  peerSnapshotFields() {
    const now = Date.now();
    const discovered = [...this.discoveredPeers.values()]
      .filter((entry) => entry.expiresAt > now)
      .map((entry) => ({
        peerId: entry.peerId,
        deviceId: entry.peerId,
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
    if (this.peerScanInFlight) {
      return { ok: false, error: t("Scanning for nearby computers. Please wait.") };
    }
    const nowAtStart = Date.now();
    if (nowAtStart - this.peerScanAt < PEER_SCAN_COOLDOWN_MS) {
      return { ok: false, error: t("Scanning is too frequent. Try again later.") };
    }
    this.peerScanInFlight = true;
    this.peerScanAt = nowAtStart;
    try {
      const found = await scanPeers({
        selfPeerId: this.peerStore.identity.peerId,
        ...(Array.isArray(input?.targets) && input.targets.length ? { targets: input.targets } : {}),
        discoveryPort: Number(input?.discoveryPort) || this.peerStore.settings.discoveryPort,
        timeoutMs: Number(input?.timeoutMs) || 1500,
        log: this.peerLog,
      });
      const now = Date.now();
      for (const entry of found) {
        this.discoveredPeers.set(entry.peerId, { ...entry, expiresAt: entry.expiresAt || now + 15000 });
        // A paired computer that is discoverable is listening on the port it
        // announced; refresh its saved endpoint (port changes / it only now
        // turned sharing on) so reconnecting targets the right place.
        const paired = this.peerStore.getPeer(entry.peerId);
        if (paired) {
          // Only an announcement signed by the paired identity may update the
          // saved endpoint; unsigned/forged announcements stay display-only.
          const verified = verifyAnnounceSignature(entry, paired.identityPub);
          const listen = { enabled: true, port: Number(entry.port) || 0 };
          if (
            verified &&
            (paired.address !== entry.address ||
              normalizeListen(paired.listen)?.enabled !== true ||
              normalizeListen(paired.listen)?.port !== listen.port)
          ) {
            this.peerStore.updatePeer(entry.peerId, {
              address: entry.address,
              listen,
              port: listen.port,
            });
          }
        }
      }
      // Drop expired entries.
      for (const [id, entry] of this.discoveredPeers) {
        if (!entry.expiresAt || entry.expiresAt <= now) this.discoveredPeers.delete(id);
      }
      this.emitState();
      return { ok: true, count: found.length };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    } finally {
      this.peerScanInFlight = false;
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
      // A fresh pairing clears any earlier "断开" pause for this peer.
      this.peerPausedOutgoing?.delete(peer.id);
      // Pairing completes the trust relationship; immediately open the
      // connection so the user does not have to click "连接" a second time.
      // The workspace catalog is then pulled automatically (see refreshPeer).
      // When the other side is also listening, its server sees our hello
      // `listen` announcement and dials back on its own (auto-reverse), so a
      // single pairing brings up both directions.
      let connected = false;
      let connectError = null;
      try {
        await this.peerClient.connect(peer.id);
        await this.waitForInitialSync(peer.id);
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
    if (!this.peerServer) {
      return {
        ok: false,
        error: t("The sharing service is not on yet. Turn on “Allow discovery/sharing” first."),
      };
    }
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

  async connectPeer(peerId, { manual = true, fallbackPort = manual ? PEER_DEFAULT_PORT : 0 } = {}) {
    if (manual) this.peerPausedOutgoing?.delete(peerId);
    if (manual) this.cancelPeerReconnect(peerId);
    try {
      if (!this.peerStore.getPeer(peerId)) {
        return { ok: false, error: t("This computer is not paired yet.") };
      }
      // A manual reconnect may try the default port even if the peer's last
      // announcement said it was not listening (it may have turned sharing on
      // since, with no connection open to tell us).
      await this.peerClient.connect(peerId, { fallbackPort });
      await this.waitForInitialSync(peerId);
      this.emitState();
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      // Only a manual reconnect surfaces its failure as an error banner;
      // background attempts just mark the direction offline.
      if (!manual) this.setPeerOutgoingError(peerId, message);
      this.emitState();
      return { ok: false, error: errorMessage(error) };
    }
  },

  disconnectPeer(peerId) {
    // Manual "断开" on "我访问对方": close only our outgoing connection and
    // pause auto-reconnect until the user clicks 重新连接 (or restarts).
    this.peerPausedOutgoing?.set(peerId, "manual");
    this.cancelPeerReconnect(peerId);
    const hadConnection = Boolean(this.peerClient.connection(peerId));
    this.peerClient.disconnect(peerId);
    // `disconnect` emits "disconnected" (which updates state) only when a
    // live connection existed; when already offline, refresh state directly.
    if (!hadConnection) this.onPeerDisconnected({ peerId, error: null });
    return { ok: true };
  },

  /**
   * Only close the other computer's access to this computer ("对方访问我").
   * The peer is told it was detached and pauses its auto-reconnect; our own
   * outgoing connection (if any) and the pairing stay intact.
   */
  disconnectIncomingPeer(peerId) {
    const server = this.peerServer;
    if (!server?.isConnected(peerId)) return { ok: true };
    server.detachPeer(peerId);
    this.emitState();
    return { ok: true };
  },

  /**
   * Re-establish the other computer's access to this computer ("对方访问我"):
   * first make sure we can reach the peer (its endpoint is only known through
   * our outgoing connection), then ask it to dial back in.
   */
  async reconnectIncomingPeer(peerId) {
    const record = this.peerStore.getPeer(peerId);
    if (!record) return { ok: false, error: t("This computer is not paired yet.") };
    if (this.peerServer?.isConnected(peerId)) return { ok: true, connected: true };
    if (!this.peerServer) {
      return {
        ok: false,
        error: t(
          "This computer has not enabled “Allow pairing and connections”, so the other computer cannot connect in.",
        ),
      };
    }
    // Paused outgoing auto-reconnect must not block an explicit request.
    this.peerPausedOutgoing?.delete(peerId);
    if (!this.peerClient.isConnected(peerId)) {
      const connected = await this.connectPeer(peerId, {
        manual: false,
        fallbackPort: PEER_DEFAULT_PORT,
      });
      if (!connected.ok) {
        return {
          ok: false,
          error: t("Cannot connect to the other computer first: {error}", {
            error: connected.error || t("unknown error"),
          }),
        };
      }
    }
    try {
      await this.peerClient.request(peerId, "peer.reconnect", {}, 10000);
    } catch (error) {
      // An older peer may not understand peer.reconnect; it still learns our
      // endpoint from the hello/listen announcement and may dial back.
      this.peerLog("reconnect request failed", peerId, errorMessage(error));
    }
    const connected = await this.waitForIncoming(peerId, 6000);
    return { ok: true, connected };
  },

  async waitForIncoming(peerId, timeoutMs = 6000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.peerServer?.isConnected(peerId)) return true;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return Boolean(this.peerServer?.isConnected(peerId));
  },

  unpairPeer(peerId) {
    // Unpairing ends trust in both directions: tell the peer to revoke us,
    // end its inbound session, and drop our outgoing connection + mirror.
    this.peerPausedOutgoing?.delete(peerId);
    this.cancelPeerReconnect(peerId);
    this.forgetPeerState(peerId);
    try {
      this.peerServer?.kickPeer(peerId);
    } catch {
      /* ignore */
    }
    try {
      if (this.peerClient.isConnected(peerId)) {
        this.peerClient.connection(peerId)?.sendEncrypted?.({
          t: "evt",
          method: "peer.revoked",
          params: {},
        });
      }
    } catch {
      /* ignore */
    }
    // Drop trust before closing our connection so the disconnect cannot
    // schedule an automatic reconnect for an unpaired peer.
    this.peerStore.removePeer(peerId);
    try {
      this.peerClient.disconnect(peerId, { quiet: true });
    } catch {
      /* ignore */
    }
    this.onPeerDisconnected({ peerId, error: null });
    this.emitState();
    return { ok: true };
  },

  setPeerApprove(peerId, approve) {
    const record = this.peerStore.getPeer(peerId);
    if (!record) return { ok: false, error: t("This computer was not found") };
    const next = approve === "peer" ? "peer" : "owner";
    this.peerStore.updatePeer(peerId, { approve: next });
    // Tell the peer (currently accessing this computer) that our policy for it
    // changed, so its read-only approval buttons refresh; if it is not
    // connected right now, it learns the policy through peer.info next time.
    try {
      this.peerServer?.sendEvent(peerId, "catalog.changed", {});
    } catch {
      /* ignore */
    }
    this.emitState();
    return { ok: true };
  },

  async setPeerSettings(patch = {}) {
    const before = { ...this.peerStore.settings };
    const next = this.peerStore.setSettings(patch || {});
    try {
      await this.syncPeerServer();
    } catch (error) {
      // Starting the listener (or discovery responder) failed: roll the saved
      // settings back so a failed enable does not leave `enabled: true` with
      // no actual listener, and the user can retry with the original state.
      this.peerStore.setSettings({
        enabled: before.enabled,
        discoverable: before.discoverable,
        shareMode: before.shareMode,
        name: before.name,
        port: before.port,
        discoveryPort: before.discoveryPort,
      });
      try {
        await this.syncPeerServer();
      } catch {
        /* keep the original error */
      }
      this.emitState();
      return { ok: false, error: errorMessage(error) };
    }
    if (before.shareMode !== next.shareMode || before.name !== next.name) {
      this.broadcastPeerCatalog();
    }
    this.emitState();
    return { ok: true };
  },

  async sharedContribution(input) {
    try {
      const { peerId, key, conversationId, workspaceId, messageId, revision, values } = input;
      if (typeof peerId !== "string" || !this.peerClient.isConnected(peerId) ||
          typeof conversationId !== "string" || typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key) ||
          JSON.stringify(input).length > 12000) throw new Error(t("Invalid argument"));
      const result = await this.peerClient.request(peerId, "contribution.invoke",
        { key, conversationId, workspaceId, messageId, revision, values }, 95000);
      if (result.conversationId && workspaceId) {
        return await this.openCreatedMirror(peerId, result.conversationId);
      }
      if (revision !== undefined && result.done === true) return { ok: true };
      if (!/^[a-f0-9]{64}$/.test(result.form?.revision)) throw new Error(t("Invalid argument"));
      return { ok: true, form: { ...publicForm(result.form), revision: result.form.revision } };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  async openCreatedMirror(peerId, id) {
    const conversationId = `peer:${peerId}:${id}`;
    // A pre-existing pull may predate creation. Never retry the operation itself.
    await this.refreshPeer(peerId);
    if (!this.sharedConversations.has(conversationId)) await this.refreshPeer(peerId);
    if (!this.sharedConversations.has(conversationId)) {
      return { ok: false, error: t("Created on the other device. Refresh the shared catalog to open it.") };
    }
    return { ok: true, conversationId };
  },

  async configureSharedConversation(input = {}) {
    const { peerId, workspaceId, harnessId, selections, change } = input;
    if (!peerId || !this.peerClient.isConnected(peerId)) {
      return { ok: false, error: t("Connect to the other computer first") };
    }
    try {
      const result = await this.peerClient.request(
        peerId,
        "conversation.configure",
        { workspaceId, harnessId, selections, change },
        PEER_DRAFT_OPTIONS_TIMEOUT_MS,
      );
      if (!Array.isArray(result?.configOptions)) {
        return { ok: false, error: t("Failed to apply the setting") };
      }
      return {
        ok: true,
        configOptions: remoteOptions(result),
        ...(Array.isArray(result.availableCommands)
          ? { availableCommands: result.availableCommands }
          : {}),
        ...(result.promptCapabilities ? { promptCapabilities: result.promptCapabilities } : {}),
        ...(result.agentInfo ? { agentInfo: result.agentInfo } : {}),
      };
    } catch (error) {
      // Older peers have no draft configuration RPC. The draft can still send.
      if (error?.code === "ENOTFOUND") return { ok: true, configOptions: [] };
      return { ok: false, error: errorMessage(error) };
    }
  },

  async createSharedConversation(input = {}) {
    const peerId = input.peerId;
    if (!peerId || !this.peerClient.isConnected(peerId)) {
      return { ok: false, error: t("Connect to the other computer first") };
    }
    try {
      const result = await this.peerClient.request(
        peerId,
        "conversation.create",
        { workspaceId: input.workspaceId, harnessId: input.harnessId, title: input.title, initialOptions: input.initialOptions },
        120000,
      );
      return await this.openCreatedMirror(peerId, result.conversationId);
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
  // Keep syncing in the background when histories are slow.
  async waitForInitialSync(peerId) {
    let timer;
    try {
      await Promise.race([
        this.refreshPeer(peerId),
        new Promise(resolve => { timer = setTimeout(resolve, 1500); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  },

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
    const connection = this.peerClient.connection(peerId);
    try {
      const [info, catalog] = await Promise.all([
        this.peerClient.request(peerId, "peer.info", {}, 10000),
        this.peerClient.request(peerId, "catalog.pull", {}, 15000),
      ]);
      if (connection !== this.peerClient.connection(peerId)) return;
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
      await this.applyPeerCatalog(peerId, catalog, state, connection);
      this.emitState();
    } catch (error) {
      if (connection !== this.peerClient.connection(peerId)) return;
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

  async applyPeerCatalog(peerId, catalog = {}, live = null, connection = null) {
    const record = this.peerStore.getPeer(peerId);
    // Unpaired while a refresh was in flight (or a stale catalog arrived):
    // never resurrect mirrors for a peer we no longer trust.
    if (!record) return;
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
        name: basename(conversationWorkspacePath(item)) || item.title || t("Workspace"),
        path: conversationWorkspacePath(item),
      };
      let conv = this.sharedConversations.get(id);
      const messages = conv?.messages || [];
      const lastUserMessageAt = latestPeerUserMessageAt(conv?.lastUserMessageAt, item.lastUserMessageAt);
      const next = {
        ...(conv || {}),
        capabilityVersion: undefined, availableCommands: null, promptCapabilities: null, peerActions: [],
        ...item, id, messages, lastUserMessageAt,
      };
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
        workspaceName: ws.name || basename(ws.path || "") || t("Workspace"),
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
      if (!seen.has(id) && !this.runtime.get(id)?.running) {
        this.sharedConversations.delete(id);
        this.peerHistoryLoaded?.delete(id);
      }
    }
    // Publish the catalog before fetching history, newest conversations first.
    this.emitState?.();
    const lazy = this.peerLazyHistory === true;
    const revisions = connection && syncedHistories.get(connection);
    const nextRevisions = new Map();
    if (connection) syncedHistories.set(connection, nextRevisions);
    const queue = [];
    for (const item of conversations) {
      if (!item?.id) continue;
      const revision = item.updatedAt && Number.isInteger(item.messageCount) && !item.running && item.status === "idle"
        ? [item.updatedAt, item.messageCount].join(":") : null;
      const id = `peer:${peerId}:${item.id}`;
      if (lazy) {
        const running = Boolean(item.running || item.status === "running");
        // A newly created session can already be streaming when an Android
        // mirror first sees the catalog. It has no loaded-history marker yet,
        // but skipping the first history read would leave the mirror with only
        // the running status and no assistant content to extend. Running
        // sessions are few and short-lived, so eagerly catch up this one
        // active conversation while keeping idle conversations lazy.
        if (running) {
          queue.push({ item, revision });
          continue;
        }
        // Only refresh histories that are already loaded and changed; new or
        // background conversations load when the user opens them.
        if (this.peerHistoryLoaded?.has(id)) {
          const loadedRevision = this.peerHistoryLoaded.get(id);
          if (!revision || loadedRevision === revision) {
            // A new connection has no subscriptions even if its history is unchanged.
            if (connection && !revisions) queue.push({ item, revision, attachOnly: true });
            continue;
          }
          queue.push({ item, revision });
        }
        continue;
      }
      if (revision && revisions?.get(item.id) === revision) {
        nextRevisions.set(item.id, revision);
      } else {
        queue.push({ item, revision });
      }
    }
    queue.sort((a, b) => String(b.item.updatedAt || "").localeCompare(String(a.item.updatedAt || "")));
    // Limit how many history requests/bytes are in flight at once; a peer with
    // many shared conversations must not flood the single encrypted stream.
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        if (connection && connection !== this.peerClient.connection(peerId)) return;
        const { item, revision, attachOnly } = queue[cursor++];
        try {
          if (attachOnly) {
            const attached = await this.peerClient.request(peerId, "conversation.attach", { conversationId: item.id }, 10000);
            if (connection !== this.peerClient.connection(peerId)) return;
            const live = this.sharedConversations.get(`peer:${peerId}:${item.id}`);
            if (live) this.applySharedCapabilities(live, attached?.capabilities);
            continue;
          }
          const liveSeqBefore = this.peerConversationLiveSeq(`peer:${peerId}:${item.id}`);
          const result = await this.peerClient.request(
            peerId,
            "conversation.history",
            { conversationId: item.id },
            15000,
          );
          if (connection && connection !== this.peerClient.connection(peerId)) return;
          const conv = this.sharedConversations.get(`peer:${peerId}:${item.id}`);
          if (!conv) continue;
          const lastUserMessageAt = peerHistoryUserMessageAt(conv, result);
          let messagesReplaced = false;
          if (result?.conversation) {
            this.applyPeerHistorySummary(conv, result.conversation, liveSeqBefore);
          }
          conv.lastUserMessageAt = lastUserMessageAt;
          if (Array.isArray(result?.messages)) {
            conv.messages = this.mergeQueuedPeerMessages(conv.id, conv.messages, result.messages);
            if (this.peerLazyHistory === true) {
              this.peerHistoryLoaded?.set(conv.id, revision ?? null);
            }
            if (revision) nextRevisions.set(item.id, revision);
            messagesReplaced = true;
          }
          if (result?.workspace) {
            conv.shared.workspaceId = result.workspace.id;
            conv.shared.workspaceName = result.workspace.name;
            conv.shared.workspacePath = result.workspace.path;
          }
          if (messagesReplaced) this.emitConversationMessagesReset(conv.id);
          conv.shared.historyTruncated = Boolean(result?.truncated);
        } catch {
          /* a single history failure must not drop the rest of the catalog */
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(PEER_HISTORY_CONCURRENCY, queue.length) }, worker),
    );
  },

  async refreshSharedConversation(peerId, convId, { force = false } = {}) {
    if (!this.peerClient.isConnected(peerId)) return;
    if (!this.peerStore.getPeer(peerId)) return;
    const id = `peer:${peerId}:${convId}`;
    if (!force && this.peerLazyHistory === true && !this.peerHistoryLoaded?.has(id)) return;
    const liveSeqBefore = this.peerConversationLiveSeq(id);
    try {
      const result = await this.peerClient.request(peerId, "conversation.history", { conversationId: convId }, 15000);
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      const revision = this.peerHistoryRevision(result?.conversation || conv);
      const lastUserMessageAt = peerHistoryUserMessageAt(conv, result);
      const previousStatus = conv.status;
      let messagesReplaced = false;
      if (result?.conversation) {
        this.applyPeerHistorySummary(conv, result.conversation, liveSeqBefore);
      }
      if (previousStatus === "running" && conv.status === "idle") conv.unread = true;
      conv.lastUserMessageAt = lastUserMessageAt;
      if (Array.isArray(result?.messages)) {
        conv.messages = this.mergeQueuedPeerMessages(id, conv.messages, result.messages);
        if (this.peerLazyHistory === true) this.peerHistoryLoaded?.set(id, revision ?? null);
        messagesReplaced = true;
      }
      if (result?.workspace) {
        conv.shared.workspaceId = result.workspace.id;
        conv.shared.workspaceName = result.workspace.name;
        conv.shared.workspacePath = result.workspace.path;
      }
      conv.shared.historyTruncated = Boolean(result?.truncated);
      conv.shared.online = true;
      conv.updatedAt = nowIso();
      if (messagesReplaced) this.emitConversationMessagesReset(id);
      this.emitState();
    } catch (error) {
      this.peerLog("conversation refresh failed", convId, errorMessage(error));
    }
  },

  /** Revision key used to avoid refetching an unchanged idle history. */
  peerHistoryRevision(item) {
    return item?.updatedAt && Number.isInteger(item.messageCount) && !item.running && item.status === "idle"
      ? [item.updatedAt, item.messageCount].join(":")
      : null;
  },

  /** Fetch one shared conversation's history on demand (lazy mirror mode). */
  async loadSharedConversationHistory(conversationId) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
    if (!this.peerClient.isConnected(ids.peerId)) {
      return {
        ok: false,
        error: t("The other computer is offline; only cached history is available. Reconnect to continue."),
      };
    }
    const liveSeqBefore = this.peerConversationLiveSeq(conversationId);
    try {
      const result = await this.peerClient.request(
        ids.peerId,
        "conversation.history",
        { conversationId: ids.convId },
        60000,
      );
      const live = this.sharedConversations.get(conversationId);
      if (!live) return { ok: false, error: t("The shared conversation does not exist") };
      const lastUserMessageAt = peerHistoryUserMessageAt(live, result);
      let changed = false;
      if (result?.conversation) {
        this.applyPeerHistorySummary(live, result.conversation, liveSeqBefore);
        changed = true;
      }
      live.lastUserMessageAt = lastUserMessageAt;
      if (Array.isArray(result?.messages)) {
        live.messages = this.mergeQueuedPeerMessages(conversationId, live.messages, result.messages);
        changed = true;
      }
      if (result?.workspace) {
        live.shared.workspaceId = result.workspace.id;
        live.shared.workspaceName = result.workspace.name;
        live.shared.workspacePath = result.workspace.path;
      }
      live.shared.historyTruncated = Boolean(result?.truncated);
      live.shared.online = true;
      this.peerHistoryLoaded?.set(conversationId, this.peerHistoryRevision(result?.conversation || live));
      if (changed) {
        this.emitConversationMessagesReset(conversationId);
        this.emitState();
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  },

  schedulePeerRefresh(peerId, fn) {
    const key = `${peerId}:${fn}`;
    if (this.peerRefreshTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.peerRefreshTimers.delete(key);
      if (fn !== "catalog") return;
      const pending = this.peerRefreshPromises?.get(peerId);
      if (pending) {
        // A catalog change during history loading needs one trailing refresh.
        this.peerRefreshTimers.set(key, timer);
        void pending.finally(() => {
          if (this.peerRefreshTimers.get(key) !== timer) return;
          this.peerRefreshTimers.delete(key);
          void this.refreshPeer(peerId);
        });
      } else void this.refreshPeer(peerId);
    }, 60);
    timer.unref?.();
    this.peerRefreshTimers.set(key, timer);
  },

  onPeerEvent(event) {
    const { peerId, method, params = {} } = event || {};
    if (!peerId || !method) return;
    if (method === "peer.revoked") {
      this.peerLog("peer revoked us", peerId);
      // The pairing is gone in both directions: drop our outgoing connection,
      // any inbound session from the same peer, the mirror and the trust record.
      this.dropPeerTrust(peerId, t("The other computer cancelled the pairing"));
      return;
    }
    if (method === "peer.detached") {
      // The other computer cut our access to it and asked us not to auto-reconnect.
      this.peerLog("peer detached us", peerId);
      this.peerPausedOutgoing?.set(peerId, "detached");
      const state = this.peerState.get(peerId);
      if (state) state.error = null;
      this.emitState();
      return;
    }
    if (method === "peer.endpoint") {
      // The other computer's listening endpoint changed (e.g. it turned on
      // sharing or got an ephemeral port). Save it and dial back if we can.
      this.applyPeerListen(peerId, params.listen);
      this.maybeAutoReverse(peerId);
      this.emitState();
      return;
    }
    if (method === "catalog.changed") {
      this.schedulePeerRefresh(peerId, "catalog");
      return;
    }
    if (method === "conversation.changed") {
      if (params.conversationId) {
        const conv = this.sharedConversations.get(`peer:${peerId}:${params.conversationId}`);
        if (conv) {
          this.markPeerConversationLive(conv.id);
          const lastUserMessageAt = latestPeerUserMessageAt(conv.lastUserMessageAt, params.lastUserMessageAt);
          if (lastUserMessageAt !== conv.lastUserMessageAt) {
            conv.lastUserMessageAt = lastUserMessageAt;
            this.emitState();
          }
        }
        void this.refreshSharedConversation(peerId, params.conversationId);
      } else {
        this.schedulePeerRefresh(peerId, "catalog");
      }
      return;
    }
    if (method === "session.capabilities") {
      const conv = this.sharedConversations.get(`peer:${peerId}:${params.conversationId}`);
      if (conv) {
        this.applySharedCapabilities(conv, params.capabilities);
        this.markPeerConversationLive(conv.id);
      }
      return;
    }
    if (method === "session.event") {
      const id = `peer:${peerId}:${params.conversationId}`;
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      if (["config_option_update", "current_mode_update"].includes(params.update?.sessionUpdate)) {
        if (Array.isArray(params.update.configOptions)) conv.configOptions = params.update.configOptions;
        if (typeof params.update.currentModeId === "string") conv.currentModeId = params.update.currentModeId;
        this.markPeerConversationLive(id);
        this.emitState();
        return;
      }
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
      const started = !conv.running || conv.status !== "running";
      conv.running = true;
      conv.status = "running";
      conv.statusText = t("Running…");
      this.applyUpdate(conv, params.turnId, params.update);
      this.markPeerConversationLive(id);
      if (started) this.emitState();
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
      this.markPeerConversationLive(conv.id);
      conv.updatedAt = nowIso();
      this.emitState();
      return;
    }
    if (method === "session.question") {
      const conv = this.sharedConversations.get(`peer:${peerId}:${params.conversationId}`);
      if (!conv) return;
      const question = normalizePeerQuestion(params);
      if (!question) return;
      conv.pendingQuestions = (Array.isArray(conv.pendingQuestions) ? conv.pendingQuestions : []).filter(
        (item) => item.requestId !== question.requestId,
      );
      conv.pendingQuestions.push(question);
      this.markPeerConversationLive(conv.id);
      conv.updatedAt = nowIso();
      this.emitState();
      return;
    }
    if (method === "session.interactionClosed") {
      const conv = this.sharedConversations.get(`peer:${peerId}:${params.conversationId}`);
      if (!conv) return;
      if (conv.pendingPermission?.requestId === params.requestId) conv.pendingPermission = null;
      if (Array.isArray(conv.pendingQuestions)) {
        conv.pendingQuestions = conv.pendingQuestions.filter((item) => item.requestId !== params.requestId);
      }
      this.markPeerConversationLive(conv.id);
      conv.updatedAt = nowIso();
      this.emitState();
      return;
    }
    if (method === "session.exited") {
      const id = `peer:${peerId}:${params.conversationId}`;
      const conv = this.sharedConversations.get(id);
      if (!conv) return;
      this.runtime.delete(id);
      conv.hostSessionActive = false;
      conv.availableCommands = null;
      conv.promptCapabilities = null;
      conv.pendingPermission = null;
      conv.pendingQuestions = [];
      if (conv.status === "running") conv.error = t("The Harness process has exited");
      else if (conv.status === "idle") conv.status = "disconnected";
      this.markPeerConversationLive(conv.id);
      this.emitState();
      return;
    }
  },

  onPeerConnected({ peerId } = {}) {
    if (!peerId) return;
    this.cancelPeerReconnect(peerId);
    this.peerReverseAttempts?.delete(peerId);
    const state = this.peerState.get(peerId) || {};
    state.status = "syncing";
    state.error = null;
    this.peerState.set(peerId, state);
    this.emitState();
    // Re-announce our own listening endpoint on the freshly established
    // connection. The hello handshake may have carried a stale `listen`
    // ("not listening") when the app had just started and its listener was
    // still coming up; this request lets the peer correct its record and
    // dial back. It is a no-op (ENOTFOUND ignored on old peers) otherwise.
    this.announcePeerEndpoint(peerId);
    // Connecting equals "sync the owner's workspaces and conversations".
    // refreshPeer coalesces with a caller that is already awaiting it.
    void this.refreshPeer(peerId).finally(() => {
      void this.flushPeerActions(peerId);
      const current = this.peerState.get(peerId);
      if (current && current.status === "syncing") {
        current.status = this.peerClient.isConnected(peerId) ? "online" : "offline";
        this.emitState();
      }
    });
  },

  onPeerDisconnected({ peerId, error } = {}) {
    this.peerRefreshPromises?.delete(peerId);
    const state = this.peerState.get(peerId);
    if (state) {
      state.status = "offline";
      // A deliberate disconnect (manual or detached by the peer) is not a
      // failure; the paused flag drives the UI hint instead of an error.
      state.error = this.peerPausedOutgoing?.has(peerId) ? null : describePeerDisconnect(error);
    }
    for (const [id, conv] of this.sharedConversations) {
      if (conv.shared?.peerId !== peerId) continue;
      conv.hostSessionActive = false;
      conv.promptCapabilities = null;
      conv.availableCommands = null;
      conv.peerActions = [];
      if (this.runtime.get(id)?.running) {
        this.runtime.delete(id);
        conv.running = false;
        conv.status = "disconnected";
        conv.statusText = null;
        conv.pendingPermission = null;
        conv.pendingQuestions = [];
        conv.cancelling = false;
      }
    }
    // Unexpected drops (Wi-Fi switch, sleep, peer restart) retry with
    // exponential backoff, unless the user paused this direction.
    this.schedulePeerReconnect(peerId);
    this.emitState();
  },

  cancelPeerReconnect(peerId) {
    if (!this.peerReconnectStates || !peerId) return;
    const state = this.peerReconnectStates.get(peerId);
    if (state?.timer) clearTimeout(state.timer);
    this.peerReconnectStates.delete(peerId);
  },

  /**
   * Schedule one outgoing reconnect attempt for a peer, doubling the delay on
   * each failure (up to PEER_RECONNECT_MAX_MS). Respects pauses, unpairing and
   * controller disposal. A successful connection cancels the schedule.
   */
  schedulePeerReconnect(peerId) {
    if (!peerId || this.peerDisposed) return;
    if (this.peerPausedOutgoing?.has(peerId)) return;
    if (!this.peerStore.getPeer(peerId)) return;
    if (this.peerClient.isConnected(peerId) || this.peerClient.isConnecting(peerId)) return;
    const record = this.peerStore.getPeer(peerId);
    const listen = normalizeListen(record?.listen);
    const port = listen ? (listen.enabled ? listen.port : 0) : Number(record?.port) || 0;
    if (!record?.address || !port) return;
    let state = this.peerReconnectStates.get(peerId);
    if (!state) {
      state = { attempts: 0, timer: null };
      this.peerReconnectStates.set(peerId, state);
    }
    if (state.timer) return;
    const base = Math.min(PEER_RECONNECT_MAX_MS, PEER_RECONNECT_BASE_MS * 2 ** state.attempts);
    // Full-ish jitter (50%-100% of the backoff) avoids reconnecting in lockstep
    // when both sides drop at the same moment.
    const delay = Math.max(PEER_RECONNECT_BASE_MS, Math.round(base * (0.5 + Math.random() * 0.5)));
    state.attempts += 1;
    state.timer = setTimeout(() => {
      state.timer = null;
      if (this.peerDisposed || this.peerPausedOutgoing?.has(peerId) || !this.peerStore.getPeer(peerId)) {
        this.peerReconnectStates.delete(peerId);
        return;
      }
      void this.connectPeer(peerId, { manual: false }).then((result) => {
        if (!result.ok) this.schedulePeerReconnect(peerId);
      });
    }, delay);
    state.timer.unref?.();
  },

  // -------------------------------------------------------------------------
  // A side: request forwarding for shared conversations
  // -------------------------------------------------------------------------

  peerActionQueueFor(conversationId) {
    let queue = this.peerActionQueues.get(conversationId);
    if (!queue) {
      queue = [];
      this.peerActionQueues.set(conversationId, queue);
    }
    return queue;
  },

  mergeQueuedPeerMessages(conversationId, currentMessages, incomingMessages) {
    const entry = this.runtime.get(conversationId);
    // A guest-started turn streams into optimistic IDs until session.prompt
    // resolves. Merging its owner's different IDs would show the turn twice.
    // Passive mirrors still need to replay owner history and keep live chunks.
    if (entry?.running && entry.queued) return currentMessages;
    if (entry?.running) incomingMessages = mergePeerHistoryMessages(currentMessages, incomingMessages);
    if (incomingMessages === currentMessages) return currentMessages;
    const pendingIds = new Set(
      (this.peerActionQueues?.get(conversationId) || []).flatMap((action) =>
        [action.userMessageId, action.assistantMessageId].filter(Boolean),
      ),
    );
    if (!pendingIds.size) return incomingMessages;
    const incoming = Array.isArray(incomingMessages) ? incomingMessages.slice() : [];
    const known = new Set(incoming.map((message) => message?.id).filter(Boolean));
    for (const message of Array.isArray(currentMessages) ? currentMessages : []) {
      if (pendingIds.has(message?.id) && !known.has(message.id)) {
        incoming.push(message);
        known.add(message.id);
      }
    }
    return incoming;
  },

  enqueuePeerAction(conversationId, action) {
    const queue = this.peerActionQueueFor(conversationId);
    if (queue.length >= 32) {
      return { ok: false, error: t("Too many pending offline actions. Reconnect before sending more.") };
    }
    queue.push({ ...action, opId: action.opId || randomUUID(), queuedAt: nowIso() });
    return { ok: true, action: queue.at(-1) };
  },

  removeFailedPrompt(conversationId, opId) {
    if (!opId) return false;
    const queue = this.peerActionQueues.get(conversationId);
    const action = queue?.find((item) => item.kind === "prompt" && item.opId === opId);
    if (!action) return false;
    const conv = this.sharedConversations.get(conversationId);
    if (conv && Array.isArray(conv.messages)) {
      const ids = new Set([action.userMessageId, action.assistantMessageId].filter(Boolean));
      if (ids.size) {
        const next = conv.messages.filter((message) => !ids.has(message?.id));
        if (next.length !== conv.messages.length) {
          conv.messages = next;
          if (typeof this.emitConversationMessagesReset === "function") {
            this.emitConversationMessagesReset(conversationId);
          }
        }
      }
    }
    return true;
  },

  isPeerDisconnectedError(error) {
    return error?.code === "EDISCONNECTED" || /connection was lost|Not connected to the other computer|连接已断开|尚未连接/.test(errorMessage(error));
  },

  async flushPeerActions(peerId) {
    if (!peerId || !this.peerClient.isConnected(peerId) || this.peerActionFlushes.has(peerId)) return;
    this.peerActionFlushes.add(peerId);
    try {
      for (const [conversationId, queue] of [...this.peerActionQueues]) {
        const ids = parsePeerConversationId(conversationId);
        if (!ids || ids.peerId !== peerId || !queue.length) continue;
        const conv = this.sharedConversations.get(conversationId);
        if (!conv) {
          this.peerActionQueues.delete(conversationId);
          continue;
        }
        while (queue.length && this.peerClient.isConnected(peerId)) {
          const action = queue[0];
          try {
            if (action.kind === "prompt") {
              const entry = this.runtime.get(conversationId) || { hostSessionId: `peer:${ids.convId}`, turnId: null, bridgeId: null };
              entry.running = true;
              entry.queued = true;
              this.runtime.set(conversationId, entry);
              conv.running = true;
              conv.status = "running";
              conv.statusText = t("Running…");
              this.markPeerConversationLive(conversationId);
              this.emitState();
              const result = await this.runSharedTurn(conversationId, ids, conv, action.text, action.attachments || [], action.opId);
              if (result?.retry) break;
              // The owner assigns its own message and attachment IDs. Retire
              // the optimistic pair before fetching the acknowledged history.
              queue.shift();
              if (!result?.conflict) await this.refreshSharedConversation(peerId, ids.convId, { force: true });
              continue;
            } else if (action.kind === "cancel") {
              await this.peerClient.request(peerId, "session.cancel", { conversationId: ids.convId, opId: action.opId }, 10000);
            } else if (action.kind === "permission") {
              await this.peerClient.request(peerId, "session.permissionReply", { ...action.params, opId: action.opId }, 15000);
            } else if (action.kind === "question") {
              await this.peerClient.request(peerId, "session.questionReply", { ...action.params, opId: action.opId }, 15000);
            } else if (action.kind === "option") {
              const result = await this.peerClient.request(peerId, "session.setOption", { ...action.params, opId: action.opId }, 30000);
              if (Array.isArray(result?.configOptions)) conv.configOptions = result.configOptions;
            }
            queue.shift();
          } catch (error) {
            if (this.isPeerDisconnectedError(error)) break;
            if (error?.code === "EBUSY" || error?.code === "ECONFLICT") {
              queue.shift();
              conv.error = t("Offline action conflicted with a change on the other computer.");
              conv.status = "error";
              conv.statusText = null;
              this.emitState();
              continue;
            }
            break;
          }
        }
        if (!queue.length) this.peerActionQueues.delete(conversationId);
      }
    } finally {
      this.peerActionFlushes.delete(peerId);
    }
  },

  async sendSharedPrompt(conversationId, text, attachments = []) {
    const list = Array.isArray(attachments) ? attachments : [];
    if (typeof text !== "string" || (!text.trim() && !list.length)) {
      return { ok: false, error: t("Message cannot be empty") };
    }
    let conv = this.sharedConversations.get(conversationId);
    const ids = parsePeerConversationId(conversationId);
    if (!conv || !ids) return { ok: false, error: t("The shared conversation does not exist") };
    if (conv.shared?.mode !== "continue") {
      return {
        ok: false,
        error: t("The other computer shared this workspace as read-only, so messages cannot be sent"),
      };
    }
    const name = commandName(text.trimStart());
    if (name && conv.capabilityVersion === 1) {
      const result = await this.connectSharedSession(conversationId);
      if (!result.ok) return result;
      conv = this.sharedConversations.get(conversationId);
      try {
        checkCommand(name, conv);
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    if (this.runtime.get(conversationId)?.running || conv.running) {
      return {
        ok: false,
        error: t("A turn in this conversation is still running on the other computer. Wait for it to finish before sending."),
      };
    }
    if (this.peerActionQueues.get(conversationId)?.some((action) => action.kind === "prompt")) {
      return {
        ok: false,
        error: t("A prompt is already waiting for reconnection in this conversation."),
      };
    }
    const assistant = {
      id: `a-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      role: "assistant",
      blocks: [],
      at: nowIso(),
    };
    const displayText = [text, ...list.map(({ name }) => "📎 " + name)].filter(Boolean).join("\n");
    const pendingAttachments = list.map(({ name, mimeType, data }, index) => ({
      id: `pending-${Date.now()}-${index}`,
      name,
      mimeType,
      size: Buffer.from(typeof data === "string" ? data : "", "base64").length,
    }));
    const userMessage = {
      id: `u-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      role: "user",
      text: displayText,
      at: nowIso(),
      ...(pendingAttachments.length ? { attachments: pendingAttachments } : {}),
    };
    const queued = !this.peerClient.isConnected(ids.peerId);
    const operation = this.enqueuePeerAction(conversationId, {
      kind: "prompt",
      text,
      attachments: list,
    });
    if (!operation.ok) return operation;
    operation.action.userMessageId = userMessage.id;
    operation.action.assistantMessageId = assistant.id;
    conv.messages.push(userMessage, assistant);
    conv.lastUserMessageAt = latestPeerUserMessageAt(conv.lastUserMessageAt, userMessage.at);
    this.emitConversationMessages(conversationId, [userMessage, assistant]);
    conv.error = null;
    conv.cancelling = false;
    conv.unread = false;
    conv.status = queued ? "disconnected" : "running";
    conv.statusText = queued ? t("Waiting for connection…") : t("Running…");
    conv.updatedAt = nowIso();
    this.markPeerConversationLive(conversationId);
    this.runtime.set(conversationId, {
      hostSessionId: `peer:${ids.convId}`,
      turnId: null,
      running: !queued,
      queued: true,
      bridgeId: null,
    });
    this.emitState();
    // Like the local sendPrompt, return immediately; the turn runs in the
    // background so the UI can receive streamed events and permission prompts.
    if (!queued) void this.flushPeerActions(ids.peerId);
    return { ok: true, turnId: null, queued };
  },

  async runSharedTurn(conversationId, ids, conv, text = "", attachments = [], opId = null) {
    try {
      const result = await this.peerClient.request(
        ids.peerId,
        "session.prompt",
        {
          conversationId: ids.convId,
          text,
          ...(opId ? { opId } : {}),
          ...(attachments.length ? { attachments } : {}),
        },
        PEER_PROMPT_IDLE_TIMEOUT_MS,
        { idle: true },
      );
      const entry = this.runtime.get(conversationId);
      if (entry) {
        entry.running = false;
        entry.turnId = null;
        entry.queued = false;
      }
      conv.running = false;
      conv.pendingPermission = null;
      conv.pendingQuestions = [];
      conv.cancelling = false;
      if (result?.stopReason === "cancelled" || result?.stopReason === "canceled") {
        const stopped = {
          id: `s-${Date.now()}`,
          role: "system",
          text: t("Generation stopped for this turn."),
          at: nowIso(),
        };
        conv.messages.push(stopped);
        this.emitConversationMessage(conversationId, stopped);
      }
      if (result?.error) {
        conv.error = result.error;
        conv.status = "error";
        const failed = {
          id: `s-${Date.now()}-err`,
          role: "system",
          text: t("Remote execution failed: {error}", { error: result.error }),
          at: nowIso(),
        };
        conv.messages.push(failed);
        this.emitConversationMessage(conversationId, failed);
      } else {
        conv.status = "idle";
      }
      if (!result?.error && result?.stopReason !== "cancelled" && result?.stopReason !== "canceled") {
        conv.unread = true;
      }
      conv.statusText = null;
      conv.updatedAt = nowIso();
      this.markPeerConversationLive(conversationId);
      return { ok: true };
    } catch (error) {
      const entry = this.runtime.get(conversationId);
      if (entry) {
        entry.running = false;
        entry.turnId = null;
      }
      if (this.isPeerDisconnectedError(error)) {
        if (entry) entry.queued = true;
        conv.running = false;
        conv.status = "disconnected";
        conv.statusText = t("Waiting for connection…");
        conv.updatedAt = nowIso();
        this.markPeerConversationLive(conversationId);
        this.emitState();
        return { retry: true };
      }
      if (error?.code === "EBUSY" || error?.code === "ECONFLICT") {
        this.removeFailedPrompt(conversationId, opId);
        conv.running = false;
        conv.status = "error";
        conv.statusText = null;
        conv.error = t("Offline action conflicted with a change on the other computer.");
        conv.updatedAt = nowIso();
        this.markPeerConversationLive(conversationId);
        this.emitState();
        return { conflict: true };
      }
      // The optimistic pair is only kept for a disconnected action that can
      // still be replayed. Any other terminal owner-side failure means the
      // computer never accepted this prompt, so do not leave a ghost message
      // visible on Android.
      this.removeFailedPrompt(conversationId, opId);
      conv.running = false;
      conv.status = "error";
      conv.statusText = null;
      conv.error = errorMessage(error);
      conv.pendingPermission = null;
      conv.pendingQuestions = [];
      conv.cancelling = false;
      conv.updatedAt = nowIso();
      this.markPeerConversationLive(conversationId);
      this.emitState();
      return { failed: true };
    }
  },

  async cancelSharedTurn(conversationId) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
    if (!this.peerClient.isConnected(ids.peerId)) {
      const queue = this.peerActionQueues.get(conversationId);
      const queuedPrompt = queue?.findIndex((action) => action.kind === "prompt");
      if (queuedPrompt !== undefined && queuedPrompt >= 0) {
        queue.splice(queuedPrompt, 1);
        if (!queue.length) this.peerActionQueues.delete(conversationId);
        const entry = this.runtime.get(conversationId);
        if (entry) {
          entry.running = false;
          entry.queued = false;
        }
        conv.running = false;
        conv.status = "idle";
        conv.statusText = null;
        const last = conv.messages.at(-1);
        const previous = conv.messages.at(-2);
        if (last?.role === "assistant" && previous?.role === "user") {
          conv.messages.splice(-2, 2);
          this.emitConversationMessagesReset(conversationId);
        }
        this.emitState();
        return { ok: true, cancelledQueued: true };
      }
    }
    if (!this.peerClient.isConnected(ids.peerId)) {
      const operation = this.enqueuePeerAction(conversationId, {
        kind: "cancel",
        params: { conversationId: ids.convId },
      });
      if (!operation.ok) return operation;
      conv.cancelling = true;
      conv.statusText = t("Waiting for connection…");
      this.emitState();
      return { ok: true, queued: true };
    }
    try {
      await this.peerClient.request(ids.peerId, "session.cancel", {
        conversationId: ids.convId,
        opId: randomUUID(),
      }, 10000);
      conv.cancelling = true;
      conv.statusText = t("Stopping…");
      this.emitState();
      return { ok: true };
    } catch (error) {
      if (this.isPeerDisconnectedError(error)) {
        const operation = this.enqueuePeerAction(conversationId, {
          kind: "cancel",
          params: { conversationId: ids.convId },
        });
        if (!operation.ok) return operation;
        conv.cancelling = true;
        conv.statusText = t("Waiting for connection…");
        this.emitState();
        return { ok: true, queued: true };
      }
      return { ok: false, error: errorMessage(error) };
    }
  },

  async replySharedPermission(conversationId, requestId, optionId) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
    const live = this.peerState.get(ids.peerId);
    if (live?.approve !== "peer") {
      return {
        ok: false,
        error: t(
          "Tool approvals are confirmed on the other computer. On that computer, open “Nearby computers → Paired computers → Other computer accessing me” and change the approval method to “The other computer can approve tools”.",
        ),
      };
    }
    const params = { conversationId: ids.convId, requestId, optionId: optionId || null };
    try {
      if (!this.peerClient.isConnected(ids.peerId)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "permission", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      this.peerClient.noteConversationActivity?.(ids.peerId, ids.convId);
      await this.peerClient.request(ids.peerId, "session.permissionReply", { ...params, opId: randomUUID() }, 15000);
      if (conv.pendingPermission?.requestId === requestId) conv.pendingPermission = null;
      conv.updatedAt = nowIso();
      this.emitState();
      return { ok: true };
    } catch (error) {
      if (this.isPeerDisconnectedError(error)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "permission", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      return { ok: false, error: errorMessage(error) };
    }
  },

  async replySharedQuestion(conversationId, requestId, action, content) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
    const live = this.peerState.get(ids.peerId);
    if (live?.approve !== "peer") {
      return {
        ok: false,
        error: t(
          "Questions are confirmed on the other computer. On that computer, open “Nearby computers → Paired computers → Other computer accessing me” and set this computer to “The other computer can approve tools”.",
        ),
      };
    }
    const params = {
      conversationId: ids.convId,
      requestId,
      action,
      ...(action === "accept" ? { content: content && typeof content === "object" ? content : {} } : {}),
    };
    try {
      if (!this.peerClient.isConnected(ids.peerId)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "question", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      this.peerClient.noteConversationActivity?.(ids.peerId, ids.convId);
      await this.peerClient.request(ids.peerId, "session.questionReply", { ...params, opId: randomUUID() }, 15000);
      if (Array.isArray(conv.pendingQuestions)) {
        conv.pendingQuestions = conv.pendingQuestions.filter((q) => q.requestId !== requestId);
      }
      conv.updatedAt = nowIso();
      this.emitState();
      return { ok: true };
    } catch (error) {
      if (this.isPeerDisconnectedError(error)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "question", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      return { ok: false, error: errorMessage(error) };
    }
  },

  async setSharedOption(conversationId, configId, value) {
    const ids = parsePeerConversationId(conversationId);
    const conv = this.sharedConversations.get(conversationId);
    if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
    const params = { conversationId: ids.convId, configId, value };
    try {
      if (!this.peerClient.isConnected(ids.peerId)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "option", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      const result = await this.peerClient.request(ids.peerId, "session.setOption", { ...params, opId: randomUUID() }, 30000);
      if (Array.isArray(result?.configOptions)) conv.configOptions = result.configOptions;
      this.emitState();
      return { ok: true, configOptions: Array.isArray(conv.configOptions) ? conv.configOptions : [] };
    } catch (error) {
      if (this.isPeerDisconnectedError(error)) {
        const operation = this.enqueuePeerAction(conversationId, { kind: "option", params });
        if (!operation.ok) return operation;
        return { ok: true, queued: true };
      }
      return { ok: false, error: errorMessage(error) };
    }
  },

  // -------------------------------------------------------------------------
  // C side: turn completion + event fan-out hooks
  // -------------------------------------------------------------------------

  waitForTurn(convId, turnId, timeoutMs = PEER_PROMPT_IDLE_TIMEOUT_MS) {
    const existing = this.turnResults.get(convId);
    if (existing && existing.turnId === turnId) return Promise.resolve(existing);
    return new Promise((resolve) => {
      let set = this.turnWaiters.get(convId);
      if (!set) {
        set = new Set();
        this.turnWaiters.set(convId, set);
      }
      let timer = null;
      let entry = null;
      const finish = (value) => {
        if (timer) clearTimeout(timer);
        set.delete(entry);
        if (!set.size) this.turnWaiters.delete(convId);
        resolve(value);
      };
      const touch = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          finish({ turnId, stopReason: null, error: t("Timed out waiting for the turn to finish") });
        }, timeoutMs);
        timer.unref?.();
      };
      entry = { turnId, finish, touch };
      set.add(entry);
      touch();
    });
  },

  touchTurnWaiters(convId) {
    const set = this.turnWaiters.get(convId);
    if (!set) return;
    for (const waiter of [...set]) waiter.touch?.();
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
