import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { t, useLocale } from "../lib/i18n";
import { ImagePreview } from "./ImagePreview";

type GalleryImage = { id: string; src: string; name: string; thumbnail: HTMLButtonElement };
type GalleryContextValue = {
  register: (image: GalleryImage) => () => void;
  open: (id: string) => void;
};

const GalleryContext = createContext<GalleryContextValue | null>(null);

/** Keep all images rendered by one conversation in a single navigable lightbox. */
export function ImageGalleryProvider({ children }: { children: ReactNode }) {
  const [images, setImages] = useState<GalleryImage[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const register = useCallback((image: GalleryImage) => {
    setImages((current) => {
      const index = current.findIndex((item) => item.id === image.id);
      if (index < 0) return [...current, image];
      const next = current.slice();
      next[index] = image;
      return next;
    });
    return () => setImages((current) => current.filter((item) => item.id !== image.id));
  }, []);
  const open = useCallback((id: string) => setOpenId(id), []);
  const gallery = useMemo(() => ({ register, open }), [register, open]);
  // Photos can be registered out of order when attachments or older messages load.
  const ordered = openId === null ? [] : images.filter(({ thumbnail }) => thumbnail.isConnected).sort((a, b) => {
    const position = a.thumbnail.compareDocumentPosition(b.thumbnail);
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  });
  const activeIndex = ordered.findIndex((image) => image.id === openId);
  const active = ordered[activeIndex];

  useEffect(() => {
    if (openId && !active) setOpenId(null);
  }, [active, openId]);

  return (
    <GalleryContext.Provider value={gallery}>
      {children}
      {active ? createPortal(
        <ImageLightbox
          imageId={active.id}
          src={active.src}
          name={active.name}
          index={activeIndex}
          count={ordered.length}
          onPrevious={() => setOpenId(ordered[activeIndex - 1]?.id ?? active.id)}
          onNext={() => setOpenId(ordered[activeIndex + 1]?.id ?? active.id)}
          onClose={() => setOpenId(null)}
        />,
        document.body,
      ) : null}
    </GalleryContext.Provider>
  );
}

/** The same zoomable lightbox for composer, message and reply images. */
export function ConversationImage({ src, name, className, lazy }: {
  src: string;
  name: string;
  className: string;
  lazy?: boolean;
}) {
  useLocale();
  const gallery = useContext(GalleryContext);
  const [open, setOpen] = useState(false);
  const thumbnail = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!gallery || !thumbnail.current) return;
    return gallery.register({ id, src, name, thumbnail: thumbnail.current });
  }, [gallery, id, name, src]);

  return (
    <>
      <button
        ref={thumbnail}
        type="button"
        className={className}
        data-tooltip={name}
        aria-haspopup="dialog"
        aria-label={t("Open image: {name}", { name })}
        onClick={() => gallery ? gallery.open(id) : setOpen(true)}
      >
        <img src={src} alt={name} draggable={false} loading={lazy ? "lazy" : undefined} />
      </button>
      {!gallery && open ? createPortal(
        <ImageLightbox imageId={id} src={src} name={name} index={0} count={1} onPrevious={() => {}} onNext={() => {}} onClose={() => setOpen(false)} />,
        document.body,
      ) : null}
    </>
  );
}

function ImageLightbox({
  imageId,
  src,
  name,
  index,
  count,
  onPrevious,
  onNext,
  onClose,
}: {
  imageId: string;
  src: string;
  name: string;
  index: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const hasPrevious = index > 0;
  const hasNext = index + 1 < count;

  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    const element = dialog.current;
    if (!element?.open) return;
    const focusedDialog = document.activeElement?.closest("dialog[open]");
    if (focusedDialog && focusedDialog !== element) return;
    const action = event.key === "Escape" ? onClose
      : event.key === "ArrowLeft" && hasPrevious ? onPrevious
      : event.key === "ArrowRight" && hasNext ? onNext
      : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  });

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    // Android back also dispatches Escape. Keep this listener and the native
    // dialog open while the active image or the gallery contents change.
    const keyboard = (event: KeyboardEvent) => handleKey(event);
    window.addEventListener("keydown", keyboard, true);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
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
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="reply-image-panel">
        <div className="reply-image-panel-head">
          <span className="reply-image-panel-title" title={name}>{name}</span>
          {count > 1 ? <span className="reply-image-panel-count">{index + 1}/{count}</span> : null}
          <button
            type="button"
            className="icon-btn"
            title={t("Close image preview")}
            aria-label={t("Close image preview")}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
        <div className="reply-image-panel-body">
          {count > 1 ? (
            <button type="button" className="reply-image-nav previous" disabled={!hasPrevious} aria-label={t("Previous image")} onClick={onPrevious}>
              <ChevronLeft size={22} />
            </button>
          ) : null}
          <ImagePreview key={imageId} name={name} src={src} gestures />
          {count > 1 ? (
            <button type="button" className="reply-image-nav next" disabled={!hasNext} aria-label={t("Next image")} onClick={onNext}>
              <ChevronRight size={22} />
            </button>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
