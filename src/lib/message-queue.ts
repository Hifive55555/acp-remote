/**
 * Per-conversation follow-up queue used while a turn is still running.
 *
 * Queued messages stay in the renderer until the current turn (including its
 * streamed output and tool-call updates) settles, then are combined and sent
 * together. Only text and pending attachments live here; nothing is persisted
 * until the batch is actually submitted.
 */

import type { PromptAttachment } from "./types";

export type QueuedPromptAttachment = PromptAttachment & {
  /** Original byte size when available, used to restore composer file rows. */
  size?: number;
};

export type QueuedPrompt = {
  id: string;
  text: string;
  attachments?: QueuedPromptAttachment[];
  queuedAt: number;
};

export const MAX_QUEUED_PROMPT_ATTACHMENTS = 4;
export const MAX_QUEUED_PROMPT_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_QUEUED_PROMPT_TEXT_ATTACHMENT_BYTES = 256 * 1024;

let queueSequence = 0;

function createQueueId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  queueSequence += 1;
  return `queued-${Date.now()}-${queueSequence}`;
}

function cloneAttachments(
  attachments: readonly QueuedPromptAttachment[] | undefined,
): QueuedPromptAttachment[] | undefined {
  if (!attachments?.length) return undefined;
  return attachments.map(({ name, mimeType, data, size }) => ({
    name,
    mimeType,
    data,
    ...(typeof size === "number" ? { size } : {}),
  }));
}

export function createQueuedPrompt(
  text: string,
  attachments?: readonly QueuedPromptAttachment[],
  id?: string,
): QueuedPrompt {
  const files = cloneAttachments(attachments);
  return {
    id: id || createQueueId(),
    text,
    ...(files ? { attachments: files } : {}),
    queuedAt: Date.now(),
  };
}

export function appendQueuedPrompt(
  queue: readonly QueuedPrompt[],
  item: QueuedPrompt,
): QueuedPrompt[] {
  return [...queue, item];
}

export function withdrawQueuedPrompt(
  queue: readonly QueuedPrompt[],
  id: string,
): { queue: QueuedPrompt[]; item: QueuedPrompt | null } {
  const index = queue.findIndex((item) => item.id === id);
  if (index < 0) return { queue: [...queue], item: null };
  return {
    queue: [...queue.slice(0, index), ...queue.slice(index + 1)],
    item: queue[index],
  };
}

export function queuedAttachmentBytes(attachment: QueuedPromptAttachment): number {
  if (typeof attachment.size === "number" && attachment.size >= 0) return attachment.size;
  const padding = attachment.data.endsWith("==") ? 2 : attachment.data.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((attachment.data.length * 3) / 4) - padding);
}

/**
 * Take the longest prefix that fits one prompt payload. Normally this is the
 * whole queue; a queue with unusually large attachments is sent in batches so
 * the Host's per-message attachment limits are still respected.
 */
export function takeQueuedPromptBatch(
  queue: readonly QueuedPrompt[],
): { batch: QueuedPrompt[]; rest: QueuedPrompt[] } {
  if (!queue.length) return { batch: [], rest: [] };
  const batch: QueuedPrompt[] = [];
  let attachments = 0;
  let attachmentBytes = 0;
  let textAttachmentBytes = 0;
  for (const item of queue) {
    const files = item.attachments ?? [];
    const bytes = files.reduce((sum, file) => sum + queuedAttachmentBytes(file), 0);
    const textBytes = files.reduce(
      (sum, file) => sum + (file.mimeType === "text/plain" ? queuedAttachmentBytes(file) : 0),
      0,
    );
    const fits =
      batch.length === 0 ||
      (attachments + files.length <= MAX_QUEUED_PROMPT_ATTACHMENTS &&
        attachmentBytes + bytes <= MAX_QUEUED_PROMPT_ATTACHMENT_BYTES &&
        textAttachmentBytes + textBytes <= MAX_QUEUED_PROMPT_TEXT_ATTACHMENT_BYTES);
    if (!fits) break;
    batch.push(item);
    attachments += files.length;
    attachmentBytes += bytes;
    textAttachmentBytes += textBytes;
  }
  return { batch, rest: queue.slice(batch.length) };
}

/** Combine queued messages into the single prompt submitted when the turn ends. */
export function combineQueuedPrompts(queue: readonly QueuedPrompt[]): {
  text: string;
  attachments: PromptAttachment[];
} {
  const text = queue
    .map((item) => item.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const attachments = queue.flatMap((item) =>
    (item.attachments ?? []).map(({ name, mimeType, data }) => ({ name, mimeType, data })),
  );
  return { text, attachments };
}

/** Append a withdrawn prompt to the draft in the input box, if any. */
export function appendWithdrawnPrompt(draft: string, text: string): string {
  if (!text) return draft;
  if (!draft) return text;
  if (/\s$/.test(draft) || /^\s/.test(text)) return draft + text;
  return `${draft}\n${text}`;
}

/** Compact single-line preview shown in the queue stack above the composer. */
export function queuedPromptPreview(item: QueuedPrompt): string {
  const text = item.text.replace(/\s+/g, " ").trim();
  if (text) return text;
  const names = (item.attachments ?? []).map((file) => file.name).filter(Boolean);
  return names.join(", ");
}
