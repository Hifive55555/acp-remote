import { AlertTriangle, Cpu, Send, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Conversation, SharedConversation } from "../lib/types";
import { envLabel, filesPathOf, usesFilesMount } from "../lib/format";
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
  const shared = "shared" in conversation ? conversation.shared : null;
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

  let hint = null;
  if (blocked) {
    hint = (
      <>
        <AlertTriangle size={12} style={{ color: "var(--destructive)" }} />
        <span style={{ color: "var(--destructive)" }} title={blockedReason || undefined}>
          {blockedReason || "当前会话无法继续"}
        </span>
      </>
    );
  } else if (running) {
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
        <span>{conversation.statusText || "启动中…"}</span>
      </>
    );
  } else if (conversation.status === "error") {
    hint = (
      <>
        <AlertTriangle size={12} style={{ color: "var(--destructive)" }} />
        <span style={{ color: "var(--destructive)" }}>上一回合出错</span>
      </>
    );
  } else if (shared) {
    hint = (
      <span>
        共享会话：在 {shared.peerName} 上执行，文件与记录都归对方电脑
      </span>
    );
  } else if (conversation.local) {
    hint = <span>本机服务：工作区与命令环境都在同一台电脑上</span>;
  } else if (usesFilesMount(conversation)) {
    hint = <span>服务器 B 通过 SSHFS 挂载电脑 A 的工作区，文件只有一份，无需同步</span>;
  } else if (conversation.filesSide === "B") {
    hint = <span>工作区在服务器 B，文件改动直接保存在 B，不会回写本地</span>;
  } else {
    hint = <span>文件在电脑 A，命令在电脑 A 执行</span>;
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
              blocked
                ? blockedReason || "此会话当前无法继续"
                : connected
                ? `给 ${harnessName} 发送消息…（Enter 发送，Shift+Enter 换行）`
                : "未连接服务器，请先连接"
            }
            disabled={!connected || disabled || blocked}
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
                    disabled={running || busy || !connected || blocked}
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
              title={
                shared
                  ? `共享工作区 (${shared.workspacePath}) · 来自 ${shared.peerName}`
                  : conversation.local
                    ? `本机 (${filesPathOf(conversation)})`
                    : `文件 ${conversation.filesSide === "B" ? "B" : "A"} (${filesPathOf(conversation)}) · ${envLabel(conversation.envAllow)}`
              }
              style={{ whiteSpace: "nowrap" }}
            >
              {shared
                ? `共享 · ${shared.peerName}`
                : conversation.local
                  ? "本机"
                  : `${conversation.filesSide === "B" ? "文件 B" : "文件 A"} · ${envLabel(conversation.envAllow)}`}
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
