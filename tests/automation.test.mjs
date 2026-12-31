import test from "node:test";
import assert from "node:assert/strict";
import { createAutomation } from "../electron/lib/automation.mjs";

function fakeWindow() {
  const bounds = { x: 0, y: 0, width: 1320, height: 880 };
  const events = [];
  return {
    events,
    bounds,
    webContents: {
      async executeJavaScript(code) {
        return { code };
      },
      sendInputEvent(event) {
        events.push(event);
      },
      reload() {},
    },
    isDestroyed: () => false,
    getBounds: () => bounds,
    isVisible: () => true,
    isMaximized: () => false,
    isMinimized: () => false,
    isFocused: () => true,
    show() {},
    hide() {},
    focus() {},
    minimize() {},
    maximize() {},
    unmaximize() {},
    restore() {},
    setSize(width, height) {
      bounds.width = width;
      bounds.height = height;
    },
    setBounds(next) {
      Object.assign(bounds, next);
    },
    close() {},
    async capturePage() {
      return {
        getSize: () => ({ width: 10, height: 20 }),
        toPNG: () => Buffer.from("png"),
      };
    },
  };
}

async function command(url, action, payload = {}) {
  const response = await fetch(`${url}/command`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, ...payload }),
  });
  return response.json();
}

test("automation bridge exposes renderer, clipboard, window, shell and native dialog controls", async (t) => {
  const win = fakeWindow();
  let clipboardText = "";
  let quitCalled = false;
  const automation = await createAutomation({
    port: 0,
    dialog: {},
    shell: {},
    clipboard: {
      readText: async () => clipboardText,
      writeText: async (text) => { clipboardText = text; },
      clear: async () => { clipboardText = ""; },
    },
    getWindow: () => win,
    getController: () => ({ getRendererSnapshot: () => ({ conversations: [] }) }),
    getAppInfo: () => ({ version: "0.1.0-beta.12", packaged: true }),
    quit: () => { quitCalled = true; },
  });
  t.after(() => automation.close());

  assert.equal((await (await fetch(`${automation.url}/health`)).json()).windowReady, true);
  assert.deepEqual((await command(automation.url, "eval", { code: "1+1" })).result, { code: "1+1" });
  assert.deepEqual((await command(automation.url, "state")).result, { conversations: [] });
  const shot = await command(automation.url, "screenshot");
  assert.equal(shot.result.base64, Buffer.from("png").toString("base64"));

  await command(automation.url, "clipboard", { operation: "write", text: "复制成功" });
  assert.equal((await command(automation.url, "clipboard", { operation: "read" })).result.text, "复制成功");

  // Start the dialog resolution in the background before responding.
  const pendingOpen = automation.dialog.showOpenDialog(win, { title: "选择目录", properties: ["openDirectory"] });
  const dialogs = (await command(automation.url, "dialogs")).result.dialogs;
  assert.equal(dialogs.at(-1).options.title, "选择目录");
  const responded = await command(automation.url, "respond", {
    id: dialogs.at(-1).id,
    filePaths: ["/tmp/picked"],
  });
  assert.deepEqual(responded.result.result, { canceled: false, filePaths: ["/tmp/picked"] });
  assert.deepEqual(await pendingOpen, { canceled: false, filePaths: ["/tmp/picked"] });

  const pendingMessage = automation.dialog.showMessageBox(win, {
    message: "Trust plugin?",
    buttons: ["Cancel", "Trust"],
    defaultId: 0,
  });
  const messageDialog = (await command(automation.url, "dialogs")).result.dialogs[0];
  await command(automation.url, "respond", { id: messageDialog.id, response: 1 });
  assert.deepEqual(await pendingMessage, { response: 1, checkboxChecked: false });

  automation.dialog.showErrorBox("标题", "错误内容");
  const errorDialogs = (await command(automation.url, "dialogs")).result.dialogs;
  assert.equal(errorDialogs.at(-1).kind, "error");
  assert.equal((await command(automation.url, "respond", { kind: "error" })).result.dismissed, true);

  await automation.shell.openExternal("https://example.com");
  automation.shell.showItemInFolder("/tmp/file");
  const events = (await command(automation.url, "events")).result.shell;
  assert.deepEqual(events.map((item) => item.type), ["openExternal", "showItemInFolder"]);

  const resized = await command(automation.url, "window", { operation: "setSize", width: 390, height: 844 });
  assert.equal(resized.result.window.bounds.width, 390);
  await command(automation.url, "input", { event: { type: "keyDown", keyCode: "Escape" } });
  assert.equal(win.events.length, 1);
  await command(automation.url, "quit");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(quitCalled, true);
});
