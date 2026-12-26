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
  kind: "harness" | "local" | "file" | "directory";
  name: string;
  detail?: string;
  insert?: string;
};

export function commandSuggestions(
  commands: Conversation["availableCommands"],
  query: string,
  allowAttachments: boolean,
  allowModel: boolean,
): Suggestion[] {
  const items: Suggestion[] = [
    { kind: "local", name: "help", detail: "查看输入快捷键和用法" },
  ];
  if (allowAttachments) items.push({ kind: "local", name: "attach", detail: "选择本机文件作为附件" });
  if (allowModel) items.push({ kind: "local", name: "model", detail: "切换当前模型" });
  for (const { name, description, input } of commands ?? []) {
    items.push({ kind: "harness", name, detail: [input?.hint, description].filter(Boolean).join(" · ") });
  }
  // An exact native match wins over an identically named client action.
  const rank = (item: Suggestion) => item.name !== query ? 2 : item.kind === "harness" ? 0 : 1;
  return items.filter((item) => item.name.toLowerCase().startsWith(query.toLowerCase()))
    .sort((a, b) => rank(a) - rank(b));
}

export function pathSuggestions(entries: WorkspaceEntry[], query: string): Suggestion[] {
  const items: Suggestion[] = [];
  const prefix = query.toLowerCase();
  for (const { name, type, path } of entries) {
    if (!name.toLowerCase().startsWith(prefix) || /["\\\x00-\x1f]/.test(path)) continue;
    const quote = /\s/.test(path) ? '"' : "";
    const insert = "@" + quote + path + (type === "directory" ? "/" : quote);
    items.push({ kind: type, name, insert, detail: type === "directory" ? "进入目录" : "插入相对路径" });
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

export function attachmentIssue(
  files: Pick<SelectedFile, "name" | "size" | "mimeType">[],
  caps: Conversation["promptCapabilities"],
): string | null {
  if (!files.length) return null;
  if (caps?.attachments === false) return "当前 Host 不支持附件，请先升级";
  if (files.length > 4) return "每条消息最多附上 4 个文件";
  let total = 0;
  let textBytes = 0;
  for (const { name, size, mimeType } of files) {
    if (!name || name.length > 255 || name === "." || name === ".." || /[\/\\\x00-\x1f\x7f]/.test(name)) {
      return "附件文件名无效或过长";
    }
    if (!size) return `${name} 是空文件，无法附上`;
    total += size;
    if (mimeType === "text/plain") textBytes += size;
    if (!caps) continue; // The session is resumed lazily. The host validates again on send.
    if (mimeType.startsWith("image/") && !caps.image) return "当前会话不支持图片附件";
    if (mimeType.startsWith("audio/") && !caps.audio) return "当前会话不支持音频附件";
    if (mimeType === "application/pdf" && !caps.embeddedContext) return "当前会话不支持 PDF 附件";
  }
  if (total > 2 * 1024 * 1024) return "附件总大小不能超过 2 MiB";
  if (textBytes > 256 * 1024) return "文本附件总大小不能超过 256 KiB";
  return null;
}

export async function addAttachments(
  selected: SelectedFile[],
  incoming: File[],
  caps: Conversation["promptCapabilities"],
): Promise<SelectedFile[]> {
  const metadata = incoming.map((file) => ({
    name: file.name.trim(), size: file.size, mimeType: attachmentMime(file),
  }));
  const issue = attachmentIssue([...selected, ...metadata], caps);
  if (issue) throw new Error(issue);
  const result = [...selected];
  for (const [index, file] of incoming.entries()) {
    const info = metadata[index];
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (info.mimeType === "text/plain") {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (bytes.includes(0)) throw new Error();
      } catch {
        throw new Error(`${info.name} 不是 UTF-8 文本或受支持的媒体附件`);
      }
    }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    result.push({ ...info, data: btoa(binary) });
  }
  return result;
}
