import type { Message } from "./types";
import { readPreference, savePreference } from "./preferences.ts";

export const TODO_COLLAPSED_STORAGE_KEY = "acp-remote-todo-collapsed";
/** TODO lists start collapsed until the user expands them in a conversation. */
export const DEFAULT_TODO_COLLAPSED = true;

type TodoStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type SessionTodoEntry = {
  content: string;
  priority: string;
  status: string;
};

/**
 * Current TODO list of a conversation: the last non-empty ACP `plan` block
 * emitted by the Harness (DSH `todo/write` and SmartRouter `TodoWrite` both
 * arrive as plan blocks). An explicit empty plan clears the list.
 */
export function latestSessionTodoItems(messages: readonly Message[]): SessionTodoEntry[] {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
    const blocks = messages[messageIndex]?.blocks ?? [];
    for (let blockIndex = blocks.length - 1; blockIndex >= 0; blockIndex--) {
      const block = blocks[blockIndex];
      if (block.type !== "plan") continue;
      return block.entries
        .map((entry) => ({
          content: typeof entry.content === "string" ? entry.content.trim() : "",
          priority: typeof entry.priority === "string" ? entry.priority : "medium",
          status: typeof entry.status === "string" ? entry.status : "pending",
        }))
        .filter((entry) => entry.content.length > 0);
    }
  }
  return [];
}

export function sessionTodoProgress(entries: readonly SessionTodoEntry[]): {
  done: number;
  total: number;
} {
  return {
    done: entries.filter((entry) => entry.status === "completed").length,
    total: entries.length,
  };
}

/** Namespace local and shared conversations so identical ids never collide. */
export function conversationTodoKey(conversationId: string, shared = false): string {
  return `${shared ? "shared" : "local"}:${conversationId}`;
}

function readRaw(storage?: TodoStorage | null): string | null {
  if (storage !== undefined) {
    try {
      return storage?.getItem(TODO_COLLAPSED_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  }
  if (typeof window === "undefined") return null;
  try {
    return readPreference(TODO_COLLAPSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeRaw(value: Record<string, boolean>, storage?: TodoStorage | null): void {
  const serialized = Object.keys(value).length === 0 ? null : JSON.stringify(value);
  if (storage !== undefined) {
    try {
      if (serialized === null) storage?.removeItem(TODO_COLLAPSED_STORAGE_KEY);
      else storage?.setItem(TODO_COLLAPSED_STORAGE_KEY, serialized);
    } catch {
      // Keep the in-memory toggle working when storage is unavailable.
    }
    return;
  }
  if (typeof window === "undefined") return;
  try {
    savePreference(TODO_COLLAPSED_STORAGE_KEY, serialized);
  } catch {
    // Keep the in-memory toggle working when storage is unavailable.
  }
}

export function loadTodoCollapsed(
  storage?: TodoStorage | null,
): Record<string, boolean> {
  const raw = readRaw(storage);
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const collapsed: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") collapsed[key] = value;
    }
    return collapsed;
  } catch {
    return {};
  }
}

export function saveTodoCollapsed(
  value: Record<string, boolean>,
  storage?: TodoStorage | null,
): void {
  const stored: Record<string, boolean> = {};
  for (const [key, collapsed] of Object.entries(value)) {
    if (typeof collapsed === "boolean") stored[key] = collapsed;
  }
  writeRaw(stored, storage);
}

/** Whether the TODO panel of this conversation is collapsed (default collapsed). */
export function loadConversationTodoCollapsed(
  conversationId: string,
  shared = false,
  storage?: TodoStorage | null,
): boolean {
  if (!conversationId) return DEFAULT_TODO_COLLAPSED;
  const stored = loadTodoCollapsed(storage)[conversationTodoKey(conversationId, shared)];
  return typeof stored === "boolean" ? stored : DEFAULT_TODO_COLLAPSED;
}

export function saveConversationTodoCollapsed(
  conversationId: string,
  collapsed: boolean,
  shared = false,
  storage?: TodoStorage | null,
): void {
  if (!conversationId) return;
  const key = conversationTodoKey(conversationId, shared);
  const current = loadTodoCollapsed(storage);
  const existing = current[key];
  const next = { ...current };
  if (collapsed === DEFAULT_TODO_COLLAPSED) {
    delete next[key];
  } else {
    next[key] = collapsed;
  }
  if (existing === next[key]) return;
  saveTodoCollapsed(next, storage);
}
