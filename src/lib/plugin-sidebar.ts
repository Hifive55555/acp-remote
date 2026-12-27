// Pure helpers for the plugin sidebar cards. Plugin sidebar views show data
// that plugins derive from turn events (usage, history, quota), so the
// renderer needs to refresh them when a turn finishes. Streaming snapshots
// change several times per second, so instead of refreshing on every snapshot
// we only detect the transition from "running/starting" to "not running" and
// refresh once per finished turn.

export const RUNNING_CONVERSATION_STATUSES = ["starting", "running"] as const;

export type ConversationRunState = {
  id: string;
  /** ConversationStatus; kept loose so snapshots and tests can pass any status. */
  status?: string | null;
  /** True while a prompt turn is executing in the renderer snapshot. */
  running?: boolean | null;
};

function isRunningStatus(status: unknown): boolean {
  return (
    typeof status === "string" &&
    (RUNNING_CONVERSATION_STATUSES as readonly string[]).includes(status)
  );
}

/** Whether one snapshot conversation is currently executing a turn. */
export function isConversationRunning(
  conversation: ConversationRunState | null | undefined,
): boolean {
  if (!conversation || typeof conversation !== "object") return false;
  if (conversation.running === true) return true;
  return isRunningStatus(conversation.status);
}

/**
 * IDs of conversations running a turn in the given snapshot list, sorted and
 * deduplicated so callers can derive a stable render signature from it.
 */
export function runningConversationIds(
  conversations: readonly ConversationRunState[] | null | undefined,
): string[] {
  if (!Array.isArray(conversations)) return [];
  const ids = new Set<string>();
  for (const conversation of conversations) {
    if (
      conversation &&
      typeof conversation === "object" &&
      typeof conversation.id === "string" &&
      conversation.id.length > 0 &&
      isConversationRunning(conversation)
    ) {
      ids.add(conversation.id);
    }
  }
  return [...ids].sort();
}

function normalizeRunningIds(
  previous: ReadonlySet<string> | readonly string[] | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (!previous) return ids;
  if (Array.isArray(previous)) {
    for (const id of previous) {
      if (typeof id === "string" && id.length > 0) ids.add(id);
    }
    return ids;
  }
  if (typeof (previous as ReadonlySet<string>).has === "function") {
    for (const id of previous as ReadonlySet<string>) {
      if (typeof id === "string" && id.length > 0) ids.add(id);
    }
  }
  return ids;
}

/**
 * IDs of previously running conversations that are no longer running in the
 * current snapshot. An empty result means no turn ended (for example during
 * streaming chunks), so callers skip the refresh. Conversations that vanished
 * from the snapshot also count as finished.
 */
export function finishedConversationIds(
  previousRunningIds: ReadonlySet<string> | readonly string[] | null | undefined,
  conversations: readonly ConversationRunState[] | null | undefined,
): string[] {
  if (!Array.isArray(conversations)) return [];
  const previous = normalizeRunningIds(previousRunningIds);
  if (previous.size === 0) return [];
  const stillRunning = new Set(runningConversationIds(conversations));
  return [...previous].filter((id) => !stillRunning.has(id)).sort();
}
