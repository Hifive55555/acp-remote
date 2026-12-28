import { Check, ChevronDown, Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  FONT_FAMILY_OPTIONS,
  SYSTEM_FONT_PREFIX,
  fontFamilyLabel,
  normalizeFontFamily,
  systemFontValue,
} from "../lib/appearance";
import { t } from "../lib/i18n";
import { Spinner } from "./ui";

/** System fonts rendered at once; typing narrows the list further. */
const RESULT_LIMIT = 200;

type PickerOption = {
  value: string;
  label: string;
};

/** Searchable font picker: built-in presets plus the operating system's fonts. */
export function FontPicker({
  value,
  fonts,
  loading,
  error,
  onChange,
  disabled = false,
}: {
  /** Stored font value: a preset id or "font:<family>" for a system font. */
  value: string;
  /** Installed system font families reported by the main process. */
  fonts: string[];
  loading: boolean;
  /** Why the system font query failed, if it did. */
  error?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [position, setPosition] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const width = Math.max(220, Math.min(Math.max(rect.width, 260), viewportWidth - 16));
    const left = Math.min(Math.max(8, rect.left), Math.max(8, viewportWidth - width - 8));
    const spaceBelow = viewportHeight - rect.bottom - 8;
    const spaceAbove = rect.top - 8;
    const openUp = spaceBelow < 280 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(180, Math.min(360, openUp ? spaceAbove : spaceBelow));
    const next: CSSProperties = { left, width, maxHeight };
    if (openUp) next.bottom = viewportHeight - rect.top + 4;
    else next.top = rect.bottom + 4;
    setPosition(next);
  }, []);

  useEffect(() => {
    if (!open) return;
    place();
    inputRef.current?.focus({ preventScroll: true });
    menuRef.current
      ?.querySelector(".dropdown-option.selected")
      ?.scrollIntoView({ block: "nearest" });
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

  const systemOptions = useMemo<PickerOption[]>(() => {
    const options = fonts.map((family) => ({ value: systemFontValue(family), label: family }));
    const current = normalizeFontFamily(value);
    if (
      current.startsWith(SYSTEM_FONT_PREFIX) &&
      !options.some((option) => option.value === current)
    ) {
      options.unshift({ value: current, label: fontFamilyLabel(current) });
    }
    return options;
  }, [fonts, value]);

  const normalizedQuery = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(normalizedQuery);
  const presetOptions = FONT_FAMILY_OPTIONS.filter(
    (option) =>
      !normalizedQuery ||
      matches(option.label) ||
      matches(t(option.label)) ||
      matches(option.value),
  ).map<PickerOption>((option) => ({ value: option.value, label: t(option.label) }));
  const filteredSystem = systemOptions.filter(
    (option) => !normalizedQuery || matches(option.label),
  );
  const visibleSystem = filteredSystem.slice(0, RESULT_LIMIT);
  const hiddenSystem = filteredSystem.length - visibleSystem.length;
  const noMatches = presetOptions.length === 0 && filteredSystem.length === 0;

  const choose = (next: string) => {
    onChange(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const optionButtons = () =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>("[data-font-option]") ?? [],
    );

  const moveOptionFocus = (from: number, delta: number) => {
    const buttons = optionButtons();
    if (buttons.length === 0) return;
    const next = Math.max(0, Math.min(buttons.length - 1, from + delta));
    buttons[next]?.focus({ preventScroll: true });
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = optionButtons();
    if (buttons.length === 0) return;
    const index = buttons.findIndex((button) => button === document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveOptionFocus(index < 0 ? -1 : index, 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (index <= 0) inputRef.current?.focus({ preventScroll: true });
      else moveOptionFocus(index, -1);
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons[0]?.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus({ preventScroll: true });
    }
  };

  const renderOption = (option: PickerOption) => {
    const selected = option.value === value;
    return (
      <button
        key={option.value}
        type="button"
        role="option"
        aria-selected={selected}
        data-font-option="true"
        className={`dropdown-option ${selected ? "selected" : ""}`}
        data-tooltip={option.label}
        onClick={() => choose(option.value)}
      >
        <span className="dropdown-option-label">{option.label}</span>
        {selected ? <Check size={12} className="dropdown-option-check" /> : null}
      </button>
    );
  };

  return (
    <div className="dropdown">
      <button
        ref={triggerRef}
        type="button"
        className={`dropdown-trigger select ${open ? "open" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("Interface font")}
        data-tooltip={fontFamilyLabel(value)}
        onClick={() => {
          setQuery("");
          setOpen((current) => !current);
        }}
      >
        <span className="dropdown-value">{fontFamilyLabel(value)}</span>
        <ChevronDown size={13} className="dropdown-chevron" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              className="dropdown-menu font-picker-menu"
              style={position}
            >
              <div className="font-picker-search">
                <Search size={13} />
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("Search system fonts…")}
                  aria-label={t("Search system fonts")}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      optionButtons()[0]?.focus({ preventScroll: true });
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      const first = presetOptions[0] ?? visibleSystem[0];
                      if (first) choose(first.value);
                    }
                  }}
                />
              </div>
              <div
                className="font-picker-list"
                role="listbox"
                aria-label={t("Interface font")}
                onKeyDown={onListKeyDown}
              >
                {presetOptions.length > 0 ? (
                  <>
                    <div className="font-picker-group">{t("Presets")}</div>
                    {presetOptions.map(renderOption)}
                  </>
                ) : null}
                {loading ? (
                  <div className="font-picker-state">
                    <Spinner size={12} />
                    {t("Loading system fonts…")}
                  </div>
                ) : null}
                {!loading && error ? (
                  <div className="font-picker-state">
                    {t("Could not read system fonts; showing presets only.")}
                  </div>
                ) : null}
                {!loading && !error && visibleSystem.length > 0 ? (
                  <>
                    <div className="font-picker-group">
                      {t("System fonts ({count})", { count: systemOptions.length })}
                    </div>
                    {visibleSystem.map(renderOption)}
                    {hiddenSystem > 0 ? (
                      <div className="font-picker-state">
                        {t(
                          hiddenSystem === 1
                            ? "1 more font; type to narrow the list"
                            : "{count} more fonts; type to narrow the list",
                          { count: hiddenSystem },
                        )}
                      </div>
                    ) : null}
                  </>
                ) : null}
                {!loading && !error && fonts.length === 0 ? (
                  <div className="font-picker-state">
                    {t("No system fonts were found; showing presets only.")}
                  </div>
                ) : null}
                {!loading && !error && fonts.length > 0 && noMatches ? (
                  <div className="font-picker-state">{t("No matching fonts")}</div>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
