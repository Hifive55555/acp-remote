import test from "node:test";
import assert from "node:assert/strict";
import { placeContextMenu, placeFloatingMenu, placeTooltip } from "../src/lib/floating.ts";

const base = {
  anchor: { left: 20, right: 48, top: 100 },
  menuWidth: 300,
  menuHeight: 240,
  viewportWidth: 1000,
  viewportHeight: 800,
};

test("floating: opens to the right of its trigger when there is room", () => {
  assert.deepEqual(placeFloatingMenu(base), { left: 56, top: 100 });
});

test("floating: flips to the left side when the right edge would overflow", () => {
  const placement = placeFloatingMenu({ ...base, anchor: { left: 700, right: 728, top: 100 } });
  assert.deepEqual(placement, { left: 392, top: 100 });
});

test("floating: clamps into the viewport when neither side fits", () => {
  const narrow = placeFloatingMenu({
    ...base,
    anchor: { left: 20, right: 48, top: 100 },
    viewportWidth: 320,
  });
  assert.deepEqual(narrow, { left: 12, top: 100 });
});

test("floating: keeps the menu inside the bottom edge without moving past the top", () => {
  assert.equal(placeFloatingMenu({ ...base, anchor: { ...base.anchor, top: 780 } }).top, 552);
  assert.equal(placeFloatingMenu({ ...base, anchor: { ...base.anchor, top: 0 } }).top, 8);
});

test("floating: tooltip opens below its anchor and clamps horizontally", () => {
  const anchor = { left: 20, right: 120, top: 100, bottom: 124 };
  assert.deepEqual(
    placeTooltip({
      anchor,
      tooltipWidth: 200,
      tooltipHeight: 40,
      viewportWidth: 800,
      viewportHeight: 600,
    }),
    { left: 8, top: 132, placement: "bottom" },
  );
  const centered = placeTooltip({
    anchor: { left: 300, right: 400, top: 100, bottom: 124 },
    tooltipWidth: 200,
    tooltipHeight: 40,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.deepEqual(centered, { left: 250, top: 132, placement: "bottom" });
});

test("floating: tooltip flips above near the bottom edge and stays inside the viewport", () => {
  const placement = placeTooltip({
    anchor: { left: 300, right: 400, top: 560, bottom: 590 },
    tooltipWidth: 200,
    tooltipHeight: 40,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(placement.placement, "top");
  assert.equal(placement.top, 512);
  assert.equal(placement.left, 250);
});

test("floating: context menus open at the pointer and stay inside the viewport", () => {
  const base = {
    menuWidth: 200,
    menuHeight: 120,
    viewportWidth: 800,
    viewportHeight: 600,
  };
  assert.deepEqual(placeContextMenu({ ...base, x: 100, y: 150 }), { left: 100, top: 150 });
  // Near the right/bottom edge the menu shifts left/up instead of overflowing.
  assert.deepEqual(placeContextMenu({ ...base, x: 750, y: 550 }), { left: 550, top: 430 });
  // Extremely small viewports clamp inside the margin.
  assert.deepEqual(
    placeContextMenu({ ...base, x: 10, y: 10, viewportWidth: 120, viewportHeight: 80 }),
    { left: 8, top: 8 },
  );
});
