import test from "node:test";
import assert from "node:assert/strict";
import { placeFloatingMenu } from "../src/lib/floating.ts";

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
