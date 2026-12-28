import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { placeTooltip } from "../lib/floating";

type ActiveTooltip = {
  element: Element;
  text: string;
};

/** Delay before a hover tooltip appears, long enough to avoid flicker while moving. */
const TOOLTIP_DELAY_MS = 260;

/**
 * Renders all `data-tooltip` labels in a themed floating card instead of the
 * native OS tooltip. Elements keep their normal DOM structure; this layer
 * listens for pointer events on the document and portals the card to <body>
 * so sidebar/list overflow cannot clip it.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<ActiveTooltip | null>(null);
  const [style, setStyle] = useState<CSSProperties>({
    position: "fixed",
    left: 0,
    top: 0,
    visibility: "hidden",
  });
  const tooltipRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<Element | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current === null) return;
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    };
    const hide = () => {
      clearTimer();
      activeRef.current = null;
      setTip(null);
    };
    const tooltipText = (element: Element | null): string | null => {
      const value = element?.getAttribute("data-tooltip");
      return value && value.trim() ? value : null;
    };
    const enter = (element: Element, delay: number) => {
      const text = tooltipText(element);
      if (!text) {
        hide();
        return;
      }
      if (activeRef.current === element) return;
      clearTimer();
      activeRef.current = element;
      setTip(null);
      if (delay <= 0) {
        setTip({ element, text });
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (activeRef.current !== element || !element.isConnected) return;
        const latest = tooltipText(element);
        if (latest) setTip({ element, text: latest });
      }, delay);
    };
    const closestTooltip = (target: EventTarget | null): Element | null =>
      target instanceof Element ? target.closest("[data-tooltip]") : null;
    const onPointerOver = (event: PointerEvent) => {
      const target = closestTooltip(event.target);
      if (!target) {
        if (activeRef.current) hide();
        return;
      }
      enter(target, TOOLTIP_DELAY_MS);
    };
    const onPointerOut = (event: PointerEvent) => {
      const target = closestTooltip(event.target);
      if (!target) return;
      const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (related && target.contains(related)) return;
      if (activeRef.current === target) hide();
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = closestTooltip(event.target);
      if (!target || !target.matches(":focus-visible")) return;
      enter(target, 0);
    };
    const onFocusOut = (event: FocusEvent) => {
      const target = closestTooltip(event.target);
      if (!target) return;
      const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (related && target.contains(related)) return;
      if (activeRef.current === target) hide();
    };
    const onPointerDown = () => {
      if (activeRef.current) hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeRef.current) hide();
    };
    const onViewportChange = () => {
      if (activeRef.current) hide();
    };

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    return () => {
      clearTimer();
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
    };
  }, []);

  useLayoutEffect(() => {
    if (!tip) return;
    const node = tooltipRef.current;
    if (!node) return;
    const place = () => {
      if (!tip.element.isConnected) {
        setTip(null);
        return;
      }
      const rect = tip.element.getBoundingClientRect();
      const placement = placeTooltip({
        anchor: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        tooltipWidth: node.offsetWidth,
        tooltipHeight: node.offsetHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      });
      setStyle({
        position: "fixed",
        left: placement.left,
        top: placement.top,
        visibility: "visible",
      });
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(node);
    return () => observer?.disconnect();
  }, [tip]);

  if (!tip) return null;
  return createPortal(
    <div ref={tooltipRef} className="tooltip-layer" role="tooltip" style={style}>
      {tip.text}
    </div>,
    document.body,
  );
}
