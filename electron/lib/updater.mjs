// Auto-update prompt flow: checks GitHub Releases shortly after launch, asks
// the user before downloading, and asks again before restarting to install.
// The updater, dialogs and window are injected so the flow can be tested
// without Electron.

const UPDATE_TITLE = "ACP Remote 更新";

function defaultShowDialog(dialog, getWindow) {
  return (options) => {
    const window = typeof getWindow === "function" ? getWindow() : null;
    if (window && !window.isDestroyed()) return dialog.showMessageBox(window, options);
    return dialog.showMessageBox(options);
  };
}

/**
 * Wire update listeners and schedule an update check.
 * Returns a stop function that cancels the scheduled check and removes the
 * listeners, or null when auto-update is not applicable.
 */
export function startAutoUpdater({
  autoUpdater,
  dialog,
  getWindow,
  app,
  isPackaged,
  platform = process.platform,
  env = process.env,
  log = console,
  delayMs = 4000,
}) {
  if (!isPackaged) return null;
  if (env.ACP_REMOTE_DISABLE_UPDATER === "1") return null;
  // Only the AppImage build can replace itself in place; .deb installs are
  // updated by the system package manager instead.
  if (platform === "linux" && !env.APPIMAGE) return null;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  const showDialog = defaultShowDialog(dialog, getWindow);
  let prompting = false;

  const reportError = (message, error) => {
    log.error(`[updater] ${message}:`, error?.message ? error.message : error);
  };

  const onUpdateAvailable = async (info) => {
    if (prompting) return;
    prompting = true;
    try {
      const choice = await showDialog({
        type: "info",
        title: UPDATE_TITLE,
        message: `发现新版本 ${info?.version ?? ""}`.trim(),
        detail: `当前版本 ${app.getVersion()}。是否现在下载更新？下载完成后会提示重启应用。`,
        buttons: ["下载更新", "稍后"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response !== 0) return;
      try {
        await autoUpdater.downloadUpdate();
      } catch (error) {
        reportError("download failed", error);
        await showDialog({
          type: "error",
          title: UPDATE_TITLE,
          message: "更新下载失败",
          detail: `可以稍后重试：${error?.message ? error.message : String(error)}`,
          buttons: ["好"],
          defaultId: 0,
          noLink: true,
        });
      }
    } catch (error) {
      reportError("prompt failed", error);
    } finally {
      prompting = false;
    }
  };

  const onUpdateDownloaded = async (info) => {
    if (prompting) return;
    prompting = true;
    try {
      const choice = await showDialog({
        type: "info",
        title: UPDATE_TITLE,
        message: `新版本 ${info?.version ?? ""} 已下载完成`.trim(),
        detail: "立即重启应用以完成安装？选择“稍后”会在下次退出应用时自动安装。",
        buttons: ["立即重启", "稍后"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 0) autoUpdater.quitAndInstall();
    } catch (error) {
      reportError("restart prompt failed", error);
    } finally {
      prompting = false;
    }
  };

  const onError = (error) => reportError("update check failed", error);

  autoUpdater.on("update-available", onUpdateAvailable);
  autoUpdater.on("update-downloaded", onUpdateDownloaded);
  autoUpdater.on("error", onError);

  const timer = setTimeout(() => {
    try {
      autoUpdater.checkForUpdates()?.catch?.((error) => reportError("update check failed", error));
    } catch (error) {
      reportError("update check failed", error);
    }
  }, delayMs);
  timer.unref?.();

  return function stop() {
    clearTimeout(timer);
    autoUpdater.removeListener?.("update-available", onUpdateAvailable);
    autoUpdater.removeListener?.("update-downloaded", onUpdateDownloaded);
    autoUpdater.removeListener?.("error", onError);
  };
}
