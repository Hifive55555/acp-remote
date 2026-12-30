/**
 * Persisted sidebar workspace state.
 *
 * Workspace groups remember whether they are collapsed and how many sessions
 * the user expanded. Collapsing a workspace group clears its manual session
 * expansion so reopening it restores the original visible session count.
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
 * Forget a workspace's manual session expansion when the user collapses the
 * whole workspace, so expanding it again restores the original visible count
 * (default page plus auto-revealed selected/active rows).
 */
export function resetWorkspaceSessionWatermark(
  watermarks: Record<string, number>,
  key: string,
): Record<string, number> {
  if (!key || !(key in watermarks)) return watermarks;
  const next = { ...watermarks };
  delete next[key];
  return next;
}
