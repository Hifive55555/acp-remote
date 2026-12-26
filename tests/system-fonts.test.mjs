import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FONT_FAMILIES,
  parseFcListFamilies,
  parseFontFamilyLines,
  parseMacFontsJson,
  parseWindowsRegistryFonts,
} from "../electron/lib/system-fonts.mjs";

test("system fonts: parses fc-list aliases, dedupes and sorts", () => {
  const families = parseFcListFamilies(
    "Noto Sans CJK SC,思源黑体,Noto Sans CJK SC\nDejaVu Sans\n\nDejaVu Sans\nSource Han Serif SC\n",
  );
  assert.deepEqual(families, [
    "DejaVu Sans",
    "Noto Sans CJK SC",
    "Source Han Serif SC",
    "思源黑体",
  ]);
  assert.deepEqual(parseFcListFamilies(""), []);
  assert.deepEqual(parseFcListFamilies(null), []);
});

test("system fonts: parses one family per line (Windows PowerShell output)", () => {
  const families = parseFontFamilyLines(
    "\uFEFFArial\r\nMicrosoft YaHei\r\nArial\r\nSegoe UI Symbol\r\n",
  );
  assert.deepEqual(families, ["Arial", "Microsoft YaHei", "Segoe UI Symbol"]);
});

test("system fonts: parses the Windows registry fallback and strips format suffixes", () => {
  const output = [
    "",
    "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts",
    "    Arial (TrueType)    REG_SZ    C:\\Windows\\Fonts\\arial.ttf",
    "    Arial & Arial Black (TrueType)    REG_SZ    C:\\Windows\\Fonts\\ariblk.ttf",
    "    Microsoft YaHei (OpenType)    REG_SZ    C:\\Windows\\Fonts\\msyh.ttc",
    "    Not a font row",
  ].join("\r\n");
  assert.deepEqual(parseWindowsRegistryFonts(output), [
    "Arial",
    "Arial Black",
    "Microsoft YaHei",
  ]);
});

test("system fonts: parses macOS system_profiler JSON", () => {
  const output = JSON.stringify({
    SPFontsDataType: [
      { typefaces: [{ family: "Helvetica" }, { family: "Helvetica Neue" }] },
      { typefaces: [{ family: "PingFang SC" }, { family: "Helvetica" }] },
    ],
  });
  assert.deepEqual(parseMacFontsJson(output), ["Helvetica", "Helvetica Neue", "PingFang SC"]);
  assert.deepEqual(parseMacFontsJson("{not json"), []);
  assert.deepEqual(parseMacFontsJson("{}"), []);
});

test("system fonts: drops invalid names and caps the list", () => {
  assert.deepEqual(
    parseFontFamilyLines(`ok\u0000bad\n\n   \n${"x".repeat(121)}\n${"y".repeat(120)}`),
    ["y".repeat(120)],
  );
  const many = parseFontFamilyLines(
    Array.from({ length: MAX_FONT_FAMILIES + 50 }, (_, index) => `Font ${index}`).join("\n"),
  );
  assert.equal(many.length, MAX_FONT_FAMILIES);
});
