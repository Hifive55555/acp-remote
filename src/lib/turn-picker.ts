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

/** A wheel gesture moves exactly one turn and stops at either end. */
export function stepTurnIndex(
  current: number,
  wheelDeltaY: number,
  total: number,
): number {
  if (total <= 0) return 0;
  const step = wheelDeltaY > 0 ? 1 : wheelDeltaY < 0 ? -1 : 0;
  return Math.min(total - 1, Math.max(0, current + step));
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
