import { Laptop, Plus, Smartphone, ArrowRight, Link2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { peerWorkspaceDraftKey, type PendingConversation } from "../lib/new-conversation";
import type { PeerInfo, SharedConversation } from "../lib/types";
import { t } from "../lib/i18n";
import { PeerFields } from "./PeerActions";
import { Modal, Spinner } from "./ui";

export function AndroidHome({ peers, onConnect, onNew }: {
  peers: PeerInfo[];
  onConnect: () => void;
  onNew: () => void;
}) {
  const online = peers.find(p => p.outgoing.online);
  const syncing = peers.some(p => p.outgoing.syncing);
  return (
    <div className="phone-home">
      <section>
        <div className="phone-devices" aria-hidden="true">
          <Laptop size={32} /><Link2 size={18} /><Smartphone size={27} />
        </div>
        <h1>{online ? online.name : t("Continue on your phone")}</h1>
        {online ? (
          <p role="status">{syncing ? t("Syncing…") : t("No conversations shared yet. Open a workspace on the computer first.")}</p>
        ) : (
          <ol>
            <li>{t("On the computer, open Settings → Nearby computer sharing and allow pairing and connections.")}</li>
            <li>{t("Connect both devices to the same gateway, or use the same Wi-Fi.")}</li>
            <li>{t("Select your computer and enter its six-digit code. Paired devices can reconnect directly.")}</li>
          </ol>
        )}
        {peers.some(canCreate) && (
          <button className="btn primary" onClick={onNew}><Plus size={18} />{t("New shared conversation")}</button>
        )}
        <button className={online ? "btn" : "btn primary"} onClick={onConnect}>
          {t("Connect a computer")}<ArrowRight size={18} />
        </button>
      </section>
    </div>
  );
}

function canCreate({outgoing}: PeerInfo) {
  return outgoing.online && outgoing.shareMode === "continue" && outgoing.workspaces.length > 0;
}

type SharedCreateProps = {
  peers: PeerInfo[];
  api: AcpRemoteBridge;
  current?: SharedConversation["shared"];
  onClose: () => void;
  onSelect: (id: string) => void;
  onPrepare?: (draft: PendingConversation) => void;
  onConnect: () => void;
};

export function AndroidNewConversation(props: SharedCreateProps) {
  return <Modal title={t("New shared conversation")} onClose={props.onClose}>
    <SharedCreate {...props} />
  </Modal>;
}

export function SharedCreate({ peers, api, current, onClose, onSelect, onPrepare, onConnect }: SharedCreateProps) {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const available = peers.filter(canCreate);
  const initial = available.find(p => p.id === current?.peerId) ?? available[0];
  const [peerId, setPeerId] = useState<string | undefined>(initial?.id);
  const [workspaceId, setWorkspaceId] = useState<string | undefined>(
    initial?.id === current?.peerId ? current?.workspaceId : initial?.outgoing.workspaces[0]?.id,
  );
  const [harnessId, setHarnessId] = useState("");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const peer = available.find(p => p.id === peerId) ?? (peerId ? undefined : available[0]);
  const workspace = peer?.outgoing.workspaces.find(w => w.id === workspaceId);
  const harnesses = (workspace?.harnesses ?? peer?.outgoing.harnesses ?? [])
    .filter(h => h.available && h.creatable !== false && (h.creatable === true || !/^smartrouter(-|$)/i.test(h.kind)));
  const forms = workspace?.forms ?? [];
  const choices = [
    ...forms.map((f, i) => ({ id: "form:" + f.key, name: f.title + (forms.length > 1 ? " (" + (i + 1) + ")" : "") })),
    ...harnesses,
  ];
  const selected = harnessId || choices[0]?.id;
  const form = forms.find(f => "form:" + f.key === selected);
  const harness = harnesses.find(h => h.id === selected);
  const valid = Boolean(harness);
  function prepare(create: PendingConversation["create"], configure: PendingConversation["configure"], name: string, kind: string) {
    if (!onPrepare || !peer || !workspace) return;
    onPrepare({
      key: peerWorkspaceDraftKey(peer.id, workspace.id),
      title: title.trim() || t("New conversation"),
      workspaceName: workspace.name,
      workspacePath: workspace.path,
      peerId: peer.id,
      workspaceId: workspace.id,
      hostName: peer.name,
      harnessName: name,
      harnessKind: kind,
      configure,
      create,
    });
    onClose();
  }
  const create = async () => {
    if (!peer || !workspace || busy || !harness) return;
    const input = { peerId: peer.id, workspaceId: workspace.id, harnessId: harness.id, title: title.trim() || undefined };
    if (onPrepare) {
      prepare(
        async (initialOptions) => {
          const result = await api.createSharedConversation({ ...input, initialOptions });
          return { ...result, id: result.conversationId };
        },
        api.configureSharedConversation
          ? (selections, change) => api.configureSharedConversation({ ...input, selections, change })
          : undefined,
        harness.name,
        harness.kind,
      );
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await api.createSharedConversation(input);
      if (!active.current) return;
      if (!result.ok || !result.conversationId) return setError(result.error || t("Operation failed"));
      onSelect(result.conversationId);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {available.length === 0 ? (
        <>
          <div>{t("Connect to a computer with a shared workspace set to Continue. Read-only workspaces cannot create conversations.")}</div>
          <button className="btn primary" onClick={onConnect}>{t("Connect a computer")}</button>
        </>
      ) : (
        <>
          {(peers.length > 1 || !peer) && <label className="field">{t("Peer computer")}
            <select className="input" disabled={busy} value={peer?.id ?? ""} onChange={e => {
              setPeerId(e.target.value);
              setWorkspaceId(available.find(p => p.id === e.target.value)?.outgoing.workspaces[0]?.id);
              setHarnessId("");
              setError("");
            }}>
              {!peer && <option value="" disabled>{t("Select a computer")}</option>}
              {available.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>}
          <label className="field">{t("Shared workspace")}
            <select className="input" disabled={!peer || busy} value={workspace?.id ?? ""} onChange={e => { setWorkspaceId(e.target.value); setHarnessId(""); setError(""); }}>
              {!workspace && <option value="" disabled>{t("Select a shared workspace to attach to")}</option>}
              {peer?.outgoing.workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
            <span className="field-hint">{workspace?.path}</span>
          </label>
          {choices.length > 0 && (
            <label className="field">Harness
              <select className="input" disabled={busy} value={selected ?? ""} onChange={e => { setHarnessId(e.target.value); setError(""); }}>
                {!valid && !form && <option disabled value={selected}>{t("Select a Harness")}</option>}
                {choices.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
              </select>
            </label>
          )}
          {peer && workspace && form ? <PeerFields api={api} key={workspace.id + form.key}
            input={{ key: form.key, peerId: peer.id, conversationId: form.conversationId, workspaceId: workspace.id }}
            onBusy={setBusy} onDone={id => { if (id) { onSelect(id); onClose(); } }} />
            : valid ? <>
              <label className="field">{t("Conversation title (optional)")}
                <input className="input" value={title} disabled={busy} onChange={e => setTitle(e.target.value)} />
              </label>
              {error && <div className="banner error" role="alert">{error}</div>}
              <button className="btn primary" disabled={!workspace || busy} onClick={() => void create()}>
                {busy ? <Spinner /> : <Plus size={16} />}{t(onPrepare ? "Open draft" : "Create and open")}
              </button>
          </> : <p role="status">{t("No creation options here. Create the session on the sharing device or update its plugin.")}</p>}
        </>
      )}
    </>
  );
}
