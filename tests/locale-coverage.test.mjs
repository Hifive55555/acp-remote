import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import zhCNBackend from "../electron/lib/i18n/zh-CN/index.mjs";
import { zhCN as zhCNRenderer } from "../src/lib/i18n/zh-CN/index.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function collectMjsFiles(directory, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "i18n") continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collectMjsFiles(path, files);
    else if (entry.isFile() && entry.name.endsWith(".mjs")) files.push(path);
  }
}

/** Collect key names from static literal `t("...")` / `t('...')` calls. */
function literalTranslationKeys(source) {
  const keys = [];
  const pattern = /\bt\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g;
  for (const match of source.matchAll(pattern)) {
    const literal = match[1] !== undefined ? `"${match[1]}"` : `'${match[2]}'`;
    let key;
    try {
      key = Function(`return ${literal}`)();
    } catch {
      continue;
    }
    if (typeof key === "string" && key) keys.push(key);
  }
  return keys;
}

function placeholders(value) {
  return [...String(value).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

function placeholderMismatches(catalogue) {
  const mismatches = [];
  for (const [key, translation] of Object.entries(catalogue)) {
    const keyPlaceholders = placeholders(key);
    const translationPlaceholders = placeholders(translation);
    if (JSON.stringify(keyPlaceholders) !== JSON.stringify(translationPlaceholders)) {
      mismatches.push({
        key,
        translation,
        missing: keyPlaceholders.filter((name) => !translationPlaceholders.includes(name)),
        extra: translationPlaceholders.filter((name) => !keyPlaceholders.includes(name)),
      });
    }
  }
  return mismatches;
}

test("backend zh-CN catalogue covers every static t() key in electron/lib and gateway/handlers.mjs", () => {
  const files = [];
  collectMjsFiles(join(repoRoot, "electron/lib"), files);
  files.push(join(repoRoot, "gateway/handlers.mjs"));
  const missing = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const key of literalTranslationKeys(source)) {
      if (Object.hasOwn(zhCNBackend, key)) {
        const value = zhCNBackend[key];
        if (typeof value === "string" && value.length > 0) continue;
      }
      missing.push(`${relative(repoRoot, file)}: ${JSON.stringify(key)}`);
    }
  }
  assert.deepEqual(missing.sort(), []);
});

test("backend and renderer zh-CN catalogues preserve English placeholder names", () => {
  assert.deepEqual(placeholderMismatches(zhCNBackend), []);
  assert.deepEqual(placeholderMismatches(zhCNRenderer), []);
});

test("backend zh-CN catalogue values are non-empty strings", () => {
  assert.deepEqual(
    Object.entries(zhCNBackend)
      .filter(([, value]) => typeof value !== "string" || value.length === 0)
      .map(([key]) => key),
    [],
  );
});
