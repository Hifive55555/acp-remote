import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { t, useLocale } from "../lib/i18n";
import { ImagePreview } from "./ImagePreview";

type GalleryImage = { id: string; src: string; name: string };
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
      if (current[index].src === image.src && current[index].name === image.name) return current;
      const next = current.slice();
      next[index] = image;
      return next;
    });
    return () => setImages((current) => current.filter((item) => item.id !== image.id));
  }, []);
  const open = useCallback((id: string) => setOpenId(id), []);
  const activeIndex = openId ? images.findIndex((image) => image.id === openId) : -1;
  const active = activeIndex >= 0 ? images[activeIndex] : null;

  useEffect(() => {
    if (openId && !active) setOpenId(null);
  }, [active, openId]);

  return (
    <GalleryContext.Provider value={{ register, open }}>
      {children}
      {active ? createPortal(
        <ImageLightbox
          key={active.id}
          src={active.src}
          name={active.name}
          index={activeIndex}
          count={images.length}
          onPrevious={() => setOpenId(images[activeIndex - 1]?.id ?? active.id)}
          onNext={() => setOpenId(images[activeIndex + 1]?.id ?? active.id)}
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
  const idRef = useRef<string>(`${Math.random().toString(36).slice(2)}-${name}`);
  const id = idRef.current;

  useEffect(() => {
    if (!gallery) return;
    return gallery.register({ id, src, name });
  }, [gallery, id, name, src]);

  return (
    <>
      <button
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
        <ImageLightbox src={src} name={name} index={0} count={1} onPrevious={() => {}} onNext={() => {}} onClose={() => setOpen(false)} />,
        document.body,
      ) : null}
    </>
  );
}

function ImageLightbox({
  src,
  name,
  index,
  count,
  onPrevious,
  onNext,
  onClose,
}: {
  src: string;
  name: string;
  index: number;
  count: number;
  onPrevious: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const suppressClose = useRef(false);
  const hasPrevious = index > 0;
  const hasNext = index + 1 < count;

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    // Handle both real key presses and Android back's synthetic Escape.
    const keyboard = (event: KeyboardEvent) => {
      if (!element.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        element.close();
      } else if (event.key === "ArrowLeft" && hasPrevious) {
        event.preventDefault();
        onPrevious();
      } else if (event.key === "ArrowRight" && hasNext) {
        event.preventDefault();
        onNext();
      }
    };
    window.addEventListener("keydown", keyboard, true);
    return () => {
      window.removeEventListener("keydown", keyboard, true);
      if (element.open) {
        suppressClose.current = true;
        element.close();
      }
    };
  }, [hasNext, hasPrevious, onNext, onPrevious]);

  return (
    <dialog
      ref={dialog}
      className="reply-image-overlay"
      aria-label={t("Image preview")}
      onClose={(event) => {
        if (!event.currentTarget.open && !suppressClose.current) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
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
            onClick={() => dialog.current?.close()}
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
          <ImagePreview name={name} src={src} />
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
