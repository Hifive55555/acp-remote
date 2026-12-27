// Validation for IPC payloads coming from the renderer. This is defense in
// depth: the renderer is sandboxed and navigations are blocked, but every IPC
// entry point still checks the shape and size of its arguments before they
// reach the controller or the filesystem.
//
// Every validator throws an Error with a short Chinese message; main.mjs
// catches it and returns the usual { ok: false, error, errorInfo } result.

import { isHttpUrl } from "./security-policy.mjs";

const MAX_ID = 512;
const MAX_PATH = 4096;
const MAX_NAME = 200;
const MAX_TITLE = 500;
const MAX_PROMPT_CHARS = 2_000_000;
const MAX_DRAFT_CHARS = 2_000_000;
const MAX_PEER_CODE = 64;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireObject(value, label) {
  if (!isPlainObject(value)) throw new Error(`无效的参数：${label}`);
  return value;
}

function hasForbiddenControl(value, { multiline = false } = {}) {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code === 0) return true;
    if (code === 0x7f) return true;
    if (code < 0x20) {
      if (multiline && (code === 9 || code === 10 || code === 13)) continue;
      return true;
    }
  }
  return false;
}

function requireString(value, label, { maxLength = MAX_ID, allowEmpty = false, multiline = false } = {}) {
  if (typeof value !== "string") throw new Error(`无效的参数：${label}`);
  if (value.length > maxLength) throw new Error(`参数过长：${label}`);
  if (hasForbiddenControl(value, { multiline })) throw new Error(`参数包含无效字符：${label}`);
  if (!allowEmpty && value.length === 0) throw new Error(`参数不能为空：${label}`);
  return value;
}

function optionalString(value, label, options = {}) {
  if (value === undefined || value === null) return undefined;
  return requireString(value, label, options);
}

function noWhitespace(value, label) {
  if (/\s/.test(value)) throw new Error(`参数包含空白字符：${label}`);
  return value;
}

/** An identifier such as a conversation, profile or peer id. */
export function validateId(value, label = "ID") {
  return requireString(value, label, { maxLength: MAX_ID });
}

export function validateOptionalId(value, label = "ID") {
  return optionalString(value, label, { maxLength: MAX_ID, allowEmpty: true });
}

/** Server profile sent to host:connect. Only known fields survive. */
export function validateProfile(input) {
  const source = requireObject(input, "服务器配置");
  const profile = {};
  if (source.id !== undefined) {
    profile.id = requireString(source.id, "服务器 ID", { maxLength: MAX_NAME, allowEmpty: true });
  }
  if (source.name !== undefined && source.name !== null) {
    profile.name = requireString(source.name, "服务器名称", { maxLength: MAX_NAME, allowEmpty: true });
  }
  if (source.mode !== undefined && source.mode !== null) {
    if (!["alias", "manual", "local"].includes(source.mode)) {
      throw new Error("无效的服务器连接方式");
    }
    profile.mode = source.mode;
  }
  if (source.alias !== undefined && source.alias !== null) {
    profile.alias = noWhitespace(
      requireString(source.alias, "SSH 别名", { maxLength: 256, allowEmpty: true }),
      "SSH 别名",
    );
  }
  if (source.host !== undefined && source.host !== null) {
    profile.host = noWhitespace(
      requireString(source.host, "服务器地址", { maxLength: 255, allowEmpty: true }),
      "服务器地址",
    );
  }
  if (source.user !== undefined && source.user !== null) {
    profile.user = noWhitespace(
      requireString(source.user, "用户名", { maxLength: 128, allowEmpty: true }),
      "用户名",
    );
  }
  if (source.port !== undefined && source.port !== null) {
    const raw = source.port;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error("无效的端口");
    profile.port = n;
  }
  for (const [key, label] of [
    ["identityFile", "私钥文件路径"],
    ["knownHostsFile", "known_hosts 路径"],
  ]) {
    if (source[key] !== undefined && source[key] !== null) {
      profile[key] = requireString(source[key], label, { maxLength: MAX_PATH, allowEmpty: true });
    }
  }
  return profile;
}

/** Payload for workspace:list (a conversation id and optional relative path). */
export function validateWorkspaceListPayload(payload) {
  const source = requireObject(payload, "工作区列表参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    path: optionalString(source.path, "文件路径", { maxLength: MAX_PATH, allowEmpty: true }) || "",
  };
}

/** Payload for workspace:read (a conversation id and a relative file path). */
export function validateWorkspaceReadPayload(payload) {
  const source = requireObject(payload, "工作区文件参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    path: requireString(source.path, "文件路径", { maxLength: MAX_PATH }),
  };
}

/** Options for conversation:create. */
export function validateCreateConversation(input) {
  const source = requireObject(input, "创建会话参数");
  const out = {};
  out.harnessId = requireString(source.harnessId, "Harness ID", { maxLength: MAX_NAME });
  if (source.profileId !== undefined && source.profileId !== null) {
    out.profileId = requireString(source.profileId, "服务器 ID", { maxLength: MAX_NAME, allowEmpty: true });
  }
  for (const [key, label] of [
    ["localWorkspace", "本地工作区路径"],
    ["remoteWorkspace", "远程工作区路径"],
  ]) {
    if (source[key] !== undefined && source[key] !== null) {
      out[key] = requireString(source[key], label, { maxLength: MAX_PATH, allowEmpty: true });
    }
  }
  if (source.filesSide !== undefined && source.filesSide !== null) {
    if (!["A", "B"].includes(source.filesSide)) throw new Error("无效的文件位置");
    out.filesSide = source.filesSide;
  }
  if (source.envAllow !== undefined && source.envAllow !== null) {
    if (!["A", "B", "AB"].includes(source.envAllow)) throw new Error("无效的执行环境");
    out.envAllow = source.envAllow;
  }
  if (source.title !== undefined && source.title !== null) {
    out.title = requireString(source.title, "会话标题", { maxLength: MAX_TITLE, allowEmpty: true });
  }
  return out;
}

export function validateSwitchHostPayload(payload) {
  const source = requireObject(payload, "切换 Host 参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    profileId: validateId(source.profileId, "服务器 ID"),
  };
}

const ATTACHMENT_TYPES = new Set([
  "text/plain", "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp",
  "audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4",
]);

// The renderer supplies File bytes, never an absolute path for the main
// process to open. Strip extra fields before handing the payload to the Host.
function validateAttachments(items) {
  if (items === undefined) return [];
  if (!Array.isArray(items) || items.length > 4) throw new Error("最多发送 4 个附件");
  let remaining = 2 * 1024 * 1024;
  let textRemaining = 256 * 1024;
  return Array.from(items, (item) => {
    const { name, mimeType, data } = requireObject(item, "附件");
    requireString(name, "附件名称", { maxLength: 255 });
    if (!name.trim() || [".", ".."].includes(name.trim()) || /[\\/]/.test(name)) throw new Error("附件名称无效");
    if (!ATTACHMENT_TYPES.has(mimeType)) throw new Error("不支持该附件类型");
    if (typeof data !== "string" || !data.length || data.length > Math.ceil(remaining / 3) * 4) {
      throw new Error("附件不能为空，合计最多 2 MiB");
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) throw new Error("附件编码无效");
    remaining -= bytes.length;
    if (remaining < 0) throw new Error("附件合计最多 2 MiB");
    if (mimeType === "text/plain") {
      textRemaining -= bytes.length;
      if (textRemaining < 0) throw new Error("文本附件合计最多 256 KiB");
      if (bytes.includes(0) || !Buffer.from(bytes.toString("utf8")).equals(bytes)) {
        throw new Error("文本附件必须为 UTF-8 编码且不含空字符");
      }
    }
    return { name, mimeType, data };
  });
}

export function validatePromptPayload(payload) {
  const source = requireObject(payload, "发送消息参数");
  const attachments = validateAttachments(source.attachments);
  const text = requireString(source.text, "消息内容", {
    maxLength: MAX_PROMPT_CHARS,
    multiline: true,
    allowEmpty: attachments.length > 0,
  });
  const conversationId = validateId(source.conversationId, "会话 ID");
  return attachments.length ? { conversationId, text, attachments } : { conversationId, text };
}

/** Payload for drafts:set (one conversation's composer draft). */
export function validateDraftPayload(payload) {
  const source = requireObject(payload, "草稿参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    shared: source.shared === true,
    text: requireString(source.text, "草稿内容", {
      maxLength: MAX_DRAFT_CHARS,
      allowEmpty: true,
      multiline: true,
    }),
  };
}

export function validatePermissionPayload(payload) {
  const source = requireObject(payload, "权限回复参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    requestId: validateId(source.requestId, "权限请求 ID"),
    optionId:
      source.optionId === null || source.optionId === undefined
        ? null
        : requireString(source.optionId, "权限选项 ID", { maxLength: 256 }),
  };
}

export function validateQuestionPayload(payload) {
  const source = requireObject(payload, "提问回复参数");
  const action = source.action;
  if (action !== "accept" && action !== "decline" && action !== "cancel") {
    throw new Error("无效的参数：回答动作");
  }
  let content;
  if (action === "accept" && source.content !== undefined && source.content !== null) {
    const raw = requireObject(source.content, "回答内容");
    content = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key.length === 0 || key.length > MAX_ID) throw new Error("无效的参数：回答字段名");
      if (value === null || value === undefined) continue;
      if (typeof value === "string") {
        content[key] = requireString(value, "回答内容", { maxLength: 100_000, allowEmpty: true, multiline: true });
      } else if (typeof value === "boolean") {
        content[key] = value;
      } else if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("无效的参数：回答数字");
        content[key] = value;
      } else if (Array.isArray(value)) {
        if (value.length > 1000) throw new Error("参数过长：回答列表");
        content[key] = value.map((item) =>
          requireString(item, "回答列表项", { maxLength: 100_000, allowEmpty: true, multiline: true }),
        );
      } else {
        throw new Error("无效的参数：回答内容类型");
      }
    }
  }
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    requestId: validateId(source.requestId, "提问请求 ID"),
    action,
    ...(content !== undefined ? { content } : {}),
  };
}

export function validateSetOptionPayload(payload) {
  const source = requireObject(payload, "设置选项参数");
  const value = source.value;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new Error("无效的参数：选项值");
  }
  if (typeof value === "string" && (value.length > 1024 || hasForbiddenControl(value, { multiline: true }))) {
    throw new Error("参数过长或包含无效字符：选项值");
  }
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    configId: requireString(source.configId, "配置项 ID", { maxLength: 256 }),
    value,
  };
}

export function validateRenamePayload(payload) {
  const source = requireObject(payload, "重命名参数");
  return {
    conversationId: validateId(source.conversationId, "会话 ID"),
    title: requireString(source.title, "会话标题", { maxLength: MAX_TITLE, allowEmpty: true }),
  };
}

/** Optional paging options for conversation:getMessages. */
export function validateConversationHistoryOptions(options) {
  if (options === undefined || options === null) return {};
  const source = requireObject(options, "历史分页参数");
  const out = {};
  if (source.limit !== undefined && source.limit !== null) {
    if (!Number.isInteger(source.limit) || source.limit < 1 || source.limit > 1000) {
      throw new Error("无效的分页条数");
    }
    out.limit = source.limit;
  }
  if (source.before !== undefined && source.before !== null) {
    if (!Number.isInteger(source.before) || source.before < 0 || source.before > 10_000_000) {
      throw new Error("无效的历史位置");
    }
    out.before = source.before;
  }
  if (out.before !== undefined && out.limit === undefined) {
    throw new Error("分页参数缺少 limit");
  }
  return out;
}

export function validateOpenExternalUrl(url) {
  if (!isHttpUrl(url)) throw new Error("只允许打开 http 或 https 链接");
  return url;
}

export function validatePeerPairPayload(payload) {
  const source = requireObject(payload, "配对参数");
  const address = noWhitespace(requireString(source.address, "电脑地址", { maxLength: 255 }), "电脑地址");
  const port = source.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("无效的端口");
  return { address, port };
}

export function validateConfirmPairPayload(payload) {
  const source = requireObject(payload, "配对确认参数");
  return {
    pairingId: validateId(source.pairingId, "配对 ID"),
    code: requireString(source.code, "配对码", { maxLength: MAX_PEER_CODE }),
  };
}

export function validatePeerApprovePayload(payload) {
  const source = requireObject(payload, "审批设置参数");
  if (source.approve !== "owner" && source.approve !== "peer") throw new Error("无效的审批设置");
  return { peerId: validateId(source.peerId, "电脑 ID"), approve: source.approve };
}

/** Settings patch for peer:setSettings; only known keys with valid types. */
export function validatePeerSettingsPatch(patch) {
  const source = requireObject(patch, "共享设置");
  const out = {};
  if (source.enabled !== undefined) {
    if (typeof source.enabled !== "boolean") throw new Error("无效的参数：enabled");
    out.enabled = source.enabled;
  }
  if (source.discoverable !== undefined) {
    if (typeof source.discoverable !== "boolean") throw new Error("无效的参数：discoverable");
    out.discoverable = source.discoverable;
  }
  if (source.name !== undefined) {
    out.name = requireString(source.name, "电脑名称", { maxLength: 64, allowEmpty: true });
  }
  if (source.shareMode !== undefined) {
    if (!["off", "read", "continue"].includes(source.shareMode)) throw new Error("无效的共享模式");
    out.shareMode = source.shareMode;
  }
  for (const key of ["port", "discoveryPort"]) {
    if (source[key] === undefined) continue;
    const n = source[key];
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error("无效的端口");
    out[key] = n;
  }
  return out;
}

export function validateCreateSharedConversationPayload(input) {
  const source = requireObject(input, "创建共享会话参数");
  const out = {
    peerId: validateId(source.peerId, "电脑 ID"),
    workspaceId: validateId(source.workspaceId, "工作区 ID"),
  };
  if (source.harnessId !== undefined && source.harnessId !== null) {
    out.harnessId = requireString(source.harnessId, "Harness ID", { maxLength: MAX_NAME });
  }
  if (source.title !== undefined && source.title !== null) {
    out.title = requireString(source.title, "会话标题", { maxLength: MAX_TITLE, allowEmpty: true });
  }
  return out;
}

/** Toggle for a trusted plugin: enable/disable by plugin id. */
export function validatePluginTogglePayload(payload) {
  const source = requireObject(payload, "插件设置参数");
  const pluginId = requireString(source.pluginId, "插件 ID", { maxLength: MAX_NAME });
  if (typeof source.enabled !== "boolean") throw new Error("无效的参数：enabled");
  return { pluginId, enabled: source.enabled };
}

const MAX_PLUGIN_VIEW_INPUT_CHARS = 256_000;

/** A plugin-provided view input: a plain object with a bounded serialized size. */
function validatePluginInput(input, label = "input") {
  if (input === undefined || input === null) return undefined;
  if (!isPlainObject(input)) throw new Error(`无效的参数：${label}`);
  let serialized;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new Error(`无效的参数：${label}`);
  }
  if (serialized.length > MAX_PLUGIN_VIEW_INPUT_CHARS) throw new Error(`参数过大：${label}`);
  return input;
}

const PLUGIN_VIEW_FIELDS = {
  panel: { idField: "panelId", idLabel: "面板 ID" },
  sidebar: { idField: "sidebarId", idLabel: "侧栏组件 ID" },
  settings: { idField: "settingsId", idLabel: "设置页 ID" },
  connection: { idField: "connectionId", idLabel: "连接栏组件 ID" },
};

function pluginViewFields(kind) {
  const fields = PLUGIN_VIEW_FIELDS[kind];
  if (!fields) throw new Error(`未知的插件页面类型：${String(kind)}`);
  return fields;
}

/** Payload for plugin:panel, plugin:sidebar and plugin:settings (render a plugin view). */
export function validatePluginViewPayload(payload, kind = "panel") {
  const source = requireObject(payload, "插件页面参数");
  const pluginId = requireString(source.pluginId, "插件 ID", { maxLength: MAX_NAME });
  const { idField, idLabel } = pluginViewFields(kind);
  const viewId = requireString(source[idField], idLabel, { maxLength: MAX_NAME });
  const input = validatePluginInput(source.input);
  return { pluginId, [idField]: viewId, input };
}

/** Payload for plugin:panelAction, plugin:sidebarAction and plugin:settingsAction. */
export function validatePluginActionPayload(payload, { kind = "panel" } = {}) {
  const source = requireObject(payload, "插件操作参数");
  const pluginId = requireString(source.pluginId, "插件 ID", { maxLength: MAX_NAME });
  const { idField, idLabel } = pluginViewFields(kind);
  const viewId = requireString(source[idField], idLabel, { maxLength: MAX_NAME });
  let action;
  if (source.action !== undefined && source.action !== null) {
    action = validatePluginInput(source.action, "action");
  }
  const input = validatePluginInput(source.input);
  return { pluginId, [idField]: viewId, action, input };
}

/** Payload for plugin:marketInstall and plugin:marketUpdate. */
export function validatePluginMarketPayload(payload) {
  const source = requireObject(payload, "插件市场参数");
  return requireString(source.pluginId, "插件 ID", { maxLength: MAX_NAME });
}
