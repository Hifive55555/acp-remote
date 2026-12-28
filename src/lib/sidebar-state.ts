/**
 * Persisted sidebar workspace state.
 *
 * Workspace groups remember whether they are collapsed and how many sessions
 * the user expanded. Keeping both in localStorage means collapsing the
 * sidebar, a workspace group, or restarting the app does not reset a
 * previously expanded session list.
 */

export const WORKSPACE_COLLAPSED_STORAGE_KEY = "acp-remote-workspace-collapsed";
export const WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY =
  "acp-remote-workspace-session-watermarks";

type SidebarStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): SidebarStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readRecord(storage: SidebarStorage, key: string): Record<string, unknown> | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function writeRecord(storage: SidebarStorage, key: string, value: Record<string, unknown>): void {
  try {
    if (Object.keys(value).length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable or full; the in-memory sidebar still works.
  }
}

export function loadWorkspaceCollapsed(
  storage: SidebarStorage | null = defaultStorage(),
): Record<string, boolean> {
  if (!storage) return {};
  const parsed = readRecord(storage, WORKSPACE_COLLAPSED_STORAGE_KEY);
  if (!parsed) return {};
  const collapsed: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value === true) collapsed[key] = true;
  }
  return collapsed;
}

export function saveWorkspaceCollapsed(
  value: Record<string, boolean>,
  storage: SidebarStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  const stored: Record<string, true> = {};
  for (const [key, collapsed] of Object.entries(value)) {
    if (collapsed) stored[key] = true;
  }
  writeRecord(storage, WORKSPACE_COLLAPSED_STORAGE_KEY, stored);
}

/** "all" represents an explicitly expanded list whose watermark is Infinity. */
export function loadSessionWatermarks(
  storage: SidebarStorage | null = defaultStorage(),
): Record<string, number> {
  if (!storage) return {};
  const parsed = readRecord(storage, WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY);
  if (!parsed) return {};
  const watermarks: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value === "all") watermarks[key] = Number.POSITIVE_INFINITY;
    else if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      watermarks[key] = Math.floor(value);
    }
  }
  return watermarks;
}

export function saveSessionWatermarks(
  value: Record<string, number>,
  storage: SidebarStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  const stored: Record<string, number | "all"> = {};
  for (const [key, watermark] of Object.entries(value)) {
    if (watermark === Number.POSITIVE_INFINITY) stored[key] = "all";
    else if (Number.isFinite(watermark) && watermark > 0) stored[key] = Math.floor(watermark);
  }
  writeRecord(storage, WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY, stored);
}

/**
 * Freeze the currently visible session count before a workspace is collapsed
 * so expanding it again restores the same list instead of the default page.
 * Showing every session (including auto-revealed active/selected rows) stores
 * Infinity so later additions stay visible as well.
 */
export function preserveWorkspaceSessionWatermark(
  watermarks: Record<string, number>,
  key: string,
  visibleCount: number,
  totalCount: number,
): Record<string, number> {
  if (!key) return watermarks;
  const preserved =
    totalCount > 0 && visibleCount >= totalCount
      ? Number.POSITIVE_INFINITY
      : Math.max(1, Math.floor(visibleCount));
  if ((watermarks[key] ?? 0) >= preserved) return watermarks;
  return { ...watermarks, [key]: preserved };
}
