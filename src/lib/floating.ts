// Placement for floating menus anchored to a sidebar trigger. The menus are
// portaled to <body> so an ancestor's `overflow: hidden` (the sidebar clips its
// own content) can no longer cut them off from the conversation area.

export type FloatingAnchorRect = {
  left: number;
  right: number;
  top: number;
};

export type FloatingMenuPlacementInput = {
  anchor: FloatingAnchorRect;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Gap between the anchor and the menu. */
  gap?: number;
  /** Minimum gap kept between the menu and each viewport edge. */
  margin?: number;
};

export type FloatingMenuPlacement = {
  left: number;
  top: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Prefer the anchor's right side, flip left when needed, and clamp to viewport. */
export function placeFloatingMenu({
  anchor,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  gap = 8,
  margin = 8,
}: FloatingMenuPlacementInput): FloatingMenuPlacement {
  const width = Math.max(0, menuWidth);
  const height = Math.max(0, menuHeight);
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);

  let left = anchor.right + gap;
  if (left > maxLeft) {
    const flipped = anchor.left - gap - width;
    left = flipped >= margin ? flipped : maxLeft;
  }

  return {
    left: clamp(left, margin, maxLeft),
    top: clamp(anchor.top, margin, maxTop),
  };
}

export type ContextMenuPlacementInput = {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Minimum gap kept between the menu and each viewport edge. */
  margin?: number;
};

/** Place a context menu at the pointer, flipping it inside the viewport. */
export function placeContextMenu({
  x,
  y,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
  margin = 8,
}: ContextMenuPlacementInput): FloatingMenuPlacement {
  const width = Math.max(0, menuWidth);
  const height = Math.max(0, menuHeight);
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  const preferredLeft = x + width > viewportWidth - margin ? x - width : x;
  const preferredTop = y + height > viewportHeight - margin ? y - height : y;
  return {
    left: clamp(preferredLeft, margin, maxLeft),
    top: clamp(preferredTop, margin, maxTop),
  };
}

export type TooltipPlacementInput = {
  anchor: { left: number; right: number; top: number; bottom: number };
  tooltipWidth: number;
  tooltipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
};

export type TooltipPlacement = {
  left: number;
  top: number;
  placement: "top" | "bottom";
};

/**
 * Place a tooltip close to its anchor: below when it fits, above when the
 * anchor is near the bottom edge, and clamped into the viewport horizontally.
 */
export function placeTooltip({
  anchor,
  tooltipWidth,
  tooltipHeight,
  viewportWidth,
  viewportHeight,
  gap = 8,
  margin = 8,
}: TooltipPlacementInput): TooltipPlacement {
  const width = Math.max(0, tooltipWidth);
  const height = Math.max(0, tooltipHeight);
  const maxLeft = Math.max(margin, viewportWidth - width - margin);
  const maxTop = Math.max(margin, viewportHeight - height - margin);
  const centered = anchor.left + (anchor.right - anchor.left - width) / 2;
  const left = clamp(centered, margin, maxLeft);

  const below = anchor.bottom + gap;
  const above = anchor.top - gap - height;
  if (below <= viewportHeight - margin) {
    return { left, top: clamp(below, margin, maxTop), placement: "bottom" };
  }
  if (above >= margin) {
    return { left, top: clamp(above, margin, maxTop), placement: "top" };
  }
  const placement = anchor.top - margin >= viewportHeight - margin - anchor.bottom ? "top" : "bottom";
  return {
    left,
    top: clamp(placement === "top" ? above : below, margin, maxTop),
    placement,
  };
}
