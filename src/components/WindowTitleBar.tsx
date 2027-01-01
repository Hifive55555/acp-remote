import { useCallback, useEffect, useState } from "react";
import type {
  AcpRemoteBridge,
  WindowControlAction,
  WindowState,
} from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import { BrandMark } from "./ui";

const INITIAL_STATE: WindowState = {
  maximized: false,
  fullscreen: false,
  focused: true,
};

function MinimizeGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2 6h8" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function MaximizeGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <rect
        x="2.25"
        y="2.25"
        width="7.5"
        height="7.5"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.25"
      />
    </svg>
  );
}

function RestoreGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M4 3.25V2.5a1.25 1.25 0 0 1 1.25-1.25h4.25A1.25 1.25 0 0 1 10.75 2.5v4.25A1.25 1.25 0 0 1 9.5 8h-.75"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <rect
        x="1.25"
        y="4"
        width="6.75"
        height="6.75"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.25"
      />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="m2.75 2.75 6.5 6.5m0-6.5-6.5 6.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Custom desktop window chrome. The window is frameless so the titlebar owns
 * dragging, double-click maximize and the minimize/maximize/close controls.
 */
export function WindowTitleBar({
  api,
  platform,
}: {
  api: AcpRemoteBridge;
  platform: string;
}) {
  useLocale();
  const mac = platform === "darwin";
  const [state, setState] = useState<WindowState>(INITIAL_STATE);

  useEffect(() => {
    let alive = true;
    const off = api.onWindowState((next) => {
      if (!alive || !next) return;
      setState((current) => ({ ...current, ...next }));
    });
    void api
      .getWindowState()
      .then((result) => {
        if (!alive || !result?.ok) return;
        setState((current) => ({
          maximized: result.maximized ?? current.maximized,
          fullscreen: result.fullscreen ?? current.fullscreen,
          focused: result.focused ?? current.focused,
        }));
      })
      .catch(() => {});
    return () => {
      alive = false;
      off?.();
    };
  }, [api]);

  const control = useCallback(
    (action: WindowControlAction) => {
      void api
        .windowControl(action)
        .then((result) => {
          if (!result?.ok) return;
          setState((current) => ({
            maximized: result.maximized ?? current.maximized,
            fullscreen: result.fullscreen ?? current.fullscreen,
            focused: result.focused ?? current.focused,
          }));
        })
        .catch(() => {});
    },
    [api],
  );

  const restored = state.maximized || state.fullscreen;
  const controls = (
    <div
      className="window-controls"
      role="group"
      aria-label={t("Window controls")}
      data-window-controls=""
    >
      {mac ? (
        <button
          type="button"
          className="window-control close"
          data-window-action="close"
          data-tooltip={t("Close window")}
          aria-label={t("Close window")}
          onClick={() => control("close")}
        >
          <CloseGlyph />
        </button>
      ) : null}
      <button
        type="button"
        className="window-control minimize"
        data-window-action="minimize"
        data-tooltip={t("Minimize")}
        aria-label={t("Minimize")}
        onClick={() => control("minimize")}
      >
        <MinimizeGlyph />
      </button>
      <button
        type="button"
        className="window-control maximize"
        data-window-action="toggleMaximize"
        data-tooltip={restored ? t("Restore") : t("Maximize")}
        aria-label={restored ? t("Restore") : t("Maximize")}
        onClick={() => control("toggleMaximize")}
      >
        {restored ? <RestoreGlyph /> : <MaximizeGlyph />}
      </button>
      {!mac ? (
        <button
          type="button"
          className="window-control close"
          data-window-action="close"
          data-tooltip={t("Close window")}
          aria-label={t("Close window")}
          onClick={() => control("close")}
        >
          <CloseGlyph />
        </button>
      ) : null}
    </div>
  );

  return (
    <header
      className={`window-titlebar${mac ? " mac" : ""}${state.focused ? "" : " inactive"}`}
      data-window-titlebar=""
      onDoubleClick={(event) => {
        if ((event.target as Element | null)?.closest("[data-window-controls]")) return;
        control("toggleMaximize");
      }}
    >
      <div className="window-titlebar-brand">
        <span className="window-titlebar-mark" aria-hidden="true">
          <BrandMark size={13} />
        </span>
        <span className="window-titlebar-title">ACP Remote</span>
      </div>
      <div className="window-titlebar-spacer" aria-hidden="true" />
      {controls}
    </header>
  );
}
