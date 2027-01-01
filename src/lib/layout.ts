// Wide windows protect the conversation width and collapse the least recently
// requested sidebar when needed. Narrow windows show one full-width sidebar
// at a time, independently of the user's wide-window preferences.

export const LEFT_SIDEBAR_WIDTH = 272;
export const LEFT_RAIL_WIDTH = 48;
export const PREVIEW_MIN_WIDTH = 300;
export const PREVIEW_MAX_WIDTH = 760;
export const PREVIEW_DEFAULT_WIDTH = 460;
export const MIN_CENTER_WIDTH = 560;
/** Below this width an opened sidebar covers the whole window. */
export const SIDEBAR_FULLSCREEN_BREAKPOINT = 512;
/** Above this width the docked layout keeps MIN_CENTER_WIDTH for the conversation. */
export const WIDE_LAYOUT_BREAKPOINT = 1024;
/** In the compact docked range (512-1024px) the center may shrink to this width. */
export const COMPACT_MIN_CENTER_WIDTH = 240;

export type SidebarFocus = "left" | "right";
export type FullscreenSidebar = SidebarFocus | null;

export type SidebarLayoutInput = {
  viewportWidth: number;
  /** Android keeps touch navigation in landscape and split screen. */
  mobile?: boolean;
  /** The user's own preference: is the left sidebar open? */
  leftOpen: boolean;
  /** The user's own preference: is the right preview sidebar open? */
  rightOpen: boolean;
  /** The user's preferred right preview width. */
  rightWidth: number;
  /** Which sidebar the user most recently asked to show. */
  focused: SidebarFocus;
  /** Sidebar explicitly opened in narrow mode, or null to show the conversation. */
  fullscreenSidebar: FullscreenSidebar;
  hasConversation: boolean;
};

export type SidebarLayout = {
  narrow: boolean;
  fullscreenSidebar: FullscreenSidebar;
  /** Width of the left sidebar shell. */
  leftWidth: number;
  /** Width of the expanded left panel. */
  leftPanelWidth: number;
  leftCollapsed: boolean;
  /** The left sidebar was open by preference but had to collapse for space. */
  leftAutoCollapsed: boolean;
  rightVisible: boolean;
  /** Effective width used for the right preview (or its preferred width if hidden). */
  rightWidth: number;
  /** Largest width the preview resizer may use right now. */
  rightMaxWidth: number;
  /** The right sidebar was open by preference but had to hide for space. */
  rightAutoCollapsed: boolean;
  /** Whether the left sidebar can be expanded without squeezing the center. */
  leftExpandable: boolean;
  /** Whether the right preview can be shown without squeezing the center. */
  rightAvailable: boolean;
  centerWidth: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeSidebarLayout({
  viewportWidth,
  mobile = false,
  leftOpen,
  rightOpen,
  rightWidth,
  focused,
  fullscreenSidebar,
  hasConversation,
}: SidebarLayoutInput): SidebarLayout {
  const viewport = Math.max(0, Math.floor(Number(viewportWidth) || 0));
  if (mobile || viewport < SIDEBAR_FULLSCREEN_BREAKPOINT) {
    const active = fullscreenSidebar === "right" && !hasConversation ? null : fullscreenSidebar;
    const railWidth = mobile ? 0 : Math.min(LEFT_RAIL_WIDTH, viewport);
    return {
      narrow: true,
      fullscreenSidebar: active,
      leftWidth: active === "left" ? viewport : active === "right" ? 0 : railWidth,
      leftPanelWidth: viewport,
      leftCollapsed: active !== "left",
      leftAutoCollapsed: false,
      rightVisible: active === "right",
      rightWidth: viewport,
      rightMaxWidth: viewport,
      rightAutoCollapsed: false,
      leftExpandable: true,
      rightAvailable: hasConversation,
      centerWidth: active === null ? viewport - railWidth : 0,
    };
  }

  const minCenterWidth =
    viewport < WIDE_LAYOUT_BREAKPOINT ? COMPACT_MIN_CENTER_WIDTH : MIN_CENTER_WIDTH;
  const leftFull = LEFT_SIDEBAR_WIDTH;
  const preferredRight = clamp(
    Number.isFinite(Number(rightWidth)) ? Number(rightWidth) : PREVIEW_DEFAULT_WIDTH,
    PREVIEW_MIN_WIDTH,
    PREVIEW_MAX_WIDTH,
  );
  const docked = { narrow: false, fullscreenSidebar: null, leftPanelWidth: leftFull };

  const rightFit = (leftUsed: number): { width: number; max: number } | null => {
    const max = Math.min(PREVIEW_MAX_WIDTH, viewport - leftUsed - minCenterWidth);
    if (max < PREVIEW_MIN_WIDTH) return null;
    return { width: Math.min(preferredRight, max), max };
  };

  const rightAvailable =
    viewport - LEFT_RAIL_WIDTH - minCenterWidth >= PREVIEW_MIN_WIDTH;
  if (!rightOpen) {
    const leftCanExpand = leftOpen && viewport - leftFull >= minCenterWidth;
    const leftCollapsed = !leftCanExpand;
    const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
    return {
      ...docked,
      leftWidth,
      leftCollapsed,
      leftAutoCollapsed: leftOpen && leftCollapsed,
      rightVisible: false,
      rightWidth: preferredRight,
      rightMaxWidth: Math.max(
        PREVIEW_MIN_WIDTH,
        Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - minCenterWidth),
      ),
      rightAutoCollapsed: false,
      leftExpandable: viewport - leftFull >= minCenterWidth,
      rightAvailable,
      centerWidth: viewport - leftWidth,
    };
  }

  if (!leftOpen) {
    const fit = rightFit(LEFT_RAIL_WIDTH);
    const rightVisible = fit !== null;
    const rightOut = fit ? fit.width : preferredRight;
    return {
      ...docked,
      leftWidth: LEFT_RAIL_WIDTH,
      leftCollapsed: true,
      leftAutoCollapsed: false,
      rightVisible,
      rightWidth: rightOut,
      rightMaxWidth: fit
        ? fit.max
        : Math.max(Math.min(PREVIEW_MAX_WIDTH, viewport - LEFT_RAIL_WIDTH - minCenterWidth), PREVIEW_MIN_WIDTH),
      rightAutoCollapsed: !rightVisible,
      leftExpandable: viewport - leftFull >= minCenterWidth,
      rightAvailable,
      centerWidth: viewport - LEFT_RAIL_WIDTH - (rightVisible ? rightOut : 0),
    };
  }

  // Both sidebars are open by preference. Prefer the full left sidebar while
  // the right preview can still fit at its minimum width without squeezing the
  // center; otherwise collapse whichever sidebar the user did not just ask for.
  const both = rightFit(leftFull);
  if (both) {
    return {
      ...docked,
      leftWidth: leftFull,
      leftCollapsed: false,
      leftAutoCollapsed: false,
      rightVisible: true,
      rightWidth: both.width,
      rightMaxWidth: both.max,
      rightAutoCollapsed: false,
      leftExpandable: viewport - leftFull >= minCenterWidth,
      rightAvailable,
      centerWidth: viewport - leftFull - both.width,
    };
  }

  const withRail = rightFit(LEFT_RAIL_WIDTH);
  if (focused === "right") {
    if (withRail) {
      return {
        ...docked,
        leftWidth: LEFT_RAIL_WIDTH,
        leftCollapsed: true,
        leftAutoCollapsed: true,
        rightVisible: true,
        rightWidth: withRail.width,
        rightMaxWidth: withRail.max,
        rightAutoCollapsed: false,
        leftExpandable: viewport - leftFull >= minCenterWidth,
        rightAvailable,
        centerWidth: viewport - LEFT_RAIL_WIDTH - withRail.width,
      };
    }
    const leftCanExpand = viewport - leftFull >= minCenterWidth;
    const leftCollapsed = !leftCanExpand;
    const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
    return {
      ...docked,
      leftWidth,
      leftCollapsed,
      leftAutoCollapsed: leftCollapsed,
      rightVisible: false,
      rightWidth: preferredRight,
      rightMaxWidth: Math.max(
        PREVIEW_MIN_WIDTH,
        Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - minCenterWidth),
      ),
      rightAutoCollapsed: true,
      leftExpandable: viewport - leftFull >= minCenterWidth,
      rightAvailable,
      centerWidth: viewport - leftWidth,
    };
  }

  // Focused on the left: keep the left sidebar if it still leaves room for the
  // center, hide the right preview (it comes back once the window is wide
  // enough, or immediately when the user clicks its toggle).
  const leftCanExpand = viewport - leftFull >= minCenterWidth;
  const leftCollapsed = !leftCanExpand;
  const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
  const rightMax = Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - minCenterWidth);
  return {
    ...docked,
    leftWidth,
    leftCollapsed,
    leftAutoCollapsed: leftCollapsed,
    rightVisible: false,
    rightWidth: preferredRight,
    rightMaxWidth: Math.max(PREVIEW_MIN_WIDTH, rightMax),
    rightAutoCollapsed: true,
    leftExpandable: viewport - leftFull >= minCenterWidth,
    rightAvailable,
    centerWidth: viewport - leftWidth,
  };
}

export const NOTIFICATION_CENTER_MARGIN = 16;
export const NOTIFICATION_CENTER_MAX_WIDTH = 380;

export type NotificationPlacement = {
  /** Inline `right` offset that keeps notices left of a docked preview. */
  right: number | null;
  /** Inline width constrained to the conversation column while preview is open. */
  width: number | null;
  /** A narrow layout shows the preview fullscreen over the conversation. */
  fullscreenPreview: boolean;
};

/**
 * Place the notification center inside the conversation column instead of
 * over the right preview pane's header and toolbar. In the narrow layout the
 * CSS rules (mobile.css) handle the top offset below the preview header.
 */
export function computeNotificationPlacement(
  layout: SidebarLayout,
  maxWidth = NOTIFICATION_CENTER_MAX_WIDTH,
): NotificationPlacement {
  if (layout.narrow) {
    return {
      right: null,
      width: null,
      fullscreenPreview: layout.rightVisible,
    };
  }
  if (!layout.rightVisible) {
    return { right: null, width: null, fullscreenPreview: false };
  }
  const margin = NOTIFICATION_CENTER_MARGIN;
  return {
    right: Math.max(0, layout.rightWidth) + margin,
    width: Math.max(
      0,
      Math.min(maxWidth, layout.centerWidth - margin * 2),
    ),
    fullscreenPreview: false,
  };
}
