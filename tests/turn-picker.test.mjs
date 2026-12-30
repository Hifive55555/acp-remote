import test from "node:test";
import assert from "node:assert/strict";
import {
  collectTurnPickerItems,
  nearestTurnIndex,
  placeTurnPicker,
  turnPickerAppearance,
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

test("turn picker: focused text is largest and brightest, fading both ways", () => {
  const focused = turnPickerAppearance(0);
  assert.equal(focused.fontSize, 16);
  assert.equal(focused.opacity, 1);
  let previous = focused;
  for (let distance = 1; distance <= 8; distance += 1) {
    const current = turnPickerAppearance(distance);
    assert.ok(current.fontSize <= previous.fontSize);
    assert.ok(current.opacity <= previous.opacity);
    previous = current;
  }
  assert.deepEqual(turnPickerAppearance(-2), turnPickerAppearance(2));
  assert.deepEqual(turnPickerAppearance(Number.NaN), focused);
  assert.deepEqual(turnPickerAppearance(99), turnPickerAppearance(5));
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
