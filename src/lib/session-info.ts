import type { Usage } from "./types";

export type SessionInfoInput = {
  messageCount?: number | null;
  usage?: Usage | null;
  updatedAt?: string | null;
  harnessLabel?: string | null;
  hostName?: string | null;
};

export type SessionInfo = {
  /** Compact one-line metadata shown under the session title. */
  summary: string;
  /** Full metadata for the row tooltip. */
  detail: string;
};

function formatInteger(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Context usage percentage, or null when the harness has not reported it. */
export function contextUsagePercent(usage: Usage | null | undefined): number | null {
  const used = usage?.contextUsed;
  const size = usage?.contextSize;
  if (typeof used !== "number" || typeof size !== "number") return null;
  if (!Number.isFinite(used) || !Number.isFinite(size) || used < 0 || size <= 0) return null;
  return Math.max(0, Math.round((used / size) * 100));
}

/** Relative last-activity time; falls back to a date for old sessions. */
export function formatRelativeTime(
  iso: string | null | undefined,
  now: number = Date.now(),
): string {
  const time = new Date(iso || "").getTime();
  if (!Number.isFinite(time)) return "";
  const elapsed = Math.max(0, now - time);
  const minute = 60_000;
  if (elapsed < minute) return "刚刚";
  const minutes = Math.floor(elapsed / minute);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  const date = new Date(time);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

function formatDateTime(iso: string | null | undefined): string {
  const date = new Date(iso || "");
  const time = date.getTime();
  if (!Number.isFinite(time)) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Build the per-session info line and tooltip from metadata the renderer
 * already receives. ACP only reports context occupancy (used/size); token
 * totals, cache hit rate and generation speed are not part of the protocol.
 */
export function sessionInfo(input: SessionInfoInput, now: number = Date.now()): SessionInfo {
  const count =
    typeof input.messageCount === "number" &&
    Number.isFinite(input.messageCount) &&
    input.messageCount >= 0
      ? Math.round(input.messageCount)
      : null;
  const percent = contextUsagePercent(input.usage);
  const relative = formatRelativeTime(input.updatedAt, now);

  const summaryParts: string[] = [];
  if (count !== null) summaryParts.push(count === 0 ? "暂无消息" : `${formatInteger(count)} 条消息`);
  if (percent !== null) summaryParts.push(`上下文 ${percent}%`);
  if (relative) summaryParts.push(relative);

  const detailParts: string[] = [];
  const harness = typeof input.harnessLabel === "string" ? input.harnessLabel.trim() : "";
  if (harness) detailParts.push(harness);
  const host = typeof input.hostName === "string" ? input.hostName.trim() : "";
  if (host) detailParts.push(host);
  if (count !== null) detailParts.push(`${formatInteger(count)} 条消息`);

  const used = input.usage?.contextUsed;
  const size = input.usage?.contextSize;
  if (
    typeof used === "number" &&
    typeof size === "number" &&
    Number.isFinite(used) &&
    Number.isFinite(size) &&
    used >= 0 &&
    size > 0
  ) {
    detailParts.push(
      `上下文 ${formatInteger(used)} / ${formatInteger(size)} tokens${percent !== null ? `（${percent}%）` : ""}`,
    );
  } else if (typeof used === "number" && Number.isFinite(used) && used >= 0) {
    detailParts.push(`上下文 ${formatInteger(used)} tokens`);
  }

  const updated = formatDateTime(input.updatedAt);
  if (updated) detailParts.push(`更新于 ${updated}`);

  return {
    summary: summaryParts.join(" · "),
    detail: detailParts.join(" · "),
  };
}
