import {gateway,disconnectGateway} from "../gateway/native.mjs";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, safeStorage, session, shell } from "electron";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, statSync } from "node:fs";
import { Controller } from "./lib/controller.mjs";
import { createUpdateManager } from "./lib/updater.mjs";
import { classifyError } from "./lib/error-info.mjs";
import { DraftStore } from "./lib/drafts.mjs";
import {
  DEFAULT_PLUGIN_WORKSPACE,
  preparePluginDevWorkspace,
} from "./lib/plugin-dev.mjs";
import { zoomActionForInput, zoomLevelForAction } from "./lib/zoom-shortcuts.mjs";
import { listSystemFonts } from "./lib/system-fonts.mjs";
import { createAutomation } from "./lib/automation.mjs";
import { applyWindowControl, windowStateOf } from "./lib/window-controls.mjs";
import {
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  WINDOW_STATE_SAVE_DEBOUNCE_MS,
  captureWindowState,
  isWaylandSession,
  readWindowState,
  resolveWindowPlacement,
  writeWindowState,
} from "./lib/window-state.mjs";
import {
  buildContentSecurityPolicy,
  isAllowedNavigation,
  isHttpUrl,
} from "./lib/security-policy.mjs";
import { matchLocale, resolveLocale } from "./lib/locale.mjs";
import { setLocale, t } from "./lib/i18n.mjs";
import {
  validateProfile,
  validateId,
  validateOptionalId,
  validateCreateConversation,
  validateConfigureNewConversationPayload,
  validateSwitchHostPayload,
  validateForkConversationPayload,
  validatePromptPayload,
  validatePermissionPayload,
  validateQuestionPayload,
  validateSetOptionPayload,
  validateRenamePayload,
  validateSetPinnedPayload,
  validateContinuePayload,
  validateOpenExternalUrl,
  validatePeerPairPayload,
  validateConfirmPairPayload,
  validatePeerApprovePayload,
  validatePeerSettingsPatch,
  validateCreateSharedConversationPayload,
  validateConfigureSharedConversationPayload,
  validatePluginTogglePayload,
  validatePluginViewPayload,
  validatePluginActionPayload,
  validatePluginMarketPayload,
  validatePluginMarketBatchPayload,
  validateConversationHistoryOptions,
  validateWorkspaceListPayload,
  validateDraftWorkspaceListPayload,
  validateWorkspaceReadPayload,
  validateWorkspaceGitLocationsPayload,
  validateWorkspaceGitPayload,
  validateWorkspaceGitLogPayload,
  validateWorkspaceGitShowPayload,
  validateWorkspaceGitDiffPayload,
  validateWorkspaceGitTurnDiffPayload,
  validateMessageAttachmentPayload,
  validateDraftPayload,
  validateNetworkProxySettings,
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
/** Electron screen bridge, loaded lazily after app ready (and absent in mocks). */
let electronScreen = null;
/** Interface locale resolved from the system language list at startup. */
let appLocale = "en";
/** Launch-time ACP_REMOTE_LOCALE override; never overwritten by UI switches. */
const launchLocaleOverride = matchLocale(process.env.ACP_REMOTE_LOCALE);
let dialogBridge = dialog;
let shellBridge = shell;
let automation = null;

/** System display languages in preference order (Electron, best effort). */
function systemLanguages() {
  const languages = [];
  // Only the launch-time override is part of the system language list. The
  // current UI locale must not leak in, otherwise a renderer reload would make
  // "Follow system" resolve to the previously selected language.
  if (launchLocaleOverride) languages.push(launchLocaleOverride);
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

/**
 * Remove Electron's hidden default menu accelerators (Reload, DevTools, ...)
 * in packaged runs so they cannot steal custom shortcuts. Development keeps a
 * small View menu for reloading and inspecting the renderer.
 */
function configureApplicationMenu() {
  if (!DEV_SERVER_URL) {
    Menu.setApplicationMenu(null);
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "View",
        submenu: [
          { role: "reload" },
          { role: "forceReload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "togglefullscreen" },
        ],
      },
    ]),
  );
}

function createWindow() {
  const windowStatePath = join(stateDir(), "window-state.json");
  const savedWindowState = readWindowState(windowStatePath);
  const wayland = isWaylandSession(process.env, process.platform);
  let displays = [];
  let primaryDisplay = null;
  try {
    displays = electronScreen?.getAllDisplays?.() ?? [];
    primaryDisplay = electronScreen?.getPrimaryDisplay?.() ?? null;
  } catch {
    /* screen is unavailable before app ready or in headless environments */
  }
  const placement = resolveWindowPlacement(savedWindowState, {
    displays,
    primary: primaryDisplay,
    wayland,
  });
  mainWindow = new BrowserWindow({
    width: placement.bounds.width,
    height: placement.bounds.height,
    ...(typeof placement.bounds.x === "number" ? { x: placement.bounds.x } : {}),
    ...(typeof placement.bounds.y === "number" ? { y: placement.bounds.y } : {}),
    // Narrow windows show the conversation or one full-width sidebar.
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    title: "ACP Remote",
    icon: windowIcon,
    backgroundColor: "#f7f7f5",
    // The renderer draws its own titlebar and window controls.
    frame: false,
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
  const persistWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const state = captureWindowState(mainWindow);
    if (state) writeWindowState(windowStatePath, state);
  };
  let windowStateTimer = null;
  const scheduleWindowStateSave = () => {
    if (windowStateTimer) clearTimeout(windowStateTimer);
    windowStateTimer = setTimeout(() => {
      windowStateTimer = null;
      persistWindowState();
    }, WINDOW_STATE_SAVE_DEBOUNCE_MS);
  };
  for (const eventName of [
    "resize",
    "move",
    "maximize",
    "unmaximize",
    "enter-full-screen",
    "leave-full-screen",
  ]) {
    mainWindow.on(eventName, scheduleWindowStateSave);
  }
  mainWindow.on("close", () => {
    if (windowStateTimer) {
      clearTimeout(windowStateTimer);
      windowStateTimer = null;
    }
    persistWindowState();
  });
  const restoreWindowMode = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (placement.fullscreen) {
      if (!mainWindow.isFullScreen()) mainWindow.setFullScreen(true);
    } else if (placement.maximized) {
      if (!mainWindow.isMaximized()) mainWindow.maximize();
    }
  };
  mainWindow.once("ready-to-show", () => {
    restoreWindowMode();
    mainWindow.show();
    // Some Linux window managers ignore maximize() before the first show().
    restoreWindowMode();
    if (pendingPreview) {
      void previewFromArgs(pendingPreview);
      pendingPreview = null;
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) void shellBridge.openExternal(url);
    return { action: "deny" };
  });
  const notifyWindowState = () => {
    const state = windowStateOf(mainWindow);
    if (!state || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("window-state", state);
  };
  for (const eventName of [
    "maximize",
    "unmaximize",
    "restore",
    "enter-full-screen",
    "leave-full-screen",
    "focus",
    "blur",
  ]) {
    mainWindow.on(eventName, notifyWindowState);
  }
  if (DEV_SERVER_URL) {
    mainWindow.loadURL(DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(join(projectRoot, "dist", "index.html"));
  }
  mainWindow.on("closed", () => {
    if (windowStateTimer) {
      clearTimeout(windowStateTimer);
      windowStateTimer = null;
    }
    mainWindow = null;
  });
}

async function confirmMarketPlugin({ id, version, publisher, origin, installedVersion }) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const publisherId = /^[a-z0-9][a-z0-9_-]{0,119}$/i.test(publisher || "")
    ? publisher
    : t("Unknown publisher");
  const result = await dialogBridge.showMessageBox(mainWindow, {
    type: "warning",
    message: installedVersion
      ? t("Update {id} from {current} to {version}?", { id, current: installedVersion, version })
      : t("Install and enable {id} {version}?", { id, version }),
    detail: [
      t("Publisher ID (reported by market): {publisher}", { publisher: publisherId }),
      t("Market: {origin}", { origin }),
      "",
      t("Plugins run unsandboxed Node.js code with your account permissions. They can read files and execute commands. Harnesses can also run commands on connected SSH hosts. Continue only if you trust this publisher and market."),
    ].join("\n"),
    buttons: [t("Cancel"), t("Trust this version")],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

async function confirmLocalPlugin({ id, version, path, kind, watch }) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const folder = kind === "folder";
  const result = await dialogBridge.showMessageBox(mainWindow, {
    type: "warning",
    message: folder
      ? t("Run {id} {version} from a local folder?", { id, version })
      : t("Install and enable {id} {version}?", { id, version }),
    detail: [
      t("Local plugins run without a sandbox. They can read files, execute commands and run harnesses on SSH hosts. Only continue if you trust the code."),
      watch
        ? t("Until detached or the app exits, saved changes in this folder will run automatically without further confirmation.")
        : t("The package will remain installed after the app exits."),
      "",
      path,
    ].join("\n"),
    buttons: [t("Cancel"), folder ? t("Trust and watch folder") : t("Trust this version")],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

async function confirmRemovePlugin({ id, version, dir }) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const result = await dialogBridge.showMessageBox(mainWindow, {
    type: "warning",
    message: t("Remove {id} {version}?", { id, version }),
    detail: [
      t("This stops the plugin and deletes its files from disk."),
      t("Saved settings, secrets, and plugin data are kept so a later install can reuse them."),
      "",
      dir,
    ].join("\n"),
    buttons: [t("Cancel"), t("Remove")],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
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
  handle("app:setLocale", async (locale) => {
    const next = matchLocale(locale);
    if (!next) return { ok: false, error: t("Unsupported interface language") };
    appLocale = next;
    setLocale(next);
    return controller.setLocale(next);
  });
  handle("app:setNetworkProxy", (settings) =>
    controller.setNetworkProxy(validateNetworkProxySettings(settings)),
  );
  handle("drafts:get", () => {
    if (!draftStore) draftStore = new DraftStore(join(stateDir(), "drafts.json"));
    return { ok: true, drafts: draftStore.snapshot() };
  });
  handle("app:fonts", () => listSystemFonts());
  handle("window:state", () => {
    const state = windowStateOf(mainWindow);
    if (!state) return { ok: false, error: "Window is not available" };
    return { ok: true, ...state };
  });
  handle("window:control", (action) => {
    if (!applyWindowControl(mainWindow, action)) {
      return { ok: false, error: "Unknown window action" };
    }
    return { ok: true, ...(windowStateOf(mainWindow) || {}) };
  });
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
  handle("host:rememberProfile", (profileId) =>
    controller.setLastHostProfile(validateId(profileId, t("server ID"))),
  );
  handle("conversation:create", (opts) =>
    controller.createConversation(validateCreateConversation(opts)),
  );
  handle("conversation:configureNew", (input) => {
    const { options, selections, change } = validateConfigureNewConversationPayload(input);
    return controller.configureNewConversation(options, selections, change);
  });
  handle("workspace:list", (payload) => {
    const { conversationId, path } = validateWorkspaceListPayload(payload);
    return controller.listWorkspaceFiles(conversationId, path);
  });
  handle("workspace:listDraft", (payload) => {
    const { scope, path } = validateDraftWorkspaceListPayload(payload);
    return controller.listDraftWorkspaceFiles(scope, path);
  });
  handle("workspace:read", (payload) => {
    const { conversationId, path } = validateWorkspaceReadPayload(payload);
    return controller.readWorkspaceFile(conversationId, path);
  });
  handle("workspace:gitLocations", (payload) => {
    const { conversationId, fresh } = validateWorkspaceGitLocationsPayload(payload);
    return controller.getWorkspaceGitLocations(conversationId, { fresh });
  });
  handle("workspace:gitStatus", (payload) => {
    const { conversationId, fresh, locationId } = validateWorkspaceGitPayload(payload);
    return controller.getWorkspaceGitStatus(conversationId, {
      fresh,
      ...(locationId !== undefined ? { locationId } : {}),
    });
  });
  handle("workspace:gitLog", (payload) => {
    const { conversationId, skip, limit, ref, fresh, locationId } =
      validateWorkspaceGitLogPayload(payload);
    return controller.getWorkspaceGitLog(conversationId, {
      skip,
      limit,
      ref,
      fresh,
      ...(locationId !== undefined ? { locationId } : {}),
    });
  });
  handle("workspace:gitShow", (payload) => {
    const { conversationId, hash, locationId } = validateWorkspaceGitShowPayload(payload);
    return controller.getWorkspaceGitCommit(conversationId, hash, {
      ...(locationId !== undefined ? { locationId } : {}),
    });
  });
  handle("workspace:gitDiff", (payload) => {
    const { conversationId, locationId, ...request } = validateWorkspaceGitDiffPayload(payload);
    return controller.getWorkspaceGitDiff(conversationId, request, {
      ...(locationId !== undefined ? { locationId } : {}),
    });
  });
  handle("workspace:gitRefs", (payload) => {
    const { conversationId, fresh, locationId } = validateWorkspaceGitPayload(payload);
    return controller.getWorkspaceGitRefs(conversationId, {
      fresh,
      ...(locationId !== undefined ? { locationId } : {}),
    });
  });
  handle("workspace:gitTurnDiff", (payload) => {
    const { conversationId, turnId } = validateWorkspaceGitTurnDiffPayload(payload);
    return controller.getWorkspaceGitTurnDiff(conversationId, turnId);
  });
  handle("workspace:reveal", async (payload) => {
    const { conversationId, path } = validateWorkspaceReadPayload(payload);
    const result = await controller.resolveWorkspaceFileForReveal(conversationId, path);
    if (!result.ok || !result.path) return result;
    shellBridge.showItemInFolder(result.path);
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
  handle("conversation:refreshOptions", (conversationId) =>
    controller.refreshConversationOptions(validateId(conversationId, t("conversation ID"))),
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
  handle("conversation:markRead", (conversationId) =>
    controller.markConversationRead(validateId(conversationId, t("conversation ID"))),
  );
  handle("conversation:setPinned", (payload) => {
    const { conversationId, pinned } = validateSetPinnedPayload(payload);
    return controller.setConversationPinned(conversationId, pinned);
  });
  handle("conversation:continue", (payload) => {
    const { conversationId, text } = validateContinuePayload(payload);
    return controller.continueConversation(conversationId, text);
  });
  handle("conversation:delete", (conversationId) =>
    controller.deleteConversation(validateId(conversationId, t("conversation ID"))),
  );
  handle("conversation:rename", (payload) => {
    const { conversationId, title } = validateRenamePayload(payload);
    return controller.renameConversation(conversationId, title);
  });
  handle("conversation:setTags", (payload) => {
    const conversationId = validateId(payload?.conversationId, t("conversation ID"));
    const tagIds = Array.isArray(payload?.tagIds) ? payload.tagIds : [];
    return controller.setConversationTags(conversationId, tagIds);
  });
  handle("conversation:setArchived", (payload) => {
    const conversationId = validateId(payload?.conversationId, t("conversation ID"));
    return controller.setConversationArchived(conversationId, Boolean(payload?.archived));
  });
  handle("tag:create", (payload) => {
    if (!payload || typeof payload.name !== "string") throw new Error(t("Tag name must be a string"));
    return controller.createConversationTag(payload.name, payload.color);
  });
  handle("tag:update", (payload) => {
    const tagId = validateId(payload?.tagId, t("tag ID"));
    return controller.updateConversationTag(tagId, payload);
  });
  handle("tag:delete", (tagId) => controller.deleteConversationTag(validateId(tagId, t("tag ID"))));
  handle("conversation:fork", (payload) => {
    const { conversationId, messageId } = validateForkConversationPayload(payload);
    return controller.forkConversation(conversationId, messageId);
  });
  handle("plugin:setEnabled", (payload) => {
    const { pluginId, enabled } = validatePluginTogglePayload(payload);
    return controller.setPluginEnabled(pluginId, enabled);
  });
  handle("plugin:reload", () => controller.reloadPlugins());
  handle("plugin:prepareDevelopment", () => preparePluginDevWorkspace({
    kitPath: process.env.ACP_REMOTE_PLUGIN_KIT || (app.isPackaged
      ? join(process.resourcesPath, "plugin-kit", "acp-plugin-kit.tar.gz")
      : join(projectRoot, "plugin-kit", "acp-plugin-kit.tar.gz")),
    workspaceRoot: process.env.ACP_REMOTE_PLUGIN_WORKSPACE
      ? resolve(process.env.ACP_REMOTE_PLUGIN_WORKSPACE)
      : DEFAULT_PLUGIN_WORKSPACE(),
    mode: app.isPackaged ? "packaged" : "dev",
    appPath: app.isPackaged ? process.env.APPIMAGE || process.execPath : "",
    desktopDir: app.isPackaged ? "" : projectRoot,
    locale: appLocale,
  }));
  handle("plugin:importLocal", async (kind) => {
    if (kind !== "folder" && kind !== "archive") throw new Error(t("Invalid argument: {label}", { label: "kind" }));
    const folder = kind === "folder";
    const selection = await dialogBridge.showOpenDialog(mainWindow, folder
      ? { title: t("Choose a plugin folder"), properties: ["openDirectory"] }
      : {
          title: t("Choose a plugin package"),
          properties: ["openFile"],
          filters: [{ name: t("Plugin (.tar.gz)"), extensions: ["gz"] }],
        });
    if (selection.canceled || !selection.filePaths[0]) return { ok: false, cancelled: true };
    return controller.importLocalPlugin(selection.filePaths[0], {
      watch: folder,
      confirm: (plugin) => plugin.kind === kind && confirmLocalPlugin(plugin),
    });
  });
  handle("plugin:setWatch", (payload) => {
    const { pluginId, enabled } = validatePluginTogglePayload(payload);
    return controller.setPluginWatch(pluginId, enabled);
  });
  handle("plugin:detachLocal", (payload) => controller.detachLocalPlugin(validatePluginMarketPayload(payload)));
  handle("plugin:remove", (payload) =>
    controller.removePlugin(validatePluginMarketPayload(payload), { confirm: confirmRemovePlugin }),
  );
  handle("plugin:logs", (payload) => controller.getPluginLogs(validatePluginMarketPayload(payload)));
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
    controller.installPluginFromMarket(validatePluginMarketPayload(payload), { confirm: confirmMarketPlugin }),
  );
  handle("plugin:marketUpdate", (payload) =>
    controller.updatePluginFromMarket(validatePluginMarketPayload(payload), { confirm: confirmMarketPlugin }),
  );
  handle("plugin:retryHarnessInstall", (payload) =>
    controller.retryPluginHarnessDependencies(validatePluginMarketPayload(payload)),
  );
  handle("plugin:marketDismiss", (payload) =>
    controller.dismissPluginOperation(validatePluginMarketPayload(payload)),
  );
  handle("plugin:marketUpdateAll", (payload) =>
    controller.updatePluginsFromMarket(validatePluginMarketBatchPayload(payload), {
      confirm: confirmMarketPlugin,
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("plugin:marketUpdateProgress", progress);
        }
      },
    }),
  );
  handle("app:updateState", () => updateManager?.getState() ?? null);
  handle("app:updateCheck", () => updateManager?.check() ?? { ok: false, error: t("Update service unavailable") });
  handle("app:updateDownload", () => updateManager?.download() ?? { ok: false, error: t("Update service unavailable") });
  handle("app:updateInstall", () => updateManager?.install() ?? { ok: false, error: t("Update service unavailable") });
  handle("peer:gateway", (options) => gateway(controller,options));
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
  handle("peer:contribution", (input) => controller.sharedContribution(input));
  handle("peer:configureConversation", (input) =>
    controller.configureSharedConversation(validateConfigureSharedConversationPayload(input)),
  );
  handle("peer:createConversation", (input) =>
    controller.createSharedConversation(validateCreateSharedConversationPayload(input)),
  );
  handle("app:pickDirectory", async () => {
    if (!mainWindow) return null;
    const result = await dialogBridge.showOpenDialog(mainWindow, {
      title: t("Choose a local workspace"),
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  handle("app:pickFile", async () => {
    if (!mainWindow) return null;
    const result = await dialogBridge.showOpenDialog(mainWindow, {
      title: t("Choose a local file"),
      properties: ["openFile"],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  handle("app:openExternal", async (url) => {
    const target = validateOpenExternalUrl(url);
    await shellBridge.openExternal(target);
    return { ok: true };
  });
  handle("app:writeClipboard", async (text) => {
    if (typeof text !== "string") {
      throw new Error(t("Invalid argument: {label}", { label: "clipboard text" }));
    }
    if (text.length > 4096) {
      throw new Error(t("Argument too long: {label}", { label: "clipboard text" }));
    }
    clipboard.writeText(text);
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
    dialog: dialogBridge,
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

let pendingPreview = process.argv;
let promptingPreview = false;
async function previewFromArgs(argv) {
  const prefix = "--preview-plugin=";
  const path = argv?.find(arg => arg.startsWith(prefix))?.slice(prefix.length);
  if (!path || !isAbsolute(path) || promptingPreview) return;
  promptingPreview = true;
  try {
    if (!statSync(path).isDirectory()) throw new Error(t("Choose a plugin folder"));
    const result = await controller.importLocalPlugin(path, {
      watch: true,
      confirm: plugin => plugin.kind === "folder" && confirmLocalPlugin(plugin),
    });
    if (result.cancelled) return;
    if (!result.ok) throw new Error(result.error);
    mainWindow?.webContents.send("plugin:preview", result.pluginId);
  } catch (error) {
    dialogBridge.showErrorBox(t("Choose a plugin folder"), error.message);
  } finally {
    promptingPreview = false;
  }
}

// The disposable test sandbox owns a separate user-data directory and must be
// able to run beside the user's normal desktop instance. Production launches
// keep the single-instance guard enabled.
const hasSingleInstanceLock = process.env.ACP_REMOTE_ALLOW_MULTIPLE_INSTANCES === "1"
  ? true
  : app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    void previewFromArgs(argv);
  });

  app.whenReady().then(async () => {
    appLocale = resolveLocale(systemLanguages());
    setLocale(appLocale);
    try {
      electronScreen = (await import("electron")).screen ?? null;
    } catch {
      electronScreen = null;
    }
    // Local hosts and the plugin extension host inherit the resolved locale.
    process.env.ACP_REMOTE_LOCALE = appLocale;
    const automationPort = Number.parseInt(process.env.ACP_REMOTE_AUTOMATION_PORT || "", 10);
    if (Number.isInteger(automationPort) && automationPort > 0) {
      try {
        automation = await createAutomation({
          port: automationPort,
          dialog,
          shell,
          clipboard,
          getWindow: () => mainWindow,
          getController: () => controller,
          getAppInfo: () => ({
            version: app.getVersion(),
            packaged: app.isPackaged,
            platform: process.platform,
            locale: appLocale,
          }),
          quit: () => app.quit(),
        });
        dialogBridge = automation.dialog;
        shellBridge = automation.shell;
      } catch (error) {
        console.error(`[automation] failed to start: ${error?.message || error}`);
      }
    }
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
    const officialPluginsDir = app.isPackaged
      ? join(process.resourcesPath, "official-plugins")
      : process.env.ACP_LOOPBACK_PREVIEW === "1" || process.env.ACP_WINDOW_TEST === "1"
        ? join(projectRoot, ".local", "client-plugins")
        : join(projectRoot, "official-plugins");
    controller = new Controller({
      statePath: join(stateDir(), "state.json"),
      officialPluginsDir,
      hostScriptPath: app.isPackaged
        ? join(process.resourcesPath, "host", "host.mjs")
        : join(projectRoot, "host", "host.mjs"),
      pluginHostScriptPath: app.isPackaged
        ? join(process.resourcesPath, "plugin-host", "plugin-host.mjs")
        : join(__dirname, "lib", "plugin-host.mjs"),
      transportHostScriptPath: app.isPackaged
        ? join(
            process.resourcesPath,
            "plugin-host",
            "electron",
            "lib",
            "node-network",
            "transport-host.mjs",
          )
        : join(__dirname, "lib", "node-network", "transport-host.mjs"),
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
    if (process.env.ACP_LOOPBACK_PREVIEW === "1") {
      const { serve } = await import("../gateway/local.mjs");
      console.log("Local preview", await serve(controller, stateDir()));
    }
    Promise.resolve(controller.autoConnectPeers?.()).catch(() => {});
    await createUpdaterManager();
    registerIpc();
    configureApplicationMenu();
    createWindow();

    if (process.env.ACP_REMOTE_NO_AUTOCONNECT !== "1") {
      controller.autoConnect().catch(() => {});
    }
  });

  app.on("before-quit", () => {
    disconnectGateway();
    if (automation) void automation.close();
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
