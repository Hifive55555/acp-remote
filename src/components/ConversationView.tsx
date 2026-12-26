import {
  AlertTriangle,
  Check,
  FolderOpen,
  Laptop,
  Loader2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionResult, Conversation, Connection, SharedConversation } from "../lib/types";
import { envAllowOf, envLabel, filesPathOf, harnessInitial, harnessTone, shortenPath } from "../lib/format";
import { BlockView } from "./Blocks";
import { Composer } from "./Composer";
import { ErrorBanner } from "./ErrorBanner";
import { MarkdownBlock } from "./MarkdownBlock";
import { PermissionCard } from "./PermissionCard";
import { Spinner } from "./ui";

const SUGGESTIONS = [
  "介绍一下这个项目的结构",
  "找出代码里的一个 bug 并修复",
  "为这个目录补一份 README",
];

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
  conversation,
  connection,
  connections,
  onSend,
  onCancel,
  onReplyPermission,
  onSetOption,
  onDelete,
  onToast,
  onSwitchHost,
}: {
  conversation: Conversation | SharedConversation;
  connection: Connection;
  connections: Connection[];
  onSend: (text: string) => Promise<ActionResult>;
  onCancel: () => Promise<ActionResult>;
  onReplyPermission: (requestId: string, optionId: string | null) => Promise<ActionResult>;
  onSetOption: (configId: string, value: string) => Promise<ActionResult>;
  onDelete: () => void;
  onToast: (text: string, error?: boolean) => void;
  onSwitchHost: (profileId: string) => Promise<ActionResult>;
}) {
  const [draft, setDraft] = useState("");
  const [switchTarget, setSwitchTarget] = useState("");
  const [switching, setSwitching] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const shared = "shared" in conversation ? conversation.shared : null;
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
  const permissionNote = !shared
    ? null
    : !shared.online
      ? `对方电脑（${shared.peerName}）离线，暂时无法确认工具请求`
      : sharedReadOnly
        ? "该共享工作区为只读模式，不能确认工具请求"
        : peerOwnsApproval
          ? "等待对方电脑确认工具请求（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）"
          : null;

  const lastAssistant = useMemo(() => {
    for (let i = conversation.messages.length - 1; i >= 0; i--) {
      if (conversation.messages[i].role === "assistant") return conversation.messages[i];
    }
    return null;
  }, [conversation.messages]);

  const lastAssistantEmpty = !lastAssistant || (lastAssistant.blocks || []).length === 0;

  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [conversation.messages, conversation.pendingPermission, conversation.status]);

  const handleSend = async (text: string): Promise<boolean> => {
    const result = await onSend(text);
    if (!result.ok) {
      onToast(result.error || "发送失败", true);
      return false;
    }
    return true;
  };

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
          <span className={`chat-avatar ${harnessTone(conversation.harnessKind)}`} style={{ marginTop: 0 }}>
            {harnessInitial(conversation.harnessKind)}
          </span>
          <div style={{ minWidth: 0 }}>
            <div className="header-title">{conversation.title}</div>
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
          {shared ? (
            <span
              className="icon-btn"
              title="共享会话由对方电脑管理，不能在本地删除"
              style={{ opacity: 0.45, cursor: "default" }}
            >
              <ShieldCheck size={15} />
            </span>
          ) : (
            <button
              className="icon-btn"
              title="删除对话"
              onClick={onDelete}
              disabled={running || busy}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </header>

      <div className="transcript" ref={transcriptRef}>
        <div className="transcript-inner">
          {conversation.messages.length === 0 ? (
            <div style={{ textAlign: "center", padding: "44px 0 20px" }}>
              <div
                className={`chat-avatar ${harnessTone(conversation.harnessKind)}`}
                style={{ margin: "0 auto 12px", width: 40, height: 40, borderRadius: 12, fontSize: 14 }}
              >
                {harnessInitial(conversation.harnessKind)}
              </div>
              <div style={{ fontSize: 15, fontWeight: 620, marginBottom: 4 }}>
                和 {harnessName} 开始对话
              </div>
              <div style={{ fontSize: 12.5, color: "var(--muted-foreground)", marginBottom: 16 }}>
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

          {conversation.messages.map((message) => {
            if (message.role === "system") {
              return (
                <div className="msg system" key={message.id}>
                  <div className="sys-text">{message.text}</div>
                </div>
              );
            }
            if (message.role === "user") {
              return (
                <div className="msg user" key={message.id}>
                  <div className="msg-body">
                    <div className="bubble">{message.text}</div>
                  </div>
                </div>
              );
            }
            return (
              <div className="msg assistant" key={message.id}>
                <div className={`msg-avatar ${harnessTone(conversation.harnessKind)}`}>
                  {harnessInitial(conversation.harnessKind)}
                </div>
                <div className="msg-body">
                  {(message.blocks || []).map((block, index) => (
                    <BlockView key={index} block={block} />
                  ))}
                </div>
              </div>
            );
          })}

          {running && lastAssistantEmpty && !conversation.pendingPermission ? (
            <div className="msg assistant">
              <div className={`msg-avatar ${harnessTone(conversation.harnessKind)}`}>
                {harnessInitial(conversation.harnessKind)}
              </div>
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
                      <select
                        className="select"
                        style={{ maxWidth: 280 }}
                        value={switchTarget}
                        onChange={(event) => setSwitchTarget(event.target.value)}
                        disabled={switching || running}
                        aria-label="选择要切换到的 Host"
                      >
                        <option value="">选择要切换到的 Host…</option>
                        {onlineTargets.map((item) => (
                          <option key={item.profileId!} value={item.profileId!}>
                            {item.local
                              ? item.label || "本机 (localhost)"
                              : `${item.info?.hostname || item.label || item.profileId}${
                                  item.label && item.info?.hostname && item.label !== item.info.hostname
                                    ? ` · ${item.label}`
                                    : ""
                                }`}
                          </option>
                        ))}
                      </select>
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
                    <div style={{ marginTop: 6, fontSize: 12.5 }}>
                      当前没有其他在线的 Host。请先在左侧或「服务器设置」中连接一个服务器。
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

      <Composer
        conversation={conversation}
        disabled={!connected || blocked}
        blockedReason={blockedReason}
        draft={draft}
        onDraftChange={setDraft}
        onSend={handleSend}
        onCancel={() => {
          void onCancel().then((result) => {
            if (!result.ok) onToast(result.error || "停止失败", true);
          });
        }}
        onSetOption={(configId, value) => {
          void onSetOption(configId, value).then((result) => {
            if (!result.ok) onToast(result.error || "设置失败", true);
          });
        }}
        connected={connected}
      />
    </>
  );
}
