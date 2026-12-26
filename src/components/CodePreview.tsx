import hljs from "highlight.js/lib/common";
import { useMemo } from "react";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlight(text: string, language: string | null): string {
  if (language && hljs.getLanguage(language)) {
    try {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    } catch {
      /* fall through to plain escaped text */
    }
  }
  return escapeHtml(text);
}

export function CodePreview({ text, language }: { text: string; language: string | null }) {
  const display = text.endsWith("\n") ? text.slice(0, -1) : text;
  const lineCount = display.length === 0 ? 1 : display.split("\n").length;
  const html = useMemo(() => highlight(display, language), [display, language]);
  const lineNumbers = useMemo(
    () => Array.from({ length: lineCount }, (_, index) => index + 1),
    [lineCount],
  );

  return (
    <div className="code-scroll">
      <div className="code-preview">
        <div className="code-gutter" aria-hidden="true">
          {lineNumbers.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
        <pre className="code-content">
          <code
            className={language ? `hljs language-${language}` : "hljs"}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </pre>
      </div>
    </div>
  );
}
