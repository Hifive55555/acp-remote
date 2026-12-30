import { intlLocaleFor, t } from "./i18n.ts";
import type { Message, TurnUsage } from "./types.ts";

export type TranscriptTurn = {
  key: string;
  /** Message passed to the backend to identify this turn for a fork. */
  anchorMessageId: string;
  userMessage: Message | null;
  messages: Message[];
  usage: TurnUsage | null;
};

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

/**
 * Group a transcript into user turns. A turn starts at a user message and
 * includes the messages up to the next user message; an initial non-user
 * fragment (from a paginated history window) forms its own partial turn.
 */
export function groupTranscriptTurns(messages: Message[]): TranscriptTurn[] {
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
    for (let i = group.messages.length - 1; i >= 0; i -= 1) {
      const message = group.messages[i];
      if (message.role === "assistant" && hasTurnUsage(message.turnUsage)) {
        usage = message.turnUsage ?? null;
        break;
      }
    }
    return {
      key: `${group.anchorMessageId}:${index}`,
      anchorMessageId: group.anchorMessageId,
      userMessage: group.userMessage,
      messages: group.messages,
      usage,
    };
  });
}

function assistantText(message: Message): string {
  if (Array.isArray(message.blocks)) {
    const parts = message.blocks
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => (block.type === "text" ? block.text.trim() : ""))
      .filter(Boolean);
    if (parts.length) return parts.join("");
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
