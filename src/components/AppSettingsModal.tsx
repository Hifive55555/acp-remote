import { AndroidPlugins } from "./AndroidPlugins";
import {
  ExternalLink,
  Globe,
  Info,
  Keyboard,
  Languages,
  Laptop,
  MessageSquare,
  Palette,
  Puzzle,
  Server,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { setLanguagePreference, t, useLanguagePreference } from "../lib/i18n";
import type { ResolvedShortcuts } from "../lib/shortcuts";
import type { ActionResult, AppSnapshot, ServerProfile } from "../lib/types";
import {
  collectThemePacks,
  resolveColorTheme,
  themeCurrentLabel,
  themePackKey,
} from "../lib/themes";
import { Modal } from "./ui";
import { Dropdown } from "./Dropdown";
import { FontPicker } from "./FontPicker";
import { FONT_SIZE_OPTIONS, normalizeHarnessMarker, type HarnessMarkerStyle } from "../lib/appearance";
import type { ThinkingIndicatorStyle } from "../lib/thinking-indicator";
import { ThinkingIndicatorSettings } from "./ThinkingIndicatorSettings";
import { PeerSettingsPage } from "./PeerSettingsPage";
import { NetworkSettingsPage } from "./NetworkSettingsPage";
import { PluginSettingsPage } from "./PluginSettingsPage";
import { ServerSettingsPage } from "./ServerSettingsPage";
import { ShortcutsSettingsPage } from "./ShortcutsSettingsPage";
import { DOWNLOADS_URL, UpdateSettingsPage } from "./UpdateSettingsPage";
import { startTutorial } from "../features/tutorial/store";
import type { ConversationGroupMode } from "../lib/format";

export type SettingsTab =
  | "appearance"
  | "conversations"
  | "language"
  | "shortcuts"
  | "network"
  | "servers"
  | "peers"
  | "plugins"
  | "about";

const SETTINGS_TITLES: Record<SettingsTab, string> = {
  appearance: "Appearance",
  conversations: "Conversations",
  language: "Language",
  shortcuts: "Keyboard shortcuts",
  network: "Network",
  servers: "Server",
  peers: "Nearby computer sharing",
  plugins: "Plugins",
  about: "About & updates",
};

export function AppSettingsModal({
  open,
  onClose,
  tab,
  onTabChange,
  theme,
  onSetTheme,
  colorThemeId,
  onSetColorTheme,
  fontFamily,
  onSetFontFamily,
  fontSize,
  onSetFontSize,
  harnessMarker,
  onSetHarnessMarker,
  thinkingIndicator,
  onSetThinkingIndicator,
  conversationGroupMode,
  onSetConversationGroupMode,
  showConversationTags,
  onSetShowConversationTags,
  shortcutPlatform,
  shortcuts,
  onSetShortcut,
  onResetShortcut,
  onResetAllShortcuts,
  snapshot,
  api,
  onConnectServer,
  pluginId,
  onPluginIdChange,
  pluginUpdateCount,
  onPluginUpdateCountChange,
  onStartPluginDevelopment,
}: {
  open: boolean;
  onClose: () => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  theme: "light" | "dark";
  onSetTheme: (theme: "light" | "dark") => void;
  colorThemeId: string;
  onSetColorTheme: (colorThemeId: string) => void;
  fontFamily: string;
  onSetFontFamily: (fontFamily: string) => void;
  fontSize: number;
  onSetFontSize: (fontSize: number) => void;
  harnessMarker: HarnessMarkerStyle;
  onSetHarnessMarker: (harnessMarker: HarnessMarkerStyle) => void;
  thinkingIndicator: ThinkingIndicatorStyle;
  onSetThinkingIndicator: (thinkingIndicator: ThinkingIndicatorStyle) => void;
  conversationGroupMode: ConversationGroupMode;
  onSetConversationGroupMode: (mode: ConversationGroupMode) => void;
  showConversationTags: boolean;
  onSetShowConversationTags: (show: boolean) => void;
  shortcutPlatform: string;
  shortcuts: ResolvedShortcuts;
  onSetShortcut: (actionId: string, binding: string | null) => void;
  onResetShortcut: (actionId: string) => void;
  onResetAllShortcuts: () => void;
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
  onConnectServer: (profile: ServerProfile) => Promise<ActionResult>;
  pluginId: string | null;
  onPluginIdChange: (pluginId: string | null) => void;
  pluginUpdateCount: number;
  onPluginUpdateCountChange: (count: number) => void;
  onStartPluginDevelopment?: () => Promise<ActionResult | void>;
}) {
  const language = useLanguagePreference();
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontsLoading, setFontsLoading] = useState(true);
  const [fontsError, setFontsError] = useState<string | null>(null);
  const themePacks = useMemo(() => collectThemePacks(snapshot.plugins), [snapshot.plugins]);
  const activeColorTheme = useMemo(
    () => resolveColorTheme(themePacks, colorThemeId, theme),
    [themePacks, colorThemeId, theme],
  );

  useEffect(() => {
    if (!open || api.platform === "android") return;
    let alive = true;
    setFontsLoading(true);
    setFontsError(null);
    api.getSystemFonts().then(
      (result) => {
        if (!alive) return;
        setSystemFonts(Array.isArray(result.fonts) ? result.fonts : []);
        setFontsError(result.ok ? null : result.error || t("Failed to read system fonts"));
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

  const android = api.platform === "android";
  if (!open) return null;
  return (
    <Modal
      title={t("ACP Remote Settings")}
      onClose={onClose}
      settings
      footer={!android &&
        <button type="button" className="btn" data-guide="close-settings" onClick={onClose}>
          {t("Close")}
        </button>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t("Settings categories")}>
          <button
            type="button"
            className={`settings-nav-item ${tab === "appearance" ? "active" : ""}`}
            aria-current={tab === "appearance" ? "page" : undefined}
            onClick={() => onTabChange("appearance")}
          >
            <Palette size={14} />
            {t(SETTINGS_TITLES.appearance)}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "conversations" ? "active" : ""}`}
            aria-current={tab === "conversations" ? "page" : undefined}
            onClick={() => onTabChange("conversations")}
          >
            <MessageSquare size={14} />
            {t(SETTINGS_TITLES.conversations)}
          </button>
          <button
            type="button"
            className={`settings-nav-item ${tab === "language" ? "active" : ""}`}
            aria-current={tab === "language" ? "page" : undefined}
            onClick={() => onTabChange("language")}
          >
            <Languages size={14} />
            {t(SETTINGS_TITLES.language)}
          </button>
          {!android && <>
            <button
              type="button"
              className={`settings-nav-item ${tab === "shortcuts" ? "active" : ""}`}
              aria-current={tab === "shortcuts" ? "page" : undefined}
              onClick={() => onTabChange("shortcuts")}
            >
              <Keyboard size={14} />
              {t(SETTINGS_TITLES.shortcuts)}
            </button>
            <button
              type="button"
              className={`settings-nav-item ${tab === "network" ? "active" : ""}`}
              aria-current={tab === "network" ? "page" : undefined}
              onClick={() => onTabChange("network")}
            >
              <Globe size={14} />
              {t(SETTINGS_TITLES.network)}
            </button>
            <button
              type="button"
              data-guide="servers"
              className={`settings-nav-item ${tab === "servers" ? "active" : ""}`}
              aria-current={tab === "servers" ? "page" : undefined}
              onClick={() => onTabChange("servers")}
            >
              <Server size={14} />
              {t(SETTINGS_TITLES.servers)}
            </button>
          </>}
          <button
            type="button"
            className={`settings-nav-item ${tab === "peers" ? "active" : ""}`}
            aria-current={tab === "peers" ? "page" : undefined}
            onClick={() => onTabChange("peers")}
          >
            <Laptop size={14} />
            {android ? t("Sharing") : t(SETTINGS_TITLES.peers)}
          </button>
          <button
            type="button"
            data-guide="plugins"
            className={`settings-nav-item ${tab === "plugins" ? "active" : ""}`}
            aria-current={tab === "plugins" ? "page" : undefined}
            onClick={() => onTabChange("plugins")}
          >
            <Puzzle size={14} />
            {t(SETTINGS_TITLES.plugins)}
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
            {android ? t("About") : t(SETTINGS_TITLES.about)}
          </button>
        </nav>
        <div className="settings-pane">
          <div className="settings-pane-body" key={tab}>
            {tab === "conversations" ? (
              <div className="settings-rows no-dividers">
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">{t("Conversation organization")}</div>
                  </div>
                  <div className="setting-row-control">
                    <Dropdown
                      className="select"
                      value={conversationGroupMode}
                      onChange={(value) => onSetConversationGroupMode(value as ConversationGroupMode)}
                      ariaLabel={t("Conversation organization")}
                      options={[
                        { value: "workspace", label: t("Workspaces") },
                        { value: "workspace-tag", label: t("Workspaces · tags") },
                        { value: "tag-workspace", label: t("Tags · workspaces") },
                      ]}
                    />
                  </div>
                </div>
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">{t("Show conversation tags")}</div>
                  </div>
                  <div className="setting-row-control">
                    <input
                      type="checkbox"
                      className="settings-checkbox"
                      checked={showConversationTags}
                      aria-label={t("Show conversation tags")}
                      onChange={(event) => onSetShowConversationTags(event.target.checked)}
                    />
                  </div>
                </div>
                <ThinkingIndicatorSettings
                  value={thinkingIndicator}
                  onChange={onSetThinkingIndicator}
                />
              </div>
            ) : tab === "appearance" ? (
              <div className="settings-rows no-dividers">
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">{t("Theme")}</div>
                  </div>
                  <div className="setting-row-control">
                    <div className="segmented" role="group" aria-label={t("Theme")}>
                      <button
                        type="button"
                        className={theme === "light" ? "active" : ""}
                        aria-pressed={theme === "light"}
                        onClick={() => onSetTheme("light")}
                      >
                        {t("Light")}
                      </button>
                      <button
                        type="button"
                        className={theme === "dark" ? "active" : ""}
                        aria-pressed={theme === "dark"}
                        onClick={() => onSetTheme("dark")}
                      >
                        {t("Dark")}
                      </button>
                    </div>
                  </div>
                </div>
                {themePacks.length > 0 || !android ? (
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <div className="setting-row-label">{t("Color theme")}</div>
                      {activeColorTheme ? (
                        <div className="setting-row-hint">
                          {themeCurrentLabel(activeColorTheme.pack, activeColorTheme.variant)}
                        </div>
                      ) : colorThemeId ? (
                        <div className="setting-row-hint warn">
                          {t("The selected theme is unavailable; using the default theme.")}
                        </div>
                      ) : null}
                    </div>
                    <div className="setting-row-control">
                      <Dropdown
                        className="select"
                        value={activeColorTheme ? colorThemeId : ""}
                        onChange={(value) => onSetColorTheme(value)}
                        ariaLabel={t("Color theme")}
                        options={[
                          { value: "", label: t("Default") },
                          ...themePacks.map((pack) => ({
                            value: themePackKey(pack),
                            label: pack.name,
                          })),
                        ]}
                      />
                    </div>
                  </div>
                ) : null}
                {!android ? (
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <div className="setting-row-label">{t("Font")}</div>
                    </div>
                    <div className="setting-row-control">
                      <FontPicker
                        value={fontFamily}
                        fonts={systemFonts}
                        loading={fontsLoading}
                        error={fontsError}
                        onChange={onSetFontFamily}
                      />
                    </div>
                  </div>
                ) : null}
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">{t("Font size")}</div>
                  </div>
                  <div className="setting-row-control">
                    <Dropdown
                      className="select"
                      value={String(fontSize)}
                      onChange={(value) => onSetFontSize(Number(value))}
                      ariaLabel={t("Interface font size")}
                      options={FONT_SIZE_OPTIONS.map((size) => ({
                        value: String(size),
                        label: size === 14 ? t("{size} px (Default)", { size }) : `${size} px`,
                      }))}
                    />
                  </div>
                </div>
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">
                      {t("Harness marker")}
                    </div>
                  </div>
                  <div className="setting-row-control">
                    <Dropdown
                      className="select"
                      value={harnessMarker}
                      onChange={(value) => onSetHarnessMarker(normalizeHarnessMarker(value))}
                      ariaLabel={t("Harness marker")}
                      options={[
                        { value: "color", label: t("Color bars") },
                        { value: "icon", label: t("Official icons") },
                      ]}
                    />
                  </div>
                </div>
              </div>
            ) : null}
            {tab === "language" ? (
              <div className="settings-rows">
                <div className="setting-row">
                  <div className="setting-row-copy">
                    <div className="setting-row-label">{t("Interface language")}</div>
                  </div>
                  <div className="setting-row-control">
                    <Dropdown
                      className="select"
                      value={language}
                      onChange={(value) => {
                        if (value === "system" || value === "en" || value === "zh-CN") {
                          setLanguagePreference(value);
                        }
                      }}
                      ariaLabel={t("Interface language")}
                      options={[
                        { value: "system", label: t("Follow system") },
                        { value: "zh-CN", label: "简体中文" },
                        { value: "en", label: "English" },
                      ]}
                    />
                  </div>
                </div>
              </div>
            ) : null}
            {tab === "shortcuts" ? (
              <ShortcutsSettingsPage
                platform={shortcutPlatform}
                shortcuts={shortcuts}
                onSetShortcut={onSetShortcut}
                onResetShortcut={onResetShortcut}
                onResetAllShortcuts={onResetAllShortcuts}
              />
            ) : null}
            {tab === "network" ? (
              <NetworkSettingsPage snapshot={snapshot} api={api} />
            ) : null}
            {tab === "servers" ? (
              <ServerSettingsPage snapshot={snapshot} onConnect={onConnectServer} />
            ) : null}
            {tab === "peers" ? <PeerSettingsPage snapshot={snapshot} api={api} onDone={onClose} /> : null}
            {tab === "plugins" && android ? <AndroidPlugins
              plugins={snapshot.plugins || []}
              api={api}
              selectedPluginId={pluginId}
              onSelectPluginId={onPluginIdChange}
            /> : tab === "plugins" ? (
              <PluginSettingsPage
                snapshot={snapshot}
                api={api}
                selectedPluginId={pluginId}
                onSelectPluginId={onPluginIdChange}
                onPluginUpdateCountChange={onPluginUpdateCountChange}
                onStartPluginDevelopment={onStartPluginDevelopment}
              />
            ) : null}
            {tab === "about" ? (
              <>
                <UpdateSettingsPage api={api} />
                <div className="settings-rows no-dividers about-links">
                  {!android && (
                    <div className="setting-row">
                      <div className="setting-row-copy">
                        <div className="setting-row-label">{t("First steps")}</div>
                      </div>
                      <div className="setting-row-control">
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => { onClose(); startTutorial(); }}
                        >
                          <Sparkles size={13} />
                          {t("Guides")}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <div className="setting-row-label">{t("Downloads")}</div>
                    </div>
                    <div className="setting-row-control">
                      <button
                        type="button"
                        className="btn ghost sm"
                        onClick={() => void api.openExternal(DOWNLOADS_URL)}
                      >
                        <ExternalLink size={13} />
                        {t("Open downloads page")}
                      </button>
                    </div>
                  </div>
                </div>
                <div className="settings-license">
                  ACP Remote by Hifive (
                  <a
                    className="inline-link"
                    href="https://github.com/Hifive55555"
                    onClick={(event) => {
                      event.preventDefault();
                      void api.openExternal("https://github.com/Hifive55555");
                    }}
                  >
                    https://github.com/Hifive55555
                  </a>
                  )
                  <p>
                    {t("Licensed for personal, non-commercial learning only, including non-commercial classroom use and academic research by individuals. Commercial or organizational use requires written permission. See LICENSE for details.")}
                  </p>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
