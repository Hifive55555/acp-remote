import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  applyTurnPickerWheel,
  collectTurnPickerItems,
  filterTurnPickerItems,
  isTurnPickerLinkTarget,
  nearestTurnIndex,
  normalizeTurnPickerWheelDelta,
  placeTurnPicker,
  TURN_PICKER_WHEEL_STEP,
  turnPickerAnchorFromRect,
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

test("turn picker: search filters prompts case-insensitively and preserves order", () => {
  const items = [
    { id: "u1", text: "Fix the sidebar layout", attachments: 0 },
    { id: "u2", text: "写测试并验证", attachments: 0 },
    { id: "u3", text: "Update README", attachments: 1 },
    { id: "u4", text: "", attachments: 1 },
  ];
  assert.deepEqual(
    filterTurnPickerItems(items, "  SIDEBAR ").map((item) => item.id),
    ["u1"],
  );
  assert.deepEqual(
    filterTurnPickerItems(items, "更新").map((item) => item.id),
    [],
  );
  assert.deepEqual(
    filterTurnPickerItems(items, "测试").map((item) => item.id),
    ["u2"],
  );
  assert.deepEqual(
    filterTurnPickerItems(items, "E").map((item) => item.id),
    ["u1", "u3"],
  );
  assert.deepEqual(
    filterTurnPickerItems(items, "").map((item) => item.id),
    ["u1", "u2", "u3", "u4"],
  );
  assert.notEqual(filterTurnPickerItems(items, ""), items);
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

test("turn picker: a normal wheel notch moves one turn, while fast scrolling moves farther", () => {
  const step = (index, accumulator, delta, total = 10) =>
    applyTurnPickerWheel({ index, accumulator, delta, total });

  // One mouse notch (100/120px) or one line-mode notch moves exactly one turn.
  assert.deepEqual(step(2, 0, 100), { index: 3, accumulator: 0 });
  assert.deepEqual(step(2, 0, 120), { index: 3, accumulator: 0 });
  assert.deepEqual(step(2, 0, -120), { index: 1, accumulator: 0 });
  assert.equal(normalizeTurnPickerWheelDelta(3, 1), 99);
  assert.deepEqual(
    step(2, 0, normalizeTurnPickerWheelDelta(3, 1)),
    { index: 3, accumulator: 0 },
  );

  // Repeated notches move one turn each; coalesced/large deltas move multiple.
  let state = { index: 1, accumulator: 0 };
  for (let notch = 0; notch < 4; notch += 1) {
    state = step(state.index, state.accumulator, 100);
  }
  assert.equal(state.index, 5);
  assert.equal(step(1, 0, 300).index, 4);
  assert.equal(step(5, 0, -250).index, 3);
  assert.equal(step(2, 0, 0).index, 2);

  // Slow trackpad input accumulates until it reaches one wheel step.
  const small = TURN_PICKER_WHEEL_STEP * 0.3;
  let slow = step(1, 0, small);
  assert.equal(slow.index, 1);
  assert.ok(Math.abs(slow.accumulator - small) < 1e-9);
  slow = step(slow.index, slow.accumulator, small);
  assert.equal(slow.index, 1);
  slow = step(slow.index, slow.accumulator, small);
  assert.equal(slow.index, 1);
  slow = step(slow.index, slow.accumulator, small);
  assert.equal(slow.index, 2);
  assert.ok(Math.abs(slow.accumulator - TURN_PICKER_WHEEL_STEP * 0.2) < 1e-9);

  // Reversing direction clears the leftover accumulator.
  assert.deepEqual(step(3, 60, -70), { index: 2, accumulator: 0 });
  // Steps clamp at either end.
  assert.equal(step(0, 0, -120).index, 0);
  assert.equal(step(9, 0, 120).index, 9);
  assert.deepEqual(step(0, 0, 100, 0), { index: 0, accumulator: 0 });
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

test("turn picker: message-body anchors preserve layout and links keep native menus", () => {
  assert.equal(
    isTurnPickerLinkTarget({ closest: (selector) => (selector === "a[href]" ? {} : null) }),
    true,
  );
  assert.equal(isTurnPickerLinkTarget({ closest: () => null }), false);
  assert.equal(isTurnPickerLinkTarget(null), false);
  assert.equal(isTurnPickerLinkTarget({}), false);
  assert.deepEqual(
    turnPickerAnchorFromRect({ left: 10, right: 210, top: 20, bottom: 60, width: 200, height: 40 }),
    { left: 10, right: 210, top: 20, bottom: 60, width: 200, height: 40 },
  );
});

test("turn picker: context menu covers attachments and selecting closes the panel", () => {
  const conversationSource = readFileSync(
    fileURLToPath(new URL("../src/components/ConversationView.tsx", import.meta.url)),
    "utf8",
  );
  const userRowStart = conversationSource.indexOf('if (message.role === "user")');
  const assistantRowStart = conversationSource.indexOf(
    'className="msg assistant"',
    userRowStart,
  );
  assert.ok(userRowStart >= 0 && assistantRowStart > userRowStart);
  const userRow = conversationSource.slice(userRowStart, assistantRowStart);
  // The context menu is attached to the whole user row (including
  // attachments / attachment-only messages and slash-command rows), not just
  // the text bubble; both user-row render paths share handleContextMenu.
  assert.match(userRow, /className=\{`msg command/);
  assert.match(userRow, /className=\{`msg user/);
  assert.equal((userRow.match(/onContextMenu=\{handleContextMenu\}/g) || []).length, 2);
  assert.match(userRow, /querySelector<HTMLElement>\("\.msg-body"\)/);
  assert.match(userRow, /isTurnPickerLinkTarget\(event\.target\)/);
  assert.match(userRow, /className="bubble">/);

  const pickerSource = readFileSync(
    fileURLToPath(new URL("../src/components/TurnPicker.tsx", import.meta.url)),
    "utf8",
  );
  const selectHandler = /const handleItemClick = [\s\S]*?\n  \};/.exec(pickerSource)?.[0];
  assert.ok(selectHandler, "missing TurnPicker handleItemClick");
  const selectAt = selectHandler.indexOf("onSelect(id)");
  const closeAt = selectHandler.indexOf("onClose()");
  assert.ok(selectAt >= 0 && closeAt > selectAt, "selection closes the picker after selecting");
  // Enter routes through the same handler, so keyboard selection closes too.
  assert.match(pickerSource, /handleItemClick\(index, visible\[index\]\.id\)/);
});
