import { useEffect, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { PeerContribution, PeerForm, PeerInput } from "../lib/types";
import { t } from "../lib/i18n";
import { Modal, Spinner } from "./ui";

export function PeerFields({ api, input, status, onDone, onBusy }: {
  api: AcpRemoteBridge; input: PeerInput; status?: boolean;
  onDone: (id?: string) => void; onBusy?: (busy: boolean) => void;
}) {
  const [form, setForm] = useState<PeerForm>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const active = useRef(false);
  const request = JSON.stringify(input);
  useEffect(() => {
    let cancelled = false;
    active.current = true;
    setForm(undefined);
    setError("");
    api.sharedContribution(JSON.parse(request)).then(result => {
      if (cancelled) return;
      if (!result.ok || !result.form) return setError(result.error || t("Operation failed"));
      setForm(result.form);
      setValues(Object.fromEntries(result.form.fields.map(f => [f.name, f.options?.[0]?.value ?? ""])));
    }).catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; active.current = false; };
  }, [api, request, attempt]);

  async function submit() {
    if (busy || !form) return;
    setBusy(true);
    setError("");
    onBusy?.(true);
    try {
      const result = await api.sharedContribution({ ...input, revision: form.revision, values });
      if (!active.current) return;
      if (!result.ok || (input.workspaceId && !result.conversationId)) setError(result.error || t("Operation failed"));
      else onDone(result.conversationId);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }
  if (!form) {
    if (error) {
      return (
        <div role="alert" className="banner error">
          <span style={{ flex: 1, minWidth: 0 }}>{error}</span>
          <button type="button" className="btn sm" onClick={() => retry(n => n + 1)}>
            {t("Refresh")}
          </button>
        </div>
      );
    }
    return (
      <div className="settings-loading" role="status">
        <Spinner />
        <span>{t("Loading…")}</span>
      </div>
    );
  }
  const missingRequired = form.fields.some(f => f.required && !values[f.name]?.trim());
  return <>
    {form.description && <div className="field-hint">{form.description}</div>}
    {error && <div role="alert" className="banner error">{error}</div>}
    {!status && form.fields.map(f => <label key={f.name} className="field">
      <span className="field-label">{f.label}</span>
      {f.options
        ? <select className="input" disabled={busy} value={values[f.name]} aria-required={f.required || undefined}
            onChange={e => { setValues({ ...values, [f.name]: e.target.value }); setError(""); }}>
            {f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        : <input className="input" disabled={busy} maxLength={512} value={values[f.name]} aria-required={f.required || undefined}
            onChange={e => { setValues({ ...values, [f.name]: e.target.value }); setError(""); }} />}
    </label>)}
    {!status && <button type="button" className="btn primary" disabled={busy || missingRequired}
      data-tooltip={missingRequired ? t("Fill in the required fields") : undefined}
      aria-busy={busy || undefined}
      onClick={() => void submit()}>{busy && <Spinner />}{input.workspaceId ? t("Create and open") : t("Confirm")}</button>}
  </>;
}

export function PeerActions({ api, actions, peerId, conversationId, messageId }: {
  api: AcpRemoteBridge; actions: PeerContribution[]; peerId: string; conversationId: string; messageId?: string;
}) {
  const [key, select] = useState("");
  const action = actions.find(a => a.key === key);
  const [busy, setBusy] = useState(false);
  if (!actions.length) return null;
  return <div style={{ display: "flex", gap: 4, flexWrap: "wrap", padding: "4px 12px" }}>
    {actions.map(a => <button type="button" key={a.key} className="btn sm" aria-haspopup="dialog" onClick={() => select(a.key)}>{a.title}</button>)}
    {action && <Modal title={action.title} onClose={() => { if (!busy) select(""); }}>
      <PeerFields key={key} api={api} input={{ peerId, key, conversationId: conversationId.slice(("peer:" + peerId + ":").length), messageId }}
        status={action.placement === "status"} onBusy={setBusy} onDone={() => select("")} />
    </Modal>}
  </div>;
}
