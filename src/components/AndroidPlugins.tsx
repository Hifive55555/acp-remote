import { ArrowLeft, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, PluginInfo, PluginMarketEntry } from "../lib/types";
import { t } from "../lib/i18n";
import { PluginPanelView } from "./PluginPanelView";
import { Spinner } from "./ui";

export function AndroidPlugins({
  api,
  plugins,
  selectedPluginId = null,
  onSelectPluginId,
}: {
  api: AcpRemoteBridge;
  plugins: PluginInfo[];
  selectedPluginId?: string | null;
  onSelectPluginId?: (pluginId: string | null) => void;
}) {
  const [market, setMarket] = useState<PluginMarketEntry[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [selectedSettingId, setSelectedSettingId] = useState<string | null>(null);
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

  if (selectedPluginId) {
    const plugin = plugins.find(item => item.id === selectedPluginId);
    const close = () => {
      setSelectedSettingId(null);
      onSelectPluginId?.(null);
    };
    if (!plugin) {
      return <div className="plugin-panel">
        <div className="plugin-panel-head">
          <button type="button" className="btn ghost sm" onClick={close}>
            <ArrowLeft size={13} />
            {t("Back to plugins")}
          </button>
          <div className="plugin-panel-title">{t("Plugin settings")}</div>
        </div>
        <div className="plugin-notice warn">{t("This plugin does not exist or has been uninstalled.")}</div>
      </div>;
    }
    const settings = plugin.settings ?? [];
    const activeSetting = settings.find(item => item.id === selectedSettingId) ?? settings[0] ?? null;
    if (plugin.status !== "active" || !activeSetting) {
      return <div className="plugin-panel">
        <div className="plugin-panel-head">
          <button type="button" className="btn ghost sm" onClick={close}>
            <ArrowLeft size={13} />
            {t("Back to plugins")}
          </button>
          <div className="plugin-panel-title">{plugin.name}</div>
        </div>
        {plugin.error ? <div className="plugin-notice error" role="alert">{plugin.error}</div> : null}
        <div className="plugin-notice info">
          {plugin.status === "active"
            ? t("This plugin has no configurable settings.")
            : plugin.enabled
              ? t("The plugin has not loaded successfully. Reload it or check the error message.")
              : t("The plugin is disabled. Enable it to open its settings.")}
        </div>
      </div>;
    }
    return <div className="plugin-settings-detail">
      {settings.length > 1 ? (
        <div
          className="segmented"
          style={{ marginBottom: 12, gridTemplateColumns: `repeat(${settings.length}, 1fr)` }}
          role="group"
          aria-label={t("Plugin settings")}
        >
          {settings.map(setting => <button
            type="button"
            key={setting.id}
            className={setting.id === activeSetting.id ? "active" : ""}
            onClick={() => setSelectedSettingId(setting.id)}
          >
            {setting.title}
          </button>)}
        </div>
      ) : null}
      <PluginPanelView
        key={`${plugin.id}:${activeSetting.id}:${plugin.version}`}
        kind="settings"
        pluginId={plugin.id}
        panelId={activeSetting.id}
        title={activeSetting.title}
        api={api}
        backLabel={t("Back to plugins")}
        onBack={close}
        onActionComplete={() => {
          refresh(n => n + 1);
          window.dispatchEvent(new Event("acp-remote:plugin-settings-changed"));
        }}
      />
    </div>;
  }

  return <>
    <p className="field-hint">{t("Shared sessions use plugins on the other device. Only install trusted Android plugins. They run with this app’s permissions.")}</p>
    {plugins.map(p => <section className="field" key={p.id}>
      <strong>{p.name} · {p.version}</strong>
      {p.description ? <p className="field-hint">{p.description}</p> : null}
      {p.error && <p role="alert">{p.error}</p>}
      <div className="plugin-local-actions">
        <button className="btn" disabled={busy} onClick={() => void run(() => api.setPluginEnabled(p.id, !p.enabled))}>
          {p.enabled ? t("Disable") : t("Enable")}
        </button>
        {(p.settings?.length ?? 0) > 0 && <button
          className="btn"
          disabled={busy || p.status !== "active"}
          onClick={() => {
            setSelectedSettingId(null);
            onSelectPluginId?.(p.id);
          }}
        >
          <Settings size={13} />
          {t("Settings")}
        </button>}
        <button className="btn" disabled={busy} onClick={() => {
          if (window.confirm(t("Remove {name}?", { name: p.name }))) void run(() => api.removePlugin(p.id, p.version));
        }}>{t("Remove")}</button>
      </div>
    </section>)}
    {market?.filter(p => !p.installed || p.updateAvailable).map(p => <section className="field" key={p.id}>
      <strong>{p.name} · {p.version}</strong>
      <p className="field-hint">{p.incompatibleReason || p.description}</p>
      {p.permissions.length > 0 ? <p className="field-hint">{t("Permissions: {permissions}", { permissions: p.permissions.join(", ") })}</p> : null}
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
