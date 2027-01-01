import test from "node:test";
import assert from "node:assert/strict";
import { setLocale } from "../src/lib/i18n.ts";
import {
  DEFAULT_FONT_FAMILY,
  DEFAULT_FONT_SIZE,
  FONT_FAMILY_OPTIONS,
  fontFamilyLabel,
  fontFamilyStack,
  fontSizeScale,
  normalizeFontFamily,
  normalizeFontSize,
  systemFontValue,
} from "../src/lib/appearance.ts";

// These assertions cover the original Chinese UI copy.
setLocale("zh-CN");

test("appearance: font family falls back to the default option", () => {
  assert.equal(normalizeFontFamily("serif"), "serif");
  assert.equal(normalizeFontFamily("unknown-font"), DEFAULT_FONT_FAMILY);
  assert.equal(normalizeFontFamily(null), DEFAULT_FONT_FAMILY);
  assert.equal(fontFamilyStack("serif"), FONT_FAMILY_OPTIONS.find((option) => option.value === "serif").stack);
  assert.equal(fontFamilyStack("unknown-font"), fontFamilyStack(DEFAULT_FONT_FAMILY));
});

test("appearance: system font families can be selected and are safely quoted", () => {
  setLocale("zh-CN");
  assert.equal(normalizeFontFamily(systemFontValue("Noto Sans CJK SC")), "font:Noto Sans CJK SC");
  assert.equal(fontFamilyLabel("font:Noto Sans CJK SC"), "Noto Sans CJK SC");
  assert.equal(fontFamilyLabel("inter"), "Inter（默认）");
  assert.equal(normalizeFontFamily("font:"), DEFAULT_FONT_FAMILY);
  assert.equal(normalizeFontFamily("font:   "), DEFAULT_FONT_FAMILY);
  assert.equal(normalizeFontFamily(`font:${"x".repeat(121)}`), DEFAULT_FONT_FAMILY);
  assert.equal(normalizeFontFamily("font:bad\u0000name"), DEFAULT_FONT_FAMILY);

  const stack = fontFamilyStack('font:My "Odd" \\ Font');
  assert.ok(stack.startsWith('"My \\"Odd\\" \\\\ Font", system-ui'));
  assert.ok(!stack.includes(";"));
});

test("appearance: font size is clamped and converted into a uniform scale", () => {
  assert.equal(normalizeFontSize(DEFAULT_FONT_SIZE), 14);
  assert.equal(normalizeFontSize(null), DEFAULT_FONT_SIZE);
  assert.equal(normalizeFontSize(undefined), DEFAULT_FONT_SIZE);
  assert.equal(normalizeFontSize(""), DEFAULT_FONT_SIZE);
  assert.equal(normalizeFontSize("   "), DEFAULT_FONT_SIZE);
  assert.equal(fontSizeScale(null), 1);
  assert.equal(normalizeFontSize("16"), 16);
  assert.equal(normalizeFontSize(99), 18);
  assert.equal(normalizeFontSize(1), 12);
  assert.equal(normalizeFontSize("not-a-size"), DEFAULT_FONT_SIZE);
  assert.equal(fontSizeScale(14), 1);
  assert.equal(fontSizeScale(16), 16 / 14);
  assert.equal(fontSizeScale(7), 12 / 14);
});
