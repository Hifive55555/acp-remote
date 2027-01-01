import {
  AlertTriangle,
  ArrowRight,
  FolderOpen,
  Laptop,
  Puzzle,
  RefreshCw,
  Server,
  Sparkles,
  Terminal,
} from "lucide-react";
import type { AppSnapshot, HarnessInstance } from "../lib/types";
import { harnessTone } from "../lib/format";
import { t } from "../lib/i18n";
import { connectionDisplayName, profileDisplayName } from "../lib/profiles";
import { BrandMark, Spinner } from "./ui";

export function EmptyState({
  snapshot,
  onOpenServer,
  onQuickConnect,
  onPickHarness,
  onRefresh,
  busy,
  onOpenPluginMarket,
}: {
  snapshot: AppSnapshot;
  onOpenServer: () => void;
  onQuickConnect: (profileId: string) => void;
  onPickHarness: (profileId: string, harnessId: string) => void;
  onRefresh: (profileId: string) => void;
  busy: boolean;
  onOpenPluginMarket?: () => void;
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
          <h1>
            {connecting
              ? t("Connecting to the server…")
              : t("Connect to a server to get started with remote Harness")}
          </h1>
          <p>
            {t("Your personal computer keeps the workspace while Harness (such as DSH) runs on the server. You can connect to multiple Hosts at once (local or SSH servers); each conversation stays on one Host, and you can choose freely when creating a new conversation.")}
          </p>
          <div className="hero-flow">
            <span className="flow-chip">
              <Laptop size={13} />
              <strong>{t("Local")}</strong> {t("Workspace")} A
            </span>
            <ArrowRight size={13} />
            <span className="flow-chip">
              <Terminal size={13} />
              {t("SSH tunnel")}
            </span>
            <ArrowRight size={13} />
            <span className="flow-chip">
              <Server size={13} />
              <strong>{t("Multiple Hosts")}</strong> Harness
            </span>
          </div>

          {connections
            .filter((item) => item.status === "error" && item.error)
            .map((item) => (
              <div className="banner error" key={item.profileId || item.label || "error"} style={{ marginBottom: 8 }}>
                <AlertTriangle size={14} />
                <div>
                  <div style={{ fontWeight: 600 }}>
                    {t("{server} connection failed", {
                      server: connectionDisplayName(
                        item,
                        profiles.find((profile) => profile.id === item.profileId),
                        t("Server"),
                      ),
                    })}
                  </div>
                  <div style={{ wordBreak: "break-word" }}>{item.error}</div>
                </div>
              </div>
            ))}

          {profiles.length > 0 ? (
            <div style={{ width: "100%", maxWidth: 460, display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="field-label" style={{ textAlign: "left" }}>
                {t("Saved servers")}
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
                      <div className="profile-item-name">{profileDisplayName(profile)}</div>
                      <div className="profile-item-sub">
                        {profile.mode === "local"
                          ? t("Runs locally (localhost; workspace and environment are shared)")
                          : profile.mode === "manual"
                            ? `${profile.user ? `${profile.user}@` : ""}${profile.host}${profile.port ? `:${profile.port}` : ""}`
                            : `ssh ${profile.alias}`}
                        {profileConnecting
                          ? ` · ${t("Connecting…")}`
                          : profileOnline
                            ? ` · ${t("Connected")}`
                            : status === "error" && conn?.error
                              ? ` · ${t("Connection failed: {error}", { error: conn.error })}`
                              : ` · ${t("Not connected")}`}
                      </div>
                    </div>
                    <button
                      className="btn primary sm"
                      onClick={() => onQuickConnect(profile.id)}
                      disabled={busy || profileConnecting || profileOnline}
                    >
                      {profileConnecting ? <Spinner size={12} /> : null}
                      {profileConnecting
                        ? t("Connecting")
                        : profileOnline
                          ? t("Connected")
                          : status === "error"
                            ? t("Retry")
                            : t("Connect")}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}

          <div style={{ marginTop: 18 }}>
            <button className="btn primary" onClick={onOpenServer} disabled={busy}>
              <Server size={14} />
              {profiles.length ? t("Manage servers") : t("Configure server")}
            </button>
          </div>
          <div className="hero-tip">
            {t("Connections use the local OpenSSH. You can pick an alias from ~/.ssh/config, or enter the address, port, username, and private key manually.")}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="empty-main" data-guide="empty-workspace">
      <div className="hero">
        <div className="hero-mark">
          <Sparkles size={22} />
        </div>
        <h1>{t("Select a Harness to start a conversation")}</h1>
        <p>
          {t(
            onlineConnections.length === 1
              ? "1 Host connected. Each Harness runs on its own Host; after you select a Harness, a new conversation is pinned to that Host and will not automatically switch servers."
              : "{count} Hosts connected. Each Harness runs on its own Host; after you select a Harness, a new conversation is pinned to that Host and will not automatically switch servers.",
            { count: onlineConnections.length },
          )}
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
                  {connectionDisplayName(conn, profile, t("Server"))}
                  {conn.info?.hostname ? ` · ${conn.info.hostname}` : ""}
                </span>
                <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
                  {t("{available}/{total} Harness available", {
                    available: harnesses.filter((h) => h.available).length,
                    total: harnesses.length,
                  })}
                </span>
                <button
                  className="btn sm"
                  style={{ marginLeft: "auto" }}
                  onClick={() => onRefresh(profileId)}
                  disabled={busy}
                >
                  <RefreshCw size={12} />
                  {t("Refresh")}
                </button>
              </div>
              {harnesses.length === 0 ? (
                <div className="banner warn">
                  <AlertTriangle size={14} />
                  <div style={{ flex: 1 }}>
                    {t("No Harness instances were found on this Host. Install Harness plugins (DSH / Codex / Claude / Antigravity) in Settings → Plugins → Plugin market, make sure the corresponding command is installed and runnable on the Host (for example dsh, codex-acp), then click Refresh.")}
                    {onOpenPluginMarket ? (
                      <div style={{ marginTop: 8 }}>
                        <button
                          type="button"
                          className="btn sm primary"
                          onClick={onOpenPluginMarket}
                        >
                          <Puzzle size={12} />
                          {t("Open plugin market")}
                        </button>
                      </div>
                    ) : null}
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
          {t("For each conversation, you can choose whether workspace files stay on Computer A or on the selected Host, and which machine is allowed to run commands.")}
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
      data-tooltip={
        harness.available
          ? t("Start a new conversation with {name}", { name: harness.name })
          : harness.error || t("Unavailable")
      }
    >
      <span className={`harness-bar ${harnessTone(harness.kind)}`} />
      <span className="harness-info">
        <span className="harness-name">
          {harness.name}
        </span>
        <span className="harness-desc">
          {harness.available ? harness.version || t("Installed") : harness.error || t("Unavailable")}
        </span>
      </span>
      <span className="harness-side">
        {harness.available ? (
          <>
            <span className="mini-dot idle" />
            {harness.kind.toUpperCase()}
          </>
        ) : (
          t("Not installed")
        )}
      </span>
    </button>
  );
}
