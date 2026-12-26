import type { ConfigOption, Conversation, PluginCommand, PluginInfo, PromptAttachment, WorkspaceEntry } from "./types";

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
  kind: "harness" | "local" | "template" | "file" | "directory";
  name: string;
  detail?: string;
  insert?: string;
  source?: string;
  configIndex?: number;
};

export type ScopedCommand = PluginCommand & { source: string };

export function commandsForHarness(plugins: PluginInfo[] = [], session: Pick<Conversation, "harnessId" | "harnessKind">) {
  const matches: ScopedCommand[] = [];
  for (const plugin of plugins) {
    if (!plugin.enabled || plugin.status !== "active") continue;
    for (const cmd of plugin.commands ?? []) {
      if (cmd.harnessId && cmd.harnessId !== session.harnessId) continue;
      if (cmd.harnessKind && cmd.harnessKind !== session.harnessKind) continue;
      matches.push({ ...cmd, source: plugin.name });
    }
  }
  const specificity = (cmd: ScopedCommand) => Number(!!cmd.harnessId) * 2 + Number(!!cmd.harnessKind);
  return matches.sort((a, b) => specificity(b) - specificity(a));
}

const templates: ScopedCommand[] = [
  { name: "review", description: "审查改动", prompt: "请审查以下改动，按严重程度列出问题、位置和修复建议。{{args}}" },
  { name: "plan", description: "先制定计划", prompt: "请先分析需求并给出分步实施计划和验证方法，暂不修改文件。{{args}}" },
  { name: "explain", description: "解释代码", prompt: "请解释以下代码的用途、调用关系和容易出错的边界条件。{{args}}" },
  { name: "debug", description: "排查错误", prompt: "请根据以下现象定位原因，给出复现步骤和最小修复方案。{{args}}" },
  { name: "tests", description: "补充测试", prompt: "请为以下功能补充测试，覆盖正常流程、边界和失败情况。{{args}}" },
  { name: "summary", description: "总结当前会话", prompt: "请总结本次会话的进展、已做决定、未解决的问题和下一步。" },
].map((item) => ({ ...item, source: "ACP Remote" }));

export function expandTemplate(template: string, args: string) {
  const marker = "{{args}}";
  const index = template.indexOf(marker);
  if (index < 0) {
    const text = args ? template + "\n" + args : template;
    return { text, caret: text.length };
  }
  return { text: template.replace(marker, () => args), caret: index + args.length };
}

export type CommandContext = {
  plugins: ScopedCommand[];
  options: ConfigOption[];
  canConnect: boolean;
  canRename: boolean;
  canPreview: boolean;
};

export function commandSuggestions(
  commands: Conversation["availableCommands"],
  query: string,
  allowAttachments: boolean,
  context?: CommandContext,
): Suggestion[] {
  const items: Suggestion[] = [
    { kind: "local", name: "help", detail: "查看输入快捷键和用法" },
  ];
  if (allowAttachments) items.push({ kind: "local", name: "attach", detail: "选择本机文件作为附件" });
  if (context) {
    if (context.canConnect) items.unshift({ kind: "local", name: "connect", detail: "恢复会话并加载 Harness 命令" });
    if (context.canPreview) items.push({ kind: "local", name: "files", detail: "展开或收起文件预览" });
    if (context.canRename) items.push({ kind: "local", name: "rename", detail: "重命名当前会话" });
    items.push({ kind: "local", name: "plugins", detail: "打开插件设置和市场" });
    context.options.forEach(({ id, name, choices }, configIndex) => {
      if (!choices.length) return;
      const key = id.replaceAll("-", "_").toLowerCase();
      const alias = ["reasoning_effort", "thought_level", "effort"].includes(key) ? "effort"
        : key === "permission_mode" ? "permissions"
        : ["model", "mode"].includes(key) ? key : "config:" + id;
      if (/\s|\//.test(alias) || items.some((item) => item.name === alias)) return;
      items.push({ kind: "local", name: alias, detail: "切换 " + name, configIndex });
    });
  }
  for (const { name, description, input } of commands ?? []) {
    items.push({ kind: "harness", name, detail: [input?.hint, description].filter(Boolean).join(" · ") });
  }
  if (context) {
    const taken = new Set(items.map((item) => item.name));
    for (const cmd of [...context.plugins, ...templates]) {
      if (taken.has(cmd.name)) continue;
      taken.add(cmd.name);
      items.push({
        kind: cmd.prompt ? "template" : "harness",
        name: cmd.name, source: cmd.source, insert: cmd.prompt,
        detail: [cmd.hint, cmd.description].filter(Boolean).join(" · "),
      });
    }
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
