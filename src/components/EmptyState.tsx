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
  const errorConnections = connections.filter(
    (item) => item.status === "error" && item.error,
  );

  if (onlineConnections.length === 0) {
    return (
      <div className="empty-main" aria-busy={connecting || undefined}>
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

          <div className="empty-column">
            {errorConnections.length ? (
              <div className="empty-errors">
                {errorConnections.map((item) => (
                  <div
                    className="banner error"
                    role="alert"
                    key={item.profileId || item.label || "error"}
                  >
                    <AlertTriangle size={14} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>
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
              </div>
            ) : null}

            {profiles.length > 0 ? (
              <div className="empty-profile-group">
                <div className="field-label">
                  {t("Saved servers")}
                </div>
                <div className="profile-list">
                  {profiles.map((profile) => {
                    const conn =
                      connections.find((item) => item.profileId === profile.id) ||
                      (connection.profileId === profile.id ? connection : null);
                    const status = conn?.status || "offline";
                    const profileConnecting = status === "connecting";
                    const profileOnline = status === "online";
                    const statusText = profileConnecting
                      ? t("Connecting…")
                      : profileOnline
                        ? t("Connected")
                        : status === "error" && conn?.error
                          ? t("Connection failed: {error}", { error: conn.error })
                          : t("Not connected");
                    return (
                      <div
                        key={profile.id}
                        className={`profile-item ${profile.id === snapshot.activeProfileId ? "active" : ""}`}
                        data-status={status}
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
                          </div>
                          <div
                            className="field-hint empty-profile-status"
                            data-status={status}
                          >
                            {statusText}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={
                            profileConnecting || profileOnline ? "btn sm" : "btn primary sm"
                          }
                          onClick={() => onQuickConnect(profile.id)}
                          disabled={busy || profileConnecting || profileOnline}
                          aria-busy={profileConnecting || undefined}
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
              </div>
            ) : null}

            <div className="empty-server-actions">
              <button
                type="button"
                className={profiles.length ? "btn" : "btn primary"}
                onClick={onOpenServer}
                disabled={busy}
              >
                <Server size={14} />
                {profiles.length ? t("Manage servers") : t("Configure server")}
              </button>
            </div>
          </div>
          <div className="hero-tip empty-tip">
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

        <div className="empty-hosts">
          {onlineConnections.map((conn) => {
            const profileId = conn.profileId!;
            const profile = profiles.find((item) => item.id === profileId);
            const harnesses = conn.info?.harnesses || [];
            const hostHeading = `${connectionDisplayName(conn, profile, t("Server"))}${conn.info?.hostname ? ` · ${conn.info.hostname}` : ""}`;
            return (
              <div key={profileId} className="empty-host">
                <div className="field-label empty-host-head">
                  <span className="empty-host-name">
                    {hostHeading}
                  </span>
                  <span className="empty-host-meta">
                    {t("{available}/{total} Harness available", {
                      available: harnesses.filter((h) => h.available).length,
                      total: harnesses.length,
                    })}
                  </span>
                  {harnesses.length > 0 ? (
                    <button
                      type="button"
                      className="btn sm"
                      aria-label={t("Refresh {title}", { title: hostHeading })}
                      onClick={() => onRefresh(profileId)}
                      disabled={busy}
                    >
                      <RefreshCw size={12} />
                      {t("Refresh")}
                    </button>
                  ) : null}
                </div>
                {harnesses.length === 0 ? (
                  <div className="banner warn">
                    <AlertTriangle size={14} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {t("No Harness instances were found on this Host. Install Harness plugins (DSH / Codex / Claude / Antigravity) in Settings → Plugins → Plugin market, make sure the corresponding command is installed and runnable on the Host (for example dsh, codex-acp), then click Refresh.")}
                      <div className="plugin-local-actions">
                        {onOpenPluginMarket ? (
                          <button
                            type="button"
                            className="btn sm primary"
                            onClick={onOpenPluginMarket}
                          >
                            <Puzzle size={12} />
                            {t("Open plugin market")}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn sm"
                          aria-label={t("Refresh {title}", { title: hostHeading })}
                          onClick={() => onRefresh(profileId)}
                          disabled={busy}
                        >
                          <RefreshCw size={12} />
                          {t("Refresh")}
                        </button>
                      </div>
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
        </div>

        <div className="hero-tip empty-tip">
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
      type="button"
      className="harness-card"
      disabled={!harness.available}
      onClick={onPick}
      data-tooltip={
        harness.available
          ? t("Start a new conversation with {name}", { name: harness.name })
          : harness.error || t("Not installed")
      }
    >
      <span className={`harness-bar ${harnessTone(harness.kind)}`} />
      <span className="harness-info">
        <span className="harness-name">
          {harness.name}
        </span>
        <span className="harness-desc">
          {harness.available ? harness.version || t("Installed") : harness.error || t("Not installed")}
        </span>
      </span>
      {harness.available ? (
        <span className="harness-side">{harness.kind.toUpperCase()}</span>
      ) : null}
    </button>
  );
}
