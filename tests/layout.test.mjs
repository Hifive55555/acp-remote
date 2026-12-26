import test from "node:test";
import assert from "node:assert/strict";
import {
  LEFT_RAIL_WIDTH,
  LEFT_SIDEBAR_WIDTH,
  MIN_CENTER_WIDTH,
  PREVIEW_MIN_WIDTH,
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

test("layout: wide window keeps both sidebars expanded and guarantees the center", () => {
  const layout = computeSidebarLayout(base);
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.rightVisible, true);
  assert.equal(layout.rightWidth, 460);
  assert.equal(layout.centerWidth, 1426 - LEFT_SIDEBAR_WIDTH - 460);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);

  const narrowLeft = computeSidebarLayout({ ...base, rightOpen: false });
  assert.equal(narrowLeft.leftCollapsed, false);
  assert.equal(narrowLeft.rightVisible, false);
  assert.ok(narrowLeft.centerWidth >= MIN_CENTER_WIDTH);
});

test("layout: opening the right sidebar on a narrow window auto-collapses the left sidebar", () => {
  const layout = computeSidebarLayout({ ...base, viewportWidth: 1000, focused: "right" });
  assert.equal(layout.leftCollapsed, true);
  assert.equal(layout.leftAutoCollapsed, true);
  assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(layout.rightVisible, true);
  assert.ok(layout.rightWidth >= PREVIEW_MIN_WIDTH);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(layout.centerWidth, 1000 - LEFT_RAIL_WIDTH - layout.rightWidth);
});

test("layout: opening the left sidebar on a narrow window auto-collapses the right preview", () => {
  const layout = computeSidebarLayout({ ...base, viewportWidth: 1000, focused: "left" });
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.leftAutoCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.rightVisible, false);
  assert.equal(layout.rightAutoCollapsed, true);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);
  // The user's right-side preference is still remembered; widening brings it back.
  const wider = computeSidebarLayout({ ...base, viewportWidth: 1320, focused: "left" });
  assert.equal(wider.rightVisible, true);
  assert.equal(wider.leftCollapsed, false);
});

test("layout: shrinks the preview width before collapsing a sidebar, then restores it", () => {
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

test("layout: at the Electron minimum width the preview hides the left sidebar first, then restores it", () => {
  const left = computeSidebarLayout({ ...base, viewportWidth: 1000, focused: "left" });
  assert.equal(left.leftCollapsed, false);
  assert.equal(left.rightVisible, false);
  assert.equal(left.rightAvailable, true);
  assert.equal(left.centerWidth, 1000 - LEFT_SIDEBAR_WIDTH);

  const right = computeSidebarLayout({ ...base, viewportWidth: 1000, focused: "right" });
  assert.equal(right.leftCollapsed, true);
  assert.equal(right.rightVisible, true);
  assert.equal(right.rightWidth, 1000 - LEFT_RAIL_WIDTH - MIN_CENTER_WIDTH);
  assert.equal(right.centerWidth, MIN_CENTER_WIDTH);
});

test("layout: a manually collapsed left sidebar stays a rail and is not marked auto-collapsed", () => {
  const layout = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1000 });
  assert.equal(layout.leftCollapsed, true);
  assert.equal(layout.leftAutoCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(layout.rightVisible, true);
  const expanded = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1426 });
  assert.equal(expanded.leftCollapsed, true);
  assert.equal(expanded.rightVisible, true);
});

test("layout: very narrow windows auto-collapse the preview as well", () => {
  const layout = computeSidebarLayout({ ...base, viewportWidth: 800, focused: "right" });
  assert.equal(layout.rightVisible, false);
  assert.equal(layout.rightAutoCollapsed, true);
  // 800 - 236 still leaves the center above its minimum, so the left sidebar stays open.
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.leftAutoCollapsed, false);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);

  const leftOnly = computeSidebarLayout({ ...base, viewportWidth: 700, rightOpen: false });
  assert.equal(leftOnly.leftCollapsed, true);
  assert.equal(leftOnly.leftAutoCollapsed, true);
  assert.equal(leftOnly.leftExpandable, false);
  assert.equal(leftOnly.rightAvailable, false);
  assert.ok(leftOnly.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(leftSidebarWidthFor(960), 236);
  assert.equal(leftSidebarWidthFor(961), LEFT_SIDEBAR_WIDTH);
});
