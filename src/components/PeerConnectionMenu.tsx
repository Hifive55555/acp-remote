import {
  AlertTriangle,
  FolderOpen,
  Laptop,
  Plus,
  Settings,
  ShieldCheck,
  Unlink,
  Wifi,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { groupSharedConversations } from "../lib/format";
import { t, useLocale } from "../lib/i18n";
import { sessionInfo } from "../lib/session-info";
import type { ActionResult, PeerInfo, PeerSettings, SharedConversation } from "../lib/types";
import { Dropdown } from "./Dropdown";
import { FloatingConnectionMenu } from "./FloatingConnectionMenu";
import { Spinner } from "./ui";

function peerStatusText(peer: PeerInfo): string {
  const out = peer.outgoing.online;
  const inc = peer.incoming.online;
  if (out && inc) return t("Connected both ways");
  if (out) return t("I access the other computer · Connected");
  if (inc) return t("The other computer accesses me · Connected");
  if (peer.outgoing.syncing) return t("Syncing…");
  if (peer.outgoing.paused) return t("Disconnected · Auto-reconnect paused");
  return t("Not connected");
}

export function PeerConnectionMenu({
  anchor,
  peer,
  peerSettings,
  sharedConversations,
  api,
  onClose,
  onSelect,
  onToast,
  onOpenSharingSettings,
}: {
  /** The peer icon this menu is anchored to. */
  anchor: HTMLElement;
  peer: PeerInfo;
  peerSettings: PeerSettings;
  sharedConversations: SharedConversation[];
  api: AcpRemoteBridge;
  onClose: () => void;
  onSelect: (id: string) => void;
  onToast: (text: string, error?: boolean) => void;
  onOpenSharingSettings: () => void;
}) {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createWorkspace, setCreateWorkspace] = useState("");
  const [createHarness, setCreateHarness] = useState("");
  const [createTitle, setCreateTitle] = useState("");

  const out = peer.outgoing;
  const inc = peer.incoming;
  const locale = useLocale();
  const availableHarnesses = out.harnesses.filter((h) => h.available);
  const groups = useMemo(
    () =>
      groupSharedConversations(
        sharedConversations.filter((conv) => conv.shared.peerId === peer.id),
      ),
    [sharedConversations, peer.id, locale],
  );

  const run = async <T extends ActionResult>(key: string, fn: () => Promise<T>): Promise<T | null> => {
    setBusyKey(key);
    try {
      const result = await fn();
      if (!result.ok) onToast(result.error || t("Operation failed"), true);
      return result;
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const connect = async () => {
    const res = await run(`connect:${peer.id}`, () => api.connectPeer(peer.id));
    if (res?.ok) onToast(t("Connected to {name}", { name: peer.name }));
  };

  const disconnect = async () => {
    const res = await run(`disconnect:${peer.id}`, () => api.disconnectPeer(peer.id));
    if (res?.ok) onToast(t("Disconnected from {name}", { name: peer.name }));
  };

  const disconnectIncoming = async () => {
    const res = await run(`disconnect-in:${peer.id}`, () => api.disconnectIncomingPeer(peer.id));
    if (res?.ok) onToast(t("Disconnected {name} from Local", { name: peer.name }));
  };

  const reconnectIncoming = async () => {
    const res = await run(`reconnect-in:${peer.id}`, () => api.reconnectIncomingPeer(peer.id));
    if (res?.ok) {
      if (res.connected === false) {
        onToast(
          t(
            "Asked {name} to reconnect to Local, but the other computer has not connected back yet",
            { name: peer.name },
          ),
          true,
        );
      } else {
        onToast(t("Reconnected {name} to Local", { name: peer.name }));
      }
    }
  };

  const toggleApprove = async () => {
    const next = inc.approve === "peer" ? "owner" : "peer";
    const res = await run(`approve:${peer.id}`, () => api.setPeerApprove(peer.id, next));
    if (res?.ok) {
      onToast(
        next === "peer"
          ? t("Allowed {name} to confirm tool approvals when accessing Local", {
              name: peer.name,
            })
          : t("Tool approvals for {name}'s access to Local are now confirmed by Local", {
              name: peer.name,
            }),
      );
    }
  };

  const unpair = async () => {
    if (
      !window.confirm(
        t("Unpair from “{name}”? Open shared conversations will stop working.", {
          name: peer.name,
        }),
      )
    ) {
      return;
    }
    const res = await run(`unpair:${peer.id}`, () => api.unpairPeer(peer.id));
    if (res?.ok) {
      onToast(t("Unpaired from {name}", { name: peer.name }));
      onClose();
    }
  };

  const toggleCreate = () => {
    if (createOpen) {
      setCreateOpen(false);
      return;
    }
    if (!out.online) {
      onToast(
        t("Not connected to the other computer. Reconnect before creating a shared conversation."),
        true,
      );
      return;
    }
    setCreateOpen(true);
    setCreateWorkspace(out.workspaces[0]?.id || "");
    setCreateHarness(availableHarnesses[0]?.id || "");
    setCreateTitle("");
  };

  const createShared = async () => {
    if (!createWorkspace) {
      onToast(t("Select a shared workspace to attach to"), true);
      return;
    }
    const res = await run(`create:${peer.id}`, () =>
      api.createSharedConversation({
        peerId: peer.id,
        workspaceId: createWorkspace,
        harnessId: createHarness || undefined,
        title: createTitle.trim() || undefined,
      }),
    );
    if (res?.ok && res.conversationId) {
      onToast(t("Created a shared conversation on {name}", { name: peer.name }));
      setCreateOpen(false);
      onSelect(res.conversationId);
      onClose();
    }
  };

  const localShareLabel =
    peerSettings.shareMode === "read"
      ? t("Read-only")
      : peerSettings.shareMode === "continue"
        ? t("Continue")
        : t("Not shared");

  return (
    <FloatingConnectionMenu
      anchor={anchor}
      className="conn-menu peer-menu"
      label={t("{name} sharing settings", { name: peer.name })}
    >
      <div className="conn-menu-head">
        <div className="conn-menu-name" data-tooltip={peer.name}>
          {peer.name}
        </div>
        <div className="conn-menu-meta" data-tooltip={peerStatusText(peer)}>
          {peerStatusText(peer)}
        </div>
      </div>

      {/* 共享工作区与会话 ------------------------------------------------- */}
      <div className="peer-menu-section">
        <div className="peer-menu-section-title">{t("Shared workspaces")}</div>
        {groups.length === 0 && out.workspaces.length === 0 ? (
          <div className="peer-menu-note">
            {out.online
              ? out.shareMode === "off"
                ? t("The other computer isn't sharing any workspaces.")
                : t("The other computer isn't sharing any workspaces yet.")
              : t("Connect to the other computer to load its shared workspaces.")}
          </div>
        ) : groups.length === 0 ? (
          out.workspaces.map((workspace) => (
            <div key={workspace.id} className="peer-menu-ws">
              <span className="peer-menu-ws-name" data-tooltip={workspace.path}>
                {workspace.name}
              </span>
              <span className={`ws-badge ${out.shareMode === "read" ? "readonly" : "continue"}`}>
                {out.shareMode === "read" ? t("Read-only") : t("Continue")}
              </span>
            </div>
          ))
        ) : (
          groups.map((group) => (
            <div key={group.key} className="peer-menu-group">
              <div className="peer-menu-ws" data-tooltip={group.workspacePath}>
                <span className="peer-menu-ws-name">{group.workspaceName}</span>
                <span className={`ws-badge ${group.mode === "read" ? "readonly" : "continue"}`}>
                  {group.mode === "read" ? t("Read-only") : t("Continue")}
                </span>
                {!group.online ? <span className="ws-badge offline">{t("Offline")}</span> : null}
              </div>
              {group.conversations.map((conv) => {
                const info = sessionInfo(conv);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    role="menuitem"
                    className="conn-menu-item peer-menu-conv"
                    data-tooltip={conv.title}
                    onClick={() => {
                      onSelect(conv.id);
                      onClose();
                    }}
                  >
                    <FolderOpen size={12} />
                    <span className="peer-menu-conv-text">
                      <span className="peer-menu-conv-title">{conv.title}</span>
                      {info.summary ? (
                        <span className="peer-menu-conv-meta" data-tooltip={info.detail || undefined}>
                          {info.summary}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
        {out.online && (api.platform !== "android" || out.shareMode === "continue") ? (
          <button
            type="button"
            role="menuitem"
            className="conn-menu-item"
            disabled={busyKey !== null}
            onClick={toggleCreate}
          >
            <Plus size={12} />
            {t("New shared conversation")}
          </button>
        ) : null}
        {createOpen ? (
          <div className="peer-menu-create">
            {out.workspaces.length === 0 ? (
              <div className="peer-menu-note">
                {t(
                  "The other computer has no shared workspaces, so a shared conversation cannot be created.",
                )}
              </div>
            ) : (
              <>
                <div className="field">
                  <div className="field-label">{t("Shared workspace")}</div>
                  <Dropdown
                    className="select"
                    value={createWorkspace}
                    onChange={setCreateWorkspace}
                    disabled={busyKey !== null}
                    ariaLabel={t("Shared workspace")}
                    options={out.workspaces.map((workspace) => ({
                      value: workspace.id,
                      label: workspace.name,
                    }))}
                  />
                </div>
                {availableHarnesses.length > 0 ? (
                  <div className="field">
                    <div className="field-label">Harness</div>
                    <Dropdown
                      className="select"
                      value={createHarness}
                      onChange={setCreateHarness}
                      disabled={busyKey !== null}
                      ariaLabel="Harness"
                      options={availableHarnesses.map((harness) => ({
                        value: harness.id,
                        label: harness.name,
                      }))}
                    />
                  </div>
                ) : null}
                <div className="field">
                  <div className="field-label">{t("Conversation title (optional)")}</div>
                  <input
                    className="input"
                    value={createTitle}
                    onChange={(event) => setCreateTitle(event.target.value)}
                    placeholder={t("Defaults to the workspace name")}
                    disabled={busyKey !== null}
                  />
                </div>
                <div className="peer-menu-create-actions">
                  <button className="btn sm" disabled={busyKey !== null} onClick={() => setCreateOpen(false)}>
                    {t("Cancel")}
                  </button>
                  <button
                    className="btn sm primary"
                    disabled={busyKey !== null || !createWorkspace}
                    onClick={() => void createShared()}
                  >
                    {busyKey === `create:${peer.id}` ? <Spinner size={12} /> : <Plus size={12} />}
                    {t("Create and open")}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>

      {/* 连接方向 ----------------------------------------------------------- */}
      <div className="peer-menu-section">
        <div className="peer-menu-section-title">{t("Connection direction")}</div>
        <div className={`peer-dir-row ${out.online ? "online" : ""}`}>
          <div className="peer-dir-info">
            <div className="peer-dir-name">
              <Laptop size={12} />
              {t("I access the other computer")}
              <span className={`ws-badge ${out.online ? "paired" : out.paused ? "pending" : "offline"}`}>
                {out.syncing
                  ? t("Syncing")
                  : out.online
                    ? t("Online")
                    : out.paused
                      ? t("Disconnected")
                      : t("Offline")}
              </span>
            </div>
            <div className="peer-dir-sub">
              {out.online
                ? t("{address} · The other computer's sharing mode: {mode} · {approval}", {
                    address: `${out.address}${out.port ? `:${out.port}` : ""}`,
                    mode:
                      out.shareMode === "read"
                        ? t("Read-only")
                        : out.shareMode === "continue"
                          ? t("Continue")
                          : t("Off"),
                    approval:
                      out.approve === "peer"
                        ? t("Local can approve tool calls for the other computer")
                        : t("Approvals are confirmed by the other computer"),
                  })
                : out.error || t("Local is not connected to the other computer")}
            </div>
            {out.error ? (
              <div className="peer-hint error">
                <AlertTriangle size={11} />
                <span>{out.error}</span>
              </div>
            ) : null}
          </div>
          <div className="peer-dir-actions">
            {out.online ? (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void disconnect()}
              >
                {busyKey === `disconnect:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                {t("Disconnect")}
              </button>
            ) : (
              <button
                className="btn sm primary"
                disabled={busyKey !== null}
                onClick={() => void connect()}
              >
                {busyKey === `connect:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                {t("Connect")}
              </button>
            )}
          </div>
        </div>
        <div className={`peer-dir-row ${inc.online ? "online" : ""}`}>
          <div className="peer-dir-info">
            <div className="peer-dir-name">
              <ShieldCheck size={12} />
              {t("The other computer accesses me")}
              <span className={`ws-badge ${inc.online ? "paired" : "offline"}`}>
                {inc.online ? t("Online") : t("Offline")}
              </span>
            </div>
            <div className="peer-dir-sub">
              {inc.online
                ? t("Source {source} · Local shares {mode}", {
                    source: inc.address || t("LAN"),
                    mode: localShareLabel,
                  })
                : t("The other computer has not connected to Local yet")}
            </div>
          </div>
          <div className="peer-dir-actions">
            <button
              className="btn sm"
              disabled={busyKey !== null}
              data-tooltip={t(
                "Control whether the other computer can confirm tool approvals when it accesses Local",
              )}
              onClick={() => void toggleApprove()}
            >
              {busyKey === `approve:${peer.id}` ? <Spinner size={12} /> : <ShieldCheck size={12} />}
              {inc.approve === "peer" ? t("The other computer can approve") : t("I approve")}
            </button>
            {inc.online ? (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void disconnectIncoming()}
              >
                {busyKey === `disconnect-in:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
                {t("Disconnect")}
              </button>
            ) : (
              <button
                className="btn sm"
                disabled={busyKey !== null}
                onClick={() => void reconnectIncoming()}
              >
                {busyKey === `reconnect-in:${peer.id}` ? <Spinner size={12} /> : <Wifi size={12} />}
                {t("Reconnect")}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="peer-menu-footer">
        <button
          type="button"
          role="menuitem"
          className="conn-menu-item"
          onClick={() => {
            onClose();
            onOpenSharingSettings();
          }}
        >
          <Settings size={12} />
          {t("Local sharing settings…")}
        </button>
        <button
          type="button"
          role="menuitem"
          className="conn-menu-item danger"
          disabled={busyKey !== null}
          onClick={() => void unpair()}
        >
          {busyKey === `unpair:${peer.id}` ? <Spinner size={12} /> : <Unlink size={12} />}
          {t("Unpair")}
        </button>
      </div>
    </FloatingConnectionMenu>
  );
}
