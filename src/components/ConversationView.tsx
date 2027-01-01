import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  FolderOpen,
  Laptop,
  Loader2,
  PanelRight,
  Pencil,
  Terminal,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, TouchEvent, WheelEvent } from "react";
import type {
  ActionResult,
  Conversation,
  Connection,
  Message,
  MessageAttachment,
  PromptAttachment,
  QuestionReplyAction,
  SharedConversation,
} from "../lib/types";
import type { AcpRemoteBridge } from "../lib/bridge";
import { envAllowOf, envLabel, filesPathOf, shortenPath } from "../lib/format";
import { loadDraft, saveDraft } from "../lib/drafts";
import { t } from "../lib/i18n";
import type { QueuedPrompt } from "../lib/message-queue";
import { connectionDisplayName } from "../lib/profiles";
import { BlockList, blocksEqual } from "./Blocks";
import { Fragment } from "react";
import { PeerActions } from "./PeerActions";
import { Composer } from "./Composer";
import { ConversationMetrics } from "./ConversationMetrics";
import { Dropdown } from "./Dropdown";
import { ErrorBanner, isHarnessCredentialError } from "./ErrorBanner";
import { hasRichMarkdown, MarkdownBlock } from "./MarkdownBlock";
import { PermissionCard } from "./PermissionCard";
import { QuestionCard } from "./QuestionCard";
import { SessionTodoList } from "./SessionTodoList";
import { Spinner } from "./ui";
import { TurnPicker, TURN_PICKER_CLOSE_MS } from "./TurnPicker";
import { TurnActions } from "./TurnActions";
import { TurnUsageModal } from "./TurnUsageModal";
import { UserMessageAttachments } from "./UserMessageAttachments";
import { ImageGalleryProvider } from "./ConversationImage";
import {
  messageAttachmentsEqual,
  messageTextWithoutAttachmentLines,
} from "../lib/attachments";
import { groupTranscriptTurns, type TranscriptTurn } from "../lib/turn";
import { latestSessionTodoItems } from "../lib/session-todo";
import {
  INITIAL_SCROLL_SETTLE_MS,
  INITIAL_SCROLL_SETTLE_QUIET_MS,
  LOAD_OLDER_THRESHOLD,
  PROGRAMMATIC_SCROLL_GRACE_MS,
  SCROLL_FOLLOW_THRESHOLD,
  SMOOTH_SCROLL_GRACE_MS,
  isTranscriptFollowActive,
  isTranscriptScrollingUp,
  shouldHandleTranscriptScroll,
} from "../lib/transcript-scroll";
import {
  collectTurnPickerItems,
  isTurnPickerLinkTarget,
  turnPickerAnchorFromRect,
  type TurnPickerAnchor,
} from "../lib/turn-picker";

const SUGGESTIONS = [
  "Explain this project's structure",
  "Find and fix a bug in the code",
  "Write a README for this directory",
];

/**
 * One transcript row. Memoized by content because every state snapshot hands
 * us fresh message/block objects; unchanged rows then skip React work (and
 * their Markdown blocks skip parsing).
 */
const MessageRow = memo(
  function MessageRow({
    message,
    conversationId,
    api,
    onOpenAttachment,
    turnPickerActive,
    onUserMessageContextMenu,
  }: {
    message: Message;
    conversationId: string;
    api: AcpRemoteBridge;
    onOpenAttachment: (attachment: MessageAttachment) => void;
    turnPickerActive: boolean;
    onUserMessageContextMenu: (messageId: string, anchor: TurnPickerAnchor) => void;
  }) {
    if (message.role === "system") {
      return (
        <div className="msg system" data-message-id={message.id}>
          <div className="sys-text">{message.text}</div>
        </div>
      );
    }
    if (message.role === "user") {
      const attachments = message.attachments ?? [];
      const body = messageTextWithoutAttachmentLines(message.text, attachments);
      const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
        if (isTurnPickerLinkTarget(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        const anchorTarget =
          event.currentTarget.querySelector<HTMLElement>(".msg-body") ??
          event.currentTarget;
        const rect = anchorTarget.getBoundingClientRect();
        onUserMessageContextMenu(
          message.id,
          turnPickerAnchorFromRect({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          }),
        );
      };
      if (message.slashCommand) {
        return (
          <div
            className={`msg command${turnPickerActive ? " turn-picker-source" : ""}`}
            data-message-id={message.id}
            onContextMenu={handleContextMenu}
          >
            <div className="msg-body">
              {body ? (
                <div className="command-line">
                  <Terminal size={12} aria-hidden="true" />
                  <span className="command-text">{body}</span>
                </div>
              ) : null}
              {attachments.length > 0 ? (
                <UserMessageAttachments
                  api={api}
                  conversationId={conversationId}
                  attachments={attachments}
                  onOpen={onOpenAttachment}
                />
              ) : null}
            </div>
          </div>
        );
      }
      return (
        <div
          className={`msg user${turnPickerActive ? " turn-picker-source" : ""}`}
          data-message-id={message.id}
          onContextMenu={handleContextMenu}
        >
          <div className="msg-body">
            {body ? (
              <div className="bubble">
                {hasRichMarkdown(body) ? <MarkdownBlock text={body} /> : body}
              </div>
            ) : null}
            {attachments.length > 0 ? (
              <UserMessageAttachments
                api={api}
                conversationId={conversationId}
                attachments={attachments}
                onOpen={onOpenAttachment}
              />
            ) : null}
          </div>
        </div>
      );
    }
    return (
      <div className="msg assistant" data-message-id={message.id}>
        <div className="msg-body">
          <BlockList
            blocks={message.blocks || []}
            api={api}
            conversationId={conversationId}
          />
        </div>
      </div>
    );
  },
  (previous, next) =>
    previous.message.id === next.message.id &&
    previous.message.role === next.message.role &&
    previous.message.text === next.message.text &&
    previous.message.slashCommand === next.message.slashCommand &&
    blocksEqual(previous.message.blocks, next.message.blocks) &&
    messageAttachmentsEqual(previous.message.attachments, next.message.attachments) &&
    previous.conversationId === next.conversationId &&
    previous.api === next.api &&
    previous.onOpenAttachment === next.onOpenAttachment &&
    previous.turnPickerActive === next.turnPickerActive &&
    previous.onUserMessageContextMenu === next.onUserMessageContextMenu,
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
  const compactionState =
    lastBlock?.type === "compaction"
      ? `${lastBlock.id ?? ""}:${lastBlock.status}:${lastBlock.trigger ?? ""}:${lastBlock.summary?.length ?? 0}:${lastBlock.error?.length ?? 0}:${lastBlock.items ?? ""}:${lastBlock.tokens ?? ""}:${lastBlock.preTokens ?? ""}:${lastBlock.postTokens ?? ""}:${lastBlock.durationMs ?? ""}`
      : "";
  const imageLength =
    lastBlock?.type === "image"
      ? (lastBlock.attachmentId?.length ?? 0) + (lastBlock.data?.length ?? 0)
      : 0;
  return `${messages.length}:${last.id}:${last.text?.length ?? 0}:${blocks.length}:${textLength}:${toolStatus}:${planEntries}:${compactionState}:${imageLength}`;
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
        {conversation.cancelling ? t("Stopping") : t("Running")}
      </span>
    );
  }
  if (status === "syncing" || status === "syncing-back" || status === "starting") {
    return (
      <span className="pill warn">
        <Spinner size={11} />
        {status === "starting" ? t("Starting") : status === "syncing" ? t("Syncing") : t("Writing back")}
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="pill err">
        <AlertTriangle size={11} />
        {t("Error")}
      </span>
    );
  }
  if (blocked) {
    return (
      <span className="pill warn">
        <AlertTriangle size={11} />
        {t("Cannot continue")}
      </span>
    );
  }
  if (status === "disconnected") {
    if (connected) {
      return (
        <span className="pill warn">
          <AlertTriangle size={11} />
          {t("Waiting to resume")}
        </span>
      );
    }
    return (
      <span className="pill err">
        <AlertTriangle size={11} />
        {t("Disconnected")}
      </span>
    );
  }
  return (
    <span className="pill ok">
      <Check size={11} />
      {t("Ready")}
    </span>
  );
}

export function ConversationView({
  api,
  conversation,
  connection,
  connections,
  onSend,
  queuedPrompts,
  onWithdrawQueued,
  onContinue,
  onCancel,
  onReplyPermission,
  onReplyQuestion,
  onSetOption,
  onRename,
  onToast,
  onSwitchHost,
  onOpenHarnessSettings,
  previewOpen,
  previewAvailable,
  onTogglePreview,
  previewShortcut,
  onOpenAttachment,
  hasOlderMessages = false,
  onForkTurn,
  onOpenTurnChanges,
  onLoadOlder,
}: {
  conversation: Conversation | SharedConversation;
  connection: Connection;
  connections: Connection[];
  api: AcpRemoteBridge;
  onSend: (text: string, attachments?: PromptAttachment[]) => Promise<ActionResult>;
  /** Follow-up messages queued while the current turn is running. */
  queuedPrompts?: QueuedPrompt[];
  onWithdrawQueued?: (id: string) => QueuedPrompt | null;
  onContinue: (text?: string) => Promise<ActionResult>;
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
  onOpenHarnessSettings?: (pluginId?: string) => void;
  previewOpen: boolean;
  previewAvailable: boolean;
  onTogglePreview: () => void;
  previewShortcut?: string;
  /** Open a sent message attachment in the right preview sidebar. */
  onOpenAttachment?: (attachment: MessageAttachment) => void;
  /** True when older messages exist before the loaded window. */
  hasOlderMessages?: boolean;
  /** Load and prepend the next older page (when hasOlderMessages is true). */
  onForkTurn?: (messageId: string) => Promise<ActionResult>;
  onOpenTurnChanges?: (turnId: string) => void;
  onLoadOlder?: () => Promise<void> | void;
}) {
  const shared = "shared" in conversation ? conversation.shared : null;
  const actions = conversation.peerActions || [];
  const messageActions = actions.filter(a => a.placement === "message");
  const conversationId = conversation.id;
  const sharedDraft = Boolean(shared);
  const [draft, setDraft] = useState(() => loadDraft(conversationId, sharedDraft));
  const [switchTarget, setSwitchTarget] = useState("");
  const [switching, setSwitching] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [hasNewContent, setHasNewContent] = useState(false);
  const [usageTurn, setUsageTurn] = useState<TranscriptTurn | null>(null);
  const [forkingTurn, setForkingTurn] = useState<string | null>(null);
  const [turnPicker, setTurnPicker] = useState<{
    messageId: string;
    anchor: TurnPickerAnchor;
    closing: boolean;
  } | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const followFrameRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const wasRunningRef = useRef(false);
  const initialSettleRef = useRef(false);
  const initialSettleDeadlineRef = useRef(0);
  const initialSettleQuietUntilRef = useRef(0);
  const initialSettleTimerRef = useRef<number | null>(null);
  const turnPickerSettleTimerRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const prependAnchorRef = useRef<{
    length: number;
    firstId: string | null;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const loadingOlderRef = useRef(false);
  const loadOlderRef = useRef<(() => Promise<void>) | null>(null);
  // Scroll events fired by our own programmatic scrolling would otherwise
  // look like the user leaving the bottom (e.g. while `content-visibility`
  // updates row heights); ignore them for a short window.
  const programmaticScrollUntilRef = useRef(0);
  const lastSignatureRef = useRef("");
  // The App passes fresh inline callbacks every snapshot. The composer is
  // memoized, so its handlers must stay referentially stable and read the
  // latest props through this ref instead.
  const latestCallbacks = useRef({
    onSend,
    onWithdrawQueued,
    onContinue,
    onCancel,
    onSetOption,
    onToast,
    onOpenAttachment,
  });
  latestCallbacks.current = {
    onSend,
    onWithdrawQueued,
    onContinue,
    onCancel,
    onSetOption,
    onToast,
    onOpenAttachment,
  };
  // Shared conversations run on the peer's machine, so their transport is the peer link,
  // not the SSH/host connection to the user's own server.
  const connected = shared ? shared.online : connection.status === "online";
  const credentialError = conversation.error || "";
  const needsHarnessCredentials = Boolean(
    !shared && isHarnessCredentialError(credentialError, conversation.errorInfo),
  );
  const sharedBlock = shared
    ? !shared.online
      ? t("Peer computer ({peer}) is offline; this shared conversation is temporarily unavailable", { peer: shared.peerName })
      : shared.readOnly || shared.mode === "read"
        ? t("This shared workspace is read-only; you can't send messages to continue the conversation")
        : null
    : null;
  const blockedReason = shared
    ? conversation.blockedReason || sharedBlock
    : conversation.blockedReason ||
      (connected ? null : t("Server not connected. Connect to a server first, or switch to another Host"));
  const blocked = Boolean(blockedReason);
  const onlineTargets = connections.filter(
    (item) =>
      item.status === "online" &&
      item.profileId &&
      item.profileId !== conversation.profileId,
  );
  const running = conversation.status === "running";
  // Auto-follow is only active while a turn streams; read the latest value
  // from async callbacks (rAF/ResizeObserver) without re-subscribing them.
  runningRef.current = running;
  const busy = conversation.status === "starting";
  const continuationUnavailable =
    conversation.continuationUnavailable === true ||
    conversation.errorInfo?.kind === "continuation-unavailable";
  const canContinue =
    !shared &&
    !running &&
    !busy &&
    !continuationUnavailable &&
    (Boolean(conversation.interrupted) ||
      conversation.status === "disconnected" ||
      conversation.status === "error" ||
      !connected);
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
      ? t("Peer computer ({peer}) is offline; tool requests can't be confirmed right now", { peer: shared.peerName })
      : sharedReadOnly
        ? t("This shared workspace is read-only; tool requests can't be confirmed")
        : peerOwnsApproval
          ? t("Waiting for the peer computer to confirm the tool request (on the peer computer, set this computer to \"Allow peer to approve tools\" under \"Nearby computers\")")
          : null;
  const questionNote = !shared
    ? null
    : !shared.online
      ? t("Peer computer ({peer}) is offline; questions can't be answered right now", { peer: shared.peerName })
      : sharedReadOnly
        ? t("This shared workspace is read-only; questions can't be answered")
        : peerOwnsApproval
          ? t("Waiting for the peer computer to answer the question (on the peer computer, set this computer to \"Allow peer to approve tools\" under \"Nearby computers\")")
          : null;

  const lastAssistant = useMemo(() => {
    for (let i = conversation.messages.length - 1; i >= 0; i--) {
      if (conversation.messages[i].role === "assistant") return conversation.messages[i];
    }
    return null;
  }, [conversation.messages]);

  const lastAssistantEmpty = !lastAssistant || (lastAssistant.blocks || []).length === 0;
  const turns = useMemo(
    () =>
      groupTranscriptTurns(conversation.messages, {
        running,
        interrupted: Boolean(conversation.interrupted),
      }),
    [conversation.messages, running, conversation.interrupted],
  );
  const liveUsageTurn = usageTurn
    ? turns.find((turn) => turn.anchorMessageId === usageTurn.anchorMessageId) ?? usageTurn
    : null;
  const lastTurnKey = turns.at(-1)?.key ?? null;

  const handleForkTurn = useCallback(
    async (messageId: string) => {
      if (!onForkTurn || forkingTurn) return;
      setForkingTurn(messageId);
      try {
        const result = await onForkTurn(messageId);
        if (!result.ok) onToast(result.error || t("Failed to fork conversation"), true);
      } finally {
        setForkingTurn(null);
      }
    },
    [onForkTurn, forkingTurn, onToast],
  );
  const todoEntries = useMemo(
    () => latestSessionTodoItems(conversation.messages),
    [conversation.messages],
  );
  const turnPickerItems = useMemo(
    () => collectTurnPickerItems(conversation.messages),
    [conversation.messages],
  );

  const finishInitialSettle = useCallback(() => {
    initialSettleRef.current = false;
    if (initialSettleTimerRef.current !== null) {
      window.clearTimeout(initialSettleTimerRef.current);
      initialSettleTimerRef.current = null;
    }
  }, []);

  const pinToBottomInstant = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_GRACE_MS;
    el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const extendInitialSettle = useCallback(() => {
    if (!initialSettleRef.current) return;
    initialSettleQuietUntilRef.current =
      performance.now() + INITIAL_SCROLL_SETTLE_QUIET_MS;
    if (initialSettleTimerRef.current !== null) return;
    const tick = () => {
      initialSettleTimerRef.current = null;
      if (!initialSettleRef.current) return;
      const now = performance.now();
      const until = Math.max(
        initialSettleDeadlineRef.current,
        initialSettleQuietUntilRef.current,
      );
      if (now < until) {
        initialSettleTimerRef.current = window.setTimeout(tick, until - now);
        return;
      }
      finishInitialSettle();
    };
    const until = Math.max(
      initialSettleDeadlineRef.current,
      initialSettleQuietUntilRef.current,
    );
    initialSettleTimerRef.current = window.setTimeout(
      tick,
      Math.max(0, until - performance.now()),
    );
  }, [finishInitialSettle]);

  // Entering a conversation starts at the newest message before the first
  // paint (the viewer is keyed by conversation id in App). Keep it pinned
  // briefly afterwards so late layout changes (content-visibility row
  // estimates, fonts, images) do not leave the viewport above the latest page.
  useLayoutEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    atBottomRef.current = true;
    initialSettleRef.current = true;
    initialSettleDeadlineRef.current =
      performance.now() + INITIAL_SCROLL_SETTLE_MS;
    setShowScrollButton(false);
    setHasNewContent(false);
    pinToBottomInstant();
    lastSignatureRef.current = newestMessageSignature(conversation.messages);
    extendInitialSettle();
    const frame = requestAnimationFrame(() => {
      if (!initialSettleRef.current || !atBottomRef.current) return;
      pinToBottomInstant();
    });
    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!initialSettleRef.current || !atBottomRef.current) return;
        pinToBottomInstant();
        extendInitialSettle();
      });
    }
    return () => cancelAnimationFrame(frame);
  }, [extendInitialSettle, pinToBottomInstant]);

  const stopFollowing = useCallback(() => {
    finishInitialSettle();
    if (followFrameRef.current !== null) {
      cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = null;
    }
    atBottomRef.current = false;
    setShowScrollButton(true);
  }, [finishInitialSettle]);

  const closeTurnPicker = useCallback(() => {
    setTurnPicker((current) =>
      current && !current.closing ? { ...current, closing: true } : current,
    );
  }, []);

  const handleUserMessageContextMenu = useCallback(
    (messageId: string, anchor: TurnPickerAnchor) => {
      setTurnPicker((current) => {
        if (current) {
          return current.closing ? current : { ...current, closing: true };
        }
        return { messageId, anchor, closing: false };
      });
    },
    [],
  );

  useEffect(() => {
    if (!turnPicker?.closing) return;
    const timer = window.setTimeout(() => {
      setTurnPicker((current) => (current?.closing ? null : current));
    }, TURN_PICKER_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [turnPicker?.closing]);

  const handleTurnPickerSelect = useCallback(
    (messageId: string) => {
      const el = transcriptRef.current;
      if (!el) return;
      const target = Array.from(
        el.querySelectorAll<HTMLElement>("[data-message-id]"),
      ).find((node) => node.dataset.messageId === messageId);
      if (!target) return;
      stopFollowing();
      const containerRect = el.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const top = Math.max(
        0,
        Math.min(
          maxTop,
          el.scrollTop +
            (targetRect.top - containerRect.top) -
            (el.clientHeight - targetRect.height) / 2,
        ),
      );
      programmaticScrollUntilRef.current =
        performance.now() + SMOOTH_SCROLL_GRACE_MS + 200;
      el.scrollTo({ top, behavior: "smooth" });
      if (turnPickerSettleTimerRef.current !== null) {
        window.clearTimeout(turnPickerSettleTimerRef.current);
      }
      turnPickerSettleTimerRef.current = window.setTimeout(() => {
        turnPickerSettleTimerRef.current = null;
        // content-visibility rows above the target may have expanded while
        // scrolling; re-center the target once layout has settled.
        const currentContainer = el.getBoundingClientRect();
        const currentTarget = target.getBoundingClientRect();
        const drift =
          currentTarget.top +
          currentTarget.height / 2 -
          (currentContainer.top + currentContainer.height / 2);
        if (Math.abs(drift) > 1) {
          el.scrollBy({ top: drift, behavior: "instant" });
        }
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (distance <= SCROLL_FOLLOW_THRESHOLD) {
          atBottomRef.current = true;
          setShowScrollButton(false);
          setHasNewContent(false);
        }
      }, SMOOTH_SCROLL_GRACE_MS + 100);
    },
    [stopFollowing],
  );

  useEffect(
    () => () => {
      if (turnPickerSettleTimerRef.current !== null) {
        window.clearTimeout(turnPickerSettleTimerRef.current);
        turnPickerSettleTimerRef.current = null;
      }
    },
    [],
  );

  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = transcriptRef.current;
    if (!el) return;
    finishInitialSettle();
    atBottomRef.current = true;
    setShowScrollButton(false);
    setHasNewContent(false);
    programmaticScrollUntilRef.current =
      performance.now() +
      (behavior === "smooth" ? SMOOTH_SCROLL_GRACE_MS : PROGRAMMATIC_SCROLL_GRACE_MS);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, [finishInitialSettle]);

  const handleTranscriptScroll = useCallback(() => {
    const el = transcriptRef.current;
    if (!el) return;
    // Measured in a scroll handler (not during render/effects) to avoid
    // forcing a synchronous layout on every streamed snapshot.
    const scrollTop = el.scrollTop;
    const previousScrollTop = lastScrollTopRef.current;
    lastScrollTopRef.current = scrollTop;
    const distance = el.scrollHeight - scrollTop - el.clientHeight;
    const nearBottom = distance <= SCROLL_FOLLOW_THRESHOLD;
    const scrollingUp = isTranscriptScrollingUp(scrollTop, previousScrollTop);
    if (
      !shouldHandleTranscriptScroll({
        now: performance.now(),
        programmaticUntil: programmaticScrollUntilRef.current,
        scrollingUp,
        nearBottom,
      })
    ) {
      return;
    }
    atBottomRef.current = nearBottom;
    if (!nearBottom) finishInitialSettle();
    setShowScrollButton((previous) => (previous === !nearBottom ? previous : !nearBottom));
    if (nearBottom) setHasNewContent((previous) => (previous ? false : previous));
    if (scrollTop <= LOAD_OLDER_THRESHOLD) {
      void loadOlderRef.current?.();
    }
  }, [finishInitialSettle]);

  const handleTranscriptWheel = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (event.deltaY >= 0) return;
      finishInitialSettle();
      const el = transcriptRef.current;
      if (!el || el.scrollTop <= 0) return;
      stopFollowing();
    },
    [finishInitialSettle, stopFollowing],
  );

  const handleTranscriptTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = event.touches[0]?.clientY ?? null;
  }, []);

  const handleTranscriptTouchMove = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      const startY = touchStartYRef.current;
      const currentY = event.touches[0]?.clientY;
      if (startY === null || currentY === undefined) return;
      const el = transcriptRef.current;
      if (!el) return;
      // Pulling the finger down reveals older content; stop following so the
      // next streamed chunk does not snap the transcript back to the bottom.
      if (currentY - startY > 4) {
        finishInitialSettle();
        if (el.scrollTop > 0) stopFollowing();
      }
    },
    [finishInitialSettle, stopFollowing],
  );

  const scheduleFollowBottom = useCallback(() => {
    // Coalesce many streamed updates into one layout read per frame.
    if (
      !isTranscriptFollowActive({
        running: runningRef.current,
        atBottom: atBottomRef.current,
        settling: initialSettleRef.current,
      })
    ) {
      return;
    }
    if (followFrameRef.current !== null) return;
    followFrameRef.current = requestAnimationFrame(() => {
      followFrameRef.current = null;
      const el = transcriptRef.current;
      if (
        !el ||
        !isTranscriptFollowActive({
          running: runningRef.current,
          atBottom: atBottomRef.current,
          settling: initialSettleRef.current,
        })
      ) {
        return;
      }
      programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_GRACE_MS;
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    });
  }, []);

  // Drop any queued follow-scroll frame as soon as streaming ends. The
  // initial-open settle also ends so later layout changes cannot pull a
  // just-finished session back to the bottom.
  useEffect(() => {
    if (running) {
      wasRunningRef.current = true;
      return;
    }
    if (wasRunningRef.current) {
      wasRunningRef.current = false;
      finishInitialSettle();
    }
    if (followFrameRef.current !== null) {
      cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = null;
    }
  }, [running, finishInitialSettle]);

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
        programmaticScrollUntilRef.current = performance.now() + PROGRAMMATIC_SCROLL_GRACE_MS;
        el.scrollTo({
          top: anchor.scrollTop + Math.max(0, delta),
          behavior: "instant",
        });
        lastScrollTopRef.current = el.scrollTop;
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

  // Keep the transcript pinned while streaming or during the brief initial
  // settle after opening a conversation when async content above it changes
  // height (images, syntax highlighting, font fallback, content-visibility
  // row estimates). Once the turn ends and the initial settle expires, later
  // layout changes do not snap the session back to the bottom.
  useEffect(() => {
    const el = transcriptRef.current;
    const inner = el?.firstElementChild;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!atBottomRef.current) return;
      const active = isTranscriptFollowActive({
        running: runningRef.current,
        atBottom: atBottomRef.current,
        settling: initialSettleRef.current,
      });
      if (!active) return;
      pinToBottomInstant();
      extendInitialSettle();
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [pinToBottomInstant, extendInitialSettle]);

  useEffect(
    () => () => {
      finishInitialSettle();
      if (followFrameRef.current !== null) {
        cancelAnimationFrame(followFrameRef.current);
        followFrameRef.current = null;
      }
    },
    [finishInitialSettle],
  );

  const handleSend = useCallback(async (text: string, attachments?: PromptAttachment[]): Promise<boolean> => {
    const result = await latestCallbacks.current.onSend(text, attachments);
    if (!result.ok) {
      latestCallbacks.current.onToast(result.error || t("Failed to send"), true);
      return false;
    }
    return true;
  }, []);

  const handleWithdrawQueued = useCallback((id: string): QueuedPrompt | null => {
    return latestCallbacks.current.onWithdrawQueued?.(id) ?? null;
  }, []);

  const handleContinue = useCallback(async (text?: string): Promise<boolean> => {
    const result = await latestCallbacks.current.onContinue(text);
    if (!result.ok) {
      latestCallbacks.current.onToast(result.error || t("Failed to continue"), true);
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
      if (!result.ok) latestCallbacks.current.onToast(result.error || t("Failed to stop"), true);
    });
  }, []);

  const handleOpenAttachment = useCallback((attachment: MessageAttachment) => {
    latestCallbacks.current.onOpenAttachment?.(attachment);
  }, []);

  const handleSetOption = useCallback((configId: string, value: string) => {
    void latestCallbacks.current.onSetOption(configId, value).then((result) => {
      if (!result.ok) latestCallbacks.current.onToast(result.error || t("Failed to update setting"), true);
    });
  }, []);

  const handleLoadOlder = useCallback(async () => {
    if (!onLoadOlder || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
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
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [onLoadOlder, conversation.messages]);
  loadOlderRef.current = hasOlderMessages && onLoadOlder ? handleLoadOlder : null;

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
    <ImageGalleryProvider>
      <header className="main-header">
        <div className="header-left">
          <div style={{ minWidth: 0 }}>
            <div className="header-title-row">
              <h1 className="header-title" data-tooltip={conversation.title}>
                {conversation.title}
              </h1>
              {!shared && onRename ? (
                <button
                  type="button"
                  className="icon-btn header-rename-btn"
                  data-tooltip={t("Rename conversation")}
                  aria-label={t("Rename conversation")}
                  onClick={onRename}
                >
                  <Pencil size={13} />
                </button>
              ) : null}
            </div>
            <div className="header-meta">
              <span>{conversation.harnessLabel}</span>
              <span className="dot">·</span>
              <span className="header-path-wrap" data-tooltip={workspacePath}>
                <FolderOpen size={11} />
                <span className="header-path">{shortenPath(workspacePath, 38)}</span>
              </span>
              <span className="dot">·</span>
              {shared ? (
                <>
                  <span>{t("From {peer}", { peer: shared.peerName })}</span>
                  <span className="dot">·</span>
                  <span>{shared.workspaceName}</span>
                  <span className="dot">·</span>
                  <span>
                    {sharedModeReadOnly || shared.mode === "read"
                      ? t("Shared · Read-only")
                      : t("Shared · Continue")}
                    {shared.online ? "" : ` · ${t("Offline")}`}
                  </span>
                </>
              ) : (
                <>
                  <span>{conversation.hostName}</span>
                  <span className="dot">·</span>
                  <span>
                    {conversation.local
                      ? t("Local · Workspace and environment both local")
                      : t("Files {side} · {env}", {
                          side: conversation.filesSide === "B" ? "B" : "A",
                          env: envLabel(envAllowOf(conversation)),
                        })}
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
          {conversation.archivedAt ? (
            <span className="pill archived-pill">
              <Archive size={11} aria-hidden="true" />
              {t("Archived")}
            </span>
          ) : null}
          <StatusPill conversation={conversation} connected={connected} blocked={blocked} />
          {!previewOpen ? (
            <button
              type="button"
              className="icon-btn preview-toggle-btn"
              data-tooltip={
                previewAvailable
                  ? previewShortcut
                    ? `${t("Open file preview")} · ${previewShortcut}`
                    : t("Open file preview")
                  : t("Window is too narrow to open the file preview")
              }
              aria-label={t("Open file preview")}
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
        <div
          className="transcript"
          ref={transcriptRef}
          onScroll={handleTranscriptScroll}
          onWheel={handleTranscriptWheel}
          onTouchStart={handleTranscriptTouchStart}
          onTouchMove={handleTranscriptTouchMove}
          onPointerDown={finishInitialSettle}
          onKeyDown={finishInitialSettle}
        >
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
                {loadingOlder ? t("Loading earlier messages…") : t("Load earlier messages")}
              </button>
            </div>
          ) : null}
          {conversation.messages.length === 0 ? (
            <div style={{ textAlign: "center", padding: "44px 0 20px" }}>
              <div style={{ fontSize: "calc(15px * var(--ui-font-scale, 1))", fontWeight: 620, marginBottom: 4 }}>
                {t("Start a conversation with {harness}", { harness: harnessName })}
              </div>
              <div style={{ fontSize: "calc(12.5px * var(--ui-font-scale, 1))", color: "var(--muted-foreground)", marginBottom: 16 }}>
                {t("Workspace for this conversation:")}<span style={{ fontFamily: "var(--font-mono)" }}>{shortenPath(workspacePath, 48)}</span>
              </div>
              <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                {SUGGESTIONS.map((text) => (
                  <button
                    key={text}
                    className="btn sm"
                    onClick={() => setDraft(t(text))}
                    disabled={!connected || busy || blocked}
                  >
                    {t(text)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {turns.map((turn, turnIndex) => {
            const isLastTurn = turnIndex === turns.length - 1;
            const forkDisabledReason = shared
              ? t("Shared conversations are managed by the other computer and cannot be forked here")
              : isLastTurn && running
                ? t("The current turn is still running")
                : isLastTurn && busy
                  ? t("The current conversation is starting; please wait")
                  : forkingTurn && forkingTurn !== turn.anchorMessageId
                    ? t("Forking conversation…")
                    : null;
            return (
              <div className="turn" key={turn.key}>
                {turn.messages.map((message) => (
                  <Fragment key={message.id}>
                    <MessageRow
                      message={message}
                      conversationId={conversationId}
                      api={api}
                      onOpenAttachment={handleOpenAttachment}
                      turnPickerActive={
                        turnPicker?.messageId === message.id && !turnPicker.closing
                      }
                      onUserMessageContextMenu={handleUserMessageContextMenu}
                    />
                    {shared && messageActions.length > 0 && (
                      <PeerActions
                        api={api}
                        actions={messageActions}
                        peerId={shared.peerId}
                        conversationId={conversationId}
                        messageId={message.id}
                      />
                    )}
                  </Fragment>
                ))}
                {turn.completed ? (
                  <TurnActions
                    turn={turn}
                    onCopyToast={onToast}
                    onFork={onForkTurn ? () => void handleForkTurn(turn.anchorMessageId) : undefined}
                    forkDisabledReason={forkDisabledReason}
                    forking={forkingTurn === turn.anchorMessageId}
                    onShowUsage={() => setUsageTurn(turn)}
                    onShowChanges={
                      onOpenTurnChanges && turn.turnChanges
                        ? () => onOpenTurnChanges(turn.turnChanges!.turnId)
                        : undefined
                    }
                  />
                ) : null}
              </div>
            );
          })}

          {running && lastAssistantEmpty && !conversation.pendingPermission && pendingQuestions.length === 0 ? (
            <div className="msg assistant">
              <div className="msg-body">
                <div className="typing">
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span style={{ marginLeft: 4 }}>
                    {conversation.cancelling ? t("Stopping…") : t("Thinking…")}
                  </span>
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
                if (!result.ok) onToast(result.error || t("Failed to reply to the permission request"), true);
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
                if (!result.ok) onToast(result.error || t("Failed to answer the question"), true);
              }}
            />
          ))}

          {conversation.error ? (
            <ErrorBanner
              error={conversation.error}
              errorCode={conversation.errorCode}
              info={conversation.errorInfo}
              onConfigureCredentials={
                needsHarnessCredentials && onOpenHarnessSettings
                  ? () => onOpenHarnessSettings(conversation.pluginId)
                  : undefined
              }
              onOpenHarnessSettings={
                onOpenHarnessSettings
                  ? () => onOpenHarnessSettings(conversation.pluginId)
                  : undefined
              }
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
                        ariaLabel={t("Select a Host to switch to")}
                        placeholder={t("Select a Host to switch to…")}
                        options={onlineTargets.map((item) => ({
                          value: item.profileId!,
                          label: item.local
                            ? connectionDisplayName(item, null, t("Local (localhost)"))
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
                        {t("Switch Host")}
                      </button>
                    </div>
                  ) : (
                    <div style={{ marginTop: 6, fontSize: "calc(12.5px * var(--ui-font-scale, 1))" }}>
                      {t("There are no other online Hosts. Click the server icon in the left connection bar, or connect a server in \"Settings → Servers\".")}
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
                  ? t("The remote conversation has ended and is paused. Sending a message will automatically resume this remote conversation; if it can't be resumed, a new conversation will be created automatically.")
                  : t("The connection to the server was lost and this conversation is paused. Reconnect to the server on the left; after reconnecting, sending a message will automatically resume this remote conversation.")}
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
            aria-label={t("Back to bottom")}
          >
            <ChevronDown size={13} />
            {hasNewContent ? t("New content · Back to bottom") : t("Back to bottom")}
          </button>
        ) : null}
      </div>

      <div className="conversation-composer">
        {todoEntries.length > 0 ? (
          <div className="session-todo-wrap">
            <SessionTodoList
              key={`${sharedDraft ? "shared" : "local"}:${conversationId}`}
              conversationId={conversationId}
              shared={sharedDraft}
              entries={todoEntries}
            />
          </div>
        ) : null}
        {shared && actions.length > 0 && <PeerActions api={api}
          actions={actions.filter(a => ["toolbar", "conversation", "status"].includes(a.placement))}
          peerId={shared.peerId} conversationId={conversationId} />}
        <Composer
          key={conversation.profileId}
          api={api}
          conversation={conversation}
          disabled={!connected || blocked}
          blockedReason={blockedReason}
          draft={draft}
          onDraftChange={handleDraftChange}
          onSend={handleSend}
          queuedPrompts={queuedPrompts}
          onWithdrawQueued={handleWithdrawQueued}
          onContinue={handleContinue}
          canContinue={canContinue}
          onCancel={handleCancel}
          onSetOption={handleSetOption}
          connected={connected}
          onOpenHarnessSettings={onOpenHarnessSettings}
        />
        <ConversationMetrics
          messages={conversation.messages}
          usage={conversation.usage}
          partial={hasOlderMessages || Boolean(shared?.historyTruncated)}
          usageUnknown={Boolean(conversation.contextUsageUnknown)}
        />
      </div>
      {turnPicker ? (
        <TurnPicker
          key={`${conversationId}:${turnPicker.messageId}`}
          items={turnPickerItems}
          initialMessageId={turnPicker.messageId}
          anchor={turnPicker.anchor}
          closing={turnPicker.closing}
          onClose={closeTurnPicker}
          onSelect={handleTurnPickerSelect}
        />
      ) : null}
      {liveUsageTurn ? (
        <TurnUsageModal
          turn={liveUsageTurn}
          running={liveUsageTurn.key === lastTurnKey && (running || busy)}
          onClose={() => setUsageTurn(null)}
        />
      ) : null}
    </ImageGalleryProvider>
  );
}
