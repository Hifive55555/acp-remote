import { AlertTriangle, Check, ShieldAlert, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { classifyError, type ErrorInfo } from "../../electron/lib/error-info.mjs";
import { t, useLocale } from "../lib/i18n";
import {
  COMPLETED_NOTIFICATION_TTL_MS,
  ERROR_NOTIFICATION_TTL_MS,
  MAX_VISIBLE_NOTIFICATIONS,
  countApprovals,
  splitVisibleNotifications,
  type ConversationNotification,
} from "../lib/conversation-notifications";
import type { NotificationPlacement } from "../lib/layout";
import type { Conversation, SharedConversation } from "../lib/types";
import { PermissionCard } from "./PermissionCard";

type AnyConversation = Conversation | SharedConversation;

export function NotificationCenter({
  notifications,
  conversations,
  placement = { right: null, width: null, fullscreenPreview: false },
  onDismiss,
  onClearFinished,
  onOpenConversation,
  onReplyPermission,
}: {
  notifications: ConversationNotification[];
  conversations: readonly AnyConversation[];
  placement?: NotificationPlacement;
  onDismiss: (id: string) => void;
  onClearFinished: () => void;
  onOpenConversation: (conversationId: string) => void;
  onReplyPermission: (
    conversationId: string,
    requestId: string,
    optionId: string | null,
  ) => Promise<void>;
}) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const [paused, setPaused] = useState(false);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const { ordered, visible, overflow } = useMemo(
    () => splitVisibleNotifications(notifications, MAX_VISIBLE_NOTIFICATIONS),
    [notifications],
  );
  const byId = useMemo(
    () => new Map(conversations.map((conversation) => [conversation.id, conversation])),
    [conversations],
  );
  const shown = expanded ? ordered : visible;
  const overflowCount = overflow.length;
  const hiddenApprovals = countApprovals(overflow);
  const hasFinished = ordered.some((notification) => notification.kind !== "approval");

  useEffect(() => {
    if (ordered.length <= MAX_VISIBLE_NOTIFICATIONS && expanded) setExpanded(false);
  }, [ordered.length, expanded]);

  // Only auto-dismiss visible terminal notices. Hidden queued notices keep
  // their full display time once they reach the top of the queue, and approvals
  // never expire on their own. Hovering, focus or expanding pauses the timers.
  useEffect(() => {
    const clearAll = () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    };
    if (paused || expanded) {
      clearAll();
      return;
    }
    const activeIds = new Set(
      visible
        .filter((notification) => notification.kind !== "approval")
        .map((notification) => notification.id),
    );
    for (const [id, timer] of timers.current) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        timers.current.delete(id);
      }
    }
    for (const notification of visible) {
      if (notification.kind === "approval") continue;
      if (timers.current.has(notification.id)) continue;
      const ttl =
        notification.kind === "error"
          ? ERROR_NOTIFICATION_TTL_MS
          : COMPLETED_NOTIFICATION_TTL_MS;
      timers.current.set(
        notification.id,
        setTimeout(() => {
          timers.current.delete(notification.id);
          onDismiss(notification.id);
        }, ttl),
      );
    }
  }, [expanded, onDismiss, paused, visible]);

  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
    },
    [],
  );

  if (notifications.length === 0) return null;

  const style: CSSProperties = {};
  if (placement.right !== null) style.right = placement.right;
  if (placement.width !== null) style.width = placement.width;
  const className = `notification-center${placement.right !== null ? " preview-docked" : ""}${placement.fullscreenPreview ? " preview-fullscreen" : ""}`;

  return (
    <div
      className={className}
      style={style}
      role="region"
      aria-label={t("Notifications")}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <div className={`notification-list${expanded ? " expanded" : ""}`}>
        {shown.map((notification) => (
          <NotificationCard
            key={notification.id}
            notification={notification}
            conversation={byId.get(notification.conversationId)}
            locale={locale}
            onDismiss={onDismiss}
            onOpenConversation={onOpenConversation}
            onReplyPermission={onReplyPermission}
          />
        ))}
      </div>
      {overflowCount > 0 || (expanded && hasFinished) ? (
        <div className="notification-overflow">
          {overflowCount > 0 ? (
            <button
              type="button"
              className="link-btn notification-overflow-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded
                ? t("Collapse notifications")
                : hiddenApprovals > 0
                  ? t("{count} more notifications ({approvals} awaiting approval)", {
                      count: overflowCount,
                      approvals: hiddenApprovals,
                    })
                  : t("{count} more notifications", { count: overflowCount })}
            </button>
          ) : (
            <button
              type="button"
              className="link-btn notification-overflow-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(false)}
            >
              {t("Collapse notifications")}
            </button>
          )}
          {hasFinished ? (
            <button
              type="button"
              className="link-btn notification-clear"
              onClick={() => {
                onClearFinished();
                setExpanded(false);
              }}
            >
              {t("Clear finished notifications")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function NotificationCard({
  notification,
  conversation,
  locale,
  onDismiss,
  onOpenConversation,
  onReplyPermission,
}: {
  notification: ConversationNotification;
  conversation?: AnyConversation;
  locale: ReturnType<typeof useLocale>;
  onDismiss: (id: string) => void;
  onOpenConversation: (conversationId: string) => void;
  onReplyPermission: (
    conversationId: string,
    requestId: string,
    optionId: string | null,
  ) => Promise<void>;
}) {
  const closeButton = (
    <button
      type="button"
      className="icon-btn notification-close"
      onClick={() => onDismiss(notification.id)}
      aria-label={t("Close notification")}
    >
      <X size={13} />
    </button>
  );

  if (notification.kind === "approval" && notification.permission && notification.requestId) {
    const shared = conversation && "shared" in conversation ? conversation.shared : null;
    const peerOwnsApproval = Boolean(shared && shared.canApprove === false && !shared.readOnly && shared.online);
    const disabled = Boolean(shared && (shared.readOnly || !shared.online || peerOwnsApproval));
    const note = !shared
      ? null
      : !shared.online
        ? t("Peer computer ({peer}) is offline; tool requests can't be confirmed right now", {
            peer: shared.peerName,
          })
        : shared.readOnly
          ? t("This shared workspace is read-only; tool requests can't be confirmed")
          : peerOwnsApproval
            ? t("Waiting for the peer computer to confirm the tool request (on the peer computer, set this computer to \"Allow peer to approve tools\" under \"Nearby computers\")")
            : null;
    return (
      <div className="notification-card approval" role="alert">
        <div className="notification-head">
          <ShieldAlert size={15} className="notification-icon warn" />
          <div className="notification-heading">
            <div className="notification-kind">{t("Approval needed")}</div>
            <div className="notification-conversation" title={notification.title}>
              {notification.title}
            </div>
          </div>
          {closeButton}
        </div>
        <PermissionCard
          permission={notification.permission}
          disabled={disabled}
          note={note}
          onReply={(optionId) =>
            onReplyPermission(notification.conversationId, notification.requestId!, optionId)
          }
        />
        <div className="notification-foot">
          <button
            type="button"
            className="btn sm"
            onClick={() => onOpenConversation(notification.conversationId)}
          >
            {t("View conversation")}
          </button>
        </div>
      </div>
    );
  }

  if (notification.kind === "error") {
    const info = notification.error || !notification.interrupted
      ? (classifyError(
          notification.error || "",
          notification.errorCode ?? null,
          locale,
        ) as ErrorInfo)
      : null;
    const interrupted = Boolean(notification.interrupted && !notification.error);
    return (
      <div className="notification-card error" role="alert">
        <div className="notification-head">
          <AlertTriangle size={15} className="notification-icon error" />
          <div className="notification-heading">
            <div className="notification-kind">
              {interrupted ? t("Conversation interrupted") : t("Conversation error")}
            </div>
            <div className="notification-conversation" title={notification.title}>
              {notification.title}
            </div>
          </div>
          {closeButton}
        </div>
        <div className="notification-message">
          <div className="notification-error-title">
            {interrupted
              ? t("The connection to the server was lost.")
              : info?.title || notification.error}
          </div>
          {!interrupted && info?.detail && info.detail !== info.title ? (
            <div className="notification-error-detail">{info.detail}</div>
          ) : null}
        </div>
        <div className="notification-foot">
          <button
            type="button"
            className="btn sm"
            onClick={() => onOpenConversation(notification.conversationId)}
          >
            {t("View conversation")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="notification-card completed" role="status">
      <div className="notification-head">
        <Check size={15} className="notification-icon ok" />
        <div className="notification-heading">
          <div className="notification-kind">{t("Conversation completed")}</div>
          <div className="notification-conversation" title={notification.title}>
            {notification.title}
          </div>
        </div>
        {closeButton}
      </div>
      <div className="notification-foot">
        <button
          type="button"
          className="btn sm"
          onClick={() => onOpenConversation(notification.conversationId)}
        >
          {t("View conversation")}
        </button>
      </div>
    </div>
  );
}
