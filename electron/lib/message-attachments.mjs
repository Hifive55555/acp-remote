// Local preview copies of message attachments. Conversation logs keep only
// lightweight metadata (id, name, mimeType, size); the bytes live in a
// per-conversation directory under the application state directory.

import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { t } from "./i18n.mjs";

// User prompts are still capped at 2 MiB total by IPC/Host validation; the
// store allows larger assistant reply images (see controller reply limits).
export const MAX_STORED_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const AUDIO_MIME_TYPES = new Set(["audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4"]);

function conversationDir(rootDir, conversationId) {
  const hash = createHash("sha256").update(String(conversationId)).digest("hex");
  return join(rootDir, hash);
}

/**
 * Store attachment bytes for one sent message and return the metadata to put
 * on the user message. On failure, remove the files written by this call.
 */
export function saveMessageAttachments(rootDir, conversationId, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return [];
  const dir = conversationDir(rootDir, conversationId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const created = [];
  const metadata = [];
  try {
    for (const item of list) {
      const name = typeof item?.name === "string" ? item.name : "";
      const mimeType = typeof item?.mimeType === "string" ? item.mimeType : "";
      const bytes = Buffer.from(typeof item?.data === "string" ? item.data : "", "base64");
      if (!name || !mimeType || !bytes.length || bytes.length > MAX_STORED_ATTACHMENT_BYTES) {
        throw new Error(t("Invalid attachment"));
      }
      const id = randomUUID();
      writeFileSync(join(dir, id), bytes, { mode: 0o600 });
      created.push(join(dir, id));
      metadata.push({ id, name, mimeType, size: bytes.length });
    }
  } catch (error) {
    for (const file of created) {
      try {
        rmSync(file, { force: true });
      } catch {
        /* best-effort cleanup */
      }
    }
    throw error;
  }
  return metadata;
}

/** Read a stored attachment as a preview payload for the renderer. */
export function readStoredAttachment(rootDir, conversationId, attachment) {
  const id = typeof attachment?.id === "string" ? attachment.id : "";
  if (!ATTACHMENT_ID_RE.test(id)) throw new Error(t("Attachment not found"));
  const file = join(conversationDir(rootDir, conversationId), id);
  let info;
  try {
    info = statSync(file);
  } catch {
    throw new Error(t("Attachment file not found"));
  }
  if (!info.isFile()) throw new Error(t("Attachment file not found"));
  if (info.size > MAX_STORED_ATTACHMENT_BYTES) {
    throw new Error(t("Attachment is too large to preview"));
  }
  const buffer = readFileSync(file);
  const name = typeof attachment.name === "string" && attachment.name ? attachment.name : "attachment";
  const mimeType = typeof attachment.mimeType === "string" ? attachment.mimeType : "";
  const common = { name, path: name, size: buffer.length };
  if (IMAGE_MIME_TYPES.has(mimeType)) {
    return { kind: "image", ...common, mimeType, base64: buffer.toString("base64") };
  }
  if (mimeType === "application/pdf") {
    return { kind: "pdf", ...common, mimeType, base64: buffer.toString("base64") };
  }
  if (AUDIO_MIME_TYPES.has(mimeType)) {
    return { kind: "audio", ...common, mimeType, base64: buffer.toString("base64") };
  }
  if (mimeType === "text/plain") {
    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { kind: "text", ...common, text };
  }
  return { kind: "binary", ...common };
}

/** Drop every stored attachment belonging to a deleted conversation. */
export function removeConversationAttachments(rootDir, conversationId) {
  try {
    rmSync(conversationDir(rootDir, conversationId), { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
}

/** Copy stored attachment bytes when a conversation is forked. */
export function copyConversationAttachments(rootDir, sourceId, targetId, attachmentIds = null) {
  if (!sourceId || !targetId || sourceId === targetId) return;
  const source = conversationDir(rootDir, sourceId);
  if (!existsSync(source)) return;
  const target = conversationDir(rootDir, targetId);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  if (Array.isArray(attachmentIds)) {
    for (const id of new Set(attachmentIds)) {
      if (typeof id !== "string" || !ATTACHMENT_ID_RE.test(id)) continue;
      const from = join(source, id);
      if (!existsSync(from)) continue;
      cpSync(from, join(target, id), { force: true });
    }
    return;
  }
  cpSync(source, target, { recursive: true, force: true });
}
