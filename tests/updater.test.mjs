// Auto-update prompt flow, tested with an EventEmitter fake updater and fake
// dialogs (no Electron needed).

import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { startAutoUpdater } from "../electron/lib/updater.mjs";

class FakeUpdater extends EventEmitter {
  constructor() {
    super();
    this.autoDownload = true;
    this.autoInstallOnAppQuit = false;
    this.checks = 0;
    this.downloads = 0;
    this.quits = 0;
    this.downloadError = null;
  }
  async checkForUpdates() {
    this.checks += 1;
    return null;
  }
  async downloadUpdate() {
    this.downloads += 1;
    if (this.downloadError) throw this.downloadError;
  }
  quitAndInstall() {
    this.quits += 1;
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

function setup({ responses = [], env = { APPIMAGE: "/tmp/acp.AppImage" }, platform = "linux", isPackaged = true } = {}) {
  const updater = new FakeUpdater();
  const dialog = makeDialog(responses);
  const app = { getVersion: () => "0.1.0-beta.1" };
  const errors = [];
  const log = { error: (...args) => errors.push(args.join(" ")) };
  const stop = startAutoUpdater({
    autoUpdater: updater,
    dialog,
    getWindow: () => null,
    app,
    isPackaged,
    platform,
    env,
    log,
    delayMs: 5,
  });
  return { updater, dialog, stop, errors };
}

const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

/** Emit an event and let the async listener settle. */
async function fire(updater, event, payload) {
  updater.emit(event, payload);
  await tick(5);
}

test("updater is disabled outside packaged builds or when explicitly disabled", () => {
  assert.equal(setup({ isPackaged: false }).stop, null);
  assert.equal(setup({ env: { ACP_REMOTE_DISABLE_UPDATER: "1", APPIMAGE: "/tmp/a" } }).stop, null);
  // A .deb install has no APPIMAGE variable, so it relies on the package manager.
  assert.equal(setup({ env: {} }).stop, null);
});

test("updater checks after the delay and leaves automatic download to the prompt", async (t) => {
  const { updater, stop } = setup();
  t.after(() => stop?.());
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(updater.checks, 0);
  await tick();
  assert.equal(updater.checks, 1);
});

test("update-available prompts and downloads only after the user confirms", async (t) => {
  const confirmed = setup({ responses: [0] });
  t.after(() => confirmed.stop?.());
  await fire(confirmed.updater, "update-available", { version: "0.1.0-beta.2" });
  assert.equal(confirmed.dialog.calls.length, 1);
  assert.match(confirmed.dialog.calls[0].message, /0\.1\.0-beta\.2/);
  assert.match(confirmed.dialog.calls[0].detail, /0\.1\.0-beta\.1/);
  assert.deepEqual(confirmed.dialog.calls[0].buttons, ["下载更新", "稍后"]);
  assert.equal(confirmed.updater.downloads, 1);

  const declined = setup({ responses: [1] });
  t.after(() => declined.stop?.());
  await fire(declined.updater, "update-available", { version: "0.1.0-beta.2" });
  assert.equal(declined.dialog.calls.length, 1);
  assert.equal(declined.updater.downloads, 0);
});

test("a failed download is shown to the user", async (t) => {
  const { updater, dialog, errors, stop } = setup({ responses: [0, 0] });
  t.after(() => stop?.());
  updater.downloadError = new Error("network down");
  await fire(updater, "update-available", { version: "0.1.0-beta.2" });
  assert.equal(dialog.calls.length, 2);
  assert.equal(dialog.calls[1].type, "error");
  assert.match(dialog.calls[1].detail, /network down/);
  assert.ok(errors.some((line) => /download failed/.test(line)));
});

test("update-downloaded asks before restarting and installs on confirm", async (t) => {
  const confirmed = setup({ responses: [0] });
  t.after(() => confirmed.stop?.());
  await fire(confirmed.updater, "update-downloaded", { version: "0.1.0-beta.2" });
  assert.equal(confirmed.dialog.calls.length, 1);
  assert.match(confirmed.dialog.calls[0].message, /0\.1\.0-beta\.2/);
  assert.deepEqual(confirmed.dialog.calls[0].buttons, ["立即重启", "稍后"]);
  assert.equal(confirmed.updater.quits, 1);

  const declined = setup({ responses: [1] });
  t.after(() => declined.stop?.());
  await fire(declined.updater, "update-downloaded", { version: "0.1.0-beta.2" });
  assert.equal(declined.updater.quits, 0);
});

test("an update check error is logged without crashing", async (t) => {
  const { updater, errors, stop } = setup();
  t.after(() => stop?.());
  await fire(updater, "error", new Error("offline"));
  assert.ok(errors.some((line) => /offline/.test(line)));
});
