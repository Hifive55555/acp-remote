import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Laptop,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Sun,
  Trash2,
  Unplug,
  Wifi,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { AppSnapshot, PeerInfo } from "../lib/types";
import { groupConversationsByWorkspace, harnessTone, statusLabel } from "../lib/format";
import type { SettingsTab } from "./AppSettingsModal";
import { PeerConnectionMenu } from "./PeerConnectionMenu";
import { SidebarPluginWidgets } from "./SidebarPluginWidgets";
import { BrandMark, Spinner } from "./ui";

const CONNECTION_TONES = 4;

function connectionTone(profileId: string): number {
  let hash = 0;
  for (const ch of String(profileId)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % CONNECTION_TONES;
}

function peerStatusText(peer: PeerInfo): string {
  const out = peer.outgoing.online;
  const inc = peer.incoming.online;
  if (out && inc) return "双向已连接";
  if (out) return "我访问对方 · 已连接";
  if (inc) return "对方访问我 · 已连接";
  if (peer.outgoing.syncing) return "同步中…";
  if (peer.outgoing.paused) return "已断开 · 自动重连已暂停";
  return "未连接";
}

export function Sidebar({
  snapshot,
  selectedId,
  onSelect,
  onNew,
  onOpenSettings,
  onDelete,
  onRename,
  onReconnect,
  onDisconnect,
  onRefresh,
  theme,
  onToggleTheme,
  busy,
  api,
  onToast,
  width,
  collapsed,
  autoCollapsed,
  expandable,
  onToggle,
}: {
  snapshot: AppSnapshot;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onDelete: (id: string) => void;
  onRename: (id: string) => void;
  onReconnect: (profileId: string) => void;
  onDisconnect: (profileId: string) => void;
  onRefresh: (profileId: string) => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  busy: boolean;
  api: AcpRemoteBridge;
  onToast: (text: string, error?: boolean) => void;
  /** Current width of the left sidebar (expanded or collapsed rail). */
  width: number;
  /** Whether the left sidebar is collapsed (manually or to preserve the center). */
  collapsed: boolean;
  /** Collapsed automatically because the window does not fit both sidebars. */
  autoCollapsed: boolean;
  /** Whether expanding the sidebar can still preserve the center width. */
  expandable: boolean;
  onToggle: () => void;
}) {
  const { connections, conversations, profiles, sharedConversations, peers, peerSettings } = snapshot;
  const onlineConnections = connections.filter((item) => item.status === "online");
  const [openMenu, setOpenMenu] = useState<{ kind: "server" | "peer"; id: string } | null>(null);
  const connectionBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (connectionBarRef.current?.contains(target)) return;
      // Dropdown menus are portaled to <body>, but choosing one still belongs
      // to the connection menu that opened it.
      if (target?.closest?.(".dropdown-menu")) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector(".dropdown-menu")) setOpenMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const localGroups = useMemo(
    () => groupConversationsByWorkspace(conversations, profiles),
    [conversations, profiles],
  );
  const [groupCollapsed, setGroupCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (key: string) =>
    setGroupCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const toggleMenu = (kind: "server" | "peer", id: string) => {
    setOpenMenu((current) =>
      current && current.kind === kind && current.id === id ? null : { kind, id },
    );
  };

  if (collapsed) {
    return (
      <aside
        className="sidebar collapsed"
        style={{ width, minWidth: width }}
        aria-label="左侧栏已收起"
      >
        <div className="sidebar-rail">
          <button
            type="button"
            className="icon-btn sidebar-expand-btn"
            title={
              !expandable
                ? "窗口宽度不足，无法展开左侧栏"
                : autoCollapsed
                  ? "展开左侧栏（将自动收起右侧预览）"
                  : "展开左侧栏"
            }
            aria-label="展开左侧栏"
            aria-expanded={false}
            disabled={!expandable}
            onClick={onToggle}
          >
            <PanelLeftOpen size={16} />
          </button>
          <div className="sidebar-rail-mark" aria-hidden="true">
            <BrandMark size={17} />
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside className="sidebar" style={{ width, minWidth: width }}>
      <div className="sidebar-head">
        <div className="brand">
          <div className="brand-mark">
            <BrandMark size={17} />
          </div>
          <div className="brand-text">
            <div className="brand-name">ACP Remote</div>
            <div className="brand-sub">远程 Harness 工作台</div>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn sidebar-collapse-btn"
          title="收起左侧栏"
          aria-label="收起左侧栏"
          aria-expanded={true}
          onClick={onToggle}
        >
          <PanelLeftClose size={15} />
        </button>
      </div>

      <div className="sidebar-section">
        <button className="new-chat-btn" onClick={onNew} disabled={onlineConnections.length === 0 || busy}>
          <Plus size={15} />
          新对话
        </button>
      </div>

      <div className="conn-bar" ref={connectionBarRef}>
        <div className="conn-bar-icons">
          {connections.map((connection) => {
            const profileId = connection.profileId;
            if (!profileId) return null;
            const profile = profiles.find((item) => item.id === profileId);
            const online = connection.status === "online";
            const connecting = connection.status === "connecting";
            const info = connection.info;
            const harnesses = info?.harnesses || [];
            const available = harnesses.filter((h) => h.available).length;
            const name = online
              ? connection.local
                ? connection.label || "本机 (localhost)"
                : info?.hostname || connection.label || "服务器"
              : connecting
                ? connection.label || profile?.name || "正在连接服务器…"
                : profile?.name || connection.label || "未连接服务器";
            const statusText = online
              ? `${available}/${harnesses.length} 个 Harness 可用${
                  connection.label && connection.label !== name ? ` · ${connection.label}` : ""
                }${info?.node ? ` · node ${info.node}` : ""}`
              : connecting
                ? connection.local
                  ? "正在启动本机 Host…"
                  : "正在通过 SSH 连接并启动 Host…"
                : connection.error
                  ? connection.error
                  : "未连接";
            const HostIcon = connection.local ? Laptop : Server;
            const menuOpen = openMenu?.kind === "server" && openMenu.id === profileId;
            return (
              <div className="conn-icon-wrap" key={profileId}>
                <button
                  type="button"
                  className={`conn-icon-btn ${connection.status} ${menuOpen ? "open" : ""}`}
                  data-tone={connectionTone(profileId)}
                  title={`${name} · ${statusText}`}
                  aria-label={`${name} · ${statusText}`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => toggleMenu("server", profileId)}
                >
                  <HostIcon size={15} />
                  <span className={`conn-status-dot ${connection.status}`} />
                </button>
                {menuOpen ? (
                  <div className="conn-menu" role="menu" aria-label={`${name} 连接操作`}>
                    <div className="conn-menu-head">
                      <div className="conn-menu-name" title={name}>
                        {name}
                      </div>
                      <div className="conn-menu-meta" title={statusText}>
                        {statusText}
                      </div>
                    </div>
                    {online ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="conn-menu-item"
                          disabled={busy}
                          onClick={() => {
                            setOpenMenu(null);
                            onRefresh(profileId);
                          }}
                        >
                          <RefreshCw size={12} />
                          刷新 Harness
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="conn-menu-item danger"
                          disabled={busy}
                          onClick={() => {
                            setOpenMenu(null);
                            onDisconnect(profileId);
                          }}
                        >
                          <Unplug size={12} />
                          断开连接
                        </button>
                      </>
                    ) : connecting ? (
                      <div className="conn-menu-note">
                        <Spinner size={12} />
                        {connection.local ? "正在启动本机 Host…" : "正在连接服务器…"}
                      </div>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        className="conn-menu-item"
                        disabled={busy}
                        onClick={() => {
                          setOpenMenu(null);
                          onReconnect(profileId);
                        }}
                      >
                        {connection.error ? <AlertTriangle size={12} /> : <Wifi size={12} />}
                        {connection.error ? "重试连接" : "连接"}
                      </button>
                    )}
                  </div>
                ) : null}
              </div>
            );
          })}

          {peers.map((peer) => {
            const menuOpen = openMenu?.kind === "peer" && openMenu.id === peer.id;
            const statusText = peerStatusText(peer);
            return (
              <div className="conn-icon-wrap" key={`peer-${peer.id}`}>
                <button
                  type="button"
                  className={`conn-icon-btn peer ${peer.online ? "online" : "offline"} ${menuOpen ? "open" : ""}`}
                  data-tone={connectionTone(peer.id)}
                  title={`${peer.name} · ${statusText}`}
                  aria-label={`${peer.name} · ${statusText}`}
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => toggleMenu("peer", peer.id)}
                >
                  <Monitor size={15} />
                  <span className={`conn-status-dot ${peer.online ? "online" : "offline"}`} />
                </button>
                {menuOpen ? (
                  <PeerConnectionMenu
                    peer={peer}
                    peerSettings={peerSettings}
                    sharedConversations={sharedConversations}
                    api={api}
                    onClose={() => setOpenMenu(null)}
                    onSelect={onSelect}
                    onToast={onToast}
                    onOpenSharingSettings={() => onOpenSettings("peers")}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        <button
          className="icon-btn conn-settings-btn"
          onClick={() => onOpenSettings("servers")}
          disabled={busy}
          title="服务器设置"
          aria-label="服务器设置"
        >
          <Settings size={16} />
        </button>
      </div>

      <div className="sidebar-label">
        <span>我的工作区</span>
        <span>{conversations.length}</span>
      </div>

      <div className="chat-list">
        {localGroups.length === 0 ? (
          <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: 12 }}>
            <MessageSquare size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
            <div>还没有对话</div>
            <div style={{ marginTop: 2 }}>连接本机或服务器后点击「新对话」</div>
          </div>
        ) : (
          localGroups.map((group) => {
            const key = `local:${group.key}`;
            const isCollapsed = Boolean(groupCollapsed[key]);
            return (
              <div key={group.key} className="ws-group">
                <button
                  className="ws-group-head"
                  onClick={() => toggle(key)}
                  title={group.workspacePath}
                  aria-expanded={!isCollapsed}
                >
                  {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  <span className="ws-group-name">{group.name}</span>
                  <span className="ws-group-meta">{group.machine}</span>
                  <span className="ws-group-count">{group.conversations.length}</span>
                </button>
                {isCollapsed
                  ? null
                  : group.conversations.map((conv) => {
                      const active = conv.id === selectedId;
                      return (
                        <div key={conv.id} className={`chat-item ${active ? "active" : ""}`}>
                          <button
                            type="button"
                            className="chat-item-main"
                            aria-current={active ? "true" : undefined}
                            onClick={() => onSelect(conv.id)}
                          >
                            <span
                              className={`chat-harness-bar ${harnessTone(conv.harnessKind)}`}
                              role="img"
                              aria-label={conv.harnessLabel.split(" · ")[0]}
                              title={conv.harnessLabel.split(" · ")[0]}
                            />
                            <span className="chat-item-title">
                              {conv.status !== "idle" ? (
                                <span
                                  className={`mini-dot ${conv.status}`}
                                  role="img"
                                  aria-label={statusLabel(conv.status)}
                                  title={statusLabel(conv.status)}
                                />
                              ) : null}
                              <span className="chat-item-title-text" title={conv.title}>
                                {conv.title}
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="chat-action chat-rename"
                            title="重命名会话"
                            aria-label="重命名会话"
                            onClick={(event) => {
                              event.stopPropagation();
                              onRename(conv.id);
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="chat-action chat-delete"
                            title="删除对话"
                            aria-label="删除对话"
                            onClick={(event) => {
                              event.stopPropagation();
                              onDelete(conv.id);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      );
                    })}
              </div>
            );
          })
        )}
      </div>

      <SidebarPluginWidgets snapshot={snapshot} api={api} />

      <div className="sidebar-foot">
        <button
          type="button"
          className="sidebar-settings-btn"
          onClick={() => onOpenSettings()}
          title="ACP Remote 设置"
        >
          <Settings size={14} />
          ACP Remote 设置
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          title={theme === "dark" ? "切换浅色" : "切换深色"}
          aria-label={theme === "dark" ? "切换浅色" : "切换深色"}
        >
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
    </aside>
  );
}
