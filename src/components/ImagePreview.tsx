import { Shrink, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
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
type Point = { x: number; y: number };
type ZoomAnchor = { imagePoint: Point; clientPoint: Point };

function measurePinch(points: Iterable<Point>) {
  const [a, b] = Array.from(points);
  return {
    distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
  };
}

/** Image preview with wheel/pinch zoom, drag panning and double-click zoom. */
export function ImagePreview({
  name,
  mimeType,
  base64,
  src: source,
  gestures = false,
}: {
  name: string;
  gestures?: boolean;
} & ({ mimeType: string; base64: string; src?: never } | { src: string; mimeType?: never; base64?: never })) {
  useLocale();
  const src = source ?? `data:${mimeType};base64,${base64}`;
  const [natural, setNatural] = useState<ImageSize | null>(null);
  const [viewport, setViewport] = useState<ImageSize>({ width: 0, height: 0 });
  const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
  const [manualScale, setManualScale] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const pendingAnchor = useRef<ZoomAnchor | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const pinchStart = useRef<{ distance: number; scale: number; imagePoint: Point } | null>(null);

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

  const readZoomAnchor = useCallback((point?: Point): ZoomAnchor | null => {
    const element = scrollRef.current;
    const bounds = imageRef.current?.getBoundingClientRect();
    if (!element || !bounds?.width || !bounds.height) return null;
    const viewport = element.getBoundingClientRect();
    const clientPoint = point ?? {
      x: viewport.left + element.clientWidth / 2,
      y: viewport.top + element.clientHeight / 2,
    };
    return {
      imagePoint: {
        x: (clientPoint.x - bounds.left) / bounds.width,
        y: (clientPoint.y - bounds.top) / bounds.height,
      },
      clientPoint,
    };
  }, []);

  const applyZoomAnchor = useCallback(({ imagePoint, clientPoint }: ZoomAnchor) => {
    const element = scrollRef.current;
    const bounds = imageRef.current?.getBoundingClientRect();
    if (!element || !bounds) return;
    element.scrollLeft += bounds.left + imagePoint.x * bounds.width - clientPoint.x;
    element.scrollTop += bounds.top + imagePoint.y * bounds.height - clientPoint.y;
  }, []);

  const setManualZoom = useCallback(
    (nextScale: number, anchor = readZoomAnchor()) => {
      const next = clampImageScale(nextScale);
      if (next === scale) {
        // The centre of a pinch can move without changing its scale.
        if (anchor) applyZoomAnchor(anchor);
      } else {
        pendingAnchor.current = anchor;
      }
      setZoomMode("manual");
      setManualScale(next);
    },
    [applyZoomAnchor, readZoomAnchor, scale],
  );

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
    const anchor = pendingAnchor.current;
    pendingAnchor.current = null;
    if (anchor) applyZoomAnchor(anchor);
  }, [scale, natural, applyZoomAnchor]);

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    if (!gestures && !event.ctrlKey && !event.metaKey) return;
    if (event.deltaY === 0) return;
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    const anchor = gestures ? readZoomAnchor({ x: event.clientX, y: event.clientY }) : readZoomAnchor();
    setManualZoom(zoomImageScale(scale, direction), anchor);
  });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => handleWheel(event);
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || pointers.current.size >= 2) return;
    // Capture on the original target so double-click still reaches the image.
    (event.target as Element).setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const { distance, center } = measurePinch(pointers.current.values());
      const anchor = readZoomAnchor(center);
      if (anchor) pinchStart.current = { distance, scale, imagePoint: anchor.imagePoint };
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const start = pinchStart.current;
      if (start) {
        const { distance, center } = measurePinch(pointers.current.values());
        setManualZoom(start.scale * distance / start.distance, { imagePoint: start.imagePoint, clientPoint: center });
      }
    } else {
      event.currentTarget.scrollLeft += previous.x - event.clientX;
      event.currentTarget.scrollTop += previous.y - event.clientY;
    }
    event.preventDefault();
  };

  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (pointers.current.delete(event.pointerId)) pinchStart.current = null;
  };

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
        className={`preview-image-scroll${gestures ? " has-gestures" : ""}${scale > fitScale + 0.001 ? " is-zoomed" : ""}`}
        ref={scrollRef}
        onPointerDown={gestures ? onPointerDown : undefined}
        onPointerMove={gestures ? onPointerMove : undefined}
        onPointerUp={gestures ? onPointerEnd : undefined}
        onPointerCancel={gestures ? onPointerEnd : undefined}
        onLostPointerCapture={gestures ? onPointerEnd : undefined}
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
