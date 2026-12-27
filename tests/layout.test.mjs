import test from "node:test";
import assert from "node:assert/strict";
import {
  LEFT_RAIL_WIDTH,
  LEFT_SIDEBAR_NARROW_WIDTH,
  LEFT_SIDEBAR_WIDTH,
  MIN_CENTER_WIDTH,
  PREVIEW_MIN_WIDTH,
  SIDEBAR_OVERLAY_BREAKPOINT,
  computeSidebarLayout,
  leftSidebarWidthFor,
} from "../src/lib/layout.ts";

const base = {
  viewportWidth: 1426,
  leftOpen: true,
  rightOpen: true,
  rightWidth: 460,
  focused: "right",
};

test("layout: wide window keeps both sidebars docked and guarantees the center", () => {
  const layout = computeSidebarLayout(base);
  assert.equal(layout.overlayMode, false);
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.leftPanelWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.leftOverlay, false);
  assert.equal(layout.rightVisible, true);
  assert.equal(layout.rightOverlay, false);
  assert.equal(layout.rightWidth, 460);
  assert.equal(layout.centerWidth, 1426 - LEFT_SIDEBAR_WIDTH - 460);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);

  const narrowLeft = computeSidebarLayout({ ...base, rightOpen: false });
  assert.equal(narrowLeft.leftCollapsed, false);
  assert.equal(narrowLeft.rightVisible, false);
  assert.ok(narrowLeft.centerWidth >= MIN_CENTER_WIDTH);
});

test("layout: docked mode auto-collapses the sidebar that was not focused just now", () => {
  const right = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "right" });
  assert.equal(right.overlayMode, false);
  assert.equal(right.leftCollapsed, true);
  assert.equal(right.leftAutoCollapsed, true);
  assert.equal(right.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(right.rightVisible, true);
  assert.ok(right.rightWidth >= PREVIEW_MIN_WIDTH);
  assert.ok(right.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(right.centerWidth, 1100 - LEFT_RAIL_WIDTH - right.rightWidth);

  const left = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "left" });
  assert.equal(left.leftCollapsed, false);
  assert.equal(left.leftAutoCollapsed, false);
  assert.equal(left.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(left.rightVisible, false);
  assert.equal(left.rightAutoCollapsed, true);
  assert.ok(left.centerWidth >= MIN_CENTER_WIDTH);
  // The user's right-side preference is still remembered; widening brings it back.
  const wider = computeSidebarLayout({ ...base, viewportWidth: 1320, focused: "left" });
  assert.equal(wider.rightVisible, true);
  assert.equal(wider.leftCollapsed, false);
});

test("layout: docked mode shrinks the preview width before collapsing a sidebar", () => {
  const fitBoth = computeSidebarLayout({ ...base, viewportWidth: 1280, focused: "right" });
  assert.equal(fitBoth.leftCollapsed, false);
  assert.equal(fitBoth.rightVisible, true);
  assert.ok(fitBoth.rightWidth < 460);
  assert.equal(fitBoth.rightWidth, 1280 - LEFT_SIDEBAR_WIDTH - MIN_CENTER_WIDTH);
  assert.ok(fitBoth.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(fitBoth.rightMaxWidth, fitBoth.rightWidth);

  const narrow = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "right" });
  assert.equal(narrow.leftCollapsed, true);
  assert.equal(narrow.rightVisible, true);
  const restored = computeSidebarLayout({ ...base, viewportWidth: 1426, focused: "right" });
  assert.equal(restored.leftCollapsed, false);
  assert.equal(restored.rightWidth, 460);
});

test("layout: below the overlay breakpoint sidebars float instead of taking width", () => {
  assert.equal(SIDEBAR_OVERLAY_BREAKPOINT, 1024);
  const both = computeSidebarLayout({ ...base, viewportWidth: 1000, focused: "right" });
  assert.equal(both.overlayMode, true);
  assert.equal(both.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(both.leftPanelWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(both.leftCollapsed, false);
  assert.equal(both.leftAutoCollapsed, false);
  assert.equal(both.leftOverlay, true);
  assert.equal(both.rightVisible, true);
  assert.equal(both.rightOverlay, true);
  assert.equal(both.rightWidth, 460);
  assert.equal(both.rightMaxWidth, 760);
  assert.equal(both.rightAvailable, true);
  assert.equal(both.leftExpandable, true);
  assert.equal(both.centerWidth, 1000 - LEFT_RAIL_WIDTH);
  assert.ok(both.centerWidth >= MIN_CENTER_WIDTH);

  const rightOnly = computeSidebarLayout({ ...base, viewportWidth: 1000, leftOpen: false, focused: "right" });
  assert.equal(rightOnly.overlayMode, true);
  assert.equal(rightOnly.leftCollapsed, true);
  assert.equal(rightOnly.leftOverlay, false);
  assert.equal(rightOnly.leftAutoCollapsed, false);
  assert.equal(rightOnly.rightVisible, true);
  assert.equal(rightOnly.rightOverlay, true);
  assert.equal(rightOnly.centerWidth, 1000 - LEFT_RAIL_WIDTH);

  const leftOnly = computeSidebarLayout({ ...base, viewportWidth: 1000, rightOpen: false, focused: "right" });
  assert.equal(leftOnly.leftCollapsed, false);
  assert.equal(leftOnly.leftOverlay, true);
  assert.equal(leftOnly.rightVisible, false);
  assert.equal(leftOnly.rightAutoCollapsed, false);
  assert.equal(leftOnly.centerWidth, 1000 - LEFT_RAIL_WIDTH);
});

test("layout: overlay panels use the narrow width and keep the full center", () => {
  const both = computeSidebarLayout({ ...base, viewportWidth: 800, focused: "left" });
  assert.equal(both.overlayMode, true);
  assert.equal(both.leftPanelWidth, LEFT_SIDEBAR_NARROW_WIDTH);
  assert.equal(both.leftOverlay, true);
  assert.equal(both.rightVisible, true);
  assert.equal(both.rightOverlay, true);
  assert.equal(both.centerWidth, 800 - LEFT_RAIL_WIDTH);
  assert.ok(both.centerWidth >= MIN_CENTER_WIDTH);

  const rightOnly = computeSidebarLayout({ ...base, viewportWidth: 800, leftOpen: false, focused: "right" });
  assert.equal(rightOnly.leftCollapsed, true);
  assert.equal(rightOnly.leftOverlay, false);
  assert.equal(rightOnly.rightVisible, true);
  assert.equal(rightOnly.rightOverlay, true);
  assert.equal(rightOnly.centerWidth, 800 - LEFT_RAIL_WIDTH);
});

test("layout: at the Electron minimum width overlay sidebars never squeeze the center", () => {
  const both = computeSidebarLayout({ ...base, viewportWidth: 640, focused: "right" });
  assert.equal(both.overlayMode, true);
  assert.equal(both.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(both.leftCollapsed, false);
  assert.equal(both.leftOverlay, true);
  assert.equal(both.rightVisible, true);
  assert.equal(both.rightOverlay, true);
  assert.equal(both.rightWidth, 460);
  assert.equal(both.rightMaxWidth, 640 - 16);
  assert.equal(both.centerWidth, 640 - LEFT_RAIL_WIDTH);
  assert.ok(both.centerWidth >= MIN_CENTER_WIDTH);

  const closed = computeSidebarLayout({ ...base, viewportWidth: 640, leftOpen: false, rightOpen: false });
  assert.equal(closed.overlayMode, true);
  assert.equal(closed.leftOverlay, false);
  assert.equal(closed.rightOverlay, false);
  assert.equal(closed.centerWidth, 640 - LEFT_RAIL_WIDTH);
});

test("layout: a manually collapsed left sidebar stays a rail and is not marked auto-collapsed", () => {
  const layout = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1100 });
  assert.equal(layout.leftCollapsed, true);
  assert.equal(layout.leftAutoCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(layout.rightVisible, true);
  assert.equal(layout.rightOverlay, false);
  const expanded = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1426 });
  assert.equal(expanded.leftCollapsed, true);
  assert.equal(expanded.rightVisible, true);
});

test("layout: center stays at or above its minimum at every viewport and focus combination", () => {
  for (const viewportWidth of [640, 700, 800, 960, 1023, 1024, 1100, 1280, 1426, 1600]) {
    for (const leftOpen of [true, false]) {
      for (const rightOpen of [true, false]) {
        for (const focused of ["left", "right"]) {
          const layout = computeSidebarLayout({ ...base, viewportWidth, leftOpen, rightOpen, focused });
          assert.ok(
            layout.centerWidth >= MIN_CENTER_WIDTH,
            `center ${layout.centerWidth} < ${MIN_CENTER_WIDTH} at ${viewportWidth} ${leftOpen}/${rightOpen}/${focused}`,
          );
          assert.ok(layout.leftWidth >= 0);
          assert.equal(layout.leftPanelWidth, leftSidebarWidthFor(viewportWidth));
          if (layout.overlayMode) {
            assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
            assert.equal(layout.centerWidth, Math.max(MIN_CENTER_WIDTH, viewportWidth - LEFT_RAIL_WIDTH));
            assert.equal(layout.leftOverlay, leftOpen);
            assert.equal(layout.rightOverlay, rightOpen);
          } else {
            assert.equal(layout.rightOverlay, false);
            const used = layout.leftWidth + layout.centerWidth + (layout.rightVisible ? layout.rightWidth : 0);
            assert.equal(used, viewportWidth);
          }
        }
      }
    }
  }
  assert.equal(leftSidebarWidthFor(960), LEFT_SIDEBAR_NARROW_WIDTH);
  assert.equal(leftSidebarWidthFor(961), LEFT_SIDEBAR_WIDTH);
});
