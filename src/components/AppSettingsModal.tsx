import { Info, Laptop, Palette, Puzzle, Server } from "lucide-react";
import { useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ActionResult, AppSnapshot, ServerProfile } from "../lib/types";
import { Modal } from "./ui";
import { Dropdown } from "./Dropdown";
import { FontPicker } from "./FontPicker";
import { FONT_SIZE_OPTIONS } from "../lib/appearance";
import { PeerSettingsPage } from "./PeerSettingsPage";
import { PluginSettingsPage } from "./PluginSettingsPage";
import { ServerSettingsPage } from "./ServerSettingsPage";
import { UpdateSettingsPage } from "./UpdateSettingsPage";

export type SettingsTab = "appearance" | "servers" | "peers" | "plugins" | "about";

const SETTINGS_TITLES: Record<SettingsTab, string> = {
  appearance: "外观",
  servers: "服务器",
  peers: "附近电脑共享",
  plugins: "插件",
  about: "关于与更新",
};

export function AppSettingsModal({
  open,
  onClose,
  tab,
  onTabChange,
  theme,
  onSetTheme,
  fontFamily,
  onSetFontFamily,
  fontSize,
  onSetFontSize,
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
  fontFamily: string;
  onSetFontFamily: (fontFamily: string) => void;
  fontSize: number;
  onSetFontSize: (fontSize: number) => void;
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
  onConnectServer: (profile: ServerProfile) => Promise<ActionResult>;
  pluginId: string | null;
  onPluginIdChange: (pluginId: string | null) => void;
  pluginUpdateCount: number;
  onPluginUpdateCountChange: (count: number) => void;
}) {
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontsLoading, setFontsLoading] = useState(true);
  const [fontsError, setFontsError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFontsLoading(true);
    setFontsError(null);
    api.getSystemFonts().then(
      (result) => {
        if (!alive) return;
        setSystemFonts(Array.isArray(result.fonts) ? result.fonts : []);
        setFontsError(result.ok ? null : result.error || "读取系统字体失败");
        setFontsLoading(false);
      },
      (error) => {
        if (!alive) return;
        setSystemFonts([]);
        setFontsError(error instanceof Error ? error.message : String(error));
        setFontsLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [api, open]);

  if (!open) return null;
  return (
    <Modal
      title="ACP Remote 设置"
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
            <div className="settings-pane-title">{SETTINGS_TITLES[tab]}</div>
          </div>
          <div className="settings-pane-body">
            {tab === "appearance" ? (
              <>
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
                <div className="field">
                  <div className="field-label">字体</div>
                  <FontPicker
                    value={fontFamily}
                    fonts={systemFonts}
                    loading={fontsLoading}
                    error={fontsError}
                    onChange={onSetFontFamily}
                  />
                  <div className="field-hint">
                    从系统已安装的字体中搜索选择，也可使用预设项；代码和日志仍使用等宽字体。
                  </div>
                </div>
                <div className="field">
                  <div className="field-label">字号</div>
                  <Dropdown
                    className="select"
                    value={String(fontSize)}
                    onChange={(value) => onSetFontSize(Number(value))}
                    ariaLabel="界面字号"
                    options={FONT_SIZE_OPTIONS.map((size) => ({
                      value: String(size),
                      label: `${size} px${size === 14 ? "（默认）" : ""}`,
                    }))}
                  />
                  <div className="field-hint">按比例调整界面文字大小，窗口布局宽度保持不变。</div>
                </div>
              </>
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
