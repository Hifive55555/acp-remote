// Application zoom shortcuts handled in the main process.
//
// Ctrl+= (the physical "=" key) is the zoom-in shortcut because zooming in
// through Ctrl++ requires holding Shift on most layouts. Both forms work, and
// Ctrl+- / Ctrl+0 match Electron's default View menu.

export const ZOOM_LEVEL_STEP = 0.5;
export const MIN_ZOOM_LEVEL = -4;
export const MAX_ZOOM_LEVEL = 4;

/** Map a before-input-event payload to "in" | "out" | "reset" | null. */
export function zoomActionForInput(input) {
  if (!input || input.type !== "keyDown") return null;
  if (!(input.control || input.meta) || input.alt) return null;
  const key = input.key;
  const code = input.code;
  if (key === "=" || key === "+" || code === "NumpadAdd") return "in";
  if (key === "-" || key === "_" || code === "NumpadSubtract") return "out";
  if (key === "0" || code === "Numpad0") return "reset";
  return null;
}

/** Apply one zoom action to the current Chromium zoom level. */
export function zoomLevelForAction(level, action) {
  const current = Number.isFinite(level) ? level : 0;
  if (action === "reset") return 0;
  if (action === "in") return Math.min(MAX_ZOOM_LEVEL, current + ZOOM_LEVEL_STEP);
  if (action === "out") return Math.max(MIN_ZOOM_LEVEL, current - ZOOM_LEVEL_STEP);
  return current;
}
