// Persisted BrowserWindow geometry and mode, kept free of Electron imports so
// placement and visibility validation can be tested without a desktop window.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const WINDOW_STATE_VERSION = 1;
export const DEFAULT_WINDOW_BOUNDS = Object.freeze({ width: 1320, height: 880 });
export const MIN_WINDOW_WIDTH = 320;
export const MIN_WINDOW_HEIGHT = 640;
export const WINDOW_STATE_SAVE_DEBOUNCE_MS = 300;
/** Titlebar/window overlap required to keep a saved position on its display. */
const MIN_VISIBLE_WIDTH = 80;
const MIN_VISIBLE_HEIGHT = 48;

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function clampDimension(value, minimum) {
  if (!finiteNumber(value) || value <= 0) return null;
  return Math.max(minimum, Math.round(value));
}

/** Validate and normalize saved bounds; returns null when unusable. */
export function normalizeBounds(bounds) {
  if (!bounds || typeof bounds !== "object" || Array.isArray(bounds)) return null;
  const width = clampDimension(bounds.width, MIN_WINDOW_WIDTH);
  const height = clampDimension(bounds.height, MIN_WINDOW_HEIGHT);
  if (width === null || height === null) return null;
  if (!finiteNumber(bounds.x) || !finiteNumber(bounds.y)) return null;
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width,
    height,
  };
}

/** Sanitize a parsed window-state.json payload. */
export function sanitizeStoredWindowState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.version !== WINDOW_STATE_VERSION) return null;
  const bounds = normalizeBounds(value.bounds);
  if (!bounds) return null;
  return {
    bounds,
    maximized: value.maximized === true,
    fullscreen: value.fullscreen === true,
  };
}

/** Read the persisted window state. Missing or malformed files read as null. */
export function readWindowState(filePath) {
  try {
    return sanitizeStoredWindowState(JSON.parse(readFileSync(filePath, "utf8")));
  } catch {
    return null;
  }
}

/** Atomically persist the window state; failures are non-fatal. */
export function writeWindowState(filePath, state) {
  const bounds = normalizeBounds(state?.bounds);
  if (!bounds) return false;
  const payload = {
    version: WINDOW_STATE_VERSION,
    bounds,
    maximized: state?.maximized === true,
    fullscreen: state?.fullscreen === true,
  };
  const tmp = `${filePath}.tmp`;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, filePath);
    return true;
  } catch {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* best effort cleanup */
    }
    return false;
  }
}

/**
 * Capture the current window state. While maximized/fullscreen, Electron's
 * getNormalBounds() keeps the pre-maximize geometry used to restore later.
 */
export function captureWindowState(window) {
  if (!window || window.isDestroyed?.()) return null;
  const bounds = normalizeBounds(window.getNormalBounds?.() ?? window.getBounds?.());
  if (!bounds) return null;
  return {
    bounds,
    maximized: Boolean(window.isMaximized?.()),
    fullscreen: Boolean(window.isFullScreen?.()),
  };
}

/**
 * True when the compositor controls window placement and Electron cannot
 * reliably restore an x/y coordinate (Wayland).
 */
export function isWaylandSession(env = process.env, platform = process.platform) {
  if (platform !== "linux") return false;
  const sessionType = String(env?.XDG_SESSION_TYPE || "").toLowerCase();
  if (sessionType === "wayland") return true;
  if (sessionType === "x11") return false;
  if (env?.WAYLAND_DISPLAY) return true;
  const hint = String(env?.ELECTRON_OZONE_PLATFORM_HINT || "").toLowerCase();
  return hint.includes("wayland");
}

function workAreaOf(display) {
  const area = display?.workArea || display?.bounds;
  if (!area) return null;
  if (
    !finiteNumber(area.x) ||
    !finiteNumber(area.y) ||
    !finiteNumber(area.width) ||
    !finiteNumber(area.height) ||
    area.width <= 0 ||
    area.height <= 0
  ) {
    return null;
  }
  return area;
}

/**
 * Check that enough of the window intersects at least one display work area.
 * With no display information available the saved bounds are accepted.
 */
export function isVisibleOnDisplays(bounds, displays = []) {
  const areas = (Array.isArray(displays) ? displays : [])
    .map(workAreaOf)
    .filter(Boolean);
  if (areas.length === 0) return true;
  return areas.some((area) => {
    const overlapWidth =
      Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const overlapHeight =
      Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    return overlapWidth >= MIN_VISIBLE_WIDTH && overlapHeight >= MIN_VISIBLE_HEIGHT;
  });
}

function centeredBounds({ width, height }, area) {
  return {
    x: Math.round(area.x + Math.max(0, (area.width - width) / 2)),
    y: Math.round(area.y + Math.max(0, (area.height - height) / 2)),
    width,
    height,
  };
}

/**
 * Resolve BrowserWindow geometry for startup. A visible saved position is
 * restored; an off-screen position keeps its size and centers on the primary
 * display. On Wayland only size/window mode are returned because the
 * compositor owns placement.
 */
export function resolveWindowPlacement(
  saved,
  { displays = [], primary = null, wayland = false } = {},
) {
  const savedBounds = saved ? normalizeBounds(saved.bounds) : null;
  const width = savedBounds?.width ?? DEFAULT_WINDOW_BOUNDS.width;
  const height = savedBounds?.height ?? DEFAULT_WINDOW_BOUNDS.height;
  const result = {
    bounds: { width, height },
    maximized: Boolean(savedBounds && saved?.maximized),
    fullscreen: Boolean(savedBounds && saved?.fullscreen),
    restorePosition: false,
  };
  if (wayland || !savedBounds) return result;
  const list = Array.isArray(displays) ? displays : [];
  if (isVisibleOnDisplays(savedBounds, list)) {
    result.bounds = {
      x: savedBounds.x,
      y: savedBounds.y,
      width,
      height,
    };
    result.restorePosition = true;
    return result;
  }
  const area = workAreaOf(primary) || list.map(workAreaOf).find(Boolean) || null;
  if (area) {
    result.bounds = centeredBounds({ width, height }, area);
    result.restorePosition = true;
  }
  return result;
}
