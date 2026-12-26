import {
  AlertTriangle,
  ArrowRight,
  FolderOpen,
  Laptop,
  RefreshCw,
  Server,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { AppSnapshot, HarnessInstance } from "../lib/types";
import { harnessTone } from "../lib/format";
import { BrandMark, Spinner } from "./ui";

export function EmptyState({
  snapshot,
  onOpenServer,
  onQuickConnect,
  onPickHarness,
  onRefresh,
  busy,
}: {
  snapshot: AppSnapshot;
  onOpenServer: () => void;
  onQuickConnect: (profileId: string) => void;
  onPickHarness: (profileId: string, harnessId: string) => void;
  onRefresh: (profileId: string) => void;
  busy: boolean;
}) {
  const { connections, connection, profiles } = snapshot;
  const onlineConnections = connections.filter(
    (item) => item.status === "online" && item.profileId,
  );
  const connecting = connections.some((item) => item.status === "connecting");

  if (onlineConnections.length === 0) {
    return (
      <div className="empty-main">
        <div className="hero">
          <div className="hero-mark">
            {connecting ? <Spinner size={22} /> : <BrandMark size={24} />}
          </div>
          <h1>{connecting ? "正在连接服务器…" : "连接服务器，开始远程 Harness"}</h1>
          <p>
            个人电脑保留工作区，Harness（如 DSH）在服务器上运行。可以同时连接多个 Host（本机或 SSH 服务器），每个对话固定在一个 Host 上，新建对话时可以自由选择。
          </p>
          <div className="hero-flow">
            <span className="flow-chip">
              <Laptop size={13} />
              <strong>本机</strong> 工作区 A
            </span>
            <ArrowRight size={13} />
            <span className="flow-chip">
              <Terminal size={13} />
              SSH 通道
            </span>
            <ArrowRight size={13} />
            <span className="flow-chip">
              <Server size={13} />
              <strong>多个 Host</strong> Harness
            </span>
          </div>

          {connections
            .filter((item) => item.status === "error" && item.error)
            .map((item) => (
              <div className="banner error" key={item.profileId || item.label || "error"} style={{ marginBottom: 8 }}>
                <AlertTriangle size={14} />
                <div>
                  <div style={{ fontWeight: 600 }}>{item.label || "服务器"} 连接失败</div>
                  <div style={{ wordBreak: "break-word" }}>{item.error}</div>
                </div>
              </div>
            ))}

          {profiles.length > 0 ? (
            <div style={{ width: "100%", maxWidth: 460, display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="field-label" style={{ textAlign: "left" }}>
                已保存的服务器
              </div>
              {profiles.map((profile) => {
                const conn =
                  connections.find((item) => item.profileId === profile.id) ||
                  (connection.profileId === profile.id ? connection : null);
                const status = conn?.status || "offline";
                const profileConnecting = status === "connecting";
                const profileOnline = status === "online";
                return (
                  <div
                    key={profile.id}
                    className={`profile-item ${profile.id === snapshot.activeProfileId ? "active" : ""}`}
                  >
                    <span className="workspace-icon">
                      <Server size={14} />
                    </span>
                    <div className="profile-item-info">
                      <div className="profile-item-name">{profile.name || profile.alias || profile.host}</div>
                      <div className="profile-item-sub">
                        {profile.mode === "local"
                          ? "本机运行（localhost，工作区与环境统一）"
                          : profile.mode === "manual"
                            ? `${profile.user ? `${profile.user}@` : ""}${profile.host}${profile.port ? `:${profile.port}` : ""}`
                            : `ssh ${profile.alias}`}
                        {profileConnecting
                          ? " · 连接中…"
                          : profileOnline
                            ? " · 已连接"
                            : status === "error" && conn?.error
                              ? ` · 连接失败：${conn.error}`
                              : " · 未连接"}
                      </div>
                    </div>
                    <button
                      className="btn primary sm"
                      onClick={() => onQuickConnect(profile.id)}
                      disabled={busy || profileConnecting || profileOnline}
                    >
                      {profileConnecting ? <Spinner size={12} /> : null}
                      {profileConnecting ? "连接中" : profileOnline ? "已连接" : status === "error" ? "重试" : "连接"}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div style={{ marginTop: 18 }}>
            <button className="btn primary" onClick={onOpenServer} disabled={busy}>
              <Server size={14} />
              {profiles.length ? "管理服务器" : "配置服务器"}
            </button>
          </div>
          <div className="hero-tip">连接使用本机的 OpenSSH。你可以选择 ~/.ssh/config 中的别名，或手动填写地址、端口、用户名和私钥。</div>
        </div>
      </div>
    );
  }

  return (
    <div className="empty-main">
      <div className="hero">
        <div className="hero-mark">
          <Sparkles size={22} />
        </div>
        <h1>选择一个 Harness 开始对话</h1>
        <p>
          已连接 {onlineConnections.length} 个 Host。Harness 在各自 Host 上运行；选择某个 Harness 后，新建对话会固定在该 Host 上，不会自动换服务器。
        </p>

        {onlineConnections.map((conn) => {
          const profileId = conn.profileId!;
          const profile = profiles.find((item) => item.id === profileId);
          const harnesses = conn.info?.harnesses || [];
          return (
            <div
              key={profileId}
              style={{ width: "100%", maxWidth: 720, textAlign: "left", marginBottom: 14 }}
            >
              <div className="field-label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span>
                  {profile?.name || conn.label || "服务器"}
                  {conn.info?.hostname ? ` · ${conn.info.hostname}` : ""}
                </span>
                <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
                  {harnesses.filter((h) => h.available).length}/{harnesses.length} 个 Harness 可用
                </span>
                <button
                  className="btn sm"
                  style={{ marginLeft: "auto" }}
                  onClick={() => onRefresh(profileId)}
                  disabled={busy}
                >
                  <RefreshCw size={12} />
                  刷新
                </button>
              </div>
              {harnesses.length === 0 ? (
                <div className="banner warn">
                  <AlertTriangle size={14} />
                  <div style={{ flex: 1 }}>
                    该 Host 上没有发现任何 Harness 实例。请先到「设置 → 插件」的官方插件市场安装
                    DeepSeek Harness（DSH）插件（并确认该 Host 上已安装可运行的 dsh），或安装 Codex / Claude ACP，然后点击刷新。
                  </div>
                </div>
              ) : (
                <div className="harness-grid">
                  {harnesses.map((harness) => (
                    <HarnessCard
                      key={harness.id}
                      harness={harness}
                      onPick={() => onPickHarness(profileId, harness.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        <div className="hero-tip" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <FolderOpen size={12} />
          每个会话可以选择工作区文件放在电脑 A 还是所选 Host 上、以及命令允许在哪台机器上执行。
        </div>
      </div>
    </div>
  );
}

function HarnessCard({ harness, onPick }: { harness: HarnessInstance; onPick: () => void }) {
  return (
    <button
      className="harness-card"
      disabled={!harness.available}
      onClick={onPick}
      title={harness.available ? `使用 ${harness.name} 新建对话` : harness.error || "不可用"}
    >
      <span className={`harness-bar ${harnessTone(harness.kind)}`} />
      <span className="harness-info">
        <span className="harness-name">
          {harness.name}
          {harness.source === "custom" ? (
            <span style={{ fontSize: 10.5, fontWeight: 500, color: "var(--muted-foreground)" }}>自定义</span>
          ) : null}
        </span>
        <span className="harness-desc">
          {harness.available ? harness.version || "已安装" : harness.error || "不可用"}
        </span>
      </span>
      <span className="harness-side">
        {harness.available ? (
          <>
            <span className="mini-dot idle" />
            {harness.kind.toUpperCase()}
          </>
        ) : (
          "未安装"
        )}
      </span>
    </button>
  );
}
