import { Cpu, ListPlus, Loader2, Mic, Paperclip, Play, Send, Square, Undo2, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { isModelUnsupportedError } from "../../electron/lib/error-info.mjs";
import type { AcpRemoteBridge } from "../lib/bridge";
import {
  addAttachments,
  attachmentIssue,
  loadComposerAttachments,
  saveComposerAttachments,
  type SelectedFile,
} from "../lib/composer";
import { isImageAttachment } from "../lib/attachments";
import { t, useLocale } from "../lib/i18n";
import {
  appendWithdrawnPrompt,
  queuedAttachmentBytes,
  queuedPromptPreview,
  type QueuedPrompt,
} from "../lib/message-queue";
import {
  cancelNativeSpeech,
  clearNativeSpeechListener,
  hasNativeSpeech,
  insertSpeechText,
  nativeSpeechAvailable,
  speechErrorText,
  startNativeSpeech,
  stopNativeSpeech,
} from "../lib/speech";
import type {
  ConfigOption,
  ConfigOptionChoice,
  Conversation,
  PromptAttachment,
  SharedConversation,
  WorkspaceListResult,
} from "../lib/types";
import { useComposerSuggestions } from "./ComposerSuggestions";
import { ConversationImage } from "./ConversationImage";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { isHarnessCredentialError } from "./ErrorBanner";
import "./composer.css";

type ComposerConversation = Pick<Conversation,
  "id" | "status" | "harnessKind" | "harnessLabel" | "hostName" | "configOptions" | "agentInfo" |
  "availableCommands" | "hostSessionActive" | "capabilityVersion" | "promptCapabilities" |
  "cancelling" | "interrupted" | "pluginId"
> & {
  error?: string | null;
  errorCode?: string | null;
};

function configOptionsEqual(previous: ConfigOption[], next: ConfigOption[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  const metadataEqual = (
    a: Pick<ConfigOption, "inputModalities" | "promptCapabilities">,
    b: Pick<ConfigOption, "inputModalities" | "promptCapabilities">,
  ) =>
    JSON.stringify(a.inputModalities ?? null) === JSON.stringify(b.inputModalities ?? null) &&
    JSON.stringify(a.promptCapabilities ?? null) === JSON.stringify(b.promptCapabilities ?? null);
  for (let index = 0; index < previous.length; index++) {
    const a = previous[index];
    const b = next[index];
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.description !== b.description ||
      a.category !== b.category ||
      a.recommendedValue !== b.recommendedValue ||
      !metadataEqual(a, b) ||
      a.currentValue !== b.currentValue ||
      a.choices.length !== b.choices.length
    ) {
      return false;
    }
    for (let choice = 0; choice < a.choices.length; choice++) {
      if (
        a.choices[choice].value !== b.choices[choice].value ||
        a.choices[choice].name !== b.choices[choice].name ||
        a.choices[choice].description !== b.choices[choice].description ||
        a.choices[choice].group?.id !== b.choices[choice].group?.id ||
        a.choices[choice].group?.name !== b.choices[choice].group?.name ||
        JSON.stringify(a.choices[choice].inputModalities ?? null) !==
          JSON.stringify(b.choices[choice].inputModalities ?? null) ||
        JSON.stringify(a.choices[choice].promptCapabilities ?? null) !==
          JSON.stringify(b.choices[choice].promptCapabilities ?? null)
      ) {
        return false;
      }
    }
  }
  return true;
}

function isModelOption(option: ConfigOption) {
  return option.category === "model" || /(^|[._-])model($|[._-])/i.test(option.id) || /^(model|模型)$/i.test(option.name);
}

function dropdownChoice(choice: ConfigOptionChoice, legacyDshModel: boolean): DropdownOption {
  const option = { value: choice.value, label: choice.name, group: choice.group };
  // Older Hosts cached DSH's group in the label. Rediscover it from the
  // original route ID and the cached caption until the live catalog arrives.
  if (choice.group || !legacyDshModel) return option;
  const separator = choice.name.indexOf(" · ");
  if (separator <= 0) return option;
  try {
    const route = choice.value.startsWith("[") ? JSON.parse(choice.value) : null;
    const colon = choice.value.indexOf(":");
    const id = Array.isArray(route) && route.length === 2
      ? route[0]
      : colon > 0 && colon < choice.value.length - 1 ? decodeURIComponent(choice.value.slice(0, colon)) : null;
    if (typeof id !== "string" || !id) return option;
    const label = choice.name.slice(separator + 3);
    if (label) return { ...option, label, group: { id, name: choice.name.slice(0, separator) } };
  } catch {
    // IDs are opaque. Unrecognized values keep their original labels.
  }
  return option;
}

/**
 * Memoized so streamed assistant tokens (which rebuild the conversation
 * object every snapshot) do not rerender the input unless something the
 * composer actually shows changed. Callers must pass stable callbacks.
 */
export const Composer = memo(function Composer({
  api,
  conversation,
  pending = false,
  disabled,
  draft,
  onDraftChange,
  onSend,
  queuedPrompts,
  onWithdrawQueued,
  onContinue,
  canContinue,
  onCancel,
  onSetOption,
  onOpenHarnessSettings,
  connected,
  blockedReason,
  listWorkspaceFiles,
  commandsLoading,
}: {
  api: AcpRemoteBridge;
  conversation: ComposerConversation | (ComposerConversation & Pick<SharedConversation, "shared">);
  /** Before creation there is no session to query and the parent owns draft handoff. */
  pending?: boolean;
  disabled: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: (text: string, attachments?: PromptAttachment[]) => Promise<boolean>;
  /** Follow-up messages waiting for the running turn to settle. */
  queuedPrompts?: QueuedPrompt[];
  onWithdrawQueued?: (id: string) => QueuedPrompt | null;
  onContinue: (text?: string) => Promise<boolean>;
  canContinue: boolean;
  onCancel: () => void;
  onSetOption: (configId: string, value: string) => void;
  onOpenHarnessSettings?: (pluginId?: string) => void;
  connected: boolean;
  blockedReason?: string | null;
  /** Draft conversations list workspace files through a provisional scope. */
  listWorkspaceFiles?: (directory: string) => Promise<WorkspaceListResult>;
  commandsLoading?: boolean;
}) {
  useLocale();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const conversationId = conversation.id;
  const android = api.platform === "android";
  const shared = "shared" in conversation;
  const [files, setFiles] = useState<SelectedFile[]>(() =>
    loadComposerAttachments(conversationId, shared),
  );
  const updateFiles = (next: SelectedFile[]) => {
    setFiles(next);
    saveComposerAttachments(conversationId, shared, next);
  };
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [speechPhase, setSpeechPhase] = useState<"idle" | "starting" | "listening" | "transcribing">("idle");
  const speechRangeRef = useRef<{ base: string; start: number; end: number } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const speechBusy = speechPhase !== "idle";
  const refreshingRef = useRef(false);
  const speechSupported = android && hasNativeSpeech();
  const speechUsable = speechSupported && nativeSpeechAvailable();
  const caps = conversation.promptCapabilities;
  const attachmentAccept = caps
    ? [
        ...(caps.image
          ? ["image/png", "image/jpeg", "image/gif", "image/webp", ".png", ".jpg", ".jpeg", ".gif", ".webp"]
          : []),
        ...(caps.audio
          ? ["audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4", ".wav", ".mp3", ".ogg", ".m4a"]
          : []),
        ...(caps.embeddedContext ? ["application/pdf", ".pdf"] : []),
        "text/plain",
        ".txt",
      ].join(",")
    : undefined;
  const unavailable = caps?.attachments === false
    ? t("This Host doesn't support attachments; update it first")
    : null;
  const fileIssue = attachmentIssue(files, caps);
  const running = conversation.status === "running";
  const thinking = running && !conversation.cancelling;
  const busy = conversation.status === "starting";
  const blocked = !connected || disabled || Boolean(blockedReason);
  const locked = blocked || reading || sending || speechBusy;
  const hasInput = Boolean(draft.trim() || files.length);
  const canSend = !locked && !busy && !fileIssue && hasInput;
  const queued = queuedPrompts ?? [];
  const showContinue = canContinue && !hasInput;
  const harnessName = conversation.harnessLabel.split(" · ")[0] || conversation.harnessKind.toUpperCase();
  const suggestions = useComposerSuggestions({
    api, conversation, textarea: textareaRef, draft, onDraftChange, pending,
    listFiles: listWorkspaceFiles, commandsLoading,
  });

  useEffect(() => {
    if (pending && !android) textareaRef.current?.focus({ preventScroll: true });
  }, [pending, android]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [draft]);

  useEffect(() => () => {
    const range = speechRangeRef.current;
    if (!range) return;
    speechRangeRef.current = null;
    cancelNativeSpeech();
    onDraftChangeRef.current(range.base);
  }, []);

  const attach = async (incoming: FileList) => {
    if (locked || !incoming.length) return;
    if (unavailable) return setError(unavailable);
    setReading(true);
    setError("");
    try {
      updateFiles(await addAttachments(files, Array.from(incoming), caps));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Failed to read attachments"));
    } finally {
      setReading(false);
    }
  };

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError("");
    try {
      const attachments = files.map(({ name, mimeType, data, size }) => ({
        name, mimeType, data, size,
      }));
      if (await onSend(draft.trim(), attachments.length ? attachments : undefined) && !pending) {
        onDraftChange("");
        updateFiles([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Failed to send"));
    } finally {
      setSending(false);
    }
  };

  const withdrawQueued = (id: string) => {
    const item = onWithdrawQueued?.(id);
    if (!item) return;
    const nextDraft = appendWithdrawnPrompt(draftRef.current, item.text);
    if (nextDraft !== draftRef.current) onDraftChange(nextDraft);
    if (item.attachments?.length) {
      const restored = item.attachments.map((file) => ({
        ...file,
        size: queuedAttachmentBytes(file),
      }));
      updateFiles([...files, ...restored]);
    }
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea || textarea.disabled) return;
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    });
  };

  const resume = async () => {
    if (continuing || sending || reading) return;
    setContinuing(true);
    setError("");
    try {
      if (await onContinue(draft.trim() || undefined)) {
        if (draft) onDraftChange("");
        updateFiles([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Failed to send"));
    } finally {
      setContinuing(false);
    }
  };

  const refreshOptions = async ({ silent = false }: { silent?: boolean } = {}) => {
    if (pending || shared || refreshingRef.current || busy || running || sending || blocked) return;
    refreshingRef.current = true;
    setRefreshing(true);
    if (!silent) setError("");
    try {
      const result = await api.refreshConversationOptions(conversationId);
      if (!result.ok) throw new Error(result.error || t("Could not refresh model list"));
    } catch (e) {
      if (!silent) {
        setError(e instanceof Error ? e.message : t("Could not refresh model list"));
      }
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
    }
  };

  // A model-unsupported prompt error usually means the Harness/gateway model
  // catalog changed. Refresh it automatically once per distinct error instead
  // of probing on every model-menu open.
  const autoRefreshErrorRef = useRef<string | null>(
    conversation.error && isModelUnsupportedError(conversation.error, conversation.errorCode)
      ? `${conversation.errorCode || ""}\u0000${conversation.error}`
      : null,
  );
  useEffect(() => {
    const error = conversation.error;
    if (!error) {
      autoRefreshErrorRef.current = null;
      return;
    }
    if (!isModelUnsupportedError(error, conversation.errorCode)) return;
    const key = `${conversation.errorCode || ""}\u0000${error}`;
    if (autoRefreshErrorRef.current === key) return;
    autoRefreshErrorRef.current = key;
    void refreshOptions({ silent: true });
    // refreshOptions is intentionally read from the current render closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.error, conversation.errorCode]);

  const cancelSpeech = () => {
    const range = speechRangeRef.current;
    speechRangeRef.current = null;
    cancelNativeSpeech();
    setSpeechPhase("idle");
    if (range) onDraftChangeRef.current(range.base);
  };

  const stopSpeech = () => {
    if (speechPhase !== "listening") return;
    setSpeechPhase("transcribing");
    stopNativeSpeech();
  };

  const startSpeech = () => {
    if (!speechSupported || !nativeSpeechAvailable()) {
      setError(speechErrorText("unavailable"));
      return;
    }
    const el = textareaRef.current;
    const base = el ? el.value : draftRef.current;
    const rawStart = el && typeof el.selectionStart === "number" ? el.selectionStart : base.length;
    const rawEnd = el && typeof el.selectionEnd === "number" ? el.selectionEnd : rawStart;
    const start = Math.max(0, Math.min(rawStart, base.length));
    const end = Math.max(start, Math.min(rawEnd, base.length));
    speechRangeRef.current = { base, start, end };
    setError("");
    setSpeechPhase("starting");
    const started = startNativeSpeech((event) => {
      const range = speechRangeRef.current;
      if (!range) return;
      if (event.type === "listening") {
        setSpeechPhase("listening");
        return;
      }
      if (event.type === "transcribing") {
        setSpeechPhase("transcribing");
        return;
      }
      if (event.type === "partial") {
        setSpeechPhase("listening");
        if (typeof event.text === "string") {
          onDraftChangeRef.current(insertSpeechText(range.base, range.start, range.end, event.text));
        }
        return;
      }
      if (event.type === "result") {
        speechRangeRef.current = null;
        clearNativeSpeechListener();
        setSpeechPhase("idle");
        const text = typeof event.text === "string" ? event.text : "";
        if (!text.trim()) {
          onDraftChangeRef.current(range.base);
          setError(t("No speech was recognized. Try again."));
          return;
        }
        onDraftChangeRef.current(insertSpeechText(range.base, range.start, range.end, text));
        const caret = range.start + text.length;
        requestAnimationFrame(() => {
          const textarea = textareaRef.current;
          if (!textarea) return;
          textarea.focus();
          textarea.setSelectionRange(caret, caret);
        });
        return;
      }
      if (event.type === "error") {
        speechRangeRef.current = null;
        clearNativeSpeechListener();
        setSpeechPhase("idle");
        onDraftChangeRef.current(range.base);
        setError(speechErrorText(event.code));
        return;
      }
      if (event.type === "cancel") {
        speechRangeRef.current = null;
        clearNativeSpeechListener();
        setSpeechPhase("idle");
        onDraftChangeRef.current(range.base);
      }
    });
    if (!started) {
      speechRangeRef.current = null;
      setSpeechPhase("idle");
      setError(speechErrorText("unavailable"));
    }
  };

  const toggleSpeech = () => {
    if (speechPhase === "idle") startSpeech();
    else if (speechPhase === "listening") stopSpeech();
    else cancelSpeech();
  };

  // The transcript already explains how to restore access. Keep the history readable.
  if (android && shared && (!connected || conversation.shared.mode === "read")) return null;

  return (
    <div className="composer-wrap">
      <div className="composer-inner">
        {queued.length > 0 && (
          <div className="composer-queue" role="status" aria-live="polite">
            <div className="composer-queue-title">{t("Queued ({count})", { count: queued.length })}</div>
            <div className="composer-queue-list">
              {queued.map((item) => {
                const preview = queuedPromptPreview(item);
                return (
                  <div className="composer-queue-item" key={item.id} data-queued-message={item.id}>
                    <span className="composer-queue-text" title={item.text || preview}>{preview}</span>
                    {item.attachments?.length ? (
                      <span
                        className="composer-queue-attachments"
                        data-tooltip={item.attachments.map((file) => file.name).join(", ")}
                      >
                        <Paperclip size={11} />
                        {item.attachments.length}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="composer-queue-withdraw"
                      onClick={() => withdrawQueued(item.id)}
                      disabled={reading || sending}
                      data-tooltip={t("Withdraw to input")}
                      aria-label={t("Withdraw queued message")}
                    >
                      <Undo2 size={12} />
                      <span>{t("Withdraw")}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {suggestions.popup}
        <div className={`composer${thinking ? " thinking-active" : ""}`}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes("Files")) event.preventDefault();
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            void attach(event.dataTransfer.files);
          }}>
          {files.length > 0 && (
            <>
              <div className="composer-files">
                {files.map(({ name, size, mimeType, data }, index) => {
                  const remove = () => {
                    updateFiles(files.filter((_, i) => i !== index));
                    setError("");
                  };
                  if (isImageAttachment({ mimeType })) {
                    return (
                      <div className="composer-file-image" key={index}>
                        <ConversationImage
                          className="composer-file-thumb"
                          src={"data:" + mimeType + ";base64," + data}
                          name={name}
                        />
                        <button
                          type="button"
                          className="composer-file-remove"
                          data-tooltip={t("Remove {name}", { name })}
                          aria-label={t("Remove {name}", { name })}
                          disabled={reading || sending}
                          onClick={remove}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    );
                  }
                  return (
                    <button type="button" key={index} data-tooltip={t("Remove {name}", { name })} aria-label={t("Remove {name}", { name })}
                      disabled={reading || sending}
                      onClick={remove}>
                      <Paperclip size={12} /><span>{name}</span>
                      <small>{Math.ceil(size / 1024)} KiB</small><X size={12} />
                    </button>
                  );
                })}
              </div>
              <div className="composer-hint">
                {t("Attachments will be sent to {target}", { target: conversation.hostName || harnessName })}
                {!caps?.embeddedContext && files.some((file) => file.mimeType === "text/plain") &&
                  (caps
                    ? t("; text files are sent as regular messages")
                    : t("; when embedded resources are unsupported, text files are sent as regular messages"))}
                {draft.trimStart().startsWith("/") && t("; some commands may ignore attachments")}
              </div>
            </>
          )}
          {reading && <div className="composer-hint" role="status">{t("Reading attachments…")}</div>}
          {speechBusy && (
            <div className="composer-hint composer-speech-hint" role="status">
              <span>
                {speechPhase === "starting"
                  ? t("Starting voice input…")
                  : speechPhase === "transcribing"
                    ? t("Transcribing…")
                    : t("Listening…")}
                {" · "}
                {t("Using the phone's speech service")}
              </span>
              <button
                type="button"
                className="icon-btn composer-speech-cancel"
                aria-label={t("Cancel voice input")}
                onClick={cancelSpeech}
              >
                <X size={13} />
              </button>
            </div>
          )}
          {(fileIssue || error) && (
            <div className="composer-hint" role="alert">
              {fileIssue || error}
              {!fileIssue && error && onOpenHarnessSettings && isHarnessCredentialError(error) ? (
                <button
                  type="button"
                  className="btn sm"
                  style={{ marginLeft: 8 }}
                  onClick={() => onOpenHarnessSettings(conversation.pluginId)}
                >
                  {t("Configure Harness credentials")}
                </button>
              ) : null}
              {!fileIssue && <button type="button" className="icon-btn" aria-label={t("Dismiss message")} onClick={() => setError("")}><X size={13} /></button>}
            </div>
          )}
          <textarea
            {...suggestions.textareaProps}
            ref={textareaRef}
            data-guide="message"
            rows={android ? 1 : undefined}
            enterKeyHint={android ? "enter" : undefined}
            value={draft}
            aria-label={t("Send a message to {harness}", { harness: harnessName })}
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
                ? blockedReason || t("This conversation can't continue right now")
                : connected
                ? android ? t("Message {harness}…", { harness: harnessName })
                  : pending
                    ? t("Message {harness}…", { harness: harnessName })
                    : t("Send a message to {harness}… (/ commands, @ to reference files, Shift+Enter for a new line)", { harness: harnessName })
                : t("Not connected to a server. Connect first")
            }
            disabled={blocked}
            readOnly={sending || speechBusy}
            onKeyDown={(event) => {
              if (sending || event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (android && event.key === "Enter" && !event.ctrlKey && !event.metaKey) return;
              if (suggestions.intercept(event)) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (showContinue) void resume();
                else void submit();
              }
            }}
          />
          <div className="composer-bar">
            <div className="composer-left" data-guide="options">
              <input ref={inputRef} type="file" multiple hidden accept={attachmentAccept}
                onChange={(event) => {
                  if (event.target.files) void attach(event.target.files);
                  event.target.value = "";
                  textareaRef.current?.focus();
                }} />
              <button type="button" hidden={android && Boolean(unavailable)} className="icon-btn" aria-label={t("Add attachment")}
                data-tooltip={unavailable ?? t("Add attachments (up to 4, 2 MiB total, images compressed to at most 256 KiB each, 256 KiB total for UTF-8 text)")}
                disabled={locked || Boolean(unavailable)} onClick={() => inputRef.current?.click()}>
                <Paperclip size={15} />
              </button>
              {speechSupported && (
                <button
                  type="button"
                  className={`icon-btn composer-mic-btn ${speechBusy ? "recording" : ""}`}
                  aria-label={
                    speechPhase === "listening"
                      ? t("Stop voice input")
                      : speechPhase === "idle"
                        ? t("Start voice input")
                        : t("Cancel voice input")
                  }
                  data-tooltip={
                    !speechUsable && !speechBusy
                      ? speechErrorText("unavailable")
                      : speechPhase === "listening"
                        ? t("Stop voice input")
                        : speechPhase === "idle"
                          ? `${t("Start voice input")} · ${t("Using the phone's speech service")}`
                          : t("Cancel voice input")
                  }
                  disabled={blocked || busy || reading || sending || (!speechUsable && !speechBusy)}
                  onClick={toggleSpeech}
                >
                  {speechPhase === "starting" || speechPhase === "transcribing" ? (
                    <Loader2 size={15} className="spin" />
                  ) : (
                    <Mic size={15} />
                  )}
                </button>
              )}
              {conversation.configOptions.map((option) => {
                const model = isModelOption(option);
                return (
                  <span key={option.id} data-guide={model ? "model" : /reason|think|推理|思考/i.test(`${option.id} ${option.name}`) ? "thinking" : undefined} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                    {model ? (
                      <Cpu size={12} style={{ color: "var(--muted-foreground)", marginLeft: 4 }} />
                    ) : null}
                    <Dropdown
                      className="composer-select"
                      value={option.currentValue ?? ""}
                      // Harnesses support ACP session/set_config_option mid-turn;
                      // only block while the session is still starting or the
                      // prompt submission is in flight.
                      disabled={busy || sending || blocked}
                      ariaLabel={option.name}
                      searchLabel={model ? t("Search models…") : undefined}
                      emptyLabel={model ? t("No matching models") : undefined}
                      searchAction={
                        model && !pending && !shared
                          ? {
                              label: t("Refresh model list"),
                              tooltip: refreshing
                                ? t("Refreshing model list…")
                                : t("Refresh model list"),
                              busy: refreshing,
                              disabled: busy || running || sending || blocked || refreshing,
                              onClick: () => void refreshOptions(),
                            }
                          : undefined
                      }
                      options={
                        option.choices.length === 0 && option.currentValue != null
                          ? [{ value: String(option.currentValue), label: String(option.currentValue) }]
                          : option.choices.map((choice) => dropdownChoice(choice, model && conversation.harnessKind === "dsh"))
                      }
                      onChange={(value) => onSetOption(option.id, value)}
                    />
                  </span>
                );
              })}
            </div>
            {running && !hasInput ? (
              <button
                type="button"
                className="composer-send stop"
                onClick={onCancel}
                data-tooltip={t("Stop generating")}
                aria-label={t("Stop generating")}
                disabled={conversation.cancelling}
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : showContinue ? (
              <button
                type="button"
                className="composer-send continue"
                onClick={() => void resume()}
                disabled={continuing || sending || reading || busy}
                data-tooltip={t("Continue conversation")}
                aria-label={t("Continue conversation")}
              >
                {continuing ? (
                  <Loader2 size={14} className="spin" />
                ) : (
                  <Play size={14} fill="currentColor" />
                )}
              </button>
            ) : (
              <button
                type="button"
                className="composer-send"
                data-guide="send"
                onMouseDown={android ? (event) => event.preventDefault() : undefined}
                onClick={() => void submit()}
                disabled={!canSend}
                data-tooltip={running ? t("Queue message") : t("Send")}
                aria-label={running ? t("Queue message") : t("Send message")}
              >
                {running ? <ListPlus size={14} /> : <Send size={14} />}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}, (previous, next) =>
  previous.api === next.api &&
  previous.pending === next.pending &&
  previous.disabled === next.disabled &&
  previous.draft === next.draft &&
  previous.canContinue === next.canContinue &&
  previous.connected === next.connected &&
  previous.blockedReason === next.blockedReason &&
  previous.onDraftChange === next.onDraftChange &&
  previous.onSend === next.onSend &&
  previous.queuedPrompts === next.queuedPrompts &&
  previous.onWithdrawQueued === next.onWithdrawQueued &&
  previous.onContinue === next.onContinue &&
  previous.onCancel === next.onCancel &&
  previous.onSetOption === next.onSetOption &&
  previous.listWorkspaceFiles === next.listWorkspaceFiles &&
  previous.commandsLoading === next.commandsLoading &&
  previous.conversation.status === next.conversation.status &&
  previous.conversation.cancelling === next.conversation.cancelling &&
  previous.conversation.interrupted === next.conversation.interrupted &&
  previous.conversation.harnessLabel === next.conversation.harnessLabel &&
  previous.conversation.harnessKind === next.conversation.harnessKind &&
  previous.conversation.capabilityVersion === next.conversation.capabilityVersion &&
  previous.conversation.hostSessionActive === next.conversation.hostSessionActive &&
  previous.conversation.agentInfo?.name === next.conversation.agentInfo?.name &&
  previous.conversation.agentInfo?.version === next.conversation.agentInfo?.version &&
  previous.conversation.hostName === next.conversation.hostName &&
  previous.conversation.error === next.conversation.error &&
  previous.conversation.errorCode === next.conversation.errorCode &&
  ("shared" in previous.conversation) === ("shared" in next.conversation) &&
  JSON.stringify(previous.conversation.promptCapabilities) === JSON.stringify(next.conversation.promptCapabilities) &&
  JSON.stringify(previous.conversation.availableCommands) === JSON.stringify(next.conversation.availableCommands) &&
  configOptionsEqual(previous.conversation.configOptions, next.conversation.configOptions),
);
