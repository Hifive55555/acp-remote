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
import { useMemo, useState } from "react";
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
  onReconnect: () => void;
  onDisconnect: () => void;
  onRefresh: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  demo: boolean;
  busy: boolean;
}) {
  const { connection, conversations, profiles, sharedConversations, peers, pendingPeerPairings, peerSettings } =
    snapshot;
  const online = connection.status === "online";
  const info = connection.info;
  const harnesses = info?.harnesses || [];
  const available = harnesses.filter((h) => h.available).length;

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
        <button className="new-chat-btn" onClick={onNew} disabled={!online || busy}>
          <Plus size={15} />
          新对话
        </button>
      </div>

      <div className={`conn-card ${connection.status}`}>
        <div className="conn-top">
          <span className={`conn-dot ${connection.status}`} />
          <span className="conn-name">
            {online
              ? connection.local
                ? connection.label || "本机 (localhost)"
                : info?.hostname || connection.label || "服务器"
              : connection.status === "connecting"
                ? connection.label || "正在连接服务器…"
                : connection.label || "未连接服务器"}
          </span>
        </div>
        {online ? (
          <div className="conn-meta">
            <Wifi size={12} />
            <span>
              {connection.label ? `${connection.label} · ` : ""}
              {available}/{harnesses.length} 个 Harness 可用
              {info?.node ? ` · node ${info.node}` : ""}
            </span>
          </div>
        ) : connection.status === "connecting" ? (
          <div className="conn-meta">
            <Spinner size={12} />
            <span>{connection.local ? "正在启动本机 Host…" : "正在通过 SSH 连接并启动 Host…"}</span>
          </div>
        ) : connection.error ? (
          <div className="conn-meta" style={{ color: "var(--destructive)" }}>
            <AlertTriangle size={12} />
            <span title={connection.error}>{connection.error}</span>
          </div>
        ) : (
          <div className="conn-meta">
            <Unplug size={12} />
            <span>{connection.local ? "本机工作区与命令环境统一" : "工作区与命令环境由每个会话决定"}</span>
          </div>
        )}
        {online ? (
          <div className="conn-actions">
            <button className="btn sm" onClick={onRefresh} disabled={busy}>
              <RefreshCw size={12} />
              刷新
            </button>
            <button className="btn sm" onClick={onDisconnect} disabled={busy}>
              <Unplug size={12} />
              断开
            </button>
          </div>
        ) : connection.status === "connecting" ? null : (
          <div className="conn-actions">
            {profiles.length ? (
              <button className="btn sm primary" onClick={onReconnect} disabled={busy}>
                重试
              </button>
            ) : null}
            <button className="btn sm" onClick={onOpenServer} disabled={busy}>
              <Server size={12} />
              服务器设置
            </button>
          </div>
        )}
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
                      const foreignServer = conv.profileId !== snapshot.activeProfileId;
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
                              {foreignServer && serverName ? `${serverName} · ` : ""}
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
