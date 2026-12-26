import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Laptop,
  MessageSquare,
  Moon,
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
import type { AppSnapshot, SharedConversation } from "../lib/types";
import {
  baseName,
  filesPathOf,
  groupConversationsByWorkspace,
  groupSharedConversations,
  harnessInitial,
  harnessTone,
  timeAgo,
} from "../lib/format";
import { BrandMark, Spinner } from "./ui";

const CONNECTION_TONES = 4;

function connectionTone(profileId: string): number {
  let hash = 0;
  for (const ch of String(profileId)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % CONNECTION_TONES;
}

export function Sidebar({
  snapshot,
  selectedId,
  onSelect,
  onNew,
  onOpenServer,
  onOpenPeers,
  onDelete,
  onReconnect,
  onDisconnect,
  onRefresh,
  theme,
  onToggleTheme,
  demo,
  busy,
}: {
  snapshot: AppSnapshot;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onOpenServer: () => void;
  onOpenPeers: () => void;
  onDelete: (id: string) => void;
  onReconnect: (profileId: string) => void;
  onDisconnect: (profileId: string) => void;
  onRefresh: (profileId: string) => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  demo: boolean;
  busy: boolean;
}) {
  const { connections, conversations, profiles, sharedConversations, peers, pendingPeerPairings, peerSettings } =
    snapshot;
  const onlineConnections = connections.filter((item) => item.status === "online");
  const [connectionMenu, setConnectionMenu] = useState<string | null>(null);
  const connectionBarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!connectionMenu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (connectionBarRef.current?.contains(event.target as Node)) return;
      setConnectionMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConnectionMenu(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [connectionMenu]);

  const localGroups = useMemo(
    () => groupConversationsByWorkspace(conversations, profiles),
    [conversations, profiles],
  );
  const sharedGroups = useMemo(() => groupSharedConversations(sharedConversations), [sharedConversations]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const onlinePeers = peers.filter((peer) => peer.online).length;
  const incomingPairings = pendingPeerPairings.filter((pairing) => pairing.direction === "incoming").length;

  const renderSharedItem = (conv: SharedConversation) => {
    const active = conv.id === selectedId;
    const shared = conv.shared;
    return (
      <div
        key={conv.id}
        role="button"
        tabIndex={0}
        className={`chat-item shared ${active ? "active" : ""} ${!shared.online ? "offline" : ""}`}
        title={`${shared.workspaceName}（来自 ${shared.peerName}）`}
        onClick={() => onSelect(conv.id)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") onSelect(conv.id);
        }}
      >
        <span className={`chat-avatar ${harnessTone(conv.harnessKind)}`}>{harnessInitial(conv.harnessKind)}</span>
        <span className="chat-item-body">
          <span className="chat-item-title">
            {conv.status !== "idle" ? <span className={`mini-dot ${conv.status}`} /> : null}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{conv.title}</span>
          </span>
          <span className="chat-item-sub">
            {shared.online ? null : <span className="ws-badge offline">离线</span>}
            <span>{conv.harnessKind.toUpperCase()}</span>
            <span>·</span>
            <span>{timeAgo(conv.updatedAt)}</span>
          </span>
        </span>
      </div>
    );
  };

  return (
    <aside className="sidebar">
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
        <button className="icon-btn" onClick={onToggleTheme} title={theme === "dark" ? "切换浅色" : "切换深色"}>
          {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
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
            const menuOpen = connectionMenu === profileId;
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
                  onClick={() => setConnectionMenu((current) => (current === profileId ? null : profileId))}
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
                            setConnectionMenu(null);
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
                            setConnectionMenu(null);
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
                          setConnectionMenu(null);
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
        </div>
        <button
          className="icon-btn conn-settings-btn"
          onClick={onOpenServer}
          disabled={busy}
          title="服务器设置"
          aria-label="服务器设置"
        >
          <Settings size={16} />
        </button>
      </div>

      <div className={`peer-entry ${onlinePeers > 0 ? "online" : ""}`}>
        <div className="peer-entry-main">
          <span className="peer-entry-icon">
            <Laptop size={14} />
          </span>
          <span className="peer-entry-info">
            <span className="peer-entry-title">
              附近电脑
              {onlinePeers > 0 ? <span className="peer-count-badge">{onlinePeers}</span> : null}
              {incomingPairings > 0 ? <span className="peer-count-badge warn">{incomingPairings}</span> : null}
            </span>
            <span className="peer-entry-sub">
              {peers.length > 0
                ? onlinePeers > 0
                  ? `${onlinePeers}/${peers.length} 台已连接`
                  : `${peers.length} 台已配对 · 均离线`
                : peerSettings.enabled
                  ? `共享中${peerSettings.discoverable ? " · 可被发现" : ""} · 端口 ${peerSettings.port}`
                  : "未开启共享"}
              {incomingPairings > 0 ? ` · ${incomingPairings} 个配对请求` : ""}
            </span>
          </span>
          <button className="btn sm" onClick={onOpenPeers}>
            管理
          </button>
        </div>
      </div>

      <div className="sidebar-label">
        <span>我的工作区</span>
        <span>{conversations.length}</span>
      </div>

      <div className="chat-list">
        {localGroups.length === 0 ? (
          sharedGroups.length === 0 ? (
            <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: 12 }}>
              <MessageSquare size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
              <div>还没有对话</div>
              <div style={{ marginTop: 2 }}>连接本机或服务器后点击「新对话」</div>
            </div>
          ) : (
            <div style={{ padding: "10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: 12 }}>
              还没有自己的对话
            </div>
          )
        ) : (
          localGroups.map((group) => {
            const key = `local:${group.key}`;
            const isCollapsed = Boolean(collapsed[key]);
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
                      const serverName =
                        profiles.find((p) => p.id === conv.profileId)?.name || conv.hostName || "";
                      return (
                        <div
                          key={conv.id}
                          role="button"
                          tabIndex={0}
                          className={`chat-item ${active ? "active" : ""}`}
                          onClick={() => onSelect(conv.id)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") onSelect(conv.id);
                          }}
                        >
                          <span className={`chat-avatar ${harnessTone(conv.harnessKind)}`}>
                            {harnessInitial(conv.harnessKind)}
                          </span>
                          <span className="chat-item-body">
                            <span className="chat-item-title">
                              {conv.status !== "idle" ? <span className={`mini-dot ${conv.status}`} /> : null}
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{conv.title}</span>
                            </span>
                            <span className="chat-item-sub">
                              {serverName ? `${serverName} · ` : ""}
                              {conv.harnessKind.toUpperCase()} · {baseName(filesPathOf(conv)) || "—"} ·{" "}
                              {timeAgo(conv.updatedAt)}
                            </span>
                          </span>
                          <button
                            className="chat-delete"
                            title="删除对话"
                            onClick={(event) => {
                              event.stopPropagation();
                              onDelete(conv.id);
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    })}
              </div>
            );
          })
        )}

        {sharedGroups.length > 0 ? (
          <>
            <div className="sidebar-label shared-label">
              <span>共享工作区</span>
              <span>{sharedConversations.length}</span>
            </div>
            {sharedGroups.map((group) => {
              const key = `shared:${group.key}`;
              const isCollapsed = Boolean(collapsed[key]);
              return (
                <div key={group.key} className={`ws-group shared ${group.online ? "" : "offline"}`}>
                  <button
                    className="ws-group-head"
                    onClick={() => toggle(key)}
                    title={group.workspacePath}
                    aria-expanded={!isCollapsed}
                  >
                    {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <span className="ws-group-name">{group.workspaceName}</span>
                    <span className="ws-group-meta">{group.peerName} · 共享</span>
                    <span className="ws-group-count">{group.conversations.length}</span>
                  </button>
                  <div className="ws-group-badges">
                    <span className={`ws-badge ${group.mode === "read" ? "readonly" : "continue"}`}>
                      {group.mode === "read" ? "只读" : "可继续"}
                    </span>
                    {group.online ? null : <span className="ws-badge offline">离线</span>}
                  </div>
                  {isCollapsed ? null : group.conversations.map((conv) => renderSharedItem(conv))}
                </div>
              );
            })}
          </>
        ) : null}
      </div>

      <div className="sidebar-foot">
        <button className="btn ghost sm" onClick={onOpenServer}>
          <Settings size={13} />
          服务器设置
        </button>
        <span className="foot-note">
          {demo ? (
            <>
              <SparkleDot />
              演示模式
            </>
          ) : (
            "本地优先"
          )}
        </span>
      </div>
    </aside>
  );
}

function SparkleDot() {
  return <span className="mini-dot running" />;
}
