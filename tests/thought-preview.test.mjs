import test from "node:test";
import assert from "node:assert/strict";
import { thoughtPreview } from "../src/lib/thought-preview.ts";

test("thought preview: keeps the opening of long DSH reasoning on one line", () => {
  const text =
    "We need to inspect the workspace, find the sidebar plugin widget styles and then adjust the layout so it aligns with the composer.\n" +
    "Second paragraph should not be shown.";
  const preview = thoughtPreview(text);
  assert.ok(preview.startsWith("We need to inspect the workspace"));
  assert.ok(preview.endsWith("…"));
  assert.ok(preview.length <= 49);
  assert.ok(!preview.includes("\n"));
});

test("thought preview: shows Codex-style Markdown titles without markers", () => {
  assert.equal(
    thoughtPreview("**Inspecting the repository**\n\nLet me read the relevant files."),
    "Inspecting the repository",
  );
  assert.equal(thoughtPreview("## 分析问题\n\n先检查当前状态"), "分析问题");
  assert.equal(thoughtPreview("\n\n`Plan the fix`\nNext line"), "Plan the fix");
});

test("thought preview: handles partial streaming Markdown and empty input", () => {
  assert.equal(thoughtPreview("**Streaming title"), "Streaming title");
  assert.equal(thoughtPreview("###"), "");
  assert.equal(thoughtPreview("   \n\n  "), "");
  assert.equal(thoughtPreview(""), "");
  assert.equal(thoughtPreview(null), "");
  assert.equal(thoughtPreview(undefined), "");
});

test("thought preview: truncates CJK by characters and avoids short trailing words", () => {
  const cjk = "这是一个很长的中文思考过程需要展示开头部分而不是全部内容同时保持单行显示并确保超出长度限制时会正确截断";
  const preview = thoughtPreview(cjk);
  assert.ok(preview.endsWith("…"));
  assert.equal(Array.from(preview).length, 49);

  const english = "One two three four five six seven eight nine ten eleven twelve thirteen";
  const cut = thoughtPreview(english);
  assert.ok(cut.endsWith("…"));
  assert.ok(!/\s…$/.test(cut));
});
