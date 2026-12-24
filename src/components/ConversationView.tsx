import {
  AlertTriangle,
  Check,
  FolderOpen,
  Loader2,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionResult, Conversation, Connection } from "../lib/types";
import { envAllowOf, envLabel, filesPathOf, harnessInitial, harnessTone, shortenPath } from "../lib/format";
import { BlockView } from "./Blocks";
import { Composer } from "./Composer";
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
  onSend,
  onCancel,
  onReplyPermission,
  onSetOption,
  onDelete,
  onToast,
}: {
  conversation: Conversation;
  connection: Connection;
  onSend: (text: string) => Promise<ActionResult>;
  onCancel: () => Promise<ActionResult>;
  onReplyPermission: (requestId: string, optionId: string | null) => Promise<ActionResult>;
  onSetOption: (configId: string, value: string) => Promise<ActionResult>;
  onDelete: () => void;
  onToast: (text: string, error?: boolean) => void;
}) {
  const [draft, setDraft] = useState("");
  const transcriptRef = useRef<HTMLDivElement>(null);
  const connected = connection.status === "online";
  const blockedReason = connected ? conversation.blockedReason || null : null;
  const blocked = Boolean(blockedReason);
  const running = conversation.status === "running";
  const busy = conversation.status === "starting";
  const harnessName = conversation.harnessLabel.split(" · ")[0] || conversation.harnessKind.toUpperCase();
  const workspacePath = filesPathOf(conversation);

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
              <span>{conversation.hostName}</span>
              <span className="dot">·</span>
              <span>
                {conversation.local
                  ? "本机 · 工作区与环境统一"
                  : `文件 ${conversation.filesSide === "B" ? "B" : "A"} · ${envLabel(envAllowOf(conversation))}`}
              </span>
            </div>
          </div>
        </div>
        <div className="header-right">
          <StatusPill conversation={conversation} connected={connected} blocked={blocked} />
          <button
            className="icon-btn"
            title="删除对话"
            onClick={onDelete}
            disabled={running || busy}
          >
            <Trash2 size={15} />
          </button>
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
            <div className="banner error">
              <AlertTriangle size={14} />
              <div style={{ flex: 1, minWidth: 0, wordBreak: "break-word" }}>{conversation.error}</div>
            </div>
          ) : null}

          {blockedReason ? (
            <div className="banner warn">
              <AlertTriangle size={14} />
              <div style={{ wordBreak: "break-word" }}>{blockedReason}</div>
            </div>
          ) : null}

          {!blockedReason && conversation.status === "disconnected" && !conversation.error ? (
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
