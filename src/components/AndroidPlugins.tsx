import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpCircle,
  Download,
  PackageOpen,
  Puzzle,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
  const [marketLoading, setMarketLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [selectedSettingId, setSelectedSettingId] = useState<string | null>(null);
  const busyKeysRef = useRef<Set<string>>(new Set());
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let live = true;
    setMarketLoading(true);
    setError("");
    api.listPluginMarket().then(result => {
      if (!live) return;
      if (result.ok) setMarket(result.plugins || []);
      else setError(result.error || t("Operation failed"));
    }).catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (live) setMarketLoading(false); });
    return () => { live = false; };
  }, [api, revision]);

  const isBusy = (key: string) => busyKeys.has(key);

  const setItemBusy = (key: string, busy: boolean) => {
    if (busy) busyKeysRef.current.add(key);
    else busyKeysRef.current.delete(key);
    setBusyKeys(new Set(busyKeysRef.current));
  };

  async function run(key: string, fn: () => Promise<ActionResult>) {
    if (busyKeysRef.current.has(key)) return;
    setItemBusy(key, true);
    setError("");
    try {
      const result = await fn();
      if (result.ok) refresh(n => n + 1);
      else setError(result.error || t("Operation failed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setItemBusy(key, false);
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
            <ArrowLeft size={13} aria-hidden="true" />
            {t("Back to plugins")}
          </button>
          <div className="plugin-panel-title">{t("Plugin settings")}</div>
        </div>
        <div className="plugin-notice warn">{t("This plugin does not exist or has been uninstalled.")}</div>
      </div>;
    }
    const settings = plugin.settings ?? [];
    const activeSetting = settings.find(item => item.id === selectedSettingId) ?? settings[0] ?? null;
    const pluginBusyKey = `plugin:${plugin.id}`;
    if (plugin.status !== "active" || !activeSetting) {
      const busy = isBusy(pluginBusyKey) || isBusy(`reload:${plugin.id}`);
      return <div className="plugin-panel">
        <div className="plugin-panel-head">
          <button type="button" className="btn ghost sm" onClick={close}>
            <ArrowLeft size={13} aria-hidden="true" />
            {t("Back to plugins")}
          </button>
          <div className="plugin-panel-title">{plugin.name}</div>
        </div>
        {error ? <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
        </div> : null}
        {plugin.error ? <div className="plugin-notice error" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{plugin.error}</span>
        </div> : null}
        <div className="plugin-notice info">
          {plugin.status === "active"
            ? t("This plugin has no configurable settings.")
            : plugin.enabled
              ? t("The plugin has not loaded successfully. Reload it or check the error message.")
              : t("The plugin is disabled. Enable it to open its settings.")}
        </div>
        {(!plugin.enabled && plugin.valid) || (plugin.enabled && plugin.status !== "active") ? (
          <div className="plugin-local-actions">
            {!plugin.enabled && plugin.valid ? (
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() => void run(pluginBusyKey, () => api.setPluginEnabled(plugin.id, true))}
              >
                {isBusy(pluginBusyKey) ? <Spinner size={12} /> : null}
                {t("Enable")}
              </button>
            ) : null}
            {plugin.enabled && plugin.status !== "active" ? (
              <button
                type="button"
                className="btn sm"
                disabled={busy}
                onClick={() => void run(`reload:${plugin.id}`, () => api.reloadPlugins())}
              >
                {isBusy(`reload:${plugin.id}`) ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden="true" />}
                {t("Reload plugins")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>;
    }
    const settingsTabs = settings.length > 1 ? (
      <div
        className="segmented plugin-panel-tabs"
        style={{ gridTemplateColumns: `repeat(${settings.length}, minmax(0, 1fr))` }}
        role="group"
        aria-label={t("Plugin settings")}
      >
        {settings.map(setting => <button
          type="button"
          key={setting.id}
          className={setting.id === activeSetting.id ? "active" : ""}
          aria-pressed={setting.id === activeSetting.id}
          title={setting.title}
          onClick={() => setSelectedSettingId(setting.id)}
        >
          {setting.title}
        </button>)}
      </div>
    ) : null;
    return <div className="plugin-settings-detail">
      {error ? <div className="banner error" role="alert">
        <AlertTriangle size={14} />
        <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
      </div> : null}
      <PluginPanelView
        key={`${plugin.id}:${activeSetting.id}:${plugin.version}`}
        kind="settings"
        pluginId={plugin.id}
        panelId={activeSetting.id}
        title={activeSetting.title}
        contextLabel={plugin.name}
        subnav={settingsTabs}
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

  const marketEntries = market?.filter(p => !p.installed || p.updateAvailable) ?? [];
  return <div className="plugin-page">
    <div className="plugin-notice warn">
      <AlertTriangle size={13} aria-hidden="true" />
      <span>{t("Shared sessions use plugins on the other device. Only install trusted Android plugins. They run with this app’s permissions.")}</span>
    </div>
    {error ? <div className="banner error" role="alert">
      <AlertTriangle size={14} aria-hidden="true" />
      <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
    </div> : null}
    <section className="plugin-section">
      <div className="plugin-section-title">{t("Installed plugins")}</div>
      {plugins.length === 0 ? (
        <div className="plugin-empty">
          {t("No plugins installed yet. You can install them from the plugin market below.")}
        </div>
      ) : (
        <div className="plugin-market-list">
          {plugins.map(p => {
            const toggleKey = `plugin:${p.id}:toggle`;
            const removeKey = `plugin:${p.id}:remove`;
            const busy = isBusy(toggleKey) || isBusy(removeKey);
            const settingsDisabled = busy || p.status !== "active";
            const settingsReason = p.status !== "active"
              ? p.enabled
                ? t("The plugin has not loaded successfully. Reload it or check the error message.")
                : t("The plugin is disabled. Enable it to open its settings.")
              : undefined;
            return <article className={`plugin-item ${p.status}`} key={p.id}>
              <span className="plugin-item-icon" aria-hidden="true">
                <Puzzle size={16} />
              </span>
              <div className="plugin-item-body">
                <div className="plugin-item-head">
                  <h4 className="plugin-item-name">{p.name}</h4>
                  <span className="plugin-item-meta">v{p.version}</span>
                </div>
                {p.description ? <p className="plugin-item-desc">{p.description}</p> : null}
                {p.error ? <div className="plugin-error" role="alert">
                  <AlertTriangle size={12} aria-hidden="true" />
                  <span>{p.error}</span>
                </div> : null}
              </div>
              <div className="plugin-item-actions">
                {(p.settings?.length ?? 0) > 0 ? (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={settingsDisabled}
                    title={settingsReason}
                    data-tooltip={settingsReason}
                    aria-busy={busy || undefined}
                    onClick={() => {
                      setError("");
                      setSelectedSettingId(null);
                      onSelectPluginId?.(p.id);
                    }}
                  >
                    <Settings size={12} aria-hidden="true" />
                    {t("Settings")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  aria-busy={isBusy(toggleKey) || undefined}
                  onClick={() => void run(toggleKey, () => api.setPluginEnabled(p.id, !p.enabled))}
                >
                  {isBusy(toggleKey) ? <Spinner size={12} /> : null}
                  {p.enabled ? t("Disable") : t("Enable")}
                </button>
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={busy}
                  aria-busy={isBusy(removeKey) || undefined}
                  onClick={() => {
                    if (window.confirm(t("Remove {name}?", { name: p.name }))) {
                      void run(removeKey, () => api.removePlugin(p.id, p.version));
                    }
                  }}
                >
                  {isBusy(removeKey) ? <Spinner size={12} /> : <Trash2 size={12} aria-hidden="true" />}
                  {t("Remove")}
                </button>
              </div>
            </article>;
          })}
        </div>
      )}
    </section>
    <section className="plugin-section">
      <div className="plugin-section-title">{t("Plugin market")}</div>
      {marketLoading && !market ? (
        <div className="settings-loading">
          <Spinner size={16} />
          {t("Loading the plugin market…")}
        </div>
      ) : null}
      {market && marketEntries.length > 0 ? (
        <div className="plugin-market-list">
          {marketEntries.map(p => {
            const installKey = `market:${p.id}`;
            const busy = isBusy(installKey);
            return <article className={`plugin-item${p.compatible ? "" : " invalid"}`} key={p.id}>
              <span className="plugin-item-icon" aria-hidden="true">
                <PackageOpen size={16} />
              </span>
              <div className="plugin-item-body">
                <div className="plugin-item-head">
                  <h4 className="plugin-item-name">{p.name}</h4>
                  <span className="plugin-item-meta">v{p.version}</span>
                </div>
                {p.description ? <p className="plugin-item-desc">{p.description}</p> : null}
                {!p.compatible ? <div className="plugin-error" role="alert">
                  <AlertTriangle size={12} aria-hidden="true" />
                  <span>{p.incompatibleReason || t("Incompatible with this version")}</span>
                </div> : null}
                {p.permissions.length > 0 ? (
                  <div className="plugin-item-note">
                    {t("Permissions: {permissions}", { permissions: p.permissions.join(", ") })}
                  </div>
                ) : null}
              </div>
              <div className="plugin-item-actions">
                <button
                  type="button"
                  className="btn sm primary"
                  disabled={!p.compatible || busy}
                  aria-busy={busy || undefined}
                  onClick={() => {
                    if (window.confirm(t("Allow {name} to run with this app’s permissions?", { name: p.name }))) {
                      void run(installKey, () => p.installed ? api.updatePluginFromMarket(p.id) : api.installPluginFromMarket(p.id));
                    }
                  }}
                >
                  {busy
                    ? <Spinner size={12} />
                    : p.installed
                      ? <ArrowUpCircle size={12} aria-hidden="true" />
                      : <Download size={12} aria-hidden="true" />}
                  {p.installed
                    ? busy ? t("Updating…") : t("Update")
                    : busy ? t("Installing…") : t("Install")}
                </button>
              </div>
            </article>;
          })}
        </div>
      ) : null}
      {market && !marketLoading && marketEntries.length === 0 ? (
        <div className="plugin-empty">
          {market.length === 0
            ? t("No compatible Android plugins in the catalog yet.")
            : t("All market plugins are installed.")}
        </div>
      ) : null}
    </section>
    <div className="plugin-local-actions">
      <button
        type="button"
        className="btn sm"
        disabled={marketLoading}
        aria-busy={marketLoading || undefined}
        onClick={() => refresh(n => n + 1)}
      >
        {marketLoading ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden="true" />}
        {t("Refresh")}
      </button>
    </div>
  </div>;
}
