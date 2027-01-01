import { Check, ChevronDown, Loader2, RefreshCw, Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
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
  group?: { id: string; name: string };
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
  searchLabel,
  emptyLabel,
  searchAction,
  invalid = false,
  describedBy,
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
  /** Label and placeholder for an optional search field. */
  searchLabel?: string;
  emptyLabel?: string;
  /** Optional action button shown at the end of the search row. */
  searchAction?: {
    label: string;
    tooltip?: string;
    busy?: boolean;
    disabled?: boolean;
    onClick: () => void;
  };
  /** Mark the trigger invalid for assistive technology. */
  invalid?: boolean;
  /** id of the error/hint element describing the trigger. */
  describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<CSSProperties>({});
  const listId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const currentLabel = selectedIndex >= 0 ? options[selectedIndex].label : placeholder ?? value;

  const groups = useMemo(() => {
    if (!open) return [];
    const tokens = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    const byId = new Map<string | null, { name?: string; options: DropdownOption[] }>();
    for (const option of options) {
      const { group } = option;
      const terms = [option.label, option.value, group?.name, group?.id].join(" ").toLocaleLowerCase();
      if (!tokens.every((token) => terms.includes(token))) continue;
      const key = group?.id ?? null;
      let bucket = byId.get(key);
      if (!bucket) {
        bucket = { name: group?.name, options: [] };
        byId.set(key, bucket);
      }
      bucket.options.push(option);
    }
    return [...byId];
  }, [open, options, query]);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const width = Math.min(Math.max(searchLabel ? 270 : 180, rect.width), viewportWidth - 16);
    const left = Math.min(Math.max(8, rect.left), Math.max(8, viewportWidth - width - 8));
    const spaceBelow = viewportHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(40, Math.min(searchLabel ? 360 : 300, openUp ? spaceAbove : spaceBelow));
    const next: CSSProperties = { left, width, maxHeight };
    if (openUp) next.bottom = viewportHeight - rect.top + 4;
    else next.top = rect.bottom + 4;
    setPosition(next);
  }, [searchLabel]);

  useEffect(() => {
    if (!open) return;
    place();
    const selected = menuRef.current?.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]');
    const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="option"]:enabled');
    (searchRef.current ?? selected ?? first)?.focus({ preventScroll: true });
    selected?.scrollIntoView({ block: "nearest" });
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
  }, [open, place]);

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const openMenu = () => {
    if (disabled || open) return;
    setQuery("");
    setOpen(true);
  };

  const toggleMenu = () => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      return;
    }
    openMenu();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled') ?? []);
    if (!buttons.length) return;
    const index = buttons.findIndex((node) => node === document.activeElement);
    const searching = document.activeElement === searchRef.current;
    const focusOption = (next: number) => {
      const target = buttons[next];
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    };
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusOption((index + 1) % buttons.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (index === 0 && searchRef.current) searchRef.current.focus();
      else focusOption(index <= 0 ? buttons.length - 1 : index - 1);
    } else if (event.key === "Home" && !searching) {
      event.preventDefault();
      focusOption(0);
    } else if (event.key === "End" && !searching) {
      event.preventDefault();
      focusOption(buttons.length - 1);
    } else if (event.key === "Enter" && searching) {
      event.preventDefault();
      buttons[0].click();
    }
  };

  const renderOption = (option: DropdownOption) => {
    const selected = option.value === value;
    return (
      <button
        key={option.value}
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
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        data-tooltip={currentLabel}
        onClick={toggleMenu}
        onKeyDown={(event) => {
          if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !open) {
            event.preventDefault();
            openMenu();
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
              className={`dropdown-menu ${searchLabel ? "dropdown-searchable" : ""}`}
              style={position}
              onKeyDown={onMenuKeyDown}
            >
              {searchLabel ? (
                <div className="dropdown-search">
                  <Search size={13} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={searchLabel}
                    aria-label={searchLabel}
                  />
                  {searchAction ? (
                    <button
                      type="button"
                      className="icon-btn dropdown-search-action"
                      aria-label={searchAction.label}
                      data-tooltip={searchAction.tooltip ?? searchAction.label}
                      disabled={searchAction.disabled || searchAction.busy}
                      onClick={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        searchAction.onClick();
                      }}
                    >
                      {searchAction.busy ? (
                        <Loader2 size={13} className="spin" />
                      ) : (
                        <RefreshCw size={13} />
                      )}
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div
                id={listId}
                className={searchLabel ? "dropdown-search-list" : "dropdown-list"}
                role="listbox"
                aria-label={ariaLabel}
              >
                {groups.map(([id, group]) =>
                  id === null ? group.options.map(renderOption) : (
                    <div key={id} role="group" aria-label={group.name}>
                      <div className="dropdown-group-heading" aria-hidden="true">{group.name}</div>
                      {group.options.map(renderOption)}
                    </div>
                  )
                )}
              </div>
              {groups.length === 0 && emptyLabel ? (
                <div className="dropdown-empty" role="status">{emptyLabel}</div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
