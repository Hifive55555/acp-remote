import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpCircle,
  Download,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { AppSnapshot, PluginInfo, PluginMarketEntry } from "../lib/types";
import { availablePluginUpdates } from "../lib/plugin-market";
import { PluginPanelView } from "./PluginPanelView";
import { Spinner } from "./ui";

const STATUS_LABELS: Record<PluginInfo["status"], string> = {
  active: "运行中",
  disabled: "已停用",
  loading: "加载中",
  failed: "加载失败",
  invalid: "配置无效",
};

function sourceLabel(source: string): string {
  return source === "official" ? "官方" : "本地";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  const plugins = snapshot.plugins ?? [];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [marketPlugins, setMarketPlugins] = useState<PluginMarketEntry[]>([]);
  const [marketUrl, setMarketUrl] = useState("");
  const [marketWarnings, setMarketWarnings] = useState<string[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [marketBusyId, setMarketBusyId] = useState<string | null>(null);
  const [marketMessage, setMarketMessage] = useState<string | null>(null);
  const [marketQuery, setMarketQuery] = useState("");
  const [selectedSettingId, setSelectedSettingId] = useState<string | null>(null);

  const toggle = async (plugin: PluginInfo) => {
    if (busyId) return;
    setBusyId(plugin.id);
    setError(null);
    try {
      const result = await api.setPluginEnabled(plugin.id, !plugin.enabled);
      if (!result.ok) setError(result.error || "操作失败");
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
      if (!result.ok) setError(result.error || "重新加载失败");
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
        setMarketUrl(result.marketUrl || "");
        setMarketWarnings(result.warnings || []);
        onPluginUpdateCountChange(availablePluginUpdates(result.plugins).length);
      } else {
        setMarketError(result.error || "获取插件市场失败");
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setMarketLoading(false);
    }
  }, [api, marketLoading, onPluginUpdateCountChange]);

  useEffect(() => {
    void refreshMarket();
    // Load the catalog once when the settings page mounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setSelectedSettingId(null);
  }, [selectedPluginId]);

  const runMarketAction = async (entry: PluginMarketEntry) => {
    if (marketBusyId) return;
    setMarketBusyId(entry.id);
    setMarketError(null);
    setMarketMessage(null);
    try {
      const result = entry.installed
        ? await api.updatePluginFromMarket(entry.id)
        : await api.installPluginFromMarket(entry.id);
      if (!result.ok) {
        setMarketError(result.error || "操作失败");
      } else {
        setMarketMessage(
          result.message ||
            (result.updated
              ? `已更新到 v${result.version}`
              : result.version
                ? `已安装 v${result.version}`
                : "操作完成"),
        );
        await refreshMarket();
      }
    } catch (err) {
      setMarketError(errorMessage(err));
    } finally {
      setMarketBusyId(null);
    }
  };

  const selectedPlugin = selectedPluginId
    ? (plugins.find((plugin) => plugin.id === selectedPluginId) ?? null)
    : null;
  const selectedSettings = selectedPlugin?.settings ?? [];
  const availableUpdates = availablePluginUpdates(marketPlugins);
  const availableUpdateIds = new Set(availableUpdates.map((entry) => entry.id));
  const filteredMarketPlugins = useMemo(() => {
    const query = marketQuery.trim().toLowerCase();
    if (!query) return marketPlugins;
    return marketPlugins.filter((entry) =>
      [entry.name, entry.id, entry.description, entry.publisher?.name ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(query),
    );
  }, [marketPlugins, marketQuery]);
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
              返回插件
            </button>
            <div className="plugin-panel-title">插件设置</div>
          </div>
          <div className="plugin-notice warn">该插件不存在或已被卸载。</div>
        </div>
      );
    }
    return (
      <div className="plugin-settings-detail">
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
                aria-label="插件设置"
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
              key={`${selectedPlugin.id}:${activeSetting.id}`}
              kind="settings"
              pluginId={selectedPlugin.id}
              panelId={activeSetting.id}
              title={activeSetting.title}
              api={api}
              backLabel="返回插件"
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
                返回插件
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
                ? "该插件没有可配置的设置。"
                : selectedPlugin.enabled
                  ? "插件尚未加载成功，请重新加载或查看错误信息。"
                  : "插件已停用，启用后可打开设置。"}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="field">
        <div className="field-label">插件</div>
        <div className="field-hint">
          插件是可信的本地代码，运行在独立的扩展宿主进程中。启用前请确认来源可信；禁用插件会立即卸载它
          注册的事件监听和清理钩子。
        </div>
        <div style={{ marginTop: 10 }}>
          <button type="button" className="btn sm" onClick={() => void reload()} disabled={reloading}>
            {reloading ? <Spinner size={12} /> : <RefreshCw size={12} />}
            重新加载插件
          </button>
        </div>
        {error ? (
          <div className="banner error" role="alert" style={{ marginTop: 10 }}>
            <AlertTriangle size={14} />
            <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{error}</div>
          </div>
        ) : null}
      </div>

      <div className="field">
        <div className="field-label">已安装的插件</div>
        {plugins.length === 0 ? (
          <div className="field-hint">尚未安装插件。可以从下方插件市场安装。</div>
        ) : (
          <div className="plugin-list">
            {plugins.map((plugin) => (
              <div className={`plugin-card ${plugin.status}`} key={plugin.id}>
                <div className="plugin-main">
                  <span className="plugin-icon">
                    <Puzzle size={16} />
                  </span>
                  <div className="plugin-info">
                    <div className="plugin-title">
                      <span>{plugin.name}</span>
                      <span className="plugin-version">v{plugin.version}</span>
                      <span className="plugin-source">{sourceLabel(plugin.source)}</span>
                      {availableUpdateIds.has(plugin.id) ? (
                        <span className="plugin-update-badge">可更新</span>
                      ) : null}
                    </div>
                    <div className="plugin-id">{plugin.id}</div>
                    {plugin.description ? <div className="plugin-desc">{plugin.description}</div> : null}
                    {plugin.permissions?.length ? (
                      <div className="plugin-desc">权限声明：{plugin.permissions.join("、")}</div>
                    ) : null}
                    {plugin.harnesses?.length ? (
                      <div className="plugin-desc">
                        贡献的 Harness：
                        {plugin.harnesses
                          .map((harness) => `${harness.name}${harness.adapter ? "（适配器）" : ""}`)
                          .join("、")}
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
                        <span>Harness 贡献无效：{plugin.harnessErrors.join("；")}</span>
                      </div>
                    ) : null}
                  </div>
                  <div className="plugin-actions">
                    <span className={`plugin-status ${plugin.status}`}>{STATUS_LABELS[plugin.status]}</span>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => {
                        setSelectedSettingId(null);
                        onSelectPluginId(plugin.id);
                      }}
                    >
                      <Settings size={12} />
                      设置
                    </button>
                    <button
                      type="button"
                      className={`btn sm ${plugin.enabled ? "ghost" : "primary"}`}
                      disabled={!plugin.valid || busyId === plugin.id}
                      onClick={() => void toggle(plugin)}
                      aria-pressed={plugin.enabled}
                    >
                      {busyId === plugin.id ? <Spinner size={12} /> : null}
                      {plugin.enabled ? "停用" : "启用"}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="field">
        <div className="plugin-market-head">
          <div>
            <div className="field-label">插件市场</div>
            <div className="field-hint">
              从扩展源下载和更新插件。
              {marketUrl ? (
                <>
                  {" "}
                  扩展源：<span className="plugin-market-url">{marketUrl}</span>
                </>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className="btn sm"
            onClick={() => void refreshMarket()}
            disabled={marketLoading || marketBusyId !== null}
          >
            {marketLoading ? <Spinner size={12} /> : <RefreshCw size={12} />}
            刷新
          </button>
        </div>
        <div className="plugin-market-search">
          <Search size={14} aria-hidden="true" />
          <input
            className="input"
            type="search"
            value={marketQuery}
            placeholder="搜索插件名称、ID 或描述"
            aria-label="搜索插件市场"
            onChange={(event) => setMarketQuery(event.target.value)}
          />
          {marketQuery ? (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setMarketQuery("")}
              aria-label="清空搜索"
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
        {availableUpdates.length > 0 ? (
          <div className="banner info" role="status">
            <ArrowUpCircle size={14} />
            <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>
              有 {availableUpdates.length} 个插件可更新：
              {availableUpdates.map((entry) => entry.name).join("、")}。
            </div>
          </div>
        ) : null}
        {marketError ? (
          <div className="banner error" role="alert">
            <AlertTriangle size={14} />
            <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{marketError}</div>
          </div>
        ) : null}
        {marketMessage ? <div className="field-hint">{marketMessage}</div> : null}
        {marketWarnings.length ? (
          <div className="field-hint">市场提示：{marketWarnings.join("；")}</div>
        ) : null}
        {marketLoading && marketPlugins.length === 0 ? (
          <div className="settings-loading">
            <Spinner size={16} />
            正在获取插件市场…
          </div>
        ) : null}
        {!marketLoading && !marketError && marketPlugins.length === 0 ? (
          <div className="field-hint">插件市场暂时没有可用插件。</div>
        ) : null}
        {!marketError && marketPlugins.length > 0 && filteredMarketPlugins.length === 0 ? (
          <div className="field-hint">没有找到匹配的插件。</div>
        ) : null}
        {filteredMarketPlugins.length ? (
          <div className="plugin-list">
            {filteredMarketPlugins.map((entry) => {
              const showAction = !entry.installed || entry.updateAvailable;
              const busy = marketBusyId === entry.id;
              return (
                <div className={`plugin-card market ${entry.compatible ? "" : "invalid"}`} key={entry.id}>
                  <div className="plugin-main">
                    <span className="plugin-icon">
                      <Download size={16} />
                    </span>
                    <div className="plugin-info">
                      <div className="plugin-title">
                        <span>{entry.name}</span>
                        <span className="plugin-version">v{entry.version}</span>
                        {entry.publisher?.name ? (
                          <span className="plugin-source">{entry.publisher.name}</span>
                        ) : null}
                      </div>
                      <div className="plugin-id">{entry.id}</div>
                      {entry.description ? <div className="plugin-desc">{entry.description}</div> : null}
                      {entry.permissions.length ? (
                        <div className="plugin-desc">权限声明：{entry.permissions.join("、")}</div>
                      ) : null}
                      {entry.installed ? (
                        <div className="plugin-desc">
                          已安装 v{entry.installedVersion}
                          {entry.installedStatus === "active" ? " · 运行中" : ""}
                          {entry.installedStatus === "disabled" ? " · 已停用" : ""}
                        </div>
                      ) : null}
                      {!entry.compatible ? (
                        <div className="plugin-error" role="alert">
                          <AlertTriangle size={12} />
                          <span>{entry.incompatibleReason || "当前版本不兼容"}</span>
                        </div>
                      ) : null}
                    </div>
                    <div className="plugin-actions">
                      {showAction ? (
                        <button
                          type="button"
                          className={`btn sm ${entry.installed ? "update" : "primary"}`}
                          disabled={!entry.compatible || busy}
                          onClick={() => void runMarketAction(entry)}
                        >
                          {busy ? (
                            <Spinner size={12} />
                          ) : entry.installed ? (
                            <ArrowUpCircle size={12} />
                          ) : (
                            <Download size={12} />
                          )}
                          {entry.installed ? `更新到 v${entry.version}` : "安装"}
                        </button>
                      ) : (
                        <span className="plugin-status active">已是最新</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </>
  );
}
