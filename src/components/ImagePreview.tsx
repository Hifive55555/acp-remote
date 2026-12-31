import { Shrink, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  MAX_IMAGE_SCALE,
  MIN_IMAGE_SCALE,
  clampImageScale,
  fitImageScale,
  imageZoomPercent,
  zoomImageScale,
} from "../lib/image-zoom";
import { t, useLocale } from "../lib/i18n";

type ImageSize = { width: number; height: number };

/** Image preview with wheel/pinch zoom, drag panning and double-click zoom. */
export function ImagePreview({
  name,
  mimeType,
  base64,
  src: source,
}: {
  name: string;
} & ({ mimeType: string; base64: string; src?: never } | { src: string; mimeType?: never; base64?: never })) {
  useLocale();
  const src = source ?? `data:${mimeType};base64,${base64}`;
  const [natural, setNatural] = useState<ImageSize | null>(null);
  const [viewport, setViewport] = useState<ImageSize>({ width: 0, height: 0 });
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [manualScale, setManualScale] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  /** Scroll centre as a fraction of the scrollable canvas, kept while zooming. */
  const pendingAnchor = useRef<{ x: number; y: number } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const panStart = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const pinchStart = useRef<{ distance: number; scale: number } | null>(null);

  const fitScale = natural ? fitImageScale(natural, viewport) : 1;
  const scale = zoomMode === "fit" ? fitScale : clampImageScale(manualScale);
  const percent = imageZoomPercent(scale);
  const canZoomOut = scale > MIN_IMAGE_SCALE + 0.001;
  const canZoomIn = scale < MAX_IMAGE_SCALE - 0.001;

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => {
      const style = window.getComputedStyle(element);
      const horizontalPadding =
        (Number.parseFloat(style.paddingLeft) || 0) +
        (Number.parseFloat(style.paddingRight) || 0);
      const verticalPadding =
        (Number.parseFloat(style.paddingTop) || 0) +
        (Number.parseFloat(style.paddingBottom) || 0);
      setViewport({
        width: Math.max(0, element.clientWidth - horizontalPadding),
        height: Math.max(0, element.clientHeight - verticalPadding),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;
    const sync = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
        setNatural({ width: image.naturalWidth, height: image.naturalHeight });
      }
    };
    sync();
    if (image.complete) return;
    image.addEventListener("load", sync);
    return () => image.removeEventListener("load", sync);
  }, [src]);

  const rememberScrollAnchor = useCallback((clientX?: number, clientY?: number) => {
    const element = scrollRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const x = clientX === undefined ? element.clientWidth / 2 : clientX - rect.left;
    const y = clientY === undefined ? element.clientHeight / 2 : clientY - rect.top;
    pendingAnchor.current = {
      x: element.scrollWidth
        ? (element.scrollLeft + x) / element.scrollWidth
        : 0.5,
      y: element.scrollHeight
        ? (element.scrollTop + y) / element.scrollHeight
        : 0.5,
    };
  }, []);

  const setManualZoom = useCallback(
    (nextScale: number) => {
      const next = clampImageScale(nextScale);
      if (Math.abs(next - scale) < 0.0001) {
        // Mode can change without a scale change (fit happens to be 100%);
        // drop any pending anchor so a later resize never applies it.
        pendingAnchor.current = null;
        setZoomMode("manual");
        setManualScale(next);
        return;
      }
      rememberScrollAnchor();
      setZoomMode("manual");
      setManualScale(next);
    },
    [rememberScrollAnchor, scale],
  );

  const setManualZoomAt = useCallback((nextScale: number, clientX?: number, clientY?: number) => {
    const next = clampImageScale(nextScale);
    if (Math.abs(next - scale) < 0.0001) return;
    rememberScrollAnchor(clientX, clientY);
    setZoomMode("manual");
    setManualScale(next);
  }, [rememberScrollAnchor, scale]);

  const zoomIn = useCallback(() => {
    setManualZoom(zoomImageScale(scale, 1));
  }, [scale, setManualZoom]);

  const zoomOut = useCallback(() => {
    setManualZoom(zoomImageScale(scale, -1));
  }, [scale, setManualZoom]);

  const fit = useCallback(() => {
    pendingAnchor.current = null;
    setZoomMode("fit");
  }, []);

  const actualSize = useCallback(() => {
    setManualZoom(1);
  }, [setManualZoom]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    const anchor = pendingAnchor.current;
    if (!element || !anchor) return;
    pendingAnchor.current = null;
    element.scrollLeft = Math.max(
      0,
      anchor.x * element.scrollWidth - element.clientWidth / 2,
    );
    element.scrollTop = Math.max(
      0,
      anchor.y * element.scrollHeight - element.clientHeight / 2,
    );
  }, [scale, natural]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.deltaY === 0) return;
      const direction = event.deltaY < 0 ? 1 : -1;
      setManualZoomAt(zoomImageScale(scale, direction), event.clientX, event.clientY);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [scale, setManualZoomAt]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!element) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    element.setPointerCapture?.(event.pointerId);
    if (pointers.current.size === 2) {
      const [first, second] = [...pointers.current.values()];
      pinchStart.current = {
        distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
        scale,
      };
      panStart.current = null;
      event.preventDefault();
      return;
    }
    if (pointers.current.size === 1) {
      panStart.current = {
        x: event.clientX,
        y: event.clientY,
        left: element.scrollLeft,
        top: element.scrollTop,
      };
    }
  }, [scale]);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    if (!element || !pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size >= 2) {
      const [first, second] = [...pointers.current.values()];
      const distance = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
      const start = pinchStart.current;
      if (start) setManualZoomAt(start.scale * distance / start.distance);
      event.preventDefault();
      return;
    }
    const start = panStart.current;
    if (!start) return;
    element.scrollLeft = start.left - (event.clientX - start.x);
    element.scrollTop = start.top - (event.clientY - start.y);
    event.preventDefault();
  }, [setManualZoomAt]);

  const onPointerEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const element = scrollRef.current;
    pointers.current.delete(event.pointerId);
    if (element?.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    if (pointers.current.size < 2) pinchStart.current = null;
    if (pointers.current.size === 0) panStart.current = null;
  }, []);

  return (
    <div className="preview-image-view">
      <div className="preview-image-toolbar">
        <div className="preview-image-zoom" role="group" aria-label={t("Image zoom controls")}>
          <button
            type="button"
            className="icon-btn"
            onClick={zoomOut}
            disabled={!canZoomOut}
            aria-label={t("Zoom out")}
            data-tooltip={t("Zoom out")}
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            className="preview-image-zoom-label"
            onClick={actualSize}
            aria-label={t("Actual size")}
            data-tooltip={t("Actual size")}
          >
            {percent}%
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={zoomIn}
            disabled={!canZoomIn}
            aria-label={t("Zoom in")}
            data-tooltip={t("Zoom in")}
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            className={`icon-btn preview-image-fit${zoomMode === "fit" ? " active" : ""}`}
            onClick={fit}
            aria-label={t("Fit to window")}
            aria-pressed={zoomMode === "fit"}
            data-tooltip={t("Fit to window")}
          >
            <Shrink size={15} />
          </button>
        </div>
      </div>
      <div
        className={`preview-image-scroll${scale > fitScale + 0.001 ? " is-zoomed" : ""}`}
        ref={scrollRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <img
          ref={imageRef}
          className="preview-image"
          src={src}
          alt={name}
          draggable={false}
          style={
            natural
              ? {
                  width: `${natural.width * scale}px`,
                  height: `${natural.height * scale}px`,
                }
              : { maxWidth: "100%", maxHeight: "100%" }
          }
          onLoad={(event) => {
            const image = event.currentTarget;
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              setNatural({ width: image.naturalWidth, height: image.naturalHeight });
            }
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            if (zoomMode === "manual" && Math.abs(scale - 1) < 0.001) fit();
            else actualSize();
          }}
        />
      </div>
    </div>
  );
}
