import { AlertTriangle, Puzzle, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { AppSnapshot, PluginInfo } from "../lib/types";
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

export function PluginSettingsPage({
  snapshot,
  api,
}: {
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
}) {
  const plugins = snapshot.plugins ?? [];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openPanel, setOpenPanel] = useState<{
    pluginId: string;
    panelId: string;
    title: string;
  } | null>(null);

  const toggle = async (plugin: PluginInfo) => {
    if (busyId) return;
    setBusyId(plugin.id);
    setError(null);
    try {
      const result = await api.setPluginEnabled(plugin.id, !plugin.enabled);
      if (!result.ok) setError(result.error || "操作失败");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReloading(false);
    }
  };

  if (openPanel) {
    return (
      <PluginPanelView
        pluginId={openPanel.pluginId}
        panelId={openPanel.panelId}
        title={openPanel.title}
        api={api}
        onBack={() => setOpenPanel(null)}
      />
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

      {plugins.length === 0 ? (
        <div className="field-hint">未发现插件。将插件目录放到应用数据目录的 plugins 文件夹后重新加载。</div>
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
                  </div>
                  <div className="plugin-id">{plugin.id}</div>
                  {plugin.description ? <div className="plugin-desc">{plugin.description}</div> : null}
                  {plugin.permissions?.length ? (
                    <div className="plugin-desc">权限声明：{plugin.permissions.join("、")}</div>
                  ) : null}
                  {plugin.error ? (
                    <div className="plugin-error" role="alert">
                      <AlertTriangle size={12} />
                      <span>{plugin.error}</span>
                    </div>
                  ) : null}
                </div>
                <div className="plugin-actions">
                  <span className={`plugin-status ${plugin.status}`}>{STATUS_LABELS[plugin.status]}</span>
                  {plugin.status === "active"
                    ? (plugin.panels || []).map((panel) => (
                        <button
                          type="button"
                          className="btn sm"
                          key={panel.id}
                          onClick={() =>
                            setOpenPanel({
                              pluginId: plugin.id,
                              panelId: panel.id,
                              title: panel.title || plugin.name,
                            })
                          }
                        >
                          {panel.title || "打开"}
                        </button>
                      ))
                    : null}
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
    </>
  );
}
