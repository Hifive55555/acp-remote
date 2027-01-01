import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Info,
  RefreshCw,
  Settings as SettingsIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { finishedConversationIds, runningConversationIds } from "../lib/plugin-sidebar";
import type {
  AppSnapshot,
  PluginInfo,
  PluginSidebarHarness,
  PluginSidebarMeta,
  PluginSidebarView,
} from "../lib/types";
import { t } from "../lib/i18n";
import { PluginPanelView } from "./PluginPanelView";
import { PluginGaugeCard, formatRatioPercent } from "./PluginVisuals";
import { Modal, Spinner } from "./ui";

type SidebarEntry = {
  plugin: PluginInfo;
  sidebar: PluginSidebarMeta;
};

type ViewState = {
  loading: boolean;
  view: PluginSidebarView | null;
  error: string | null;
};

function entryKey(pluginId: string, sidebarId: string): string {
  return `${pluginId}:${sidebarId}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function SidebarPluginCard({
  entryId,
  title,
  accent,
  loading,
  onRefresh,
  headerActions,
  children,
}: {
  entryId: string;
  title: string;
  accent?: string;
  loading: boolean;
  onRefresh: () => void;
  headerActions: ReactNode;
  children: ReactNode;
}) {
  const storageKey = `acp-remote-sidebar-plugin-collapsed:${entryId}`;
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(storageKey) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setCollapsed(!collapsed);
    try {
      if (collapsed) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, "1");
    } catch {
      // Keep the toggle usable even when storage is unavailable.
    }
  };

  return (
    <div
      className={`sidebar-plugin-card ${collapsed ? "collapsed" : "expanded"}`}
      style={accent ? ({ "--plugin-accent": accent } as CSSProperties) : undefined}
    >
      <div className="sidebar-plugin-head">
        <button
          type="button"
          className="sidebar-plugin-toggle"
          aria-expanded={!collapsed}
          data-tooltip={t(collapsed ? "Expand {title}" : "Collapse {title}", { title })}
          onClick={toggle}
        >
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          <span className="sidebar-plugin-title">{title}</span>
        </button>
        <div className="sidebar-plugin-head-actions">
          {headerActions}
          <button
            type="button"
            className="sidebar-plugin-refresh"
            data-tooltip={t("Refresh")}
            aria-label={t("Refresh {title}", { title })}
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? <Spinner size={11} /> : <RefreshCw size={11} />}
          </button>
        </div>
      </div>
      {!collapsed && <div className="sidebar-plugin-body">{children}</div>}
    </div>
  );
}

export function SidebarPluginWidgets({
  snapshot,
  selectedId,
  api,
  onSelect,
  refreshToken = 0,
  onDataChanged,
  onOpenPluginSettings,
}: {
  snapshot: AppSnapshot;
  selectedId: string | null;
  api: AcpRemoteBridge;
  onSelect: (id: string) => void;
  refreshToken?: number;
  onDataChanged?: () => void;
  onOpenPluginSettings?: (pluginId: string) => void;
}) {
  const entries = useMemo<SidebarEntry[]>(() => {
    const result: SidebarEntry[] = [];
    for (const plugin of snapshot.plugins ?? []) {
      if (plugin.status !== "active") continue;
      for (const sidebar of plugin.sidebar ?? []) {
        result.push({ plugin, sidebar });
      }
    }
    return result;
  }, [snapshot.plugins]);

  const entrySignature = entries
    .map(({ plugin, sidebar }) => `${plugin.id}:${plugin.version}:${sidebar.id}`)
    .join("|");
  const selectedConversation = useMemo(
    () =>
      selectedId
        ? (snapshot.conversations.find((conversation) => conversation.id === selectedId) ??
          snapshot.sharedConversations.find((conversation) => conversation.id === selectedId) ??
          null)
        : null,
    [selectedId, snapshot.conversations, snapshot.sharedConversations],
  );
  const selectedHarnessId = selectedConversation?.harnessId ?? "";
  const selectedHarnessKind = selectedConversation?.harnessKind ?? "";
  const selectedHarnessLabel = selectedConversation?.harnessLabel ?? "";
  const selectedHarness = useMemo<PluginSidebarHarness | null>(
    () =>
      selectedHarnessId || selectedHarnessKind || selectedHarnessLabel
        ? {
            id: selectedHarnessId,
            kind: selectedHarnessKind,
            label: selectedHarnessLabel,
          }
        : null,
    [selectedHarnessId, selectedHarnessKind, selectedHarnessLabel],
  );
  const [views, setViews] = useState<Record<string, ViewState>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openPanel, setOpenPanel] = useState<{
    pluginId: string;
    panelId: string;
    title: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (entries.length === 0) {
      setViews({});
      return;
    }
    setViews((current) => {
      const next: Record<string, ViewState> = {};
      for (const { plugin, sidebar } of entries) {
        const key = entryKey(plugin.id, sidebar.id);
        next[key] = {
          loading: true,
          view: current[key]?.view ?? null,
          error: null,
        };
      }
      return next;
    });
    const results = await Promise.all(
      entries.map(async ({ plugin, sidebar }) => {
        const key = entryKey(plugin.id, sidebar.id);
        try {
          const result = await api.renderPluginSidebar(plugin.id, sidebar.id, {
            context: { selectedHarness },
          });
          if (result.ok && result.view) {
            return [key, { loading: false, view: result.view, error: null }] as const;
          }
          return [
            key,
            { loading: false, view: null, error: result.error || t("Failed to load sidebar plugin") },
          ] as const;
        } catch (error) {
          return [key, { loading: false, view: null, error: errorMessage(error) }] as const;
        }
      }),
    );
    setViews(Object.fromEntries(results));
  }, [api, entries, selectedHarness]);

  useEffect(() => {
    void refresh();
    // Refresh when active sidebar contributions or the selected conversation's
    // harness change; unrelated snapshot updates should not re-trigger renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entrySignature, api, refreshToken, selectedHarness]);

  // Streaming snapshots change several times per second while a turn runs.
  // Track only which conversations are running so the effect below runs when a
  // turn starts or finishes, not for every streamed message chunk.
  const runningIds = useMemo(
    () => runningConversationIds(snapshot.conversations),
    [snapshot.conversations],
  );
  const runningIdsKey = runningIds.join("\u0000");
  const previousRunningIds = useRef<string[]>([]);

  useEffect(() => {
    const finished = finishedConversationIds(previousRunningIds.current, snapshot.conversations);
    previousRunningIds.current = runningIds;
    // Refresh once when a turn ends so plugin cards pick up synced history,
    // usage and quota. Message chunks that keep the same running IDs do nothing.
    if (finished.length > 0 && entries.length > 0) {
      void refresh();
    }
    // `runningIdsKey` only changes when a conversation enters or leaves the
    // running set, which is what we want to react to here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningIdsKey, entries.length, refresh]);

  useEffect(() => {
    const onSettingsChanged = () => {
      void refresh();
    };
    window.addEventListener("acp-remote:plugin-settings-changed", onSettingsChanged);
    return () =>
      window.removeEventListener("acp-remote:plugin-settings-changed", onSettingsChanged);
  }, [refresh]);

  useEffect(() => {
    if (entries.length === 0) return;
    const timer = setInterval(() => {
      void refresh();
    }, 5 * 60 * 1000);
    return () => clearInterval(timer);
  }, [entrySignature, refresh, entries.length]);

  const runAction = async (
    pluginId: string,
    sidebarId: string,
    view: PluginSidebarView,
    action: { id: string; label: string; openPanel?: string; openSettings?: boolean },
  ) => {
    if (!action) return;
    if (action.openSettings) {
      onOpenPluginSettings?.(pluginId);
      return;
    }
    if (action.openPanel) {
      setOpenPanel({
        pluginId,
        panelId: action.openPanel,
        title: view.title || t("Plugin"),
      });
      return;
    }
    const key = entryKey(pluginId, sidebarId);
    setBusyKey(key);
    try {
      const result = await api.pluginSidebarAction(
        pluginId,
        sidebarId,
        { type: "action", id: action.id },
        { context: { selectedHarness } },
      );
      if (!result.ok) {
        setViews((current) => ({
          ...current,
          [key]: {
            loading: false,
            view: current[key]?.view ?? null,
            error: result.error || t("Plugin action failed"),
          },
        }));
        return;
      }
      if (result.conversationId) onSelect(result.conversationId);
      await refresh();
      onDataChanged?.();
    } catch (error) {
      setViews((current) => ({
        ...current,
        [key]: {
          loading: false,
          view: current[key]?.view ?? null,
          error: errorMessage(error),
        },
      }));
    } finally {
      setBusyKey(null);
    }
  };

  if (entries.length === 0 && !openPanel) return null;

  return (
    <>
      <div className="sidebar-plugins" aria-label={t("Plugins")}>
        {entries.map(({ plugin, sidebar }) => {
          const key = entryKey(plugin.id, sidebar.id);
          const state = views[key];
          const view = state?.view ?? null;
          const title = view?.title || sidebar.title || plugin.name;
          return (
            <SidebarPluginCard
              key={key}
              entryId={key}
              title={title}
              accent={view?.accent}
              loading={Boolean(state?.loading)}
              onRefresh={() => void refresh()}
              headerActions={view?.headerActions
                ?.filter((action) => action.icon === "info" || action.icon === "settings")
                .map((action) => (
                  <button
                    type="button"
                    className="sidebar-plugin-header-action"
                    key={action.id}
                    data-tooltip={action.label}
                    aria-label={action.label}
                    disabled={busyKey === key}
                    onClick={() => void runAction(plugin.id, sidebar.id, view, action)}
                  >
                    {busyKey === key ? (
                      <Spinner size={11} />
                    ) : action.icon === "settings" ? (
                      <SettingsIcon size={11} />
                    ) : (
                      <Info size={11} />
                    )}
                  </button>
                ))}
            >
              {view?.subtitle ? <div className="sidebar-plugin-sub">{view.subtitle}</div> : null}
              {state?.loading && !view ? (
                <div className="sidebar-plugin-loading">
                  <Spinner size={11} />
                  {t("Loading plugins…")}
                </div>
              ) : null}
              {view?.metrics?.length ? (
                <div className="sidebar-plugin-metrics">
                  {view.metrics.map((metric, index) => (
                    <div className="sidebar-plugin-metric" key={`${metric.label}-${index}`}>
                      <span className="sidebar-plugin-metric-label">{metric.label}</span>
                      <span className="sidebar-plugin-metric-value">{metric.value}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {view?.gauges?.length ? (
                <div className="sidebar-plugin-gauges">
                  {view.gauges.map((item, index) => (
                    <PluginGaugeCard key={`${item.label}-${index}`} item={item} compact />
                  ))}
                </div>
              ) : null}
              {view?.bars?.length ? (
                <div className="sidebar-plugin-bars">
                  {view.bars.map((bar, index) => {
                    const ratio =
                      typeof bar.ratio === "number" && Number.isFinite(bar.ratio)
                        ? Math.max(0, Math.min(1, bar.ratio))
                        : null;
                    return (
                      <div className="sidebar-plugin-bar" key={`${bar.label}-${index}`}>
                        <div className="sidebar-plugin-bar-head">
                          <span className="sidebar-plugin-bar-label" data-tooltip={bar.label}>
                            {bar.label}
                          </span>
                          <span className="sidebar-plugin-bar-value">
                            {formatRatioPercent(ratio)}
                          </span>
                        </div>
                        <div className="sidebar-plugin-bar-track" aria-hidden="true">
                          <div
                            className="sidebar-plugin-bar-fill"
                            style={{ width: `${(ratio ?? 0) * 100}%` }}
                          />
                        </div>
                        {bar.caption ? (
                          <div className="sidebar-plugin-bar-caption">{bar.caption}</div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {view?.notice ? (
                <div className={`sidebar-plugin-notice ${view.notice.tone || "info"}`}>
                  {view.notice.tone === "error" || view.notice.tone === "warn" ? (
                    <AlertTriangle size={11} />
                  ) : null}
                  <span>{view.notice.text}</span>
                </div>
              ) : null}
              {state?.error ? (
                <div className="sidebar-plugin-notice error" role="alert">
                  <AlertTriangle size={11} />
                  <span>{state.error}</span>
                </div>
              ) : null}
              {(() => {
                const actions = view?.actions?.length
                  ? view.actions
                  : view?.action
                    ? [view.action]
                    : [];
                if (!actions.length || !view) return null;
                return (
                  <div className="sidebar-plugin-actions">
                    {actions.map((action) => (
                      <button
                        type="button"
                        className="btn sm sidebar-plugin-action"
                        key={action.id}
                        disabled={busyKey === key}
                        onClick={() => void runAction(plugin.id, sidebar.id, view, action)}
                      >
                        {busyKey === key ? <Spinner size={11} /> : null}
                        {action.label}
                      </button>
                    ))}
                  </div>
                );
              })()}
            </SidebarPluginCard>
          );
        })}
      </div>
      {openPanel ? (
        <Modal
          title={openPanel.title}
          onClose={() => {
            setOpenPanel(null);
            void refresh();
            onDataChanged?.();
          }}
        >
          <PluginPanelView
            key={`${openPanel.pluginId}:${openPanel.panelId}`}
            pluginId={openPanel.pluginId}
            panelId={openPanel.panelId}
            title={openPanel.title}
            api={api}
            backLabel={t("Close")}
            onBack={() => {
              setOpenPanel(null);
              void refresh();
              onDataChanged?.();
            }}
            onActionComplete={() => {
              void refresh();
              onDataChanged?.();
            }}
            onConversationOpen={(conversationId) => {
              onSelect(conversationId);
              setOpenPanel(null);
              void refresh();
            }}
            onOpenPanel={(panelId) => {
              setOpenPanel((current) => {
                if (!current) return current;
                const plugin = snapshot.plugins?.find((item) => item.id === current.pluginId);
                const panel = plugin?.panels.find((item) => item.id === panelId);
                return {
                  ...current,
                  panelId,
                  title: panel?.title || current.title,
                };
              });
            }}
            onOpenSettings={() => {
              const pluginId = openPanel.pluginId;
              setOpenPanel(null);
              onOpenPluginSettings?.(pluginId);
            }}
          />
        </Modal>
      ) : null}
    </>
  );
}
