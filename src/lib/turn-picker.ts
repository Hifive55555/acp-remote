import { messageTextWithoutAttachmentLines } from "./attachments.ts";
import type { Message } from "./types";

export type TurnPickerItem = {
  id: string;
  text: string;
  attachments: number;
};

export type TurnPickerAnchor = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
};

/** Keep the browser's native menu when right-clicking links inside a message. */
export function isTurnPickerLinkTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const closest = (target as { closest?: unknown }).closest;
  return typeof closest === "function" && Boolean(closest.call(target, "a[href]"));
}

/** Build the floating panel anchor from a user message body rectangle. */
export function turnPickerAnchorFromRect(rect: {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}): TurnPickerAnchor {
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

/** Brightness weights for items around the focused turn. */
const TURN_PICKER_BRIGHTNESS = [1, 0.74, 0.54, 0.38, 0.27, 0.18] as const;

/** User prompts shown by the post-click turn scroller, oldest first. */
export function collectTurnPickerItems(messages: readonly Message[]): TurnPickerItem[] {
  const items: TurnPickerItem[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const attachments = message.attachments ?? [];
    const text = messageTextWithoutAttachmentLines(message.text, attachments).trim();
    items.push({ id: message.id, text, attachments: attachments.length });
  }
  return items;
}

/** Filter user prompts by a case-insensitive text query, preserving their order. */
export function filterTurnPickerItems(
  items: readonly TurnPickerItem[],
  query: string,
): TurnPickerItem[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [...items];
  return items.filter((item) =>
    item.text.toLocaleLowerCase().includes(normalized),
  );
}

/**
 * Brightness fades as a turn moves away from the focused turn, both above and
 * below it. Font metrics stay constant so changing focus never reflows rows.
 */
export function turnPickerBrightness(distance: number): number {
  if (!Number.isFinite(distance)) return TURN_PICKER_BRIGHTNESS[0];
  const index = Math.min(
    Math.abs(Math.trunc(distance)),
    TURN_PICKER_BRIGHTNESS.length - 1,
  );
  return TURN_PICKER_BRIGHTNESS[index];
}

export const TURN_PICKER_WHEEL_STEP = 100;
export const TURN_PICKER_WHEEL_DISCRETE_MIN = 40;
export const TURN_PICKER_WHEEL_MAX_STEPS = 6;

/** Normalize wheel deltas from pixel, line, and page modes to pixels. */
export function normalizeTurnPickerWheelDelta(
  deltaY: number,
  deltaMode = 0,
): number {
  if (!Number.isFinite(deltaY)) return 0;
  const scale = deltaMode === 1 ? 33 : deltaMode === 2 ? 400 : 1;
  return deltaY * scale;
}

/**
 * Convert wheel input into turn steps. A normal wheel notch moves one turn;
 * fast repeated notches or a fast trackpad swipe move multiple turns in
 * proportion to the accumulated deltas, while slow trackpad input accumulates
 * until it reaches one step. The result is always clamped to the list bounds.
 */
export function applyTurnPickerWheel({
  index,
  accumulator,
  delta,
  total,
}: {
  index: number;
  accumulator: number;
  delta: number;
  total: number;
}): { index: number; accumulator: number } {
  if (total <= 0) return { index: 0, accumulator: 0 };
  const clampedIndex = Math.min(
    total - 1,
    Math.max(0, Math.trunc(Number.isFinite(index) ? index : 0)),
  );
  if (!Number.isFinite(delta) || delta === 0) {
    return { index: clampedIndex, accumulator };
  }
  let nextAccumulator = Number.isFinite(accumulator) ? accumulator : 0;
  const direction = Math.sign(delta);
  if (nextAccumulator !== 0 && Math.sign(nextAccumulator) !== direction) {
    nextAccumulator = 0;
  }
  const magnitude = Math.abs(delta);
  if (magnitude >= TURN_PICKER_WHEEL_DISCRETE_MIN) {
    const steps = Math.min(
      TURN_PICKER_WHEEL_MAX_STEPS,
      Math.max(1, Math.floor(magnitude / TURN_PICKER_WHEEL_STEP)),
    );
    return {
      index: Math.min(total - 1, Math.max(0, clampedIndex + direction * steps)),
      accumulator: 0,
    };
  }
  nextAccumulator += delta;
  const count = Math.trunc(Math.abs(nextAccumulator) / TURN_PICKER_WHEEL_STEP);
  if (count < 1) return { index: clampedIndex, accumulator: nextAccumulator };
  const steps = Math.min(TURN_PICKER_WHEEL_MAX_STEPS, count);
  return {
    index: Math.min(
      total - 1,
      Math.max(
        0,
        clampedIndex + Math.sign(nextAccumulator) * steps,
      ),
    ),
    accumulator:
      nextAccumulator -
      Math.sign(nextAccumulator) * count * TURN_PICKER_WHEEL_STEP,
  };
}

/** Index of the item whose center is closest to the viewport center. */
export function nearestTurnIndex(centers: readonly number[], center: number): number {
  if (centers.length === 0) return -1;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < centers.length; index += 1) {
    const distance = Math.abs(centers[index] - center);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

/** Center the floating turn list over its source bubble, clamped to the viewport. */
export function placeTurnPicker({
  anchor,
  width,
  height,
  viewportWidth,
  viewportHeight,
  margin = 12,
}: {
  anchor: TurnPickerAnchor;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
}): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const left = Math.min(Math.max(margin, anchor.right - width), maxLeft);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  const centerY = anchor.top + (anchor.bottom - anchor.top) / 2;
  const top = Math.min(Math.max(margin, centerY - height / 2), maxTop);
  return { left, top };
}
