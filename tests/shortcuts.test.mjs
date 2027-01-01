import test from "node:test";
import assert from "node:assert/strict";
import {
  SHORTCUT_DEFINITIONS,
  SHORTCUT_GROUPS,
  SHORTCUT_STORAGE_KEY,
  canonicalBinding,
  comboFromEvent,
  formatCombo,
  isBindableBinding,
  isEditableTarget,
  isModifierOnlyKey,
  isReservedBinding,
  loadShortcutOverrides,
  parseCombo,
  resetShortcutOverride,
  resolveBindings,
  saveShortcutOverrides,
  setShortcutOverride,
  validateRecordedBinding,
} from "../src/lib/shortcuts.ts";
import { zoomActionForInput } from "../electron/lib/zoom-shortcuts.mjs";
import { setLocale, t } from "../src/lib/i18n.ts";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

function keyEvent(overrides = {}) {
  return {
    key: "",
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  };
}

test("shortcuts: default definitions are unique, valid and non-conflicting", () => {
  const ids = SHORTCUT_DEFINITIONS.map((definition) => definition.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    SHORTCUT_GROUPS.map((group) => group.id),
    ["conversation", "view", "settings", "help"],
  );
  for (const definition of SHORTCUT_DEFINITIONS) {
    assert.ok(SHORTCUT_GROUPS.some((group) => group.id === definition.group));
    assert.ok(definition.label);
    assert.ok(definition.description);
    if (definition.defaultBinding !== null) {
      assert.equal(isBindableBinding(definition.defaultBinding), true, definition.id);
    }
  }
  const resolved = resolveBindings(SHORTCUT_DEFINITIONS, {}, "linux");
  assert.deepEqual(resolved.conflicts, []);
  assert.equal(resolved.byBinding["Mod+N"], "conversation.new");
  assert.equal(resolved.byBinding["Mod+K"], "conversation.search");
  assert.equal(resolved.byBinding["Mod+."], "conversation.stop");
  assert.equal(resolved.byBinding["Mod+L"], "conversation.focusComposer");
  assert.equal(resolved.byBinding["Mod+B"], "view.toggleSidebar");
  assert.equal(resolved.byBinding["Mod+Shift+B"], "view.togglePreview");
  assert.equal(resolved.byBinding["Mod+,"], "settings.open");
  assert.equal(resolved.byBinding["Mod+/"], "shortcuts.open");
  assert.equal(resolved.byId["theme.toggle"].binding, null);
  assert.equal(resolved.byId["theme.toggle"].display, "");
});

test("shortcuts: parsing, canonicalization and platform display", () => {
  assert.deepEqual(parseCombo("Mod+Shift+B"), {
    mod: true,
    alt: false,
    shift: true,
    key: "B",
  });
  assert.deepEqual(parseCombo("shift+ctrl+b"), {
    mod: true,
    alt: false,
    shift: true,
    key: "B",
  });
  assert.equal(canonicalBinding(" shift + mod + b "), "Mod+Shift+B");
  assert.equal(canonicalBinding("Mod+,"), "Mod+,");
  assert.equal(canonicalBinding("Mod+/"), "Mod+/");
  assert.equal(canonicalBinding("Alt+ArrowUp"), "Alt+ArrowUp");
  assert.equal(parseCombo("K").key, "K");
  assert.equal(isBindableBinding("K"), false);
  assert.equal(parseCombo(""), null);
  assert.equal(parseCombo("Mod+"), null);
  assert.equal(parseCombo("Mod++"), null);
  assert.equal(parseCombo("Hyper+K"), null);
  assert.equal(parseCombo("Mod+NotAKey"), null);

  assert.equal(formatCombo("Mod+Shift+B", "linux"), "Ctrl+Shift+B");
  assert.equal(formatCombo("Mod+Shift+B", "win32"), "Ctrl+Shift+B");
  assert.equal(formatCombo("Mod+Shift+B", "darwin"), "⌘+⇧+B");
  assert.equal(formatCombo("Alt+ArrowUp", "linux"), "Alt+↑");
  assert.equal(formatCombo("Mod+,", "linux"), "Ctrl+,");
  assert.equal(formatCombo("Mod+NumpadAdd", "linux"), "Ctrl+Num +");
});

test("shortcuts: keyboard events normalize by physical key and platform", () => {
  assert.equal(
    comboFromEvent(keyEvent({ key: "k", code: "KeyK", ctrlKey: true }), "linux"),
    "Mod+K",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "K", code: "KeyK", metaKey: true }), "darwin"),
    "Mod+K",
  );
  // On Linux/Windows Meta is not the primary modifier.
  assert.equal(
    comboFromEvent(keyEvent({ key: "k", code: "KeyK", metaKey: true }), "linux"),
    "K",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: ",", code: "Comma", ctrlKey: true }), "linux"),
    "Mod+,",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "+", code: "Equal", ctrlKey: true, shiftKey: true }), "linux"),
    "Mod+Shift+=",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "Escape", code: "Escape" }), "linux"),
    "Escape",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "ArrowUp", code: "ArrowUp", altKey: true }), "linux"),
    "Alt+ArrowUp",
  );
  // Fallback to key when code is unavailable.
  assert.equal(
    comboFromEvent(keyEvent({ key: "b", ctrlKey: true }), "linux"),
    "Mod+B",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: " ", ctrlKey: true }), "linux"),
    "Mod+Space",
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "+", ctrlKey: true }), "linux"),
    "Mod+=",
  );
  // Modifier-only events do not produce a combo and are ignored by recorders.
  assert.equal(comboFromEvent(keyEvent({ key: "Shift", code: "ShiftLeft", shiftKey: true })), null);
  assert.equal(comboFromEvent(keyEvent({ key: "Control", code: "ControlLeft", ctrlKey: true })), null);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "Control", code: "ControlLeft", ctrlKey: true })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "Alt", code: "AltLeft", altKey: true })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "Shift", code: "ShiftRight", shiftKey: true })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "Meta", code: "MetaLeft", metaKey: true })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "AltGraph", code: "AltRight" })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "", code: "ControlLeft" })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "Unidentified" })), true);
  assert.equal(isModifierOnlyKey(keyEvent({ key: "k", code: "KeyK", ctrlKey: true })), false);
  assert.equal(isModifierOnlyKey(keyEvent({})), false);
  assert.equal(isModifierOnlyKey(null), false);
  // IME composition and AltGraph are ignored.
  assert.equal(
    comboFromEvent(keyEvent({ key: "k", code: "KeyK", ctrlKey: true, isComposing: true })),
    null,
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "k", code: "KeyK", ctrlKey: true, keyCode: 229 })),
    null,
  );
  assert.equal(
    comboFromEvent(keyEvent({ key: "k", code: "KeyK", ctrlKey: true, altKey: true, altGraph: true })),
    null,
  );
  assert.equal(
    comboFromEvent(
      keyEvent({
        key: "k",
        code: "KeyK",
        ctrlKey: true,
        altKey: true,
        getModifierState: (name) => name === "AltGraph",
      }),
    ),
    null,
  );
});

test("shortcuts: reserved bindings include zoom, editing, window and Electron defaults", () => {
  for (const binding of [
    "Mod+=",
    "Mod+Shift+=",
    "Mod+-",
    "Mod+0",
    "Mod+NumpadAdd",
    "Mod+NumpadSubtract",
    "Mod+Numpad0",
    "Mod+C",
    "Mod+V",
    "Mod+X",
    "Mod+A",
    "Mod+Z",
    "Mod+Y",
    "Mod+Shift+Z",
    "Mod+Q",
    "Mod+W",
    "Alt+F4",
    "Alt+Tab",
    "Alt+Space",
    "Mod+R",
    "Mod+Shift+R",
    "Mod+P",
    "Mod+Shift+I",
    "Mod+Shift+J",
    "Mod+Shift+C",
    "F5",
    "F11",
    "F12",
  ]) {
    assert.equal(isReservedBinding(binding), true, binding);
  }
  assert.equal(isReservedBinding("Mod+Shift+B"), false);
  assert.equal(isReservedBinding("Alt+ArrowUp"), false);
  assert.equal(isBindableBinding("Mod+Shift+B"), true);
  assert.equal(isBindableBinding("K"), false);
  assert.equal(isBindableBinding("Mod+C"), false);

  // Keep the renderer's reserved zoom set in sync with the main process.
  const zoomInputs = [
    { key: "=", code: "Equal", control: true, meta: false, alt: false },
    { key: "+", code: "Equal", control: true, meta: false, alt: false },
    { key: "-", code: "Minus", control: true, meta: false, alt: false },
    { key: "_", code: "Minus", control: true, meta: false, alt: false },
    { key: "0", code: "Digit0", control: true, meta: false, alt: false },
    { key: "", code: "NumpadAdd", control: true, meta: false, alt: false },
    { key: "", code: "NumpadSubtract", control: true, meta: false, alt: false },
    { key: "", code: "Numpad0", control: true, meta: false, alt: false },
  ];
  for (const input of zoomInputs) {
    assert.notEqual(zoomActionForInput({ type: "keyDown", ...input }), null, input.code);
    const binding = comboFromEvent({ ...input, ctrlKey: input.control }, "linux");
    assert.ok(binding, input.code);
    assert.equal(isReservedBinding(binding), true, binding);
  }
});

test("shortcuts: validation rejects bare, reserved and conflicting bindings", () => {
  const resolved = resolveBindings(SHORTCUT_DEFINITIONS, {}, "linux");
  assert.deepEqual(validateRecordedBinding("K", "theme.toggle", resolved), {
    ok: false,
    reason: "modifier-required",
  });
  assert.deepEqual(validateRecordedBinding("Mod+=", "theme.toggle", resolved), {
    ok: false,
    reason: "reserved",
  });
  assert.deepEqual(validateRecordedBinding("Mod+N", "theme.toggle", resolved), {
    ok: false,
    reason: "conflict",
    conflictActionId: "conversation.new",
  });
  assert.deepEqual(validateRecordedBinding("Mod+N", "conversation.new", resolved), {
    ok: true,
  });
  assert.deepEqual(validateRecordedBinding("shift+ctrl+n", "conversation.new", resolved), {
    ok: true,
  });
  assert.deepEqual(validateRecordedBinding("Mod+Shift+L", "theme.toggle", resolved), {
    ok: true,
  });
  assert.deepEqual(validateRecordedBinding("Hyper+K", "theme.toggle", resolved), {
    ok: false,
    reason: "invalid",
  });
});

test("shortcuts: overrides persist, tolerate bad data and reset cleanly", () => {
  const empty = memoryStorage();
  assert.deepEqual(loadShortcutOverrides(empty), {});

  const storage = memoryStorage();
  saveShortcutOverrides(
    {
      "theme.toggle": "shift+mod+l",
      "conversation.new": null,
    },
    storage,
  );
  assert.deepEqual(
    JSON.parse(storage.values.get(SHORTCUT_STORAGE_KEY)),
    {
      version: 1,
      overrides: {
        "theme.toggle": "Mod+Shift+L",
        "conversation.new": null,
      },
    },
  );
  assert.deepEqual(loadShortcutOverrides(storage), {
    "theme.toggle": "Mod+Shift+L",
    "conversation.new": null,
  });

  // Bad entries are skipped without discarding valid ones.
  storage.setItem(
    SHORTCUT_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      overrides: {
        "unknown.action": "Mod+U",
        "theme.toggle": "K",
        "settings.open": "Mod+=",
        "conversation.new": null,
        "view.toggleSidebar": "shift+mod+b",
        "conversation.search": 42,
      },
    }),
  );
  assert.deepEqual(loadShortcutOverrides(storage), {
    "conversation.new": null,
    "view.toggleSidebar": "Mod+Shift+B",
  });

  for (const raw of ["{not json", "[]", "null", JSON.stringify({ version: 2, overrides: {} })]) {
    storage.setItem(SHORTCUT_STORAGE_KEY, raw);
    assert.deepEqual(loadShortcutOverrides(storage), {}, raw);
  }
  assert.deepEqual(loadShortcutOverrides(null), {});
  saveShortcutOverrides({ "theme.toggle": "Mod+Shift+L" }, null);

  // Saving an empty override map removes the storage key.
  saveShortcutOverrides({}, storage);
  assert.equal(storage.values.has(SHORTCUT_STORAGE_KEY), false);

  // Storage failures must not throw.
  const broken = {
    getItem() {
      throw new Error("unavailable");
    },
    setItem() {
      throw new Error("full");
    },
    removeItem() {
      throw new Error("unavailable");
    },
  };
  assert.deepEqual(loadShortcutOverrides(broken), {});
  assert.doesNotThrow(() => saveShortcutOverrides({ "theme.toggle": "Mod+Shift+L" }, broken));
});

test("shortcuts: set/reset helpers keep only meaningful overrides", () => {
  assert.deepEqual(
    setShortcutOverride(SHORTCUT_DEFINITIONS, {}, "conversation.new", "mod+n"),
    {},
  );
  assert.deepEqual(
    setShortcutOverride(SHORTCUT_DEFINITIONS, {}, "theme.toggle", null),
    {},
  );
  assert.deepEqual(
    setShortcutOverride(SHORTCUT_DEFINITIONS, {}, "theme.toggle", "Mod+Shift+L"),
    { "theme.toggle": "Mod+Shift+L" },
  );
  assert.deepEqual(
    setShortcutOverride(SHORTCUT_DEFINITIONS, {}, "conversation.new", null),
    { "conversation.new": null },
  );
  assert.deepEqual(
    setShortcutOverride(SHORTCUT_DEFINITIONS, {}, "conversation.new", "Mod+="),
    {},
  );
  assert.deepEqual(
    resetShortcutOverride({ "theme.toggle": "Mod+Shift+L", "conversation.new": null }, "conversation.new"),
    { "theme.toggle": "Mod+Shift+L" },
  );
});

test("shortcuts: resolution applies overrides and exposes conflicts", () => {
  const resolved = resolveBindings(
    SHORTCUT_DEFINITIONS,
    {
      "theme.toggle": "Mod+Shift+L",
      "conversation.new": null,
      "view.toggleSidebar": "Mod+=",
    },
    "linux",
  );
  assert.equal(resolved.byId["theme.toggle"].binding, "Mod+Shift+L");
  assert.equal(resolved.byId["theme.toggle"].customized, true);
  assert.equal(resolved.byId["theme.toggle"].display, "Ctrl+Shift+L");
  assert.equal(resolved.byId["conversation.new"].binding, null);
  assert.equal(resolved.byId["conversation.new"].customized, true);
  assert.equal(resolved.byId["conversation.new"].display, "");
  assert.equal(resolved.byBinding["Mod+N"], undefined);
  // A reserved override is ignored and falls back to the default.
  assert.equal(resolved.byId["view.toggleSidebar"].binding, "Mod+B");
  assert.equal(resolved.byId["view.toggleSidebar"].customized, false);

  const conflict = resolveBindings(
    SHORTCUT_DEFINITIONS,
    { "theme.toggle": "Mod+N" },
    "linux",
  );
  assert.deepEqual(conflict.conflicts, [
    { binding: "Mod+N", actionIds: ["conversation.new", "theme.toggle"] },
  ]);
  assert.equal(conflict.byId["conversation.new"].conflicted, true);
  assert.equal(conflict.byId["theme.toggle"].conflicted, true);
  assert.equal(conflict.byBinding["Mod+N"], undefined);
  assert.equal(conflict.byBinding["Mod+K"], "conversation.search");
});

test("shortcuts: editable targets are recognized for typing protection", () => {
  assert.equal(isEditableTarget({ tagName: "INPUT" }), true);
  assert.equal(isEditableTarget({ tagName: "textarea" }), true);
  assert.equal(isEditableTarget({ tagName: "SELECT" }), true);
  assert.equal(isEditableTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(
    isEditableTarget({ tagName: "DIV", getAttribute: (name) => (name === "role" ? "textbox" : null) }),
    true,
  );
  assert.equal(isEditableTarget({ tagName: "DIV" }), false);
  assert.equal(isEditableTarget({ tagName: "BUTTON" }), false);
  assert.equal(isEditableTarget(null), false);
  assert.equal(isEditableTarget("INPUT"), false);
});

test("shortcuts: Chinese catalogue and English fallback are wired", () => {
  setLocale("zh-CN");
  assert.equal(t("Keyboard shortcuts"), "键盘快捷键");
  assert.equal(t("Shortcuts must include Ctrl or Alt."), "快捷键必须包含 Ctrl 或 Alt。");
  assert.equal(t("Already used by {action}", { action: "新对话" }), "已被「新对话」使用");
  setLocale("en");
  assert.equal(t("Keyboard shortcuts"), "Keyboard shortcuts");
  assert.equal(t("Shortcuts must include Ctrl or Alt."), "Shortcuts must include Ctrl or Alt.");
  setLocale("zh-CN");
});
