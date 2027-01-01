import { t } from "./i18n.ts";
import type { GitChange, GitDiffRequest, GitDiffScope } from "./types.ts";

export type GitChangeGroup = "conflicts" | "staged" | "unstaged" | "untracked";

export type GroupedGitChanges = Record<GitChangeGroup, GitChange[]>;

/** Split porcelain status entries into the sections shown in the Git view. */
export function groupGitChanges(changes: GitChange[]): GroupedGitChanges {
  const grouped: GroupedGitChanges = {
    conflicts: [],
    staged: [],
    unstaged: [],
    untracked: [],
  };
  for (const change of changes || []) {
    if (change.conflicted) {
      grouped.conflicts.push(change);
    } else if (change.untracked) {
      grouped.untracked.push(change);
    } else {
      if (change.indexStatus && change.indexStatus !== ".") grouped.staged.push(change);
      if (change.worktreeStatus && change.worktreeStatus !== ".") {
        grouped.unstaged.push(change);
      }
    }
  }
  return grouped;
}

/** Build the diff request for a change row in one of the four sections. */
export function diffRequestForChange(
  change: GitChange,
  group: GitChangeGroup,
): GitDiffRequest {
  if (group === "conflicts") return { scope: "conflict", path: change.path };
  if (group === "staged") {
    return {
      scope: "staged",
      path: change.path,
      ...(change.oldPath ? { oldPath: change.oldPath } : {}),
    };
  }
  if (group === "unstaged") {
    return {
      scope: "working",
      path: change.path,
      ...(change.oldPath ? { oldPath: change.oldPath } : {}),
    };
  }
  return { scope: "untracked", path: change.path };
}

/** Human-readable name for a porcelain status letter. */
export function gitChangeStatusLabel(code: string): string {
  switch (String(code || "").trim().charAt(0).toUpperCase()) {
    case "M":
      return t("Modified");
    case "A":
      return t("Added");
    case "D":
      return t("Deleted");
    case "R":
      return t("Renamed");
    case "C":
      return t("Copied");
    case "T":
      return t("Type changed");
    case "U":
      return t("Conflicted");
    case "?":
      return t("Untracked");
    default:
      return code || "";
  }
}

/** Short label for a diff scope badge. */
export function gitDiffScopeLabel(scope: GitDiffScope): string {
  switch (scope) {
    case "working":
      return t("Unstaged");
    case "staged":
      return t("Staged");
    case "untracked":
      return t("Untracked");
    case "conflict":
      return t("Conflict");
    case "commit":
      return t("Commit");
    default:
      return String(scope);
  }
}

function parseGitDate(value: string): Date | null {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time) : null;
}

export function formatGitDate(value: string, locale: string): string {
  const date = parseGitDate(value);
  if (!date) return value || "";
  const now = new Date();
  const options: Intl.DateTimeFormatOptions =
    date.getFullYear() === now.getFullYear()
      ? { month: "short", day: "numeric" }
      : { year: "numeric", month: "short", day: "numeric" };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return value;
  }
}

export function formatGitDateTime(value: string, locale: string): string {
  const date = parseGitDate(value);
  if (!date) return value || "";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return value;
  }
}
