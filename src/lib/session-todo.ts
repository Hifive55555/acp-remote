import type { Message } from "./types";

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
