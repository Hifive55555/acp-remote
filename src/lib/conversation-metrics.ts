import { intlLocaleFor, t } from "./i18n.ts";
import { contextUsagePercent } from "./session-info.ts";
import type { Message, Usage } from "./types";

/** A user prompt is one turn. ACP exposes tool calls, but not model-loop steps. */
export function countTranscriptActivity(messages: Message[]) {
  let turns = 0;
  let toolCalls = 0;
  for (const message of messages) {
    if (message.role === "user") turns++;
    if (message.role !== "assistant") continue;
    for (const block of message.blocks ?? []) {
      if (block.type === "tool") toolCalls++;
    }
  }
  return { turns, toolCalls };
}

export function formatConversationMetrics(
  activity: ReturnType<typeof countTranscriptActivity>,
  usage: Usage | null | undefined,
  partial: boolean,
  contextUnknown = false,
) {
  const locale = intlLocaleFor();
  const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const labelCount = (value: number) => integer.format(value) + (partial ? "+" : "");
  const turns = t(activity.turns === 1 && !partial ? "1 turn" : "{count} turns", {
    count: labelCount(activity.turns),
  });
  const toolCalls = t(activity.toolCalls === 1 && !partial ? "1 tool call" : "{count} tool calls", {
    count: labelCount(activity.toolCalls),
  });

  if (contextUnknown) {
    return {
      turns,
      toolCalls,
      context: {
        summary: t("Context usage unknown"),
        share: null,
        detail: t("No post-compaction context usage was reported; it will update when the Harness reports it."),
      },
    };
  }
  const used = usage?.contextUsed;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) {
    return { turns, toolCalls, context: null };
  }
  const size = usage?.contextSize;
  const percent = contextUsagePercent(usage);
  const compact = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  const share = percent === null
    ? null
    : new Intl.NumberFormat(locale, { style: "percent" }).format(percent / 100);
  const summary = t("{tokens} context tok", { tokens: compact.format(used) });
  return {
    turns,
    toolCalls,
    context: {
      summary,
      share,
      detail: typeof size === "number" && share !== null
        ? t("Context: {used} / {size} tokens ({percent})", {
            used: integer.format(used), size: integer.format(size), percent: share,
          })
        : t("Context: {used} tokens", { used: integer.format(used) }),
    },
  };
}
