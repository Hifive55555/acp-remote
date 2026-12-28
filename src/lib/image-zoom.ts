export type ImageSize = {
  width: number;
  height: number;
};

/** Smallest/largest manual zoom relative to the image's natural pixel size. */
export const MIN_IMAGE_SCALE = 0.02;
export const MAX_IMAGE_SCALE = 8;
/** Multiplier used by the zoom in/out buttons and Ctrl + wheel. */
export const IMAGE_ZOOM_STEP = 1.25;

export function clampImageScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(MAX_IMAGE_SCALE, Math.max(MIN_IMAGE_SCALE, scale));
}

/**
 * Scale that fits the image completely inside the viewport without ever
 * upscaling images smaller than the viewport. Invalid measurements fall back
 * to 1 (natural pixel size).
 */
export function fitImageScale(natural: ImageSize, viewport: ImageSize): number {
  if (
    !Number.isFinite(natural.width) ||
    !Number.isFinite(natural.height) ||
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    natural.width <= 0 ||
    natural.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return 1;
  }
  return clampImageScale(
    Math.min(1, viewport.width / natural.width, viewport.height / natural.height),
  );
}

/** Next scale after zooming in (`direction === 1`) or out (`direction === -1`). */
export function zoomImageScale(
  scale: number,
  direction: 1 | -1,
  step = IMAGE_ZOOM_STEP,
): number {
  const factor = direction > 0 ? step : 1 / step;
  return clampImageScale(clampImageScale(scale) * factor);
}

export function imageZoomPercent(scale: number): number {
  return Math.round(clampImageScale(scale) * 100);
}
