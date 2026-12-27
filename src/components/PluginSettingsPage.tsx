import { AlertTriangle, ArrowUp, Download, Puzzle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { getLocale, t } from "../lib/i18n";
import { organizePluginMarket } from "../lib/plugin-market";
import type { ActionResult, AppSnapshot, PluginInfo, PluginMarketEntry } from "../lib/types";
import { Spinner } from "./ui";

const STATUS_LABELS: Record<PluginInfo["status"], string> = {
  active: "Running",
  disabled: "Disabled",
  loading: "Loading",
  failed: "Failed to load",
  invalid: "Invalid configuration",
};

type Operation =
  | { kind: "reload" }
  | { kind: "toggle"; plugin: PluginInfo }
  | { kind: "install" | "update"; entry: PluginMarketEntry };

type Feedback = { section: "installed" | "market"; text: string; error: boolean };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function PluginButton({
  children,
  busy,
  disabled,
  onClick,
}: {
  children: ReactNode;
  busy?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className="btn sm plugin-button" disabled={disabled || busy} onClick={onClick}>
      {busy ? <Spinner size={12} /> : null}
      {children}
    </button>
  );
}

function PluginRow({
  id,
  name,
  version,
  source,
  description,
  permissions,
  status,
  error,
  actions,
}: {
  id: string;
  name: string;
  version: string;
  source?: string | null;
  description?: string;
  permissions: string[];
  status?: PluginInfo["status"];
  error?: string | null;
  actions: ReactNode;
}) {
  const separator = getLocale() === "zh-CN" ? "、" : ", ";
  return (
    <li className="plugin-card">
      <div className="plugin-info">
        <div className="plugin-title">
          <Puzzle size={15} className="plugin-icon" aria-hidden="true" />
          <span className="plugin-name">{name}</span>
          {version ? <span className="plugin-version">v{version}</span> : null}
          {status ? <span className={`plugin-status ${status}`}>{t(STATUS_LABELS[status])}</span> : null}
        </div>
        <div className="plugin-meta">
          <span className="plugin-id">{id}</span>
          {source ? <span>{source}</span> : null}
          {permissions.length ? (
            <span>{t("Permissions: {permissions}", { permissions: permissions.join(separator) })}</span>
          ) : null}
        </div>
        {description ? <div className="plugin-desc">{description}</div> : null}
        {error ? (
          <div className="plugin-error">
            <AlertTriangle size={12} />
            <span>{error}</span>
          </div>
        ) : null}
      </div>
      <div className="plugin-actions">{actions}</div>
    </li>
  );
}

function PluginFeedback({ text, error }: { text: string; error: boolean }) {
  return error ? (
    <div className="banner error plugin-feedback" role="alert">
      <AlertTriangle size={14} />
      <span>{text}</span>
    </div>
  ) : (
    <div className="field-hint plugin-feedback" role="status">{text}</div>
  );
}

export function PluginSettingsPage({ snapshot, api }: { snapshot: AppSnapshot; api: AcpRemoteBridge }) {
  const plugins = snapshot.plugins ?? [];
  const [operation, setOperation] = useState<Operation | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [catalog, setCatalog] = useState<{ entries: PluginMarketEntry[]; url: string; warnings: string[] } | null>(null);
  const [marketLoading, setMarketLoading] = useState(true);
  const [marketError, setMarketError] = useState<string | null>(null);
  const loadingCatalog = useRef(false);
  const performingAction = useRef(false);
  const { updates, available } = organizePluginMarket(plugins, catalog?.entries ?? []);

  const refreshMarket = useCallback(async () => {
    if (loadingCatalog.current) return;
    loadingCatalog.current = true;
    setMarketLoading(true);
    setMarketError(null);
    try {
      const result = await api.listPluginMarket();
      if (result.ok && result.plugins) {
        setCatalog({
          entries: result.plugins,
          url: result.marketUrl || "",
          warnings: result.warnings || [],
        });
      } else {
        setMarketError(result.error || t("Failed to load the plugin market"));
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      loadingCatalog.current = false;
      setMarketLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void refreshMarket();
  }, [refreshMarket]);

  const run = async (next: Operation) => {
    if (performingAction.current) return;
    performingAction.current = true;
    const section = next.kind === "install" ? "market" : "installed";
    setOperation(next);
    setFeedback(null);
    try {
      let result: ActionResult;
      let success: string | null = null;
      if (next.kind === "reload") {
        result = await api.reloadPlugins();
      } else if (next.kind === "toggle") {
        result = await api.setPluginEnabled(next.plugin.id, !next.plugin.enabled);
      } else {
        const update = next.kind === "update";
        const response = await (update
          ? api.updatePluginFromMarket(next.entry.id)
          : api.installPluginFromMarket(next.entry.id));
        result = response;
        if (response.ok) {
          success = response.version
            ? t(update ? "Updated to v{version}" : "Installed v{version}", { version: response.version })
            : t("Operation complete");
        }
      }
      if (!result.ok) {
        setFeedback({
          section,
          text: result.error || t(next.kind === "reload" ? "Failed to reload plugins" : "Operation failed"),
          error: true,
        });
        return;
      }
      if (success) setFeedback({ section, text: success, error: false });
      if (next.kind !== "toggle") await refreshMarket();
    } catch (err) {
      setFeedback({ section, text: errorMessage(err), error: true });
    } finally {
      performingAction.current = false;
      setOperation(null);
    }
  };

  const busy = operation !== null;
  const marketActionBusy = (kind: "install" | "update", id: string) =>
    operation?.kind === kind && operation.entry.id === id;

  return (
    <>
      <section className="field plugin-settings-section" aria-labelledby="plugins-installed-heading">
        <div className="plugin-section-head">
          <h3 className="field-label" id="plugins-installed-heading">{t("Installed plugins")}</h3>
          <PluginButton onClick={() => void run({ kind: "reload" })} busy={operation?.kind === "reload"} disabled={busy}>
            {operation?.kind !== "reload" ? <RefreshCw size={12} /> : null}
            {t("Reload plugins")}
          </PluginButton>
        </div>
        <div className="field-hint">
          {t("Enable plugins only from sources you trust.")}
        </div>
        {feedback?.section === "installed" ? <PluginFeedback {...feedback} /> : null}
        {plugins.length ? (
          <ul className="plugin-list">
            {plugins.map((plugin) => {
              const update = updates.get(plugin.id);
              const toggling = operation?.kind === "toggle" && operation.plugin.id === plugin.id;
              const updating = marketActionBusy("update", plugin.id);
              return (
                <PluginRow
                  key={plugin.id}
                  id={plugin.id}
                  name={plugin.name}
                  version={plugin.version}
                  source={t(plugin.source === "official" ? "Official" : "Local source")}
                  description={plugin.description}
                  permissions={plugin.permissions ?? []}
                  status={plugin.status}
                  error={plugin.error || (update && !update.compatible
                    ? update.incompatibleReason || t("Incompatible with this version")
                    : null)}
                  actions={
                    <>
                      {update ? (
                        <PluginButton
                          busy={updating}
                          disabled={!update.compatible || busy || marketLoading}
                          onClick={() => void run({ kind: "update", entry: update })}
                        >
                          {!updating ? <ArrowUp size={12} /> : null}
                          {t("Update to v{version}", { version: update.version })}
                        </PluginButton>
                      ) : null}
                      <PluginButton
                        busy={toggling}
                        disabled={!plugin.valid || busy}
                        onClick={() => void run({ kind: "toggle", plugin })}
                      >
                        {t(plugin.enabled ? "Disable" : "Enable")}
                      </PluginButton>
                    </>
                  }
                />
              );
            })}
          </ul>
        ) : (
          <div className="field-hint">{t("No plugins installed yet. You can install them from the plugin market below.")}</div>
        )}
      </section>

      <section className="field plugin-settings-section" aria-labelledby="plugins-market-heading">
        <div className="plugin-section-head">
          <h3 className="field-label" id="plugins-market-heading">{t("Plugin market")}</h3>
          <PluginButton onClick={() => void refreshMarket()} busy={marketLoading} disabled={busy}>
            {!marketLoading ? <RefreshCw size={12} /> : null}
            {t("Refresh")}
          </PluginButton>
        </div>
        {catalog?.url ? (
          <div className="field-hint">
            {t("Source:")} <span className="plugin-market-url">{catalog.url}</span>
          </div>
        ) : null}
        {marketError ? <PluginFeedback text={marketError} error /> : null}
        {feedback?.section === "market" ? <PluginFeedback {...feedback} /> : null}
        {catalog?.warnings.length ? (
          <div className="field-hint">
            {t("Market warnings: {warnings}", { warnings: catalog.warnings.join(getLocale() === "zh-CN" ? "；" : "; ") })}
          </div>
        ) : null}
        {marketLoading && !catalog ? (
          <div className="field-hint" role="status">{t("Loading the plugin market…")}</div>
        ) : null}
        {!marketLoading && !marketError && !available.length ? (
          <div className="field-hint">
            {t(catalog?.entries.length ? "All market plugins are installed." : "No plugins are available in the plugin market yet.")}
          </div>
        ) : null}
        {available.length ? (
          <ul className="plugin-list">
            {available.map((entry) => {
              const installing = marketActionBusy("install", entry.id);
              return (
                <PluginRow
                  key={entry.id}
                  id={entry.id}
                  name={entry.name}
                  version={entry.version}
                  source={entry.publisher?.name}
                  description={entry.description}
                  permissions={entry.permissions}
                  error={entry.compatible ? null : entry.incompatibleReason || t("Incompatible with this version")}
                  actions={
                    <PluginButton
                      busy={installing}
                      disabled={!entry.compatible || busy || marketLoading}
                      onClick={() => void run({ kind: "install", entry })}
                    >
                      {!installing ? <Download size={12} /> : null}
                      {t("Install")}
                    </PluginButton>
                  }
                />
              );
            })}
          </ul>
        ) : null}
      </section>
    </>
  );
}
