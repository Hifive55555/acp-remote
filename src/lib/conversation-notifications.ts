import type {
  Conversation,
  ConversationStatus,
  PendingPermission,
  SharedConversation,
} from "./types.ts";

export type ConversationNotificationKind = "completed" | "error" | "approval";

/** One popup notice owned by the conversation notification center. */
export type ConversationNotification = {
  id: string;
  kind: ConversationNotificationKind;
  conversationId: string;
  title: string;
  createdAt: number;
  /** Error detail and code for error notices. */
  error?: string | null;
  errorCode?: string | null;
  /** True when an active turn ended because the connection dropped. */
  interrupted?: boolean;
  /** Permission request identity and payload for approval notices. */
  requestId?: string | null;
  permission?: PendingPermission | null;
};

export type TrackableConversation = Pick<Conversation, "id" | "title" | "status" | "error"> & {
  errorCode?: string | null;
  updatedAt?: string;
  cancelling?: boolean;
  running?: boolean;
  pendingPermission?: PendingPermission | null;
};

type TrackedConversationState = {
  status: ConversationStatus;
  active: boolean;
  /** True only while an actual prompt turn is running. */
  running: boolean;
  cancelling: boolean;
  error: string | null;
  permissionRequestId: string | null;
};

export type TrackedConversations = Map<string, TrackedConversationState>;

export const ACTIVE_CONVERSATION_STATUSES = [
  "running",
  "starting",
  "syncing",
  "syncing-back",
] as const;

const ACTIVE_STATUS_SET = new Set<string>(ACTIVE_CONVERSATION_STATUSES);

/** Mirror the sidebar/plugin notion of a turn in progress. */
export function isConversationActive(
  conversation: Pick<TrackableConversation, "status"> & { running?: boolean } | null | undefined,
): boolean {
  if (!conversation) return false;
  return Boolean(conversation.running) || ACTIVE_STATUS_SET.has(conversation.status);
}

export function createNotificationTracker(): TrackedConversations {
  return new Map();
}

function conversationTitle(conversation: TrackableConversation): string {
  const title = typeof conversation.title === "string" ? conversation.title.trim() : "";
  return title || conversation.id;
}

function permissionId(conversationId: string, requestId: string): string {
  return `approval:${conversationId}:${requestId}`;
}

/**
 * Compare the previous snapshot with the new one and return notifications for
 * newly finished turns, new conversation errors and new approval requests.
 *
 * `seed: true` marks the first snapshot after loading: historical completed or
 * errored conversations stay silent, but a currently pending approval is
 * surfaced so the user can still act on it.
 */
export function diffConversationNotifications(
  tracker: TrackedConversations,
  conversations: ReadonlyArray<TrackableConversation | SharedConversation | null | undefined> | null | undefined,
  options: { seed?: boolean; now?: number } = {},
): ConversationNotification[] {
  if (!Array.isArray(conversations)) return [];
  const now = options.now ?? Date.now();
  const seen = new Set<string>();
  const created: ConversationNotification[] = [];

  for (const conversation of conversations) {
    if (!conversation || typeof conversation.id !== "string" || !conversation.id) continue;
    if (seen.has(conversation.id)) continue;
    seen.add(conversation.id);

    const before = tracker.get(conversation.id);
    const error = typeof conversation.error === "string" && conversation.error ? conversation.error : null;
    const requestId =
      typeof conversation.pendingPermission?.requestId === "string" &&
      conversation.pendingPermission.requestId
        ? conversation.pendingPermission.requestId
        : null;
    const next: TrackedConversationState = {
      status: conversation.status,
      active: isConversationActive(conversation),
      running: conversation.status === "running" || Boolean(conversation.running),
      cancelling: Boolean(conversation.cancelling),
      error,
      permissionRequestId: requestId,
    };

    const title = conversationTitle(conversation);
    const createdAt = now;

    // Approval requests are level-triggered: every distinct requestId should
    // have exactly one popup, even if the user dismissed it once.
    if (requestId && requestId !== before?.permissionRequestId) {
      created.push({
        id: permissionId(conversation.id, requestId),
        kind: "approval",
        conversationId: conversation.id,
        title,
        createdAt,
        requestId,
        permission: conversation.pendingPermission ?? null,
      });
    }

    if (before) {
      const becameError =
        (next.status === "error" &&
          (before.status !== "error" || before.error !== next.error)) ||
        Boolean(error && error !== before.error);
      const becameInterrupted =
        !becameError &&
        before.active &&
        !next.active &&
        next.status === "disconnected" &&
        !next.cancelling &&
        !before.cancelling;

      if (becameError) {
        created.push({
          id: `error:${conversation.id}:${conversation.updatedAt || now}`,
          kind: "error",
          conversationId: conversation.id,
          title,
          createdAt,
          error,
          errorCode: conversation.errorCode ?? null,
        });
      } else if (becameInterrupted) {
        created.push({
          id: `interrupted:${conversation.id}:${conversation.updatedAt || now}`,
          kind: "error",
          conversationId: conversation.id,
          title,
          createdAt,
          error: error,
          errorCode: conversation.errorCode ?? null,
          interrupted: true,
        });
      } else if (
        // A reconnect or option refresh can briefly pass through "starting"
        // before returning to idle without running a turn. Only notify when
        // an actual running turn has ended.
        before.running &&
        !next.running &&
        !next.active &&
        next.status === "idle" &&
        !error &&
        !before.cancelling &&
        !next.cancelling
      ) {
        created.push({
          id: `completed:${conversation.id}:${conversation.updatedAt || now}`,
          kind: "completed",
          conversationId: conversation.id,
          title,
          createdAt,
        });
      }
    }

    tracker.set(conversation.id, next);
  }

  // Forget conversations that disappeared so a recreated id starts clean.
  for (const id of tracker.keys()) {
    if (!seen.has(id)) tracker.delete(id);
  }

  return created;
}

export const NOTIFICATION_PRIORITY: Record<ConversationNotificationKind, number> = {
  approval: 0,
  error: 1,
  completed: 2,
};

export const MAX_VISIBLE_NOTIFICATIONS = 3;
export const MAX_STORED_NOTIFICATIONS = 60;
export const COMPLETED_NOTIFICATION_TTL_MS = 6000;
export const ERROR_NOTIFICATION_TTL_MS = 12000;

/** Approvals first, then errors, then completed notices in FIFO order. */
export function sortNotifications(
  notifications: readonly ConversationNotification[],
): ConversationNotification[] {
  return [...notifications].sort((a, b) => {
    const priority = NOTIFICATION_PRIORITY[a.kind] - NOTIFICATION_PRIORITY[b.kind];
    if (priority !== 0) return priority;
    const age = a.createdAt - b.createdAt;
    if (age !== 0) return age;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Append newly detected notices without duplicating an active popup. Keep the
 * queue bounded; expired terminal notices are dropped before approvals are
 * dropped, so pending approvals are the last thing to be evicted.
 */
export function mergeNotifications(
  current: readonly ConversationNotification[],
  incoming: readonly ConversationNotification[],
  limit = MAX_STORED_NOTIFICATIONS,
): ConversationNotification[] {
  if (!incoming.length) return current as ConversationNotification[];
  const ids = new Set(current.map((notification) => notification.id));
  const next = [...current];
  let added = false;
  for (const notification of incoming) {
    if (!notification?.id || ids.has(notification.id)) continue;
    ids.add(notification.id);
    next.push(notification);
    added = true;
  }
  if (!added) return current as ConversationNotification[];
  if (next.length > limit) {
    const ordered = sortNotifications(next);
    while (ordered.length > limit) {
      // sortNotifications puts approvals first; evict the lowest-priority,
      // oldest entry from the end of the list.
      const nonApproval = ordered.findLastIndex((notification) => notification.kind !== "approval");
      ordered.splice(nonApproval >= 0 ? nonApproval : ordered.length - 1, 1);
    }
    return ordered;
  }
  return next;
}

/** Drop notices that no longer match the conversation's current state. */
export function pruneNotifications(
  notifications: readonly ConversationNotification[],
  conversations: ReadonlyArray<TrackableConversation | SharedConversation | null | undefined> | null | undefined,
): ConversationNotification[] {
  if (!Array.isArray(conversations)) return [];
  const byId = new Map<string, TrackableConversation | SharedConversation>();
  for (const conversation of conversations) {
    if (conversation && typeof conversation.id === "string" && conversation.id) {
      byId.set(conversation.id, conversation);
    }
  }
  const next = notifications.filter((notification) => {
    const conversation = byId.get(notification.conversationId);
    if (!conversation) return false;
    if (notification.kind === "approval") {
      return (
        Boolean(notification.requestId) &&
        conversation.pendingPermission?.requestId === notification.requestId
      );
    }
    if (notification.kind === "error") {
      if (notification.interrupted) return !isConversationActive(conversation);
      return Boolean(conversation.error) || conversation.status === "error";
    }
    // A completion notice stays until the conversation starts another turn or
    // fails; a disconnected conversation still carries the finished turn.
    return (
      conversation.status === "idle" ||
      conversation.status === "disconnected"
    ) && !conversation.running;
  });
  if (next.length === notifications.length) {
    return notifications as ConversationNotification[];
  }
  return next;
}

export function splitVisibleNotifications(
  notifications: readonly ConversationNotification[],
  maxVisible = MAX_VISIBLE_NOTIFICATIONS,
): {
  ordered: ConversationNotification[];
  visible: ConversationNotification[];
  overflow: ConversationNotification[];
} {
  const ordered = sortNotifications(notifications);
  const cut = Math.max(0, maxVisible);
  return {
    ordered,
    visible: ordered.slice(0, cut),
    overflow: ordered.slice(cut),
  };
}

export function countApprovals(notifications: readonly ConversationNotification[]): number {
  let count = 0;
  for (const notification of notifications) {
    if (notification.kind === "approval") count += 1;
  }
  return count;
}
