import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t, useLocale } from "../lib/i18n";
import type { ImageBlock } from "../lib/types";
import { loadAttachmentPreview } from "./UserMessageAttachments";
import { Spinner } from "./ui";
import { ImagePreview } from "./ImagePreview";

type LoadedImage = {
  name: string;
  mimeType: string;
  base64: string;
};

/**
 * An image block in an assistant reply. Stored reply images are read through
 * the message-attachment API; imported histories may carry inline base64.
 * Clicking the thumbnail opens a zoomable lightbox.
 */
export function ReplyImageBlock({
  block,
  api,
  conversationId,
}: {
  block: ImageBlock;
  api: AcpRemoteBridge;
  conversationId: string;
}) {
  useLocale();
  const fallbackName = block.name || t("Image");
  const [image, setImage] = useState<LoadedImage | null>(() =>
    block.data
      ? { name: fallbackName, mimeType: block.mimeType, base64: block.data }
      : null,
  );
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (block.data) {
      setFailed(false);
      setImage({ name: fallbackName, mimeType: block.mimeType, base64: block.data });
      return;
    }
    if (!block.attachmentId) {
      setFailed(true);
      return;
    }
    let alive = true;
    setFailed(false);
    setImage(null);
    void loadAttachmentPreview(api, conversationId, block.attachmentId)
      .then((preview) => {
        if (!alive) return;
        if (preview.kind === "image") {
          setImage({
            name: preview.name || fallbackName,
            mimeType: preview.mimeType,
            base64: preview.base64,
          });
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [api, conversationId, block.attachmentId, block.data, block.mimeType, fallbackName]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  if (failed) {
    return <div className="reply-image-missing">{t("Unable to load image")}</div>;
  }
  if (!image) {
    return (
      <span className="reply-image-button loading" aria-label={t("Loading image…")} role="img">
        <Spinner size={16} />
      </span>
    );
  }

  const src = `data:${image.mimeType};base64,${image.base64}`;
  return (
    <div className="reply-image-block">
      <button
        type="button"
        className="reply-image-button"
        data-tooltip={image.name}
        aria-label={t("Open image: {name}", { name: image.name })}
        onClick={() => setOpen(true)}
      >
        <img src={src} alt={image.name} draggable={false} />
      </button>
      {open
        ? createPortal(
            <div
              className="reply-image-overlay"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) setOpen(false);
              }}
            >
              <div
                className="reply-image-panel"
                role="dialog"
                aria-modal="true"
                aria-label={t("Image preview")}
              >
                <div className="reply-image-panel-head">
                  <span className="reply-image-panel-title" data-tooltip={image.name}>
                    {image.name}
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    data-tooltip={t("Close image preview")}
                    aria-label={t("Close image preview")}
                    onClick={() => setOpen(false)}
                  >
                    <X size={16} />
                  </button>
                </div>
                <div className="reply-image-panel-body">
                  <ImagePreview
                    name={image.name}
                    mimeType={image.mimeType}
                    base64={image.base64}
                  />
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
