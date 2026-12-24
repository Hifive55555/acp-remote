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
import { harnessInitial, harnessTone } from "../lib/format";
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
  onPickHarness: (harnessId: string) => void;
  onRefresh: () => void;
  busy: boolean;
}) {
  const { connection, profiles } = snapshot;
  const online = connection.status === "online";
  const info = connection.info;

  if (!online) {
    return (
      <div className="empty-main">
        <div className="hero">
          <div className="hero-mark">
            {connection.status === "connecting" ? <Spinner size={22} /> : <BrandMark size={24} />}
          </div>
          <h1>{connection.status === "connecting" ? "正在连接服务器…" : "连接服务器，开始远程 Harness"}</h1>
          <p>
            个人电脑保留工作区，Harness（如 DSH）在服务器上运行。通过 SSH 连接服务器，选择一个 Harness 实例和一个本地工作区，就能像本地应用一样对话。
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
              <strong>服务器 B</strong> Harness
            </span>
          </div>

          {connection.status === "error" && connection.error ? (
            <div className="banner error" style={{ marginBottom: 16 }}>
              <AlertTriangle size={14} />
              <div>
                <div style={{ fontWeight: 600 }}>连接失败</div>
                <div style={{ wordBreak: "break-word" }}>{connection.error}</div>
              </div>
            </div>
          ) : null}

          {profiles.length > 0 ? (
            <div style={{ width: "100%", maxWidth: 460, display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="field-label" style={{ textAlign: "left" }}>
                已保存的服务器
              </div>
              {profiles.map((profile) => (
                <div key={profile.id} className={`profile-item ${profile.id === snapshot.activeProfileId ? "active" : ""}`}>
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
                    </div>
                  </div>
                  <button
                    className="btn primary sm"
                    onClick={() => onQuickConnect(profile.id)}
                    disabled={busy || connection.status === "connecting"}
                  >
                    连接
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div style={{ marginTop: 18 }}>
            <button className="btn primary" onClick={onOpenServer} disabled={busy || connection.status === "connecting"}>
              <Server size={14} />
              {profiles.length ? "添加其他服务器" : "配置服务器"}
            </button>
          </div>
          <div className="hero-tip">连接使用本机的 OpenSSH。你可以选择 ~/.ssh/config 中的别名，或手动填写地址、端口、用户名和私钥。</div>
        </div>
      </div>
    );
  }

  const harnesses = info?.harnesses || [];
  return (
    <div className="empty-main">
      <div className="hero">
        <div className="hero-mark">
          <Sparkles size={22} />
        </div>
        <h1>选择一个 Harness 开始对话</h1>
        <p>
          已连接到 <strong>{info?.hostname || connection.label}</strong>
          {connection.label ? `（${connection.label}）` : ""}。Harness 在服务器上运行；每个会话可以选择工作区文件放在 A 还是 B、命令允许在哪台机器上执行。文件在 A 而命令在 B 时，B 通过 SSHFS 挂载 A 的目录，不复制同步。
        </p>

        {harnesses.length === 0 ? (
          <div className="banner warn">
            <AlertTriangle size={14} />
            <div style={{ flex: 1 }}>
              服务器上没有发现任何 Harness 实例。请在服务器安装 dsh 或 Codex/Claude ACP，然后点击刷新。
            </div>
            <button className="btn sm" onClick={onRefresh} disabled={busy}>
              <RefreshCw size={12} />
              刷新
            </button>
          </div>
        ) : (
          <div className="harness-grid">
            {harnesses.map((harness) => (
              <HarnessCard
                key={harness.id}
                harness={harness}
                onPick={() => onPickHarness(harness.id)}
              />
            ))}
          </div>
        )}

        <div className="hero-tip" style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <FolderOpen size={12} />
          每个会话都可以选择工作区文件放在电脑 A 还是服务器 B、以及命令允许在哪台机器上执行。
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
      <span className={`harness-icon ${harnessTone(harness.kind)}`}>{harnessInitial(harness.kind)}</span>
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
