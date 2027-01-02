import { FolderOpen, Puzzle, RefreshCw, Server, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type {
  Connection,
  CreateConversationOptions,
  HarnessInstance,
  PluginInfo,
} from "../lib/types";
import { baseName, harnessTone } from "../lib/format";
import { Modal, Spinner } from "./ui";
import { ErrorBanner, isHarnessCredentialError } from "./ErrorBanner";
import { Dropdown } from "./Dropdown";
import { PluginPanelView } from "./PluginPanelView";
import {
  PluginConversationFormBody,
  usePluginConversationForm,
} from "./PluginConversationForm";
import { t } from "../lib/i18n";
import { connectionDisplayName } from "../lib/profiles";

const MOUNT_UNSUPPORTED_REASON =
  "This environment cannot share Computer A's workspace with the Server (the Windows client or the Server lacks mount support)";
const MOUNT_UNSUPPORTED_HINT =
  "This environment cannot share Computer A's workspace with the Server (the Windows client or the Server lacks mount support). Choose the “A-only environment” or put the workspace on Server B.";

function mountUnsupportedFor(connection: Connection | null, local: boolean): boolean {
  if (!connection) return false;
  const capabilitiesAbsent =
    connection.info?.capabilities == null && connection.clientCapabilities == null;
  const supported =
    local ||
    capabilitiesAbsent ||
    (connection.clientCapabilities?.mount !== false && connection.info?.capabilities?.mount !== false);
  return !supported;
}

function initialModel(connection: Connection | null, harnessId: string): { filesSide: "A" | "B"; envAllow: "A" | "B" | "AB" } {
  const local = Boolean(connection?.local);
  const mountUnsupported = mountUnsupportedFor(connection, local);
  const supportsOnlyA = Boolean(
    (connection?.info?.harnesses || []).find((h) => h.id === harnessId)?.supportsOnlyA,
  );
  if (connection && !local && mountUnsupported) {
    if (supportsOnlyA) return { filesSide: "A", envAllow: "A" };
    return { filesSide: "B", envAllow: "B" };
  }
  return { filesSide: "A", envAllow: "AB" };
}

function firstHarnessId(connection: Connection | null, preferred?: string | null): string {
  const harnesses = (connection?.info?.harnesses || []).filter((h) => h.creatable !== false);
  if (preferred && harnesses.some((h) => h.id === preferred && h.available)) return preferred;
  return harnesses.find((h) => h.available)?.id || "";
}

type ConversationSource = {
  id: string;
  title: string;
  description: string;
  pluginId: string;
  panelId: string;
  form: boolean;
};

export function NewConversationModal({
  open,
  connections,
  activeProfileId,
  lastHostProfileId,
  preselectProfileId,
  preselectHarnessId,
  preselectWorkspace,
  preselectPrompt,
  plugins,
  api,
  onClose,
  onPrepare,
  onPickDirectory,
  onCreated,
  onOpenHarnessSettings,
  onOpenPluginMarket,
}: {
  open: boolean;
  connections: Connection[];
  activeProfileId?: string | null;
  lastHostProfileId?: string | null;
  preselectProfileId?: string | null;
  preselectHarnessId?: string | null;
  preselectWorkspace?: { path: string; filesSide?: "A" | "B" } | null;
  preselectPrompt?: string | null;
  plugins: PluginInfo[];
  api: AcpRemoteBridge;
  onClose: () => void;
  onPrepare: (opts: CreateConversationOptions, initialDraft?: string) => void;
  onPickDirectory: () => Promise<string | null>;
  onCreated: (id: string) => void;
  onOpenHarnessSettings?: (pluginId?: string) => void;
  onOpenPluginMarket?: () => void;
}) {
  const onlineConnections = connections.filter((item) => item.status === "online" && item.profileId);
  const pluginSources: ConversationSource[] = [];
  for (const plugin of plugins || []) {
    if (plugin.status !== "active") continue;
    for (const panel of plugin.panels || []) {
      if (!panel.newConversation) continue;
      pluginSources.push({
        id: `plugin:${plugin.id}:${panel.id}`,
        title: panel.title || plugin.name,
        description: panel.description || "",
        pluginId: plugin.id,
        panelId: panel.id,
        form: panel.form === true,
      });
    }
  }
  const [sourceId, setSourceId] = useState<string>("host");
  const [profileId, setProfileId] = useState<string>("");
  const [harnessId, setHarnessId] = useState<string>("");
  const [workspace, setWorkspace] = useState("");
  const [remoteWorkspace, setRemoteWorkspace] = useState("");
  const [filesSide, setFilesSide] = useState<"A" | "B">("A");
  const [envAllow, setEnvAllow] = useState<"A" | "B" | "AB">("AB");
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const creating = false;

  const connection =
    onlineConnections.find((item) => item.profileId === profileId) ||
    onlineConnections.find((item) => item.profileId === activeProfileId) ||
    onlineConnections[0] ||
    null;
  const harnesses = (connection?.info?.harnesses || []).filter((h) => h.creatable !== false);
  const local = Boolean(connection?.local);
  const selectedHarness = harnesses.find((h) => h.id === harnessId);
  const supportsOnlyA = Boolean(selectedHarness?.supportsOnlyA);
  const mountUnsupported = mountUnsupportedFor(connection, local);
  const pluginSource = pluginSources.find((item) => item.id === sourceId) || null;
  const pluginForm = usePluginConversationForm({
    active: open && pluginSource?.form === true,
    pluginId: pluginSource?.pluginId || "",
    sourceId: pluginSource?.panelId || "",
    api,
    onCreated,
    onClose,
  });
  const busy = creating || pluginForm.submitting;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTitle("");
    setRemoteWorkspace("");
    const firstPluginSource = pluginSources[0]?.id || "";
    const preferredProfileId =
      preselectProfileId && onlineConnections.some((item) => item.profileId === preselectProfileId)
        ? preselectProfileId
        : lastHostProfileId && onlineConnections.some((item) => item.profileId === lastHostProfileId)
          ? lastHostProfileId
        : activeProfileId && onlineConnections.some((item) => item.profileId === activeProfileId)
          ? activeProfileId
          : onlineConnections[0]?.profileId || "";
    setProfileId(preferredProfileId);
    setSourceId(preferredProfileId ? "host" : firstPluginSource || "host");
    const target = onlineConnections.find((item) => item.profileId === preferredProfileId) || null;
    const nextHarnessId = firstHarnessId(target, preselectHarnessId);
    setHarnessId(nextHarnessId);
    const model = initialModel(target, nextHarnessId);
    const presetPath = preselectWorkspace?.path.trim() || "";
    const presetRemote = Boolean(
      presetPath &&
        preselectWorkspace?.filesSide === "B" &&
        target &&
        !target.local,
    );
    setFilesSide(presetRemote ? "B" : model.filesSide);
    setEnvAllow(presetRemote ? "B" : model.envAllow);
    const saved = localStorage.getItem("acp-remote-last-workspace") || "";
    setWorkspace(presetPath && !presetRemote ? presetPath : saved);
    setRemoteWorkspace(presetRemote ? presetPath : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lastHostProfileId, preselectProfileId, preselectHarnessId, preselectWorkspace]);

  if (!open) return null;

  const selectHost = (nextProfileId: string) => {
    setProfileId(nextProfileId);
    void api.rememberHostProfile(nextProfileId).catch(() => {});
    setError(null);
    setRemoteWorkspace("");
    const target = onlineConnections.find((item) => item.profileId === nextProfileId) || null;
    const nextHarnessId =
      target?.info?.harnesses.some((h) => h.id === harnessId && h.available)
        ? harnessId
        : firstHarnessId(target);
    setHarnessId(nextHarnessId);
    const model = initialModel(target, nextHarnessId);
    setFilesSide(model.filesSide);
    setEnvAllow(model.envAllow);
  };

  const selectHarness = (harness: HarnessInstance) => {
    setHarnessId(harness.id);
    if (local) return;
    if (mountUnsupported) {
      if (filesSide === "A") {
        if (harness.supportsOnlyA) {
          setEnvAllow("A");
        } else {
          setFilesSide("B");
          setEnvAllow("B");
        }
      }
      return;
    }
    if (!harness.supportsOnlyA && envAllow === "A") setEnvAllow("AB");
  };

  const pick = async () => {
    const dir = await onPickDirectory();
    if (dir) {
      setWorkspace(dir);
      localStorage.setItem("acp-remote-last-workspace", dir);
    }
  };

  const canCreate = Boolean(connection && harnessId && ((!local && filesSide === "B") || workspace.trim()));
  const createBlockedReason = canCreate
    ? undefined
    : !connection
      ? "host"
      : !harnessId
        ? "harness"
        : "workspace";

  const refreshHost = async () => {
    if (!connection?.profileId || refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const result = await api.refreshHarnesses(connection.profileId);
      if (!result.ok) setError(result.error || t("Refresh failed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const submit = () => {
    if (!connection || !canCreate) return;
    if (!local && filesSide === "B" && remoteWorkspace.trim() && !remoteWorkspace.trim().startsWith("/")) {
      setError(t("Workspace path on server B must be absolute (starting with /)"));
      return;
    }
    onPrepare(
      local
          ? {
              harnessId,
              profileId: connection.profileId || undefined,
              localWorkspace: workspace.trim(),
              filesSide: "A",
              envAllow: "A",
              title: title.trim() || undefined,
            }
          : {
              harnessId,
              profileId: connection.profileId || undefined,
              localWorkspace: filesSide === "A" ? workspace.trim() : undefined,
              remoteWorkspace: filesSide === "B" ? remoteWorkspace.trim() || undefined : undefined,
              filesSide,
              envAllow,
              title: title.trim() || undefined,
            },
      preselectPrompt?.trim() ? preselectPrompt : undefined,
    );
    if (local || filesSide === "A") localStorage.setItem("acp-remote-last-workspace", workspace.trim());
    onClose();
  };

  const hostLabel = (item: Connection) => {
    const base = item.local
      ? connectionDisplayName(item, null, t("Local (localhost)"))
      : item.label || item.profileId || t("Server");
    const host = item.info?.hostname && !item.local && !base.includes(item.info.hostname) ? ` · ${item.info.hostname}` : "";
    return `${base}${host}`;
  };

  return (
    <Modal
      title={t("New Conversation")}
      subtitle={
        sourceId !== "host" && pluginSource
          ? (pluginSource.form && pluginForm.view?.description) || pluginSource.description
          : connection
            ? local
              ? t(
                  "Local (localhost): Harness and your workspace run on the same computer, so files and environment are unified",
                )
              : t(
                  "Harness runs on {server}; choose where the workspace files live and which computer Harness may run commands on",
                  {
                    server: connection.info?.hostname || connection.label || t("Server"),
                  },
                )
            : t("No connected Hosts")
      }
      onClose={busy ? () => {} : onClose}
      wide
      footer={
        sourceId === "host" ? (
          <>
            <button className="btn" onClick={onClose} disabled={busy}>
              {t("Cancel")}
            </button>
            <button
              className="btn primary"
              data-guide="create"
              data-blocked-reason={createBlockedReason}
              onClick={submit}
              disabled={!canCreate || busy}
            >
              <Sparkles size={13} />
              {t("Open draft")}
            </button>
          </>
        ) : pluginSource?.form ? (
          <>
            <button className="btn" onClick={onClose} disabled={busy}>
              {t("Cancel")}
            </button>
            <button
              className="btn primary"
              onClick={() => void pluginForm.submit()}
              disabled={!pluginForm.canSubmit || busy}
              data-tooltip={pluginForm.submitDisabledReason || undefined}
            >
              {pluginForm.submitting ? <Spinner size={13} /> : <Sparkles size={13} />}
              {pluginForm.submitting ? t("Creating…") : pluginForm.submitLabel}
            </button>
          </>
        ) : (
          <button className="btn" onClick={onClose} disabled={busy}>
            {t("Close")}
          </button>
        )
      }
    >
      {pluginSources.length ? (
        <div className="field">
          <div className="field-label">{t("Create via")}</div>
          <div
            className="segmented"
            role="group"
            aria-label={t("Create via")}
            style={{ gridTemplateColumns: `repeat(${1 + pluginSources.length}, 1fr)` }}
          >
            <button
              type="button"
              className={sourceId === "host" ? "active" : ""}
              disabled={busy}
              onClick={() => {
                setSourceId("host");
                setError(null);
              }}
            >
              {t("Host Session")}
            </button>
            {pluginSources.map((source) => (
              <button
                type="button"
                key={source.id}
                className={sourceId === source.id ? "active" : ""}
                disabled={busy}
                onClick={() => {
                  setSourceId(source.id);
                  setError(null);
                }}
              >
                {source.title}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {sourceId === "host" ? (
        connection ? (
          <>
      <div className="field">
        <div data-guide="host" className="field-label">{t("Host (Server running Harness)")}</div>
        <Dropdown
          className="select"
          value={connection.profileId || ""}
          onChange={selectHost}
          disabled={creating}
          ariaLabel={t("Host (Server running Harness)")}
          options={onlineConnections.map((item) => ({
            value: item.profileId!,
            label: hostLabel(item),
          }))}
        />
        <div className="field-hint">
          {t(
            "Only connected Hosts are listed. The Conversation is tied to this Host; to use another Server, click the Server icon in the left connection bar or connect it in “Settings → Servers”.",
          )}
        </div>
      </div>

      <div className="field">
        <div data-guide="harness" className="field-label">{t("Harness Instance")}</div>
        <div className="harness-pick">
          {harnesses.map((harness) => (
            <button
              key={harness.id}
              type="button"
              className={`harness-option ${harnessId === harness.id ? "selected" : ""}`}
              disabled={!harness.available || creating}
              onClick={() => selectHarness(harness)}
            >
              <span className={`harness-bar ${harnessTone(harness.kind)}`} />
              <span className="harness-info">
                <span className="harness-name">{harness.name}</span>
                <span className="harness-desc">
                  {harness.available
                    ? harness.version || t("Installed")
                    : harness.error || t("Not installed")}
                </span>
              </span>
              <span className="harness-side">
                <span className="radio-dot" />
              </span>
            </button>
          ))}
          {harnesses.length === 0 ? (
            <div className="hint-box">
              <Server size={13} style={{ verticalAlign: "-2px", marginRight: 5 }} />
              {local
                ? t("No Harness instances were found on this computer.")
                : t("No Harness instances were found on the Server.")}
              <div className="plugin-local-actions" style={{ marginTop: 8 }}>
                {onOpenPluginMarket ? (
                  <button
                    type="button"
                    className="btn sm primary"
                    data-guide="open-plugin-market"
                    onClick={onOpenPluginMarket}
                  >
                    <Puzzle size={12} />
                    {t("Install Harness plugin")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => void refreshHost()}
                  disabled={!connection?.profileId || refreshing}
                  aria-busy={refreshing || undefined}
                >
                  {refreshing ? <Spinner size={12} /> : <RefreshCw size={12} />}
                  {t("Refresh")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {local ? (
        <div className="field">
          <div className="hint-box">
            {t(
              "Local service: workspace files, the Harness process, and Harness commands all run on this computer; no SSH, SSHFS, or bridge is required.",
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <div className="field-label">{t("Where workspace files are stored")}</div>
            <div className="segmented">
              <button
                type="button"
                className={filesSide === "A" ? "active" : ""}
                disabled={creating || (mountUnsupported && !supportsOnlyA)}
                data-tooltip={
                  mountUnsupported && !supportsOnlyA
                    ? t("{reason}, put the workspace on Server B.", {
                        reason: t(MOUNT_UNSUPPORTED_REASON),
                      })
                    : undefined
                }
                onClick={() => {
                  setFilesSide("A");
                  if (mountUnsupported) setEnvAllow("A");
                }}
              >
                {t("Computer A")}
              </button>
              <button
                type="button"
                className={filesSide === "B" ? "active" : ""}
                disabled={creating}
                onClick={() => {
                  setFilesSide("B");
                  setEnvAllow("B");
                }}
              >
                {t("Server B")}
              </button>
            </div>
          </div>

          <div className="field">
            <div className="field-label">{t("Which computer Harness may run commands on")}</div>
            <div className="segmented three">
              <button
                type="button"
                className={envAllow === "A" ? "active" : ""}
                disabled={creating || filesSide === "B" || !supportsOnlyA}
                data-tooltip={
                  !supportsOnlyA
                    ? t("This Harness cannot hide Server B's native tools")
                    : undefined
                }
                onClick={() => {
                  setFilesSide("A");
                  setEnvAllow("A");
                }}
              >
                {t("A only")}
              </button>
              <button
                type="button"
                className={envAllow === "B" ? "active" : ""}
                disabled={creating || (mountUnsupported && filesSide === "A")}
                data-tooltip={
                  mountUnsupported && filesSide === "A"
                    ? t(MOUNT_UNSUPPORTED_REASON)
                    : undefined
                }
                onClick={() => setEnvAllow("B")}
              >
                {t("B only")}
              </button>
              <button
                type="button"
                className={envAllow === "AB" ? "active" : ""}
                disabled={creating || filesSide === "B" || mountUnsupported}
                data-tooltip={mountUnsupported ? t(MOUNT_UNSUPPORTED_REASON) : undefined}
                onClick={() => setEnvAllow("AB")}
              >
                {t("A and B")}
              </button>
            </div>
            <div className="field-hint">
              {mountUnsupported ? (
                <div style={{ color: "var(--warn)", marginBottom: 4 }}>
                  {t(MOUNT_UNSUPPORTED_HINT)}
                </div>
              ) : null}
              {filesSide === "A" && envAllow === "A"
                ? t(
                    "Only tools on Computer A are available (Server B's native tools are hidden). Files and commands stay on A.",
                  )
                : filesSide === "A" && envAllow === "B"
                  ? t(
                      "Commands run only on Server B. Server B mounts Computer A's workspace via SSHFS (over a reverse tunnel through the existing SSH connection), so both sides see the same files without syncing. Computer A must run sshd and Server B must have sshfs installed.",
                    )
                  : filesSide === "A"
                    ? t(
                        "Shared environment: Harness can use the remote host's native tools and the acp_remote tools to run commands and read/write files on the local computer. The remote host mounts the local workspace via SSHFS, so both sides see the same files without syncing.",
                      )
                    : t(
                        "Workspace files live directly on Server B and commands run on B; nothing is synced back locally, and Computer A's tools are unavailable.",
                      )}
              {envAllow === "A" && !supportsOnlyA
                ? t("(The current Harness does not support the A-only environment)")
                : ""}
            </div>
          </div>
        </>
      )}

      <div className="field">
        <div data-guide="directory" className="field-label">
          {local
            ? t("Workspace Directory")
            : filesSide === "A"
              ? t("Local Workspace")
              : t("Workspace path on Server B")}
        </div>
        {local || filesSide === "A" ? (
          <>
            {workspace ? (
              <div className="workspace-box filled">
                <span className="workspace-icon">
                  <FolderOpen size={15} />
                </span>
                <div className="workspace-info">
                  <div className="workspace-title">{baseName(workspace)}</div>
                  <div className="workspace-path" data-tooltip={workspace}>
                    {workspace}
                  </div>
                </div>
                <button className="btn sm" onClick={() => void pick()} disabled={creating}>
                  {t("Change")}
                </button>
              </div>
            ) : (
              <div className="workspace-box">
                <span className="workspace-icon">
                  <FolderOpen size={15} />
                </span>
                <div className="workspace-info">
                  <div className="workspace-title" style={{ color: "var(--muted-foreground)", fontWeight: 500 }}>
                    {t("No workspace directory selected yet")}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn sm"
                  data-guide="choose-directory"
                  onClick={() => void pick()}
                  disabled={creating}
                >
                  {t("Choose Directory")}
                </button>
              </div>
            )}
            <div className="field-hint">
              {local
                ? t(
                    "Harness runs directly in this directory; there is only one copy of the files — no copying, mounting, or syncing.",
                  )
                : envAllow === "A"
                  ? t("Files stay on Computer A; no syncing is needed.")
                  : t(
                      "Server B mounts this directory at {home}/.acp-remote/workspaces/<conversation id> (SSHFS over a reverse tunnel); files are stored only on your computer. On first use, an SFTP-only public key is appended to ~/.ssh/authorized_keys.",
                      { home: connection.info?.home || "~" },
                    )}
            </div>
          </>
        ) : (
          <>
            <input
              className="input mono"
              aria-label={t("Workspace path on Server B")}
              value={remoteWorkspace}
              onChange={(event) => setRemoteWorkspace(event.target.value)}
              placeholder={t(
                "Leave empty to create {home}/.acp-remote/workspaces/… automatically",
                { home: connection.info?.home || "~" },
              )}
              disabled={creating}
            />
            <div className="field-hint">
              {t(
                "Files are stored only on Server B (by default in {home}/.acp-remote/workspaces/<conversation id>, or an existing absolute path); no local copy is kept.",
                { home: connection.info?.home || "~" },
              )}
            </div>
          </>
        )}
      </div>

      <div className="field">
        <label className="field-label" htmlFor="new-chat-title">
          {t("Conversation Title")}{" "}
          <span style={{ fontWeight: 400, color: "var(--muted-foreground)" }}>
            {t("(Optional)")}
          </span>
        </label>
        <input
          id="new-chat-title"
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={
            (local || filesSide === "A") && workspace
              ? baseName(workspace)
              : t("Defaults to the workspace directory name")
          }
          disabled={creating}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
      </div>

          {error ? (
            <ErrorBanner
              error={error}
              onConfigureCredentials={
                pluginSource?.pluginId && isHarnessCredentialError(error) && onOpenHarnessSettings
                  ? () => onOpenHarnessSettings(pluginSource.pluginId)
                  : undefined
              }
            />
          ) : null}
          </>
        ) : (
          <div className="hint-box">
            {t(
              "No Host is connected. Click the Server icon in the left connection bar, or connect a Server in “Settings → Servers”, then start a new Conversation.",
            )}
          </div>
        )
      ) : pluginSource?.form ? (
        <PluginConversationFormBody
          state={pluginForm}
          onChange={pluginForm.changeValue}
          onReload={pluginForm.reload}
          onPickDirectory={onPickDirectory}
          onPickFile={() => api.pickFile()}
        />
      ) : pluginSource ? (
        <PluginPanelView
          key={pluginSource.id}
          pluginId={pluginSource.pluginId}
          panelId={pluginSource.panelId}
          title={pluginSource.title}
          api={api}
          embedded
          onConversationOpen={(conversationId) => {
            onCreated(conversationId);
            onClose();
          }}
        />
      ) : null}
    </Modal>
  );
}
