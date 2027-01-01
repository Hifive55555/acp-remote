import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import { t, useLocale } from "../lib/i18n";
import {
  applyTurnPickerWheel,
  filterTurnPickerItems,
  nearestTurnIndex,
  normalizeTurnPickerWheelDelta,
  placeTurnPicker,
  turnPickerBrightness,
  type TurnPickerAnchor,
  type TurnPickerItem,
} from "../lib/turn-picker";

const TURN_PICKER_MARGIN = 12;
const TURN_PICKER_ITEM_HEIGHT = 56;
const TURN_PICKER_SEARCH_HEIGHT = 44;
const TURN_PICKER_BORDER_HEIGHT = 2;
export const TURN_PICKER_CLOSE_MS = 210;

type PickerLayout = {
  left: number;
  top: number;
  width: number;
  height: number;
  originX: number;
  originY: number;
};

function computeLayout(anchor: TurnPickerAnchor): PickerLayout {
  const viewportWidth = typeof window === "undefined" ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 800 : window.innerHeight;
  const maxWidth = Math.max(120, viewportWidth - TURN_PICKER_MARGIN * 2);
  const width = Math.min(
    maxWidth,
    Math.max(260, Math.min(anchor.width, 440)),
  );
  const maxHeight = Math.max(140, viewportHeight - TURN_PICKER_MARGIN * 2);
  const height = Math.min(
    maxHeight,
    Math.max(196, Math.round(viewportHeight * 0.46)),
  );
  const placed = placeTurnPicker({
    anchor,
    width,
    height,
    viewportWidth,
    viewportHeight,
    margin: TURN_PICKER_MARGIN,
  });
  const centerX = (anchor.left + anchor.right) / 2;
  const centerY = (anchor.top + anchor.bottom) / 2;
  return {
    ...placed,
    width,
    height,
    originX: Math.min(1, Math.max(0, (centerX - placed.left) / width)),
    originY: Math.min(1, Math.max(0, (centerY - placed.top) / height)),
  };
}

/**
 * Floating turn navigator opened by right-clicking a user bubble. The source
 * bubble expands into a scrollable wheel of user prompts; the nearest prompt
 * to the center is focused and grows brighter, while neighbouring prompts get
 * smaller and dimmer. Clicking a prompt moves the transcript to that message.
 */
export function TurnPicker({
  items,
  initialMessageId,
  anchor,
  closing,
  onClose,
  onSelect,
}: {
  items: readonly TurnPickerItem[];
  initialMessageId: string;
  anchor: TurnPickerAnchor;
  closing: boolean;
  onClose: () => void;
  onSelect: (messageId: string) => void;
}) {
  useLocale();
  const [layout, setLayout] = useState<PickerLayout>(() => computeLayout(anchor));
  const [entered, setEntered] = useState(false);
  const [query, setQuery] = useState("");
  const visibleItems = useMemo(
    () => filterTurnPickerItems(items, query),
    [items, query],
  );
  const [focusIndex, setFocusIndex] = useState(() => {
    const found = items.findIndex((item) => item.id === initialMessageId);
    return found >= 0 ? found : Math.max(0, items.length - 1);
  });
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const visibleItemsRef = useRef(visibleItems);
  const itemCountRef = useRef(visibleItems.length);
  const scrollFrameRef = useRef<number | null>(null);
  const focusIndexRef = useRef(focusIndex);
  const focusedIdRef = useRef(initialMessageId);
  const lastUnfilteredFocusIdRef = useRef(initialMessageId);
  const queryRef = useRef(query);
  const previousQueryRef = useRef("");
  const wheelAccumulatorRef = useRef(0);
  visibleItemsRef.current = visibleItems;
  itemCountRef.current = visibleItems.length;
  focusIndexRef.current = focusIndex;
  queryRef.current = query;

  useLayoutEffect(() => {
    const visible = visibleItemsRef.current;
    const hadQuery = previousQueryRef.current.trim().length > 0;
    const hasQuery = query.trim().length > 0;
    previousQueryRef.current = query;
    wheelAccumulatorRef.current = 0;
    if (visible.length === 0) {
      focusIndexRef.current = 0;
      setFocusIndex(0);
      return;
    }
    const preferredId =
      hadQuery && !hasQuery
        ? lastUnfilteredFocusIdRef.current
        : focusedIdRef.current;
    let index = visible.findIndex((item) => item.id === preferredId);
    if (index < 0) index = 0;
    const nextId = visible[index].id;
    focusIndexRef.current = index;
    focusedIdRef.current = nextId;
    if (!hasQuery) lastUnfilteredFocusIdRef.current = nextId;
    setFocusIndex(index);
    const list = listRef.current;
    const target = itemRefs.current[index];
    if (list && target) {
      const top =
        target.offsetTop + target.offsetHeight / 2 - list.clientHeight / 2;
      list.scrollTop = Math.max(0, top);
    }
    // Only the initial open should position the list; streamed transcript
    // updates must not reset the user's scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    const update = () => setLayout(computeLayout(anchor));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [anchor]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    if (closing) return;
    const onPointerDown = (event: PointerEvent) => {
      const panel = panelRef.current;
      if (!panel || (event.target instanceof Node && panel.contains(event.target))) {
        return;
      }
      onClose();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [closing, onClose]);

  useEffect(
    () => () => {
      if (scrollFrameRef.current !== null) {
        cancelAnimationFrame(scrollFrameRef.current);
      }
    },
    [],
  );

  const handleScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const list = listRef.current;
      if (!list) return;
      const count = itemCountRef.current;
      const centers: number[] = [];
      for (let index = 0; index < count; index += 1) {
        const element = itemRefs.current[index];
        centers.push(
          element
            ? element.offsetTop + element.offsetHeight / 2
            : Number.POSITIVE_INFINITY,
        );
      }
      const next = nearestTurnIndex(
        centers,
        list.scrollTop + list.clientHeight / 2,
      );
      if (next >= 0) {
        const nextItem = visibleItemsRef.current[next];
        if (nextItem) {
          focusedIdRef.current = nextItem.id;
          if (!queryRef.current.trim()) {
            lastUnfilteredFocusIdRef.current = nextItem.id;
          }
        }
        focusIndexRef.current = next;
        setFocusIndex((previous) => (previous === next ? previous : next));
      }
    });
  }, []);

  const scrollItemIntoCenter = useCallback(
    (index: number, behavior: ScrollBehavior) => {
      const list = listRef.current;
      const target = itemRefs.current[index];
      if (!list || !target) return;
      const top =
        target.offsetTop + target.offsetHeight / 2 - list.clientHeight / 2;
      list.scrollTo({ top: Math.max(0, top), behavior });
    },
    [],
  );

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const onWheel = (event: WheelEvent) => {
      if (closing || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const current = focusIndexRef.current;
      const next = applyTurnPickerWheel({
        index: current,
        accumulator: wheelAccumulatorRef.current,
        delta: normalizeTurnPickerWheelDelta(event.deltaY, event.deltaMode),
        total: itemCountRef.current,
      });
      wheelAccumulatorRef.current = next.accumulator;
      if (next.index === current) return;
      focusIndexRef.current = next.index;
      setFocusIndex(next.index);
      scrollItemIntoCenter(next.index, "smooth");
    };
    panel.addEventListener("wheel", onWheel, { passive: false });
    return () => panel.removeEventListener("wheel", onWheel);
  }, [closing, scrollItemIntoCenter]);

  const handleItemClick = (index: number, id: string) => {
    wheelAccumulatorRef.current = 0;
    focusIndexRef.current = index;
    focusedIdRef.current = id;
    lastUnfilteredFocusIdRef.current = id;
    setFocusIndex(index);
    scrollItemIntoCenter(index, "smooth");
    onSelect(id);
    onClose();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      const visible = visibleItemsRef.current;
      if (!visible.length) return;
      event.preventDefault();
      const index = Math.min(
        Math.max(0, focusIndexRef.current),
        visible.length - 1,
      );
      handleItemClick(index, visible[index].id);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const visible = visibleItemsRef.current;
    if (!visible.length) return;
    event.preventDefault();
    const current = Math.min(
      Math.max(0, focusIndexRef.current),
      visible.length - 1,
    );
    const next = Math.min(
      visible.length - 1,
      Math.max(0, current + (event.key === "ArrowDown" ? 1 : -1)),
    );
    if (next === current) return;
    wheelAccumulatorRef.current = 0;
    focusIndexRef.current = next;
    focusedIdRef.current = visible[next].id;
    setFocusIndex(next);
    scrollItemIntoCenter(next, "smooth");
  };

  const style = {
    left: layout.left,
    top: layout.top,
    width: layout.width,
    height: layout.height,
    "--turn-picker-height": `${layout.height}px`,
    "--turn-picker-list-height": `${Math.max(
      0,
      layout.height - TURN_PICKER_SEARCH_HEIGHT - TURN_PICKER_BORDER_HEIGHT,
    )}px`,
    "--turn-picker-item-height": `${TURN_PICKER_ITEM_HEIGHT}px`,
    "--turn-picker-origin-x": `${layout.originX * 100}%`,
    "--turn-picker-origin-y": `${layout.originY * 100}%`,
  } as CSSProperties;
  const activeFocus = Math.min(
    Math.max(0, focusIndex),
    Math.max(0, visibleItems.length - 1),
  );
  const searching = query.trim().length > 0;

  return createPortal(
    <div
      ref={panelRef}
      className={`turn-picker${entered ? " open" : ""}${closing ? " closing" : ""}`}
      style={style}
      role="dialog"
      aria-label={t("Turn navigation")}
      aria-modal="false"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="turn-picker-search">
        <Search size={14} aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="text"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t("Search turns")}
          aria-label={t("Search turns")}
          autoFocus
          spellCheck={false}
          autoComplete="off"
        />
        {searching ? (
          <>
            <span className="turn-picker-search-count" aria-live="polite">
              {visibleItems.length}/{items.length}
            </span>
            <button
              type="button"
              className="turn-picker-search-clear"
              aria-label={t("Clear search")}
              data-tooltip={t("Clear search")}
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </>
        ) : null}
      </div>
      {visibleItems.length > 0 ? (
        <div
          ref={listRef}
          className="turn-picker-viewport"
          onScroll={handleScroll}
        >
          {visibleItems.map((item, index) => {
            const distance = Math.abs(index - activeFocus);
            const opacity = turnPickerBrightness(distance);
            const focused = index === activeFocus;
            const displayText =
              item.text || (item.attachments > 0 ? t("Attachment") : "");
            return (
              <button
                key={item.id}
                ref={(node) => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                className={`turn-picker-item${focused ? " focused" : ""}`}
                aria-current={focused ? "true" : undefined}
                data-tooltip={displayText || undefined}
                style={{ opacity }}
                onClick={() => handleItemClick(index, item.id)}
              >
                <span className="turn-picker-text">{displayText}</span>
                {item.attachments > 0 ? (
                  <span className="turn-picker-attachment" aria-hidden="true">
                    📎{item.attachments > 1 ? ` ${item.attachments}` : ""}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="turn-picker-empty" role="status">
          {t("No matching turns")}
        </div>
      )}
    </div>,
    document.body,
  );
}
