import { intlLocaleFor, t } from "./i18n.ts";
import type { Message, TurnChangesSummary, TurnStatus, TurnUsage } from "./types.ts";

export type TurnDisplayStatus = TurnStatus | "running" | "empty";

export type TranscriptTurn = {
  key: string;
  /** Message passed to the backend to identify this turn for a fork. */
  anchorMessageId: string;
  userMessage: Message | null;
  messages: Message[];
  usage: TurnUsage | null;
  /** Effective terminal state; only `completed` turns expose footer actions. */
  status: TurnDisplayStatus;
  /** True only for normally completed, non-empty turns with footer actions. */
  completed: boolean;
  /** ISO timestamp when the turn completed (absent while running / unknown). */
  completedAt: string | null;
  /** Elapsed duration from prompt submission to completion, in milliseconds. */
  durationMs: number | null;
  /** Working-tree changes recorded for this turn, if any. */
  turnChanges: TurnChangesSummary | null;
};

function normalizeTurnChanges(value: unknown): TurnChangesSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.turnId !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/.test(record.turnId)
  ) {
    return null;
  }
  const count = (entry: unknown) =>
    typeof entry === "number" && Number.isFinite(entry) && entry >= 0
      ? Math.floor(entry)
      : 0;
  return {
    turnId: record.turnId,
    fileCount: count(record.fileCount),
    additions: count(record.additions),
    deletions: count(record.deletions),
  };
}

function usageValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

export function hasTurnUsage(usage: TurnUsage | null | undefined): boolean {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return false;
  return [
    usage.totalTokens,
    usage.inputTokens,
    usage.outputTokens,
    usage.thoughtTokens,
    usage.cachedReadTokens,
    usage.cachedWriteTokens,
  ].some((value) => usageValue(value) !== null);
}

function turnUsageTotal(usage: TurnUsage): number | null {
  const total = usageValue(usage.totalTokens);
  if (total !== null) return total;
  const parts = [
    usage.inputTokens,
    usage.outputTokens,
    usage.cachedReadTokens,
    usage.cachedWriteTokens,
  ]
    .map(usageValue)
    .filter((value): value is number => value !== null);
  return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
}

function normalizeTurnStatus(value: unknown): TurnStatus | null {
  return value === "completed" || value === "cancelled" || value === "error" || value === "interrupted"
    ? value
    : null;
}

function assistantHasContent(message: Message): boolean {
  if (Array.isArray(message.blocks) && message.blocks.length > 0) {
    return message.blocks.some((block) => {
      if (!block || typeof block !== "object") return false;
      if (block.type === "text" || block.type === "thought") {
        return typeof block.text === "string" && block.text.trim().length > 0;
      }
      if (block.type === "plan") return Array.isArray(block.entries) && block.entries.length > 0;
      return true;
    });
  }
  return typeof message.text === "string" && message.text.trim().length > 0;
}

/** Recognize cancelled / failed turn notices written before `turnStatus` existed. */
function legacySystemFailure(message: Message): TurnStatus | null {
  if (message.role !== "system") return null;
  const text = typeof message.text === "string" ? message.text.trim() : "";
  if (!text) return null;
  if (text === "Generation stopped for this turn." || text === "已停止本轮生成。") return "cancelled";
  if (
    text.startsWith("Remote execution failed:") ||
    text.startsWith("远程执行失败：") ||
    text.startsWith("远程执行失败:")
  ) {
    return "error";
  }
  return null;
}

/**
 * Group a transcript into user turns. A turn starts at a user message and
 * includes the messages up to the next user message; an initial non-user
 * fragment (from a paginated history window) forms its own partial turn.
 */
export function groupTranscriptTurns(
  messages: Message[],
  { running = false, interrupted = false }: { running?: boolean; interrupted?: boolean } = {},
): TranscriptTurn[] {
  const groups: Array<{ anchorMessageId: string; userMessage: Message | null; messages: Message[] }> = [];
  let current: { anchorMessageId: string; userMessage: Message | null; messages: Message[] } | null = null;
  for (const message of messages) {
    if (!current || message.role === "user") {
      current = {
        anchorMessageId: message.id,
        userMessage: message.role === "user" ? message : null,
        messages: [],
      };
      groups.push(current);
    }
    current.messages.push(message);
  }
  return groups.map((group, index) => {
    let usage: TurnUsage | null = null;
    let lastAssistant: Message | null = null;
    let turnChanges: TurnChangesSummary | null = null;
    for (let i = group.messages.length - 1; i >= 0; i -= 1) {
      const message = group.messages[i];
      if (message.role !== "assistant") continue;
      if (!lastAssistant) lastAssistant = message;
      if (!usage && hasTurnUsage(message.turnUsage)) usage = message.turnUsage ?? null;
      if (!turnChanges) turnChanges = normalizeTurnChanges(message.turnChanges);
    }
    const isLastTurn = index === groups.length - 1;
    const explicitStatus = normalizeTurnStatus(lastAssistant?.turnStatus);
    const legacyFailure =
      lastAssistant && !explicitStatus
        ? group.messages.map(legacySystemFailure).find((status) => status !== null) ?? null
        : null;
    let status: TurnDisplayStatus;
    if (isLastTurn && running) {
      status = "running";
    } else if (isLastTurn && interrupted) {
      status = "interrupted";
    } else if (explicitStatus === "completed") {
      status = lastAssistant && assistantHasContent(lastAssistant) ? "completed" : "empty";
    } else if (explicitStatus) {
      status = explicitStatus;
    } else if (legacyFailure) {
      status = legacyFailure;
    } else if (!lastAssistant || !assistantHasContent(lastAssistant)) {
      status = "empty";
    } else {
      status = "completed";
    }
    const completed = status === "completed";
    let completedAt: string | null = null;
    let durationMs: number | null = null;
    if (completed) {
      let hasTiming = false;
      for (let i = group.messages.length - 1; i >= 0; i -= 1) {
        const message = group.messages[i];
        if (message.role !== "assistant") continue;
        const timing = message.turnTiming;
        if (!timing || typeof timing !== "object" || Array.isArray(timing)) continue;
        if (
          typeof timing.completedAt === "string" &&
          Number.isFinite(Date.parse(timing.completedAt))
        ) {
          completedAt = timing.completedAt;
        }
        if (
          typeof timing.durationMs === "number" &&
          Number.isFinite(timing.durationMs) &&
          timing.durationMs >= 0
        ) {
          durationMs = Math.floor(timing.durationMs);
        }
        if (completedAt || durationMs !== null) {
          hasTiming = true;
          break;
        }
      }
      // Older completed histories only carry message timestamps.
      if (!hasTiming && lastAssistant && typeof lastAssistant.at === "string") {
        const endMs = Date.parse(lastAssistant.at);
        if (Number.isFinite(endMs)) {
          completedAt = lastAssistant.at;
          const startAt = group.userMessage?.at;
          const startMs = typeof startAt === "string" ? Date.parse(startAt) : Number.NaN;
          if (Number.isFinite(startMs) && endMs >= startMs) {
            durationMs = Math.max(0, Math.round(endMs - startMs));
          }
        }
      }
    }
    return {
      key: `${group.anchorMessageId}:${index}`,
      anchorMessageId: group.anchorMessageId,
      userMessage: group.userMessage,
      messages: group.messages,
      usage,
      status,
      completed,
      completedAt,
      durationMs,
      turnChanges,
    };
  });
}

/** Format a turn completion timestamp as local `YYYY-MM-DD HH:mm`. */
export function formatTurnCompletedAt(iso: string | null | undefined): string {
  if (typeof iso !== "string" || !iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Format elapsed turn duration, mirroring the DSH run-duration units. */
export function formatTurnDuration(durationMs: number | null | undefined): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return "";
  const total = Math.max(1, Math.floor(durationMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  if (hours > 0) return t("{hours}h {minutes}m {seconds}s", { hours, minutes, seconds });
  if (total >= 60) return t("{minutes}m {seconds}s", { minutes, seconds });
  return t("{seconds}s", { seconds });
}

function assistantText(message: Message): string {
  if (Array.isArray(message.blocks)) {
    const parts = message.blocks
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => (block.type === "text" ? block.text.trim() : ""))
      .filter(Boolean);
    // Text blocks separated by tool calls or other blocks are distinct
    // paragraphs in the transcript; keep them separated when copying.
    if (parts.length) return parts.join("\n\n");
    if (message.blocks.some((block) => block.type === "image")) return t("[Image]");
    return "";
  }
  return typeof message.text === "string" ? message.text.trim() : "";
}

/** Text copied by the per-turn copy button (the assistant reply of the turn). */
export function turnCopyText(turn: TranscriptTurn): string {
  let fallback = "";
  for (const message of turn.messages) {
    if (message.role === "assistant") {
      const text = assistantText(message);
      if (text) return text;
    } else if (message.role === "user") {
      const text = typeof message.text === "string" ? message.text.trim() : "";
      if (text) fallback = text;
    }
  }
  return fallback;
}

export type TurnUsageRow = {
  key: string;
  label: string;
  value: string;
  note?: string;
};

/** Details shown in the per-turn usage dialog. */
export function formatTurnUsage(usage: TurnUsage | null | undefined): {
  rows: TurnUsageRow[];
  summary: string;
} {
  if (!hasTurnUsage(usage) || !usage) return { rows: [], summary: "" };
  const locale = intlLocaleFor();
  const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const total = turnUsageTotal(usage);
  const input = usageValue(usage.inputTokens);
  const output = usageValue(usage.outputTokens);
  const thought = usageValue(usage.thoughtTokens);
  const cachedRead = usageValue(usage.cachedReadTokens);
  const cachedWrite = usageValue(usage.cachedWriteTokens);
  const rows: TurnUsageRow[] = [];
  const exact = (value: number) => t("{count} tok", { count: integer.format(value) });
  const add = (key: string, label: string, value: number | null, note?: string) => {
    if (value === null) return;
    rows.push({ key, label, value: exact(value), ...(note ? { note } : {}) });
  };
  add("total", t("Total tokens"), total);
  let promptTokens = null;
  if (total !== null && output !== null) promptTokens = total - output;
  if (promptTokens === null) {
    const parts = [input, cachedRead, cachedWrite].filter((value): value is number => value !== null);
    if (parts.length) promptTokens = parts.reduce((sum, value) => sum + value, 0);
  }
  if (cachedRead !== null && promptTokens !== null && promptTokens > 0) {
    const hit = cacheHitPercent(cachedRead, promptTokens);
    if (hit !== null) rows.push({ key: "cacheHit", label: t("Cache hit"), value: hit });
  }
  add("input", t("Uncached input"), input);
  add("cachedRead", t("Cached input"), cachedRead);
  add("cachedWrite", t("Cache write"), cachedWrite);
  add(
    "output",
    t("Output"),
    output,
    thought === null ? undefined : t(" ({count} reasoning)", { count: exact(thought) }),
  );
  if (output === null) add("thought", t("Thought tokens"), thought);
  return {
    rows,
    summary: total === null ? "" : t("{count} tok", { count: compact.format(total) }),
  };
}

function cacheHitPercent(cacheRead: number, promptTokens: number): string | null {
  if (promptTokens <= 0) return null;
  if (cacheRead >= promptTokens) return "100%";
  if (cacheRead <= 0) return "0%";
  const raw = (cacheRead / promptTokens) * 100;
  for (let places = 1; places <= 3; places += 1) {
    const rounded = raw.toFixed(places);
    if (Number(rounded) < 100) {
      return `${rounded.replace(/0+$/, "").replace(/\.$/, "")}%`;
    }
  }
  return "99.9%";
}
