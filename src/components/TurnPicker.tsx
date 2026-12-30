import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { t, useLocale } from "../lib/i18n";
import {
  nearestTurnIndex,
  placeTurnPicker,
  stepTurnIndex,
  turnPickerBrightness,
  type TurnPickerAnchor,
  type TurnPickerItem,
} from "../lib/turn-picker";

const TURN_PICKER_MARGIN = 12;
const TURN_PICKER_ITEM_HEIGHT = 56;
const TURN_PICKER_WHEEL_GESTURE_MS = 140;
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
  const [focusIndex, setFocusIndex] = useState(() => {
    const found = items.findIndex((item) => item.id === initialMessageId);
    return found >= 0 ? found : Math.max(0, items.length - 1);
  });
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const itemCountRef = useRef(items.length);
  const scrollFrameRef = useRef<number | null>(null);
  const focusIndexRef = useRef(focusIndex);
  itemCountRef.current = items.length;
  focusIndexRef.current = focusIndex;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const found = items.findIndex((item) => item.id === initialMessageId);
    const index = found >= 0 ? found : Math.max(0, items.length - 1);
    const target = itemRefs.current[index];
    if (target) {
      const top =
        target.offsetTop + target.offsetHeight / 2 - list.clientHeight / 2;
      list.scrollTop = Math.max(0, top);
    }
    setFocusIndex(index);
    focusIndexRef.current = index;
    // Only the initial open should position the list; streamed transcript
    // updates must not reset the user's scroll position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  const stepFocus = useCallback(
    (direction: number) => {
      const current = focusIndexRef.current;
      const next = stepTurnIndex(
        current,
        direction,
        itemCountRef.current,
      );
      if (next === current) return;
      focusIndexRef.current = next;
      setFocusIndex(next);
      scrollItemIntoCenter(next, "smooth");
    },
    [scrollItemIntoCenter],
  );

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let gestureActive = false;
    let resetTimer: number | null = null;
    const releaseGesture = () => {
      gestureActive = false;
      resetTimer = null;
    };
    const holdGesture = () => {
      if (resetTimer !== null) window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(releaseGesture, TURN_PICKER_WHEEL_GESTURE_MS);
    };
    const onWheel = (event: WheelEvent) => {
      if (closing || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (gestureActive) {
        holdGesture();
        return;
      }
      gestureActive = true;
      stepFocus(event.deltaY);
      holdGesture();
    };
    list.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      list.removeEventListener("wheel", onWheel);
      if (resetTimer !== null) window.clearTimeout(resetTimer);
    };
  }, [closing, stepFocus]);

  const handleItemClick = (index: number, id: string) => {
    focusIndexRef.current = index;
    setFocusIndex(index);
    scrollItemIntoCenter(index, "smooth");
    onSelect(id);
  };

  const style = {
    left: layout.left,
    top: layout.top,
    width: layout.width,
    height: layout.height,
    "--turn-picker-height": `${layout.height}px`,
    "--turn-picker-item-height": `${TURN_PICKER_ITEM_HEIGHT}px`,
    "--turn-picker-origin-x": `${layout.originX * 100}%`,
    "--turn-picker-origin-y": `${layout.originY * 100}%`,
  } as CSSProperties;
  const activeFocus = Math.min(
    Math.max(0, focusIndex),
    Math.max(0, items.length - 1),
  );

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
      <div
        ref={listRef}
        className="turn-picker-viewport"
        onScroll={handleScroll}
      >
        {items.map((item, index) => {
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
              title={item.text || undefined}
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
    </div>,
    document.body,
  );
}
