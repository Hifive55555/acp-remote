// Center-width-preserving layout for the left sidebar, conversation column and
// right preview sidebar. The center (conversation) column always keeps at least
// MIN_CENTER_WIDTH. Below SIDEBAR_OVERLAY_BREAKPOINT the sidebars stop taking
// width and float above the conversation instead, like DSH's drawer layout;
// above it, when the window cannot fit both sidebars, the sidebar that was not
// focused most recently collapses automatically. Layout is derived from the
// viewport every render, so widening the window restores the sidebars without
// losing the user's own open/closed preferences.

export const LEFT_SIDEBAR_WIDTH = 272;
export const LEFT_SIDEBAR_NARROW_WIDTH = 236;
export const LEFT_RAIL_WIDTH = 48;
export const PREVIEW_MIN_WIDTH = 300;
export const PREVIEW_MAX_WIDTH = 760;
export const PREVIEW_DEFAULT_WIDTH = 460;
export const MIN_CENTER_WIDTH = 560;
export const COMPACT_VIEWPORT = 960;
/** Below this frame width both sidebars float over the conversation. */
export const SIDEBAR_OVERLAY_BREAKPOINT = 1024;
/** Gap kept between an overlay sidebar and the viewport edge. */
const OVERLAY_VIEWPORT_MARGIN = 16;

export type SidebarFocus = "left" | "right";

export type SidebarLayoutInput = {
  viewportWidth: number;
  /** The user's own preference: is the left sidebar open? */
  leftOpen: boolean;
  /** The user's own preference: is the right preview sidebar open? */
  rightOpen: boolean;
  /** The user's preferred right preview width. */
  rightWidth: number;
  /** Which sidebar the user most recently asked to show. */
  focused: SidebarFocus;
};

export type SidebarLayout = {
  /** Narrow layout: expanded sidebars overlay the center instead of taking width. */
  overlayMode: boolean;
  /** Width the left sidebar occupies in the flex row (its rail in overlay mode). */
  leftWidth: number;
  /** Width of the expanded left panel (needed when it floats over the center). */
  leftPanelWidth: number;
  leftCollapsed: boolean;
  /** The expanded left sidebar is rendered floating above the conversation. */
  leftOverlay: boolean;
  /** The left sidebar was open by preference but had to collapse for space. */
  leftAutoCollapsed: boolean;
  rightVisible: boolean;
  /** Effective width used for the right preview (or its preferred width if hidden). */
  rightWidth: number;
  /** Largest width the preview resizer may use right now. */
  rightMaxWidth: number;
  /** The right preview is rendered floating above the conversation. */
  rightOverlay: boolean;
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

export function leftSidebarWidthFor(viewportWidth: number): number {
  return viewportWidth <= COMPACT_VIEWPORT ? LEFT_SIDEBAR_NARROW_WIDTH : LEFT_SIDEBAR_WIDTH;
}

function computeOverlayLayout({
  viewport,
  leftOpen,
  rightOpen,
  leftPanelWidth,
  preferredRight,
}: {
  viewport: number;
  leftOpen: boolean;
  rightOpen: boolean;
  leftPanelWidth: number;
  preferredRight: number;
}): SidebarLayout {
  // The rail stays in the flex row so the sidebar can always be reopened; an
  // expanded panel is fixed over the conversation and does not reduce its
  // width. Both sidebars keep their own open/closed preference and may float
  // at the same time; the center column always gets the full remaining width.
  const rightMaxWidth = Math.max(
    PREVIEW_MIN_WIDTH,
    Math.min(PREVIEW_MAX_WIDTH, viewport - OVERLAY_VIEWPORT_MARGIN),
  );
  const rightAvailable = viewport - OVERLAY_VIEWPORT_MARGIN >= PREVIEW_MIN_WIDTH;
  const leftOverlay = leftOpen;
  const showRight = rightOpen && rightAvailable;
  return {
    overlayMode: true,
    leftWidth: LEFT_RAIL_WIDTH,
    leftPanelWidth,
    leftCollapsed: !leftOverlay,
    leftOverlay,
    leftAutoCollapsed: false,
    rightVisible: showRight,
    rightWidth: Math.min(preferredRight, rightMaxWidth),
    rightMaxWidth,
    rightOverlay: showRight,
    rightAutoCollapsed: rightOpen && !rightAvailable,
    leftExpandable: true,
    rightAvailable,
    centerWidth: Math.max(MIN_CENTER_WIDTH, viewport - LEFT_RAIL_WIDTH),
  };
}

export function computeSidebarLayout({
  viewportWidth,
  leftOpen,
  rightOpen,
  rightWidth,
  focused,
}: SidebarLayoutInput): SidebarLayout {
  const viewport = Math.max(0, Math.floor(Number(viewportWidth) || 0));
  const leftFull = leftSidebarWidthFor(viewport);
  const preferredRight = clamp(
    Number.isFinite(Number(rightWidth)) ? Number(rightWidth) : PREVIEW_DEFAULT_WIDTH,
    PREVIEW_MIN_WIDTH,
    PREVIEW_MAX_WIDTH,
  );
  if (viewport < SIDEBAR_OVERLAY_BREAKPOINT) {
    return computeOverlayLayout({
      viewport,
      leftOpen,
      rightOpen,
      leftPanelWidth: leftFull,
      preferredRight,
    });
  }

  const rightFit = (leftUsed: number): { width: number; max: number } | null => {
    const max = Math.min(PREVIEW_MAX_WIDTH, viewport - leftUsed - MIN_CENTER_WIDTH);
    if (max < PREVIEW_MIN_WIDTH) return null;
    return { width: Math.min(preferredRight, max), max };
  };

  const rightAvailable =
    viewport - LEFT_RAIL_WIDTH - MIN_CENTER_WIDTH >= PREVIEW_MIN_WIDTH;
  if (!rightOpen) {
    const leftCanExpand = leftOpen && viewport - leftFull >= MIN_CENTER_WIDTH;
    const leftCollapsed = !leftCanExpand;
    const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
    return {
      overlayMode: false,
      leftWidth,
      leftPanelWidth: leftFull,
      leftCollapsed,
      leftOverlay: false,
      leftAutoCollapsed: leftOpen && leftCollapsed,
      rightVisible: false,
      rightOverlay: false,
      rightWidth: preferredRight,
      rightMaxWidth: Math.max(
        PREVIEW_MIN_WIDTH,
        Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - MIN_CENTER_WIDTH),
      ),
      rightAutoCollapsed: false,
      leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
      rightAvailable,
      centerWidth: viewport - leftWidth,
    };
  }

  if (!leftOpen) {
    const fit = rightFit(LEFT_RAIL_WIDTH);
    const rightVisible = fit !== null;
    const rightOut = fit ? fit.width : preferredRight;
    return {
      overlayMode: false,
      leftWidth: LEFT_RAIL_WIDTH,
      leftPanelWidth: leftFull,
      leftCollapsed: true,
      leftOverlay: false,
      leftAutoCollapsed: false,
      rightVisible,
      rightOverlay: false,
      rightWidth: rightOut,
      rightMaxWidth: fit
        ? fit.max
        : Math.max(Math.min(PREVIEW_MAX_WIDTH, viewport - LEFT_RAIL_WIDTH - MIN_CENTER_WIDTH), PREVIEW_MIN_WIDTH),
      rightAutoCollapsed: !rightVisible,
      leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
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
      overlayMode: false,
      leftWidth: leftFull,
      leftPanelWidth: leftFull,
      leftCollapsed: false,
      leftOverlay: false,
      leftAutoCollapsed: false,
      rightVisible: true,
      rightOverlay: false,
      rightWidth: both.width,
      rightMaxWidth: both.max,
      rightAutoCollapsed: false,
      leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
      rightAvailable,
      centerWidth: viewport - leftFull - both.width,
    };
  }

  const withRail = rightFit(LEFT_RAIL_WIDTH);
  if (focused === "right") {
    if (withRail) {
      return {
        overlayMode: false,
        leftWidth: LEFT_RAIL_WIDTH,
        leftPanelWidth: leftFull,
        leftCollapsed: true,
        leftOverlay: false,
        leftAutoCollapsed: true,
        rightVisible: true,
        rightOverlay: false,
        rightWidth: withRail.width,
        rightMaxWidth: withRail.max,
        rightAutoCollapsed: false,
        leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
        rightAvailable,
        centerWidth: viewport - LEFT_RAIL_WIDTH - withRail.width,
      };
    }
    const leftCanExpand = viewport - leftFull >= MIN_CENTER_WIDTH;
    const leftCollapsed = !leftCanExpand;
    const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
    return {
      overlayMode: false,
      leftWidth,
      leftPanelWidth: leftFull,
      leftCollapsed,
      leftOverlay: false,
      leftAutoCollapsed: leftCollapsed,
      rightVisible: false,
      rightOverlay: false,
      rightWidth: preferredRight,
      rightMaxWidth: Math.max(
        PREVIEW_MIN_WIDTH,
        Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - MIN_CENTER_WIDTH),
      ),
      rightAutoCollapsed: true,
      leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
      rightAvailable,
      centerWidth: viewport - leftWidth,
    };
  }

  // Focused on the left: keep the left sidebar if it still leaves room for the
  // center, hide the right preview (it comes back once the window is wide
  // enough, or immediately when the user clicks its toggle).
  const leftCanExpand = viewport - leftFull >= MIN_CENTER_WIDTH;
  const leftCollapsed = !leftCanExpand;
  const leftWidth = leftCollapsed ? LEFT_RAIL_WIDTH : leftFull;
  const rightMax = Math.min(PREVIEW_MAX_WIDTH, viewport - leftWidth - MIN_CENTER_WIDTH);
  return {
    overlayMode: false,
    leftWidth,
    leftPanelWidth: leftFull,
    leftCollapsed,
    leftOverlay: false,
    leftAutoCollapsed: leftCollapsed,
    rightVisible: false,
    rightOverlay: false,
    rightWidth: preferredRight,
    rightMaxWidth: Math.max(PREVIEW_MIN_WIDTH, rightMax),
    rightAutoCollapsed: true,
    leftExpandable: viewport - leftFull >= MIN_CENTER_WIDTH,
    rightAvailable,
    centerWidth: viewport - leftWidth,
  };
}
