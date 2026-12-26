import { AlertTriangle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDemoBridge, type AcpRemoteBridge } from "./lib/bridge";
import type { ActionResult, AppSnapshot, CreateConversationOptions, ServerProfile } from "./lib/types";
import { EMPTY_PEER_SETTINGS, EMPTY_SNAPSHOT } from "./lib/types";
import { ConversationView } from "./components/ConversationView";
import { EmptyState } from "./components/EmptyState";
import { AppSettingsModal, type SettingsTab } from "./components/AppSettingsModal";
import { NewConversationModal } from "./components/NewConversationModal";
import { PreviewSidebar } from "./components/PreviewSidebar";
import { RenameConversationModal, type RenameTarget } from "./components/RenameConversationModal";
import { Sidebar } from "./components/Sidebar";
import { Spinner } from "./components/ui";
import {
  PREVIEW_DEFAULT_WIDTH,
  computeSidebarLayout,
  type SidebarFocus,
} from "./lib/layout";
import { classifyError, type ErrorInfo } from "../electron/lib/error-info.mjs";

type Toast = { text: string; error?: boolean; info?: ErrorInfo | null };

/** Tolerate snapshots from a controller that predates the peer fields. */
function normalizeSnapshot(state: AppSnapshot): AppSnapshot {
  return {
    ...state,
    connections: Array.isArray(state.connections) && state.connections.length
      ? state.connections
      : state.connection
        ? [state.connection]
        : [],
    peers: state.peers ?? [],
    discoveredPeers: state.discoveredPeers ?? [],
    sharedConversations: state.sharedConversations ?? [],
    pendingPeerPairings: state.pendingPeerPairings ?? [],
    peerSettings: { ...EMPTY_PEER_SETTINGS, ...(state.peerSettings || {}) },
    plugins: state.plugins ?? [],
  };
}

function initialTheme(): "light" | "dark" {
  const saved = localStorage.getItem("acp-remote-theme");
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export default function App() {
  const demo = !window.acpRemote;
  const api: AcpRemoteBridge = useMemo(() => window.acpRemote ?? createDemoBridge(), []);
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [loaded, setLoaded] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [selectedId, setSelectedId] = useState<string | null>(() => localStorage.getItem("acp-remote-selected"));
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [preselectProfile, setPreselectProfile] = useState<string | null>(null);
  const [preselectHarness, setPreselectHarness] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("appearance");
  const [previewOpen, setPreviewOpen] = useState(
    () => localStorage.getItem("acp-remote-preview-open") === "1",
  );
  const [leftOpen, setLeftOpen] = useState(
    () => localStorage.getItem("acp-remote-left-sidebar-open") !== "0",
  );
  const [sidebarFocus, setSidebarFocus] = useState<SidebarFocus>(() =>
    localStorage.getItem("acp-remote-sidebar-focus") === "right" ? "right" : "left",
  );
  const [rightWidth, setRightWidth] = useState(() => {
    const saved = Number(localStorage.getItem("acp-remote-preview-width"));
    return Number.isFinite(saved) && saved > 0 ? saved : PREVIEW_DEFAULT_WIDTH;
  });
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoOpenedServer = useRef(false);

  const showToast = useCallback((text: string, error = false) => {
    setToast({ text, error, info: error ? classifyError(text) : null });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("acp-remote-theme", theme);
  }, [theme]);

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
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    let alive = true;
    void api.getState().then((state) => {
      if (!alive) return;
      setSnapshot(normalizeSnapshot(state));
      setLoaded(true);
    });
    const off = api.onState((state) => {
      if (alive) setSnapshot(normalizeSnapshot(state));
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  useEffect(() => {
    if (!loaded || autoOpenedServer.current || demo) return;
    autoOpenedServer.current = true;
    if (snapshot.profiles.length === 0 && snapshot.connection.status === "offline") {
      setSettingsTab("servers");
      setSettingsOpen(true);
    }
  }, [loaded, snapshot.profiles.length, snapshot.connection.status, demo]);

  useEffect(() => {
    if (!loaded) return;
    if (!selectedId && snapshot.conversations.length > 0) {
      const first = snapshot.conversations[0];
      setSelectedId(first.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  const selectConversation = useCallback((id: string) => {
    setSelectedId(id);
    localStorage.setItem("acp-remote-selected", id);
  }, []);

  const selected = useMemo(
    () =>
      snapshot.conversations.find((conv) => conv.id === selectedId) ??
      snapshot.sharedConversations.find((conv) => conv.id === selectedId) ??
      snapshot.conversations[0] ??
      snapshot.sharedConversations[0] ??
      null,
    [snapshot.conversations, snapshot.sharedConversations, selectedId],
  );
  const effectiveSelectedId = selected?.id ?? null;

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
        showToast(`已连接到 ${existing?.name || profile.name || profile.alias || profile.host || "服务器"}`);
      } else {
        showToast(result.error || "连接失败", true);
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

  const openNewConversation = useCallback((harnessId?: string | null, profileId?: string | null) => {
    setPreselectProfile(profileId ?? null);
    setPreselectHarness(harnessId ?? null);
    setNewConvOpen(true);
  }, []);

  const createConversation = useCallback(
    async (opts: CreateConversationOptions): Promise<ActionResult> => {
      const result = await api.createConversation(opts);
      if (result.id) selectConversation(result.id);
      if (result.ok) showToast("对话已创建，远程 Harness 已就绪");
      else if (result.id) showToast(result.error || "创建对话时出错", true);
      return result;
    },
    [api, selectConversation, showToast],
  );

  const deleteConversation = useCallback(
    async (id: string) => {
      const conv = snapshot.conversations.find((c) => c.id === id);
      if (!conv) {
        if (snapshot.sharedConversations.some((c) => c.id === id)) {
          showToast("共享会话由对方电脑管理，不能在本地删除", true);
        }
        return;
      }
      if (!window.confirm(`删除对话「${conv.title}」？本机工作区文件不会删除。`)) return;
      const result = await api.deleteConversation(id);
      if (!result.ok) {
        showToast(result.error || "删除失败", true);
        return;
      }
      if (selectedId === id) {
        const next =
          snapshot.conversations.find((c) => c.id !== id) ??
          snapshot.sharedConversations.find((c) => c.id !== id) ??
          null;
        setSelectedId(next?.id ?? null);
        if (next) localStorage.setItem("acp-remote-selected", next.id);
        else localStorage.removeItem("acp-remote-selected");
      }
      showToast("已删除对话");
    },
    [api, snapshot.conversations, snapshot.sharedConversations, selectedId, showToast],
  );

  const refreshHarnesses = useCallback(async (profileId?: string) => {
    const result = await withBusy(() => api.refreshHarnesses(profileId));
    if (result.ok) showToast("已刷新服务器上的 Harness 列表");
    else showToast(result.error || "刷新失败", true);
  }, [api, withBusy, showToast]);

  const requestRename = useCallback((id: string) => {
    const conv = snapshot.conversations.find((c) => c.id === id);
    if (!conv) {
      showToast("共享会话由对方电脑管理，不能在本地重命名", true);
      return;
    }
    setRenameTarget({ id: conv.id, title: conv.title });
  }, [snapshot.conversations, showToast]);

  const renameConversation = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      const result = await api.renameConversation(id, title);
      if (!result.ok) {
        showToast(result.error || "重命名失败", true);
        return false;
      }
      showToast("已重命名会话");
      return true;
    },
    [api, showToast],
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
    if (!result.ok) showToast(result.error || "断开失败", true);
    else showToast(`已断开 ${profile?.name || conn?.label || "服务器"} 的连接`);
    return result;
  }, [api, snapshot.connections, snapshot.profiles, withBusy, showToast]);

  const switchConversationHost = useCallback(
    async (conversationId: string, profileId: string): Promise<ActionResult> => {
      const result = await api.switchConversationHost(conversationId, profileId);
      if (result.ok) showToast("已切换 Host");
      else showToast(result.error || "切换 Host 失败", true);
      return result;
    },
    [api, showToast],
  );

  const layout = useMemo(
    () =>
      computeSidebarLayout({
        viewportWidth,
        leftOpen,
        rightOpen: previewOpen && Boolean(selected),
        rightWidth,
        focused: sidebarFocus,
      }),
    [viewportWidth, leftOpen, previewOpen, selected, rightWidth, sidebarFocus],
  );

  const toggleLeftSidebar = useCallback(() => {
    if (layout.leftCollapsed) {
      setSidebarFocus("left");
      setLeftOpen(true);
    } else {
      setLeftOpen(false);
    }
  }, [layout.leftCollapsed]);

  const togglePreview = useCallback(() => {
    if (layout.rightVisible) {
      setPreviewOpen(false);
    } else {
      setSidebarFocus("right");
      setPreviewOpen(true);
    }
  }, [layout.rightVisible]);

  const collapsePreview = useCallback(() => {
    setPreviewOpen(false);
  }, []);

  const openSettings = useCallback((tab: SettingsTab = "appearance") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  if (!loaded) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--muted-foreground)" }}>
        <Spinner size={20} />
      </div>
    );
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <Sidebar
        snapshot={snapshot}
        selectedId={effectiveSelectedId}
        onSelect={selectConversation}
        onNew={() => openNewConversation(null, null)}
        onOpenSettings={openSettings}
        onDelete={(id) => void deleteConversation(id)}
        onRename={requestRename}
        onReconnect={(profileId) => void reconnect(profileId)}
        onDisconnect={(profileId) => void disconnect(profileId)}
        onRefresh={(profileId) => void refreshHarnesses(profileId)}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        busy={busy}
        api={api}
        onToast={showToast}
        width={layout.leftWidth}
        collapsed={layout.leftCollapsed}
        autoCollapsed={layout.leftAutoCollapsed}
        expandable={layout.leftExpandable}
        onToggle={toggleLeftSidebar}
      />

      <main className="main" id="main-content" tabIndex={-1}>
        {selected ? (
          <ConversationView
            key={selected.id}
            conversation={selected}
            connection={selectedConnection}
            connections={snapshot.connections}
            onSend={(text) => api.sendPrompt(selected.id, text)}
            onCancel={() => api.cancelTurn(selected.id)}
            onReplyPermission={(requestId, optionId) => api.replyPermission(selected.id, requestId, optionId)}
            onSetOption={(configId, value) => api.setOption(selected.id, configId, value)}
            onRename={() => requestRename(selected.id)}
            onToast={showToast}
            onSwitchHost={(profileId) => switchConversationHost(selected.id, profileId)}
            previewOpen={layout.rightVisible}
            previewAvailable={layout.rightAvailable}
            onTogglePreview={togglePreview}
          />
        ) : (
          <EmptyState
            snapshot={snapshot}
            onOpenServer={() => openSettings("servers")}
            onQuickConnect={quickConnect}
            onPickHarness={(profileId, harnessId) => openNewConversation(harnessId, profileId)}
            onRefresh={(profileId) => void refreshHarnesses(profileId)}
            busy={busy}
          />
        )}
      </main>

      {previewOpen && selected && layout.rightVisible ? (
        <PreviewSidebar
          key={selected.id}
          conversation={selected}
          api={api}
          width={layout.rightWidth}
          maxWidth={layout.rightMaxWidth}
          onWidthChange={setRightWidth}
          onClose={collapsePreview}
        />
      ) : null}

      <AppSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        tab={settingsTab}
        onTabChange={setSettingsTab}
        theme={theme}
        onSetTheme={setTheme}
        snapshot={snapshot}
        api={api}
        onConnectServer={connectProfile}
      />
      <RenameConversationModal
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSubmit={renameConversation}
      />
      <NewConversationModal
        open={newConvOpen}
        connections={snapshot.connections}
        activeProfileId={snapshot.activeProfileId}
        preselectProfileId={preselectProfile}
        preselectHarnessId={preselectHarness}
        onClose={() => setNewConvOpen(false)}
        onCreate={createConversation}
        onPickDirectory={() => api.pickDirectory()}
        onCreated={selectConversation}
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
                  <span className="error-kind-badge">{toast.info.label}</span>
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
            aria-label="关闭通知"
          >
            <X size={13} />
          </button>
        </div>
      ) : null}
    </div>
  );
}
