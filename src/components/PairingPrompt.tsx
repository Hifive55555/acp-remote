import { useEffect, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { PendingPeerPairing } from "../lib/types";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

type Props = {
  api: AcpRemoteBridge;
  requests: PendingPeerPairing[];
  notify: (message: string, error?: boolean) => void;
};

export function PairingPrompt({ requests, api, notify }: Props) {
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    setHidden(ids => ids.some(id => !requests.some(r => r.pairingId === id))
      ? ids.filter(id => requests.some(r => r.pairingId === id)) : ids);
  }, [requests]);
  const request = requests.find(r => !hidden.includes(r.pairingId));
  return request ? <Prompt key={request.pairingId} request={request} api={api} notify={notify}
    dismiss={() => setHidden(ids => [...ids, request.pairingId])} /> : null;
}

function Prompt({ request, api, notify, dismiss }: Omit<Props, "requests"> & {
  request: PendingPeerPairing;
  dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { pairingId, approved, expiresAt } = request;
  const incoming = request.direction === "incoming";
  const [now, setNow] = useState(Date.now);
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        el.close();
      } else if (event.key === "Tab") event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", onKey, true);
      el.close();
    };
  }, []);

  const act = async (reject = false) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (reject || incoming) {
        const result = await (reject ? api.rejectPeerPairing(pairingId) : api.approvePeerPairing(pairingId));
        if (!result.ok) setError(result.error || t("Operation failed"));
      } else {
        const result = await api.confirmPeerPair({ pairingId, code });
        if (!result.ok) setError(result.error || t("Operation failed"));
        else if (!result.connected) notify(result.connectError || t("Connection failed"), true);
        else notify(t("Connected to {name}", { name: request.peerName }));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} className="pair-prompt" aria-labelledby="pair-title"
      onClose={event => { if (!event.currentTarget.open) dismiss(); }}>
      <h2 id="pair-title">{incoming ? t("Pairing requests") : t("Confirm pairing")}</h2>
      <strong dir="auto">{request.peerName}</strong>
      <div className="field-hint">{request.address} · {t("{seconds}s left", { seconds })}</div>
      {(request.deviceId || request.peerId) && (
        <div className="field-hint mono">{t("Device ID: {id}", { id: request.deviceId || request.peerId })}</div>
      )}
      {incoming ? (
        approved ? <>
          <div className="pairing-code">{request.code}</div>
          <p>{t("Enter this code on the device that requested pairing.")}</p>
        </> : <p>{t("Only allow this request if you started pairing on the other device.")}</p>
      ) : (
        <label className="field">{t("Enter the 6-digit pairing code displayed on the other computer's screen")}
          <input className="input mono" inputMode="numeric" autoComplete="one-time-code"
            aria-label={t("Pairing code")} disabled={busy} value={code}
            onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} />
        </label>
      )}
      {error && <div className="banner error" role="alert">{error}</div>}
      <div className="pair-actions">
        <button className="btn" onClick={dismiss}>{t("Later")}</button>
        <button className="btn" disabled={busy} onClick={() => void act(true)}>{incoming && !approved ? t("Reject") : t("Cancel")}</button>
        {!approved && <button className="btn primary" disabled={!seconds || busy || (!incoming && code.length !== 6)}
          onClick={() => void act()}>{busy && <Spinner />}{incoming ? t("Allow") : t("Confirm pairing")}</button>}
      </div>
    </dialog>
  );
}
