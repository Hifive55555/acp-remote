import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import updater from "electron-updater";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { Controller } from "./lib/controller.mjs";
import { createUpdateManager } from "./lib/updater.mjs";
import { classifyError } from "./lib/error-info.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = dirname(__dirname);

app.setName("ACP Remote");

let controller = null;
let mainWindow = null;
let updateManager = null;

function stateDir() {
  if (process.env.ACP_REMOTE_STATE_DIR) return process.env.ACP_REMOTE_STATE_DIR;
  return app.getPath("userData");
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: "ACP Remote",
    backgroundColor: "#f7f7f5",
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(join(projectRoot, "dist", "index.html"));
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function registerIpc() {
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
          return { ...result, errorInfo: classifyError(result.error, result.errorCode || null) };
        }
        return result;
      } catch (error) {
        const message = error?.message ? String(error.message) : String(error);
        return { ok: false, error: message, errorInfo: classifyError(error, error?.code || null) };
      }
    });
  };

  handle("app:state", () => controller.getSnapshot());
  handle("host:connect", (profile) => controller.connectProfile(profile));
  handle("host:disconnect", (profileId) => controller.disconnect(profileId));
  handle("host:refresh", (profileId) => controller.refreshHarnesses(profileId));
  handle("conversation:create", (opts) => controller.createConversation(opts));
  handle("conversation:switchHost", ({ conversationId, profileId }) =>
    controller.switchConversationHost(conversationId, profileId),
  );
  handle("conversation:prompt", ({ conversationId, text }) => controller.sendPrompt(conversationId, text));
  handle("conversation:cancel", (conversationId) => controller.cancelTurn(conversationId));
  handle("conversation:permission", ({ conversationId, requestId, optionId }) =>
    controller.replyPermission(conversationId, requestId, optionId),
  );
  handle("conversation:setOption", ({ conversationId, configId, value }) =>
    controller.setOption(conversationId, configId, value),
  );
  handle("conversation:delete", (conversationId) => controller.deleteConversation(conversationId));
  handle("conversation:rename", ({ conversationId, title }) =>
    controller.renameConversation(conversationId, title),
  );
  handle("workspace:list", ({ conversationId, path }) =>
    controller.listWorkspaceFiles(conversationId, path),
  );
  handle("workspace:read", ({ conversationId, path }) =>
    controller.readWorkspaceFile(conversationId, path),
  );
  handle("plugin:setEnabled", ({ pluginId, enabled }) =>
    controller.setPluginEnabled(pluginId, enabled),
  );
  handle("plugin:reload", () => controller.reloadPlugins());
  handle("plugin:panel", ({ pluginId, panelId, input }) =>
    controller.renderPluginPanel(pluginId, panelId, input),
  );
  handle("plugin:panelAction", ({ pluginId, panelId, action, input }) =>
    controller.pluginPanelAction(pluginId, panelId, action, input),
  );
  handle("plugin:sidebar", ({ pluginId, sidebarId, input }) =>
    controller.renderPluginSidebar(pluginId, sidebarId, input),
  );
  handle("plugin:sidebarAction", ({ pluginId, sidebarId, action, input }) =>
    controller.pluginSidebarAction(pluginId, sidebarId, action, input),
  );
  handle("plugin:marketList", () => controller.listPluginMarket());
  handle("plugin:marketInstall", ({ pluginId }) => controller.installPluginFromMarket(pluginId));
  handle("plugin:marketUpdate", ({ pluginId }) => controller.updatePluginFromMarket(pluginId));
  handle("app:updateState", () => updateManager?.getState() ?? null);
  handle("app:updateCheck", () => updateManager?.check() ?? { ok: false, error: "更新服务不可用" });
  handle("app:updateDownload", () => updateManager?.download() ?? { ok: false, error: "更新服务不可用" });
  handle("app:updateInstall", () => updateManager?.install() ?? { ok: false, error: "更新服务不可用" });
  handle("peer:scan", () => controller.scanPeers());
  handle("peer:beginPair", (input) => controller.beginPeerPair(input));
  handle("peer:confirmPair", (input) => controller.confirmPeerPair(input));
  handle("peer:approvePairing", (pairingId) => controller.approvePeerPairing(pairingId));
  handle("peer:rejectPairing", (pairingId) => controller.rejectPeerPairing(pairingId));
  handle("peer:connect", (peerId) => controller.connectPeer(peerId));
  handle("peer:disconnect", (peerId) => controller.disconnectPeer(peerId));
  handle("peer:disconnectIncoming", (peerId) => controller.disconnectIncomingPeer(peerId));
  handle("peer:reconnectIncoming", (peerId) => controller.reconnectIncomingPeer(peerId));
  handle("peer:unpair", (peerId) => controller.unpairPeer(peerId));
  handle("peer:setApprove", ({ peerId, approve }) => controller.setPeerApprove(peerId, approve));
  handle("peer:setSettings", (patch) => controller.setPeerSettings(patch));
  handle("peer:createConversation", (input) => controller.createSharedConversation(input));
  ipcMain.handle("app:pickDirectory", async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择本地工作区",
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  ipcMain.handle("app:openExternal", async (_event, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) await shell.openExternal(url);
    return { ok: true };
  });
}

app.whenReady().then(async () => {
  mkdirSync(stateDir(), { recursive: true });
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
  });
  controller.on("state", (snapshot) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("state", snapshot);
  });
  controller.load();
  Promise.resolve(controller.autoConnectPeers?.()).catch(() => {});
  updateManager = createUpdateManager({
    autoUpdater: updater.autoUpdater,
    dialog,
    getWindow: () => mainWindow,
    app,
    isPackaged: app.isPackaged,
  });
  updateManager.onState((updateState) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send("update-state", updateState);
  });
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
