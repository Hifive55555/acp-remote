import { Database, Gauge } from "lucide-react";
import { useMemo } from "react";
import { countTranscriptActivity, formatConversationMetrics } from "../lib/conversation-metrics";
import { t } from "../lib/i18n";
import type { Message, Usage } from "../lib/types";

export function ConversationMetrics({
  messages,
  usage,
  partial,
  usageUnknown = false,
}: {
  messages: Message[];
  usage: Usage | null;
  partial: boolean;
  usageUnknown?: boolean;
}) {
  const activity = useMemo(() => countTranscriptActivity(messages), [messages]);
  const { turns, toolCalls, context } = formatConversationMetrics(activity, usage, partial, usageUnknown);
  return (
    <div className="conversation-metrics-wrap">
      <div className="composer-inner conversation-metrics" role="group" aria-label={t("Conversation statistics")}>
        <span
          className="conversation-metric-group"
          data-tooltip={partial ? t("Older messages are missing from these counts") : undefined}
        >
          <Gauge size={13} aria-hidden="true" />
          <span>{turns}</span>
          <span>{toolCalls}</span>
        </span>
        {context ? (
          <span className="conversation-metric-group" data-tooltip={context.detail}>
            <Database size={13} aria-hidden="true" />
            <span>{context.summary}</span>
            {context.share !== null ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{context.share}</span>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
    </div>
  );
}
