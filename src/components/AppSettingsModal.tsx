import { Info, Laptop, Palette, Puzzle, Server } from "lucide-react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, AppSnapshot, ServerProfile } from "../lib/types";
import { Modal } from "./ui";
import { PeerSettingsPage } from "./PeerSettingsPage";
import { PluginSettingsPage } from "./PluginSettingsPage";
import { ServerSettingsPage } from "./ServerSettingsPage";
import { UpdateSettingsPage } from "./UpdateSettingsPage";

export type SettingsTab = "appearance" | "servers" | "peers" | "plugins" | "about";

const SETTINGS_TITLES: Record<SettingsTab, { title: string; subtitle: string }> = {
  appearance: { title: "外观", subtitle: "选择应用的浅色或深色外观" },
  servers: { title: "服务器", subtitle: "添加与管理服务器连接" },
  peers: { title: "附近电脑共享", subtitle: "本机共享、局域网发现与新的电脑配对" },
  plugins: { title: "插件", subtitle: "管理已安装的插件、启用状态与插件市场" },
  about: { title: "关于与更新", subtitle: "查看当前版本、检查更新并安装新版本" },
};

export function AppSettingsModal({
  open,
  onClose,
  tab,
  onTabChange,
  theme,
  onSetTheme,
  snapshot,
  api,
  onConnectServer,
  pluginId,
  onPluginIdChange,
  pluginUpdateCount,
  onPluginUpdateCountChange,
}: {
  open: boolean;
  onClose: () => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
  onConnectServer: (profile: ServerProfile) => Promise<ActionResult>;
  pluginId: string | null;
  onPluginIdChange: (pluginId: string | null) => void;
  pluginUpdateCount: number;
  onPluginUpdateCountChange: (count: number) => void;
}) {
  if (!open) return null;
  const current = SETTINGS_TITLES[tab];
  return (
    <Modal
      title="ACP Remote 设置"
      subtitle="应用的全局设置"
      onClose={onClose}
      settings
      footer={
        <button className="btn" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          <button
            type="button"
            className={`settings-nav-item ${tab === "appearance" ? "active" : ""}`}
            aria-current={tab === "appearance" ? "page" : undefined}
            onClick={() => onTabChange("appearance")}
          >
            <Palette size={14} />
            外观
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "servers" ? "active" : ""}`}
            aria-current={tab === "servers" ? "page" : undefined}
            onClick={() => onTabChange("servers")}
          >
            <Server size={14} />
            服务器
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "peers" ? "active" : ""}`}
            aria-current={tab === "peers" ? "page" : undefined}
            onClick={() => onTabChange("peers")}
          >
            <Laptop size={14} />
            附近电脑共享
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "plugins" ? "active" : ""}`}
            aria-current={tab === "plugins" ? "page" : undefined}
            onClick={() => onTabChange("plugins")}
          >
            <Puzzle size={14} />
            插件
            {pluginUpdateCount > 0 ? (
              <span className="settings-nav-count update">{pluginUpdateCount}</span>
            ) : null}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "about" ? "active" : ""}`}
            aria-current={tab === "about" ? "page" : undefined}
            onClick={() => onTabChange("about")}
          >
            <Info size={14} />
            关于与更新
          </button>
        </nav>
        <div className="settings-pane">
          <div className="settings-pane-head">
            <div className="settings-pane-title">{current.title}</div>
            <div className="settings-pane-sub">{current.subtitle}</div>
          </div>
          <div className="settings-pane-body">
            {tab === "appearance" ? (
              <div className="field">
                <div className="field-label">主题</div>
                <div className="segmented">
                  <button
                    type="button"
                    className={theme === "light" ? "active" : ""}
                    onClick={() => onSetTheme("light")}
                  >
                    浅色
                  </button>
                  <button
                    type="button"
                    className={theme === "dark" ? "active" : ""}
                    onClick={() => onSetTheme("dark")}
                  >
                    深色
                  </button>
                </div>
                <div className="field-hint">也可以点击左侧栏右下角的月亮 / 太阳图标快速切换。</div>
              </div>
            ) : null}
            {tab === "servers" ? (
              <ServerSettingsPage snapshot={snapshot} onConnect={onConnectServer} />
            ) : null}
            {tab === "peers" ? <PeerSettingsPage snapshot={snapshot} api={api} /> : null}
            {tab === "plugins" ? (
              <PluginSettingsPage
                snapshot={snapshot}
                api={api}
                selectedPluginId={pluginId}
                onSelectPluginId={onPluginIdChange}
                onPluginUpdateCountChange={onPluginUpdateCountChange}
              />
            ) : null}
            {tab === "about" ? <UpdateSettingsPage api={api} /> : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
