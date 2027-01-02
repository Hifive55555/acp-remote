import { PairingPrompt } from "./components/PairingPrompt";
import { readPreference, savePreference } from "./lib/preferences";
import { AndroidHome, AndroidNewConversation } from "./components/AndroidHome";
import { applyDelta, dropPages, trimCache, type MessageCache } from "./lib/message-cache";
import { MobileTopBar } from "./components/MobileTopBar";
import { NotificationCenter } from "./components/NotificationCenter";
import { offerIntro, useTutorialRun } from "./features/tutorial/store";
import { AlertTriangle, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AcpRemoteBridge } from "./lib/bridge";
import { getLocale, t, useLocale } from "./lib/i18n";
import { connectionDisplayName, profileDisplayName } from "./lib/profiles";
import type {
  ActionResult,
  AppSnapshot,
  ConversationMessageEvent,
  CreateConversationOptions,
  DraftOptionSelection,
  Message,
  MessageAttachment,
  PromptAttachment,
  ServerProfile,
} from "./lib/types";
import { DEFAULT_NETWORK_PROXY, EMPTY_PEER_SETTINGS, EMPTY_SNAPSHOT } from "./lib/types";
import { ConversationView } from "./components/ConversationView";
import { PendingConversationView } from "./components/PendingConversationView";
import { EmptyState } from "./components/EmptyState";
import type { SettingsTab } from "./components/AppSettingsModal";
import {
  MarkdownFileLinkContext,
  MarkdownFileLinkTargetContext,
} from "./components/MarkdownBlock";
import { PetOverlay } from "./components/PetOverlay";
import { LinkContextMenu } from "./components/LinkContextMenu";
import type { RenameTarget } from "./components/RenameConversationModal";
import { Sidebar } from "./components/Sidebar";
import { Spinner } from "./components/ui";
import { WindowTitleBar } from "./components/WindowTitleBar";
import { availablePluginUpdates } from "./lib/plugin-market";
import {
  PREVIEW_DEFAULT_WIDTH,
  SIDEBAR_FULLSCREEN_BREAKPOINT,
  computeNotificationPlacement,
  computeSidebarLayout,
  type FullscreenSidebar,
  type SidebarFocus,
} from "./lib/layout";
import { resolveWorkspaceLink } from "./lib/preview";
import {
  baseName,
  filesPathOf,
  findVisibleConversation,
  firstVisibleConversationId,
  isConversationVisibleInView,
  nextVisibleConversationId,
  type ConversationGroupMode,
} from "./lib/format";
import { configureDraftPersistence, draftStorageKey, hydrateDrafts, loadDraft, removeDraft, saveDraft } from "./lib/drafts";
import { clearComposerAttachments, loadComposerAttachments, saveComposerAttachments } from "./lib/composer";
import {
  appendQueuedPrompt,
  combineQueuedPrompts,
  createQueuedPrompt,
  takeQueuedPromptBatch,
  withdrawQueuedPrompt as removeQueuedPrompt,
  type QueuedPrompt,
  type QueuedPromptAttachment,
} from "./lib/message-queue";
import { hostWorkspaceDraftKey, sendFirstPrompt, type PendingConversation } from "./lib/new-conversation";
import {
  DEFAULT_FONT_SIZE,
  FONT_FAMILY_STORAGE_KEY,
  FONT_SIZE_STORAGE_KEY,
  HARNESS_MARKER_STORAGE_KEY,
  fontFamilyStack,
  fontSizeScale,
  normalizeFontFamily,
  normalizeFontSize,
  normalizeHarnessMarker,
} from "./lib/appearance";
import {
  THINKING_INDICATOR_STORAGE_KEY,
  normalizeThinkingIndicator,
  type ThinkingIndicatorStyle,
} from "./lib/thinking-indicator";
import {
  COLOR_THEME_STORAGE_KEY,
  applyThemeColors,
  collectThemePacks,
  resolveColorTheme,
} from "./lib/themes";
import {
  SHORTCUT_DEFINITIONS,
  comboFromEvent,
  isEditableTarget,
  isModifierShortcut,
  loadShortcutOverrides,
  resetShortcutOverride,
  resolveBindings,
  saveShortcutOverrides,
  setShortcutOverride,
  type ShortcutOverrides,
} from "./lib/shortcuts";
import { classifyError, type ErrorInfo } from "../electron/lib/error-info.mjs";
import {
  createNotificationTracker,
  diffConversationNotifications,
  mergeNotifications,
  pruneNotifications,
  type ConversationNotification,
} from "./lib/conversation-notifications";

type Toast = { text: string; error?: boolean; info?: ErrorInfo | null };

type AndroidBars = {
  ready?: () => void;
  setColor?: (rgb: number) => void;
  notify?: (title: string, message: string, count: number) => void;
  clearNotifications?: () => void;
};

function androidBars(): AndroidBars | null {
  return (window as Window & { acpBars?: AndroidBars }).acpBars ?? null;
}

/** Recent messages fetched initially and per older-history page. */
const HISTORY_PAGE_SIZE = 50;
const EMPTY_QUEUED_PROMPTS: QueuedPrompt[] = [];

function emptyMessageCache(): MessageCache {
  return { messages: {}, loaded: {}, hasMore: {}, nextCursor: {}, totalCount: {} };
}

/** Loaded on demand so the settings/creation dialogs stay out of the first chunk. */
const AppSettingsModal = lazy(() =>
  import("./components/AppSettingsModal").then((module) => ({ default: module.AppSettingsModal })),
);
const NewConversationModal = lazy(() =>
  import("./components/NewConversationModal").then((module) => ({ default: module.NewConversationModal })),
);
const RenameConversationModal = lazy(() =>
  import("./components/RenameConversationModal").then((module) => ({
    default: module.RenameConversationModal,
  })),
);
const ConversationTagsModal = lazy(() =>
  import("./components/ConversationTagsModal").then((module) => ({
    default: module.ConversationTagsModal,
  })),
);
const ConfirmDialog = lazy(() =>
  import("./components/ConfirmDialog").then((module) => ({
    default: module.ConfirmDialog,
  })),
);
const PreviewSidebar = lazy(() =>
  import("./components/PreviewSidebar").then((module) => ({ default: module.PreviewSidebar })),
);

/**
 * Keep a lightweight message count before dropping embedded bodies (browser
 * demo and snapshot from controllers that predate `messageCount`).
 */
function withMessageCount<T extends { messageCount?: number; messages: Message[] }>(
  conv: T,
): T {
  const messageCount =
    conv.messageCount ?? (Array.isArray(conv.messages) ? conv.messages.length : undefined);
  return { ...conv, ...(messageCount !== undefined ? { messageCount } : {}), messages: [] };
}

/** Tolerate snapshots from a controller that predates the peer fields. */
function normalizeSnapshot(state: AppSnapshot): AppSnapshot {
  return {
    ...state,
    connections: Array.isArray(state.connections) && state.connections.length
      ? state.connections
      : state.connection
        ? [state.connection]
        : [],
    // Renderer snapshots omit message bodies; the message cache owns them.
    // Older hosts and the browser demo still embed messages, so derive the
    // lightweight count before dropping the bodies.
    conversations: Array.isArray(state.conversations)
      ? state.conversations.map(withMessageCount)
      : [],
    sharedConversations: Array.isArray(state.sharedConversations)
      ? state.sharedConversations.map(withMessageCount)
      : [],
    peers: state.peers ?? [],
    discoveredPeers: state.discoveredPeers ?? [],
    pendingPeerPairings: state.pendingPeerPairings ?? [],
    peerSettings: { ...EMPTY_PEER_SETTINGS, ...(state.peerSettings || {}) },
    networkProxy: { ...DEFAULT_NETWORK_PROXY, ...(state.networkProxy || {}) },
    plugins: state.plugins ?? [],
  };
}

function initialTheme(): "light" | "dark" {
  const saved = readPreference("acp-remote-theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * Width of the actual CSS layout viewport. Window.innerWidth can disagree with
 * the rendered width in Android WebView when the soft keyboard opens, which
 * used to flip the mobile layout back to the docked desktop layout.
 */
function measureViewportWidth(): number {
  const root = document.getElementById("root");
  const rootWidth = root?.getBoundingClientRect().width;
  if (rootWidth && Number.isFinite(rootWidth) && rootWidth > 0) {
    return Math.round(rootWidth);
  }
  const docWidth = document.documentElement?.clientWidth;
  if (docWidth && Number.isFinite(docWidth) && docWidth > 0) {
    return Math.round(docWidth);
  }
  return Math.round(window.innerWidth);
}
const TutorialExperience = lazy(() => import("./features/tutorial/TutorialExperience"));

export default function App({
  preview,
}: {
  preview?: {id: string} | null;
}) {
  const [api, setApi] = useState<AcpRemoteBridge | null>(() => window.acpRemote ?? null);
  // A plain browser preview has no preload bridge; load the demo bridge as a
  // separate chunk instead of shipping it in the production entry.
  useEffect(() => {
    if (api) return;
    let alive = true;
    void import("./lib/bridge")
      .then((module) => {
        if (alive) setApi(module.createDemoBridge());
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api]);

  if (!api) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--muted-foreground)" }}>
        <Spinner size={20} />
      </div>
    );
  }
  return (
    <AppContent
      api={api}
      demo={!window.acpRemote}
      preview={preview}
    />
  );
}

function AppContent({
  api,
  demo,
  preview,
}: {
  api: AcpRemoteBridge;
  preview?: {id: string} | null;
  demo: boolean;
}) {
  const android = api.platform === "android";
  const desktopWindow = !android && !demo;
  const locale = useLocale();
  // Keep the main process, plugin host, and existing menus on the same
  // language as the renderer (the preference is stored in localStorage).
  useEffect(() => {
    void api.setLocale(locale).catch(() => {});
  }, [api, locale]);
  const tutorial = useTutorialRun();
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [loaded, setLoaded] = useState(false);
  const [messageCache, setMessageCache] = useState<MessageCache>(emptyMessageCache);
  const messageCacheRef = useRef(messageCache);
  const messageRevisionsRef = useRef<Record<string, number>>({});
  const loadingOlderRef = useRef<Record<string, boolean>>({});
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [colorThemeId, setColorThemeId] = useState(
    () => readPreference(COLOR_THEME_STORAGE_KEY) ?? "",
  );
  const [fontFamily, setFontFamily] = useState(() =>
    normalizeFontFamily(readPreference(FONT_FAMILY_STORAGE_KEY)),
  );
  const [fontSize, setFontSize] = useState(() =>
    normalizeFontSize(readPreference(FONT_SIZE_STORAGE_KEY) ?? DEFAULT_FONT_SIZE),
  );
  const [harnessMarker, setHarnessMarker] = useState(() =>
    normalizeHarnessMarker(readPreference(HARNESS_MARKER_STORAGE_KEY)),
  );
  const [thinkingIndicator, setThinkingIndicator] = useState<ThinkingIndicatorStyle>(() =>
    normalizeThinkingIndicator(readPreference(THINKING_INDICATOR_STORAGE_KEY)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => readPreference("acp-remote-selected"));
  const [pendingConversation, setPendingConversation] = useState<PendingConversation | null>(null);
  const pendingConversationRef = useRef<PendingConversation | null>(null);
  const firstPrompts = useRef(new Map<string, PendingConversation>());
  const [sendingDrafts, setSendingDrafts] = useState(new Set<string>());
  const shortcutPlatform = api.platform || "linux";
  const [shortcutOverrides, setShortcutOverrides] = useState<ShortcutOverrides>(() =>
    loadShortcutOverrides(),
  );
  const shortcuts = useMemo(
    () => resolveBindings(SHORTCUT_DEFINITIONS, shortcutOverrides, shortcutPlatform),
    [shortcutOverrides, shortcutPlatform],
  );
  const shortcutHints = useMemo(
    () => ({
      newConversation: shortcuts.byId["conversation.new"]?.display || undefined,
      search: shortcuts.byId["conversation.search"]?.display || undefined,
      settings: shortcuts.byId["settings.open"]?.display || undefined,
      preview: shortcuts.byId["view.togglePreview"]?.display || undefined,
    }),
    [shortcuts],
  );
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;
  const shortcutActionsRef = useRef<Record<string, () => void>>({});
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [preselectProfile, setPreselectProfile] = useState<string | null>(null);
  const [preselectHarness, setPreselectHarness] = useState<string | null>(null);
  const [preselectWorkspace, setPreselectWorkspace] = useState<{
    path: string;
    filesSide?: "A" | "B";
  } | null>(null);
  const [preselectPrompt, setPreselectPrompt] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [conversationGroupMode, setConversationGroupMode] = useState<ConversationGroupMode>(() => {
    const stored = localStorage.getItem("acp-remote-conversation-group-mode");
    return stored === "workspace-tag" || stored === "tag-workspace" ? stored : "workspace";
  });
  const [showConversationTags, setShowConversationTags] = useState(
    () => readPreference("acp-remote-show-conversation-tags") === "1",
  );
  const [showArchived, setShowArchived] = useState(false);
  const [settingsPluginId, setSettingsPluginId] = useState<string | null>(null);
  const [pluginUpdateCount, setPluginUpdateCount] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(
    () => localStorage.getItem("acp-remote-preview-open") === "1",
  );
  // Keep the preview mounted while hidden to preserve the open file and let
  // the docked panel animate its width.
  const [previewMountedId, setPreviewMountedId] = useState<string | null>(null);
  const [previewFileRequest, setPreviewFileRequest] = useState<{
    conversationId: string;
    path: string;
    token: number;
  } | null>(null);
  const [previewAttachmentRequest, setPreviewAttachmentRequest] = useState<{
    conversationId: string;
    attachment: MessageAttachment;
    token: number;
  } | null>(null);
  const [previewTurnRequest, setPreviewTurnRequest] = useState<{
    conversationId: string;
    turnId: string;
    token: number;
  } | null>(null);
  const previewRequestSeq = useRef(0);
  const attachmentRequestSeq = useRef(0);
  const turnRequestSeq = useRef(0);
  const [leftOpen, setLeftOpen] = useState(
    () => localStorage.getItem("acp-remote-left-sidebar-open") !== "0",
  );
  const [sidebarFocus, setSidebarFocus] = useState<SidebarFocus>(() =>
    localStorage.getItem("acp-remote-sidebar-focus") === "right" ? "right" : "left",
  );
  const [sidebarSearchToken, setSidebarSearchToken] = useState(0);
  const [rightWidth, setRightWidth] = useState(() => {
    const saved = Number(localStorage.getItem("acp-remote-preview-width"));
    return Number.isFinite(saved) && saved > 0 ? saved : PREVIEW_DEFAULT_WIDTH;
  });
  const [viewportWidth, setViewportWidth] = useState(measureViewportWidth);
  const [fullscreenSidebar, setFullscreenSidebar] = useState<FullscreenSidebar>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const previousFullscreenSidebar = useRef<FullscreenSidebar>(null);
  const skipSidebarFocusRef = useRef(false);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [renameReturnFocus, setRenameReturnFocus] = useState<HTMLElement | null>(null);
  const [tagEditorId, setTagEditorId] = useState<string | null>(null);
  const [tagEditorReturnFocus, setTagEditorReturnFocus] = useState<HTMLElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteReturnFocus, setDeleteReturnFocus] = useState<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [queuedPrompts, setQueuedPrompts] = useState<Record<string, QueuedPrompt[]>>({});
  const queuedPromptsRef = useRef(queuedPrompts);
  queuedPromptsRef.current = queuedPrompts;
  const flushingQueuedRef = useRef(new Set<string>());
  const queueFlushFailedRef = useRef(new Set<string>());
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const changeConversationGroupMode = useCallback((mode: ConversationGroupMode) => {
    setConversationGroupMode(mode);
    localStorage.setItem("acp-remote-conversation-group-mode", mode);
  }, []);
  const changeShowConversationTags = useCallback((next: boolean) => {
    setShowConversationTags(next);
    savePreference("acp-remote-show-conversation-tags", next ? "1" : "0");
  }, []);
  const [notifications, setNotifications] = useState<ConversationNotification[]>([]);
  const androidNoticeCount = useRef(0);
  const notificationTracker = useRef(createNotificationTracker());
  const notificationSeeded = useRef(false);
  const allConversations = useMemo(
    () => [...snapshot.conversations, ...snapshot.sharedConversations],
    [snapshot.conversations, snapshot.sharedConversations],
  );

  const themePacks = useMemo(() => collectThemePacks(snapshot.plugins), [snapshot.plugins]);
  const colorTheme = useMemo(
    () => resolveColorTheme(themePacks, colorThemeId, theme),
    [themePacks, colorThemeId, theme],
  );
  const colorThemeColors = colorTheme?.variant.colors ?? null;
  const colorThemeSignature = useMemo(
    () => JSON.stringify(colorThemeColors ?? {}),
    [colorThemeColors],
  );
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoOpenedServer = useRef(false);

  const showToast = useCallback((text: string, error = false) => {
    setToast({ text, error, info: error ? classifyError(text, null, getLocale()) : null });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const updateQueuedPrompts = useCallback(
    (conversationId: string, updater: (current: QueuedPrompt[]) => QueuedPrompt[]) => {
      const current = queuedPromptsRef.current[conversationId] ?? EMPTY_QUEUED_PROMPTS;
      const nextList = updater(current);
      const next = { ...queuedPromptsRef.current };
      if (nextList.length === 0) delete next[conversationId];
      else next[conversationId] = nextList;
      queuedPromptsRef.current = next;
      setQueuedPrompts(next);
    },
    [],
  );

  const enqueueQueuedMessage = useCallback(
    (conversationId: string, text: string, attachments?: QueuedPromptAttachment[]) => {
      const item = createQueuedPrompt(text, attachments);
      updateQueuedPrompts(conversationId, (current) => appendQueuedPrompt(current, item));
      queueFlushFailedRef.current.delete(conversationId);
      return item;
    },
    [updateQueuedPrompts],
  );

  const withdrawQueuedMessage = useCallback(
    (conversationId: string, id: string): QueuedPrompt | null => {
      const { queue, item } = removeQueuedPrompt(
        queuedPromptsRef.current[conversationId] ?? EMPTY_QUEUED_PROMPTS,
        id,
      );
      if (!item) return null;
      updateQueuedPrompts(conversationId, () => queue);
      return item;
    },
    [updateQueuedPrompts],
  );

  const flushQueuedPrompts = useCallback(
    async (conversationId: string) => {
      if (flushingQueuedRef.current.has(conversationId)) return;
      const current = queuedPromptsRef.current[conversationId] ?? EMPTY_QUEUED_PROMPTS;
      if (!current.length) return;
      const { batch } = takeQueuedPromptBatch(current);
      if (!batch.length) return;
      const batchIds = new Set(batch.map((item) => item.id));
      flushingQueuedRef.current.add(conversationId);
      updateQueuedPrompts(conversationId, (list) =>
        list.filter((item) => !batchIds.has(item.id)),
      );
      const restore = () => {
        updateQueuedPrompts(conversationId, (list) => {
          const existing = new Set(list.map((item) => item.id));
          return [...batch.filter((item) => !existing.has(item.id)), ...list];
        });
      };
      const { text, attachments } = combineQueuedPrompts(batch);
      try {
        const result = await api.sendPrompt(
          conversationId,
          text,
          attachments.length ? attachments : undefined,
        );
        if (!result.ok) {
          restore();
          queueFlushFailedRef.current.add(conversationId);
          showToast(result.error || t("Failed to send"), true);
        } else {
          queueFlushFailedRef.current.delete(conversationId);
        }
      } catch (error) {
        restore();
        queueFlushFailedRef.current.add(conversationId);
        showToast(error instanceof Error ? error.message : t("Failed to send"), true);
      } finally {
        flushingQueuedRef.current.delete(conversationId);
      }
    },
    [api, showToast, updateQueuedPrompts],
  );

  const sendConversationPrompt = useCallback(
    async (
      conversationId: string,
      text: string,
      attachments?: QueuedPromptAttachment[],
    ): Promise<ActionResult> => {
      const conversations = snapshotRef.current;
      const conversation =
        conversations.conversations.find((item) => item.id === conversationId) ??
        conversations.sharedConversations.find((item) => item.id === conversationId);
      const queuedCount = queuedPromptsRef.current[conversationId]?.length ?? 0;
      const shouldQueue =
        conversation?.status === "running" ||
        conversation?.status === "starting" ||
        flushingQueuedRef.current.has(conversationId) ||
        queuedCount > 0;
      if (shouldQueue) {
        enqueueQueuedMessage(conversationId, text, attachments);
        if (conversation && (conversation.status === "idle" || conversation.status === "error")) {
          void flushQueuedPrompts(conversationId);
        }
        return { ok: true };
      }
      const files = attachments?.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
      return api.sendPrompt(conversationId, text, files);
    },
    [api, enqueueQueuedMessage, flushQueuedPrompts],
  );

  useEffect(() => {
    const conversationsById = new Map(allConversations.map((conv) => [conv.id, conv] as const));
    if (loaded) {
      let pruned: Record<string, QueuedPrompt[]> | null = null;
      for (const conversationId of Object.keys(queuedPromptsRef.current)) {
        if (conversationsById.has(conversationId)) continue;
        if (!pruned) pruned = { ...queuedPromptsRef.current };
        delete pruned[conversationId];
        queueFlushFailedRef.current.delete(conversationId);
      }
      if (pruned) {
        queuedPromptsRef.current = pruned;
        setQueuedPrompts(pruned);
      }
    }
    for (const [conversationId, list] of Object.entries(queuedPromptsRef.current)) {
      if (!list.length) continue;
      const conversation = conversationsById.get(conversationId);
      if (!conversation) continue;
      if (conversation.status === "running" || conversation.status === "starting") {
        queueFlushFailedRef.current.delete(conversationId);
        continue;
      }
      if (conversation.status !== "idle") continue;
      if (queueFlushFailedRef.current.has(conversationId)) continue;
      if (flushingQueuedRef.current.has(conversationId)) continue;
      void flushQueuedPrompts(conversationId);
    }
  }, [allConversations, loaded, queuedPrompts, flushQueuedPrompts]);

  const cacheVisits = useRef(new Map<string, number>());
  const activeIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (snapshot.loadError) showToast(snapshot.loadError, true);
  }, [snapshot.loadError, showToast]);

  const applyMessageEvent = useCallback((event: ConversationMessageEvent) => {
    const { conversationId, revision } = event;
    if (typeof conversationId !== "string" || typeof revision !== "number") return;
    const currentRevision = messageRevisionsRef.current[conversationId] ?? -1;
    if (revision < currentRevision) return;
    messageRevisionsRef.current[conversationId] = revision;
    const prev = messageCacheRef.current;
    function invalidate() {
      const next = dropPages(prev, [conversationId]);
      messageCacheRef.current = next;
      setMessageCache(next);
    }
    // Keep already-loaded pages current even while they are in the background.
    // Dropping a running conversation's page here made switching back show a
    // spinner and refetch while deltas were still arriving, which read as
    // flicker between conversations. Structural resets/mismatches still drop
    // the page so selection reloads its newest window.
    if (!prev.loaded[conversationId]) return;
    if ("invalidate" in event) return invalidate();
    const currentMessages = prev.messages[conversationId] ?? [];
    const replaced = "messages" in event;
    let nextMessages: Message[];
    if ("delta" in event) {
      // `delta.baseRevision` names the message-list revision that the
      // renderer must currently have. The event's `revision` is already the
      // next revision, so comparing it with `currentRevision` here would
      // reject every valid delta after the revision above was recorded.
      if (event.delta.baseRevision !== currentRevision) return invalidate();
      const merged = applyDelta(currentMessages, event.delta, currentRevision);
      if (!merged) return invalidate();
      nextMessages = merged;
    } else if (replaced) {
      nextMessages = Array.isArray(event.messages) ? event.messages : [];
    } else if (event.message && typeof event.message.id === "string") {
      const index = currentMessages.findIndex((message) => message.id === event.message.id);
      nextMessages =
        index >= 0
          ? currentMessages.map((message, i) => (i === index ? event.message : message))
          : [...currentMessages, event.message];
    } else {
      return;
    }
    const eventCount = typeof event.messageCount === "number" ? event.messageCount : undefined;
    const prevTotal = prev.totalCount[conversationId];
    let nextTotalCount: number;
    if (replaced) nextTotalCount = eventCount ?? nextMessages.length;
    else if (eventCount !== undefined) nextTotalCount = Math.max(eventCount, nextMessages.length);
    else if (typeof prevTotal === "number") nextTotalCount = Math.max(prevTotal, nextMessages.length);
    else nextTotalCount = nextMessages.length;
    const next: MessageCache = {
      messages: { ...prev.messages, [conversationId]: nextMessages },
      loaded: replaced ? { ...prev.loaded, [conversationId]: true } : prev.loaded,
      hasMore: replaced ? { ...prev.hasMore, [conversationId]: false } : prev.hasMore,
      nextCursor: replaced ? { ...prev.nextCursor, [conversationId]: null } : prev.nextCursor,
      totalCount: { ...prev.totalCount, [conversationId]: nextTotalCount },
    };
    messageCacheRef.current = next;
    setMessageCache(next);
  }, []);

  const fetchMessages = useCallback(
    async (conversationId: string) => {
      let result;
      try {
        result = await api.getConversationMessages(conversationId, { limit: HISTORY_PAGE_SIZE });
      } catch {
        return;
      }
      const revision = typeof result?.revision === "number" ? result.revision : 0;
      const currentRevision = messageRevisionsRef.current[conversationId] ?? -1;
      if (!result?.ok) {
        if (result?.error) showToast(result.error, true);
        if (revision < currentRevision) return;
        messageRevisionsRef.current[conversationId] = revision;
        const prev = messageCacheRef.current;
        if (prev.loaded[conversationId]) return;
        const next: MessageCache = {
          ...prev,
          messages: { ...prev.messages, [conversationId]: prev.messages[conversationId] ?? [] },
          loaded: { ...prev.loaded, [conversationId]: true },
          hasMore: { ...prev.hasMore, [conversationId]: false },
          nextCursor: { ...prev.nextCursor, [conversationId]: null },
          totalCount: { ...prev.totalCount, [conversationId]: prev.totalCount[conversationId] ?? 0 },
        };
        messageCacheRef.current = next;
        setMessageCache(next);
        return;
      }
      if (revision < currentRevision) {
        // A newer message event arrived while the history was in flight; keep
        // the incremental cache and only retry if we never had a full history.
        if (activeIdRef.current === conversationId && !messageCacheRef.current.loaded[conversationId]) {
          void fetchMessages(conversationId);
        }
        return;
      }
      messageRevisionsRef.current[conversationId] = revision;
      const prev = messageCacheRef.current;
      const messages = Array.isArray(result.messages) ? result.messages : [];
      const next: MessageCache = {
        ...prev,
        messages: {
          ...prev.messages,
          [conversationId]: messages,
        },
        loaded: { ...prev.loaded, [conversationId]: true },
        hasMore: { ...prev.hasMore, [conversationId]: Boolean(result.hasMore) },
        nextCursor: {
          ...prev.nextCursor,
          [conversationId]: typeof result.nextCursor === "number" ? result.nextCursor : null,
        },
        totalCount: {
          ...prev.totalCount,
          [conversationId]: typeof result.totalCount === "number" ? result.totalCount : messages.length,
        },
      };
      messageCacheRef.current = next;
      setMessageCache(next);
    },
    [api, showToast],
  );

  /** Prepend the next older page of a conversation's history. */
  const loadOlderMessages = useCallback(
    async (conversationId: string) => {
      const cache = messageCacheRef.current;
      if (!cache.loaded[conversationId] || !cache.hasMore[conversationId]) return;
      const cursor = cache.nextCursor[conversationId];
      if (typeof cursor !== "number" || cursor <= 0) return;
      if (loadingOlderRef.current[conversationId]) return;
      loadingOlderRef.current[conversationId] = true;
      try {
        let result;
        try {
          result = await api.getConversationMessages(conversationId, {
            limit: HISTORY_PAGE_SIZE,
            before: cursor,
          });
        } catch {
          return;
        }
        if (!result?.ok) return;
        const prev = messageCacheRef.current;
        if (!prev.loaded[conversationId] ||
            (result.revision ?? 0) < (messageRevisionsRef.current[conversationId] ?? -1)) return;
        const existing = prev.messages[conversationId] ?? [];
        const existingIds = new Set(existing.map((message) => message.id));
        const older = (Array.isArray(result.messages) ? result.messages : []).filter(
          (message) => !existingIds.has(message.id),
        );
        const merged = [...older, ...existing];
        const revision = typeof result.revision === "number" ? result.revision : 0;
        messageRevisionsRef.current[conversationId] = Math.max(
          messageRevisionsRef.current[conversationId] ?? -1,
          revision,
        );
        const next: MessageCache = {
          ...prev,
          messages: { ...prev.messages, [conversationId]: merged },
          hasMore: { ...prev.hasMore, [conversationId]: Boolean(result.hasMore) },
          nextCursor: {
            ...prev.nextCursor,
            [conversationId]: typeof result.nextCursor === "number" ? result.nextCursor : null,
          },
          totalCount: {
            ...prev.totalCount,
            [conversationId]:
              typeof result.totalCount === "number"
                ? Math.max(result.totalCount, merged.length)
                : Math.max(prev.totalCount[conversationId] ?? 0, merged.length),
          },
        };
        messageCacheRef.current = next;
        setMessageCache(next);
      } finally {
        loadingOlderRef.current[conversationId] = false;
      }
    },
    [api],
  );

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    savePreference("acp-remote-theme", theme);
  }, [theme]);

  useEffect(() => {
    // The colors themselves are captured by the signature; snapshot objects may
    // change identity even when the selected plugin theme did not.
    applyThemeColors(document.documentElement.style, colorThemeColors);
  }, [colorThemeSignature]);

  useEffect(() => {
    savePreference(COLOR_THEME_STORAGE_KEY, colorThemeId);
  }, [colorThemeId]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--font-sans", fontFamilyStack(fontFamily));
    root.style.setProperty("--ui-font-scale", String(fontSizeScale(fontSize)));
    savePreference(FONT_FAMILY_STORAGE_KEY, fontFamily);
    savePreference(FONT_SIZE_STORAGE_KEY, String(fontSize));
  }, [fontFamily, fontSize]);

  useEffect(() => {
    savePreference(HARNESS_MARKER_STORAGE_KEY, harnessMarker);
  }, [harnessMarker]);

  useEffect(() => {
    document.documentElement.dataset.thinkingIndicator = thinkingIndicator;
    savePreference(THINKING_INDICATOR_STORAGE_KEY, thinkingIndicator);
  }, [thinkingIndicator]);

  useEffect(() => {
    saveShortcutOverrides(shortcutOverrides);
  }, [shortcutOverrides]);

  useEffect(() => {
    localStorage.setItem("acp-remote-preview-open", previewOpen ? "1" : "0");
  }, [previewOpen]);

  useEffect(() => {
    localStorage.setItem("acp-remote-left-sidebar-open", leftOpen ? "1" : "0");
  }, [leftOpen]);

  useEffect(() => {
    localStorage.setItem("acp-remote-sidebar-focus", sidebarFocus);
  }, [sidebarFocus]);

  useEffect(() => {
    localStorage.setItem("acp-remote-preview-width", String(rightWidth));
  }, [rightWidth]);

  useEffect(() => {
    const updateViewport = () => {
      const width = measureViewportWidth();
      setViewportWidth(width);
      if (!android && width >= SIDEBAR_FULLSCREEN_BREAKPOINT) setFullscreenSidebar(null);
    };
    updateViewport();
    window.addEventListener("resize", updateViewport);
    window.visualViewport?.addEventListener("resize", updateViewport);
    window.addEventListener("orientationchange", updateViewport);
    // Browser zoom (Ctrl+= in Electron) changes the CSS viewport without
    // always emitting a window resize; observing the root catches both.
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(updateViewport);
    observer?.observe(document.getElementById("root") ?? document.documentElement);
    return () => {
      window.removeEventListener("resize", updateViewport);
      window.visualViewport?.removeEventListener("resize", updateViewport);
      window.removeEventListener("orientationchange", updateViewport);
      observer?.disconnect();
    };
  }, [android]);

  useEffect(() => {
    let alive = true;
    configureDraftPersistence((conversationId, shared, text) => {
      void api.saveDraft(conversationId, shared, text).catch(() => {});
    });
    const offState = api.onState((state) => {
      if (alive) setSnapshot(normalizeSnapshot(state));
    });
    const offMessages = api.onConversationMessage((event) => {
      if (alive) applyMessageEvent(event);
    });
    void Promise.all([
      api.getState(),
      api.getDrafts().catch(() => null),
    ]).then(([state, drafts]) => {
      if (!alive) return;
      if (drafts?.ok && drafts.drafts) hydrateDrafts(drafts.drafts);
      const initial = normalizeSnapshot(state);
      setSnapshot(initial);
      setLoaded(true);
      if (!android && !demo && !preview) offerIntro(initial);
    });
    return () => {
      alive = false;
      configureDraftPersistence(null);
      offState();
      offMessages();
    };
  }, [android, api, applyMessageEvent]);

  useEffect(() => {
    if (android || !loaded || autoOpenedServer.current || demo) return;
    autoOpenedServer.current = true;
    if (snapshot.profiles.length === 0 && snapshot.connection.status === "offline") {
      setSettingsTab("servers");
      setSettingsOpen(true);
    }
  }, [loaded, snapshot.profiles.length, snapshot.connection.status, demo, android]);

  // Check the plugin market once after startup and remind the user when
  // installed plugins have updates. Failures stay silent; the settings page
  // offers a manual refresh with an error message.
  const hasInstalledPlugins = (snapshot.plugins?.length ?? 0) > 0;
  useEffect(() => {
    if (android || !loaded || !hasInstalledPlugins) return;
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .listPluginMarket()
        .then((result) => {
          if (!alive || !result.ok || !result.plugins) return;
          const updates = availablePluginUpdates(result.plugins);
          setPluginUpdateCount(updates.length);
          if (updates.length > 0) {
            const names = updates.map((entry) => entry.name).join(t(", "));
            showToast(
              t(
                updates.length === 1
                  ? "1 plugin update available: {names}. Update it in Settings → Plugins."
                  : "{count} plugin updates available: {names}. Update them in Settings → Plugins.",
                { count: updates.length, names },
              ),
            );
          }
        })
        .catch(() => {
          /* startup update check is best-effort */
        });
    }, 3000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, android, hasInstalledPlugins, loaded, showToast]);

  useEffect(() => {
    if (!loaded) return;
    if (pendingConversation) return;
    // Restore the persisted selection only when it is visible in the restored
    // sidebar view; never resurrect an archived conversation in the active view.
    const visible = findVisibleConversation(
      snapshot.conversations,
      snapshot.sharedConversations,
      selectedId,
      showArchived,
    );
    const nextId = visible?.id ?? null;
    if (nextId !== selectedId) {
      setSelectedId(nextId);
      savePreference("acp-remote-selected", nextId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const selectConversation = useCallback((id: string) => {
    pendingConversationRef.current = null;
    setPendingConversation(null);
    setSelectedId(id);
    setFullscreenSidebar(null);
    setNotifications((current) =>
      current.some((notification) => notification.conversationId === id)
        ? current.filter((notification) => notification.conversationId !== id)
        : current,
    );
    if (android) {
      androidNoticeCount.current = 0;
      androidBars()?.clearNotifications?.();
    }
    savePreference("acp-remote-selected", id);
  }, [android]);

  const dismissNotification = useCallback((id: string) => {
    setNotifications((current) =>
      current.some((notification) => notification.id === id)
        ? current.filter((notification) => notification.id !== id)
        : current,
    );
  }, []);

  const clearFinishedNotifications = useCallback(() => {
    setNotifications((current) =>
      current.some((notification) => notification.kind !== "approval")
        ? current.filter((notification) => notification.kind === "approval")
        : current,
    );
  }, []);

  const openNotificationConversation = useCallback(
    (conversationId: string) => selectConversation(conversationId),
    [selectConversation],
  );

  const replyNotificationPermission = useCallback(
    async (conversationId: string, requestId: string, optionId: string | null) => {
      try {
        const result = await api.replyPermission(conversationId, requestId, optionId);
        if (!result.ok) {
          showToast(result.error || t("Failed to reply to the permission request"), true);
          return;
        }
        setNotifications((current) =>
          current.filter(
            (notification) =>
              !(
                notification.kind === "approval" &&
                notification.conversationId === conversationId &&
                notification.requestId === requestId
              ),
          ),
        );
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : t("Failed to reply to the permission request"),
          true,
        );
      }
    },
    [api, showToast],
  );

  const selectedMeta = useMemo(
    () =>
      pendingConversation
        ? null
        : findVisibleConversation(
            snapshot.conversations,
            snapshot.sharedConversations,
            selectedId,
            showArchived,
          ),
    [snapshot.conversations, snapshot.sharedConversations, selectedId, pendingConversation, showArchived],
  );
  const effectiveSelectedId = selectedMeta?.id ?? null;
  // Keep the active id synchronous with selection so an in-flight history
  // fetch retry already knows which conversation the user just switched to,
  // rather than waiting for passive effects after the next paint.
  activeIdRef.current = effectiveSelectedId;
  const tagEditorConversation = useMemo(
    () =>
      tagEditorId
        ? snapshot.conversations.find((conv) => conv.id === tagEditorId) ?? null
        : null,
    [snapshot.conversations, tagEditorId],
  );
  useEffect(() => {
    if (effectiveSelectedId) cacheVisits.current.set(effectiveSelectedId, performance.now());
    const prev = messageCacheRef.current;
    const next = trimCache(prev, effectiveSelectedId, cacheVisits.current);
    if (prev !== next) {
      messageCacheRef.current = next;
      setMessageCache(next);
    }
  }, [effectiveSelectedId, messageCache.loaded]);
  const selectedUnreadId = selectedMeta?.unread ? selectedMeta.id : null;
  useEffect(() => {
    if (!loaded || !selectedUnreadId) return;
    void api.markConversationRead(selectedUnreadId).catch(() => {});
  }, [api, loaded, selectedUnreadId]);
  const previewRequested = previewOpen || fullscreenSidebar === "right";
  useEffect(() => {
    if (previewRequested && effectiveSelectedId) setPreviewMountedId(effectiveSelectedId);
  }, [previewRequested, effectiveSelectedId]);

  useEffect(() => {
    if (!previewRequested && previewMountedId && previewMountedId !== effectiveSelectedId) {
      setPreviewMountedId(null);
    }
  }, [effectiveSelectedId, previewRequested, previewMountedId]);

  const selectedMessages = effectiveSelectedId
    ? messageCache.messages[effectiveSelectedId]
    : undefined;
  const selected = useMemo(
    () => (selectedMeta ? { ...selectedMeta, messages: selectedMessages ?? [] } : null),
    [selectedMeta, selectedMessages],
  );
  const selectedShare = snapshot.sharedConversations.find(conv => conv.id === effectiveSelectedId)?.shared;
  const sharedWorkspacePath = selectedShare?.workspacePath;
  const selectedWorkspaceRoot =
    sharedWorkspacePath ?? (selectedMeta ? filesPathOf(selectedMeta) : "");
  const canRevealWorkspaceFile = Boolean(
    selectedMeta &&
      !("shared" in selectedMeta) &&
      (selectedMeta.local || selectedMeta.filesSide !== "B"),
  );
  const selectedMessagesLoaded = selectedMeta ? Boolean(messageCache.loaded[selectedMeta.id]) : true;

  // A file request belongs to the conversation that produced it.
  useEffect(() => {
    setPreviewFileRequest((current) =>
      current && current.conversationId !== effectiveSelectedId ? null : current,
    );
    setPreviewAttachmentRequest((current) =>
      current && current.conversationId !== effectiveSelectedId ? null : current,
    );
    setPreviewTurnRequest((current) =>
      current && current.conversationId !== effectiveSelectedId ? null : current,
    );
  }, [effectiveSelectedId]);

  useEffect(() => {
    if (!effectiveSelectedId || selectedMessagesLoaded) return;
    void fetchMessages(effectiveSelectedId);
  }, [effectiveSelectedId, selectedMessagesLoaded, fetchMessages]);

  // The snapshot carries only message counts. If the selected conversation's
  // history changed without an event we received (peer resync, reload), pull
  // the fresh list.
  useEffect(() => {
    if (!effectiveSelectedId || !selectedMeta) return;
    const count = selectedMeta.messageCount;
    if (typeof count !== "number") return;
    const cached = messageCacheRef.current;
    if (!cached.loaded[effectiveSelectedId]) return;
    const cachedTotal = cached.totalCount[effectiveSelectedId];
    const windowed = Boolean(cached.hasMore[effectiveSelectedId]);
    // A windowed cache holds only the newest page, so its array length is
    // smaller than the total by design; compare against totalCount instead.
    const mismatch =
      typeof cachedTotal === "number"
        ? cachedTotal !== count
        : (cached.messages[effectiveSelectedId] || []).length !== count;
    if (windowed && mismatch) {
      // Older pages were loaded; a mismatch here means messages were removed or
      // replaced. Refetch the latest page (peak memory stays bounded).
      void fetchMessages(effectiveSelectedId);
      return;
    }
    if (mismatch) {
      void fetchMessages(effectiveSelectedId);
    }
  }, [effectiveSelectedId, selectedMeta, fetchMessages]);

  // Drop cached histories for conversations that no longer exist.
  useEffect(() => {
    if (!loaded) return;
    const validIds = new Set<string>();
    for (const conv of snapshot.conversations) validIds.add(conv.id);
    for (const conv of snapshot.sharedConversations) validIds.add(conv.id);
    const prev = messageCacheRef.current;
    const nextMessages: Record<string, Message[]> = {};
    const nextLoaded: Record<string, boolean> = {};
    const nextHasMore: Record<string, boolean> = {};
    const nextCursor: Record<string, number | null> = {};
    const nextTotalCount: Record<string, number> = {};
    let changed = false;
    for (const [id, messages] of Object.entries(prev.messages)) {
      if (validIds.has(id)) {
        nextMessages[id] = messages;
        nextLoaded[id] = Boolean(prev.loaded[id]);
        nextHasMore[id] = Boolean(prev.hasMore[id]);
        nextCursor[id] = prev.nextCursor[id] ?? null;
        nextTotalCount[id] = prev.totalCount[id] ?? messages.length;
      } else {
        changed = true;
      }
    }
    for (const id of cacheVisits.current.keys()) {
      if (!validIds.has(id)) cacheVisits.current.delete(id);
    }
    for (const id of Object.keys(messageRevisionsRef.current)) {
      if (!validIds.has(id)) delete messageRevisionsRef.current[id];
    }
    if (changed) {
      const next: MessageCache = {
        messages: nextMessages,
        loaded: nextLoaded,
        hasMore: nextHasMore,
        nextCursor,
        totalCount: nextTotalCount,
      };
      messageCacheRef.current = next;
      setMessageCache(next);
    }
  }, [loaded, snapshot.conversations, snapshot.sharedConversations]);

  const selectedConnection = useMemo(() => {
    const profileId = selected?.profileId;
    if (profileId) {
      const match = snapshot.connections.find((item) => item.profileId === profileId);
      if (match) return match;
    }
    return snapshot.connection;
  }, [selected?.profileId, snapshot.connections, snapshot.connection]);

  const withBusy = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  }, []);

  const connectProfile = useCallback(
    async (profile: ServerProfile): Promise<ActionResult> => {
      const existing = profile.id
        ? snapshot.profiles.find((p) => p.id === profile.id)
        : snapshot.profiles.find(
            (p) =>
              p.mode === profile.mode &&
              (profile.mode === "alias"
                ? p.alias === profile.alias
                : p.host === profile.host &&
                  Number(p.port || 22) === Number(profile.port || 22) &&
                  p.user === profile.user &&
                  p.identityFile === profile.identityFile),
          );
      const payload: ServerProfile = { ...profile, id: existing?.id || profile.id || "" };
      const result = await withBusy(() => api.connect(payload));
      if (result.ok) {
        showToast(
          t("Connected to {server}", {
            server: profileDisplayName(existing ?? profile, t("Server")),
          }),
        );
      } else {
        showToast(result.error || t("Connection failed"), true);
      }
      return result;
    },
    [api, snapshot.profiles, withBusy, showToast],
  );

  const quickConnect = useCallback(
    (profileId: string) => {
      const profile = snapshot.profiles.find((p) => p.id === profileId);
      if (profile) void connectProfile(profile);
    },
    [snapshot.profiles, connectProfile],
  );

  const openNewConversation = useCallback(
    (
      harnessId?: string | null,
      profileId?: string | null,
      workspace?: { path: string; filesSide?: "A" | "B" } | null,
      prompt?: string | null,
    ) => {
      setPreselectProfile(profileId ?? null);
      setPreselectHarness(harnessId ?? null);
      setPreselectWorkspace(workspace ?? null);
      setPreselectPrompt(prompt ?? null);
      setNewConvOpen(true);
    },
    [],
  );

  const showPendingConversation = useCallback((next: PendingConversation) => {
    const draft = firstPrompts.current.get(next.key) ?? next;
    pendingConversationRef.current = draft;
    setPendingConversation(draft);
    setFullscreenSidebar(null);
  }, []);

  const prepareConversation = useCallback(
    (opts: CreateConversationOptions, initialDraft?: string) => {
      const connection = snapshot.connections.find((item) => item.profileId === opts.profileId) ?? snapshot.connection;
      const harness = connection?.info?.harnesses.find((item) => item.id === opts.harnessId);
      // Some Hosts refresh their Harness list before the plugin-scoped metadata
      // is attached. Resolve the owning plugin from the client catalog as a
      // fallback so credential errors can still open the right settings page.
      const pluginId = harness?.pluginId || snapshot.plugins?.find((plugin) =>
        plugin.harnesses?.some((item) => item.id === opts.harnessId || item.kind === harness?.kind),
      )?.id;
      const local = Boolean(connection.local);
      const filesSide = !local && opts.filesSide === "B" ? "B" : "A";
      const workspacePath = filesSide === "B" ? opts.remoteWorkspace : opts.localWorkspace;
      const key = hostWorkspaceDraftKey(opts);
      if (initialDraft) saveDraft(key, initialDraft, "workspace");
      showPendingConversation({
        key,
        title: opts.title || t("New conversation"),
        profileId: opts.profileId ?? connection.profileId ?? undefined,
        local,
        filesSide,
        envAllow: local ? "A" : opts.envAllow,
        workspacePath,
        workspaceName: baseName(workspacePath || "") || t("Untitled workspace"),
        hostName: connection?.info?.hostname || connection?.label || "",
        initialDraft: initialDraft || undefined,
        pluginId,
        harnessKind: harness?.kind || opts.harnessId,
        harnessName: harness?.name || opts.harnessId,
        configure: (selections, change) => api.configureNewConversation(opts, selections, change),
        create: (initialOptions) => api.createConversation({ ...opts, initialOptions }),
      });
    },
    [api, showPendingConversation, snapshot.connection, snapshot.connections],
  );

  const startPluginDevelopment = useCallback(async (): Promise<ActionResult> => {
    const result = await api.preparePluginDevelopment();
    if (!result.ok || !result.workspacePath) return result;
    setSettingsOpen(false);
    setSettingsPluginId(null);
    openNewConversation(
      undefined,
      undefined,
      { path: result.workspacePath, filesSide: "A" },
      result.prompt ?? null,
    );
    return result;
  }, [api, openNewConversation]);

  const sendPendingPrompt = useCallback(async (text: string, attachments?: PromptAttachment[], selections?: DraftOptionSelection[]) => {
    const pending = pendingConversationRef.current;
    if (!pending || firstPrompts.current.has(pending.key)) return false;
    firstPrompts.current.set(pending.key, pending);
    setSendingDrafts((keys) => new Set(keys).add(pending.key));
    const result = await sendFirstPrompt(
      () => pending.create(selections),
      (id, body, files) => api.sendPrompt(id, body, files),
      text,
      attachments,
      (id) => {
        // Switch to the real conversation as soon as it exists. This lets the
        // user see the submitted message and streaming state while the first
        // turn is running instead of staying on the empty pending screen.
        if (pendingConversationRef.current === pending) selectConversation(id);
      },
    );
    if (result.id) {
      const attachmentKey = draftStorageKey(pending.key, "workspace");
      if (!result.ok) {
        saveDraft(result.id, loadDraft(pending.key, "workspace"), Boolean(pending.peerId));
        saveComposerAttachments(result.id, Boolean(pending.peerId), loadComposerAttachments(attachmentKey));
      }
      removeDraft(pending.key, "workspace");
      clearComposerAttachments(attachmentKey);
      if (pendingConversationRef.current === pending) selectConversation(result.id);
    }
    firstPrompts.current.delete(pending.key);
    setSendingDrafts((keys) => {
      const next = new Set(keys);
      next.delete(pending.key);
      return next;
    });
    if (!result.ok) showToast(result.error || t("Failed to send"), true);
    return result.ok;
  }, [api, selectConversation, showToast]);

  const requestDeleteConversation = useCallback(
    (id: string, returnFocusTo?: HTMLElement | null) => {
      const conv = snapshot.conversations.find((c) => c.id === id);
      if (!conv) {
        if (snapshot.sharedConversations.some((c) => c.id === id)) {
          showToast(
            t("Shared conversations are managed by the other computer and cannot be deleted locally."),
            true,
          );
        }
        return;
      }
      setDeleteReturnFocus(returnFocusTo ?? null);
      setDeleteTarget({ id: conv.id, title: conv.title });
    },
    [snapshot.conversations, snapshot.sharedConversations, showToast],
  );

  const deleteConversation = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await api.deleteConversation(id);
      if (!result.ok) {
        showToast(result.error || t("Failed to delete"), true);
        return false;
      }
      removeDraft(id);
      updateQueuedPrompts(id, () => []);
      if (selectedId === id) {
        const nextId = nextVisibleConversationId(
          snapshot.conversations,
          snapshot.sharedConversations,
          showArchived,
          id,
        );
        setSelectedId(nextId);
        savePreference("acp-remote-selected", nextId);
      }
      showToast(t("Conversation deleted"));
      return true;
    },
    [api, snapshot.conversations, snapshot.sharedConversations, selectedId, showArchived, showToast, updateQueuedPrompts],
  );

  const refreshHarnesses = useCallback(async (profileId?: string) => {
    const result = await withBusy(() => api.refreshHarnesses(profileId));
    if (result.ok) showToast(t("Refreshed the Harness list on the server."));
    else showToast(result.error || t("Refresh failed"), true);
  }, [api, withBusy, showToast]);

  const requestRename = useCallback((id: string, returnFocusTo?: HTMLElement | null) => {
    const conv = snapshot.conversations.find((c) => c.id === id);
    if (!conv) {
      showToast(
        t("Shared conversations are managed by the other computer and cannot be renamed locally."),
        true,
      );
      return;
    }
    setRenameReturnFocus(returnFocusTo ?? null);
    setRenameTarget({ id: conv.id, title: conv.title });
  }, [snapshot.conversations, showToast]);

  const renameConversation = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const result = await api.renameConversation(id, title);
      if (!result.ok) {
        showToast(result.error || t("Rename failed"), true);
        return false;
      }
      showToast(t("Conversation renamed"));
      return true;
    },
    [api, showToast],
  );

  const forkConversation = useCallback(
    async (conversationId: string, messageId: string) => {
      const result = await api.forkConversation(conversationId, messageId);
      if (result.ok) {
        if (result.id) selectConversation(result.id);
        showToast(t("Conversation forked"));
      }
      return result;
    },
    [api, selectConversation, showToast],
  );

  const pinConversation = useCallback(
    async (id: string, pinned: boolean) => {
      const result = await api.setConversationPinned(id, pinned);
      if (!result.ok) showToast(result.error || t("Operation failed"), true);
    },
    [api, showToast],
  );

  const archiveConversation = useCallback(
    async (id: string, archived: boolean) => {
      const result = await api.setConversationArchived(id, archived);
      if (!result.ok) showToast(result.error || t("Operation failed"), true);
      else {
        if (selectedId === id) {
          const nextId = nextVisibleConversationId(
            snapshot.conversations,
            snapshot.sharedConversations,
            showArchived,
            id,
          );
          setSelectedId(nextId);
          savePreference("acp-remote-selected", nextId);
        }
        showToast(archived ? t("Conversation archived") : t("Conversation restored"));
      }
    },
    [api, selectedId, snapshot.conversations, snapshot.sharedConversations, showArchived, showToast],
  );

  const editConversationTags = useCallback(
    (id: string, returnFocusTo?: HTMLElement | null) => {
      const conv = snapshot.conversations.find((item) => item.id === id);
      if (conv) {
        setTagEditorReturnFocus(returnFocusTo ?? null);
        setTagEditorId(conv.id);
      }
    },
    [snapshot.conversations],
  );

  const changeShowArchived = useCallback(
    (next: boolean) => {
      setShowArchived(next);
      if (pendingConversationRef.current) return;
      const selectedVisible = selectedId
        ? (() => {
            const local = snapshot.conversations.find((item) => item.id === selectedId);
            if (local) return isConversationVisibleInView(local, next);
            return snapshot.sharedConversations.some((item) => item.id === selectedId);
          })()
        : false;
      if (selectedVisible) return;
      const nextId = firstVisibleConversationId(
        snapshot.conversations,
        snapshot.sharedConversations,
        next,
      );
      setSelectedId(nextId);
      savePreference("acp-remote-selected", nextId);
    },
    [selectedId, snapshot.conversations, snapshot.sharedConversations],
  );

  const reconnect = useCallback((profileId: string) => {
    const profile = snapshot.profiles.find((p) => p.id === profileId);
    if (profile) void connectProfile(profile);
    else {
      setSettingsTab("servers");
      setSettingsOpen(true);
    }
  }, [snapshot.profiles, connectProfile]);

  const disconnect = useCallback(async (profileId: string) => {
    const conn = snapshot.connections.find((item) => item.profileId === profileId);
    const profile = snapshot.profiles.find((item) => item.id === profileId);
    const result = await withBusy(() => api.disconnect(profileId));
    if (!result.ok) showToast(result.error || t("Failed to disconnect"), true);
    else {
      showToast(
        t("Disconnected from {server}", {
          server: connectionDisplayName(conn, profile, t("Server")),
        }),
      );
    }
    return result;
  }, [api, snapshot.connections, snapshot.profiles, withBusy, showToast]);

  const switchConversationHost = useCallback(
    async (conversationId: string, profileId: string): Promise<ActionResult> => {
      const result = await api.switchConversationHost(conversationId, profileId);
      if (result.ok) showToast(t("Switched Host"));
      else showToast(result.error || t("Failed to switch Host"), true);
      return result;
    },
    [api, showToast],
  );

  const layout = useMemo(
    () =>
      computeSidebarLayout({
        mobile: android,
        viewportWidth,
        leftOpen,
        rightOpen: previewOpen && Boolean(effectiveSelectedId),
        rightWidth,
        focused: sidebarFocus,
        fullscreenSidebar,
        hasConversation: Boolean(effectiveSelectedId),
      }),
    [android, viewportWidth, leftOpen, previewOpen, effectiveSelectedId, rightWidth, sidebarFocus, fullscreenSidebar],
  );
  const activeSidebar = layout.fullscreenSidebar;
  const notificationPlacement = useMemo(
    () => computeNotificationPlacement(layout),
    [layout],
  );
  useEffect(() => {
    if (loaded && android) (window as Window & { acpBars?: { ready?: () => void } }).acpBars?.ready?.();
  }, [loaded, android]);
  useEffect(() => {
    // Resolve theme tokens (including OKLCH plugin colors) to sRGB for Android.
    const bars = (window as Window & { acpBars?: { setColor: (rgb: number) => void } }).acpBars;
    if (!bars) return;
    const surface = shellRef.current?.querySelector(activeSidebar === "left" ? ".sidebar" : ".main");
    if (!surface) return;
    const pixel = document.createElement("canvas");
    pixel.width = pixel.height = 1;
    const ctx = pixel.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = getComputedStyle(surface).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data;
    bars.setColor((red << 16) | (green << 8) | blue);
  }, [theme, colorThemeSignature, activeSidebar, loaded]);

  useEffect(() => {
    if (fullscreenSidebar === "right" && !effectiveSelectedId) setFullscreenSidebar(null);
  }, [fullscreenSidebar, effectiveSelectedId]);

  useEffect(() => {
    const previous = previousFullscreenSidebar.current;
    previousFullscreenSidebar.current = activeSidebar;
    if (!layout.narrow || previous === activeSidebar) return;
    if (skipSidebarFocusRef.current) {
      skipSidebarFocusRef.current = false;
      return;
    }
    const shell = shellRef.current;
    const selector = activeSidebar === "left"
      ? ".sidebar-collapse-btn"
      : activeSidebar === "right"
        ? ".preview-shell"
        : previous === "left" ? ".mobile-menu-btn" : ".mobile-preview-btn";
    (shell?.querySelector<HTMLElement>(selector) ?? shell?.querySelector("main"))?.focus({ preventScroll: true });
  }, [activeSidebar, layout.narrow]);

  useEffect(() => {
    if (!activeSidebar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector(".modal-overlay, .dropdown-menu, .conn-menu")) return;
      setFullscreenSidebar(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSidebar]);

  const toggleLeftSidebar = useCallback(() => {
    if (layout.narrow) {
      setFullscreenSidebar((current) => current === "left" ? null : "left");
      return;
    }
    if (layout.leftCollapsed) {
      setSidebarFocus("left");
      setLeftOpen(true);
    } else {
      setLeftOpen(false);
    }
  }, [layout.leftCollapsed, layout.narrow]);

  const openSidebarSearch = useCallback(() => {
    if (layout.narrow) {
      // The search field owns focus once the sidebar opens.
      if (layout.fullscreenSidebar !== "left") skipSidebarFocusRef.current = true;
      setFullscreenSidebar("left");
    } else {
      setSidebarFocus("left");
      setLeftOpen(true);
    }
    setSidebarSearchToken((token) => token + 1);
  }, [layout.narrow, layout.fullscreenSidebar]);

  const togglePreview = useCallback(() => {
    if (layout.narrow) {
      setFullscreenSidebar((current) => current === "right" ? null : "right");
      return;
    }
    if (layout.rightVisible) {
      setPreviewOpen(false);
    } else {
      setSidebarFocus("right");
      setPreviewOpen(true);
    }
  }, [layout.narrow, layout.rightVisible]);

  const collapsePreview = useCallback(() => {
    if (layout.narrow) setFullscreenSidebar(null);
    else setPreviewOpen(false);
  }, [layout.narrow]);

  // Detect completed turns, conversation errors and new approval requests from
  // snapshot transitions. The notification center handles priority, overflow
  // and de-duplication; Android also forwards notices to the native shade so
  // sessions running in the background are not missed. The first snapshot only
  // seeds the tracker (but surfaces approvals that are still pending).
  useEffect(() => {
    if (!loaded) return;
    const seed = !notificationSeeded.current;
    notificationSeeded.current = true;
    const incoming = diffConversationNotifications(notificationTracker.current, allConversations, { seed });
    if (incoming.length === 0) return;
    setNotifications((current) => mergeNotifications(current, incoming));
    if (android) {
      androidNoticeCount.current += incoming.length;
      const message =
        incoming.length === 1
          ? incoming[0].kind === "error"
            ? incoming[0].interrupted
              ? t("Session interrupted: {title}", { title: incoming[0].title })
              : t("Session error: {title}", { title: incoming[0].title })
            : incoming[0].kind === "approval"
              ? t("Approval needed: {title}", { title: incoming[0].title })
              : t("Session completed: {title}", { title: incoming[0].title })
          : t("{count} conversations need attention", { count: incoming.length });
      androidBars()?.notify?.("ACP Remote", message, androidNoticeCount.current);
    }
  }, [allConversations, android, loaded]);

  // Drop notices whose approval was already answered/expired, or whose
  // conversation moved on to another turn or vanished.
  useEffect(() => {
    if (!loaded) return;
    setNotifications((current) => {
      const next = pruneNotifications(current, allConversations);
      return next === current ? current : next;
    });
  }, [allConversations, loaded]);

  // Horizontal swipes provide a quick way to enter and leave the two mobile
  // sidebars without occupying another toolbar button.
  useEffect(() => {
    if (!layout.narrow) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, button, [role=dialog], .modal-overlay")) return;
      const touch = event.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (!tracking || event.changedTouches.length !== 1) return;
      tracking = false;
      const touch = event.changedTouches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      if (dx < 0) {
        if (activeSidebar === "left") setFullscreenSidebar(null);
        else if (selected && layout.rightAvailable) setFullscreenSidebar("right");
      } else if (activeSidebar) {
        setFullscreenSidebar(null);
      } else {
        setFullscreenSidebar("left");
      }
    };
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
    };
  }, [activeSidebar, layout.narrow, layout.rightAvailable, selected]);

  const clearPreviewFileRequest = useCallback(() => {
    setPreviewFileRequest(null);
  }, []);

  const clearPreviewAttachmentRequest = useCallback(() => {
    setPreviewAttachmentRequest(null);
  }, []);

  const clearPreviewTurnRequest = useCallback(() => {
    setPreviewTurnRequest(null);
  }, []);

  const resolveWorkspaceLinkTarget = useCallback(
    (href: string) => resolveWorkspaceLink("", href, selectedWorkspaceRoot),
    [selectedWorkspaceRoot],
  );

  const openWorkspaceLink = useCallback(
    (href: string) => {
      const target = resolveWorkspaceLinkTarget(href);
      if (!target) {
        showToast(
          t("Cannot open this link: the file must be inside the current workspace."),
          true,
        );
        return;
      }
      const conversationId = effectiveSelectedId;
      if (!conversationId) return;
      if (!layout.rightAvailable) {
        showToast(t("The window is too narrow to open the file preview."), true);
        return;
      }
      previewRequestSeq.current += 1;
      setPreviewFileRequest({
        conversationId,
        path: target,
        token: previewRequestSeq.current,
      });
      if (layout.narrow) setFullscreenSidebar("right");
      else {
        setSidebarFocus("right");
        setPreviewOpen(true);
      }
    },
    [effectiveSelectedId, layout.narrow, layout.rightAvailable, resolveWorkspaceLinkTarget, showToast],
  );

  const revealWorkspaceLink = useCallback(
    async (targetPath: string) => {
      const conversationId = effectiveSelectedId;
      if (!conversationId) return;
      try {
        const result = await api.revealWorkspaceFile(conversationId, targetPath);
        if (!result.ok) {
          showToast(result.error || t("Failed to show file in folder"), true);
        }
      } catch (error) {
        showToast(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
    [api, effectiveSelectedId, showToast],
  );

  const openAttachment = useCallback(
    (attachment: MessageAttachment) => {
      const conversationId = effectiveSelectedId;
      if (!conversationId) return;
      if (!layout.rightAvailable) {
        showToast(t("The window is too narrow to open the file preview."), true);
        return;
      }
      attachmentRequestSeq.current += 1;
      setPreviewAttachmentRequest({
        conversationId,
        attachment,
        token: attachmentRequestSeq.current,
      });
      if (layout.narrow) setFullscreenSidebar("right");
      else {
        setSidebarFocus("right");
        setPreviewOpen(true);
      }
    },
    [effectiveSelectedId, layout.narrow, layout.rightAvailable, showToast],
  );

  const openTurnChanges = useCallback(
    (turnId: string) => {
      const conversationId = effectiveSelectedId;
      if (!conversationId || !turnId) return;
      if (!layout.rightAvailable) {
        showToast(t("The window is too narrow to open the file preview."), true);
        return;
      }
      turnRequestSeq.current += 1;
      setPreviewTurnRequest({
        conversationId,
        turnId,
        token: turnRequestSeq.current,
      });
      if (layout.narrow) setFullscreenSidebar("right");
      else {
        setSidebarFocus("right");
        setPreviewOpen(true);
      }
    },
    [effectiveSelectedId, layout.narrow, layout.rightAvailable, showToast],
  );

  const openSettings = useCallback(
    (tab: SettingsTab = "appearance", pluginId: string | null = null) => {
      setSettingsPluginId(pluginId);
      setSettingsTab(tab);
      setSettingsOpen(true);
    },
    [],
  );
  useEffect(() => {
    if (preview) openSettings("plugins", preview.id);
  }, [preview, openSettings]);

  const setShortcutBinding = useCallback((actionId: string, binding: string | null) => {
    setShortcutOverrides((current) =>
      setShortcutOverride(SHORTCUT_DEFINITIONS, current, actionId, binding),
    );
  }, []);
  const resetShortcutBinding = useCallback((actionId: string) => {
    setShortcutOverrides((current) => resetShortcutOverride(current, actionId));
  }, []);
  const resetAllShortcutBindings = useCallback(() => setShortcutOverrides({}), []);

  // Keep handlers fresh without re-attaching the global listener on every
  // streaming snapshot.
  shortcutActionsRef.current = {
    "conversation.new": () => {
      const onlineCount = snapshot.connections.filter((item) => item.status === "online").length;
      if (onlineCount === 0 || busy) return;
      openNewConversation(null, null, null);
    },
    "conversation.search": () => openSidebarSearch(),
    "conversation.stop": () => {
      if (!selected || selected.status !== "running" || selected.cancelling) return;
      void api.cancelTurn(selected.id).then((result) => {
        if (!result.ok) showToast(result.error || t("Failed to stop"), true);
      });
    },
    "conversation.focusComposer": () => {
      if (!selected && !pendingConversation) return;
      const focusInput = () => {
        const input = document.querySelector<HTMLTextAreaElement>(".composer textarea");
        if (!input || input.disabled) return;
        input.focus({ preventScroll: true });
        input.scrollIntoView({ block: "nearest" });
      };
      if (layout.narrow && fullscreenSidebar) {
        skipSidebarFocusRef.current = true;
        setFullscreenSidebar(null);
        requestAnimationFrame(focusInput);
        return;
      }
      focusInput();
    },
    "view.toggleSidebar": () => toggleLeftSidebar(),
    "view.togglePreview": () => {
      if (!selected) return;
      if (!layout.rightAvailable) {
        showToast(t("The window is too narrow to open the file preview."), true);
        return;
      }
      togglePreview();
    },
    "theme.toggle": () => setTheme((current) => (current === "dark" ? "light" : "dark")),
    "settings.open": () => openSettings("appearance"),
    "shortcuts.open": () => openSettings("shortcuts"),
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (
        document.querySelector(
          ".modal-overlay, .reply-image-overlay, .guide-card, .dropdown-menu, .conn-menu",
        )
      ) {
        return;
      }
      const binding = comboFromEvent(event, shortcutPlatform);
      if (!binding) return;
      const resolved = shortcutsRef.current;
      const actionId = resolved.byBinding[binding];
      if (!actionId) return;
      const shortcut = resolved.byId[actionId];
      if (!shortcut || shortcut.conflicted || !shortcut.binding) return;
      if (isEditableTarget(event.target)) {
        if (shortcut.action.allowInEditable === false) return;
        if (!isModifierShortcut(shortcut.binding)) return;
      }
      const handler = shortcutActionsRef.current[actionId];
      if (!handler) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shortcutPlatform]);

  if (!loaded) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--muted-foreground)" }}>
        <Spinner size={20} />
      </div>
    );
  }

  return (
    <MarkdownFileLinkContext.Provider value={openWorkspaceLink}>
      <MarkdownFileLinkTargetContext.Provider value={resolveWorkspaceLinkTarget}>
      <div className={`app-frame${desktopWindow ? " has-window-titlebar" : ""}`}>
      {desktopWindow ? <WindowTitleBar api={api} platform={api.platform} /> : null}
      <div
        ref={shellRef}
        className={`app-shell${android ? " android" : ""}${layout.narrow ? " narrow" : ""}${activeSidebar ? ` show-${activeSidebar}` : ""}`}
      >
        <a className="skip-link" href="#main-content" hidden={activeSidebar !== null}>
          {t("Skip to main content")}
        </a>
      {tutorial && (
        <Suspense fallback={null}>
          <TutorialExperience key={tutorial} run={tutorial} />
        </Suspense>
      )}
      <Sidebar
        snapshot={snapshot}
        selectedId={effectiveSelectedId}
        pendingConversation={pendingConversation}
        windowChrome={desktopWindow}
        onPrepareShared={showPendingConversation}
        onSelect={selectConversation}
        onNew={(target) =>
          openNewConversation(
            null,
            target?.profileId ?? null,
            target?.workspacePath
              ? { path: target.workspacePath, filesSide: target.filesSide }
              : null,
          )
        }
        onOpenSettings={openSettings}
        onDelete={requestDeleteConversation}
        onArchive={(id, archived) => void archiveConversation(id, archived)}
        onEditTags={editConversationTags}
        onRename={requestRename}
        onPin={(id, pinned) => void pinConversation(id, pinned)}
        onReconnect={(profileId) => void reconnect(profileId)}
        onDisconnect={(profileId) => void disconnect(profileId)}
        onRefresh={(profileId) => void refreshHarnesses(profileId)}
        conversationGroupMode={conversationGroupMode}
        showConversationTags={showConversationTags}
        theme={theme}
        harnessMarker={harnessMarker}
        onToggleTheme={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
        busy={busy}
        api={api}
        onToast={showToast}
        width={layout.leftWidth}
        panelWidth={layout.leftPanelWidth}
        collapsed={layout.leftCollapsed}
        autoCollapsed={layout.leftAutoCollapsed}
        expandable={layout.leftExpandable}
        onToggle={toggleLeftSidebar}
        onSearch={openSidebarSearch}
        searchFocusToken={sidebarSearchToken}
        showArchived={showArchived}
        onShowArchivedChange={changeShowArchived}
        pluginUpdateCount={pluginUpdateCount}
        shortcutHints={shortcutHints}
      />

      <main className="main" id="main-content" tabIndex={-1} inert={activeSidebar !== null}>
        {layout.narrow && (
          <MobileTopBar
            title={pendingConversation?.title || selected?.title || "ACP Remote"}
            shared={selectedShare}
            hasConversation={Boolean(selected)}
            canNewConversation={!busy}
            sidebarOpen={activeSidebar === "left"}
            previewAvailable={layout.rightAvailable}
            previewOpen={layout.rightVisible}
            onOpenSidebar={toggleLeftSidebar}
            onNewConversation={() => openNewConversation()}
            onTogglePreview={togglePreview}
            onShare={() => openSettings("peers")}
          />
        )}
        {pendingConversation ? (
          <PendingConversationView
            key={pendingConversation.key}
            api={api}
            pending={pendingConversation}
            connected={pendingConversation.peerId
              ? snapshot.peers.some((peer) => peer.id === pendingConversation.peerId && peer.outgoing.online && peer.outgoing.shareMode === "continue")
              : !pendingConversation.profileId || snapshot.connections.some((item) => item.profileId === pendingConversation.profileId && item.status === "online")}
            sending={sendingDrafts.has(pendingConversation.key)}
            onSend={sendPendingPrompt}
            onOpenHarnessSettings={(pluginId) => openSettings("plugins", pluginId || null)}
          />
        ) : selected ? (
          selectedMessagesLoaded ? (
            <ConversationView
              key={`${"shared" in selected ? "shared" : "local"}:${selected.id}`}
              conversation={selected}
              connection={selectedConnection}
              connections={snapshot.connections}
              api={api}
              onSend={(text, attachments) => sendConversationPrompt(selected.id, text, attachments)}
              queuedPrompts={queuedPrompts[selected.id] ?? EMPTY_QUEUED_PROMPTS}
              onWithdrawQueued={(id) => withdrawQueuedMessage(selected.id, id)}
              onContinue={(text) => api.continueConversation(selected.id, text)}
              onCancel={() => api.cancelTurn(selected.id)}
              onForkTurn={(messageId) => forkConversation(selected.id, messageId)}
              onOpenTurnChanges={openTurnChanges}
              onReplyPermission={(requestId, optionId) => api.replyPermission(selected.id, requestId, optionId)}
              onReplyQuestion={(requestId, action, content) =>
                api.replyQuestion(selected.id, requestId, action, content)
              }
              onSetOption={(configId, value) => api.setOption(selected.id, configId, value)}
              onRename={() => requestRename(selected.id)}
              onToast={showToast}
              onSwitchHost={(profileId) => switchConversationHost(selected.id, profileId)}
              onOpenHarnessSettings={(pluginId) => openSettings("plugins", pluginId || null)}
              hasOlderMessages={
                effectiveSelectedId ? Boolean(messageCache.hasMore[effectiveSelectedId]) : false
              }
              onLoadOlder={
                effectiveSelectedId
                  ? () => loadOlderMessages(effectiveSelectedId)
                  : undefined
              }
              previewOpen={layout.rightVisible}
              previewAvailable={layout.rightAvailable}
              onTogglePreview={togglePreview}
              previewShortcut={shortcutHints.preview}
              onOpenAttachment={openAttachment}
            />
          ) : (
            <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--muted-foreground)" }}>
              <Spinner size={20} />
            </div>
          )
        ) : android ? (
          <AndroidHome peers={snapshot.peers} onConnect={() => openSettings("peers")} onNew={() => openNewConversation()} />
        ) : (
          <EmptyState
            snapshot={snapshot}
            onOpenServer={() => openSettings("servers")}
            onQuickConnect={quickConnect}
            onPickHarness={(profileId, harnessId) => openNewConversation(harnessId, profileId)}
            onRefresh={(profileId) => void refreshHarnesses(profileId)}
            busy={busy}
            onOpenPluginMarket={() => openSettings("plugins")}
          />
        )}
      </main>

      {selected ? (
        <div
          className={`preview-shell ${layout.rightVisible ? "open" : "collapsed"}`}
          style={{ width: layout.rightVisible ? layout.rightWidth : 0 }}
          aria-hidden={!layout.rightVisible}
          inert={!layout.rightVisible}
          tabIndex={activeSidebar === "right" ? -1 : undefined}
        >
          {previewOpen || layout.rightVisible || previewMountedId === selected.id ? (
            <Suspense fallback={<div className="preview-loading"><Spinner size={20} /></div>}>
              <PreviewSidebar
                key={selected.id}
                conversation={selected}
                api={api}
                width={layout.rightWidth}
                maxWidth={layout.rightMaxWidth}
                onWidthChange={setRightWidth}
                onClose={collapsePreview}
                fullscreen={activeSidebar === "right"}
                openFileRequest={
                  previewFileRequest && previewFileRequest.conversationId === selected.id
                    ? { path: previewFileRequest.path, token: previewFileRequest.token }
                    : null
                }
                onOpenFileRequestHandled={clearPreviewFileRequest}
                openAttachmentRequest={
                  previewAttachmentRequest &&
                  previewAttachmentRequest.conversationId === selected.id
                    ? {
                        attachment: previewAttachmentRequest.attachment,
                        token: previewAttachmentRequest.token,
                      }
                    : null
                }
                onOpenAttachmentRequestHandled={clearPreviewAttachmentRequest}
                openTurnChangesRequest={
                  previewTurnRequest && previewTurnRequest.conversationId === selected.id
                    ? { turnId: previewTurnRequest.turnId, token: previewTurnRequest.token }
                    : null
                }
                onOpenTurnChangesRequestHandled={clearPreviewTurnRequest}
                onToast={showToast}
              />
            </Suspense>
          ) : null}
        </div>
      ) : null}

      {settingsOpen ? (
        <Suspense fallback={null}>
          <AppSettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            tab={settingsTab}
            onTabChange={(nextTab) => {
              setSettingsPluginId(null);
              setSettingsTab(nextTab);
            }}
            pluginId={settingsPluginId}
            onPluginIdChange={setSettingsPluginId}
            theme={theme}
            onSetTheme={setTheme}
            colorThemeId={colorThemeId}
            onSetColorTheme={setColorThemeId}
            fontFamily={fontFamily}
            onSetFontFamily={setFontFamily}
            fontSize={fontSize}
            onSetFontSize={setFontSize}
            harnessMarker={harnessMarker}
            onSetHarnessMarker={setHarnessMarker}
            thinkingIndicator={thinkingIndicator}
            onSetThinkingIndicator={setThinkingIndicator}
            conversationGroupMode={conversationGroupMode}
            onSetConversationGroupMode={changeConversationGroupMode}
            showConversationTags={showConversationTags}
            onSetShowConversationTags={changeShowConversationTags}
            shortcutPlatform={shortcutPlatform}
            shortcuts={shortcuts}
            onSetShortcut={setShortcutBinding}
            onResetShortcut={resetShortcutBinding}
            onResetAllShortcuts={resetAllShortcutBindings}
            snapshot={snapshot}
            api={api}
            onConnectServer={connectProfile}
            pluginUpdateCount={pluginUpdateCount}
            onPluginUpdateCountChange={setPluginUpdateCount}
            onStartPluginDevelopment={startPluginDevelopment}
          />
        </Suspense>
      ) : null}
      {renameTarget ? (
        <Suspense fallback={null}>
          <RenameConversationModal
            target={renameTarget}
            returnFocusTo={renameReturnFocus}
            onClose={() => {
              setRenameTarget(null);
              setRenameReturnFocus(null);
            }}
            onSubmit={renameConversation}
          />
        </Suspense>
      ) : null}
      {tagEditorConversation ? (
        <Suspense fallback={null}>
          <ConversationTagsModal
            conversation={tagEditorConversation}
            tags={snapshot.tags}
            api={api}
            returnFocusTo={tagEditorReturnFocus}
            onClose={() => {
              setTagEditorId(null);
              setTagEditorReturnFocus(null);
            }}
            onToast={showToast}
          />
        </Suspense>
      ) : null}
      {deleteTarget ? (
        <Suspense fallback={null}>
          <ConfirmDialog
            title={t("Delete conversation permanently")}
            message={t(
              "Delete conversation “{title}”? Files in local workspaces will not be deleted.",
              { title: deleteTarget.title },
            )}
            confirmLabel={t("Delete")}
            danger
            returnFocusTo={deleteReturnFocus}
            onClose={() => {
              setDeleteTarget(null);
              setDeleteReturnFocus(null);
            }}
            onConfirm={() => deleteConversation(deleteTarget.id)}
          />
        </Suspense>
      ) : null}
      {newConvOpen && android ? (
        <AndroidNewConversation
          peers={snapshot.peers}
          api={api}
          current={selectedShare}
          onSelect={selectConversation}
          onPrepare={showPendingConversation}
          onClose={() => setNewConvOpen(false)}
          onConnect={() => { setNewConvOpen(false); openSettings("peers"); }}
        />
      ) : newConvOpen ? (
        <Suspense fallback={null}>
          <NewConversationModal
            open={newConvOpen}
            connections={snapshot.connections}
            activeProfileId={snapshot.activeProfileId}
            lastHostProfileId={snapshot.lastHostProfileId ?? null}
            preselectProfileId={preselectProfile}
            preselectHarnessId={preselectHarness}
            preselectWorkspace={preselectWorkspace}
            preselectPrompt={preselectPrompt}
            plugins={snapshot.plugins ?? []}
            api={api}
            onClose={() => setNewConvOpen(false)}
            onPrepare={prepareConversation}
            onPickDirectory={() => api.pickDirectory()}
            onCreated={selectConversation}
            onOpenHarnessSettings={(pluginId) => {
              setNewConvOpen(false);
              openSettings("plugins", pluginId || null);
            }}
            onOpenPluginMarket={() => {
              setNewConvOpen(false);
              openSettings("plugins");
            }}
          />
        </Suspense>
      ) : null}

      <PairingPrompt requests={snapshot.pendingPeerPairings} api={api} notify={showToast} />
      <NotificationCenter
        notifications={notifications}
        conversations={allConversations}
        placement={notificationPlacement}
        onDismiss={dismissNotification}
        onClearFinished={clearFinishedNotifications}
        onOpenConversation={openNotificationConversation}
        onReplyPermission={replyNotificationPermission}
      />
      {toast ? (
        <div className={`toast ${toast.error ? "error" : ""}`} role={toast.error ? "alert" : "status"}>
          {toast.error ? <AlertTriangle size={14} /> : null}
          <div style={{ flex: 1, minWidth: 0 }}>
            {toast.info &&
            !["unknown", "input"].includes(toast.info.kind) &&
            toast.info.title ? (
              <>
                <div className="toast-title">
                  <span>{toast.info.title}</span>
                </div>
                {toast.info.hint ? <div className="toast-hint">{toast.info.hint}</div> : null}
              </>
            ) : (
              <div style={{ wordBreak: "break-word" }}>{toast.text}</div>
            )}
          </div>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => setToast(null)}
            aria-label={t("Close notification")}
          >
            <X size={13} />
          </button>
        </div>
      ) : null}
      </div>
      </div>
      <PetOverlay snapshot={snapshot} api={api} />
      <LinkContextMenu
        onToast={showToast}
        onRevealFile={revealWorkspaceLink}
        revealDisabled={!canRevealWorkspaceFile}
        revealDisabledReason={t("Files in this workspace are not on this computer.")}
      />
      </MarkdownFileLinkTargetContext.Provider>
    </MarkdownFileLinkContext.Provider>
  );
}
