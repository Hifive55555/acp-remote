import type { MessageAttachment } from "./types";

export function isImageAttachment(attachment: Pick<MessageAttachment, "mimeType">): boolean {
  return attachment.mimeType.startsWith("image/");
}

/**
 * The controller stores the prompt text together with one trailing `📎 name`
 * line per attachment (for plugin/history compatibility). When structured
 * attachment metadata is present, the UI shows those attachments as thumbnail
 * or file buttons instead, so drop the matching trailing lines from the bubble.
 */
export function messageTextWithoutAttachmentLines(
  text: string | undefined,
  attachments?: readonly MessageAttachment[],
): string {
  const source = typeof text === "string" ? text : "";
  if (!attachments?.length || !source) return source;
  const lines = source.split("\n");
  let end = lines.length;
  for (let index = attachments.length - 1; index >= 0; index -= 1) {
    if (end > 0 && lines[end - 1] === `📎 ${attachments[index].name}`) end -= 1;
    else break;
  }
  if (lines.length - end !== attachments.length) return source;
  return lines.slice(0, end).join("\n");
}

export function messageAttachmentsEqual(
  left: readonly MessageAttachment[] | undefined,
  right: readonly MessageAttachment[] | undefined,
): boolean {
  const a = left ?? [];
  const b = right ?? [];
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    if (!x || !y) return false;
    if (x.id !== y.id || x.name !== y.name || x.mimeType !== y.mimeType || x.size !== y.size) {
      return false;
    }
  }
  return true;
}
