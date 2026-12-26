// Update manager and prompt flow, tested with an EventEmitter fake updater and
// fake dialogs (no Electron needed).

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  UPDATE_DOWNLOAD_BASE,
  createUpdateManager,
  updateChannelForVersion,
  updateFeedUrl,
} from "../electron/lib/updater.mjs";

class FakeUpdater extends EventEmitter {
  constructor() {
    super();
    this.autoDownload = true;
    this.autoInstallOnAppQuit = false;
    this.checks = 0;
    this.downloads = 0;
    this.quits = 0;
    this.updateInfo = null;
    this.checkError = null;
    this.downloadError = null;
    this.progress = null;
    this.emitDownloaded = true;
    this.feedUrl = null;
  }
  async checkForUpdates() {
    this.checks += 1;
    this.emit("checking-for-update");
    if (this.checkError) {
      this.emit("error", this.checkError);
      throw this.checkError;
    }
    if (this.updateInfo) {
      this.emit("update-available", this.updateInfo);
      return { isUpdateAvailable: true, updateInfo: this.updateInfo };
    }
    this.emit("update-not-available", { version: "0.1.0-beta.1" });
    return { isUpdateAvailable: false };
  }
  async downloadUpdate() {
    this.downloads += 1;
    if (this.downloadError) {
      this.emit("error", this.downloadError);
      throw this.downloadError;
    }
    if (this.progress) this.emit("download-progress", this.progress);
    if (this.emitDownloaded) {
      this.emit("update-downloaded", this.updateInfo ?? { version: "0.1.0-beta.2" });
    }
  }
  quitAndInstall() {
    this.quits += 1;
  }
  setFeedURL(feed) {
    this.feedUrl = feed;
  }
}

function makeDialog(responses) {
  const calls = [];
  return {
    calls,
    showMessageBox: async (...args) => {
      const options = args.length > 1 ? args[1] : args[0];
      calls.push(options);
      return { response: responses.shift() ?? 0 };
    },
  };
}

function setup({
  responses = [],
  env = { APPIMAGE: "/tmp/acp.AppImage" },
  platform = "linux",
  isPackaged = true,
  delayMs = 100000,
  updateInfo = null,
  version = "0.1.0-beta.1",
} = {}) {
  const updater = new FakeUpdater();
  updater.updateInfo = updateInfo;
  const dialog = makeDialog(responses);
  const app = { getVersion: () => version };
  const errors = [];
  const log = { error: (...args) => errors.push(args.join(" ")) };
  const manager = createUpdateManager({
    autoUpdater: updater,
    dialog,
    getWindow: () => null,
    app,
    isPackaged,
    platform,
    env,
    log,
    delayMs,
  });
  return { manager, updater, dialog, errors };
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const UPDATE_INFO = { version: "0.1.0-beta.2", releaseDate: "2026-01-01T00:00:00.000Z" };

test("updates use the server mirror, with separate stable and beta channels", () => {
  assert.equal(updateChannelForVersion("0.1.0-beta.1"), "beta");
  assert.equal(updateChannelForVersion("0.1.0"), "stable");
  assert.equal(updateFeedUrl("0.1.0-beta.1"), `${UPDATE_DOWNLOAD_BASE}/beta`);
  assert.equal(updateFeedUrl("0.1.0", `${UPDATE_DOWNLOAD_BASE}/`), `${UPDATE_DOWNLOAD_BASE}/stable`);

  const beta = setup({ version: "0.1.0-beta.1" });
  beta.manager.dispose();
  assert.deepEqual(beta.updater.feedUrl, {
    provider: "generic",
    url: `${UPDATE_DOWNLOAD_BASE}/beta`,
    useMultipleRangeRequest: false,
  });

  const stable = setup({ version: "0.1.0" });
  stable.manager.dispose();
  assert.equal(stable.updater.feedUrl.url, `${UPDATE_DOWNLOAD_BASE}/stable`);

  const dev = setup({ isPackaged: false });
  dev.manager.dispose();
  assert.equal(dev.updater.feedUrl, null);
});

test("unsupported environments explain why and do not check or configure the updater", async (t) => {
  const dev = setup({ isPackaged: false });
  t.after(() => dev.manager.dispose());
  assert.equal(dev.manager.getState().supported, false);
  assert.equal(dev.manager.getState().status, "unsupported");
  assert.match(dev.manager.getState().reason, /开发模式/);
  assert.equal((await dev.manager.check()).ok, false);
  assert.equal((await dev.manager.download()).ok, false);
  assert.equal(dev.manager.install().ok, false);
  assert.equal(dev.updater.checks, 0);
  assert.equal(dev.updater.autoDownload, true);

  const disabled = setup({ env: { APPIMAGE: "/tmp/acp.AppImage", ACP_REMOTE_DISABLE_UPDATER: "1" } });
  t.after(() => disabled.manager.dispose());
  assert.equal(disabled.manager.getState().supported, false);
  assert.equal(disabled.manager.getState().disabled, true);
  assert.match(disabled.manager.getState().reason, /ACP_REMOTE_DISABLE_UPDATER/);
  assert.equal(disabled.updater.checks, 0);

  const deb = setup({ env: {} });
  t.after(() => deb.manager.dispose());
  assert.equal(deb.manager.getState().supported, false);
  assert.match(deb.manager.getState().reason, /\.deb/);
  assert.equal(deb.updater.checks, 0);

  const otherPlatform = setup({ platform: "darwin", env: { APPIMAGE: "/tmp/acp.AppImage" } });
  t.after(() => otherPlatform.manager.dispose());
  assert.equal(otherPlatform.manager.getState().supported, false);
  assert.match(otherPlatform.manager.getState().reason, /平台/);
});

test("a supported build checks shortly after launch and reports no update", async (t) => {
  const ctx = setup({ delayMs: 5 });
  t.after(() => ctx.manager.dispose());
  assert.equal(ctx.updater.autoDownload, false);
  assert.equal(ctx.updater.autoInstallOnAppQuit, true);
  assert.equal(ctx.manager.getState().status, "idle");
  assert.equal(ctx.manager.getState().currentVersion, "0.1.0-beta.1");
  assert.equal(ctx.updater.checks, 0);
  await tick(20);
  assert.equal(ctx.updater.checks, 1);
  assert.equal(ctx.manager.getState().status, "not-available");
  assert.ok(ctx.manager.getState().lastCheckedAt);
});

test("a manual check reports an available update without a native prompt", async (t) => {
  const ctx = setup({ updateInfo: UPDATE_INFO });
  t.after(() => ctx.manager.dispose());
  const result = await ctx.manager.check();
  assert.equal(result.ok, true);
  const state = ctx.manager.getState();
  assert.equal(state.status, "available");
  assert.equal(state.availableVersion, "0.1.0-beta.2");
  assert.equal(state.releaseDate, UPDATE_INFO.releaseDate);
  assert.ok(state.lastCheckedAt);
  assert.equal(ctx.dialog.calls.length, 0);
  assert.equal(ctx.updater.downloads, 0);
});

test("the startup check prompts, downloads with progress, and prompts to restart", async (t) => {
  const ctx = setup({ delayMs: 5, updateInfo: UPDATE_INFO, responses: [0, 0] });
  t.after(() => ctx.manager.dispose());
  ctx.updater.progress = { percent: 42, transferred: 42000, total: 100000, bytesPerSecond: 1000 };
  const states = [];
  ctx.manager.onState((state) => states.push(state));
  await tick(20);

  assert.equal(ctx.updater.checks, 1);
  assert.equal(ctx.dialog.calls.length, 2);
  assert.match(ctx.dialog.calls[0].message, /0\.1\.0-beta\.2/);
  assert.match(ctx.dialog.calls[0].detail, /0\.1\.0-beta\.1/);
  assert.deepEqual(ctx.dialog.calls[0].buttons, ["下载更新", "稍后"]);
  assert.deepEqual(ctx.dialog.calls[1].buttons, ["立即重启", "稍后"]);
  assert.equal(ctx.updater.downloads, 1);
  assert.equal(ctx.updater.quits, 1);
  assert.ok(states.some((state) => state.status === "downloading" && state.percent === 42));
  assert.ok(states.some((state) => state.status === "downloaded" && state.percent === 100));
  assert.equal(ctx.manager.getState().status, "installing");
});

test("declining the prompts leaves the update available or downloaded", async (t) => {
  const noDownload = setup({ delayMs: 5, updateInfo: UPDATE_INFO, responses: [1] });
  t.after(() => noDownload.manager.dispose());
  await tick(20);
  assert.equal(noDownload.updater.downloads, 0);
  assert.equal(noDownload.manager.getState().status, "available");

  const noRestart = setup({ delayMs: 5, updateInfo: UPDATE_INFO, responses: [0, 1] });
  t.after(() => noRestart.manager.dispose());
  await tick(20);
  assert.equal(noRestart.updater.downloads, 1);
  assert.equal(noRestart.updater.quits, 0);
  assert.equal(noRestart.manager.getState().status, "downloaded");
});

test("a manual download streams progress without native prompts and can install", async (t) => {
  const ctx = setup({ updateInfo: UPDATE_INFO });
  t.after(() => ctx.manager.dispose());
  ctx.updater.progress = { percent: 63, transferred: 63000, total: 100000, bytesPerSecond: 2000 };
  const states = [];
  ctx.manager.onState((state) => states.push(state));

  await ctx.manager.check();
  assert.equal(ctx.updater.downloads, 0);
  assert.equal((await ctx.manager.download()).ok, true);
  const downloaded = ctx.manager.getState();
  assert.equal(downloaded.status, "downloaded");
  assert.equal(downloaded.percent, 100);
  assert.equal(ctx.dialog.calls.length, 0);
  assert.ok(
    states.some(
      (state) =>
        state.status === "downloading" &&
        state.percent === 63 &&
        state.transferred === 63000 &&
        state.total === 100000 &&
        state.bytesPerSecond === 2000,
    ),
  );

  assert.equal(ctx.manager.install().ok, true);
  assert.equal(ctx.updater.quits, 1);
  assert.equal(ctx.manager.getState().status, "installing");
});

test("a failed manual download keeps the available update and allows a retry", async (t) => {
  const ctx = setup({ updateInfo: UPDATE_INFO });
  t.after(() => ctx.manager.dispose());
  await ctx.manager.check();
  ctx.updater.downloadError = new Error("network down");
  const failed = await ctx.manager.download();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /network down/);
  const state = ctx.manager.getState();
  assert.equal(state.status, "available");
  assert.match(state.error, /network down/);
  assert.equal(ctx.dialog.calls.length, 0);

  ctx.updater.downloadError = null;
  const retried = await ctx.manager.download();
  assert.equal(retried.ok, true);
  assert.equal(ctx.manager.getState().status, "downloaded");
  assert.equal(ctx.manager.getState().error, null);
});

test("a failed prompted download is shown in a native error dialog", async (t) => {
  const ctx = setup({ delayMs: 5, updateInfo: UPDATE_INFO, responses: [0, 0] });
  t.after(() => ctx.manager.dispose());
  ctx.updater.downloadError = new Error("network down");
  await tick(20);
  assert.equal(ctx.dialog.calls.length, 2);
  assert.equal(ctx.dialog.calls[1].type, "error");
  assert.match(ctx.dialog.calls[1].detail, /network down/);
  assert.equal(ctx.updater.quits, 0);
  assert.equal(ctx.manager.getState().status, "available");
  assert.match(ctx.manager.getState().error, /network down/);
  assert.ok(ctx.errors.some((line) => /download failed/.test(line)));
});

test("a check failure reports an error state without crashing", async (t) => {
  const ctx = setup();
  t.after(() => ctx.manager.dispose());
  ctx.updater.checkError = new Error("offline");
  const result = await ctx.manager.check();
  assert.equal(result.ok, false);
  assert.match(result.error, /offline/);
  assert.equal(ctx.manager.getState().status, "error");
  assert.match(ctx.manager.getState().error, /offline/);
  assert.ok(ctx.errors.some((line) => /offline/.test(line)));
});

test("download and install require an update in the right state", async (t) => {
  const ctx = setup();
  t.after(() => ctx.manager.dispose());
  assert.equal((await ctx.manager.download()).ok, false);
  assert.equal(ctx.manager.install().ok, false);
  assert.equal(ctx.updater.downloads, 0);
  assert.equal(ctx.updater.quits, 0);
});

test("dispose cancels the startup check and removes update listeners", async (t) => {
  const ctx = setup({ delayMs: 5, updateInfo: UPDATE_INFO, responses: [0] });
  ctx.manager.dispose();
  await tick(20);
  assert.equal(ctx.updater.checks, 0);
  ctx.updater.emit("update-available", UPDATE_INFO);
  await tick(5);
  assert.equal(ctx.manager.getState().status, "idle");
  assert.equal(ctx.dialog.calls.length, 0);
});
