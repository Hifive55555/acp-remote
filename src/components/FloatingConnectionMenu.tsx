import { createPortal } from "react-dom";
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { placeFloatingMenu } from "../lib/floating";

/**
 * A connection menu rendered at the body level. The connection bar lives in the
 * sidebar, whose `overflow: hidden` used to clip the menu at the sidebar edge
 * (so it looked like the conversation pane painted over it). Portaling plus
 * fixed positioning keeps the whole floating window above the app.
 */
export function FloatingConnectionMenu({
  anchor,
  className,
  label,
  children,
}: {
  /** The button the menu is anchored to. */
  anchor: HTMLElement;
  className: string;
  label: string;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({
    left: 0,
    top: 0,
    visibility: "hidden",
  });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const { left, top } = placeFloatingMenu({
        anchor: { left: rect.left, right: rect.right, top: rect.top },
        menuWidth: menu.offsetWidth,
        menuHeight: menu.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      setStyle({ left, top, visibility: "visible" });
    };
    place();
    window.addEventListener("resize", place);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(menu);
    return () => {
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
  }, [anchor]);

  return createPortal(
    <div ref={menuRef} className={className} role="menu" aria-label={label} style={style}>
      {children}
    </div>,
    document.body,
  );
}
