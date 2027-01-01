import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpCircle,
  Download,
  FolderOpen,
  Palette,
  PackageOpen,
  Plug,
  Puzzle,
  RefreshCw,
  Settings,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type {
  ActionResult,
  AppSnapshot,
  HarnessInstallProgress,
  PluginInfo,
  PluginMarketEntry,
} from "../lib/types";
import { t, useLocale, type Locale } from "../lib/i18n";
import {
  availablePluginUpdates,
  batchPluginUpdateTargets,
  countInstalledPluginCategories,
  countPluginMarketCategories,
  getPluginCategory,
  getPluginMarketTags,
  organizePluginMarket,
  pluginUpdateBatchSummary,
  pluginCategoryLabel,
  pluginSourceBadge,
  resolveInstalledPlugins,
  searchInstalledPlugins,
  searchPluginMarketEntries,
  type PluginCategoryFilter,
  type PluginCategory,
} from "../lib/plugin-market";
import { harnessInstallElapsedSeconds, harnessInstallTitle } from "../lib/harness-install-progress";
import { PluginFilterBar } from "./PluginFilterBar";
import { PluginPanelView } from "./PluginPanelView";
import { Spinner } from "./ui";

const CATEGORY_ICONS: Record<PluginCategory, typeof Puzzle> = {
  harness: Terminal,
  integrations: Plug,
  appearance: Palette,
  productivity: Zap,
  other: Puzzle,
};

type BatchUpdateProgress = {
  current: number;
  total: number;
  name: string;
};

type BatchUpdateOutcome = {
  id: string;
  name: string;
  status: "updated" | "skipped" | "failed";
  error?: string;
};

const STATUS_LABELS: Record<PluginInfo["status"], string> = {
  active: "Running",
  disabled: "Disabled",
  loading: "Loading",
  failed: "Failed to load",
  invalid: "Invalid configuration",
};

function joinNames(items: string[], locale: Locale): string {
  return items.join(locale === "zh-CN" ? "、" : ", ");
}

function joinDetails(items: string[], locale: Locale): string {
  return items.join(locale === "zh-CN" ? "；" : "; ");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function PluginLogs({ api, pluginId }: { api: AcpRemoteBridge; pluginId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    let timer: number;
    const refresh = async () => {
      try {
        const result = await api.getPluginLogs(pluginId);
        if (stopped) return;
        setText(result.ok
          ? result.logs?.slice().reverse().map(row =>
              `${new Date(row.at).toLocaleTimeString()} [${row.level}] ${row.message}`
            ).join("\n") || ""
          : result.error || t("Operation failed"));
      } catch (error) {
        if (!stopped) setText(errorMessage(error));
      }
      if (!stopped) timer = window.setTimeout(refresh, 1500);
    };
    void refresh();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [api, open, pluginId]);

  return (
    <details className="plugin-logs" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t("Plugin logs")}</summary>
      <pre>{text || t("No logs yet.")}</pre>
    </details>
  );
}

export function PluginSettingsPage({
  snapshot,
  api,
  selectedPluginId,
  onSelectPluginId,
  onPluginUpdateCountChange,
}: {
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
  selectedPluginId: string | null;
  onSelectPluginId: (pluginId: string | null) => void;
  onPluginUpdateCountChange: (count: number) => void;
}) {
  const locale = useLocale();
  const plugins = snapshot.plugins ?? [];
  const [tab, setTab] = useState<"market" | "installed" | "updates" | "dev">("market");
  const [recentId, setRecentId] = useState<string | null>(null);
  const recent = plugins.find(plugin => plugin.id === recentId);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marketPlugins, setMarketPlugins] = useState<PluginMarketEntry[]>([]);
  const recentEntry = marketPlugins.find(entry => entry.id === recentId);
  const [marketWarnings, setMarketWarnings] = useState<string[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [marketBusyId, setMarketBusyId] = useState<string | null>(null);
  const [marketMessage, setMarketMessage] = useState<string | null>(null);
  const [batchUpdating, setBatchUpdating] = useState(false);
  const [batchProgress, setBatchProgress] = useState<BatchUpdateProgress | null>(null);
  // Shared between Discover and Installed so switching tabs keeps the query,
  // category and tag filter alive instead of resetting the search box.
  const [filterQuery, setFilterQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState<PluginCategoryFilter>("all");
  const [filterTag, setFilterTag] = useState<string | null>(null);
  const [selectedSettingId, setSelectedSettingId] = useState<string | null>(null);
  const [retryingInstallId, setRetryingInstallId] = useState<string | null>(null);
  const [installClock, setInstallClock] = useState(() => Date.now());
  const harnessInstallProgress = snapshot.harnessInstallProgress ?? [];
  const activeHarnessInstalls = harnessInstallProgress.filter(
    (entry) => entry.status === "installing",
  );
  const failedHarnessInstalls = harnessInstallProgress.filter(
    (entry) => entry.status === "failed",
  );
  const harnessInstallActive = activeHarnessInstalls.length > 0;
  const hasInstalledHarness = plugins.some(
    (plugin) => plugin.status === "active" && (plugin.harnesses?.length ?? 0) > 0,
  );

  const runLocalAction = async (
    id: string,
    action: () => Promise<ActionResult & { cancelled?: boolean; pluginId?: string }>,
  ) => {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      const result = await action();
      if (!result.ok && !result.cancelled) setError(result.error || t("Operation failed"));
      if (result.ok && !result.cancelled) {
        if (id === ":folder" || id === ":archive") {
          setRecentId(result.pluginId ?? null);
          setMarketMessage(null);
          setTab("installed");
        }
        await refreshMarket();
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const reload = async () => {
    if (reloading) return;
    setReloading(true);
    setError(null);
    try {
      const result = await api.reloadPlugins();
      if (!result.ok) setError(result.error || t("Failed to reload plugins"));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setReloading(false);
    }
  };

  const refreshMarket = useCallback(async () => {
    if (marketLoading) return;
    setMarketLoading(true);
    setMarketError(null);
    try {
      const result = await api.listPluginMarket();
      if (result.ok && result.plugins) {
        setMarketPlugins(result.plugins);
        setMarketWarnings(result.warnings || []);
        onPluginUpdateCountChange(availablePluginUpdates(result.plugins).length);
      } else {
        setMarketError(result.error || t("Failed to load the plugin market"));
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setMarketLoading(false);
    }
  }, [api, marketLoading, onPluginUpdateCountChange]);

  useEffect(() => {
    void refreshMarket();
    // Load the catalog when the page mounts and refetch localized metadata
    // when the interface language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  useEffect(() => {
    return api.onPluginMarketUpdateProgress?.((progress) => {
      if (!progress) return;
      setBatchProgress({
        current: progress.current,
        total: progress.total,
        name: progress.name,
      });
    });
  }, [api]);

  useEffect(() => {
    setSelectedSettingId(null);
  }, [selectedPluginId]);

  useEffect(() => {
    if (!harnessInstallActive) return;
    setInstallClock(Date.now());
    const timer = window.setInterval(() => setInstallClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [harnessInstallActive]);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("acp-remote:harness-install-progress", {
        detail: {
          active: activeHarnessInstalls,
          failed: failedHarnessInstalls,
        },
      }),
    );
    // The progress array is replaced on every controller state update; only
    // notify the guide when the active/failed entries actually change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(harnessInstallProgress)]);

  const retryHarnessInstall = async (entry: HarnessInstallProgress) => {
    if (retryingInstallId) return;
    setRetryingInstallId(entry.pluginId);
    setMarketError(null);
    try {
      const result = await api.retryHarnessInstall(entry.pluginId);
      if (result.ok) {
        window.dispatchEvent(
          new CustomEvent("acp-remote:plugin-market-installed", {
            detail: { id: entry.pluginId, retried: true },
          }),
        );
        await refreshMarket();
      } else {
        setMarketError(result.error || t("Operation failed"));
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setRetryingInstallId(null);
    }
  };

  const harnessInstallStatus = (compact = false) => {
    if (!activeHarnessInstalls.length && !failedHarnessInstalls.length) return null;
    return (
      <div
        className={`harness-install-status${compact ? " compact" : ""}`}
        aria-busy={harnessInstallActive || undefined}
      >
        {activeHarnessInstalls.map((entry) => {
          const packages = (entry.packages || []).join(", ");
          const elapsed = harnessInstallElapsedSeconds(entry.startedAt, installClock);
          return (
            <div className="banner info harness-install-banner" role="status" aria-live="polite" key={entry.id}>
              <Spinner size={14} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="harness-install-title">{harnessInstallTitle(entry)}</div>
                <div className="harness-install-meta">
                  {t("Harness CLI dependencies")} · {entry.hostName || entry.profileId || ""} ·{" "}
                  {t("Elapsed {seconds}s", { seconds: elapsed })}
                </div>
                {packages ? (
                  <div className="harness-install-meta">
                    {t("Packages: {packages}", { packages })}
                  </div>
                ) : null}
                {entry.dir ? (
                  <div className="harness-install-meta">
                    {t("Target directory: {dir}", { dir: entry.dir })}
                  </div>
                ) : null}
                <div className="field-hint">
                  {t("npm is running in the background; other plugins can still be installed, updated, or removed.")}
                </div>
                {!compact && plugins.some((plugin) => plugin.id === entry.pluginId && plugin.status === "active") ? (
                  <div className="plugin-local-actions">
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setSelectedSettingId(null);
                        onSelectPluginId(entry.pluginId);
                      }}
                    >
                      {t("Open Harness setup")}
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        {failedHarnessInstalls.map((entry) => {
          const packages = (entry.packages || []).join(", ");
          return (
            <div className="banner error harness-install-banner" role="alert" key={entry.id}>
              <AlertTriangle size={14} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="harness-install-title">
                  {t("Harness CLI dependency installation failed: {label}", {
                    label: entry.label || entry.harnessId,
                  })}
                </div>
                <div className="harness-install-meta">
                  {entry.hostName || entry.profileId || ""}
                  {packages ? ` · ${packages}` : ""}
                </div>
                <div className="harness-install-error">
                  {(entry.error || t("Installation failed")).split("\n")[0].slice(0, 240)}
                </div>
                {entry.log || entry.error ? (
                  <details className="plugin-logs">
                    <summary>{t("Installation log")}</summary>
                    <pre>{entry.log || entry.error}</pre>
                  </details>
                ) : null}
                <div className="plugin-local-actions">
                  <button
                    type="button"
                    className="btn sm primary"
                    disabled={retryingInstallId === entry.pluginId}
                    onClick={() => void retryHarnessInstall(entry)}
                  >
                    {retryingInstallId === entry.pluginId ? <Spinner size={12} /> : <RefreshCw size={12} />}
                    {t("Retry installation")}
                  </button>
                  {!compact && plugins.some((plugin) => plugin.id === entry.pluginId && plugin.status === "active") ? (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setSelectedSettingId(null);
                        onSelectPluginId(entry.pluginId);
                      }}
                    >
                      {t("Open Harness setup")}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const runMarketAction = async (entry: PluginMarketEntry) => {
    if (marketBusyId) return;
    setMarketBusyId(entry.id);
    setRecentId(null);
    setMarketError(null);
    setMarketMessage(null);
    try {
      const result = entry.installed
        ? await api.updatePluginFromMarket(entry.id)
        : await api.installPluginFromMarket(entry.id);
      if (result.cancelled) return;
      setRecentId(entry.id);
      if (!result.ok) {
        setMarketError(result.error || t("Operation failed"));
      } else {
        setMarketMessage(
          result.message ||
            (result.updated
              ? t("Updated to v{version}", { version: result.version ?? "" })
              : result.version
                ? t("Installed v{version}", { version: result.version })
                : t("Operation complete")),
        );
        window.dispatchEvent(
          new CustomEvent("acp-remote:plugin-market-installed", {
            detail: { id: entry.id, updated: Boolean(result.updated) },
          }),
        );
        await refreshMarket();
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setMarketBusyId(null);
    }
  };

  const runUpdateAll = async (targets: PluginMarketEntry[]) => {
    if (batchUpdating || marketBusyId || marketLoading || targets.length === 0) return;
    const targetNames = new Map(targets.map((entry) => [entry.id, entry.name]));
    setBatchUpdating(true);
    setRecentId(null);
    setError(null);
    setMarketError(null);
    setMarketMessage(null);
    setBatchProgress({ current: 1, total: targets.length, name: targets[0].name });
    let outcomes: BatchUpdateOutcome[] = [];
    try {
      let result;
      try {
        result = await api.updatePluginsFromMarket(targets.map((entry) => entry.id));
      } finally {
        setMarketBusyId(null);
        setBatchProgress(null);
      }
      if (!result.ok) {
        setMarketError(result.error || t("Operation failed"));
        return;
      }
      outcomes = (result.results ?? []).map((item) => {
        const status: BatchUpdateOutcome["status"] =
          item.cancelled || (item.ok && item.updated === false)
            ? "skipped"
            : item.ok
              ? "updated"
              : "failed";
        return {
          id: item.id,
          name: targetNames.get(item.id) || item.id,
          status,
          error: item.error,
        };
      });
      // The backend commits the whole batch with one plugin-host restart and
      // state emission; refresh the market catalog once afterwards.
      await refreshMarket();
      const summary = pluginUpdateBatchSummary(outcomes);
      const parts: string[] = [];
      if (summary.updated > 0) {
        parts.push(
          t(
            summary.updated === 1 ? "Updated 1 plugin." : "Updated {count} plugins.",
            { count: summary.updated },
          ),
        );
      }
      if (summary.skipped > 0) {
        parts.push(
          t(
            summary.skipped === 1 ? "Skipped 1 plugin." : "Skipped {count} plugins.",
            { count: summary.skipped },
          ),
        );
      }
      if (parts.length > 0) setMarketMessage(parts.join(" "));
      const failures = outcomes.filter((outcome) => outcome.status === "failed");
      if (failures.length > 0) {
        const details = failures
          .map((outcome) => `${outcome.name}: ${outcome.error || t("Operation failed")}`)
          .join(locale === "zh-CN" ? "；" : "; ");
        setMarketError(
          t(
            failures.length === 1
              ? "Failed to update 1 plugin: {details}"
              : "Failed to update {count} plugins: {details}",
            { count: failures.length, details },
          ),
        );
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setMarketBusyId(null);
      setBatchProgress(null);
      setBatchUpdating(false);
    }
  };

  const selectedPlugin = selectedPluginId
    ? (plugins.find((plugin) => plugin.id === selectedPluginId) ?? null)
    : null;
  const selectedSettings = selectedPlugin?.settings ?? [];
  const { updates, available } = useMemo(
    () => {
      const grouped = organizePluginMarket(plugins, marketPlugins);
      // Keep tools visible alongside the larger catalog of harnesses.
      grouped.available.sort((a,b) => Number(a.category === "harness") - Number(b.category === "harness"));
      return grouped;
    },
    [plugins, marketPlugins],
  );
  const availableUpdates = useMemo(
    () => batchPluginUpdateTargets(updates.values()),
    [updates],
  );
  const batchUpdatePercent = batchProgress
    ? Math.round((batchProgress.current / batchProgress.total) * 100)
    : 0;
  const batchUpdateDisabled =
    batchUpdating ||
    marketLoading ||
    marketBusyId !== null ||
    availableUpdates.length === 0;
  const batchUpdateButton = (
    <button
      type="button"
      className="btn sm primary"
      disabled={batchUpdateDisabled}
      onClick={() => void runUpdateAll(availableUpdates)}
    >
      {batchUpdating ? <Spinner size={12} /> : <ArrowUpCircle size={12} />}
      {batchUpdating && batchProgress
        ? t("Updating {current}/{total}…", {
            current: batchProgress.current,
            total: batchProgress.total,
          })
        : t("Update all ({count})", { count: availableUpdates.length })}
    </button>
  );
  const marketCategoryCounts = useMemo(
    () =>
      countPluginMarketCategories(available, {
        query: filterQuery,
        tag: filterTag,
        locale,
      }),
    [available, filterQuery, filterTag, locale],
  );
  const filteredMarketPlugins = useMemo(
    () =>
      searchPluginMarketEntries(available, {
        query: filterQuery,
        category: filterCategory,
        tag: filterTag,
        locale,
      }),
    [available, filterCategory, filterQuery, filterTag, locale],
  );
  const installedListings = useMemo(
    () => resolveInstalledPlugins(plugins, marketPlugins),
    [plugins, marketPlugins],
  );
  const installedCategoryCounts = useMemo(
    () =>
      countInstalledPluginCategories(installedListings, {
        query: filterQuery,
        tag: filterTag,
        locale,
      }),
    [installedListings, filterQuery, filterTag, locale],
  );
  const filteredInstalledPlugins = useMemo(
    () =>
      searchInstalledPlugins(installedListings, {
        query: filterQuery,
        category: filterCategory,
        tag: filterTag,
        locale,
      }),
    [filterCategory, filterQuery, filterTag, installedListings, locale],
  );
  const hasFilters =
    filterQuery.trim() !== "" || filterCategory !== "all" || filterTag !== null;
  const clearFilters = () => {
    setFilterQuery("");
    setFilterCategory("all");
    setFilterTag(null);
  };
  const toggleTag = (tag: string) => {
    setFilterTag((current) => (current === tag ? null : tag));
  };
  const activeSetting =
    selectedSettings.find((setting) => setting.id === selectedSettingId) ??
    selectedSettings[0] ??
    null;
  const closePluginSettings = () => {
    setSelectedSettingId(null);
    onSelectPluginId(null);
  };

  if (selectedPluginId) {
    if (!selectedPlugin) {
      return (
        <div className="plugin-panel">
          <div className="plugin-panel-head">
            <button type="button" className="btn ghost sm" onClick={closePluginSettings}>
              <ArrowLeft size={13} />
              {t("Back to plugins")}
            </button>
            <div className="plugin-panel-title">{t("Plugin settings")}</div>
          </div>
          <div className="plugin-notice warn">
            {t("This plugin does not exist or has been uninstalled.")}
          </div>
        </div>
      );
    }
    return (
      <div className="plugin-settings-detail">
        {harnessInstallStatus(true)}
        {activeSetting && selectedPlugin.status === "active" ? (
          <>
            {selectedSettings.length > 1 ? (
              <div
                className="segmented"
                style={{
                  marginBottom: 12,
                  gridTemplateColumns: `repeat(${selectedSettings.length}, 1fr)`,
                }}
                role="group"
                aria-label={t("Plugin settings")}
              >
                {selectedSettings.map((setting) => (
                  <button
                    type="button"
                    key={setting.id}
                    className={setting.id === activeSetting.id ? "active" : ""}
                    onClick={() => setSelectedSettingId(setting.id)}
                  >
                    {setting.title}
                  </button>
                ))}
              </div>
            ) : null}
            <PluginPanelView
              key={`${selectedPlugin.id}:${activeSetting.id}:${selectedPlugin.development?.revision ?? 0}`}
              kind="settings"
              pluginId={selectedPlugin.id}
              panelId={activeSetting.id}
              title={activeSetting.title}
              api={api}
              backLabel={t("Back to plugins")}
              onBack={closePluginSettings}
              onActionComplete={() => {
                window.dispatchEvent(new Event("acp-remote:plugin-settings-changed"));
              }}
            />
          </>
        ) : (
          <div className="plugin-panel">
            <div className="plugin-panel-head">
              <button type="button" className="btn ghost sm" onClick={closePluginSettings}>
                <ArrowLeft size={13} />
                {t("Back to plugins")}
              </button>
              <div className="plugin-panel-title">{selectedPlugin.name}</div>
            </div>
            {selectedPlugin.error ? (
              <div className="plugin-notice error" role="alert">
                <AlertTriangle size={13} />
                <span>{selectedPlugin.error}</span>
              </div>
            ) : null}
            <div className="plugin-notice info">
              {selectedPlugin.status === "active"
                ? t("This plugin has no configurable settings.")
                : selectedPlugin.enabled
                  ? t("The plugin has not loaded successfully. Reload it or check the error message.")
                  : t("The plugin is disabled. Enable it to open its settings.")}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="plugin-page"
      aria-busy={marketBusyId !== null || batchUpdating || undefined}
      data-plugin-market-state={
        marketError ? "error" : marketLoading || marketPlugins.length === 0 ? "loading" : "ready"
      }
      data-installed-harnesses={hasInstalledHarness ? "true" : undefined}
    >
      <div className="plugin-tabs-row">
        <div className="plugin-tabs" role="group" aria-label={t("Plugins")}>
          {([
            ["market", t("Discover plugins"), null],
            ["installed", t("Installed extensions"), plugins.length],
            ["updates", t("Available updates"), availableUpdates.length],
            ["dev", t("Developer tools"), null],
          ] as const).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              data-guide={key}
              aria-pressed={tab === key}
              className={`plugin-tab${tab === key ? " active" : ""}`}
              onClick={() => {
                setTab(key);
                setRecentId(null);
                setMarketMessage(null);
              }}
            >
              {label}
              {count !== null ? <span className="plugin-tab-count">{count}</span> : null}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="icon-btn plugin-refresh-btn"
          disabled={marketLoading}
          onClick={() => void refreshMarket()}
          aria-label={t("Refresh")}
          data-tooltip={t("Refresh")}
        >
          {marketLoading ? <Spinner size={13} /> : <RefreshCw size={14} />}
        </button>
      </div>

      {harnessInstallStatus()}

      {marketBusyId ? (
        <div className="banner info harness-install-banner" role="status" aria-live="polite">
          <Spinner size={14} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div>
              {t("Installing {name}…", {
                name:
                  marketPlugins.find((entry) => entry.id === marketBusyId)?.name ||
                  plugins.find((plugin) => plugin.id === marketBusyId)?.name ||
                  marketBusyId,
              })}
            </div>
            <div className="field-hint">
              {t("Other plugin actions are temporarily paused until this installation finishes.")}
            </div>
          </div>
        </div>
      ) : null}

      {marketError ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{marketError}</div>
        </div>
      ) : null}

      {marketMessage ? (
        <div className="plugin-status-line" role="status">
          {marketMessage}
        </div>
      ) : null}

      {marketWarnings.length ? (
        <div className="banner error" role="alert">
          {t("Market warnings: {warnings}", { warnings: joinDetails(marketWarnings, locale) })}
        </div>
      ) : null}

      {batchUpdating && batchProgress ? (
        <div className="plugin-update-progress" role="status">
          <div className="plugin-update-progress-text">
            <span>
              {t("Updating {current}/{total}: {name}", {
                current: batchProgress.current,
                total: batchProgress.total,
                name: batchProgress.name,
              })}
            </span>
            <span>{batchUpdatePercent}%</span>
          </div>
          <div className="plugin-update-progress-bar" aria-hidden="true">
            <span style={{ width: `${batchUpdatePercent}%` }} />
          </div>
        </div>
      ) : null}

      {recent ? (
        <div className="plugin-notice info plugin-recent" role="status">
          <strong>
            {recent.name} · {t(STATUS_LABELS[recent.status])}
          </strong>
          {recent.error ? <div>{recent.error}</div> : null}
          {recent.status === "active" && recentEntry?.usage ? <p>{recentEntry.usage}</p> : null}
          <div className="plugin-local-actions">
            {recent.status === "active" && !!recent.settings?.length ? (
              <button
                type="button"
                className="btn sm primary"
                data-guide="harness-settings"
                onClick={() => onSelectPluginId(recent.id)}
              >
                {t("Open settings to get started")}
              </button>
            ) : null}
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setFilterQuery(recent.id);
                setFilterCategory("all");
                setFilterTag(null);
                setTab("installed");
                setRecentId(null);
                setMarketMessage(null);
              }}
            >
              {t("See installed plugins")}
            </button>
          </div>
        </div>
      ) : null}

      {tab === "market" || (tab === "installed" && plugins.length > 0) ? (
        <PluginFilterBar
          locale={locale}
          query={filterQuery}
          category={filterCategory}
          tag={filterTag}
          counts={tab === "market" ? marketCategoryCounts : installedCategoryCounts}
          showCategories={tab === "market" ? available.length > 0 || hasFilters : plugins.length > 0}
          searchPlaceholder={tab === "market" ? t("Search plugins") : t("Search installed plugins")}
          searchAriaLabel={
            tab === "market" ? t("Search the plugin market") : t("Search installed plugins")
          }
          categoryAriaLabel={t("Filter plugins by category")}
          onQueryChange={setFilterQuery}
          onCategoryChange={setFilterCategory}
          onTagChange={setFilterTag}
          onClearFilters={clearFilters}
        />
      ) : null}

      {tab === "updates" ? (
        <section className="plugin-tab-panel" data-plugin-panel="updates">
          {availableUpdates.length > 0 ? (
            <div className="plugin-tab-actions">{batchUpdateButton}</div>
          ) : null}
          {!marketLoading && !marketError && updates.size === 0 ? (
            <div className="plugin-empty">{t("No updates available.")}</div>
          ) : null}
          {updates.size > 0 ? (
            <div className="plugin-market-list">
              {[...updates.values()].map((item) => {
                const Icon = CATEGORY_ICONS[getPluginCategory(item)];
                const busy = marketBusyId === item.id;
                return (
                  <article className="plugin-item" key={item.id}>
                    <span className="plugin-item-icon" aria-hidden="true">
                      <Icon size={16} />
                    </span>
                    <div className="plugin-item-body">
                      <div className="plugin-item-head">
                        <h4 className="plugin-item-name">{item.name}</h4>
                        <span className="plugin-item-meta">
                          {item.installedVersion} → {item.version}
                        </span>
                      </div>
                      {item.changelog || item.description ? (
                        <p className="plugin-item-desc">{item.changelog || item.description}</p>
                      ) : null}
                      {item.incompatibleReason ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>{item.incompatibleReason}</span>
                        </div>
                      ) : null}
                    </div>
                    <div className="plugin-item-actions">
                      <button
                        className="btn sm primary"
                        type="button"
                        title={
                          marketBusyId !== null && marketBusyId !== item.id
                            ? t("Market is busy while another installation is running.")
                            : undefined
                        }
                        disabled={!item.compatible || batchUpdating || !!marketBusyId || marketLoading}
                        onClick={() => void runMarketAction(item)}
                      >
                        {busy ? <Spinner size={12} /> : <ArrowUpCircle size={12} />}
                        {t("Update to v{version}", { version: item.version })}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {tab === "dev" ? (
        <section className="plugin-tab-panel plugin-dev-panel" data-plugin-panel="dev">
          <p className="plugin-dev-warning">
            {t("Plugins run with your account permissions. Only install trusted sources.")}
          </p>
          <div className="plugin-local-actions">
            <button
              type="button"
              className="btn sm"
              disabled={!!busyId || reloading}
              onClick={() => void runLocalAction(":folder", () => api.importLocalPlugin("folder"))}
            >
              <FolderOpen size={12} />
              {t("Open plugin folder")}
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={!!busyId || reloading}
              onClick={() => void runLocalAction(":archive", () => api.importLocalPlugin("archive"))}
            >
              <PackageOpen size={12} />
              {t("Install package")}
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => void reload()}
              disabled={reloading || !!busyId}
            >
              {reloading ? <Spinner size={12} /> : <RefreshCw size={12} />}
              {t("Reload plugins")}
            </button>
          </div>
          <p className="plugin-dev-hint">
            {t(
              "Open a folder to reload on save until you quit, or install a .tar.gz package permanently.",
            )}
          </p>
        </section>
      ) : null}
      {tab === "installed" ? (
        <section className="plugin-tab-panel" data-plugin-panel="installed">
          {availableUpdates.length > 0 ? (
            <div className="plugin-update-banner" role="status">
              <div className="plugin-update-banner-text">
                {t(
                  availableUpdates.length === 1
                    ? "{count} plugin update available: {names}."
                    : "{count} plugin updates available: {names}.",
                  {
                    count: availableUpdates.length,
                    names: joinNames(availableUpdates.map((entry) => entry.name), locale),
                  },
                )}
              </div>
              {batchUpdateButton}
            </div>
          ) : null}
          {plugins.length === 0 ? (
            <div className="plugin-empty">
              {t("No plugins installed. Browse Discover to get started.")}
            </div>
          ) : filteredInstalledPlugins.length === 0 ? (
            <div className="plugin-market-empty">
              <div className="plugin-empty">{t("No matching plugins found.")}</div>
              {hasFilters ? (
                <button type="button" className="btn sm" onClick={clearFilters}>
                  {t("Clear filters")}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="plugin-market-list">
              {filteredInstalledPlugins.map((listing) => {
                const { plugin, market, category, tags } = listing;
                const dev = plugin.development;
                const sourceBadge = pluginSourceBadge(plugin, market, locale);
                const update = dev ? undefined : updates.get(plugin.id);
                const updating = marketBusyId === plugin.id;
                const Icon = CATEGORY_ICONS[category];
                return (
                  <article className={`plugin-item ${plugin.status}`} key={plugin.id}>
                    <span className="plugin-item-icon" aria-hidden="true">
                      <Icon size={16} />
                    </span>
                    <div className="plugin-item-body">
                      <div className="plugin-item-head">
                        <h4 className="plugin-item-name">{plugin.name}</h4>
                        <span className="plugin-item-meta">
                          <span>v{plugin.version}</span>
                          {" · "}
                          <span data-source-kind={sourceBadge.kind}>{sourceBadge.label}</span>
                          {" · "}
                          <span>{pluginCategoryLabel(category, locale)}</span>
                        </span>
                      </div>
                      <div className="plugin-item-id">{plugin.id}</div>
                      {plugin.description ? (
                        <p className="plugin-item-desc">{plugin.description}</p>
                      ) : null}
                      {tags.length ? (
                        <div className="plugin-tags">
                          {tags.map((tag, index) => {
                            const selected = filterTag === tag;
                            return (
                              <button
                                type="button"
                                key={`${tag}:${index}`}
                                className={`plugin-tag-chip${selected ? " active" : ""}`}
                                aria-pressed={selected}
                                aria-label={
                                  selected
                                    ? t("Clear tag filter: {tag}", { tag })
                                    : t("Filter by tag: {tag}", { tag })
                                }
                                onClick={() => toggleTag(tag)}
                              >
                                #{tag}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                      {plugin.permissions?.length ? (
                        <div className="plugin-item-note">
                          {t("Permissions: {permissions}", {
                            permissions: joinNames(plugin.permissions, locale),
                          })}
                        </div>
                      ) : null}
                      {plugin.harnesses?.length ? (
                        <div className="plugin-item-note">
                          {t("Contributed harnesses: {harnesses}", {
                            harnesses: joinNames(
                              plugin.harnesses.map((harness) =>
                                harness.adapter
                                  ? t("{name} (adapter)", { name: harness.name })
                                  : harness.name,
                              ),
                              locale,
                            ),
                          })}
                        </div>
                      ) : null}
                      {plugin.themes?.length ? (
                        <div className="plugin-item-note">
                          {t("Contributed themes: {themes}", {
                            themes: joinNames(
                              plugin.themes.map((theme) => theme.name),
                              locale,
                            ),
                          })}
                        </div>
                      ) : null}
                      {plugin.pets?.length ? (
                        <div className="plugin-item-note">
                          {t("Contributed pets: {pets}", {
                            pets: joinNames(
                              plugin.pets.map((pet) => pet.title || pet.id),
                              locale,
                            ),
                          })}
                        </div>
                      ) : null}
                      {plugin.error ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>{plugin.error}</span>
                        </div>
                      ) : null}
                      {plugin.harnessErrors?.length ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>
                            {t("Invalid harness contributions: {errors}", {
                              errors: joinDetails(plugin.harnessErrors, locale),
                            })}
                          </span>
                        </div>
                      ) : null}
                      {update && !update.compatible ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>
                            {update.incompatibleReason || t("Incompatible with this version")}
                          </span>
                        </div>
                      ) : null}
                      {dev ? (
                        <div className="plugin-dev-block">
                          <div className="plugin-item-note">{dev.path}</div>
                          {dev.error ? (
                            <div className="plugin-error" role="alert">
                              {dev.error}
                            </div>
                          ) : null}
                          <div className="plugin-local-actions">
                            <button
                              type="button"
                              className="btn sm"
                              disabled={!!busyId || reloading}
                              onClick={() =>
                                void runLocalAction(plugin.id, () =>
                                  api.setPluginWatch(plugin.id, !dev.watch),
                                )
                              }
                            >
                              {dev.watch ? t("Pause auto-reload") : t("Resume auto-reload")}
                            </button>
                            <button
                              type="button"
                              className="btn sm ghost"
                              disabled={!!busyId || reloading}
                              onClick={() =>
                                void runLocalAction(plugin.id, () =>
                                  api.detachLocalPlugin(plugin.id),
                                )
                              }
                            >
                              {t("Detach folder")}
                            </button>
                          </div>
                        </div>
                      ) : null}
                      <PluginLogs api={api} pluginId={plugin.id} />
                    </div>
                    <div className="plugin-item-actions">
                      <span className={`plugin-status ${plugin.status}`}>
                        {t(STATUS_LABELS[plugin.status])}
                      </span>
                      {update ? (
                        <button
                          type="button"
                          className="btn sm update"
                          title={
                            marketBusyId !== null && marketBusyId !== plugin.id
                              ? t("Market is busy while another installation is running.")
                              : undefined
                          }
                          disabled={
                            !update.compatible || batchUpdating || marketBusyId !== null || marketLoading
                          }
                          onClick={() => void runMarketAction(update)}
                        >
                          {updating ? <Spinner size={12} /> : <ArrowUpCircle size={12} />}
                          {t("Update to v{version}", { version: update.version })}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn sm"
                        data-guide={plugin.harnesses?.length ? "harness-settings" : undefined}
                        onClick={() => {
                          setSelectedSettingId(null);
                          onSelectPluginId(plugin.id);
                        }}
                      >
                        <Settings size={12} />
                        {t("Settings")}
                      </button>
                      <button
                        type="button"
                        className={`btn sm ${plugin.enabled ? "ghost" : "primary"}`}
                        disabled={!plugin.valid || !!busyId || reloading}
                        onClick={() =>
                          void runLocalAction(plugin.id, () =>
                            api.setPluginEnabled(plugin.id, !plugin.enabled),
                          )
                        }
                        aria-pressed={plugin.enabled}
                      >
                        {busyId === plugin.id ? <Spinner size={12} /> : null}
                        {plugin.enabled ? t("Disable") : t("Enable")}
                      </button>
                      {!dev && plugin.source === "user" ? (
                        <button
                          type="button"
                          className="btn sm danger"
                          title={
                            marketBusyId !== null
                              ? t("Market is busy while another installation is running.")
                              : undefined
                          }
                          disabled={!!busyId || reloading || marketBusyId !== null}
                          onClick={() =>
                            void runLocalAction(plugin.id, () => api.removePlugin(plugin.id))
                          }
                        >
                          <Trash2 size={12} />
                          {t("Remove")}
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      ) : null}
      {tab === "market" ? (
        <section className="plugin-tab-panel" data-plugin-panel="market">
          {marketLoading && marketPlugins.length === 0 ? (
            <div className="settings-loading">
              <Spinner size={16} />
              {t("Loading the plugin market…")}
            </div>
          ) : null}
          {!marketLoading && !marketError && marketPlugins.length === 0 ? (
            <div className="plugin-empty">{t("No plugins are available in the plugin market yet.")}</div>
          ) : null}
          {!marketLoading && !marketError && marketPlugins.length > 0 && available.length === 0 ? (
            <div className="plugin-empty">{t("All market plugins are installed.")}</div>
          ) : null}
          {!marketError &&
          marketPlugins.length > 0 &&
          available.length > 0 &&
          filteredMarketPlugins.length === 0 ? (
            <div className="plugin-market-empty">
              <div className="plugin-empty">{t("No matching plugins found.")}</div>
              <div className="plugin-local-actions">
                {filteredInstalledPlugins.length > 0 ? (
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => {
                      setTab("installed");
                      setRecentId(null);
                      setMarketMessage(null);
                    }}
                  >
                    {t("See installed plugins")} ({filteredInstalledPlugins.length})
                  </button>
                ) : null}
                {hasFilters ? (
                  <button type="button" className="btn sm" onClick={clearFilters}>
                    {t("Clear filters")}
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {filteredMarketPlugins.length > 0 ? (
            <div className="plugin-market-list">
              {filteredMarketPlugins.map((entry) => {
                const busy = marketBusyId === entry.id;
                const category = getPluginCategory(entry);
                const tags = getPluginMarketTags(entry);
                const Icon = CATEGORY_ICONS[category];
                return (
                  <article
                    className={`plugin-item${entry.compatible ? "" : " invalid"}`}
                    key={entry.id}
                    data-guide={category === "harness" ? "harness-choice" : undefined}
                  >
                    <span className="plugin-item-icon" aria-hidden="true">
                      <Icon size={16} />
                    </span>
                    <div className="plugin-item-body">
                      <div className="plugin-item-head">
                        <h4 className="plugin-item-name">{entry.name}</h4>
                        <span className="plugin-item-meta">
                          {[entry.publisher?.name, `v${entry.version}`].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                      {entry.description ? (
                        <p className="plugin-item-desc">{entry.description}</p>
                      ) : null}
                      {!entry.compatible ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>{entry.incompatibleReason || t("Incompatible with this version")}</span>
                        </div>
                      ) : null}
                      {tags.length ? (
                        <div className="plugin-tags">
                          {tags.map((tag, index) => {
                            const selected = filterTag === tag;
                            return (
                              <button
                                type="button"
                                key={`${tag}:${index}`}
                                className={`plugin-tag-chip${selected ? " active" : ""}`}
                                aria-pressed={selected}
                                aria-label={
                                  selected
                                    ? t("Clear tag filter: {tag}", { tag })
                                    : t("Filter by tag: {tag}", { tag })
                                }
                                onClick={() => toggleTag(tag)}
                              >
                                #{tag}
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                      <details className="plugin-details">
                        <summary>{t("Plugin details")}</summary>
                        <div className="plugin-details-body">
                          {entry.usage ? <p>{entry.usage}</p> : null}
                          <div>
                            API {entry.apiVersion} · {entry.license || "—"}
                          </div>
                          {entry.permissions.length ? (
                            <div>
                              {t("Permissions: {permissions}", {
                                permissions: joinNames(entry.permissions, locale),
                              })}
                            </div>
                          ) : null}
                          {entry.homepage ? (
                            <div className="plugin-details-url">{entry.homepage}</div>
                          ) : null}
                          {entry.changelog ? <p>{entry.changelog}</p> : null}
                        </div>
                      </details>
                    </div>
                    <div className="plugin-item-actions">
                      <button
                        type="button"
                        className="btn sm primary"
                        data-guide="install"
                        title={
                          marketBusyId !== null && !busy
                            ? t("Market is busy while another installation is running.")
                            : undefined
                        }
                        disabled={!entry.compatible || batchUpdating || !!marketBusyId || marketLoading}
                        onClick={() => void runMarketAction(entry)}
                      >
                        {busy ? <Spinner size={12} /> : <Download size={12} />}
                        {t("Install")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {error ? (
        <div className="banner error" role="alert">
          <AlertTriangle size={14} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
        </div>
      ) : null}
    </div>
  );
}
