import { useEffect, useState } from "react";
import { t, useLocale } from "../lib/i18n";

type DiagramImage = { url: string; width: number; height: number };

/** Invalid, unsupported and partially streamed diagrams remain readable as code. */
export function MermaidDiagram({ source }: { source: string }) {
  useLocale();
  const [diagram, setDiagram] = useState<(DiagramImage & { source: string; dark: boolean }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.classList.contains("dark"));

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.classList.contains("dark"));
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setFailed(false);
    // Wait briefly for streamed chunks before running a fresh layout.
    const timer = window.setTimeout(() => {
      void import("../lib/flowchart")
        .then(({ renderFlowchart }) => (active ? renderFlowchart(source, dark) : null))
        .then((result) => {
          if (!active || !result) return;
          const { svg, width, height } = result;
          // An SVG rendered as an image is inert. Do not inject diagram markup
          // into the application document or bind Mermaid click callbacks.
          url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
          setDiagram({ source, dark, url, width, height });
        })
        .catch(() => {
          if (active) setFailed(true);
        });
    }, 160);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, dark]);

  if (diagram?.source === source && diagram.dark === dark) {
    return (
      <figure className="markdown-flowchart">
        <img src={diagram.url} alt={t("Mermaid flowchart")} width={diagram.width} height={diagram.height} />
      </figure>
    );
  }
  return (
    <div className="markdown-flowchart-source">
      {failed && <small>{t("Unable to render this flowchart")}</small>}
      <pre><code className="language-mermaid">{source}</code></pre>
    </div>
  );
}
