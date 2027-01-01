import { AndroidPlugins } from "./AndroidPlugins";
import { Globe, Info, Keyboard, Languages, Laptop, Palette, Puzzle, Server, Sparkles, MessageSquare } from "lucide-react";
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
import { UpdateSettingsPage } from "./UpdateSettingsPage";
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
        <button className="btn" data-guide="close-settings" onClick={onClose}>
          {t("Done")}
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
          <div className="settings-pane-head">
            <div className="settings-pane-title">{t(SETTINGS_TITLES[tab])}</div>
          </div>
          <div className="settings-pane-body" key={tab}>
            {tab === "conversations" ? (
              <>
                <div className="field">
                  <div className="field-label">{t("Conversation organization")}</div>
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
                  <div className="field-hint">
                    {t("This controls how conversations are grouped in the sidebar.")}
                  </div>
                </div>
                <div className="field">
                  <label className="setting-checkbox">
                    <input
                      type="checkbox"
                      checked={showConversationTags}
                      onChange={(event) => onSetShowConversationTags(event.target.checked)}
                    />
                    <span>{t("Show tags under conversation rows")}</span>
                  </label>
                  <div className="field-hint">
                    {t("When enabled, tags appear below each conversation in the sidebar. Tag filtering and grouping still work when hidden.")}
                  </div>
                </div>
                <ThinkingIndicatorSettings
                  value={thinkingIndicator}
                  onChange={onSetThinkingIndicator}
                />
              </>
            ) : tab === "appearance" ? (
              <>
                <div className="field">
                  <div className="field-label">{t("Theme")}</div>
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
                  <div className="field-hint">
                    {t("You can also click the moon / sun icon at the bottom right of the sidebar to switch quickly.")}
                  </div>
                </div>
                {(themePacks.length > 0 || !android) && <>
                  <div className="field">
                    <div className="field-label">{t("Color theme")}</div>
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
                    <div className="field-hint">
                      {activeColorTheme
                        ? themeCurrentLabel(activeColorTheme.pack, activeColorTheme.variant)
                        : colorThemeId
                          ? t("The selected theme is unavailable; using the default theme.")
                          : t("Theme plugins can provide light and dark variants; the app picks the variant matching the current appearance mode.")}
                    </div>
                  </div>
                </>}
                {!android && <>
                  <div className="field">
                    <div className="field-label">{t("Font")}</div>
                    <FontPicker
                      value={fontFamily}
                      fonts={systemFonts}
                      loading={fontsLoading}
                      error={fontsError}
                      onChange={onSetFontFamily}
                    />
                    <div className="field-hint">
                      {t("Search and choose from installed system fonts, or use a preset. Code and logs still use a monospace font.")}
                    </div>
                  </div>
                </>}
                <div className="field">
                  <div className="field-label">{t("Font size")}</div>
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
                  <div className="field-hint">
                    {t("Scales interface text proportionally; window layout widths stay the same.")}
                  </div>
                </div>
                <div className="field">
                  <div className="field-label">{t("Harness marker in conversation list")}</div>
                  <Dropdown
                    className="select"
                    value={harnessMarker}
                    onChange={(value) => onSetHarnessMarker(normalizeHarnessMarker(value))}
                    ariaLabel={t("Harness marker in conversation list")}
                    options={[
                      { value: "color", label: t("Color bars") },
                      { value: "icon", label: t("Official icons") },
                    ]}
                  />
                </div>
              </>
            ) : null}
            {tab === "language" ? (
              <div className="field">
                <div className="field-label">{t("Interface language")}</div>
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
                <div className="field-hint">
                  {t("Choose the language for ACP Remote menus and settings. Conversations keep their original language.")}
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
              />
            ) : null}
            {tab === "about" ? (
              <>
                <UpdateSettingsPage api={api} />
                {!android && (
                  <div className="field">
                    <div className="field-label">{t("First steps")}</div>
                    <div className="field-hint">
                      {t("Explore the workspace or choose a feature to learn step by step.")}
                    </div>
                    <div>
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
                <div className="field">
                  <div className="field-label">{t("License")}</div>
                  <div className="field-hint">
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
                  </div>
                  <div className="field-hint">
                    {t("Licensed for personal, non-commercial learning only, including non-commercial classroom use and academic research by individuals. Commercial or organizational use requires written permission. See LICENSE for details.")}
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
