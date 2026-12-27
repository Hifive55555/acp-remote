// Pure helpers for declarative desktop pet contributions (`ctx.pets.register`).
//
// The renderer treats pet views as untrusted-ish declarative data: image data
// URLs are validated, text fields are bounded, and floating positions are
// clamped so a draggable pet can never be lost outside the window. Everything
// here is DOM-free so it can be unit-tested in Node and shared by PetOverlay.

import type { PluginInfo, PluginPetAction, PluginPetMeta } from "./types";

/** Maximum accepted length of a pet image data URL (about 512 KiB). */
export const MAX_PET_IMAGE_CHARS = 512 * 1024;

/** Base64 image data URL prefixes accepted for pet images. */
export const PET_IMAGE_PREFIXES = Object.freeze([
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
  "data:image/gif;base64,",
  "data:image/svg+xml;base64,",
] as const);

// Canonical base64 (padded): invalid payloads would render a broken image and
// should fall back to the emoji/character representation instead.
const BASE64_DATA_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const CONTROL_CHARS_ALL = /[\u0000-\u001f\u007f]/g;
const CONTROL_CHARS_ANY = /[\u0000-\u001f\u007f]/;
// Speech and labels may contain tabs/newlines; other C0 controls are dropped.
const CONTROL_CHARS_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const UNSAFE_PET_CSS_VALUE = /[;{}]|(?:url|expression)\s*\(/i;

const MAX_PET_TITLE_CHARS = 120;
const MAX_PET_EMOJI_CODE_POINTS = 16;
const MAX_PET_SPEECH_CHARS = 1000;
const MAX_PET_ACCENT_CHARS = 200;
const MAX_PET_ACTION_ID_CHARS = 128;
const MAX_PET_ACTION_LABEL_CHARS = 80;
/** Upper bound on action buttons rendered per pet. */
export const MAX_PET_ACTIONS = 8;

export type PetPosition = { x: number; y: number };
export type PetViewport = { width: number; height: number };

/** On-screen avatar box used for default placement and clamping. */
export const PET_VIEW_SIZE = 72;
/** Gap kept between the pet and every window edge. */
export const PET_VIEW_MARGIN = 16;
export const PET_STAGGER_GAP = 8;
export const PET_STAGGER_STEP_Y = 20;
export const PET_DRAG_THRESHOLD = 4;
export const PET_REFRESH_INTERVAL_MS = 10_000;
export const PET_BUBBLE_GAP = 8;
export const PET_BUBBLE_MAX_WIDTH = 200;
export const PET_BUBBLE_MIN_WIDTH = 96;
/** Comfortable reading width; the rendered bubble uses it when room allows. */
export const PET_BUBBLE_COMFORT_WIDTH = 160;
export const PET_BUBBLE_MAX_HEIGHT = 220;
export const PET_BUBBLE_MIN_HEIGHT = 96;
export const PET_POSITION_STORAGE_PREFIX = "acp-remote-pet-position:";

/** Normalized pet view after dropping invalid/unsafe fields. */
export type NormalizedPetView = {
  title?: string;
  emoji?: string;
  image?: string;
  speech?: string;
  accent?: string;
  actions: PluginPetAction[];
  hidden: boolean;
};

/** One enabled, active pet contribution plus the plugin that owns it. */
export type ActivePet = {
  pluginId: string;
  pluginName: string;
  pet: PluginPetMeta;
};

/** Stable key for a contributed pet inside the overlay state. */
export function petEntryKey(pluginId: string, petId: string): string {
  return `${pluginId}:${petId}`;
}

/**
 * localStorage key for a pet's saved position. Plugin ids cannot contain ":",
 * so the first separator unambiguously separates plugin id from pet id.
 */
export function petPositionStorageKey(pluginId: string, petId: string): string {
  return `${PET_POSITION_STORAGE_PREFIX}${pluginId}:${petId}`;
}

function truncateText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars);
}

function truncateCodePoints(text: string, maxPoints: number): string {
  const points = Array.from(text);
  return points.length <= maxPoints ? text : points.slice(0, maxPoints).join("");
}

function sanitizePetSingleLine(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(CONTROL_CHARS_ALL, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return undefined;
  return truncateText(text, maxChars);
}

function sanitizePetEmoji(value: unknown): string | undefined {
  const text = sanitizePetSingleLine(value, MAX_PET_EMOJI_CODE_POINTS * 2);
  if (!text) return undefined;
  return truncateCodePoints(text, MAX_PET_EMOJI_CODE_POINTS);
}

function sanitizePetSpeech(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS_TEXT, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  if (!text) return undefined;
  if (text.length <= MAX_PET_SPEECH_CHARS) return text;
  return `${text.slice(0, MAX_PET_SPEECH_CHARS - 1).trimEnd()}…`;
}

/** CSS accent used for the pet's ring and action pills; unsafe values are dropped. */
export function sanitizePetAccent(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text || text.length > MAX_PET_ACCENT_CHARS) return undefined;
  if (CONTROL_CHARS_ANY.test(text)) return undefined;
  if (UNSAFE_PET_CSS_VALUE.test(text)) return undefined;
  return text;
}

/**
 * Whether a value is an acceptable pet image: a base64 data URL with one of
 * the allowed image MIME types and bounded length. Anything else is ignored in
 * favor of the emoji / title-character fallback.
 */
export function isValidPetImage(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length > MAX_PET_IMAGE_CHARS) return false;
  const prefix = PET_IMAGE_PREFIXES.find((candidate) => value.startsWith(candidate));
  if (!prefix) return false;
  const payload = value.slice(prefix.length);
  if (!payload) return false;
  return BASE64_DATA_RE.test(payload);
}

/** Sanitize an image field, returning undefined when it should be ignored. */
export function sanitizePetImage(value: unknown): string | undefined {
  return isValidPetImage(value) ? value : undefined;
}

/** Normalize a pet `actions` array: drop invalid entries, dedupe, and cap. */
export function normalizePetActions(value: unknown): PluginPetAction[] {
  if (!Array.isArray(value)) return [];
  const actions: PluginPetAction[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (actions.length >= MAX_PET_ACTIONS) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as { id?: unknown; label?: unknown };
    if (typeof raw.id !== "string" || !raw.id.trim()) continue;
    if (raw.id.length > MAX_PET_ACTION_ID_CHARS) continue;
    if (seen.has(raw.id)) continue;
    const label = sanitizePetSingleLine(raw.label, MAX_PET_ACTION_LABEL_CHARS) || raw.id;
    seen.add(raw.id);
    actions.push({ id: raw.id, label });
  }
  return actions;
}

/**
 * Normalize a pet view returned by `pet.render`. The function never throws:
 * malformed input yields an empty, visible view so the renderer can fall back
 * to metadata and the generic icon.
 */
export function sanitizePetView(raw: unknown): NormalizedPetView {
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const view: NormalizedPetView = {
    actions: normalizePetActions(source.actions),
    hidden: source.hidden === true,
  };
  const title = sanitizePetSingleLine(source.title, MAX_PET_TITLE_CHARS);
  if (title) view.title = title;
  const emoji = sanitizePetEmoji(source.emoji);
  if (emoji) view.emoji = emoji;
  const image = sanitizePetImage(source.image);
  if (image) view.image = image;
  const speech = sanitizePetSpeech(source.speech);
  if (speech) view.speech = speech;
  const accent = sanitizePetAccent(source.accent);
  if (accent) view.accent = accent;
  return view;
}

/**
 * Title shown in aria-labels/tooltips: the view title wins, then the pet
 * metadata title/id, then the plugin name. May be empty when nothing is known.
 */
export function petDisplayTitle(
  view: Pick<NormalizedPetView, "title"> | null | undefined,
  pet?: Pick<PluginPetMeta, "id" | "title"> | null,
  pluginName?: string | null,
): string {
  if (view?.title) return view.title;
  return (
    sanitizePetSingleLine(pet?.title, MAX_PET_TITLE_CHARS) ||
    sanitizePetSingleLine(pet?.id, MAX_PET_TITLE_CHARS) ||
    sanitizePetSingleLine(pluginName, MAX_PET_TITLE_CHARS) ||
    ""
  );
}

/**
 * Glyph fallback: the view emoji, otherwise the first character of the title
 * (or fallback title). An empty string means the caller should draw the
 * generic pet icon.
 */
export function petGlyph(
  view: Pick<NormalizedPetView, "emoji" | "title"> | null | undefined,
  fallbackTitle = "",
): string {
  if (view?.emoji) return view.emoji;
  const title = (view?.title || sanitizePetSingleLine(fallbackTitle, MAX_PET_TITLE_CHARS) || "").trim();
  if (!title) return "";
  const first = Array.from(title)[0] ?? "";
  return first.replace(CONTROL_CHARS_ALL, "");
}

/** Collect pet contributions from enabled, active plugins in snapshot order. */
export function collectActivePets(
  plugins: readonly PluginInfo[] | null | undefined,
): ActivePet[] {
  if (!Array.isArray(plugins)) return [];
  const result: ActivePet[] = [];
  for (const plugin of plugins) {
    if (!plugin || plugin.enabled !== true || plugin.status !== "active") continue;
    const pets = Array.isArray(plugin.pets) ? plugin.pets : [];
    for (const pet of pets) {
      if (!pet || typeof pet.id !== "string" || !pet.id) continue;
      result.push({
        pluginId: plugin.id,
        pluginName: plugin.name || plugin.id,
        pet: {
          id: pet.id,
          title: typeof pet.title === "string" && pet.title ? pet.title : pet.id,
          description: typeof pet.description === "string" ? pet.description : "",
        },
      });
    }
  }
  return result;
}

/**
 * Clamp a pet's top-left corner so its avatar box stays inside the viewport
 * with a margin. Malformed input falls back to the top-left margin, and tiny
 * windows never produce an inverted range.
 */
export function clampPetPosition(
  position: PetPosition,
  viewport: PetViewport,
  options: { size?: number; margin?: number } = {},
): PetPosition {
  const size = options.size ?? PET_VIEW_SIZE;
  const margin = options.margin ?? PET_VIEW_MARGIN;
  const width = Number.isFinite(viewport?.width) ? viewport.width : 0;
  const height = Number.isFinite(viewport?.height) ? viewport.height : 0;
  const maxX = Math.max(margin, width - size - margin);
  const maxY = Math.max(margin, height - size - margin);
  const rawX = Number.isFinite(position?.x) ? position.x : margin;
  const rawY = Number.isFinite(position?.y) ? position.y : margin;
  return {
    x: Math.round(Math.min(maxX, Math.max(margin, rawX))),
    y: Math.round(Math.min(maxY, Math.max(margin, rawY))),
  };
}

/**
 * Default home for the pet at `index`: tucked into the bottom-right corner,
 * staggered up and to the left so multiple pets do not overlap exactly.
 */
export function defaultPetPosition(
  index: number,
  viewport: PetViewport,
  options: { size?: number; margin?: number; gap?: number; stepY?: number } = {},
): PetPosition {
  const size = options.size ?? PET_VIEW_SIZE;
  const margin = options.margin ?? PET_VIEW_MARGIN;
  const gap = options.gap ?? PET_STAGGER_GAP;
  const stepY = options.stepY ?? PET_STAGGER_STEP_Y;
  const slot = Number.isFinite(index) && index > 0 ? Math.floor(index) : 0;
  const width = Number.isFinite(viewport?.width) ? viewport.width : 0;
  const height = Number.isFinite(viewport?.height) ? viewport.height : 0;
  return clampPetPosition(
    {
      x: width - margin - size - slot * (size + gap),
      y: height - margin - size - slot * stepY,
    },
    { width, height },
    { size, margin },
  );
}

/** Restore a saved position (clamped to the current window) or use the default. */
export function resolvePetPosition(options: {
  stored?: PetPosition | null;
  index?: number;
  viewport: PetViewport;
  size?: number;
  margin?: number;
  gap?: number;
  stepY?: number;
}): PetPosition {
  const stored = options.stored;
  if (stored && Number.isFinite(stored.x) && Number.isFinite(stored.y)) {
    return clampPetPosition(stored, options.viewport, {
      size: options.size,
      margin: options.margin,
    });
  }
  return defaultPetPosition(options.index ?? 0, options.viewport, {
    size: options.size,
    margin: options.margin,
    gap: options.gap,
    stepY: options.stepY,
  });
}

/** Parse a saved `{ x, y }` JSON value; malformed data yields null. */
export function parseStoredPetPosition(raw: string | null | undefined): PetPosition | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const { x, y } = parsed as { x?: unknown; y?: unknown };
    if (typeof x !== "number" || !Number.isFinite(x)) return null;
    if (typeof y !== "number" || !Number.isFinite(y)) return null;
    return { x, y };
  } catch {
    return null;
  }
}

/** Serialize a position for localStorage, rounding to whole pixels. */
export function serializePetPosition(position: PetPosition): string {
  return JSON.stringify({ x: Math.round(position.x), y: Math.round(position.y) });
}

type PetStorage = Pick<Storage, "getItem" | "setItem">;

/** Read a saved position; storage failures (private mode, quota) are ignored. */
export function readStoredPetPosition(
  storage: PetStorage | null | undefined,
  pluginId: string,
  petId: string,
): PetPosition | null {
  if (!storage) return null;
  try {
    return parseStoredPetPosition(storage.getItem(petPositionStorageKey(pluginId, petId)));
  } catch {
    return null;
  }
}

/** Persist a position; storage failures leave the in-memory position intact. */
export function writeStoredPetPosition(
  storage: PetStorage | null | undefined,
  pluginId: string,
  petId: string,
  position: PetPosition,
): void {
  if (!storage) return;
  try {
    storage.setItem(petPositionStorageKey(pluginId, petId), serializePetPosition(position));
  } catch {
    /* storage can be full or unavailable; dragging still works in memory */
  }
}

export type PetBubblePlacement = {
  /** Horizontal side of the pet the bubble occupies. */
  side: "left" | "right";
  /** Vertical anchor: "top" aligns bubble top with the pet, "bottom" aligns bottoms. */
  anchor: "top" | "bottom";
  maxWidth: number;
  maxHeight: number;
};

/**
 * Choose which side of the pet has room for its speech bubble and how large
 * the bubble may grow. The bubble always grows toward the window center, so
 * text stays readable even when the pet is parked in a corner.
 */
export function petBubblePlacement(
  position: PetPosition,
  viewport: PetViewport,
  options: {
    size?: number;
    margin?: number;
    gap?: number;
    maxWidth?: number;
    minWidth?: number;
    maxHeight?: number;
    minHeight?: number;
  } = {},
): PetBubblePlacement {
  const size = options.size ?? PET_VIEW_SIZE;
  const margin = options.margin ?? PET_VIEW_MARGIN;
  const gap = options.gap ?? PET_BUBBLE_GAP;
  const widthLimit = options.maxWidth ?? PET_BUBBLE_MAX_WIDTH;
  const widthFloor = options.minWidth ?? PET_BUBBLE_MIN_WIDTH;
  const heightLimit = options.maxHeight ?? PET_BUBBLE_MAX_HEIGHT;
  const heightFloor = options.minHeight ?? PET_BUBBLE_MIN_HEIGHT;
  const x = Number.isFinite(position?.x) ? position.x : margin;
  const y = Number.isFinite(position?.y) ? position.y : margin;
  const width = Number.isFinite(viewport?.width) ? viewport.width : 0;
  const height = Number.isFinite(viewport?.height) ? viewport.height : 0;

  const spaceLeft = Math.max(0, x - gap - margin);
  const spaceRight = Math.max(0, width - (x + size) - gap - margin);
  const side: "left" | "right" = spaceLeft >= spaceRight ? "left" : "right";
  const horizontalSpace = side === "left" ? spaceLeft : spaceRight;

  const spaceAbove = Math.max(0, y - gap - margin);
  const spaceBelow = Math.max(0, height - (y + size) - gap - margin);
  const anchor: "top" | "bottom" = spaceBelow >= spaceAbove ? "top" : "bottom";
  const verticalSpace = anchor === "top" ? spaceBelow : spaceAbove;

  return {
    side,
    anchor,
    maxWidth: Math.round(Math.max(widthFloor, Math.min(widthLimit, horizontalSpace))),
    maxHeight: Math.round(Math.max(heightFloor, Math.min(heightLimit, verticalSpace))),
  };
}
