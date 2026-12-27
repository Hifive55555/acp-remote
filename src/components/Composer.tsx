import { Cpu, Send, Square } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { t, useLocale } from "../lib/i18n";
import type { ConfigOption, Conversation, SharedConversation } from "../lib/types";
import { Dropdown } from "./Dropdown";

function configOptionsEqual(previous: ConfigOption[], next: ConfigOption[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index++) {
    const a = previous[index];
    const b = next[index];
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.currentValue !== b.currentValue ||
      a.choices.length !== b.choices.length
    ) {
      return false;
    }
    for (let choice = 0; choice < a.choices.length; choice++) {
      if (
        a.choices[choice].value !== b.choices[choice].value ||
        a.choices[choice].name !== b.choices[choice].name
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Memoized so streamed assistant tokens (which rebuild the conversation
 * object every snapshot) do not rerender the input unless something the
 * composer actually shows changed. Callers must pass stable callbacks.
 */
export const Composer = memo(function Composer({
  conversation,
  disabled,
  draft,
  onDraftChange,
  onSend,
  onCancel,
  onSetOption,
  connected,
  blockedReason,
}: {
  conversation: Conversation | SharedConversation;
  disabled: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => Promise<boolean>;
  onCancel: () => void;
  onSetOption: (configId: string, value: string) => void;
  connected: boolean;
  blockedReason?: string | null;
}) {
  useLocale();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const running = conversation.status === "running";
  const busy = conversation.status === "starting";
  const blocked = Boolean(blockedReason);
  const canSend = connected && !blocked && !disabled && !busy && !running && draft.trim().length > 0;
  const harnessName = conversation.harnessLabel.split(" · ")[0] || conversation.harnessKind.toUpperCase();

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  const submit = async () => {
    if (!canSend) return;
    const text = draft.trim();
    if (!text) return;
    const accepted = await onSend(text);
    if (accepted) onDraftChange("");
  };

  return (
    <div className="composer-wrap">
      <div className="composer-inner">
        <div className="composer">
          <textarea
            ref={textareaRef}
            value={draft}
            aria-label={t("Send a message to {harness}", { harness: harnessName })}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={
              blocked
                ? blockedReason || t("This conversation can't continue right now")
                : connected
                ? t("Send a message to {harness}… (Enter to send, Shift+Enter for a new line)", { harness: harnessName })
                : t("Not connected to a server. Connect first")
            }
            disabled={!connected || disabled || blocked}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-left">
              {conversation.configOptions.map((option) => (
                <span key={option.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {option.id === "model" ? (
                    <Cpu size={12} style={{ color: "var(--muted-foreground)", marginLeft: 4 }} />
                  ) : null}
                  <Dropdown
                    className="composer-select"
                    value={option.currentValue ?? ""}
                    disabled={running || busy || !connected || blocked}
                    ariaLabel={option.name}
                    options={
                      option.choices.length === 0 && option.currentValue != null
                        ? [{ value: String(option.currentValue), label: String(option.currentValue) }]
                        : option.choices.map((choice) => ({ value: choice.value, label: choice.name }))
                    }
                    onChange={(value) => onSetOption(option.id, value)}
                  />
                </span>
              ))}
            </div>
            {running ? (
              <button
                type="button"
                className="composer-send stop"
                onClick={onCancel}
                title={t("Stop generating")}
                aria-label={t("Stop generating")}
                disabled={conversation.cancelling}
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="composer-send"
                onClick={() => void submit()}
                disabled={!canSend}
                title={t("Send")}
                aria-label={t("Send message")}
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}, (previous, next) =>
  previous.disabled === next.disabled &&
  previous.draft === next.draft &&
  previous.connected === next.connected &&
  previous.blockedReason === next.blockedReason &&
  previous.onDraftChange === next.onDraftChange &&
  previous.onSend === next.onSend &&
  previous.onCancel === next.onCancel &&
  previous.onSetOption === next.onSetOption &&
  previous.conversation.status === next.conversation.status &&
  previous.conversation.cancelling === next.conversation.cancelling &&
  previous.conversation.harnessLabel === next.conversation.harnessLabel &&
  previous.conversation.harnessKind === next.conversation.harnessKind &&
  configOptionsEqual(previous.conversation.configOptions, next.conversation.configOptions),
);
