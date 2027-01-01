import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import Markdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {
  hasRichMarkdown,
  normalizeLatexMathDelimiters,
} from "../src/lib/markdown-math.ts";

function render(text) {
  return renderToString(
    createElement(Markdown, {
      children: normalizeLatexMathDelimiters(text),
      remarkPlugins: [remarkGfm, remarkMath],
      rehypePlugins: [[rehypeKatex, { strict: "ignore" }]],
    }),
  );
}

test("markdown math: rewrites LaTeX delimiters outside code", () => {
  assert.equal(
    normalizeLatexMathDelimiters("\\[ W_{t+1} = \\max(a,b) \\]"),
    "$$\nW_{t+1} = \\max(a,b)\n$$",
  );
  assert.equal(
    normalizeLatexMathDelimiters("前文 \\[\\begin{cases} a & b \\\\ c & d \\end{cases}\\] 后文"),
    "前文\n$$\n\\begin{cases} a & b \\\\ c & d \\end{cases}\n$$\n后文",
  );
  assert.equal(
    normalizeLatexMathDelimiters("行内 \\(x^2\\) 公式"),
    "行内 $x^2$ 公式",
  );
  assert.equal(
    normalizeLatexMathDelimiters("多行\n\\[\n  a = b \\\\\n  c = d\n\\]\n结束"),
    "多行\n$$\na = b \\\\\n  c = d\n$$\n结束",
  );
});

test("markdown math: leaves code and escaped delimiters alone", () => {
  const fenced = "```tex\n\\[ x^2 \\]\n```";
  assert.equal(normalizeLatexMathDelimiters(fenced), fenced);
  const tilde = "~~~\n\\(x\\)\n~~~";
  assert.equal(normalizeLatexMathDelimiters(tilde), tilde);
  const inlineCode = "查看 `\\[x\\]` 和 ``\\(y\\)``";
  assert.equal(normalizeLatexMathDelimiters(inlineCode), inlineCode);
  const escaped = String.raw`\\[x\\] 与 \\(y\\)`;
  assert.equal(normalizeLatexMathDelimiters(escaped), escaped);
  assert.equal(
    normalizeLatexMathDelimiters("```echo``` 后面\n\\[x\\]"),
    "```echo``` 后面\n$$\nx\n$$",
  );
  const unmatched = "只有 \\[ 没有闭合";
  assert.equal(normalizeLatexMathDelimiters(unmatched), unmatched);
});

test("markdown math: renders LaTeX bracket formulas through KaTeX", () => {
  const display = render(
    "\\[ W_{t+1} = \\begin{cases} \\max(W_{\\min}, \\lfloor \\beta W_t \\rfloor), & \\text{上游限流} \\\\ W_t, & \\text{其他} \\end{cases} \\]",
  );
  assert.match(display, /class="katex-display"/);
  assert.doesNotMatch(display, /<p>\[ W_\{t\+1\}/);

  const inline = render("计算 \\(x^2 + y^2\\) 的值");
  assert.match(inline, /class="katex"/);
  assert.doesNotMatch(inline, /katex-display/);
  assert.doesNotMatch(inline, /\(x\^2 \+ y\^2\)/);
});

test("markdown math: promotes standalone single-line $$...$$ to display math", () => {
  assert.equal(normalizeLatexMathDelimiters("$$x^2$$"), "$$\nx^2\n$$");
  assert.equal(
    normalizeLatexMathDelimiters("前文\n  $$W_{t+1} = \\max(a,b)$$  \n后文"),
    "前文\n  $$\n  W_{t+1} = \\max(a,b)\n  $$\n后文",
  );
  // Multi-line blocks and inline formulas keep their existing form.
  assert.equal(normalizeLatexMathDelimiters("$$\ny^2\n$$"), "$$\ny^2\n$$");
  assert.equal(normalizeLatexMathDelimiters("行内 $x^2$ 公式"), "行内 $x^2$ 公式");
  assert.equal(normalizeLatexMathDelimiters("$$a$$ 和 $$b$$"), "$$a$$ 和 $$b$$");
  const fenced = "```tex\n$$x^2$$\n```";
  assert.equal(normalizeLatexMathDelimiters(fenced), fenced);
  assert.equal(normalizeLatexMathDelimiters("查看 `$$x$$` 示例"), "查看 `$$x$$` 示例");
  assert.equal(normalizeLatexMathDelimiters("\\$\\$x\\$\\$"), "\\$\\$x\\$\\$");

  const single = render("单行：\n$$x^2$$\n多行：\n$$\ny^2\n$$");
  assert.equal((single.match(/class="katex-display"/g) ?? []).length, 2);
  assert.doesNotMatch(single, /<p>\s*<span class="katex">/);

  const inline = render("行内 $x^2$ 公式");
  assert.match(inline, /class="katex"/);
  assert.doesNotMatch(inline, /katex-display/);
});

test("markdown math: rich markdown detection recognizes LaTeX delimiters", () => {
  assert.equal(hasRichMarkdown("普通的一段文字"), false);
  assert.equal(hasRichMarkdown("\\[ x^2 \\]"), true);
  assert.equal(hasRichMarkdown("行内 \\(x^2\\)"), true);
  assert.equal(hasRichMarkdown("已有 $x^2$"), true);
  assert.equal(hasRichMarkdown("只有 \\[ 没有闭合"), false);
});

test("markdown math: long inline formulas stay inside the message bubble", () => {
  const source = "超长连续文本测试：" + "A".repeat(240) + "，以及公式 $" + "x".repeat(120) + "$ 结束";
  const html = render(source);
  assert.match(html, /class="katex"/);
  assert.doesNotMatch(html, /katex-display/);

  const css = readFileSync(
    fileURLToPath(new URL("../src/styles.css", import.meta.url)),
    "utf8",
  );
  const inlineRule = /\.markdown\s+\.katex:not\(\.katex-display\s+\.katex\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(inlineRule, "missing inline .katex constraint rule");
  assert.match(inlineRule[1], /max-width:\s*100%/);
  assert.match(inlineRule[1], /overflow-x:\s*auto/);
  assert.match(inlineRule[1], /overflow-y:\s*hidden/);
  const displayRule = /\.markdown\s+\.katex-display\s*\{([^}]*)\}/.exec(css);
  assert.ok(displayRule, "display math keeps its own scroll container");
  assert.match(displayRule[1], /overflow-x:\s*auto/);
});
