import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function MarkdownBlock({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (href: string) => void;
}) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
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
                if (onOpenFile && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
                  onOpenFile(href);
                }
              }}
            >
              {children}
            </a>
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
