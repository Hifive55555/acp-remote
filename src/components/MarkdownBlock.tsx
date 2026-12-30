import { createContext, memo, useContext, type ComponentProps, type ReactElement, type ReactNode } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import { t, useLocale } from "../lib/i18n";
import { ConversationImage } from "./ConversationImage";
import { MermaidDiagram } from "./MermaidDiagram";

/** Handler for relative Markdown links; provided by the surrounding view. */
export const MarkdownFileLinkContext = createContext<((href: string) => void) | null>(null);
/** Resolves a Markdown link to a workspace-relative file path, when it is one. */
export const MarkdownFileLinkTargetContext = createContext<
  ((href: string) => string | null) | null
>(null);

const PROTOCOL_LINK = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const WINDOWS_ABSOLUTE_PATH = /^[A-Za-z]:[\\/]/;
const InsideMarkdownAnchor = createContext(false);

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
      <InsideMarkdownAnchor.Provider value>{children}</InsideMarkdownAnchor.Provider>
    </a>
  );
}

function MarkdownImage({ src, alt, title }: ComponentProps<"img">) {
  useLocale();
  const linked = useContext(InsideMarkdownAnchor);
  // Preserve image links without nesting a button in their interactive anchor.
  if (typeof src !== "string" || !src || linked) {
    return <img src={src} alt={alt ?? ""} title={title} loading="lazy" />;
  }
  return <ConversationImage src={src} name={alt || title || t("Image")} className="markdown-image" lazy />;
}

const MarkdownPre: NonNullable<Components["pre"]> = ({ node, children, ...props }) => {
  const code = node?.children[0];
  if (code?.type === "element" && code.tagName === "code" &&
    Array.isArray(code.properties.className) && code.properties.className.includes("language-mermaid")) {
    const source = code.children.map((part) => part.type === "text" ? part.value : "").join("");
    return <MermaidDiagram source={source.trim()} />;
  }
  return <pre {...props}>{children}</pre>;
};

// Kept at module scope: react-markdown rebuilds its processor when these
// references change, so inline arrays/objects would defeat any memoization.
const REMARK_PLUGINS: NonNullable<Options["remarkPlugins"]> = [remarkGfm, remarkMath];
const REHYPE_PLUGINS: NonNullable<Options["rehypePlugins"]> = [
  [rehypeKatex, { trust: false, maxExpand: 500, maxSize: 24, strict: "ignore" }],
];
const COMPONENTS: Components = { a: MarkdownAnchor, img: MarkdownImage, pre: MarkdownPre };

/** Keep ordinary user prompts in their existing plain-text presentation. */
export const hasRichMarkdown = (text: string) =>
  /(?<!\\)[$](?![\s$])[^$\r\n]+[$](?!\d)|^[ \t]*([$]{2,}|(?:`{3,}|~{3,})(?:mermaid|math)\b)/m.test(text);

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
  const element = Markdown({
    children: text,
    remarkPlugins: REMARK_PLUGINS,
    rehypePlugins: REHYPE_PLUGINS,
    components: COMPONENTS,
  });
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
