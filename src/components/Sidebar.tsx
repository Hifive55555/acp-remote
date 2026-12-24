import {
  AlertTriangle,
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
import type { AppSnapshot } from "../lib/types";
import { baseName, filesPathOf, harnessInitial, harnessTone, timeAgo } from "../lib/format";
import { BrandMark, Spinner } from "./ui";

export function Sidebar({
  snapshot,
  selectedId,
  onSelect,
  onNew,
  onOpenServer,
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
  onDelete: (id: string) => void;
  onReconnect: () => void;
  onDisconnect: () => void;
  onRefresh: () => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  demo: boolean;
  busy: boolean;
}) {
  const { connection, conversations, profiles } = snapshot;
  const online = connection.status === "online";
  const info = connection.info;
  const harnesses = info?.harnesses || [];
  const available = harnesses.filter((h) => h.available).length;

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

      <div className="sidebar-label">
        <span>对话</span>
        <span>{conversations.length}</span>
      </div>

      <div className="chat-list">
        {conversations.length === 0 ? (
          <div style={{ padding: "18px 10px", textAlign: "center", color: "var(--muted-foreground)", fontSize: 12 }}>
            <MessageSquare size={18} style={{ opacity: 0.5, marginBottom: 6 }} />
            <div>还没有对话</div>
            <div style={{ marginTop: 2 }}>连接本机或服务器后点击「新对话」</div>
          </div>
        ) : (
          conversations.map((conv) => {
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
          })
        )}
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
