// Window state and custom titlebar controls, kept free of Electron imports so
// the action mapping can be tested without launching a desktop window.

export const WINDOW_CONTROL_ACTIONS = Object.freeze([
  "minimize",
  "toggleMaximize",
  "close",
]);

/** Snapshot of the window state the custom titlebar renders. */
export function windowStateOf(window) {
  if (!window || window.isDestroyed?.()) return null;
  return {
    maximized: Boolean(window.isMaximized?.()),
    fullscreen: Boolean(window.isFullScreen?.()),
    focused: Boolean(window.isFocused?.()),
  };
}

/**
 * Apply one titlebar action to the BrowserWindow.
 * Returns false when the window is gone or the action is unknown.
 */
export function applyWindowControl(window, action) {
  if (!window || window.isDestroyed?.()) return false;
  switch (action) {
    case "minimize":
      window.minimize?.();
      return true;
    case "toggleMaximize":
      if (window.isFullScreen?.()) window.setFullScreen?.(false);
      else if (window.isMaximized?.()) window.unmaximize?.();
      else window.maximize?.();
      return true;
    case "close":
      window.close?.();
      return true;
    default:
      return false;
  }
}
