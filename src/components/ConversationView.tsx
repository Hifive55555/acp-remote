import {
  AlertTriangle,
  Check,
  ChevronDown,
  FolderOpen,
  Laptop,
  Loader2,
  PanelRight,
  Pencil,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionResult,
  Conversation,
  Connection,
  Message,
  PromptAttachment,
  QuestionReplyAction,
  SharedConversation,
} from "../lib/types";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { ScopedCommand } from "../lib/composer";
import { envAllowOf, envLabel, filesPathOf, shortenPath } from "../lib/format";
import { loadDraft, saveDraft } from "../lib/drafts";
import { BlockList, blocksEqual } from "./Blocks";
import { Composer } from "./Composer";
import { Dropdown } from "./Dropdown";
import { ErrorBanner } from "./ErrorBanner";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { Spinner } from "./ui";

const SUGGESTIONS = [
  "介绍一下这个项目的结构",
  "找出代码里的一个 bug 并修复",
  "为这个目录补一份 README",
];

/** Keep following the transcript while the latest content is within this many px of the bottom. */
const SCROLL_FOLLOW_THRESHOLD = 80;

/**
 * One transcript row. Memoized by content because every state snapshot hands
 * us fresh message/block objects; unchanged rows then skip React work (and
 * their Markdown blocks skip parsing).
 */
const MessageRow = memo(
  function MessageRow({ message, streaming = false }: { message: Message; streaming?: boolean }) {
    if (message.role === "system") {
      return (
        <div className="msg system">
          <div className="sys-text">{message.text}</div>
        </div>
      );
    }
    if (message.role === "user") {
      return (
        <div className="msg user">
          <div className="msg-body">
            <div className="bubble">{message.text}</div>
          </div>
        </div>
      );
    }
    return (
      <div className="msg assistant">
        <div className="msg-body">
          <BlockList blocks={message.blocks || []} streaming={streaming} />
        </div>
      </div>
    );
  },
  (previous, next) =>
    previous.streaming === next.streaming &&
    previous.message.id === next.message.id &&
    previous.message.role === next.message.role &&
    previous.message.text === next.message.text &&
    blocksEqual(previous.message.blocks, next.message.blocks),
);

/**
 * Cheap content signature of the newest message. IPC hands us a new messages
 * array every snapshot even when nothing was said, so compare a signature to
 * decide whether "new content" really arrived while the user is scrolled up.
 */
function newestMessageSignature(messages: Message[]): string {
  const last = messages[messages.length - 1];
  if (!last) return "";
  const blocks = last.blocks || [];
  const lastBlock = blocks[blocks.length - 1];
  const textLength =
    lastBlock && (lastBlock.type === "text" || lastBlock.type === "thought")
      ? lastBlock.text.length
      : 0;
  const toolStatus = lastBlock?.type === "tool" ? lastBlock.status : "";
  const planEntries = lastBlock?.type === "plan" ? lastBlock.entries.length : 0;
  return `${messages.length}:${last.id}:${last.text?.length ?? 0}:${blocks.length}:${textLength}:${toolStatus}:${planEntries}`;
}

function StatusPill({
  conversation,
  connected,
  blocked,
}: {
  conversation: Conversation;
  connected: boolean;
  blocked: boolean;
}) {
  const status = conversation.status;
  if (status === "running") {
    return (
      <span className="pill">
        <Loader2 size={11} className="spin" />
        {conversation.cancelling ? "正在停止" : "运行中"}
      </span>
    );
  }
  if (status === "syncing" || status === "syncing-back" || status === "starting") {
    return (
      <span className="pill warn">
        <Spinner size={11} />
        {status === "starting" ? "启动中" : status === "syncing" ? "同步中" : "写回中"}
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="pill err">
        <AlertTriangle size={11} />
        出错
      </span>
    );
  }
  if (blocked) {
    return (
      <span className="pill warn">
        <AlertTriangle size={11} />
        无法继续
      </span>
    );
  }
  if (status === "disconnected") {
    if (connected) {
      return (
        <span className="pill warn">
          <AlertTriangle size={11} />
          待恢复
        </span>
      );
    }
    return (
      <span className="pill err">
        <AlertTriangle size={11} />
        已断开
      </span>
    );
  }
  return (
    <span className="pill ok">
      <Check size={11} />
      就绪
    </span>
  );
}

export function ConversationView({
  api,
  pluginCommands,
  onOpenPlugins,
  conversation,
  connection,
  connections,
  onSend,
  onCancel,
  onReplyPermission,
  onReplyQuestion,
  onSetOption,
  onRename,
  onToast,
  onSwitchHost,
  previewOpen,
  previewAvailable,
  onTogglePreview,
  hasOlderMessages = false,
  onLoadOlder,
}: {
  conversation: Conversation | SharedConversation;
  connection: Connection;
  connections: Connection[];
  api: AcpRemoteBridge;
  pluginCommands: ScopedCommand[];
  onOpenPlugins: () => void;
  onSend: (text: string, attachments?: PromptAttachment[]) => Promise<ActionResult>;
  onCancel: () => Promise<ActionResult>;
  onReplyPermission: (requestId: string, optionId: string | null) => Promise<ActionResult>;
  onReplyQuestion: (
    requestId: string,
    action: QuestionReplyAction,
    content?: Record<string, unknown>,
  ) => Promise<ActionResult>;
  onSetOption: (configId: string, value: string) => Promise<ActionResult>;
  onRename?: () => void;
  onToast: (text: string, error?: boolean) => void;
  onSwitchHost: (profileId: string) => Promise<ActionResult>;
  previewOpen: boolean;
  previewAvailable: boolean;
  onTogglePreview: () => void;
  /** True when older messages exist before the loaded window. */
  hasOlderMessages?: boolean;
  /** Load and prepend the next older page (when hasOlderMessages is true). */
  onLoadOlder?: () => Promise<void> | void;
}) {
  const shared = "shared" in conversation ? conversation.shared : null;
  const conversationId = conversation.id;
  const sharedDraft = Boolean(shared);
  const [draft, setDraft] = useState(() => loadDraft(conversationId, sharedDraft));
  const [switchTarget, setSwitchTarget] = useState("");
  const [switching, setSwitching] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [hasNewContent, setHasNewContent] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const followFrameRef = useRef<number | null>(null);
  const prependAnchorRef = useRef<{
    length: number;
    firstId: string | null;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  // Scroll events fired by our own programmatic scrolling would otherwise
  // look like the user leaving the bottom (e.g. while `content-visibility`
  // updates row heights); ignore them for a short window.
  const programmaticScrollUntilRef = useRef(0);
  const lastSignatureRef = useRef("");
  // The App passes fresh inline callbacks every snapshot. The composer is
  // memoized, so its handlers must stay referentially stable and read the
  // latest props through this ref instead.
  const latestCallbacks = useRef({ onSend, onCancel, onSetOption, onToast, onRename, onOpenPlugins, onTogglePreview });
  latestCallbacks.current = { onSend, onCancel, onSetOption, onToast, onRename, onOpenPlugins, onTogglePreview };
  const handleCommand = useCallback((name: string) => {
    const actions = latestCallbacks.current;
    if (name === "plugins") actions.onOpenPlugins();
    if (name === "rename") actions.onRename?.();
    if (name === "files") actions.onTogglePreview();
    if (name === "connect") {
      void api.connectSession(conversationId).then((result) => {
        if (!result.ok) actions.onToast(result.error || "恢复会话失败", true);
        else actions.onToast("会话已连接，输入 / 查看可用命令");
      }).catch(() => actions.onToast("恢复会话失败", true));
    }
  }, [api, conversationId]);
  // Shared conversations run on the peer's machine, so their transport is the peer link,
  // not the SSH/host connection to the user's own server.
  const connected = shared ? shared.online : connection.status === "online";
  const sharedBlock = shared
    ? !shared.online
      ? `对方电脑（${shared.peerName}）当前离线，共享会话暂时无法使用`
      : shared.readOnly || shared.mode === "read"
        ? "该共享工作区为只读模式，不能发送消息继续对话"
        : null
    : null;
  const blockedReason = shared
    ? conversation.blockedReason || sharedBlock
    : conversation.blockedReason ||
      (connected ? null : "服务器未连接，请先连接服务器，或切换到其他 Host");
  const blocked = Boolean(blockedReason);
  const onlineTargets = connections.filter(
    (item) =>
      item.status === "online" &&
      item.profileId &&
      item.profileId !== conversation.profileId,
  );
  const running = conversation.status === "running";
  const busy = conversation.status === "starting";
  const harnessName = conversation.harnessLabel.split(" · ")[0] || conversation.harnessKind.toUpperCase();
  const workspacePath = shared ? shared.workspacePath : filesPathOf(conversation);
  const sharedReadOnly = Boolean(shared && (shared.readOnly || shared.mode === "read"));
  // `shared.readOnly` also becomes true while the peer is offline; use `mode` to tell
  // "shared read-only" apart from "temporarily offline".
  const sharedModeReadOnly = Boolean(shared && sharedReadOnly && shared.online);
  // Whether this machine may approve tool calls is decided by the peer's `approve`
  // setting, which the controller exposes as `shared.canApprove`. When that is false
  // the peer still confirms approvals itself; when absent we let the controller reject
  // and toast the error instead of guessing.
  const peerOwnsApproval = Boolean(
    shared && shared.canApprove === false && !sharedReadOnly && shared.online,
  );
  const permissionDisabled = Boolean(shared && (sharedReadOnly || !shared.online || peerOwnsApproval));
  const pendingQuestions = conversation.pendingQuestions ?? [];
  const permissionNote = !shared
    ? null
    : !shared.online
      ? `对方电脑（${shared.peerName}）离线，暂时无法确认工具请求`
      : sharedReadOnly
        ? "该共享工作区为只读模式，不能确认工具请求"
        : peerOwnsApproval
          ? "等待对方电脑确认工具请求（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）"
          : null;
  const questionNote = !shared
    ? null
    : !shared.online
      ? `对方电脑（${shared.peerName}）离线，暂时无法回答提问`
      : sharedReadOnly
        ? "该共享工作区为只读模式，不能回答提问"
        : peerOwnsApproval
          ? "等待对方电脑回答提问（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）"
          : null;

  const lastAssistant = useMemo(() => {
    for (let i = conversation.messages.length - 1; i >= 0; i--) {
      if (conversation.messages[i].role === "assistant") return conversation.messages[i];
    }
    return null;
  }, [conversation.messages]);

  const lastAssistantEmpty = !lastAssistant || (lastAssistant.blocks || []).length === 0;

  // `lastAssistant` is the message being streamed into when a turn is running.
  const streamingAssistantId = conversation.status === "running" ? lastAssistant?.id ?? null : null;

  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = transcriptRef.current;
    if (!el) return;
    atBottomRef.current = true;
    setShowScrollButton(false);
    setHasNewContent(false);
    programmaticScrollUntilRef.current = performance.now() + (behavior === "smooth" ? 800 : 150);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const handleTranscriptScroll = useCallback(() => {
    if (performance.now() < programmaticScrollUntilRef.current) return;
    const el = transcriptRef.current;
    if (!el) return;
    // Measured in a scroll handler (not during render/effects) to avoid
    // forcing a synchronous layout on every streamed snapshot.
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= SCROLL_FOLLOW_THRESHOLD;
    atBottomRef.current = nearBottom;
    setShowScrollButton((previous) => (previous === !nearBottom ? previous : !nearBottom));
    if (nearBottom) setHasNewContent((previous) => (previous ? false : previous));
  }, []);

  const scheduleFollowBottom = useCallback(() => {
    // Coalesce many streamed updates into one layout read per frame.
    if (followFrameRef.current !== null) return;
    followFrameRef.current = requestAnimationFrame(() => {
      followFrameRef.current = null;
      const el = transcriptRef.current;
      if (!el || !atBottomRef.current) return;
      programmaticScrollUntilRef.current = performance.now() + 150;
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    });
  }, []);

  useEffect(() => {
    const anchor = prependAnchorRef.current;
    if (
      anchor &&
      conversation.messages.length > anchor.length &&
      (conversation.messages[0]?.id ?? null) !== anchor.firstId
    ) {
      // Older messages were prepended: keep the viewport anchored on the
      // message the user was reading instead of jumping or following content.
      prependAnchorRef.current = null;
      const el = transcriptRef.current;
      if (el) {
        const delta = el.scrollHeight - anchor.scrollHeight;
        programmaticScrollUntilRef.current = performance.now() + 150;
        el.scrollTop = anchor.scrollTop + Math.max(0, delta);
      }
      lastSignatureRef.current = newestMessageSignature(conversation.messages);
      return;
    }
    const signature = newestMessageSignature(conversation.messages);
    const contentChanged = signature !== lastSignatureRef.current;
    lastSignatureRef.current = signature;
    if (!atBottomRef.current) {
      // The user scrolled up: leave their position alone and let them know.
      setShowScrollButton(true);
      if (contentChanged) setHasNewContent(true);
      return;
    }
    scheduleFollowBottom();
  }, [conversation.messages, scheduleFollowBottom]);

  useEffect(() => {
    if (atBottomRef.current) {
      scheduleFollowBottom();
    } else if (conversation.pendingPermission || pendingQuestions.length > 0) {
      // An interaction card is waiting below the fold.
      setShowScrollButton(true);
      setHasNewContent(true);
    }
  }, [conversation.pendingPermission, conversation.status, pendingQuestions, scheduleFollowBottom]);

  useEffect(
    () => () => {
      if (followFrameRef.current !== null) cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = null;
    },
    [],
  );

  const handleSend = useCallback(async (text: string, attachments?: PromptAttachment[]): Promise<boolean> => {
    const result = await latestCallbacks.current.onSend(text, attachments);
    if (!result.ok) {
      latestCallbacks.current.onToast(result.error || "发送失败", true);
      return false;
    }
    return true;
  }, []);

  const handleDraftChange = useCallback(
    (value: string) => {
      setDraft(value);
      saveDraft(conversationId, value, sharedDraft);
    },
    [conversationId, sharedDraft],
  );

  const handleCancel = useCallback(() => {
    void latestCallbacks.current.onCancel().then((result) => {
      if (!result.ok) latestCallbacks.current.onToast(result.error || "停止失败", true);
    });
  }, []);

  const handleSetOption = useCallback((configId: string, value: string) => {
    void latestCallbacks.current.onSetOption(configId, value).then((result) => {
      if (!result.ok) latestCallbacks.current.onToast(result.error || "设置失败", true);
    });
  }, []);

  const handleLoadOlder = useCallback(async () => {
    if (!onLoadOlder || loadingOlder) return;
    const el = transcriptRef.current;
    prependAnchorRef.current = {
      length: conversation.messages.length,
      firstId: conversation.messages[0]?.id ?? null,
      scrollHeight: el?.scrollHeight ?? 0,
      scrollTop: el?.scrollTop ?? 0,
    };
    setLoadingOlder(true);
    try {
      await onLoadOlder();
    } finally {
      setLoadingOlder(false);
    }
  }, [onLoadOlder, loadingOlder, conversation.messages]);

  const handleSwitchHost = async () => {
    if (!switchTarget || switching) return;
    setSwitching(true);
    try {
      await onSwitchHost(switchTarget);
    } finally {
      setSwitching(false);
    }
  };

  return (
    <>
      <header className="main-header">
        <div className="header-left">
          <div style={{ minWidth: 0 }}>
            <div className="header-title-row">
              <h1 className="header-title" title={conversation.title}>
                {conversation.title}
              </h1>
              {!shared && onRename ? (
                <button
                  type="button"
                  className="icon-btn header-rename-btn"
                  title="重命名会话"
                  aria-label="重命名会话"
                  onClick={onRename}
                >
                  <Pencil size={13} />
                </button>
              ) : null}
            </div>
            <div className="header-meta">
              <span>{conversation.harnessLabel}</span>
              <span className="dot">·</span>
              <span className="header-path-wrap" title={workspacePath}>
                <FolderOpen size={11} />
                <span className="header-path">{shortenPath(workspacePath, 38)}</span>
              </span>
              <span className="dot">·</span>
              {shared ? (
                <>
                  <span>来自 {shared.peerName}</span>
                  <span className="dot">·</span>
                  <span>{shared.workspaceName}</span>
                  <span className="dot">·</span>
                  <span>
                    {sharedModeReadOnly || shared.mode === "read" ? "共享 · 只读" : "共享 · 可继续"}
                    {shared.online ? "" : " · 离线"}
                  </span>
                </>
              ) : (
                <>
                  <span>{conversation.hostName}</span>
                  <span className="dot">·</span>
                  <span>
                    {conversation.local
                      ? "本机 · 工作区与环境统一"
                      : `文件 ${conversation.filesSide === "B" ? "B" : "A"} · ${envLabel(envAllowOf(conversation))}`}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="header-right">
          {shared ? (
            <span className="pill shared-pill">
              <Laptop size={11} />
              {shared.peerName}
            </span>
          ) : null}
          <StatusPill conversation={conversation} connected={connected} blocked={blocked} />
          {!previewOpen ? (
            <button
              type="button"
              className="icon-btn preview-toggle-btn"
              title={previewAvailable ? "打开文件预览" : "窗口宽度不足，无法打开文件预览"}
              aria-label="打开文件预览"
              aria-expanded={false}
              disabled={!previewAvailable}
              onClick={onTogglePreview}
            >
              <PanelRight size={16} />
            </button>
          ) : null}
        </div>
      </header>

      <div className="transcript-wrap">
        <div className="transcript" ref={transcriptRef} onScroll={handleTranscriptScroll}>
          <div className="transcript-inner">
          {hasOlderMessages && onLoadOlder ? (
            <div className="load-older-row">
              <button
                type="button"
                className="btn sm"
                onClick={() => void handleLoadOlder()}
                disabled={loadingOlder}
              >
                {loadingOlder ? <Spinner size={12} /> : null}
                {loadingOlder ? "正在加载更早的消息…" : "加载更早的消息"}
              </button>
            </div>
          ) : null}
          {conversation.messages.length === 0 ? (
            <div style={{ textAlign: "center", padding: "44px 0 20px" }}>
              <div style={{ fontSize: "calc(15px * var(--ui-font-scale, 1))", fontWeight: 620, marginBottom: 4 }}>
                和 {harnessName} 开始对话
              </div>
              <div style={{ fontSize: "calc(12.5px * var(--ui-font-scale, 1))", color: "var(--muted-foreground)", marginBottom: 16 }}>
                本次会话的工作区：<span style={{ fontFamily: "var(--font-mono)" }}>{shortenPath(workspacePath, 48)}</span>
              </div>
              <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                {SUGGESTIONS.map((text) => (
                  <button
                    key={text}
                    className="btn sm"
                    onClick={() => setDraft(text)}
                    disabled={!connected || busy || blocked}
                  >
                    {text}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {conversation.messages.map((message) => (
            <MessageRow
              key={message.id}
              message={message}
              streaming={message.id === streamingAssistantId}
            />
          ))}

          {running && lastAssistantEmpty && !conversation.pendingPermission && pendingQuestions.length === 0 ? (
            <div className="msg assistant">
              <div className="msg-body">
                <div className="typing">
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span style={{ marginLeft: 4 }}>{conversation.cancelling ? "正在停止…" : "思考中…"}</span>
                </div>
              </div>
            </div>
          ) : null}

          {conversation.pendingPermission ? (
            <PermissionCard
              permission={conversation.pendingPermission}
              disabled={permissionDisabled}
              note={permissionNote}
              onReply={async (optionId) => {
                const result = await onReplyPermission(
                  conversation.pendingPermission!.requestId,
                  optionId,
                );
                if (!result.ok) onToast(result.error || "回复权限请求失败", true);
              }}
            />
          ) : null}

          {pendingQuestions.map((question) => (
            <QuestionCard
              key={question.requestId}
              question={question}
              disabled={permissionDisabled}
              note={questionNote}
              onReply={async (action, content) => {
                const result = await onReplyQuestion(question.requestId, action, content);
                if (!result.ok) onToast(result.error || "回答提问失败", true);
              }}
            />
          ))}

          {conversation.error ? (
            <ErrorBanner
              error={conversation.error}
              errorCode={conversation.errorCode}
              info={conversation.errorInfo}
            />
          ) : null}

          {blockedReason ? (
            <div className="banner warn">
              <AlertTriangle size={14} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ wordBreak: "break-word" }}>{blockedReason}</div>
                {!shared && !connected ? (
                  onlineTargets.length > 0 ? (
                    <div
                      style={{
                        display: "flex",
                        gap: 8,
                        marginTop: 8,
                        flexWrap: "wrap",
                        alignItems: "center",
                      }}
                    >
                      <Dropdown
                        className="select"
                        style={{ width: 280, maxWidth: "100%" }}
                        value={switchTarget}
                        disabled={switching || running}
                        ariaLabel="选择要切换到的 Host"
                        placeholder="选择要切换到的 Host…"
                        options={onlineTargets.map((item) => ({
                          value: item.profileId!,
                          label: item.local
                            ? item.label || "本机 (localhost)"
                            : `${item.info?.hostname || item.label || item.profileId}${
                                item.label && item.info?.hostname && item.label !== item.info.hostname
                                  ? ` · ${item.label}`
                                  : ""
                              }`,
                        }))}
                        onChange={setSwitchTarget}
                      />
                      <button
                        className="btn sm primary"
                        onClick={() => void handleSwitchHost()}
                        disabled={!switchTarget || switching || running}
                      >
                        {switching ? <Spinner size={12} /> : null}
                        切换 Host
                      </button>
                    </div>
                  ) : (
                    <div style={{ marginTop: 6, fontSize: "calc(12.5px * var(--ui-font-scale, 1))" }}>
                      当前没有其他在线的 Host。请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」中连接一个服务器。
                    </div>
                  )
                ) : null}
              </div>
            </div>
          ) : null}

          {!shared &&
          !blockedReason &&
          conversation.status === "disconnected" &&
          !conversation.error ? (
            <div className="banner warn">
              <AlertTriangle size={14} />
              <div>
                {connected
                  ? "远程会话已结束，当前处于暂停状态。发送消息会自动恢复这个远程会话；若无法恢复，将自动新建一个会话。"
                  : "与服务器的连接已断开，当前会话处于暂停状态。请在左侧重新连接服务器；重连后发送消息会自动恢复这个远程会话。"}
              </div>
            </div>
          ) : null}
          </div>
        </div>
        {showScrollButton ? (
          <button
            type="button"
            className="btn sm scroll-bottom-btn"
            onClick={() => scrollToBottom("smooth")}
            aria-label="回到底部"
          >
            <ChevronDown size={13} />
            {hasNewContent ? "有新内容 · 回到底部" : "回到底部"}
          </button>
        ) : null}
      </div>

      <Composer
        key={conversation.profileId}
        api={api}
        pluginCommands={pluginCommands}
        onCommand={handleCommand}
        canRename={!shared && !!onRename}
        canPreview={previewAvailable || previewOpen}
        conversation={conversation}
        disabled={!connected || blocked}
        blockedReason={blockedReason}
        draft={draft}
        onDraftChange={handleDraftChange}
        onSend={handleSend}
        onCancel={handleCancel}
        onSetOption={handleSetOption}
        connected={connected}
      />
    </>
  );
}
