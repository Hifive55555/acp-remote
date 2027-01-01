import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  WINDOW_CONTROL_ACTIONS,
  applyWindowControl,
  windowStateOf,
} from "../electron/lib/window-controls.mjs";
import {
  DEFAULT_WINDOW_BOUNDS,
  captureWindowState,
  isWaylandSession,
  readWindowState,
  resolveWindowPlacement,
  writeWindowState,
} from "../electron/lib/window-state.mjs";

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

test("window state: bounds and maximized state round-trip through disk", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-window-state-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "electron-user-data", "window-state.json");
  assert.equal(readWindowState(file), null);

  const state = {
    bounds: { x: 40, y: 60, width: 1280, height: 880 },
    maximized: true,
    fullscreen: false,
  };
  assert.equal(writeWindowState(file, state), true);
  assert.deepEqual(readWindowState(file), state);
  const disk = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(disk.version, 1);
  assert.deepEqual(disk.bounds, state.bounds);
  assert.equal(disk.maximized, true);
  assert.equal(disk.fullscreen, false);

  writeFileSync(file, "{broken", "utf8");
  assert.equal(readWindowState(file), null);
  writeFileSync(
    file,
    JSON.stringify({ version: 1, bounds: { x: 0, y: 0, width: -10, height: 500 } }),
    "utf8",
  );
  assert.equal(readWindowState(file), null);
});

test("window state: capture uses normal bounds when maximized", () => {
  const maximized = {
    isDestroyed: () => false,
    getNormalBounds: () => ({ x: 120, y: 80, width: 1280, height: 880 }),
    getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    isMaximized: () => true,
    isFullScreen: () => false,
  };
  assert.deepEqual(captureWindowState(maximized), {
    bounds: { x: 120, y: 80, width: 1280, height: 880 },
    maximized: true,
    fullscreen: false,
  });
  const fallback = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 1, y: 2, width: 1000, height: 700 }),
    isMaximized: () => false,
    isFullScreen: () => true,
  };
  assert.deepEqual(captureWindowState(fallback), {
    bounds: { x: 1, y: 2, width: 1000, height: 700 },
    maximized: false,
    fullscreen: true,
  });
  assert.equal(captureWindowState(null), null);
  assert.equal(captureWindowState({ isDestroyed: () => true }), null);
});

test("window state: placement restores visible bounds and recenters off-screen windows", () => {
  const displays = [
    {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 24, width: 1920, height: 1056 },
    },
    {
      bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
      workArea: { x: 1920, y: 0, width: 2560, height: 1440 },
    },
  ];
  const saved = {
    bounds: { x: 140, y: 90, width: 1280, height: 880 },
    maximized: false,
    fullscreen: false,
  };
  assert.deepEqual(
    resolveWindowPlacement(saved, { displays, primary: displays[0] }),
    {
      bounds: { x: 140, y: 90, width: 1280, height: 880 },
      maximized: false,
      fullscreen: false,
      restorePosition: true,
    },
  );

  const onSecond = {
    ...saved,
    bounds: { x: 2000, y: 100, width: 1280, height: 880 },
  };
  const secondPlacement = resolveWindowPlacement(onSecond, {
    displays,
    primary: displays[0],
  });
  assert.equal(secondPlacement.bounds.x, 2000);
  assert.equal(secondPlacement.bounds.y, 100);

  const offscreen = {
    bounds: { x: 5000, y: 4000, width: 1280, height: 880 },
    maximized: true,
    fullscreen: false,
  };
  const fallback = resolveWindowPlacement(offscreen, {
    displays,
    primary: displays[0],
  });
  assert.equal(fallback.restorePosition, true);
  assert.equal(fallback.bounds.width, 1280);
  assert.equal(fallback.bounds.height, 880);
  assert.equal(fallback.bounds.x, 320);
  assert.equal(fallback.bounds.y, 112);
  assert.equal(fallback.maximized, true);

  assert.deepEqual(resolveWindowPlacement(null, { displays, primary: displays[0] }), {
    bounds: { width: DEFAULT_WINDOW_BOUNDS.width, height: DEFAULT_WINDOW_BOUNDS.height },
    maximized: false,
    fullscreen: false,
    restorePosition: false,
  });
});

test("window state: Wayland restores size and mode without forcing a position", () => {
  const saved = {
    bounds: { x: 100, y: 100, width: 1280, height: 880 },
    maximized: true,
    fullscreen: false,
  };
  assert.deepEqual(resolveWindowPlacement(saved, { wayland: true }), {
    bounds: { width: 1280, height: 880 },
    maximized: true,
    fullscreen: false,
    restorePosition: false,
  });
  assert.equal(isWaylandSession({ XDG_SESSION_TYPE: "wayland" }, "linux"), true);
  assert.equal(isWaylandSession({ WAYLAND_DISPLAY: "wayland-0" }, "linux"), true);
  assert.equal(
    isWaylandSession({ XDG_SESSION_TYPE: "x11", WAYLAND_DISPLAY: "wayland-0" }, "linux"),
    false,
  );
  assert.equal(isWaylandSession({ XDG_SESSION_TYPE: "wayland" }, "win32"), false);
});

test("window state: main process saves geometry and restores it on launch", () => {
  const main = readFileSync(
    new URL("../electron/main.mjs", import.meta.url),
    "utf8",
  );
  assert.match(main, /from "\.\/lib\/window-state\.mjs"/);
  assert.match(main, /join\(stateDir\(\), "window-state\.json"\)/);
  assert.match(main, /readWindowState\(windowStatePath\)/);
  assert.match(main, /resolveWindowPlacement\(savedWindowState/);
  assert.match(main, /getAllDisplays\?\.\(\)/);
  assert.match(main, /scheduleWindowStateSave/);
  assert.match(main, /mainWindow\.on\("close"[\s\S]{0,240}persistWindowState\(\)/);
  assert.match(main, /placement\.maximized[\s\S]{0,80}mainWindow\.maximize\(\)/);
});
