import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_THINKING_INDICATOR,
  THINKING_INDICATOR_STORAGE_KEY,
  normalizeThinkingIndicator,
} from "../src/lib/thinking-indicator.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = (path) => readFileSync(`${root}${path}`, "utf8");

test("thinking indicator preference defaults to comet and normalizes input", () => {
  assert.equal(THINKING_INDICATOR_STORAGE_KEY, "acp-remote-thinking-indicator");
  assert.equal(DEFAULT_THINKING_INDICATOR, "comet");
  assert.equal(normalizeThinkingIndicator("glow"), "glow");
  assert.equal(normalizeThinkingIndicator("comet"), "comet");
  assert.equal(normalizeThinkingIndicator("unknown"), "comet");
  assert.equal(normalizeThinkingIndicator(null), "comet");
});

test("composer renders both indicator styles and swaps the queue send icon", () => {
  const css = source("src/components/composer.css");
  assert.match(css, /@property --thinking-angle/);
  assert.match(css, /--thinking-angle: -360deg/);
  assert.match(css, /:root\[data-thinking-indicator="glow"\] \.composer\.thinking-active/);
  assert.match(css, /thinking-orbit 2\.6s/);
  assert.match(css, /thinking-orbit 3\.1s/);

  const composer = source("src/components/Composer.tsx");
  assert.match(composer, /const thinking = running && !conversation\.cancelling/);
  assert.match(composer, /className=\{`composer\$\{thinking \? " thinking-active" : ""\}`\}/);
  assert.match(composer, /running \? <ListPlus size=\{14\} \/> : <Send size=\{14\} \/>/);
  assert.match(composer, /data-tooltip=\{running \? t\("Queue message"\) : t\("Send"\)\}/);
});

test("settings expose the thinking indicator choice and persist it", () => {
  const app = source("src/App.tsx");
  assert.match(app, /THINKING_INDICATOR_STORAGE_KEY/);
  assert.match(app, /document\.documentElement\.dataset\.thinkingIndicator = thinkingIndicator/);
  assert.match(app, /<AppSettingsModal[\s\S]*?thinkingIndicator=\{thinkingIndicator\}/);
  const modal = source("src/components/AppSettingsModal.tsx");
  assert.match(modal, /<ThinkingIndicatorSettings[\s\S]*?value=\{thinkingIndicator\}/);
  const settings = source("src/components/ThinkingIndicatorSettings.tsx");
  assert.match(settings, /t\("Slim comet trail"\)/);
  assert.match(settings, /t\("Soft glow trail"\)/);
});
