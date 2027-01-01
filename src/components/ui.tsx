import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { t } from "../lib/i18n";

/**
 * The application background is marked inert/aria-hidden while any Modal is
 * open so it cannot be reached by keyboard, pointer or screen readers. Modals
 * render in a body portal, so this safely excludes the dialog itself.
 * The desktop window titlebar stays live so the frameless window can still be
 * dragged, minimized, maximized or closed while a modal is open.
 */
let openModalCount = 0;
let hiddenBackground: Array<{
  element: HTMLElement;
  inert: boolean;
  ariaHidden: string | null;
}> = [];

function modalBackgroundTargets() {
  const targets = new Set<HTMLElement>();
  const root = document.getElementById("root");
  const shell = document.querySelector<HTMLElement>(".app-shell");
  const titlebar = document.querySelector<HTMLElement>(".window-titlebar");
  if (!titlebar) {
    if (root) targets.add(root);
    if (shell) targets.add(shell);
    return targets;
  }
  // Inert the app content around the titlebar instead of the whole root, which
  // contains the titlebar itself and would swallow its pointer events.
  if (root) {
    const collect = (container: HTMLElement) => {
      for (const child of Array.from(container.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (child === titlebar) continue;
        if (child.contains(titlebar)) collect(child);
        else targets.add(child);
      }
    };
    collect(root);
  }
  if (shell && !targets.has(shell)) targets.add(shell);
  return targets;
}

function hideModalBackground() {
  if (openModalCount === 0) {
    hiddenBackground = [];
    for (const element of modalBackgroundTargets()) {
      hiddenBackground.push({
        element,
        inert: element.inert,
        ariaHidden: element.getAttribute("aria-hidden"),
      });
      element.inert = true;
      element.setAttribute("aria-hidden", "true");
    }
  }
  openModalCount += 1;
}

function restoreModalBackground() {
  openModalCount = Math.max(0, openModalCount - 1);
  if (openModalCount > 0) return;
  for (const { element, inert, ariaHidden } of hiddenBackground) {
    element.inert = inert;
    if (ariaHidden === null) element.removeAttribute("aria-hidden");
    else element.setAttribute("aria-hidden", ariaHidden);
  }
  hiddenBackground = [];
}

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  footer,
  wide,
  settings,
  closeDisabled = false,
  returnFocusTo,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  settings?: boolean;
  /** Block every close path (X, overlay, Escape) while a modal action is busy. */
  closeDisabled?: boolean;
  /**
   * Element that should regain focus when the modal closes. Use this when the
   * original opener may be unmounted before the modal mounts (for example a
   * context menuitem that closes its menu).
   */
  returnFocusTo?: HTMLElement | null;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const explicit =
      returnFocusTo && returnFocusTo.isConnected ? returnFocusTo : null;
    const opener =
      explicit ?? (active && active !== document.body ? active : null);
    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusableIn = (container: ParentNode) =>
      Array.from(container.querySelectorAll<HTMLElement>(focusableSelector)).filter(
        (element) => element.getClientRects().length > 0,
      );
    // Dropdown menus render in their own body portals. Treat an open menu as
    // part of the dialog's focus scope so Tab/Shift+Tab cannot escape it.
    const getMenuFocusable = () =>
      Array.from(document.querySelectorAll<HTMLElement>(".dropdown-menu"))
        .filter((menu) => menu.getClientRects().length > 0)
        .flatMap((menu) => focusableIn(menu));
    const getFocusable = () => [...focusableIn(dialog), ...getMenuFocusable()];

    hideModalBackground();

    if (!dialog.contains(document.activeElement)) {
      const preferred =
        settings
          ? dialog
          : (window.acpRemote?.platform === "android"
              ? null
              : dialog.querySelector<HTMLElement>(
                  "[data-autofocus], input:not([disabled]), textarea:not([disabled]), select:not([disabled])",
                )) ??
            dialog.querySelector<HTMLElement>("[data-autofocus]") ??
            getFocusable()[0] ??
            dialog;
      preferred.focus({ preventScroll: true });
    }

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // A portaled dropdown inside the dialog owns Escape first.
        if (document.querySelector(".dropdown-menu")) return;
        event.preventDefault();
        if (!closeDisabledRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = getFocusable();
      if (items.length === 0) {
        event.preventDefault();
        dialog.focus({ preventScroll: true });
        return;
      }
      const active = document.activeElement;
      const inDialog = active instanceof HTMLElement && dialog.contains(active);
      const inMenu =
        active instanceof HTMLElement && Boolean(active.closest(".dropdown-menu"));
      if (!inDialog && !inMenu) {
        event.preventDefault();
        const target = event.shiftKey ? items[items.length - 1] : items[0];
        target.focus({ preventScroll: true });
        return;
      }
      event.preventDefault();
      const index = active instanceof HTMLElement ? items.indexOf(active) : -1;
      let nextIndex: number;
      if (index === -1) nextIndex = event.shiftKey ? items.length - 1 : 0;
      else if (event.shiftKey) nextIndex = (index - 1 + items.length) % items.length;
      else nextIndex = (index + 1) % items.length;
      items[nextIndex].focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      restoreModalBackground();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const android =
    Boolean(document.querySelector(".app-shell.android")) ||
    window.acpRemote?.platform === "android";

  return createPortal(
    <div
      className={`modal-overlay${android ? " android" : ""}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`modal ${wide ? "wide" : ""} ${settings ? "settings" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-head">
          <div>
            <h2 className="modal-title">{title}</h2>
            {subtitle ? <div className="modal-sub">{subtitle}</div> : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={closeDisabled}
            aria-label={t("Close")}
          >
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="spin" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export function BrandMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 7.5 8.5 12 4 16.5"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M12.5 17H20" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
