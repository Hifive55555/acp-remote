import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t, useLocale } from "../lib/i18n";
import { ImagePreview } from "./ImagePreview";

/** The same zoomable lightbox for composer, message and reply images. */
export function ConversationImage({ src, name, className, lazy }: {
  src: string;
  name: string;
  className: string;
  lazy?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        data-tooltip={name}
        aria-haspopup="dialog"
        aria-label={t("Open image: {name}", { name })}
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={name} draggable={false} loading={lazy ? "lazy" : undefined} />
      </button>
      {open && createPortal(
        <ImageLightbox src={src} name={name} onClose={() => setOpen(false)} />,
        document.body,
      )}
    </>
  );
}

function ImageLightbox({ src, name, onClose }: { src: string; name: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    // Handle both real key presses and Android back's synthetic Escape.
    const escape = (event: KeyboardEvent) => {
      if (!element.open || event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      element.close();
    };
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      element.close();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="reply-image-overlay"
      aria-label={t("Image preview")}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="reply-image-panel">
        <div className="reply-image-panel-head">
          <span className="reply-image-panel-title" title={name}>{name}</span>
          <button
            type="button"
            className="icon-btn"
            title={t("Close image preview")}
            aria-label={t("Close image preview")}
            onClick={() => dialog.current?.close()}
          >
            <X size={16} />
          </button>
        </div>
        <div className="reply-image-panel-body">
          <ImagePreview name={name} src={src} />
        </div>
      </div>
    </dialog>
  );
}
