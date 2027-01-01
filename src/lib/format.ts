import { t } from "./i18n.ts";
import type { Conversation, ServerProfile, SharedConversation } from "./types";

export function shortenPath(path: string, max = 42): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  const base = parts.slice(-2).join("/");
  return `…/${base}`;
}

export function baseName(path: string): string {
  // Workspace paths can originate from a Windows host even when ACP Remote
  // renders them on Linux or macOS. Treat both separators as path delimiters,
  // including UNC paths and mixed-separator paths.
  const trimmed = path.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) || trimmed : trimmed;
}

/** The single authoritative workspace path for a conversation. */
export function filesPathOf(conv: { filesSide?: "A" | "B"; workspaceLocal?: string; workspaceRemote?: string }): string {
  return conv.filesSide === "B" ? conv.workspaceRemote || "" : conv.workspaceLocal || "";
}

export function envAllowOf(conv: { envAllow?: "A" | "B" | "AB" }): "A" | "B" | "AB" {
  return conv.envAllow || "AB";
}

export function envLabel(envAllow?: "A" | "B" | "AB"): string {
  switch (envAllow || "AB") {
    case "A":
      return t("A-only environment");
    case "B":
      return t("B-only environment");
    default:
      return t("A+B environment");
  }
}

export function harnessTone(kind: string): string {
  const normalized = String(kind || "").toLowerCase();
  if (normalized === "smartrouter" || normalized.startsWith("smartrouter-")) {
    return "tone-banana";
  }
  switch (normalized) {
    case "dsh":
      return "tone-blue";
    case "codex":
      return "tone-green";
    case "claude":
      return "tone-amber";
    case "antigravity":
      return "tone-violet";
    default:
      return "tone-gray";
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case "idle":
      return t("Ready");
    case "starting":
      return t("Starting");
    case "running":
      return t("Running");
    case "syncing":
      return t("Syncing");
    case "syncing-back":
      return t("Writing back");
    case "error":
      return t("Error");
    case "disconnected":
      return t("Disconnected");
    default:
      return status;
  }
}

export function permissionKindLabel(kind: string): string {
  switch (kind) {
    case "allow_once":
      return t("Allow once");
    case "allow_always":
      return t("Allow always");
    case "reject_once":
      return t("Reject once");
    case "reject_always":
      return t("Reject always");
    default:
      return kind;
  }
}

export function permissionTone(kind: string): "allow" | "reject" | "neutral" {
  if (kind.startsWith("allow")) return "allow";
  if (kind.startsWith("reject")) return "reject";
  return "neutral";
}

/* Workspace / shared grouping -------------------------------------------------
 * Pure functions used by the sidebar: conversations are grouped by workspace so
 * that multiple chats in the same directory show up under one collapsible group.
 */

type WorkspaceConversationGroup = {
  /** `local|<workspaceLocal>` for localhost chats, `<profileId>|<filesPath>` otherwise. */
  key: string;
  workspacePath: string;
  /** Host that owns this workspace, so a new conversation can preselect it. */
  profileId: string | null;
  /** Which machine holds the workspace files for this group. */
  filesSide: "A" | "B";
  /** Group title: basename of the workspace path. */
  name: string;
  /** Machine label: "本机" for localhost chats, otherwise profile name / host name / "服务器". */
  machine: string;
  local: boolean;
  conversations: Conversation[];
};

/** Sessions shown in one workspace before the user expands it, mirroring DSH. */
export const WORKSPACE_SESSION_PAGE_SIZE = 5;
/** Cap for automatically revealing active sessions before the user expands a group. */
export const WORKSPACE_SESSION_AUTO_MAX = 50;

/**
 * Number of conversations to show in a workspace by default. The selected,
 * running, and attention-bearing conversations are revealed automatically
 * (up to the automatic cap); the rest stay behind "展开其余 N 个会话".
 */
export function workspaceSessionWatermark(
  conversations: ReadonlyArray<
    Pick<Conversation, "id" | "status" | "pendingPermission" | "pendingQuestions">
  >,
  selectedId: string | null,
): number {
  let watermark = WORKSPACE_SESSION_PAGE_SIZE;
  conversations.forEach((conv, index) => {
    if (conv.id === selectedId) {
      watermark = Math.max(watermark, index + 1);
      return;
    }
    if (index >= WORKSPACE_SESSION_AUTO_MAX) return;
    const needsAttention =
      conv.status === "running" ||
      conv.status === "starting" ||
      Boolean(conv.pendingPermission) ||
      (conv.pendingQuestions?.length ?? 0) > 0;
    if (needsAttention) watermark = Math.max(watermark, index + 1);
  });
  return watermark;
}

type SharedWorkspaceGroup = {
  /** `<peerId>|<workspaceId>`. */
  key: string;
  peerId: string;
  peerName: string;
  workspaceId: string;
  workspaceName: string;
  workspacePath: string;
  mode: "read" | "continue";
  readOnly: boolean;
  online: boolean;
  conversations: SharedConversation[];
};

function timestamp(iso: string | undefined): number | null {
  const time = Date.parse(iso ?? "");
  return Number.isFinite(time) ? time : null;
}

function conversationActivityAt(conv: Conversation): number {
  return timestamp(conv.lastUserMessageAt) ?? timestamp(conv.createdAt) ?? Number.NEGATIVE_INFINITY;
}

function workspaceActivityAt(conversations: Conversation[]): number {
  let lastUserMessageAt: number | null = null;
  let oldestCreatedAt: number | null = null;
  for (const conv of conversations) {
    const userMessageAt = timestamp(conv.lastUserMessageAt);
    if (userMessageAt !== null && (lastUserMessageAt === null || userMessageAt > lastUserMessageAt)) {
      lastUserMessageAt = userMessageAt;
    }
    const createdAt = timestamp(conv.createdAt);
    if (createdAt !== null && (oldestCreatedAt === null || createdAt < oldestCreatedAt)) {
      oldestCreatedAt = createdAt;
    }
  }
  // Until the first prompt, use the workspace's oldest known creation time.
  // Adding an empty conversation to an existing workspace never raises its priority.
  return lastUserMessageAt ?? oldestCreatedAt ?? Number.NEGATIVE_INFINITY;
}

/** Keep ties independent of the source array order, which can change while streaming. */
function compareStableKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortWorkspaceGroups<T extends { key: string; conversations: Conversation[] }>(
  groups: Map<string, T>,
): T[] {
  const ranked = Array.from(groups.values(), (group) => {
    group.conversations.sort(
      (a, b) =>
        Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
        conversationActivityAt(b) - conversationActivityAt(a) ||
        compareStableKeys(a.id, b.id),
    );
    return {
      group,
      pinned: group.conversations.some((conv) => Boolean(conv.pinned)),
      activityAt: workspaceActivityAt(group.conversations),
    };
  });
  return ranked
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.activityAt - a.activityAt ||
        compareStableKeys(a.group.key, b.group.key),
    )
    .map(({ group }) => group);
}

/** Match directory selections with stored paths that include a trailing separator. */
export function workspaceGroupKey(local: boolean, profileId: string | null | undefined, path = ""): string {
  const trimmed = path.trim();
  const slashPath = /^[a-z]:[\\/]|^\\\\/i.test(trimmed) ? trimmed.replace(/\\/g, "/") : trimmed;
  const normalized = /^[a-z]:\/+$/i.test(slashPath)
    ? slashPath.slice(0, 3)
    : slashPath.replace(/\/+$/, "") || (slashPath.startsWith("/") ? "/" : "");
  return `${local ? "local" : profileId || ""}|${normalized}`;
}

/**
 * Group conversations by workspace.
 * Groups and conversations are sorted by the latest user message. Before any
 * user message, they use workspace and conversation creation time, respectively.
 * Localhost conversations (`conv.local`) are grouped under the local workspace.
 */
export function groupConversationsByWorkspace(
  conversations: Conversation[],
  profiles: ServerProfile[] = [],
): WorkspaceConversationGroup[] {
  const groups = new Map<string, WorkspaceConversationGroup>();
  for (const conv of conversations) {
    const local = Boolean(conv.local);
    const workspacePath = local ? conv.workspaceLocal || "" : filesPathOf(conv);
    const key = workspaceGroupKey(local, conv.profileId, workspacePath);
    let group = groups.get(key);
    if (!group) {
      const profile = profiles.find((p) => p.id === conv.profileId);
      group = {
        key,
        workspacePath,
        profileId: conv.profileId || null,
        filesSide: local ? "A" : conv.filesSide === "B" ? "B" : "A",
        name: baseName(workspacePath) || t("Untitled workspace"),
        machine: local ? t("Local") : profile?.name || conv.hostName || t("Server"),
        local,
        conversations: [],
      };
      groups.set(key, group);
    }
    group.conversations.push(conv);
  }
  return sortWorkspaceGroups(groups);
}

/** Pseudo tag id used by the sidebar tag filter for conversations without tags. */
export const UNTAGGED_TAG_FILTER = "__untagged__";

/** Palette shared by tag creation UIs; matches the controller's default colors. */
export const TAG_COLOR_PALETTE = [
  "#7c8cf8",
  "#3ba7ff",
  "#28b889",
  "#f0a43c",
  "#e56b8a",
  "#a479d8",
  "#7d8796",
];

export type ConversationTagLike = {
  id: string;
  name: string;
  color?: string;
  system?: boolean;
};

/** The archived system tag is owned by the core; localize its display name. */
export function tagDisplayName(tag: { id: string; name: string; system?: boolean }): string {
  return tag.id === "system:archived" ? t("Archived") : tag.name;
}

/**
 * Read a trailing `#tag` or `tag:tag` token from the sidebar search box.
 * Returns the free-text query before the token and the partial tag term.
 */
export function readSidebarTagToken(query: string): {
  before: string;
  term: string;
  prefix: string;
} | null {
  if (typeof query !== "string" || !query) return null;
  const match = /(^|\s)(#|tag:)([^\s]*)$/i.exec(query);
  if (!match) return null;
  const tokenStart = match.index + match[1].length;
  return {
    before: query.slice(0, tokenStart),
    term: match[3] || "",
    prefix: match[2],
  };
}

export type SidebarArchiveScope = "open" | "archived";

export const SIDEBAR_ARCHIVE_FILTER_ALIASES: Record<SidebarArchiveScope, string[]> = {
  open: ["open", "unarchived", "active", "未归档"],
  archived: ["archived", "archive", "closed", "close", "已归档", "归档"],
};

/**
 * Read a trailing `is:term` qualifier from the sidebar search box. Used for
 * GitHub-style archive filters such as `is:open` and `is:archived`.
 */
export function readSidebarStatusToken(query: string): {
  before: string;
  term: string;
  prefix: string;
} | null {
  if (typeof query !== "string" || !query) return null;
  const match = /(^|\s)(is:)([^\s]*)$/i.exec(query);
  if (!match) return null;
  const tokenStart = match.index + match[1].length;
  return {
    before: query.slice(0, tokenStart),
    term: match[3] || "",
    prefix: match[2],
  };
}

/** Resolve an `is:` value (or its alias) to the sidebar archive scope. */
export function parseSidebarArchiveFilter(value: string): SidebarArchiveScope | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized) return null;
  for (const scope of ["open", "archived"] as const) {
    if (SIDEBAR_ARCHIVE_FILTER_ALIASES[scope].includes(normalized)) return scope;
  }
  return null;
}

/**
 * Filter the sidebar's conversation list by a user-entered query. Matching is
 * case-insensitive and every whitespace-separated term must appear in the
 * title, workspace path/name, host, or Harness label.
 */
export function filterConversationsByQuery<T extends Conversation & { shared?: SharedConversation["shared"] }>(
  conversations: T[],
  query: string,
  tags: { id: string; name: string }[] = [],
): T[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return conversations;
  const tagNames = new Map(tags.map((tag) => [tag.id, tagDisplayName(tag)]));
  return conversations.filter((conv) => {
    const workspacePath = conv.local ? conv.workspaceLocal || "" : filesPathOf(conv);
    const shared = conv.shared;
    const haystack = [
      conv.title,
      shared?.peerName,
      shared?.workspaceName,
      shared?.workspacePath,
      workspacePath,
      baseName(workspacePath),
      conv.hostName,
      conv.harnessLabel,
      conv.harnessKind,
      ...(conv.tagIds || []).map((id) => tagNames.get(id) ?? id),
    ]
      .join("\n")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Filter conversations by a selected tag id, or by UNTAGGED_TAG_FILTER for
 * conversations that carry no user/plugin tags (the archived system tag does
 * not count as a user tag).
 */
export function filterConversationsByTag<T extends Pick<Conversation, "tagIds">>(
  conversations: T[],
  tagId: string | null,
  tags: ConversationTagLike[] = [],
): T[] {
  if (!tagId) return conversations;
  if (tagId === UNTAGGED_TAG_FILTER) {
    const userTagIds = new Set(
      tags
        .filter((tag) => !tag.system && tag.id !== "system:archived")
        .map((tag) => tag.id),
    );
    return conversations.filter(
      (conv) => !(conv.tagIds || []).some((id) => userTagIds.has(id)),
    );
  }
  return conversations.filter((conv) => (conv.tagIds || []).includes(tagId));
}

/**
 * Filter conversations by multiple selected tags (AND). UNTAGGED_TAG_FILTER
 * matches conversations without user/plugin tags and cannot be combined with
 * real tags.
 */
export function filterConversationsByTags<T extends Pick<Conversation, "tagIds">>(
  conversations: T[],
  tagIds: readonly string[] | null | undefined,
  tags: ConversationTagLike[] = [],
): T[] {
  const wanted = Array.from(
    new Set(
      (tagIds || []).filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    ),
  );
  if (wanted.length === 0) return conversations;
  if (wanted.includes(UNTAGGED_TAG_FILTER)) {
    if (wanted.length > 1) return [];
    return filterConversationsByTag(conversations, UNTAGGED_TAG_FILTER, tags);
  }
  return conversations.filter((conv) => {
    const convTags = conv.tagIds || [];
    return wanted.every((id) => convTags.includes(id));
  });
}

export type ConversationGroupMode = "workspace" | "workspace-tag" | "tag-workspace";

/**
 * Build the three sidebar organization modes from the same conversation set.
 * The compound modes intentionally use virtual groups so a multi-tagged
 * conversation can appear under each relevant tag without duplicating data.
 */
export function groupConversationsForSidebar(
  conversations: Conversation[],
  profiles: ServerProfile[] = [],
  tags: { id: string; name: string; color?: string }[] = [],
  mode: ConversationGroupMode = "workspace",
): WorkspaceConversationGroup[] {
  if (mode === "workspace") return groupConversationsByWorkspace(conversations, profiles);
  const byId = new Map(
    tags.map((tag) => [tag.id, { ...tag, name: tagDisplayName(tag) }]),
  );
  const groups = new Map<string, WorkspaceConversationGroup>();
  for (const conv of conversations) {
    const local = Boolean(conv.local);
    const workspacePath = local ? conv.workspaceLocal || "" : filesPathOf(conv);
    const workspaceKey = workspaceGroupKey(local, conv.profileId, workspacePath);
    const workspaceName = baseName(workspacePath) || t("Untitled workspace");
    const workspaceProfile = profiles.find((profile) => profile.id === conv.profileId);
    const workspaceMachine = local ? t("Local") : workspaceProfile?.name || conv.hostName || t("Server");
    const tagEntries = (conv.tagIds || [])
      .map((id) => byId.get(id))
      .filter((tag): tag is { id: string; name: string; color?: string } => Boolean(tag));
    const entries: { id: string; name: string; color?: string }[] = tagEntries.length
      ? tagEntries
      : [{ id: "__untagged", name: t("Untagged") }];
    for (const tag of entries) {
      const key = mode === "workspace-tag" ? `${workspaceKey}|tag:${tag.id}` : `tag:${tag.id}|${workspaceKey}`;
      const name = mode === "workspace-tag" ? `${workspaceName} · ${tag.name}` : tag.name;
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          workspacePath,
          profileId: conv.profileId || null,
          filesSide: local ? "A" : conv.filesSide === "B" ? "B" : "A",
          name,
          machine: mode === "workspace-tag" ? workspaceMachine : workspaceName,
          local,
          conversations: [],
        };
        groups.set(key, group);
      }
      group.conversations.push(conv);
    }
  }
  return sortWorkspaceGroups(groups);
}

/** Whether a local conversation is visible in the active or archived sidebar view. */
export function isConversationVisibleInView(
  conv: { archivedAt?: string | null },
  showArchived: boolean,
): boolean {
  return showArchived ? Boolean(conv.archivedAt) : !conv.archivedAt;
}

/**
 * Resolve the conversation to show in the main pane for the current sidebar
 * view. Archived conversations are never used as a fallback while the active
 * view is open, so the sidebar and main pane stay in agreement after archiving
 * the last active conversation or reloading the window.
 */
export function findVisibleConversation<T extends { id: string; archivedAt?: string | null }>(
  conversations: T[],
  sharedConversations: T[],
  selectedId: string | null,
  showArchived: boolean,
): T | null {
  if (selectedId) {
    const local = conversations.find((conv) => conv.id === selectedId);
    if (local && isConversationVisibleInView(local, showArchived)) return local;
    const shared = sharedConversations.find((conv) => conv.id === selectedId);
    if (shared) return shared;
  }
  if (showArchived) return sharedConversations[0] ?? null;
  return (
    conversations.find((conv) => !conv.archivedAt) ??
    sharedConversations[0] ??
    null
  );
}

/** Pick the first conversation shown in a sidebar view (after a view toggle). */
export function firstVisibleConversationId(
  conversations: Array<{ id: string; archivedAt?: string | null }>,
  sharedConversations: Array<{ id: string }>,
  showArchived: boolean,
): string | null {
  const local = conversations.find((conv) =>
    isConversationVisibleInView(conv, showArchived),
  );
  return local?.id ?? sharedConversations[0]?.id ?? null;
}

/**
 * Pick the next visible conversation after archiving, restoring, or deleting
 * a conversation in the current view.
 */
export function nextVisibleConversationId(
  conversations: Array<{ id: string; archivedAt?: string | null }>,
  sharedConversations: Array<{ id: string }>,
  showArchived: boolean,
  excludeId: string | null = null,
): string | null {
  const local = conversations.find(
    (conv) =>
      conv.id !== excludeId && isConversationVisibleInView(conv, showArchived),
  );
  if (local) return local.id;
  const shared = sharedConversations.find((conv) => conv.id !== excludeId);
  return shared?.id ?? null;
}

/**
 * Group shared conversations (attached from peer machines) by peer + workspace.
 * Groups and conversations use the same user-message ordering as local workspaces.
 */
export function groupSharedConversations(sharedConversations: SharedConversation[]): SharedWorkspaceGroup[] {
  const groups = new Map<string, SharedWorkspaceGroup>();
  for (const conv of sharedConversations) {
    const shared = conv.shared;
    const key = sharedWorkspaceGroupKey(shared.peerId, shared.workspaceId);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        peerId: shared.peerId,
        peerName: shared.peerName,
        workspaceId: shared.workspaceId,
        workspaceName: shared.workspaceName || baseName(shared.workspacePath) || t("Shared workspace"),
        workspacePath: shared.workspacePath,
        mode: shared.mode,
        readOnly: shared.readOnly,
        online: shared.online,
        conversations: [],
      };
      groups.set(key, group);
    }
    group.conversations.push(conv);
    // A group only counts as online/read-only when necessary: usable if any chat is online,
    // read-only only when every chat is read-only.
    group.online = group.online || shared.online;
    group.readOnly = group.readOnly && shared.readOnly;
  }
  return sortWorkspaceGroups(groups);
}

export function sharedWorkspaceGroupKey(peerId: string, workspaceId: string): string {
  return `${peerId}|${workspaceId}`;
}
