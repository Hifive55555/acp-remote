import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Spinner } from "./ui";
import { t } from "../lib/i18n";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function PdfPreview({ base64 }: { base64: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    const task = pdfjsLib.getDocument({ data: decodeBase64(base64) });
    setLoading(true);
    setError(null);
    setDoc(null);
    setNumPages(0);
    setPageNumber(1);
    setZoom(1);
    task.promise
      .then((loaded) => {
        if (cancelled) {
          void loaded.destroy();
          return;
        }
        setDoc(loaded);
        setNumPages(loaded.numPages);
      })
      .catch((loadError) => {
        if (!cancelled) setError(errorText(loadError) || t("Unable to parse PDF file"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [base64]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => setContainerWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [doc]);

  useEffect(() => {
    if (!doc || !canvasRef.current || containerWidth <= 0) return;
    let cancelled = false;
    let renderTask: { promise: Promise<void>; cancel: () => void } | null = null;
    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = Math.max(0.2, (containerWidth - 28) / baseViewport.width);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: fitScale * zoom * dpr });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        renderTask = page.render({ canvas, viewport });
        await renderTask.promise;
      } catch (renderError) {
        if (!cancelled && (renderError as { name?: string })?.name !== "RenderingCancelledException") {
          setError(errorText(renderError) || t("Failed to render PDF page"));
        }
      }
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, zoom, containerWidth]);

  const zoomLabel = useMemo(() => `${Math.round(zoom * 100)}%`, [zoom]);

  if (loading) {
    return (
      <div className="preview-pdf-state">
        <Spinner size={18} />
        {t("Loading PDF…")}
      </div>
    );
  }
  if (error || !doc) {
    return (
      <div className="preview-pdf-state preview-pdf-error" role="alert">
        {error || t("Unable to load PDF file")}
      </div>
    );
  }

  return (
    <div className="pdf-preview">
      <div className="pdf-toolbar">
        <div className="pdf-page-nav">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setPageNumber((page) => Math.max(1, page - 1))}
            disabled={pageNumber <= 1}
            aria-label={t("Previous page")}
            data-tooltip={t("Previous page")}
          >
            <ChevronLeft size={15} />
          </button>
          <span className="pdf-page-count">
            {pageNumber} / {numPages}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setPageNumber((page) => Math.min(numPages, page + 1))}
            disabled={pageNumber >= numPages}
            aria-label={t("Next page")}
            data-tooltip={t("Next page")}
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="pdf-zoom">
          <button
            type="button"
            className="icon-btn"
            onClick={() => setZoom((value) => Math.max(0.5, Number((value - 0.2).toFixed(2))))}
            disabled={zoom <= 0.5}
            aria-label={t("Zoom out")}
            data-tooltip={t("Zoom out")}
          >
            <ZoomOut size={15} />
          </button>
          <span className="pdf-zoom-label">{zoomLabel}</span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setZoom((value) => Math.min(3, Number((value + 0.2).toFixed(2))))}
            disabled={zoom >= 3}
            aria-label={t("Zoom in")}
            data-tooltip={t("Zoom in")}
          >
            <ZoomIn size={15} />
          </button>
        </div>
      </div>
      <div className="pdf-canvas-scroll" ref={scrollRef}>
        <canvas ref={canvasRef} className="pdf-canvas" />
      </div>
    </div>
  );
}
