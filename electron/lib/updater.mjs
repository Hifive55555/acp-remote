// Update manager: keeps the update state for the settings UI, supports manual
// check/download/install, and keeps the automatic startup prompt flow.
// electron-updater, dialogs, window and app are injected so the flow can be
// tested without Electron.

const UPDATE_TITLE = "ACP Remote 更新";
export const UPDATE_DOWNLOAD_BASE = "https://api.hi55555.cn/dl/acp-remote";

/** Prerelease builds follow the beta channel; stable builds follow stable. */
export function updateChannelForVersion(version) {
  return String(version).includes("-") ? "beta" : "stable";
}

export function updateFeedUrl(version, base = UPDATE_DOWNLOAD_BASE) {
  return `${String(base).replace(/\/+$/, "")}/${updateChannelForVersion(version)}`;
}

function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "string") return error;
  return String(error);
}

function unsupportedReason({ isPackaged, platform, env }) {
  if (!isPackaged) return "当前为开发模式，只有打包后的应用会检查更新。";
  if (env.ACP_REMOTE_DISABLE_UPDATER === "1") {
    return "已通过环境变量 ACP_REMOTE_DISABLE_UPDATER=1 关闭更新检查。";
  }
  if (platform === "linux" && !env.APPIMAGE) {
    return ".deb 安装由系统包管理器更新，应用内自动更新仅支持 AppImage。";
  }
  if (platform !== "win32" && platform !== "linux") {
    return "当前平台不支持应用内自动更新。";
  }
  return null;
}

function defaultShowDialog(dialog, getWindow) {
  return (options) => {
    const window = typeof getWindow === "function" ? getWindow() : null;
    if (window && !window.isDestroyed()) return dialog.showMessageBox(window, options);
    return dialog.showMessageBox(options);
  };
}

/**
 * Create the updater manager and schedule the usual startup check.
 *
 * `getState()` returns the current status, `check()`, `download()` and
 * `install()` are the manual actions used by settings, and `onState()` emits
 * the same snapshot whenever something changes (including download progress).
 */
export function createUpdateManager({
  autoUpdater,
  dialog,
  getWindow,
  app,
  isPackaged,
  platform = process.platform,
  env = process.env,
  log = console,
  delayMs = 4000,
  feedBaseUrl = UPDATE_DOWNLOAD_BASE,
}) {
  const currentVersion = app.getVersion();
  const disabled = env.ACP_REMOTE_DISABLE_UPDATER === "1";
  const reason = unsupportedReason({ isPackaged, platform, env });
  const supported = reason === null;

  let state = {
    currentVersion,
    platform,
    supported,
    disabled,
    reason,
    status: supported ? "idle" : "unsupported",
    availableVersion: null,
    releaseDate: null,
    percent: null,
    transferred: null,
    total: null,
    bytesPerSecond: null,
    error: null,
    lastCheckedAt: null,
  };
  const listeners = new Set();
  let timer = null;
  let suppressAvailablePrompt = false;
  let promptOnDownloaded = false;
  let availablePromptOpen = false;
  let restartPromptOpen = false;
  let inDownload = false;

  const emit = () => {
    const snapshot = { ...state };
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch (error) {
        log.error("[updater] state listener failed:", errorMessage(error));
      }
    }
  };

  const patch = (changes) => {
    state = { ...state, ...changes };
    emit();
  };

  const showDialog = defaultShowDialog(dialog, getWindow);

  const markCheckError = (error) => {
    const message = errorMessage(error);
    log.error("[updater] update check failed:", message);
    patch({
      status: "error",
      error: message,
      lastCheckedAt: new Date().toISOString(),
      percent: null,
      transferred: null,
      total: null,
      bytesPerSecond: null,
    });
    return message;
  };

  const markDownloadError = (error) => {
    const message = errorMessage(error);
    log.error("[updater] download failed:", message);
    patch({
      status: state.availableVersion ? "available" : "error",
      error: message,
    });
    return message;
  };

  const onChecking = () => {
    patch({
      status: "checking",
      error: null,
      percent: null,
      transferred: null,
      total: null,
      bytesPerSecond: null,
    });
  };

  const onUpdateAvailable = (info) => {
    patch({
      status: "available",
      availableVersion: info?.version ?? null,
      releaseDate: info?.releaseDate ?? null,
      percent: null,
      transferred: null,
      total: null,
      bytesPerSecond: null,
      error: null,
      lastCheckedAt: new Date().toISOString(),
    });
    if (!suppressAvailablePrompt) void promptDownload(info);
  };

  const onUpdateNotAvailable = () => {
    patch({
      status: "not-available",
      availableVersion: null,
      releaseDate: null,
      percent: null,
      transferred: null,
      total: null,
      bytesPerSecond: null,
      error: null,
      lastCheckedAt: new Date().toISOString(),
    });
  };

  const onDownloadProgress = (info) => {
    const next = {};
    if (Number.isFinite(info?.percent)) {
      next.percent = Math.min(100, Math.max(0, info.percent));
    }
    if (Number.isFinite(info?.transferred)) next.transferred = info.transferred;
    if (Number.isFinite(info?.total)) next.total = info.total;
    if (Number.isFinite(info?.bytesPerSecond)) next.bytesPerSecond = info.bytesPerSecond;
    if (Object.keys(next).length > 0) patch(next);
  };

  const onUpdateDownloaded = (info) => {
    const version = info?.version ?? state.availableVersion;
    patch({
      status: "downloaded",
      availableVersion: version,
      percent: 100,
      bytesPerSecond: null,
      error: null,
    });
    if (promptOnDownloaded) {
      promptOnDownloaded = false;
      void promptRestart(version);
    }
  };

  const onError = (error) => {
    if (inDownload) markDownloadError(error);
    else markCheckError(error);
  };

  async function runCheck(manual) {
    if (!supported) return { ok: false, error: reason };
    if (state.status === "checking") return { ok: false, error: "正在检查更新，请稍候。" };
    if (state.status === "downloading") return { ok: false, error: "正在下载更新，请稍候。" };
    if (state.status === "downloaded") return { ok: false, error: "更新已下载，请重启应用完成安装。" };
    if (state.status === "installing") return { ok: false, error: "正在重启并安装更新。" };

    const previous = suppressAvailablePrompt;
    if (manual) suppressAvailablePrompt = true;
    onChecking();
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result && state.status === "checking") {
        throw new Error("更新服务未返回检查结果。");
      }
      return { ok: true };
    } catch (error) {
      const message = state.status === "checking" ? markCheckError(error) : state.error || errorMessage(error);
      return { ok: false, error: message };
    } finally {
      suppressAvailablePrompt = previous;
    }
  }

  async function beginDownload({ promptWhenComplete }) {
    if (!supported) return { ok: false, error: reason };
    if (state.status === "downloading") return { ok: false, error: "更新正在下载中，请稍候。" };
    if (state.status === "downloaded") return { ok: true };
    if (state.status !== "available") return { ok: false, error: "当前没有可下载的更新。" };

    inDownload = true;
    promptOnDownloaded = promptWhenComplete;
    patch({
      status: "downloading",
      error: null,
      percent: 0,
      transferred: 0,
      total: null,
      bytesPerSecond: null,
    });
    try {
      await autoUpdater.downloadUpdate();
      return { ok: true };
    } catch (error) {
      const message = state.error ?? markDownloadError(error);
      promptOnDownloaded = false;
      return { ok: false, error: message };
    } finally {
      inDownload = false;
    }
  }

  async function download() {
    return beginDownload({ promptWhenComplete: false });
  }

  function install() {
    if (!supported) return { ok: false, error: reason };
    if (state.status === "installing") return { ok: true };
    if (state.status !== "downloaded") {
      return { ok: false, error: "更新尚未下载完成，无法安装。" };
    }
    patch({ status: "installing", error: null });
    try {
      autoUpdater.quitAndInstall();
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      log.error("[updater] install failed:", message);
      patch({ status: "downloaded", error: message });
      return { ok: false, error: message };
    }
  }

  async function promptDownload(info) {
    if (availablePromptOpen) return;
    availablePromptOpen = true;
    try {
      const choice = await showDialog({
        type: "info",
        title: UPDATE_TITLE,
        message: `发现新版本 ${info?.version ?? ""}`.trim(),
        detail: `当前版本 ${currentVersion}。是否现在下载更新？下载完成后会提示重启应用。`,
        buttons: ["下载更新", "稍后"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response !== 0) return;
      if (state.status !== "available") return;
      const result = await beginDownload({ promptWhenComplete: true });
      if (!result.ok) {
        await showDialog({
          type: "error",
          title: UPDATE_TITLE,
          message: "更新下载失败",
          detail: `可以稍后重试：${result.error}`,
          buttons: ["好"],
          defaultId: 0,
          noLink: true,
        });
      }
    } catch (error) {
      log.error("[updater] prompt failed:", errorMessage(error));
    } finally {
      availablePromptOpen = false;
    }
  }

  async function promptRestart(version) {
    if (restartPromptOpen) return;
    restartPromptOpen = true;
    try {
      const choice = await showDialog({
        type: "info",
        title: UPDATE_TITLE,
        message: `新版本 ${version ?? ""} 已下载完成`.trim(),
        detail: "立即重启应用以完成安装？选择“稍后”会在下次退出应用时自动安装。",
        buttons: ["立即重启", "稍后"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 0) install();
    } catch (error) {
      log.error("[updater] restart prompt failed:", errorMessage(error));
    } finally {
      restartPromptOpen = false;
    }
  }

  function onState(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function getState() {
    return { ...state };
  }

  function dispose() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    autoUpdater.removeListener?.("checking-for-update", onChecking);
    autoUpdater.removeListener?.("update-available", onUpdateAvailable);
    autoUpdater.removeListener?.("update-not-available", onUpdateNotAvailable);
    autoUpdater.removeListener?.("download-progress", onDownloadProgress);
    autoUpdater.removeListener?.("update-downloaded", onUpdateDownloaded);
    autoUpdater.removeListener?.("error", onError);
  }

  if (supported) {
    // electron-builder writes the GitHub-style feed into app-update.yml; the
    // downloads are mirrored on our own server, split by release channel.
    autoUpdater.setFeedURL?.({
      provider: "generic",
      url: updateFeedUrl(currentVersion, feedBaseUrl),
      useMultipleRangeRequest: false,
    });
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on("checking-for-update", onChecking);
    autoUpdater.on("update-available", onUpdateAvailable);
    autoUpdater.on("update-not-available", onUpdateNotAvailable);
    autoUpdater.on("download-progress", onDownloadProgress);
    autoUpdater.on("update-downloaded", onUpdateDownloaded);
    autoUpdater.on("error", onError);

    timer = setTimeout(() => {
      void runCheck(false);
    }, delayMs);
    timer.unref?.();
  }

  return {
    getState,
    onState,
    check: () => runCheck(true),
    download,
    install,
    dispose,
  };
}
