// Keyboard shortcut definitions, normalization, matching, conflict checks and
// persistence. This module is deliberately free of React and DOM imports so
// the rules can be tested directly with node:test.

export const SHORTCUT_STORAGE_KEY = "acp-remote-shortcuts-v1";

export type ShortcutPlatform = "linux" | "win32" | "darwin" | string;

export type ShortcutGroup = "conversation" | "view" | "settings" | "help";

export type ShortcutDefinition = {
  id: string;
  group: ShortcutGroup;
  /** English source string; callers pass it through t(). */
  label: string;
  /** English source string; callers pass it through t(). */
  description: string;
  defaultBinding: string | null;
  /** Whether the action may run while focus is inside a text field. */
  allowInEditable?: boolean;
};

export type ShortcutOverrides = Record<string, string | null>;

export type ParsedCombo = {
  mod: boolean;
  alt: boolean;
  shift: boolean;
  key: string;
};

export type KeyboardEventLike = {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  altGraph?: boolean;
  getModifierState?: (key: string) => boolean;
};

export type ResolvedShortcut = {
  action: ShortcutDefinition;
  binding: string | null;
  defaultBinding: string | null;
  customized: boolean;
  display: string;
  conflicted: boolean;
};

export type ShortcutConflict = {
  binding: string;
  actionIds: string[];
};

export type ResolvedShortcuts = {
  list: ResolvedShortcut[];
  byId: Record<string, ResolvedShortcut>;
  /** Unique effective binding -> action id. Conflicting bindings are omitted. */
  byBinding: Record<string, string>;
  conflicts: ShortcutConflict[];
};

export type ShortcutValidationError = {
  ok: false;
  reason: "invalid" | "modifier-required" | "reserved" | "conflict";
  conflictActionId?: string;
};

export type ShortcutValidationResult = { ok: true } | ShortcutValidationError;

export type ShortcutStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const SHORTCUT_GROUPS: readonly { id: ShortcutGroup; label: string }[] = [
  { id: "conversation", label: "Conversation" },
  { id: "view", label: "View" },
  { id: "settings", label: "Settings" },
  { id: "help", label: "Help" },
];

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    id: "conversation.new",
    group: "conversation",
    label: "New conversation",
    description: "Start a new conversation",
    defaultBinding: "Mod+N",
  },
  {
    id: "conversation.search",
    group: "conversation",
    label: "Search conversations",
    description: "Find a conversation in the sidebar",
    defaultBinding: "Mod+K",
  },
  {
    id: "conversation.stop",
    group: "conversation",
    label: "Stop current turn",
    description: "Stop the current reply",
    defaultBinding: "Mod+.",
  },
  {
    id: "conversation.focusComposer",
    group: "conversation",
    label: "Focus message input",
    description: "Focus the message input",
    defaultBinding: "Mod+L",
  },
  {
    id: "view.toggleSidebar",
    group: "view",
    label: "Toggle sidebar",
    description: "Show or hide the sidebar",
    defaultBinding: "Mod+B",
  },
  {
    id: "view.togglePreview",
    group: "view",
    label: "Toggle file preview",
    description: "Show or hide the file preview",
    defaultBinding: "Mod+Shift+B",
  },
  {
    id: "theme.toggle",
    group: "view",
    label: "Toggle light/dark mode",
    description: "Switch between light and dark mode",
    defaultBinding: null,
  },
  {
    id: "settings.open",
    group: "settings",
    label: "Open settings",
    description: "Open ACP Remote settings",
    defaultBinding: "Mod+,",
  },
  {
    id: "shortcuts.open",
    group: "help",
    label: "Keyboard shortcuts",
    description: "Open this keyboard shortcuts settings page",
    defaultBinding: "Mod+/",
  },
];

/** Punctuation keys represented by the physical KeyboardEvent.code values. */
const CODE_TO_KEY: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "Space",
};

for (let index = 0; index < 26; index += 1) {
  const letter = String.fromCharCode(65 + index);
  CODE_TO_KEY[`Key${letter}`] = letter;
}
for (let digit = 0; digit <= 9; digit += 1) {
  CODE_TO_KEY[`Digit${digit}`] = String(digit);
  CODE_TO_KEY[`Numpad${digit}`] = `Numpad${digit}`;
}
for (let index = 1; index <= 12; index += 1) {
  CODE_TO_KEY[`F${index}`] = `F${index}`;
}
Object.assign(CODE_TO_KEY, {
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Escape: "Escape",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  NumpadAdd: "NumpadAdd",
  NumpadSubtract: "NumpadSubtract",
  NumpadMultiply: "NumpadMultiply",
  NumpadDivide: "NumpadDivide",
  NumpadDecimal: "NumpadDecimal",
});

const SPECIAL_KEYS: string[] = [
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadMultiply",
  "NumpadDivide",
  "NumpadDecimal",
  "PrintScreen",
  "ScrollLock",
  "Pause",
];

for (let digit = 0; digit <= 9; digit += 1) {
  SPECIAL_KEYS.push(`Numpad${digit}`);
}
for (let index = 1; index <= 12; index += 1) {
  SPECIAL_KEYS.push(`F${index}`);
}

const SPECIAL_KEY_BY_LOWER = new Map<string, string>();
for (const key of SPECIAL_KEYS) SPECIAL_KEY_BY_LOWER.set(key.toLowerCase(), key);
for (const [alias, key] of [
  ["esc", "Escape"],
  ["del", "Delete"],
  ["spacebar", "Space"],
  ["return", "Enter"],
  ["up", "ArrowUp"],
  ["down", "ArrowDown"],
  ["left", "ArrowLeft"],
  ["right", "ArrowRight"],
] as const) {
  SPECIAL_KEY_BY_LOWER.set(alias, key);
}

const PUNCTUATION_KEYS = new Set([",", ".", "/", ";", "'", "[", "]", "\\", "-", "=", "`"]);

const MODIFIER_KEY_NAMES = new Set([
  "Shift",
  "Control",
  "Meta",
  "Alt",
  "AltGraph",
  "CapsLock",
  "Fn",
  "OS",
  "Dead",
  "Process",
  "Unidentified",
]);

const MODIFIER_CODE_RE = /^(?:Shift|Control|Alt|Meta|OS|CapsLock|Fn|AltGraph)(?:Left|Right)?$/;

/**
 * True for keydown events that only press or release a modifier (Ctrl, Alt,
 * Shift, Meta, …). Recorders use this to keep waiting instead of treating the
 * modifier as an invalid chord.
 */
export function isModifierOnlyKey(event: KeyboardEventLike | null | undefined): boolean {
  if (!event) return false;
  const key = typeof event.key === "string" ? event.key : "";
  if (key && MODIFIER_KEY_NAMES.has(key)) return true;
  const code = typeof event.code === "string" ? event.code : "";
  return Boolean(code && MODIFIER_CODE_RE.test(code));
}

export function isMacPlatform(platform: ShortcutPlatform | null | undefined): boolean {
  const value = String(platform || "").toLowerCase();
  return value === "darwin" || value === "macos" || value === "mac";
}

function normalizeKeyToken(raw: string): string | null {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (value.length === 1) {
    const upper = value.toUpperCase();
    if (/[A-Z]/.test(upper) || /[0-9]/.test(upper)) return upper;
    if (PUNCTUATION_KEYS.has(value)) return value;
    return null;
  }
  return SPECIAL_KEY_BY_LOWER.get(value.toLowerCase()) ?? null;
}

function keyFromEvent(event: KeyboardEventLike): string | null {
  const code = typeof event.code === "string" ? event.code : "";
  if (code && Object.prototype.hasOwnProperty.call(CODE_TO_KEY, code)) {
    return CODE_TO_KEY[code];
  }
  const key = typeof event.key === "string" ? event.key : "";
  if (!key || MODIFIER_KEY_NAMES.has(key)) return null;
  if (key === " " || key === "Spacebar") return "Space";
  if (key === "+") return "=";
  if (key === "_") return "-";
  return normalizeKeyToken(key);
}

export function parseCombo(binding: string): ParsedCombo | null {
  if (typeof binding !== "string") return null;
  const value = binding.trim();
  if (!value) return null;
  const tokens = value.split("+");
  if (tokens.some((token) => token.trim() === "")) return null;
  let mod = false;
  let alt = false;
  let shift = false;
  const keyToken = tokens[tokens.length - 1].trim();
  const key = normalizeKeyToken(keyToken);
  if (!key) return null;
  for (const token of tokens.slice(0, -1)) {
    const name = token.trim().toLowerCase();
    if (name === "mod" || name === "ctrl" || name === "control" || name === "meta" || name === "cmd" || name === "command") {
      mod = true;
    } else if (name === "alt" || name === "option" || name === "opt") {
      alt = true;
    } else if (name === "shift") {
      shift = true;
    } else {
      return null;
    }
  }
  return { mod, alt, shift, key };
}

export function comboToString(combo: ParsedCombo): string {
  const parts: string[] = [];
  if (combo.mod) parts.push("Mod");
  if (combo.alt) parts.push("Alt");
  if (combo.shift) parts.push("Shift");
  parts.push(combo.key);
  return parts.join("+");
}

/** Canonical binding string, or null when the input cannot be parsed. */
export function canonicalBinding(binding: string): string | null {
  const parsed = parseCombo(binding);
  return parsed ? comboToString(parsed) : null;
}

function displayKey(key: string): string {
  switch (key) {
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    case "Escape":
      return "Esc";
    case "NumpadAdd":
      return "Num +";
    case "NumpadSubtract":
      return "Num -";
    case "NumpadMultiply":
      return "Num *";
    case "NumpadDivide":
      return "Num /";
    case "NumpadDecimal":
      return "Num .";
    default:
      if (key.startsWith("Numpad") && key.length === 7) return `Num ${key.slice(6)}`;
      return key;
  }
}

export function formatCombo(binding: string, platform: ShortcutPlatform = "linux"): string {
  const parsed = parseCombo(binding);
  if (!parsed) return binding;
  const mac = isMacPlatform(platform);
  const parts: string[] = [];
  if (parsed.mod) parts.push(mac ? "⌘" : "Ctrl");
  if (parsed.alt) parts.push(mac ? "⌥" : "Alt");
  if (parsed.shift) parts.push(mac ? "⇧" : "Shift");
  parts.push(displayKey(parsed.key));
  return parts.join("+");
}

/** Normalize a keyboard event into the canonical binding string. */
export function comboFromEvent(
  event: KeyboardEventLike,
  platform: ShortcutPlatform = "linux",
): string | null {
  if (!event) return null;
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.altGraph || event.getModifierState?.("AltGraph")) return null;
  const key = keyFromEvent(event);
  if (!key) return null;
  const mod = isMacPlatform(platform) ? Boolean(event.metaKey) : Boolean(event.ctrlKey);
  return comboToString({
    mod,
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    key,
  });
}

export function isModifierShortcut(binding: string): boolean {
  const parsed = parseCombo(binding);
  return Boolean(parsed && (parsed.mod || parsed.alt));
}

const ZOOM_KEYS = new Set(["=", "+", "-", "_", "0", "NumpadAdd", "NumpadSubtract", "Numpad0"]);

const RESERVED_EXACT = new Set([
  // Text editing
  "Mod+C",
  "Mod+V",
  "Mod+X",
  "Mod+A",
  "Mod+Z",
  "Mod+Y",
  "Mod+Shift+Z",
  // Window / system
  "Mod+Q",
  "Mod+W",
  "Mod+Shift+W",
  "Alt+F4",
  "Alt+Tab",
  "Alt+Space",
  // Electron/Chromium defaults
  "Mod+R",
  "Mod+Shift+R",
  "Mod+P",
  "Mod+Shift+I",
  "Mod+Shift+J",
  "Mod+Shift+C",
  "F5",
  "F11",
  "F12",
]);

export function isReservedBinding(binding: string): boolean {
  const parsed = parseCombo(binding);
  if (!parsed) return true;
  if (parsed.mod && ZOOM_KEYS.has(parsed.key)) return true;
  return RESERVED_EXACT.has(comboToString(parsed));
}

/** A binding can be assigned when it parses, has a Ctrl/Alt modifier and is not reserved. */
export function isBindableBinding(binding: string): boolean {
  const parsed = parseCombo(binding);
  if (!parsed) return false;
  if (!parsed.mod && !parsed.alt) return false;
  return !isReservedBinding(comboToString(parsed));
}

function defaultStorage(): ShortcutStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Read persisted overrides. Malformed JSON, unknown actions and invalid
 * bindings are ignored so a bad localStorage entry never breaks startup.
 */
export function loadShortcutOverrides(
  storage: ShortcutStorage | null = defaultStorage(),
  definitions: readonly ShortcutDefinition[] = SHORTCUT_DEFINITIONS,
): ShortcutOverrides {
  if (!storage) return {};
  let raw: string | null = null;
  try {
    raw = storage.getItem(SHORTCUT_STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const record = parsed as { version?: unknown; overrides?: unknown };
  if (record.version !== 1 || !record.overrides || typeof record.overrides !== "object" || Array.isArray(record.overrides)) {
    return {};
  }
  const known = new Set(definitions.map((definition) => definition.id));
  const overrides: ShortcutOverrides = {};
  for (const [actionId, value] of Object.entries(record.overrides as Record<string, unknown>)) {
    if (!known.has(actionId)) continue;
    if (value === null) {
      overrides[actionId] = null;
      continue;
    }
    if (typeof value !== "string") continue;
    const canonical = canonicalBinding(value);
    if (canonical && isBindableBinding(canonical)) overrides[actionId] = canonical;
  }
  return overrides;
}

export function saveShortcutOverrides(
  overrides: ShortcutOverrides,
  storage: ShortcutStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  const cleaned: ShortcutOverrides = {};
  for (const [actionId, value] of Object.entries(overrides)) {
    if (value === null) {
      cleaned[actionId] = null;
      continue;
    }
    if (typeof value !== "string") continue;
    const canonical = canonicalBinding(value);
    if (canonical) cleaned[actionId] = canonical;
  }
  try {
    if (Object.keys(cleaned).length === 0) {
      storage.removeItem(SHORTCUT_STORAGE_KEY);
    } else {
      storage.setItem(
        SHORTCUT_STORAGE_KEY,
        JSON.stringify({ version: 1, overrides: cleaned }),
      );
    }
  } catch {
    /* storage can be unavailable or full; in-memory bindings still work */
  }
}

export function resolveBindings(
  definitions: readonly ShortcutDefinition[],
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform = "linux",
): ResolvedShortcuts {
  const list: ResolvedShortcut[] = [];
  const byId: Record<string, ResolvedShortcut> = {};
  const owners = new Map<string, string[]>();
  for (const action of definitions) {
    const defaultBinding =
      action.defaultBinding === null
        ? null
        : canonicalBinding(action.defaultBinding);
    let binding = defaultBinding;
    let customized = false;
    if (Object.prototype.hasOwnProperty.call(overrides, action.id)) {
      const override = overrides[action.id];
      if (override === null) {
        binding = null;
        customized = defaultBinding !== null;
      } else if (typeof override === "string") {
        const canonical = canonicalBinding(override);
        if (canonical && isBindableBinding(canonical)) {
          binding = canonical;
          customized = canonical !== defaultBinding;
        }
      }
    }
    const resolved: ResolvedShortcut = {
      action,
      binding,
      defaultBinding,
      customized,
      display: binding ? formatCombo(binding, platform) : "",
      conflicted: false,
    };
    list.push(resolved);
    byId[action.id] = resolved;
    if (binding) {
      const ids = owners.get(binding);
      if (ids) ids.push(action.id);
      else owners.set(binding, [action.id]);
    }
  }
  const conflicts: ShortcutConflict[] = [];
  const byBinding: Record<string, string> = {};
  for (const [binding, actionIds] of owners) {
    if (actionIds.length > 1) {
      conflicts.push({ binding, actionIds });
      for (const actionId of actionIds) {
        if (byId[actionId]) byId[actionId].conflicted = true;
      }
    } else {
      byBinding[binding] = actionIds[0];
    }
  }
  return { list, byId, byBinding, conflicts };
}

export function validateRecordedBinding(
  binding: string,
  actionId: string,
  resolved: ResolvedShortcuts,
): ShortcutValidationResult {
  const parsed = parseCombo(binding);
  if (!parsed) return { ok: false, reason: "invalid" };
  const canonical = comboToString(parsed);
  if (!parsed.mod && !parsed.alt) return { ok: false, reason: "modifier-required" };
  if (isReservedBinding(canonical)) return { ok: false, reason: "reserved" };
  for (const item of resolved.list) {
    if (item.action.id === actionId) continue;
    if (item.binding === canonical) {
      return { ok: false, reason: "conflict", conflictActionId: item.action.id };
    }
  }
  return { ok: true };
}

/** Set or clear an override; bindings equal to the default are removed from overrides. */
export function setShortcutOverride(
  definitions: readonly ShortcutDefinition[],
  overrides: ShortcutOverrides,
  actionId: string,
  binding: string | null,
): ShortcutOverrides {
  const definition = definitions.find((item) => item.id === actionId);
  if (!definition) return { ...overrides };
  const defaultBinding =
    definition.defaultBinding === null ? null : canonicalBinding(definition.defaultBinding);
  const next = { ...overrides };
  if (binding === null) {
    if (defaultBinding === null) delete next[actionId];
    else next[actionId] = null;
    return next;
  }
  const canonical = canonicalBinding(binding);
  if (!canonical || !isBindableBinding(canonical)) return next;
  if (canonical === defaultBinding) delete next[actionId];
  else next[actionId] = canonical;
  return next;
}

export function resetShortcutOverride(
  overrides: ShortcutOverrides,
  actionId: string,
): ShortcutOverrides {
  const next = { ...overrides };
  delete next[actionId];
  return next;
}

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable === true) return true;
  const role =
    typeof element.getAttribute === "function" ? element.getAttribute("role") : null;
  return role === "textbox" || role === "searchbox" || role === "combobox";
}
