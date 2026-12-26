import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ZOOM_LEVEL,
  MIN_ZOOM_LEVEL,
  ZOOM_LEVEL_STEP,
  zoomActionForInput,
  zoomLevelForAction,
} from "../electron/lib/zoom-shortcuts.mjs";

const key = (overrides) => ({
  type: "keyDown",
  key: "",
  code: "",
  control: true,
  meta: false,
  alt: false,
  ...overrides,
});

test("zoom shortcuts: Ctrl+= zooms in, while Ctrl++ also works", () => {
  assert.equal(zoomActionForInput(key({ key: "=", code: "Equal" })), "in");
  assert.equal(zoomActionForInput(key({ key: "+", code: "Equal" })), "in");
  assert.equal(zoomActionForInput(key({ key: "", code: "NumpadAdd" })), "in");
  assert.equal(zoomActionForInput(key({ key: "+" })), "in");
  assert.equal(zoomActionForInput(key({ key: "=", meta: true, control: false })), "in");
});

test("zoom shortcuts: Ctrl+- zooms out and Ctrl+0 resets", () => {
  assert.equal(zoomActionForInput(key({ key: "-", code: "Minus" })), "out");
  assert.equal(zoomActionForInput(key({ key: "", code: "NumpadSubtract" })), "out");
  assert.equal(zoomActionForInput(key({ key: "0", code: "Digit0" })), "reset");
  assert.equal(zoomActionForInput(key({ key: "", code: "Numpad0" })), "reset");
});

test("zoom shortcuts: ignores unrelated or modified key combinations", () => {
  assert.equal(zoomActionForInput(key({ key: "=", type: "keyUp" })), null);
  assert.equal(zoomActionForInput(key({ key: "=", control: false })), null);
  assert.equal(zoomActionForInput(key({ key: "=", alt: true })), null);
  assert.equal(zoomActionForInput(key({ key: "a" })), null);
  assert.equal(zoomActionForInput(null), null);
});

test("zoom shortcuts: steps are bounded", () => {
  assert.equal(zoomLevelForAction(0, "in"), ZOOM_LEVEL_STEP);
  assert.equal(zoomLevelForAction(0, "out"), -ZOOM_LEVEL_STEP);
  assert.equal(zoomLevelForAction(MAX_ZOOM_LEVEL, "in"), MAX_ZOOM_LEVEL);
  assert.equal(zoomLevelForAction(MIN_ZOOM_LEVEL, "out"), MIN_ZOOM_LEVEL);
  assert.equal(zoomLevelForAction(2, "reset"), 0);
  assert.equal(zoomLevelForAction(Number.NaN, "in"), ZOOM_LEVEL_STEP);
});
