import { Cpu, Send, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Conversation, SharedConversation } from "../lib/types";
import { Dropdown } from "./Dropdown";

export function Composer({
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
            aria-label={`给 ${harnessName} 发送消息`}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={
              blocked
                ? blockedReason || "此会话当前无法继续"
                : connected
                ? `给 ${harnessName} 发送消息…（Enter 发送，Shift+Enter 换行）`
                : "未连接服务器，请先连接"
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
                title="停止生成"
                aria-label="停止生成"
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
                title="发送"
                aria-label="发送消息"
              >
                <Send size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
