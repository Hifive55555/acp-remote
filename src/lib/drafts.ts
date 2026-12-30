/**
 * Per-conversation composer drafts.
 *
 * Every change is written synchronously to localStorage and handed to the
 * main-process persistence callback (Electron writes a JSON file on each
 * update, so drafts survive an abrupt client exit). Entries are namespaced by
 * local/shared conversation so identical ids never collide.
 */

const STORAGE_KEY = "acp-remote-drafts";

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type DraftScope = boolean | "workspace";
type DraftPersist = (conversationId: string, scope: DraftScope, value: string) => void;

let cache: Record<string, string> | null = null;
let persist: DraftPersist | null = null;

function storageOrDefault(storage?: DraftStorage | null): DraftStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function draftStorageKey(conversationId: string, scope: DraftScope = false): string {
  return `${scope === "workspace" ? scope : scope ? "shared" : "local"}:${conversationId}`;
}

function readDrafts(storage: DraftStorage): Record<string, string> {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const drafts: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.length > 0) drafts[key] = value;
    }
    return drafts;
  } catch {
    return {};
  }
}

function writeDrafts(storage: DraftStorage, drafts: Record<string, string>): void {
  try {
    if (Object.keys(drafts).length === 0) storage.removeItem(STORAGE_KEY);
    else storage.setItem(STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    // Storage may be full or unavailable; keep the in-memory composer working.
  }
}

function currentStorage(): DraftStorage | null {
  return storageOrDefault(undefined);
}

function sanitizeDrafts(source: unknown): Record<string, string> {
  const drafts: Record<string, string> = {};
  if (!source || typeof source !== "object" || Array.isArray(source)) return drafts;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && value.length > 0) drafts[key] = value;
  }
  return drafts;
}

function ensureCache(): Record<string, string> {
  if (cache) return cache;
  const storage = currentStorage();
  cache = storage ? readDrafts(storage) : {};
  return cache;
}

/** Replace the in-memory drafts with the main-process snapshot after startup. */
export function hydrateDrafts(drafts: Record<string, string>): void {
  cache = sanitizeDrafts(drafts);
  const storage = currentStorage();
  if (storage) writeDrafts(storage, cache);
}

/** Route draft updates to the main process (Electron) while the app runs. */
export function configureDraftPersistence(callback: DraftPersist | null): void {
  persist = callback;
}

export function loadDraft(
  conversationId: string,
  shared: DraftScope = false,
  storage?: DraftStorage | null,
): string {
  const key = draftStorageKey(conversationId, shared);
  if (storage !== undefined) {
    const target = storageOrDefault(storage);
    return target ? readDrafts(target)[key] ?? "" : "";
  }
  return ensureCache()[key] ?? "";
}

export function saveDraft(
  conversationId: string,
  value: string,
  shared: DraftScope = false,
  storage?: DraftStorage | null,
): void {
  const key = draftStorageKey(conversationId, shared);
  if (storage !== undefined) {
    const target = storageOrDefault(storage);
    if (!target) return;
    const drafts = readDrafts(target);
    if (value.length === 0) delete drafts[key];
    else drafts[key] = value;
    writeDrafts(target, drafts);
    return;
  }
  const drafts = ensureCache();
  const next = { ...drafts };
  if (value.length === 0) delete next[key];
  else next[key] = value;
  cache = next;
  const target = currentStorage();
  if (target) writeDrafts(target, next);
  persist?.(conversationId, shared, value);
}

export function removeDraft(
  conversationId: string,
  shared: DraftScope = false,
  storage?: DraftStorage | null,
): void {
  saveDraft(conversationId, "", shared, storage);
}
