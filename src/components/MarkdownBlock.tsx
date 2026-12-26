import { memo, type ReactElement } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

// Kept at module scope: react-markdown rebuilds its processor when these
// references change, so inline arrays/objects would defeat any memoization.
const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [remarkGfm];
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        if (href && /^https?:\/\//i.test(href)) void window.acpRemote?.openExternal(href);
      }}
    >
      {children}
    </a>
  ),
};

/**
 * Small content-addressed cache of rendered Markdown trees. Finished messages
 * rarely change, but IPC snapshots hand the renderer fresh objects every
 * time, so caching by text avoids re-parsing the same history on every
 * streamed token and when switching conversations and back.
 */
const MAX_CACHE_ENTRIES = 200;
const MAX_CACHE_CHARS = 500_000;
const cache = new Map<string, { element: ReactElement; chars: number }>();
let cachedChars = 0;

function renderMarkdown(text: string): ReactElement {
  const hit = cache.get(text);
  if (hit) {
    // Refresh insertion order so the Map behaves as an LRU.
    cache.delete(text);
    cache.set(text, hit);
    return hit.element;
  }
  // `Markdown` is a plain synchronous function component (no hooks), so it is
  // safe to call directly and cache the resulting element tree.
  const element = Markdown({ children: text, remarkPlugins: REMARK_PLUGINS, components: COMPONENTS });
  if (text.length <= MAX_CACHE_CHARS) {
    cache.set(text, { element, chars: text.length });
    cachedChars += text.length;
    while (cache.size > MAX_CACHE_ENTRIES || cachedChars > MAX_CACHE_CHARS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      const entry = cache.get(oldest);
      cache.delete(oldest);
      if (entry) cachedChars -= entry.chars;
    }
  }
  return element;
}

function renderMarkdownWithLinks(text: string, onOpenFile: (href: string) => void): ReactElement {
  const components: Components = {
    a: ({ href, children }) => (
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          if (!href) return;
          if (/^https?:\/\//i.test(href)) {
            void window.acpRemote?.openExternal(href);
            return;
          }
          if (href.startsWith("#")) return;
          if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) onOpenFile(href);
        }}
      >
        {children}
      </a>
    ),
  };
  return Markdown({ children: text, remarkPlugins: REMARK_PLUGINS, components });
}

/**
 * Render Markdown (or, while a turn is still streaming, the same text as
 * plain pre-wrapped text). Plain streaming keeps per-token cost O(n) string
 * concatenation instead of a full Markdown parse; once the turn finishes the
 * `streaming` flag flips and the exact final text is rendered as Markdown, so
 * links and formatting match the non-streamed result.
 */
export const MarkdownBlock = memo(
  function MarkdownBlock({
    text,
    streaming = false,
    onOpenFile,
  }: {
    text: string;
    streaming?: boolean;
    onOpenFile?: (href: string) => void;
  }) {
    if (streaming) {
      return <div className="markdown markdown-streaming">{text}</div>;
    }
    return (
      <div className="markdown">
        {onOpenFile ? renderMarkdownWithLinks(text, onOpenFile) : renderMarkdown(text)}
      </div>
    );
  },
  (previous, next) =>
    previous.text === next.text &&
    previous.streaming === next.streaming &&
    previous.onOpenFile === next.onOpenFile,
);
