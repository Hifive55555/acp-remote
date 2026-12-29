import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, PluginInfo, PluginMarketEntry } from "../lib/types";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

export function AndroidPlugins({ api, plugins }: { api: AcpRemoteBridge; plugins: PluginInfo[] }) {
  const [market, setMarket] = useState<PluginMarketEntry[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    setError("");
    api.listPluginMarket().then(result => {
      if (!live) return;
      if (result.ok) setMarket(result.plugins || []);
      else setError(result.error || t("Operation failed"));
    }).catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [api, revision]);

  async function run(fn: () => Promise<ActionResult>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      if (result.ok) refresh(n => n + 1);
      else setError(result.error || t("Operation failed"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <p className="field-hint">{t("Shared sessions use plugins on the other device. Only install trusted Android plugins. They run with this app’s permissions.")}</p>
    {plugins.map(p => <section className="field" key={p.id}>
      <strong>{p.name} · {p.version}</strong>
      {p.error && <p role="alert">{p.error}</p>}
      <button className="btn" disabled={busy} onClick={() => void run(() => api.setPluginEnabled(p.id, !p.enabled))}>
        {p.enabled ? t("Disable") : t("Enable")}
      </button>
      <button className="btn" disabled={busy} onClick={() => {
        if (window.confirm(t("Remove {name}?", { name: p.name }))) void run(() => api.removePlugin(p.id, p.version));
      }}>{t("Remove")}</button>
    </section>)}
    {market?.filter(p => !p.installed || p.updateAvailable).map(p => <section className="field" key={p.id}>
      <strong>{p.name} · {p.version}</strong>
      <p className="field-hint">{p.incompatibleReason || p.description}</p>
      <button className="btn primary" disabled={busy || !p.compatible} onClick={() => {
        if (window.confirm(t("Allow {name} to run with this app’s permissions?", { name: p.name }))) {
          void run(() => p.installed ? api.updatePluginFromMarket(p.id) : api.installPluginFromMarket(p.id));
        }
      }}>{p.installed ? t("Update") : t("Install")}</button>
    </section>)}
    {market?.length === 0 && <p>{t("No compatible Android plugins in the catalog yet.")}</p>}
    {error && <p role="alert">{error}</p>}
    {busy || (!market && !error) ? <Spinner /> : <button className="btn" onClick={() => refresh(n => n + 1)}>{t("Refresh")}</button>}
  </>;
}
