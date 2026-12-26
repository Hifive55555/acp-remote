import { KeyRound, Server, Wifi } from "lucide-react";
import { useEffect, useState } from "react";
import type { ActionResult, AppSnapshot, ServerProfile } from "../lib/types";
import { Spinner } from "./ui";
import { ErrorBanner } from "./ErrorBanner";
import { Dropdown } from "./Dropdown";

type Mode = "alias" | "manual";

export function ServerSettingsPage({
  snapshot,
  onConnect,
}: {
  snapshot: AppSnapshot;
  onConnect: (profile: ServerProfile) => Promise<ActionResult>;
}) {
  const { connections, connection, profiles, sshAliases } = snapshot;
  const [mode, setMode] = useState<Mode>("manual");
  const [alias, setAlias] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [user, setUser] = useState("");
  const [identityFile, setIdentityFile] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    if (sshAliases.length > 0) {
      setMode("alias");
      setAlias(sshAliases[0].alias);
    } else {
      setMode("manual");
      setAlias("");
    }
    // Only seed the form when the page opens; later snapshots must not reset edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connectNew = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const profile: ServerProfile = {
      id: "",
      name: name.trim() || undefined,
      mode,
      alias: mode === "alias" ? alias.trim() : "",
      host: mode === "manual" ? host.trim() : "",
      port: mode === "manual" ? Number(port) || 22 : undefined,
      user: mode === "manual" ? user.trim() : "",
      identityFile: mode === "manual" ? identityFile.trim() : "",
    };
    try {
      const result = await onConnect(profile);
      if (!result.ok) setError(result.error || "连接失败");
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = !submitting && (mode === "alias" ? Boolean(alias.trim()) : Boolean(host.trim()));

  return (
    <>
      {profiles.length > 0 ? (
        <div className="field">
          <div className="field-label">已保存的服务器</div>
          <div className="profile-list">
            {profiles.map((profile) => {
              const active = profile.id === snapshot.activeProfileId;
              const conn =
                connections.find((item) => item.profileId === profile.id) ||
                (connection.profileId === profile.id ? connection : null);
              const status = conn?.status || "offline";
              const online = status === "online";
              const connecting = status === "connecting";
              return (
                <div key={profile.id} className={`profile-item ${active ? "active" : ""}`}>
                  <span className="workspace-icon">
                    <Server size={14} />
                  </span>
                  <div className="profile-item-info">
                    <div className="profile-item-name">{profile.name || profile.alias || profile.host}</div>
                    <div className="profile-item-sub">
                      {profile.mode === "local"
                        ? "本机运行（不需要 SSH；工作区与环境统一）"
                        : profile.mode === "alias"
                          ? `ssh ${profile.alias}`
                          : `${profile.user ? `${profile.user}@` : ""}${profile.host}${profile.port ? `:${profile.port}` : ""}`}
                      {connecting
                        ? " · 连接中…"
                        : online
                          ? " · 已连接"
                          : status === "error" && conn?.error
                            ? ` · 连接失败：${conn.error}`
                            : " · 未连接"}
                      {conn?.harnessSyncError ? ` · Harness 同步失败：${conn.harnessSyncError}` : ""}
                    </div>
                  </div>
                  {online ? <Wifi size={13} style={{ color: "var(--ok)", flex: "none" }} /> : null}
                </div>
              );
            })}
          </div>
          <div className="field-hint">
            连接、断开与刷新 Harness 请点击左侧连接栏中的服务器图标；每个连接的单独设置都在图标的悬浮窗口中。
          </div>
        </div>
      ) : null}

      <div className="field">
        <div className="field-label">添加服务器</div>
        <div className="segmented">
          <button className={mode === "alias" ? "active" : ""} onClick={() => setMode("alias")} disabled={submitting}>
            SSH 配置别名
          </button>
          <button className={mode === "manual" ? "active" : ""} onClick={() => setMode("manual")} disabled={submitting}>
            手动连接
          </button>
        </div>
      </div>

      {mode === "alias" ? (
        <div className="field">
          <label className="field-label" htmlFor="server-alias">
            SSH 别名
          </label>
          {sshAliases.length > 0 ? (
            <Dropdown
              id="server-alias"
              className="select"
              value={alias}
              onChange={setAlias}
              disabled={submitting}
              ariaLabel="SSH 别名"
              options={sshAliases.map((item) => ({
                value: item.alias,
                label: `${item.alias}${item.hostname ? ` → ${item.hostname}` : ""}${
                  item.user ? ` (${item.user})` : ""
                }`,
              }))}
            />
          ) : (
            <div className="hint-box">
              ~/.ssh/config 中没有可用的 Host 别名。请切换到「手动连接」，或先在终端配置 SSH。
            </div>
          )}
          <div className="field-hint">使用本机 OpenSSH 的配置、密钥与 known_hosts。</div>
        </div>
      ) : (
        <>
          <div className="field">
            <label className="field-label" htmlFor="server-host">
              服务器地址
            </label>
            <input
              id="server-host"
              className="input mono"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder="例如 125.40.95.125 或 server.example.com"
              disabled={submitting}
              autoFocus
            />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="server-user">
                用户名 <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>（可选）</span>
              </label>
              <input
                id="server-user"
                className="input mono"
                value={user}
                onChange={(event) => setUser(event.target.value)}
                placeholder="默认使用 ssh 配置/当前用户"
                disabled={submitting}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="server-port">
                端口
              </label>
              <input
                id="server-port"
                className="input mono"
                value={port}
                onChange={(event) => setPort(event.target.value.replace(/[^0-9]/g, ""))}
                placeholder="22"
                disabled={submitting}
              />
            </div>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="server-key">
              私钥文件 <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>（可选）</span>
            </label>
            <input
              id="server-key"
              className="input mono"
              value={identityFile}
              onChange={(event) => setIdentityFile(event.target.value)}
              placeholder="留空使用 ssh 默认密钥，例如 ~/.ssh/id_ed25519"
              disabled={submitting}
            />
            <div className="field-hint">
              <KeyRound size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
              需要提前把公钥加入服务器的 ~/.ssh/authorized_keys，并且不需要输入密码（BatchMode）。
            </div>
          </div>
        </>
      )}

      <div className="field">
        <label className="field-label" htmlFor="server-name">
          显示名称 <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>（可选）</span>
        </label>
        <input
          id="server-name"
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="例如 我的服务器"
          disabled={submitting}
        />
      </div>

      {error ? <ErrorBanner error={error} /> : null}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button className="btn primary" onClick={() => void connectNew()} disabled={!canSubmit}>
          {submitting ? <Spinner size={13} /> : <Server size={13} />}
          保存并连接
        </button>
      </div>
    </>
  );
}
