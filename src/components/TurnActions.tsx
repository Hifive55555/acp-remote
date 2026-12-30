import { Check, Coins, Copy, GitFork } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { copyTextToClipboard } from "../lib/clipboard";
import { t } from "../lib/i18n";
import { formatTurnUsage, turnCopyText, type TranscriptTurn } from "../lib/turn";
import { Spinner } from "./ui";

export function TurnActions({
  turn,
  onCopyToast,
  onFork,
  forkDisabledReason,
  forking,
  onShowUsage,
}: {
  turn: TranscriptTurn;
  onCopyToast: (text: string, error?: boolean) => void;
  onFork?: () => void;
  forkDisabledReason?: string | null;
  forking?: boolean;
  onShowUsage: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );
  const { summary } = formatTurnUsage(turn.usage);
  const forkDisabled = Boolean(forking || forkDisabledReason || !onFork);

  const copyTurn = async () => {
    const text = turnCopyText(turn);
    if (!text) return;
    const ok = await copyTextToClipboard(text);
    if (!ok) {
      onCopyToast(t("Failed to copy"), true);
      return;
    }
    setCopied(true);
    onCopyToast(t("Copied this turn"));
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="turn-actions">
      <button
        type="button"
        className={`turn-action-btn${copied ? " copied" : ""}`}
        data-tooltip={t("Copy this turn")}
        aria-label={t("Copy this turn")}
        onClick={() => void copyTurn()}
      >
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </button>
      <button
        type="button"
        className="turn-action-btn"
        data-tooltip={forkDisabledReason || t("Fork conversation from this turn")}
        aria-label={t("Fork conversation from this turn")}
        aria-disabled={forkDisabled || undefined}
        onClick={() => {
          if (!forkDisabled) onFork?.();
        }}
      >
        {forking ? <Spinner size={13} /> : <GitFork size={14} />}
      </button>
      <button
        type="button"
        className="turn-action-btn turn-usage-btn"
        data-tooltip={
          summary
            ? t("View this turn's usage · {summary}", { summary })
            : t("View this turn's usage")
        }
        aria-label={t("View this turn's usage")}
        onClick={onShowUsage}
      >
        <Coins size={14} />
        {summary ? (
          <span className="turn-usage-summary">{t("Usage {total}", { total: summary })}</span>
        ) : null}
      </button>
    </div>
  );
}
