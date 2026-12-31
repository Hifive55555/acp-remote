import { t } from "./i18n.ts";
import {
  compressImageAttachment,
  MAX_COMPRESSED_IMAGE_BYTES,
} from "./image-compression.ts";
import type { Conversation, PromptAttachment, WorkspaceEntry } from "./types";

export type Completion =
  | { kind: "command"; start: number; query: string }
  | { kind: "path"; start: number; query: string; directory: string };

/** Only list a relative directory, never read or expand the mentioned file. */
export function completionAt(text: string, caret: number): Completion | null {
  if (caret < text.length && !/\s/.test(text[caret])) return null;
  const prefix = text.slice(0, caret);
  const slash = /^\s*\/([^\s]*)$/.exec(prefix);
  if (slash) return { kind: "command", start: prefix.indexOf("/"), query: slash[1] };
  const mention = /(?:^|\s)@(?:"([^"\n]*)|([^"\s]*))$/.exec(prefix);
  if (!mention) return null;
  const path = mention[1] ?? mention[2];
  if (/^[a-z]:|^\/|[\\\x00-\x1f]|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path)) return null;
  const split = path.lastIndexOf("/");
  return {
    kind: "path",
    start: mention.index + mention[0].indexOf("@"),
    directory: split < 0 ? "" : path.slice(0, split),
    query: path.slice(split + 1),
  };
}

export type Suggestion = {
  kind: "harness" | "file" | "directory";
  name: string;
  detail?: string;
  insert?: string;
};

// Verified against the adapters' ACP handlers, not their interactive CLI menus.
// These hints are only used until a live session advertises its own list.
type Commands = NonNullable<Conversation["availableCommands"]>;
const codexCommands: Commands = [
  { name: "compact", description: "Compress the current conversation context" },
  { name: "goal", description: "View or set the goal", input: { hint: "[goal | clear | pause | resume]" } },
  { name: "plan", description: "Toggle plan mode" },
  { name: "status", description: "View conversation configuration and usage" },
  { name: "mcp", description: "View or reconnect MCP services" },
  { name: "skills", description: "List available skills" },
  { name: "review", description: "Review changes", input: { hint: "[review instructions]" } },
  { name: "review-branch", description: "Review against a branch", input: { hint: "<branch>" } },
  { name: "review-commit", description: "Review a commit", input: { hint: "<commit SHA>" } },
  { name: "rename", description: "Rename conversation", input: { hint: "<name>" } },
  { name: "logout", description: "Log out of Codex" },
];
const claudeCommands: Commands = [
  { name: "compact", description: "Compress conversation context", input: { hint: "[keep focus]" } },
  { name: "goal", description: "Set or clear the goal", input: { hint: "<goal | clear>" } },
];

function localizeCommands(commands: Commands): Commands {
  return commands.map(({ name, description, input }) => ({
    name,
    description: t(description),
    ...(input ? { input: { ...input, hint: t(input.hint) } } : {}),
  }));
}

export function nativeCommands(session: Pick<Conversation, "availableCommands" | "agentInfo" | "hostSessionActive" | "capabilityVersion">): Commands {
  if (session.hostSessionActive === false) return [];
  if (session.availableCommands) return session.availableCommands;
  if (!session.hostSessionActive || session.capabilityVersion === 1) return [];
  const agent = session.agentInfo;
  if (agent?.name === "@agentclientprotocol/codex-acp" && agent.version === "2.17.0") return localizeCommands(codexCommands);
  if (agent?.name === "@agentclientprotocol/claude-agent-acp" && agent.version === "0.119.2") return localizeCommands(claudeCommands);
  return [];
}

export function commandSuggestions(commands: Commands, query: string): Suggestion[] {
  const prefix = query.toLowerCase();
  return commands.filter(({ name }) => name.toLowerCase().startsWith(prefix))
    .map(({ name, description, input }) => ({
      kind: "harness" as const, name, detail: [input?.hint, description].filter(Boolean).join(" · "),
    }))
    .sort((a, b) => Number(b.name === query) - Number(a.name === query));
}

export function pathSuggestions(entries: WorkspaceEntry[], query: string): Suggestion[] {
  const items: Suggestion[] = [];
  const needle = query.toLowerCase();
  for (const { name, type, path } of entries) {
    if (!name.toLowerCase().includes(needle) || /["\\\x00-\x1f]/.test(path)) continue;
    const quote = /\s/.test(path) ? '"' : "";
    const insert = "@" + quote + path + (type === "directory" ? "/" : quote);
    items.push({
      kind: type,
      name,
      insert,
      detail: type === "directory" ? t("Enter directory") : t("Insert relative path"),
    });
    if (items.length === 100) break;
  }
  return items;
}

const mediaTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", m4a: "audio/mp4", pdf: "application/pdf",
};

function attachmentMime(file: File) {
  if (Object.values(mediaTypes).includes(file.type)) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  return ext && Object.hasOwn(mediaTypes, ext) ? mediaTypes[ext] : "text/plain";
}

export type SelectedFile = PromptAttachment & { size: number };

export const MAX_TOTAL_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 256 * 1024;

export function attachmentIssue(
  files: Pick<SelectedFile, "name" | "size" | "mimeType">[],
  caps: Conversation["promptCapabilities"],
): string | null {
  if (!files.length) return null;
  if (caps?.attachments === false) return t("The current Host does not support attachments; please upgrade");
  if (files.length > 4) return t("Up to 4 files per message");
  let total = 0;
  let textBytes = 0;
  for (const { name, size, mimeType } of files) {
    if (!name || name.length > 255 || name === "." || name === ".." || /[\/\\\x00-\x1f\x7f]/.test(name)) {
      return t("The attachment file name is invalid or too long");
    }
    if (!size) return t("{name} is an empty file and cannot be attached", { name });
    total += size;
    if (mimeType === "text/plain") textBytes += size;
    if (!caps) continue; // The session is resumed lazily. The host validates again on send.
    if (mimeType.startsWith("image/") && !caps.image) return t("Image attachments are not supported in the current conversation");
    if (mimeType.startsWith("audio/") && !caps.audio) return t("Audio attachments are not supported in the current conversation");
    if (mimeType === "application/pdf" && !caps.embeddedContext) return t("PDF attachments are not supported in the current conversation");
  }
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) return t("Total attachment size cannot exceed 2 MiB");
  if (textBytes > MAX_TEXT_ATTACHMENT_BYTES) return t("Total text attachment size cannot exceed 256 KiB");
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export async function addAttachments(
  selected: SelectedFile[],
  incoming: File[],
  caps: Conversation["promptCapabilities"],
): Promise<SelectedFile[]> {
  const metadata = incoming.map((file) => ({
    name: file.name.trim(), size: file.size, mimeType: attachmentMime(file),
  }));
  // Images are compressed before the total-size check; their original byte
  // sizes must not reject a large photo before it gets a chance to shrink.
  const preflight = metadata.map((info) =>
    info.mimeType.startsWith("image/") && info.size > 0 ? { ...info, size: 1 } : info,
  );
  const issue = attachmentIssue([...selected, ...preflight], caps);
  if (issue) throw new Error(issue);
  const fixedBytes = [
    ...selected,
    ...metadata.filter((info) => !info.mimeType.startsWith("image/")),
  ].reduce((total, item) => total + item.size, 0);
  let remainingImages = metadata.filter((info) => info.mimeType.startsWith("image/")).length;
  let compressedImageBytes = 0;
  const result = [...selected];
  for (const [index, file] of incoming.entries()) {
    const info = metadata[index];
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (info.mimeType.startsWith("image/")) {
      const remainingBudget = Math.max(0, MAX_TOTAL_ATTACHMENT_BYTES - fixedBytes - compressedImageBytes);
      const budget = Math.min(
        MAX_COMPRESSED_IMAGE_BYTES,
        Math.floor(remainingBudget / Math.max(1, remainingImages)),
      );
      remainingImages -= 1;
      const compressed = await compressImageAttachment(bytes, info.mimeType, info.name, budget);
      if (compressed) {
        compressedImageBytes += compressed.size;
        result.push({ ...compressed, size: compressed.size });
      } else {
        compressedImageBytes += info.size;
        result.push({ ...info, data: bytesToBase64(bytes) });
      }
      continue;
    }
    if (info.mimeType === "text/plain") {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (bytes.includes(0)) throw new Error();
      } catch {
        throw new Error(t("{name} is not UTF-8 text or a supported media attachment", { name: info.name }));
      }
    }
    result.push({ ...info, data: bytesToBase64(bytes) });
  }
  const finalIssue = attachmentIssue(result, caps);
  if (finalIssue) {
    throw new Error(finalIssue);
  }
  return result;
}

/**
 * Per-conversation pending composer attachments.
 *
 * File bytes are only kept in memory (never localStorage or the message log),
 * but switching conversations must not drop files the user already selected.
 * Entries use the same local/shared namespacing as drafts.
 */
const pendingAttachmentCache = new Map<string, SelectedFile[]>();

export function composerAttachmentCacheKey(conversationId: string, shared = false): string {
  return `${shared ? "shared" : "local"}:${conversationId}`;
}

export function loadComposerAttachments(
  conversationId: string,
  shared = false,
): SelectedFile[] {
  const cached = pendingAttachmentCache.get(composerAttachmentCacheKey(conversationId, shared));
  return cached ? [...cached] : [];
}

export function saveComposerAttachments(
  conversationId: string,
  shared: boolean,
  files: SelectedFile[],
): void {
  const key = composerAttachmentCacheKey(conversationId, shared);
  if (files.length === 0) pendingAttachmentCache.delete(key);
  else pendingAttachmentCache.set(key, [...files]);
}

export function clearComposerAttachments(conversationId: string, shared = false): void {
  pendingAttachmentCache.delete(composerAttachmentCacheKey(conversationId, shared));
}
