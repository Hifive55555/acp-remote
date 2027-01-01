import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { placeContextMenu } from "../lib/floating";
import { menuFocusIndex } from "../lib/menu-keyboard";

/**
 * A menu opened at the pointer position, clamped inside the viewport. Focus
 * moves to the first enabled menuitem on open; arrow/Home/End keys navigate
 * with roving focus, Enter/Space activate the focused button, Escape and Tab
 * close the menu, and focus returns to the trigger when it is still mounted.
 */
export function ContextMenu({
  x,
  y,
  label,
  onDismiss,
  returnFocusTo,
  children,
}: {
  x: number;
  y: number;
  label: string;
  onDismiss: () => void;
  /** Element that opened the menu; focus returns here after keyboard/Escape close. */
  returnFocusTo?: HTMLElement | null;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const returnFocusRef = useRef<HTMLElement | null>(returnFocusTo ?? null);
  const restoreFocusRef = useRef(true);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    if (!returnFocusRef.current) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) {
        returnFocusRef.current = active;
      }
    }
    const rect = menu.getBoundingClientRect();
    setPosition(
      placeContextMenu({
        x,
        y,
        menuWidth: rect.width,
        menuHeight: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }),
    );
    menu
      .querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
      ?.focus({ preventScroll: true });
  }, [x, y]);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const getItems = () =>
      Array.from(
        menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
      );

    const onPointerDown = (event: MouseEvent) => {
      if (menu.contains(event.target as Node)) return;
      restoreFocusRef.current = false;
      onDismissRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onDismissRef.current();
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        onDismissRef.current();
        return;
      }
      const items = getItems();
      if (items.length === 0) return;
      const activeIndex = items.indexOf(document.activeElement as HTMLElement);
      const nextIndex = menuFocusIndex(activeIndex, items.length, event.key);
      if (nextIndex === null) return;
      event.preventDefault();
      event.stopPropagation();
      items[nextIndex]?.focus({ preventScroll: true });
    };
    const onResize = () => {
      restoreFocusRef.current = false;
      onDismissRef.current();
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onResize);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onResize);
      window.removeEventListener("resize", onResize);
      const target = returnFocusRef.current;
      if (!restoreFocusRef.current || !target?.isConnected) return;
      const active = document.activeElement;
      if (active && active !== document.body && !menu.contains(active)) return;
      target.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      ref={menuRef}
      tabIndex={-1}
      className="dropdown-menu context-menu"
      role="menu"
      aria-label={label}
      style={position}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}
