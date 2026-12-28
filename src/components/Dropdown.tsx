import { Check, ChevronDown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

export type DropdownOption = {
  value: string;
  label: string;
  disabled?: boolean;
};

/**
 * Themed select menu. Native <select> popups are drawn by the OS and do not
 * match the rest of the interface, so every dropdown uses this component.
 * The menu is rendered in a portal, scrolls when long, and can open above or
 * below the trigger depending on the available space.
 */
export function Dropdown({
  value,
  options,
  onChange,
  disabled = false,
  className,
  ariaLabel,
  id,
  placeholder,
  style,
}: {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Extra classes applied to the trigger (e.g. "select" or "composer-select"). */
  className?: string;
  ariaLabel?: string;
  id?: string;
  placeholder?: string;
  style?: CSSProperties;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const currentLabel = selectedIndex >= 0 ? options[selectedIndex].label : placeholder ?? value;

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const width = Math.max(180, Math.min(rect.width, viewportWidth - 16));
    const left = Math.min(Math.max(8, rect.left), Math.max(8, viewportWidth - width - 8));
    const spaceBelow = viewportHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(300, openUp ? spaceAbove : spaceBelow));
    const next: CSSProperties = { left, width, maxHeight };
    if (openUp) next.bottom = viewportHeight - rect.top + 4;
    else next.top = rect.bottom + 4;
    setPosition(next);
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    const selected = optionRefs.current[selectedIndex >= 0 ? selectedIndex : 0];
    selected?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => place();
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, place, selectedIndex]);

  const moveFocus = (from: number, delta: number) => {
    if (options.length === 0) return;
    let next = from;
    for (let step = 0; step < options.length; step++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) break;
    }
    optionRefs.current[next]?.focus({ preventScroll: true });
  };

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = optionRefs.current.findIndex((node) => node === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus(index < 0 ? -1 : index, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(index < 0 ? 0 : index, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(-1, 1);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(0, -1);
    }
  };

  return (
    <div className="dropdown" style={style}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className={`dropdown-trigger ${className ?? ""} ${open ? "open" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        data-tooltip={currentLabel}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="dropdown-value">{currentLabel}</span>
        <ChevronDown size={13} className="dropdown-chevron" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              className="dropdown-menu"
              role="listbox"
              aria-label={ariaLabel}
              style={position}
              onKeyDown={onMenuKeyDown}
            >
              {options.map((option, index) => {
                const selected = option.value === value;
                return (
                  <button
                    key={option.value}
                    ref={(node) => {
                      optionRefs.current[index] = node;
                    }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className={`dropdown-option ${selected ? "selected" : ""}`}
                    disabled={option.disabled}
                    data-tooltip={option.label}
                    onClick={() => choose(option.value)}
                  >
                    <span className="dropdown-option-label">{option.label}</span>
                    {selected ? <Check size={12} className="dropdown-option-check" /> : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
