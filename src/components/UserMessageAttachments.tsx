import {
  File as FileIcon,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Loader2,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import type { MessageAttachment, WorkspaceFilePreview } from "../lib/types";
import { isImageAttachment, messageAttachmentsEqual } from "../lib/attachments";
import { t } from "../lib/i18n";
import { formatFileSize } from "../lib/preview";
import { Spinner } from "./ui";

const MAX_PREVIEW_CACHE = 40;
/** Conversation+attachment -> pending preview read, shared by repeated thumbnail mounts. */
const previewCache = new Map<string, Promise<WorkspaceFilePreview>>();

export function loadAttachmentPreview(
  api: AcpRemoteBridge,
  conversationId: string,
  attachmentId: string,
): Promise<WorkspaceFilePreview> {
  const key = `${conversationId}\u0000${attachmentId}`;
  const cached = previewCache.get(key);
  if (cached) {
    previewCache.delete(key);
    previewCache.set(key, cached);
    return cached;
  }
  const promise = api.readMessageAttachment(conversationId, attachmentId).then((result) => {
    if (!result.ok || !result.file) throw new Error(result.error || t("Failed to read file"));
    return result.file;
  });
  previewCache.set(key, promise);
  promise.catch(() => {
    if (previewCache.get(key) === promise) previewCache.delete(key);
  });
  while (previewCache.size > MAX_PREVIEW_CACHE) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
  return promise;
}

function attachmentIcon(attachment: MessageAttachment) {
  if (isImageAttachment(attachment)) return <ImageIcon size={13} />;
  if (attachment.mimeType === "application/pdf") return <FileText size={13} />;
  if (attachment.mimeType.startsWith("audio/")) return <FileAudio size={13} />;
  if (attachment.mimeType === "text/plain") return <FileText size={13} />;
  return <FileIcon size={13} />;
}

function AttachmentChip({
  attachment,
  onOpen,
  loading = false,
}: {
  attachment: MessageAttachment;
  onOpen: (attachment: MessageAttachment) => void;
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      className="message-attachment-chip"
      data-tooltip={attachment.name}
      aria-label={t("Open attachment {name}", { name: attachment.name })}
      onClick={() => onOpen(attachment)}
    >
      {loading ? <Loader2 size={13} className="spin" /> : attachmentIcon(attachment)}
      <span className="message-attachment-name">{attachment.name}</span>
      <span className="message-attachment-size">{formatFileSize(attachment.size)}</span>
    </button>
  );
}

function ImageAttachmentThumb({
  api,
  conversationId,
  attachment,
  onOpen,
}: {
  api: AcpRemoteBridge;
  conversationId: string;
  attachment: MessageAttachment;
  onOpen: (attachment: MessageAttachment) => void;
}) {
  const [file, setFile] = useState<Extract<WorkspaceFilePreview, { kind: "image" }> | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    void loadAttachmentPreview(api, conversationId, attachment.id)
      .then((preview) => {
        if (!alive) return;
        if (preview.kind === "image") setFile(preview);
        else setFailed(true);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [api, conversationId, attachment.id]);

  if (failed) return <AttachmentChip attachment={attachment} onOpen={onOpen} />;
  if (!file) {
    return (
      <span className="message-attachment-thumb loading" role="img" aria-label={attachment.name}>
        <Spinner size={16} />
      </span>
    );
  }
  return (
    <button
      type="button"
      className="message-attachment-thumb"
      data-tooltip={attachment.name}
      aria-label={t("Open attachment {name}", { name: attachment.name })}
      onClick={() => onOpen(attachment)}
    >
      <img
        src={`data:${file.mimeType};base64,${file.base64}`}
        alt={attachment.name}
        draggable={false}
      />
    </button>
  );
}

export const UserMessageAttachments = memo(
  function UserMessageAttachments({
    api,
    conversationId,
    attachments,
    onOpen,
  }: {
    api: AcpRemoteBridge;
    conversationId: string;
    attachments: MessageAttachment[];
    onOpen: (attachment: MessageAttachment) => void;
  }) {
    return (
      <div className="message-attachments">
        {attachments.map((attachment) =>
          isImageAttachment(attachment) ? (
            <ImageAttachmentThumb
              key={attachment.id}
              api={api}
              conversationId={conversationId}
              attachment={attachment}
              onOpen={onOpen}
            />
          ) : (
            <AttachmentChip key={attachment.id} attachment={attachment} onOpen={onOpen} />
          ),
        )}
      </div>
    );
  },
  (previous, next) =>
    previous.api === next.api &&
    previous.conversationId === next.conversationId &&
    previous.onOpen === next.onOpen &&
    messageAttachmentsEqual(previous.attachments, next.attachments),
);
