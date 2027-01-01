import { t } from "./i18n.ts";
import type { Usage } from "./types";

export type SessionInfoInput = {
  messageCount?: number | null;
  usage?: Usage | null;
  contextUsageUnknown?: boolean;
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
  if (elapsed < minute) return t("Just now");
  const minutes = Math.floor(elapsed / minute);
  if (minutes < 60) return t(minutes === 1 ? "1 minute ago" : "{count} minutes ago", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t(hours === 1 ? "1 hour ago" : "{count} hours ago", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t(days === 1 ? "1 day ago" : "{count} days ago", { count: days });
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

/** Prefer the last prompt timestamp so viewing or editing a chat doesn't
 * change its displayed time. Older histories may only have updatedAt. */
export function sidebarConversationTime(
  input: Pick<SessionInfoInput, "updatedAt" | "messageCount"> & { lastUserMessageAt?: string },
  now = Date.now(),
) {
  const dateTime =
    [input.lastUserMessageAt, input.messageCount === 0 ? null : input.updatedAt]
      .find((value) => Boolean(value && formatDateTime(value))) || "";
  return { dateTime, relative: formatRelativeTime(dateTime, now), detail: formatDateTime(dateTime) };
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
  const usageUnknown = input.contextUsageUnknown === true;
  const relative = formatRelativeTime(input.updatedAt, now);

  const summaryParts: string[] = [];
  if (count !== null) {
    summaryParts.push(
      count === 0
        ? t("No messages")
        : t(count === 1 ? "1 message" : "{count} messages", { count: formatInteger(count) }),
    );
  }
  if (usageUnknown) summaryParts.push(t("Context usage unknown"));
  else if (percent !== null) summaryParts.push(t("Context {percent}%", { percent }));
  if (relative) summaryParts.push(relative);

  const detailParts: string[] = [];
  const harness = typeof input.harnessLabel === "string" ? input.harnessLabel.trim() : "";
  if (harness) detailParts.push(harness);
  const host = typeof input.hostName === "string" ? input.hostName.trim() : "";
  if (host) detailParts.push(host);
  if (count !== null) {
    detailParts.push(
      t(count === 1 ? "1 message" : "{count} messages", { count: formatInteger(count) }),
    );
  }

  const used = input.usage?.contextUsed;
  const size = input.usage?.contextSize;
  if (usageUnknown) {
    detailParts.push(t("Context usage unknown"));
  } else if (
    typeof used === "number" &&
    typeof size === "number" &&
    Number.isFinite(used) &&
    Number.isFinite(size) &&
    used >= 0 &&
    size > 0
  ) {
    detailParts.push(
      percent !== null
        ? t("Context {used} / {size} tokens ({percent}%)", {
            used: formatInteger(used),
            size: formatInteger(size),
            percent,
          })
        : t("Context {used} / {size} tokens", {
            used: formatInteger(used),
            size: formatInteger(size),
          }),
    );
  } else if (typeof used === "number" && Number.isFinite(used) && used >= 0) {
    detailParts.push(t("Context {used} tokens", { used: formatInteger(used) }));
  }

  const updated = formatDateTime(input.updatedAt);
  if (updated) detailParts.push(t("Updated {date}", { date: updated }));

  return {
    summary: summaryParts.join(" · "),
    detail: detailParts.join(" · "),
  };
}
