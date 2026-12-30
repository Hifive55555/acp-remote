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

/** Smallest-to-largest visual weights for items around the focused turn. */
const TURN_PICKER_APPEARANCES = [
  { fontSize: 16, opacity: 1 },
  { fontSize: 14.5, opacity: 0.74 },
  { fontSize: 13, opacity: 0.54 },
  { fontSize: 11.5, opacity: 0.38 },
  { fontSize: 10.5, opacity: 0.27 },
  { fontSize: 10, opacity: 0.18 },
] as const;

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
 * Font size and brightness shrink as a turn moves away from the focused turn,
 * both above and below it. Values are unscaled px; the view scales by the UI
 * font-size preference.
 */
export function turnPickerAppearance(distance: number): {
  fontSize: number;
  opacity: number;
} {
  if (!Number.isFinite(distance)) return TURN_PICKER_APPEARANCES[0];
  const index = Math.min(
    Math.abs(Math.trunc(distance)),
    TURN_PICKER_APPEARANCES.length - 1,
  );
  return TURN_PICKER_APPEARANCES[index];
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
