import { KeyRound, Server, Wifi } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import { profileDisplayName } from "../lib/profiles";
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
      if (!result.ok) setError(result.error || t("Connection failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit = !submitting && (mode === "alias" ? Boolean(alias.trim()) : Boolean(host.trim()));

  return (
    <>
      {profiles.length > 0 ? (
        <div className="field">
          <div className="field-label">{t("Saved servers")}</div>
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
                    <div className="profile-item-name">{profileDisplayName(profile)}</div>
                    <div className="profile-item-sub">
                      {profile.mode === "local"
                        ? t("Runs locally (no SSH needed; workspace and environment are shared)")
                        : profile.mode === "alias"
                          ? `ssh ${profile.alias}`
                          : `${profile.user ? `${profile.user}@` : ""}${profile.host}${profile.port ? `:${profile.port}` : ""}`}
                      {connecting
                        ? ` · ${t("Connecting…")}`
                        : online
                          ? ` · ${t("Connected")}`
                          : status === "error" && conn?.error
                            ? ` · ${t("Connection failed: {error}", { error: conn.error })}`
                            : ` · ${t("Not connected")}`}
                      {conn?.harnessSyncError
                        ? ` · ${t("Harness sync failed: {error}", { error: conn.harnessSyncError })}`
                        : ""}
                    </div>
                  </div>
                  {online ? <Wifi size={13} style={{ color: "var(--ok)", flex: "none" }} /> : null}
                </div>
              );
            })}
          </div>
          <div className="field-hint">
            {t("To connect, disconnect, or refresh Harness, click the server icon in the connection bar on the left; per-connection settings are in its popover.")}
          </div>
        </div>
      ) : null}

      <div className="field">
        <div data-guide="add" className="field-label">{t("Add server")}</div>
        <div className="segmented">
          <button className={mode === "alias" ? "active" : ""} onClick={() => setMode("alias")} disabled={submitting}>
            {t("SSH config alias")}
          </button>
          <button className={mode === "manual" ? "active" : ""} onClick={() => setMode("manual")} disabled={submitting}>
            {t("Manual connection")}
          </button>
        </div>
      </div>

      {mode === "alias" ? (
        <div className="field">
          <label className="field-label" htmlFor="server-alias">
            {t("SSH alias")}
          </label>
          {sshAliases.length > 0 ? (
            <Dropdown
              id="server-alias"
              className="select"
              value={alias}
              onChange={setAlias}
              disabled={submitting}
              ariaLabel={t("SSH alias")}
              options={sshAliases.map((item) => ({
                value: item.alias,
                label: `${item.alias}${item.hostname ? ` → ${item.hostname}` : ""}${
                  item.user ? ` (${item.user})` : ""
                }`,
              }))}
            />
          ) : (
            <div className="hint-box">
              {t("No Host aliases are available in ~/.ssh/config. Switch to Manual connection, or set up SSH in a terminal first.")}
            </div>
          )}
          <div className="field-hint">
            {t("Uses the local OpenSSH configuration, keys, and known_hosts.")}
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <label className="field-label" htmlFor="server-host">
              {t("Server address")}
            </label>
            <input
              id="server-host"
              className="input mono"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder={t("e.g. 125.40.95.125 or server.example.com")}
              disabled={submitting}
              autoFocus
            />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="server-user">
                {t("Username")}{" "}
                <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
                  {t("(Optional)")}
                </span>
              </label>
              <input
                id="server-user"
                className="input mono"
                value={user}
                onChange={(event) => setUser(event.target.value)}
                placeholder={t("Defaults to the SSH config / current user")}
                disabled={submitting}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="server-port">
                {t("Port")}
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
              {t("Private key file")}{" "}
              <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
                {t("(Optional)")}
              </span>
            </label>
            <input
              id="server-key"
              className="input mono"
              value={identityFile}
              onChange={(event) => setIdentityFile(event.target.value)}
              placeholder={t("Leave empty to use the default SSH key, e.g. ~/.ssh/id_ed25519")}
              disabled={submitting}
            />
            <div className="field-hint">
              <KeyRound size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
              {t("Add the public key to ~/.ssh/authorized_keys on the server first; passwordless authentication (BatchMode) is required.")}
            </div>
          </div>
        </>
      )}

      <div className="field">
        <label className="field-label" htmlFor="server-name">
          {t("Display name")}{" "}
          <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
            {t("(Optional)")}
          </span>
        </label>
        <input
          id="server-name"
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t("e.g. My server")}
          disabled={submitting}
        />
      </div>

      {error ? <ErrorBanner error={error} /> : null}

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button className="btn primary" onClick={() => void connectNew()} disabled={!canSubmit}>
          {submitting ? <Spinner size={13} /> : <Server size={13} />}
          {t("Save and connect")}
        </button>
      </div>
    </>
  );
}
