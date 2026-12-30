import test from "node:test";
import assert from "node:assert/strict";
import {
  collectTurnPickerItems,
  nearestTurnIndex,
  placeTurnPicker,
  stepTurnIndex,
  turnPickerBrightness,
} from "../src/lib/turn-picker.ts";

test("turn picker: collects user prompts in order and strips attachment lines", () => {
  const items = collectTurnPickerItems([
    { id: "u1", role: "user", text: "第一条" },
    { id: "a1", role: "assistant", blocks: [{ type: "text", text: "回复" }] },
    { id: "s1", role: "system", text: "切换 Host" },
    {
      id: "u2",
      role: "user",
      text: "带附件\n📎 a.png",
      attachments: [{ id: "f1", name: "a.png", mimeType: "image/png", size: 10 }],
    },
    { id: "u3", role: "user", text: "  ", attachments: [{ id: "f2", name: "b.txt", mimeType: "text/plain", size: 2 }] },
  ]);
  assert.deepEqual(items, [
    { id: "u1", text: "第一条", attachments: 0 },
    { id: "u2", text: "带附件", attachments: 1 },
    { id: "u3", text: "", attachments: 1 },
  ]);
});

test("turn picker: focused text is brightest and brightness fades both ways", () => {
  const focused = turnPickerBrightness(0);
  assert.equal(focused, 1);
  let previous = focused;
  for (let distance = 1; distance <= 8; distance += 1) {
    const current = turnPickerBrightness(distance);
    assert.ok(current <= previous);
    previous = current;
  }
  assert.equal(turnPickerBrightness(-2), turnPickerBrightness(2));
  assert.equal(turnPickerBrightness(Number.NaN), focused);
  assert.equal(turnPickerBrightness(99), turnPickerBrightness(5));
});

test("turn picker: one wheel gesture moves exactly one turn and clamps at the ends", () => {
  assert.equal(stepTurnIndex(2, 1, 5), 3);
  assert.equal(stepTurnIndex(2, 120, 5), 3);
  assert.equal(stepTurnIndex(2, -120, 5), 1);
  assert.equal(stepTurnIndex(2, 0, 5), 2);
  assert.equal(stepTurnIndex(0, -1, 5), 0);
  assert.equal(stepTurnIndex(4, 1, 5), 4);
  assert.equal(stepTurnIndex(0, 1, 0), 0);
});

test("turn picker: highlight follows the item nearest the viewport center", () => {
  assert.equal(nearestTurnIndex([40, 96, 152, 208], 100), 1);
  assert.equal(nearestTurnIndex([40, 96, 152, 208], 160), 2);
  assert.equal(nearestTurnIndex([40, 96, 152, 208], 0), 0);
  assert.equal(nearestTurnIndex([], 100), -1);
});

test("turn picker: floating panel stays inside the viewport around its bubble", () => {
  const anchor = { left: 620, right: 780, top: 300, bottom: 346, width: 160, height: 46 };
  assert.deepEqual(
    placeTurnPicker({
      anchor,
      width: 320,
      height: 240,
      viewportWidth: 1000,
      viewportHeight: 800,
    }),
    { left: 460, top: 203 },
  );
  // Near the top/bottom, the panel clamps inside the 12px margin.
  assert.deepEqual(
    placeTurnPicker({
      anchor: { ...anchor, top: 10, bottom: 56 },
      width: 320,
      height: 240,
      viewportWidth: 1000,
      viewportHeight: 800,
    }),
    { left: 460, top: 12 },
  );
  assert.deepEqual(
    placeTurnPicker({
      anchor: { ...anchor, top: 750, bottom: 796 },
      width: 320,
      height: 240,
      viewportWidth: 1000,
      viewportHeight: 800,
    }),
    { left: 460, top: 548 },
  );
  // Narrow viewports clamp horizontally too.
  assert.deepEqual(
    placeTurnPicker({
      anchor,
      width: 320,
      height: 240,
      viewportWidth: 360,
      viewportHeight: 800,
    }),
    { left: 28, top: 203 },
  );
});
