import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from "electron";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { Controller } from "./lib/controller.mjs";
import { createUpdateManager } from "./lib/updater.mjs";
import { classifyError } from "./lib/error-info.mjs";
import { DraftStore } from "./lib/drafts.mjs";
import { zoomActionForInput, zoomLevelForAction } from "./lib/zoom-shortcuts.mjs";
import { listSystemFonts } from "./lib/system-fonts.mjs";
import {
  buildContentSecurityPolicy,
  isAllowedNavigation,
  isHttpUrl,
} from "./lib/security-policy.mjs";
import { resolveLocale } from "./lib/locale.mjs";
import { setLocale, t } from "./lib/i18n.mjs";
import {
  validateProfile,
  validateId,
  validateOptionalId,
  validateCreateConversation,
  validateSwitchHostPayload,
  validatePromptPayload,
  validatePermissionPayload,
  validateQuestionPayload,
  validateSetOptionPayload,
  validateRenamePayload,
  validateOpenExternalUrl,
  validatePeerPairPayload,
  validateConfirmPairPayload,
  validatePeerApprovePayload,
  validatePeerSettingsPatch,
  validateCreateSharedConversationPayload,
  validatePluginTogglePayload,
  validatePluginViewPayload,
  validatePluginActionPayload,
  validatePluginMarketPayload,
  validateConversationHistoryOptions,
  validateWorkspaceListPayload,
  validateWorkspaceReadPayload,
  validateMessageAttachmentPayload,
  validateDraftPayload,
} from "./lib/ipc-input.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(__dirname);
/** Packaged builds ship the icon as an extra resource; dev uses the repo asset. */
const windowIcon = app.isPackaged
  ? join(process.resourcesPath, "icon.png")
  : join(projectRoot, "build", "icon.png");
/** Vite dev server URL in development; absent in packaged builds. */
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || null;

app.setName("ACP Remote");

let controller = null;
let mainWindow = null;
let updateManager = null;
let draftStore = null;
/** Interface locale resolved from the system language list at startup. */
let appLocale = "en";

/** System display languages in preference order (Electron, best effort). */
function systemLanguages() {
  const languages = [];
  // ACP_REMOTE_LOCALE is an explicit development/testing override; it wins
  // over the system list when it names a supported language.
  if (process.env.ACP_REMOTE_LOCALE) languages.push(process.env.ACP_REMOTE_LOCALE);
  try {
    const preferred = app.getPreferredSystemLanguages();
    if (Array.isArray(preferred)) languages.push(...preferred);
  } catch {
    /* not supported on every platform/version */
  }
  try {
    const locale = app.getLocale();
    if (locale) languages.push(locale);
  } catch {
    /* fall through to the default locale */
  }
  return [...new Set(languages.filter((value) => typeof value === "string" && value))];
}

function stateDir() {
  if (process.env.ACP_REMOTE_STATE_DIR) return process.env.ACP_REMOTE_STATE_DIR;
  return app.getPath("userData");
}

/**
 * Enforce Content-Security-Policy on the main frame. A response header is used
 * instead of an index.html meta tag so the dev server and the packaged
 * file:// build can share the same code with different policies.
 */
function installContentSecurityPolicy() {
  const policy = buildContentSecurityPolicy({ devServerUrl: DEV_SERVER_URL });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = { ...(details.responseHeaders || {}) };
    if (details.resourceType === "mainFrame") {
      for (const key of Object.keys(responseHeaders)) {
        if (key.toLowerCase() === "content-security-policy") delete responseHeaders[key];
      }
      responseHeaders["Content-Security-Policy"] = [policy];
    }
    callback({ responseHeaders });
  });
}

function guardNavigation(webContents) {
  const allow = (url) => isAllowedNavigation(url, { devServerUrl: DEV_SERVER_URL });
  webContents.on("will-navigate", (event, url) => {
    if (!allow(url)) event.preventDefault();
  });
  webContents.on("will-redirect", (event, url) => {
    if (!allow(url)) event.preventDefault();
  });
  // The renderer never needs webviews.
  webContents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    // Narrow windows show the conversation or one full-width sidebar.
    minWidth: 320,
    minHeight: 640,
    show: false,
    title: "ACP Remote",
    icon: windowIcon,
    backgroundColor: "#f7f7f5",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  guardNavigation(mainWindow.webContents);
  mainWindow.webContents.on("before-input-event", (event, input) => {
    const action = zoomActionForInput(input);
    if (!action) return;
    event.preventDefault();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const contents = mainWindow.webContents;
    contents.setZoomLevel(zoomLevelForAction(contents.getZoomLevel(), action));
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(join(projectRoot, "dist", "index.html"));
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function registerIpc() {
  // The renderer resolves the interface language from the system preferences
  // before its first paint. A synchronous reply is fine here: it is a tiny
  // startup read and avoids a flash of the wrong language.
  ipcMain.on("app:systemLanguages", (event) => {
    event.returnValue = systemLanguages();
  });
  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (_event, ...args) => {
      try {
        const result = await fn(...args);
        if (
          result &&
          typeof result === "object" &&
          result.ok === false &&
          typeof result.error === "string" &&
          !result.errorInfo
        ) {
          return {
            ...result,
            errorInfo: classifyError(result.error, result.errorCode || null, appLocale),
          };
        }
        return result;
      } catch (error) {
        const message = error?.message ? String(error.message) : String(error);
        return {
          ok: false,
          error: message,
          errorInfo: classifyError(error, error?.code || null, appLocale),
        };
      }
    });
  };

  handle("app:state", () => controller.getRendererSnapshot());
  handle("drafts:get", () => {
    if (!draftStore) draftStore = new DraftStore(join(stateDir(), "drafts.json"));
    return { ok: true, drafts: draftStore.snapshot() };
  });
  handle("app:fonts", () => listSystemFonts());
  handle("drafts:set", (payload) => {
    const draft = validateDraftPayload(payload);
    if (!draftStore) draftStore = new DraftStore(join(stateDir(), "drafts.json"));
    return draftStore.set(draft.conversationId, draft.shared, draft.text);
  });
  handle("conversation:getMessages", (conversationId, options) =>
    controller.getConversationMessages(
      validateId(conversationId, t("conversation ID")),
      validateConversationHistoryOptions(options),
    ),
  );
  handle("host:connect", (profile) => controller.connectProfile(validateProfile(profile)));
  handle("host:disconnect", (profileId) =>
    controller.disconnect(validateOptionalId(profileId, t("server ID"))),
  );
  handle("host:refresh", (profileId) =>
    controller.refreshHarnesses(validateOptionalId(profileId, t("server ID"))),
  );
  handle("conversation:create", (opts) =>
    controller.createConversation(validateCreateConversation(opts)),
  );
  handle("workspace:list", (payload) => {
    const { conversationId, path } = validateWorkspaceListPayload(payload);
    return controller.listWorkspaceFiles(conversationId, path);
  });
  handle("workspace:read", (payload) => {
    const { conversationId, path } = validateWorkspaceReadPayload(payload);
    return controller.readWorkspaceFile(conversationId, path);
  });
  handle("workspace:reveal", async (payload) => {
    const { conversationId, path } = validateWorkspaceReadPayload(payload);
    const result = await controller.resolveWorkspaceFileForReveal(conversationId, path);
    if (!result.ok || !result.path) return result;
    shell.showItemInFolder(result.path);
    return { ok: true };
  });
  handle("message:readAttachment", (payload) => {
    const { conversationId, attachmentId } = validateMessageAttachmentPayload(payload);
    return controller.readMessageAttachment(conversationId, attachmentId);
  });
  handle("conversation:switchHost", (payload) => {
    const { conversationId, profileId } = validateSwitchHostPayload(payload);
    return controller.switchConversationHost(conversationId, profileId);
  });
  handle("conversation:connect", (conversationId) =>
    controller.connectSession(validateId(conversationId, t("conversation ID"))),
  );
  handle("conversation:prompt", (payload) => {
    const { conversationId, text, attachments } = validatePromptPayload(payload);
    return controller.sendPrompt(conversationId, text, attachments);
  });
  handle("conversation:cancel", (conversationId) =>
    controller.cancelTurn(validateId(conversationId, t("conversation ID"))),
  );
  handle("conversation:permission", (payload) => {
    const { conversationId, requestId, optionId } = validatePermissionPayload(payload);
    return controller.replyPermission(conversationId, requestId, optionId);
  });
  handle("conversation:question", (payload) => {
    const { conversationId, requestId, action, content } = validateQuestionPayload(payload);
    return controller.replyQuestion(conversationId, requestId, action, content);
  });
  handle("conversation:setOption", (payload) => {
    const { conversationId, configId, value } = validateSetOptionPayload(payload);
    return controller.setOption(conversationId, configId, value);
  });
  handle("conversation:delete", (conversationId) =>
    controller.deleteConversation(validateId(conversationId, t("conversation ID"))),
  );
  handle("conversation:rename", (payload) => {
    const { conversationId, title } = validateRenamePayload(payload);
    return controller.renameConversation(conversationId, title);
  });
  handle("plugin:setEnabled", (payload) => {
    const { pluginId, enabled } = validatePluginTogglePayload(payload);
    return controller.setPluginEnabled(pluginId, enabled);
  });
  handle("plugin:reload", () => controller.reloadPlugins());
  handle("plugin:panel", (payload) => {
    const { pluginId, panelId, input } = validatePluginViewPayload(payload, "panel");
    return controller.renderPluginPanel(pluginId, panelId, input);
  });
  handle("plugin:panelAction", (payload) => {
    const { pluginId, panelId, action, input } = validatePluginActionPayload(payload, { kind: "panel" });
    return controller.pluginPanelAction(pluginId, panelId, action, input);
  });
  handle("plugin:sidebar", (payload) => {
    const { pluginId, sidebarId, input } = validatePluginViewPayload(payload, "sidebar");
    return controller.renderPluginSidebar(pluginId, sidebarId, input);
  });
  handle("plugin:sidebarAction", (payload) => {
    const { pluginId, sidebarId, action, input } = validatePluginActionPayload(payload, { kind: "sidebar" });
    return controller.pluginSidebarAction(pluginId, sidebarId, action, input);
  });
  handle("plugin:pet", (payload) => {
    const { pluginId, petId, input } = validatePluginViewPayload(payload, "pet");
    return controller.renderPluginPet(pluginId, petId, input);
  });
  handle("plugin:petAction", (payload) => {
    const { pluginId, petId, action, input } = validatePluginActionPayload(payload, { kind: "pet" });
    return controller.pluginPetAction(pluginId, petId, action, input);
  });
  handle("plugin:connections", (payload) => {
    const { pluginId, connectionId, input } = validatePluginViewPayload(payload, "connection");
    return controller.renderPluginConnections(pluginId, connectionId, input);
  });
  handle("plugin:connectionAction", (payload) => {
    const { pluginId, connectionId, action, input } = validatePluginActionPayload(payload, { kind: "connection" });
    return controller.pluginConnectionAction(pluginId, connectionId, action, input);
  });
  handle("plugin:settings", (payload) => {
    const { pluginId, settingsId, input } = validatePluginViewPayload(payload, "settings");
    return controller.renderPluginSettings(pluginId, settingsId, input);
  });
  handle("plugin:settingsAction", (payload) => {
    const { pluginId, settingsId, action, input } = validatePluginActionPayload(payload, {
      kind: "settings",
    });
    return controller.pluginSettingsAction(pluginId, settingsId, action, input);
  });
  handle("plugin:marketList", () => controller.listPluginMarket());
  handle("plugin:marketInstall", (payload) =>
    controller.installPluginFromMarket(validatePluginMarketPayload(payload)),
  );
  handle("plugin:marketUpdate", (payload) =>
    controller.updatePluginFromMarket(validatePluginMarketPayload(payload)),
  );
  handle("app:updateState", () => updateManager?.getState() ?? null);
  handle("app:updateCheck", () => updateManager?.check() ?? { ok: false, error: t("Update service unavailable") });
  handle("app:updateDownload", () => updateManager?.download() ?? { ok: false, error: t("Update service unavailable") });
  handle("app:updateInstall", () => updateManager?.install() ?? { ok: false, error: t("Update service unavailable") });
  handle("peer:scan", () => controller.scanPeers());
  handle("peer:beginPair", (input) =>
    controller.beginPeerPair(validatePeerPairPayload(input)),
  );
  handle("peer:confirmPair", (input) =>
    controller.confirmPeerPair(validateConfirmPairPayload(input)),
  );
  handle("peer:approvePairing", (pairingId) =>
    controller.approvePeerPairing(validateId(pairingId, t("pairing ID"))),
  );
  handle("peer:rejectPairing", (pairingId) =>
    controller.rejectPeerPairing(validateId(pairingId, t("pairing ID"))),
  );
  handle("peer:connect", (peerId) => controller.connectPeer(validateId(peerId, t("computer ID"))));
  handle("peer:disconnect", (peerId) => controller.disconnectPeer(validateId(peerId, t("computer ID"))));
  handle("peer:disconnectIncoming", (peerId) =>
    controller.disconnectIncomingPeer(validateId(peerId, t("computer ID"))),
  );
  handle("peer:reconnectIncoming", (peerId) =>
    controller.reconnectIncomingPeer(validateId(peerId, t("computer ID"))),
  );
  handle("peer:unpair", (peerId) => controller.unpairPeer(validateId(peerId, t("computer ID"))));
  handle("peer:setApprove", (payload) => {
    const { peerId, approve } = validatePeerApprovePayload(payload);
    return controller.setPeerApprove(peerId, approve);
  });
  handle("peer:setSettings", (patch) =>
    controller.setPeerSettings(validatePeerSettingsPatch(patch)),
  );
  handle("peer:createConversation", (input) =>
    controller.createSharedConversation(validateCreateSharedConversationPayload(input)),
  );
  handle("app:pickDirectory", async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: t("Choose a local workspace"),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  handle("app:openExternal", async (url) => {
    const target = validateOpenExternalUrl(url);
    await shell.openExternal(target);
    return { ok: true };
  });
}

/**
 * Create the update manager used by the settings UI. electron-updater is
 * loaded only when the app is packaged and can actually update itself
 * (Windows nsis / Linux AppImage), so development and .deb runs never load
 * the updater dependency; they still get a manager reporting `unsupported`.
 */
async function createUpdaterManager() {
  const autoUpdater = await loadAutoUpdater();
  updateManager = createUpdateManager({
    autoUpdater,
    dialog,
    getWindow: () => mainWindow,
    app,
    isPackaged: app.isPackaged,
  });
  updateManager.onState((updateState) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("update-state", updateState);
  });
  return updateManager;
}

function fallbackAutoUpdater() {
  const unavailable = async () => {
    throw new Error(t("electron-updater is unavailable"));
  };
  return {
    on() {},
    removeListener() {},
    checkForUpdates: unavailable,
    downloadUpdate: unavailable,
    quitAndInstall() {
      throw new Error(t("electron-updater is unavailable"));
    },
  };
}

async function loadAutoUpdater() {
  if (!app.isPackaged) return fallbackAutoUpdater();
  if (process.platform === "linux" && !process.env.APPIMAGE) return fallbackAutoUpdater();
  if (process.env.ACP_REMOTE_DISABLE_UPDATER === "1") return fallbackAutoUpdater();
  if (process.platform !== "win32" && process.platform !== "linux") return fallbackAutoUpdater();
  try {
    const { default: updater } = await import("electron-updater");
    return updater.autoUpdater;
  } catch (error) {
    console.error(`[updater] failed to load electron-updater: ${error?.message || error}`);
    return fallbackAutoUpdater();
  }
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    appLocale = resolveLocale(systemLanguages());
    setLocale(appLocale);
    // Local hosts and the plugin extension host inherit the resolved locale.
    process.env.ACP_REMOTE_LOCALE = appLocale;
    mkdirSync(stateDir(), { recursive: true });
    installContentSecurityPolicy();
    let pluginSecretCodec = null;
    try {
      if (safeStorage.isEncryptionAvailable()) {
        pluginSecretCodec = {
          encrypt: (text) => safeStorage.encryptString(text).toString("base64"),
          decrypt: (text) => safeStorage.decryptString(Buffer.from(text, "base64")),
        };
      }
    } catch {
      /* fall back to the 0600 file store when the OS keyring is unavailable */
    }
    // In a packaged app the host script is shipped as an extra resource so it
    // can be executed as a real file (and uploaded over SSH); in development it
    // lives in the project's host/ directory.
    controller = new Controller({
      statePath: join(stateDir(), "state.json"),
      hostScriptPath: app.isPackaged
        ? join(process.resourcesPath, "host", "host.mjs")
        : join(projectRoot, "host", "host.mjs"),
      pluginHostScriptPath: app.isPackaged
        ? join(process.resourcesPath, "plugin-host", "plugin-host.mjs")
        : join(__dirname, "lib", "plugin-host.mjs"),
      pluginMarketUrl: process.env.ACP_REMOTE_PLUGIN_MARKET_URL || undefined,
      pluginSecretCodec,
      locale: appLocale,
      harnessAutoSetup: true,
    });
    draftStore = new DraftStore(join(stateDir(), "drafts.json"));
    controller.on("state", (snapshot) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("state", snapshot);
    });
    controller.on("conversation-message", (event) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send("conversation-message", event);
    });
    controller.load();
    Promise.resolve(controller.autoConnectPeers?.()).catch(() => {});
    await createUpdaterManager();
    registerIpc();
    createWindow();

    if (process.env.ACP_REMOTE_NO_AUTOCONNECT !== "1") {
      controller.autoConnect().catch(() => {});
    }
  });

  app.on("before-quit", () => {
    try {
      controller?.dispose();
    } catch {
      /* ignore */
    }
    try {
      updateManager?.dispose();
    } catch {
      /* ignore */
    }
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
