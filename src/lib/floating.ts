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
