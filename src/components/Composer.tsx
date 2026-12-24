import { AlertTriangle, Check, Cpu, Send, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Conversation } from "../lib/types";
import { timeAgo } from "../lib/format";
import { Spinner } from "./ui";

export function Composer({
  conversation,
  disabled,
  draft,
  onDraftChange,
  onSend,
  onCancel,
  onSetOption,
  connected,
}: {
  conversation: Conversation;
  disabled: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string) => Promise<boolean>;
  onCancel: () => void;
  onSetOption: (configId: string, value: string) => void;
  connected: boolean;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const running = conversation.status === "running";
  const busy = ["starting", "syncing", "syncing-back"].includes(conversation.status);
  const canSend = connected && !disabled && !busy && !running && draft.trim().length > 0;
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

  let hint = null;
  if (running) {
    hint = (
      <>
        <Spinner size={12} />
        <span>{conversation.cancelling ? "正在停止…" : "正在执行…"}</span>
      </>
    );
  } else if (busy) {
    hint = (
      <>
        <Spinner size={12} />
        <span>{conversation.statusText || "同步中…"}</span>
      </>
    );
  } else if (conversation.status === "error") {
    hint = (
      <>
        <AlertTriangle size={12} style={{ color: "var(--destructive)" }} />
        <span style={{ color: "var(--destructive)" }}>上一回合出错</span>
      </>
    );
  } else if (conversation.lastSyncedAt) {
    hint = (
      <>
        <Check size={12} style={{ color: "var(--ok)" }} />
        <span>工作区已写回本地 · {timeAgo(conversation.lastSyncedAt)}</span>
      </>
    );
  } else {
    hint = <span>工作区会在回合结束后自动写回本地</span>;
  }

  const usage = conversation.usage;
  const showUsage = usage && (usage.contextUsed != null || usage.contextSize != null);

  return (
    <div className="composer-wrap">
      <div className="composer-inner">
        <div className="composer">
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={
              connected
                ? `给 ${harnessName} 发送消息…（Enter 发送，Shift+Enter 换行）`
                : "未连接服务器，请先连接"
            }
            disabled={!connected || disabled}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-left">
              {conversation.configOptions.map((option) => (
                <label key={option.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {option.id === "model" ? (
                    <Cpu size={12} style={{ color: "var(--muted-foreground)", marginLeft: 4 }} />
                  ) : null}
                  <select
                    className="composer-select"
                    value={option.currentValue ?? ""}
                    disabled={running || busy || !connected}
                    title={option.name}
                    onChange={(event) => onSetOption(option.id, event.target.value)}
                  >
                    {option.choices.length === 0 && option.currentValue != null ? (
                      <option value={String(option.currentValue)}>{String(option.currentValue)}</option>
                    ) : null}
                    {option.choices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            {running ? (
              <button className="composer-send stop" onClick={onCancel} title="停止生成" disabled={conversation.cancelling}>
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button className="composer-send" onClick={() => void submit()} disabled={!canSend} title="发送">
                <Send size={14} />
              </button>
            )}
          </div>
        </div>
        <div className="composer-foot">
          <div className="composer-hint">{hint}</div>
          <div style={{ flex: "none", display: "flex", gap: 8, alignItems: "center" }}>
            <span
              title="Harness 运行在服务器 B；会话里的 acp_remote_a 工具（a_shell / a_read_file / a_write_file / a_list_dir）会在你的电脑 A 上执行，路径限制在当前工作区"
              style={{ whiteSpace: "nowrap" }}
            >
              A · B 工具
            </span>
            {showUsage ? (
              <span>
                上下文 {usage.contextUsed ?? "—"}
                {usage.contextSize ? ` / ${usage.contextSize}` : ""}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
