import { AlertTriangle, Plug, Puzzle, Route, Server, Laptop, Monitor } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import type { AppSnapshot, PluginConnectionItem, PluginConnectionMeta, PluginConnectionView, PluginInfo } from "../lib/types";
import { Spinner } from "./ui";

type Entry = { plugin: PluginInfo; connection: PluginConnectionMeta };
type ViewState = { loading: boolean; view: PluginConnectionView | null; error: string | null };

export type PluginConnectionScope = {
  pluginId: string;
  connectionId: string;
  itemId: string;
  label: string;
} | null;

const ICONS: Record<string, typeof Plug> = {
  route: Route,
  plug: Plug,
  server: Server,
  laptop: Laptop,
  monitor: Monitor,
  puzzle: Puzzle,
};

function keyOf(pluginId: string, connectionId: string) {
  return `${pluginId}:${connectionId}`;
}

export function PluginConnectionEntries({
  snapshot,
  api,
  scope,
  onSelectScope,
  onRefreshSidebar,
  onToast,
  refreshToken = 0,
}: {
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
  scope: PluginConnectionScope;
  onSelectScope: (scope: PluginConnectionScope) => void;
  onRefreshSidebar: () => void;
  onToast: (text: string, error?: boolean) => void;
  refreshToken?: number;
}) {
  const entries = useMemo<Entry[]>(() => {
    const result: Entry[] = [];
    for (const plugin of snapshot.plugins ?? []) {
      if (plugin.status !== "active") continue;
      for (const connection of plugin.connections ?? []) result.push({ plugin, connection });
    }
    return result;
  }, [snapshot.plugins]);
  const signature = entries.map((entry) => `${entry.plugin.id}:${entry.plugin.version}:${entry.connection.id}`).join("|");
  const [views, setViews] = useState<Record<string, ViewState>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!entries.length) {
      setViews({});
      return;
    }
    setViews((current) => {
      const next: Record<string, ViewState> = {};
      for (const { plugin, connection } of entries) {
        const key = keyOf(plugin.id, connection.id);
        next[key] = { loading: true, view: current[key]?.view ?? null, error: null };
      }
      return next;
    });
    const results = await Promise.all(
      entries.map(async ({ plugin, connection }) => {
        const key = keyOf(plugin.id, connection.id);
        try {
          const result = await api.renderPluginConnections(plugin.id, connection.id, {});
          if (result.ok && result.view) return [key, { loading: false, view: result.view, error: null }] as const;
          return [
            key,
            {
              loading: false,
              view: null,
              error: result.error || t("Failed to load the connection bar"),
            },
          ] as const;
        } catch (error) {
          return [key, { loading: false, view: null, error: error instanceof Error ? error.message : String(error) }] as const;
        }
      }),
    );
    setViews(Object.fromEntries(results));
  }, [api, entries]);

  useEffect(() => {
    void refresh();
    // Refresh when the set of active connection contributions changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, api, refreshToken]);

  useEffect(() => {
    if (!scope) return;
    const entry = entries.find(
      (item) => item.plugin.id === scope.pluginId && item.connection.id === scope.connectionId,
    );
    if (!entry) {
      onSelectScope(null);
      return;
    }
    const view = views[keyOf(scope.pluginId, scope.connectionId)]?.view;
    const selected = view?.items?.find((item) => item.id === scope.itemId);
    const active = view?.items?.find((item) => item.active);
    // Settings-page saves and deletes can change the plugin's active item
    // without producing a connection-bar click. Follow that active item so
    // the workspace list cannot remain scoped to the previous Key.
    if ((!selected || selected.active !== true) && active) {
      onSelectScope({
        pluginId: scope.pluginId,
        connectionId: scope.connectionId,
        itemId: active.id,
        label: active.label,
      });
    }
  }, [entries, scope, views, onSelectScope]);

  const selectItem = async (
    entry: Entry,
    item: PluginConnectionItem,
    itemKey: string,
  ) => {
    if (busyKey) return;
    setBusyKey(itemKey);
    try {
      const result = await api.pluginConnectionAction(
        entry.plugin.id,
        entry.connection.id,
        { type: "select", id: item.id },
        {},
      );
      if (!result.ok) {
        onToast(result.error || t("Connection failed"), true);
      } else {
        onSelectScope({
          pluginId: entry.plugin.id,
          connectionId: entry.connection.id,
          itemId: item.id,
          label: item.label,
        });
        onRefreshSidebar();
      }
      await refresh();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusyKey(null);
    }
  };

  if (!entries.length) return null;
  return (
    <>
      {entries.map((entry) => {
        const key = keyOf(entry.plugin.id, entry.connection.id);
        const state = views[key];
        const view = state?.view;
        if (!view) {
          if (!state?.error) return null;
          const errorKey = `${key}:connection-error`;
          return (
            <div className="conn-icon-wrap" key={errorKey}>
              <button
                type="button"
                className="conn-icon-btn plugin-conn error"
                data-tooltip={`${entry.connection.title || entry.plugin.name} · ${state.error}`}
                aria-label={`${entry.connection.title || entry.plugin.name} · ${state.error}`}
                disabled={busyKey !== null}
                onClick={() => void refresh()}
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span className="conn-status-dot error" aria-hidden="true" />
              </button>
            </div>
          );
        }
        return view.items.map((item) => {
          const Icon = ICONS[String(item.icon || "").toLowerCase()] || Plug;
          const active = scope?.pluginId === entry.plugin.id && scope.connectionId === entry.connection.id && scope.itemId === item.id;
          const accent = item.accent || view.accent;
          const status = item.status || (item.active ? "online" : "offline");
          const itemKey = key + ":" + item.id;
          const itemBusy = busyKey === itemKey;
          return (
            <div className="conn-icon-wrap" key={itemKey}>
              <button
                type="button"
                className={`conn-icon-btn plugin-conn ${status} ${active ? "active" : ""}`}
                style={accent ? ({ "--plugin-accent": accent } as CSSProperties) : undefined}
                data-tooltip={`${item.label}${item.sublabel ? " · " + item.sublabel : ""}${active ? ` · ${t("Current workspace")}` : ""}`}
                aria-label={`${item.label}${item.sublabel ? " · " + item.sublabel : ""}`}
                aria-pressed={active}
                aria-busy={itemBusy || undefined}
                disabled={busyKey !== null}
                onClick={() => void selectItem(entry, item, itemKey)}
              >
                {itemBusy ? <Spinner size={12} /> : <Icon size={15} aria-hidden="true" />}
                <span className={`conn-status-dot ${status}`} aria-hidden="true" />
              </button>
            </div>
          );
        });
      })}
    </>
  );
}
