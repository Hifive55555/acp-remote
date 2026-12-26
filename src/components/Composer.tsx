import { Cpu, Paperclip, Send, Square, X } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { addAttachments, attachmentIssue, type SelectedFile, type ScopedCommand } from "../lib/composer";
import type { ConfigOption, Conversation, PromptAttachment, SharedConversation } from "../lib/types";
import { useComposerSuggestions } from "./ComposerSuggestions";
import { Dropdown } from "./Dropdown";
import "./composer.css";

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
  api,
  pluginCommands,
  onCommand,
  canRename,
  canPreview,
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
  api: AcpRemoteBridge;
  pluginCommands: ScopedCommand[];
  onCommand: (name: string) => void;
  canRename: boolean;
  canPreview: boolean;
  conversation: Conversation | SharedConversation;
  disabled: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string, attachments?: PromptAttachment[]) => Promise<boolean>;
  onCancel: () => void;
  onSetOption: (configId: string, value: string) => void;
  connected: boolean;
  blockedReason?: string | null;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionPrefix = useId();
  const [files, setFiles] = useState<SelectedFile[]>([]);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [help, setHelp] = useState(false);
  const caps = conversation.promptCapabilities;
  const unavailable = "shared" in conversation ? "共享会话暂不支持附件"
    : caps?.attachments === false ? "当前 Host 不支持附件，请先升级" : null;
  const fileIssue = attachmentIssue(files, caps);
  const running = conversation.status === "running";
  const busy = conversation.status === "starting";
  const blocked = !connected || disabled || Boolean(blockedReason);
  const locked = blocked || reading || sending;
  const canSend = !locked && !busy && !running && !fileIssue && Boolean(draft.trim() || files.length);
  const harnessName = conversation.harnessLabel.split(" · ")[0] || conversation.harnessKind.toUpperCase();
  const suggestions = useComposerSuggestions({
    api, conversation, textarea: textareaRef, draft, onDraftChange,
    allowAttachments: !locked && !unavailable,
    context: {
      plugins: pluginCommands,
      options: locked || busy || running ? [] : conversation.configOptions,
      canConnect: !locked && !busy && !running && !("shared" in conversation) && conversation.hostSessionActive === false,
      canRename, canPreview,
    },
    onAction: ({ name, configIndex }) => {
      if (configIndex !== undefined) document.getElementById(optionPrefix + configIndex)?.click();
      else if (name === "help") setHelp(true);
      else if (name === "attach") inputRef.current?.click();
      else onCommand(name);
    },
  });

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  const attach = async (incoming: FileList) => {
    if (locked || !incoming.length) return;
    if (unavailable) return setError(unavailable);
    setReading(true);
    setError("");
    try {
      setFiles(await addAttachments(files, Array.from(incoming), caps));
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取附件失败");
    } finally {
      setReading(false);
    }
  };

  const submit = async () => {
    if (!canSend || suggestions.runLocal(draft.trim())) return;
    setSending(true);
    setError("");
    try {
      const attachments = files.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
      if (await onSend(draft.trim(), attachments.length ? attachments : undefined)) {
        onDraftChange("");
        setFiles([]);
        setHelp(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "发送失败");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="composer-wrap">
      <div className="composer-inner">
        {suggestions.popup}
        <div className="composer"
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            void attach(event.dataTransfer.files);
          }}>
          {help && (
            <div className="composer-hint">
              / 选择命令，@ 引用工作区路径。↑↓ 选择，Tab 或 Enter 补全，Esc 关闭。模板展开后可编辑，再确认发送。
              <button type="button" className="icon-btn" aria-label="关闭帮助" onClick={() => setHelp(false)}><X size={13} /></button>
            </div>
          )}
          {files.length > 0 && (
            <>
              <div className="composer-files">
                {files.map(({ name, size }, index) => (
                  <button type="button" key={index} title={`移除 ${name}`} aria-label={`移除 ${name}`}
                    disabled={reading || sending}
                    onClick={() => {
                      setFiles(files.filter((_, i) => i !== index));
                      setError("");
                    }}>
                    <Paperclip size={12} /><span>{name}</span>
                    <small>{Math.ceil(size / 1024)} KiB</small><X size={12} />
                  </button>
                ))}
              </div>
              <div className="composer-hint">
                附件内容将发给 {conversation.hostName || harnessName}
                {!caps?.embeddedContext && files.some((file) => file.mimeType === "text/plain") &&
                  (caps ? "，文本文件将作为普通消息发送" : "，不支持内嵌资源时文本文件将作为普通消息发送")}
                {draft.trimStart().startsWith("/") && "，部分命令可能忽略附件"}
              </div>
            </>
          )}
          {reading && <div className="composer-hint" role="status">正在读取附件…</div>}
          {(fileIssue || error) && (
            <div className="composer-hint" role="alert">
              {fileIssue || error}
              {!fileIssue && <button type="button" className="icon-btn" aria-label="关闭提示" onClick={() => setError("")}><X size={13} /></button>}
            </div>
          )}
          <textarea
            {...suggestions.textareaProps}
            ref={textareaRef}
            value={draft}
            aria-label={`给 ${harnessName} 发送消息`}
            onSelect={(event) => suggestions.track(event.currentTarget)}
            onChange={(event) => {
              suggestions.track(event.currentTarget);
              onDraftChange(event.target.value);
            }}
            onPaste={(event) => {
              if (!event.clipboardData.files.length) return;
              event.preventDefault();
              void attach(event.clipboardData.files);
            }}
            placeholder={
              blockedReason
                ? blockedReason || "此会话当前无法继续"
                : connected
                ? `给 ${harnessName} 发送消息…（/ 命令，@ 引用文件，Shift+Enter 换行）`
                : "未连接服务器，请先连接"
            }
            disabled={blocked}
            readOnly={sending}
            onKeyDown={(event) => {
              if (sending || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (suggestions.intercept(event)) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-left">
              <input ref={inputRef} type="file" multiple hidden
                onChange={(event) => {
                  if (event.target.files) void attach(event.target.files);
                  event.target.value = "";
                  textareaRef.current?.focus();
                }} />
              <button type="button" className="icon-btn" aria-label="添加附件"
                title={unavailable ?? "添加附件（最多 4 个，共 2 MiB，UTF-8 文本共 256 KiB）"}
                disabled={locked || Boolean(unavailable)} onClick={() => inputRef.current?.click()}>
                <Paperclip size={15} />
              </button>
              {conversation.configOptions.map((option, index) => (
                <span key={option.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                  {option.id === "model" ? (
                    <Cpu size={12} style={{ color: "var(--muted-foreground)", marginLeft: 4 }} />
                  ) : null}
                  <Dropdown
                    id={optionPrefix + index}
                    className="composer-select"
                    value={option.currentValue ?? ""}
                    disabled={running || busy || sending || blocked}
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
}, (previous, next) =>
  previous.api === next.api &&
  previous.onCommand === next.onCommand &&
  previous.canRename === next.canRename &&
  previous.canPreview === next.canPreview &&
  previous.conversation.hostSessionActive === next.conversation.hostSessionActive &&
  JSON.stringify(previous.pluginCommands) === JSON.stringify(next.pluginCommands) &&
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
  previous.conversation.hostName === next.conversation.hostName &&
  ("shared" in previous.conversation) === ("shared" in next.conversation) &&
  JSON.stringify(previous.conversation.promptCapabilities) === JSON.stringify(next.conversation.promptCapabilities) &&
  JSON.stringify(previous.conversation.availableCommands) === JSON.stringify(next.conversation.availableCommands) &&
  configOptionsEqual(previous.conversation.configOptions, next.conversation.configOptions),
);
