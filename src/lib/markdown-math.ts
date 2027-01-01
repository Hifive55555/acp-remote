/**
 * remark-math only understands `$...$` and `$$...$$` delimiters. Models often
 * emit standard LaTeX delimiters instead, so rewrite them before parsing while
 * leaving code blocks, inline code, and escaped brackets untouched.
 */
export function normalizeLatexMathDelimiters(source: string): string {
  if (!source.includes("\\[") && !source.includes("\\(") && !source.includes("$$")) return source;

  let result = "";
  let index = 0;
  let lineStart = true;
  let fence: { char: string; length: number } | null = null;

  while (index < source.length) {
    if (lineStart) {
      const lineEnd = source.indexOf("\n", index);
      const end = lineEnd === -1 ? source.length : lineEnd;
      const rawLine = source.slice(index, end);
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

      if (fence) {
        const closing = new RegExp(
          `^ {0,3}${escapeRegExp(fence.char)}{${fence.length},}[ \\t]*$`,
        );
        result += rawLine;
        if (lineEnd !== -1) {
          result += "\n";
          index = lineEnd + 1;
        } else {
          index = source.length;
        }
        if (closing.test(line)) fence = null;
        lineStart = true;
        continue;
      }

      const opening = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (opening && !(opening[1][0] === "`" && opening[2].includes("`"))) {
        fence = { char: opening[1][0], length: opening[1].length };
        result += rawLine;
        if (lineEnd !== -1) {
          result += "\n";
          index = lineEnd + 1;
        } else {
          index = source.length;
        }
        lineStart = true;
        continue;
      }

      // remark-math treats a `$$...$$` line as inline math because the
      // delimiters share a line. Promote standalone single-line display math
      // to a fenced block so it renders as `.katex-display`.
      const singleLineDisplay = /^( {0,3})\$\$((?:(?!\$\$)[^\r\n])+)\$\$[ \t]*$/.exec(line);
      if (singleLineDisplay && singleLineDisplay[2].trim().length > 0) {
        const indent = singleLineDisplay[1];
        const inner = singleLineDisplay[2].trim();
        result += `${indent}$$\n${indent}${inner}\n${indent}$$`;
        if (lineEnd !== -1) {
          result += "\n";
          index = lineEnd + 1;
        } else {
          index = source.length;
        }
        lineStart = true;
        continue;
      }
    }

    const char = source[index];
    if (char === "\n") {
      result += char;
      index += 1;
      lineStart = true;
      continue;
    }

    if (char === "`") {
      let runEnd = index;
      while (source[runEnd] === "`") runEnd += 1;
      const ticks = source.slice(index, runEnd);
      const close = findCodeSpanEnd(source, runEnd, ticks.length);
      if (close === -1) {
        result += ticks;
        index = runEnd;
      } else {
        result += source.slice(index, close);
        index = close;
      }
      lineStart = false;
      continue;
    }

    if (char === "\\") {
      let runEnd = index;
      while (source[runEnd] === "\\") runEnd += 1;
      const count = runEnd - index;
      const next = source[runEnd];

      if (count % 2 === 1 && (next === "[" || next === "(")) {
        const closing = next === "[" ? "]" : ")";
        const close = findClosingDelimiter(source, runEnd + 1, closing);
        const inner = close === -1 ? "" : source.slice(runEnd + 1, close).trim();
        if (inner) {
          result += "\\".repeat(count - 1);
          if (next === "[") {
            const beforeStart = result.lastIndexOf("\n") + 1;
            const before = result.slice(beforeStart);
            if (before.trim().length > 0) {
              const trailing = /[ \t]+$/.exec(before)?.[0].length ?? 0;
              result = result.slice(0, result.length - trailing);
            }
            result += renderDisplayMath(result, inner, source, close + 2);
          } else {
            result += `$${inner}$`;
          }
          index = close + 2;
          if (next === "[") {
            const restEnd = source.indexOf("\n", index);
            const restOfLine = source.slice(index, restEnd === -1 ? source.length : restEnd);
            if (restOfLine.trim().length > 0) {
              while (source[index] === " " || source[index] === "\t") index += 1;
            }
          }
          // Display math adds its own line breaks around the block.
          lineStart = false;
          continue;
        }
      }

      result += source.slice(index, runEnd);
      index = runEnd;
      lineStart = false;
      continue;
    }

    result += char;
    index += 1;
    lineStart = false;
  }

  return result;
}

export const hasRichMarkdown = (text: string) =>
  /(?<!\\)[$](?![\s$])[^$\r\n]+[$](?!\d)|(?<!\\)\\\[[\s\S]+?(?<!\\)\\\]|(?<!\\)\\\([^\r\n]+?(?<!\\)\\\)|^[ \t]*([$]{2,}|(?:`{3,}|~{3,})(?:mermaid|math)\b)/m.test(
    text,
  );

function renderDisplayMath(
  previous: string,
  inner: string,
  source: string,
  afterDelimiter: number,
): string {
  const lineStart = previous.lastIndexOf("\n") + 1;
  const before = previous.slice(lineStart);
  const lineIndent = /^[ \t]*/.exec(before)?.[0] ?? "";
  const lines = inner.split("\n");
  const indented = lineIndent
    ? lines.map((line) => (line.length ? `${lineIndent}${line}` : line)).join("\n")
    : inner;

  let output = "";
  if (before.trim().length > 0) output += `\n${lineIndent}`;
  output += `$$\n${indented}\n${lineIndent}$$`;

  const restEnd = source.indexOf("\n", afterDelimiter);
  const restOfLine = source.slice(afterDelimiter, restEnd === -1 ? source.length : restEnd);
  if (restOfLine.trim().length > 0) output += `\n${lineIndent}`;
  return output;
}

function findCodeSpanEnd(source: string, from: number, length: number): number {
  let index = from;
  while (index < source.length) {
    if (source[index] !== "`") {
      index += 1;
      continue;
    }
    let runEnd = index;
    while (source[runEnd] === "`") runEnd += 1;
    if (runEnd - index === length) return runEnd;
    index = runEnd;
  }
  return -1;
}

/** Returns the index of the backslash in the closing delimiter, or -1. */
function findClosingDelimiter(source: string, from: number, char: string): number {
  let index = from;
  while (index < source.length) {
    if (source[index] !== "\\") {
      index += 1;
      continue;
    }
    let runEnd = index;
    while (source[runEnd] === "\\") runEnd += 1;
    if ((runEnd - index) % 2 === 1 && source[runEnd] === char) return runEnd - 1;
    index = runEnd;
  }
  return -1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
