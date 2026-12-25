import type { Conversation, ServerProfile, SharedConversation } from "./types";

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return "刚刚";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 7) return `${day} 天前`;
  return new Date(iso).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
}

export function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

export function shortenPath(path: string, max = 42): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  const base = parts.slice(-2).join("/");
  return `…/${base}`;
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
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
      return "仅 A 环境";
    case "B":
      return "仅 B 环境";
    default:
      return "A+B 环境";
  }
}

/** Files on A while B may run commands: B mounts A's workspace with sshfs. */
export function usesFilesMount(conv: {
  filesSide?: "A" | "B";
  envAllow?: "A" | "B" | "AB";
  local?: boolean;
}): boolean {
  if (conv.local) return false;
  const files = conv.filesSide === "B" ? "B" : "A";
  return files === "A" && envAllowOf(conv) !== "A";
}

export function harnessInitial(kind: string): string {
  switch (kind) {
    case "dsh":
      return "D";
    case "codex":
      return "C";
    case "claude":
      return "Cl";
    case "antigravity":
      return "A";
    default:
      return (kind[0] || "?").toUpperCase();
  }
}

export function harnessTone(kind: string): string {
  switch (kind) {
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
      return "就绪";
    case "starting":
      return "启动中";
    case "running":
      return "运行中";
    case "syncing":
      return "同步中";
    case "syncing-back":
      return "写回中";
    case "error":
      return "出错";
    case "disconnected":
      return "已断开";
    default:
      return status;
  }
}

export function formatTokens(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

export function permissionKindLabel(kind: string): string {
  switch (kind) {
    case "allow_once":
      return "允许一次";
    case "allow_always":
      return "始终允许";
    case "reject_once":
      return "拒绝一次";
    case "reject_always":
      return "始终拒绝";
    default:
      return kind;
  }
}

export function permissionTone(kind: string): "allow" | "reject" | "neutral" {
  if (kind.startsWith("allow")) return "allow";
  if (kind.startsWith("reject")) return "reject";
  return "neutral";
}

export function toolStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "等待中";
    case "in_progress":
      return "执行中";
    case "completed":
      return "完成";
    case "failed":
      return "失败";
    default:
      return status;
  }
}

/* Workspace / shared grouping -------------------------------------------------
 * Pure functions used by the sidebar: conversations are grouped by workspace so
 * that multiple chats in the same directory show up under one collapsible group.
 */

export type WorkspaceConversationGroup = {
  /** `local|<workspaceLocal>` for localhost chats, `<profileId>|<filesPath>` otherwise. */
  key: string;
  workspacePath: string;
  /** Group title: basename of the workspace path. */
  name: string;
  /** Machine label: "本机" for localhost chats, otherwise profile name / host name / "服务器". */
  machine: string;
  local: boolean;
  /** Latest `updatedAt` among the conversations in this group. */
  updatedAt: string;
  conversations: Conversation[];
};

export type SharedWorkspaceGroup = {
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
  updatedAt: string;
  conversations: SharedConversation[];
};

function timestamp(iso: string | null | undefined): number {
  const value = new Date(iso || "").getTime();
  return Number.isFinite(value) ? value : 0;
}

/** Stable grouping key for a conversation: local chats stay on this machine. */
export function workspaceGroupKey(conv: Conversation): string {
  if (conv.local) return `local|${conv.workspaceLocal || ""}`;
  return `${conv.profileId || ""}|${filesPathOf(conv)}`;
}

/**
 * Group conversations by workspace.
 * Groups are sorted by their latest `updatedAt` (descending); conversations
 * inside each group are sorted by `updatedAt` (descending) as well.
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
    const key = workspaceGroupKey(conv);
    let group = groups.get(key);
    if (!group) {
      const profile = profiles.find((p) => p.id === conv.profileId);
      group = {
        key,
        workspacePath,
        name: baseName(workspacePath) || "未命名工作区",
        machine: local ? "本机" : profile?.name || conv.hostName || "服务器",
        local,
        updatedAt: conv.updatedAt,
        conversations: [],
      };
      groups.set(key, group);
    }
    group.conversations.push(conv);
    if (timestamp(conv.updatedAt) > timestamp(group.updatedAt)) group.updatedAt = conv.updatedAt;
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.conversations.sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt));
  }
  result.sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt));
  return result;
}

/**
 * Group shared conversations (attached from peer machines) by peer + workspace.
 * Sorted by latest `updatedAt` (descending), conversations inside sorted too.
 */
export function groupSharedConversations(sharedConversations: SharedConversation[]): SharedWorkspaceGroup[] {
  const groups = new Map<string, SharedWorkspaceGroup>();
  for (const conv of sharedConversations) {
    const shared = conv.shared;
    const key = `${shared.peerId}|${shared.workspaceId}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        peerId: shared.peerId,
        peerName: shared.peerName,
        workspaceId: shared.workspaceId,
        workspaceName: shared.workspaceName || baseName(shared.workspacePath) || "共享工作区",
        workspacePath: shared.workspacePath,
        mode: shared.mode,
        readOnly: shared.readOnly,
        online: shared.online,
        updatedAt: conv.updatedAt,
        conversations: [],
      };
      groups.set(key, group);
    }
    group.conversations.push(conv);
    // A group only counts as online/read-only when necessary: usable if any chat is online,
    // read-only only when every chat is read-only.
    group.online = group.online || shared.online;
    group.readOnly = group.readOnly && shared.readOnly;
    if (timestamp(conv.updatedAt) > timestamp(group.updatedAt)) group.updatedAt = conv.updatedAt;
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.conversations.sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt));
  }
  result.sort((a, b) => timestamp(b.updatedAt) - timestamp(a.updatedAt));
  return result;
}
