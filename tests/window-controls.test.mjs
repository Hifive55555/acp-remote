import test from "node:test";
import assert from "node:assert/strict";
import {
  WINDOW_CONTROL_ACTIONS,
  applyWindowControl,
  windowStateOf,
} from "../electron/lib/window-controls.mjs";

function fakeWindow({ maximized = false, fullscreen = false, focused = true, destroyed = false } = {}) {
  const calls = [];
  const win = {
    calls,
    maximized,
    fullscreen,
    focused,
    destroyed,
    isDestroyed: () => win.destroyed,
    isMaximized: () => win.maximized,
    isFullScreen: () => win.fullscreen,
    isFocused: () => win.focused,
    minimize: () => calls.push("minimize"),
    maximize: () => {
      calls.push("maximize");
      win.maximized = true;
    },
    unmaximize: () => {
      calls.push("unmaximize");
      win.maximized = false;
    },
    setFullScreen: (value) => {
      calls.push(`fullscreen:${value}`);
      win.fullscreen = value;
    },
    close: () => calls.push("close"),
  };
  return win;
}

test("window controls: snapshot reports maximize, fullscreen and focus state", () => {
  assert.deepEqual(windowStateOf(fakeWindow()), {
    maximized: false,
    fullscreen: false,
    focused: true,
  });
  assert.deepEqual(
    windowStateOf(fakeWindow({ maximized: true, fullscreen: false, focused: false })),
    { maximized: true, fullscreen: false, focused: false },
  );
  assert.equal(windowStateOf(null), null);
  const destroyed = fakeWindow({ destroyed: true });
  assert.equal(windowStateOf(destroyed), null);
});

test("window controls: minimize, maximize toggle, fullscreen exit and close", () => {
  assert.deepEqual(WINDOW_CONTROL_ACTIONS, ["minimize", "toggleMaximize", "close"]);

  const win = fakeWindow();
  assert.equal(applyWindowControl(win, "minimize"), true);
  assert.equal(applyWindowControl(win, "toggleMaximize"), true);
  assert.equal(win.isMaximized(), true);
  assert.equal(applyWindowControl(win, "toggleMaximize"), true);
  assert.equal(win.isMaximized(), false);
  assert.equal(applyWindowControl(win, "close"), true);
  assert.deepEqual(win.calls, [
    "minimize",
    "maximize",
    "unmaximize",
    "close",
  ]);

  const fullscreen = fakeWindow({ fullscreen: true });
  assert.equal(applyWindowControl(fullscreen, "toggleMaximize"), true);
  assert.equal(fullscreen.isFullScreen(), false);
  assert.deepEqual(fullscreen.calls, ["fullscreen:false"]);
});

test("window controls: unknown actions and destroyed windows are ignored", () => {
  const win = fakeWindow();
  assert.equal(applyWindowControl(win, "shutdown"), false);
  assert.deepEqual(win.calls, []);
  assert.equal(applyWindowControl(fakeWindow({ destroyed: true }), "close"), false);
  assert.equal(applyWindowControl(null, "close"), false);
});
