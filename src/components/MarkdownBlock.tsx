import { createContext, memo, useContext, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";

/** Handler for relative Markdown links; provided by the surrounding view. */
export const MarkdownFileLinkContext = createContext<((href: string) => void) | null>(null);
/** Resolves a Markdown link to a workspace-relative file path, when it is one. */
export const MarkdownFileLinkTargetContext = createContext<
  ((href: string) => string | null) | null
>(null);

const PROTOCOL_LINK = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]/;

function MarkdownAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const openFile = useContext(MarkdownFileLinkContext);
  const resolveFileTarget = useContext(MarkdownFileLinkTargetContext);
  const fileTarget = href && resolveFileTarget ? resolveFileTarget(href) : null;
  return (
    <a
      href={href}
      data-workspace-file={fileTarget ?? undefined}
      onClick={(event) => {
        event.preventDefault();
        if (!href) return;
        if (/^https?:\/\//i.test(href)) {
          void window.acpRemote?.openExternal(href);
          return;
        }
        if (href.startsWith("#")) return;
        if (PROTOCOL_LINK.test(href) && !WINDOWS_ABSOLUTE_PATH.test(href)) return;
        openFile?.(href);
      }}
    >
      {children}
    </a>
  );
}

// Kept at module scope: react-markdown rebuilds its processor when these
// references change, so inline arrays/objects would defeat any memoization.
const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [remarkGfm];
const COMPONENTS: Components = { a: MarkdownAnchor };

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

export const MarkdownBlock = memo(
  function MarkdownBlock({
    text,
    onOpenFile,
    resolveFileLink,
  }: {
    text: string;
    onOpenFile?: (href: string) => void;
    /** Resolve a Markdown link to a workspace-relative file path for link actions. */
    resolveFileLink?: (href: string) => string | null;
  }) {
    let content = <div className="markdown">{renderMarkdown(text)}</div>;
    if (onOpenFile) {
      content = (
        <MarkdownFileLinkContext.Provider value={onOpenFile}>
          {content}
        </MarkdownFileLinkContext.Provider>
      );
    }
    if (resolveFileLink) {
      content = (
        <MarkdownFileLinkTargetContext.Provider value={resolveFileLink}>
          {content}
        </MarkdownFileLinkTargetContext.Provider>
      );
    }
    return content;
  },
  (previous, next) =>
    previous.text === next.text &&
    previous.onOpenFile === next.onOpenFile &&
    previous.resolveFileLink === next.resolveFileLink,
);
