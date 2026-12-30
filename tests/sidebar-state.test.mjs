import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKSPACE_COLLAPSED_STORAGE_KEY,
  WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY,
  loadSessionWatermarks,
  loadWorkspaceCollapsed,
  resetWorkspaceSessionWatermark,
  saveSessionWatermarks,
  saveWorkspaceCollapsed,
} from "../src/lib/sidebar-state.ts";

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    values,
  };
}

test("sidebar state: expanded workspace sessions survive a reload", () => {
  const storage = memoryStorage();
  saveSessionWatermarks(
    { "local|/workspace": 10, "local|/all": Number.POSITIVE_INFINITY, "local|/zero": 0 },
    storage,
  );
  assert.deepEqual(loadSessionWatermarks(storage), {
    "local|/workspace": 10,
    "local|/all": Number.POSITIVE_INFINITY,
  });

  // Saving an empty state clears the stored entry instead of retaining "{}".
  saveSessionWatermarks({}, storage);
  assert.equal(storage.values.has(WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY), false);
});

test("sidebar state: collapsed workspaces survive a reload", () => {
  const storage = memoryStorage();
  saveWorkspaceCollapsed(
    { "local|/workspace": true, "local|/other": false },
    storage,
  );
  assert.deepEqual(loadWorkspaceCollapsed(storage), { "local|/workspace": true });
  assert.deepEqual(JSON.parse(storage.values.get(WORKSPACE_COLLAPSED_STORAGE_KEY)), {
    "local|/workspace": true,
  });

  saveWorkspaceCollapsed({}, storage);
  assert.equal(storage.values.has(WORKSPACE_COLLAPSED_STORAGE_KEY), false);
});

test("sidebar state: malformed or unavailable storage falls back to defaults", () => {
  const corrupt = memoryStorage();
  corrupt.setItem(WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY, "{not json");
  corrupt.setItem(WORKSPACE_COLLAPSED_STORAGE_KEY, "[]");
  assert.deepEqual(loadSessionWatermarks(corrupt), {});
  assert.deepEqual(loadWorkspaceCollapsed(corrupt), {});

  const odd = memoryStorage();
  odd.setItem(
    WORKSPACE_SESSION_WATERMARKS_STORAGE_KEY,
    JSON.stringify({ a: "all", b: -2, c: 3.9, d: "value", e: 4 }),
  );
  odd.setItem(WORKSPACE_COLLAPSED_STORAGE_KEY, JSON.stringify({ a: true, b: 1, c: "yes" }));
  assert.deepEqual(loadSessionWatermarks(odd), { a: Number.POSITIVE_INFINITY, c: 3, e: 4 });
  assert.deepEqual(loadWorkspaceCollapsed(odd), { a: true });

  assert.deepEqual(loadSessionWatermarks(null), {});
  assert.deepEqual(loadWorkspaceCollapsed(null), {});
  saveSessionWatermarks({ a: 10 }, null);
  saveWorkspaceCollapsed({ a: true }, null);
});

test("sidebar state: collapsing a workspace forgets its expanded session count", () => {
  const expanded = { ws: 10, other: 3 };
  const collapsed = resetWorkspaceSessionWatermark(expanded, "ws");
  assert.deepEqual(collapsed, { other: 3 });
  // Reopening after the reset leaves the default page visible again.
  assert.deepEqual(resetWorkspaceSessionWatermark({}, "ws"), {});
  // Nothing to reset keeps the previous record (and does not mutate it).
  const unchanged = resetWorkspaceSessionWatermark(collapsed, "ws");
  assert.equal(unchanged, collapsed);
  assert.deepEqual(expanded, { ws: 10, other: 3 });
  // Empty keys never touch the state.
  assert.equal(resetWorkspaceSessionWatermark(expanded, ""), expanded);
});
