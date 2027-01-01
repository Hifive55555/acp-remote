// Shared error classification for the Electron main process and the renderer.
// This module is plain ESM so Node (controller) and Vite (UI) can both use it.

import { DEFAULT_LOCALE, matchLocale } from "./locale.mjs";

export const ERROR_KINDS = Object.freeze({
  "harness-config": {
    label: "Harness configuration error",
    title: "Harness configuration file has errors",
    summary:
      "The Harness failed to start or load its configuration and the process exited. This is a Harness configuration problem, not an SSH connection problem and not caused by the message you sent.",
    hint: "Fix the configuration file described below and retry. If another tool generated it, check that the tool or Harness version matches.",
  },
  "acp-internal": {
    label: "ACP internal error",
    title: "ACP / Harness process error",
    summary:
      "The Harness (ACP agent) process exited unexpectedly, the ACP protocol is incompatible, or it returned a Harness/ACP internal error. This is not a lost server connection and may not be caused by your action.",
    hint: "Retry or start a new conversation. If this keeps happening, expand the original error and share the Harness logs or stack trace with the Harness provider.",
  },
  provider: {
    label: "Model service error",
    title: "The model service returned an error",
    summary:
      "The Harness is running, but a call to the model service (Provider / API gateway) failed. Common causes are an invalid key, quota, model name, or an upstream outage.",
    hint: "Check the model and Provider settings, or switch models below the composer and retry.",
  },
  auth: {
    label: "Authentication error",
    title: "Authentication is required",
    summary:
      "The Harness requires valid credentials before it can start or continue this conversation.",
    hint: "Open Harness settings to save an API key, sign in, or reuse the Host CLI login/config, then retry.",
  },
  "continuation-unavailable": {
    label: "Cannot continue this request",
    title: "The current session cannot continue the previous request",
    summary:
      "This Harness does not support automatic continuation for interrupted requests, or the continuation path for this interruption is already used up. The conversation history is preserved.",
    hint: "Send a new message describing what to do next, or start a new conversation. You can also resend your previous request.",
  },
  connection: {
    label: "Connection error",
    title: "Failed to connect to or mount the server",
    summary:
      "Something went wrong with the client-to-Host connection, the SSH reverse tunnel, or the workspace mount.",
    hint: "Check the connection status for the Host and reconnect if needed. Shared mounts also require sshfs and TCP forwarding on the server.",
  },
  "harness-unavailable": {
    label: "Harness unavailable",
    title: "This Harness cannot be used on the current Host",
    summary:
      "The target Host does not have this Harness installed, its command cannot be found, or the Harness does not support the selected execution mode.",
    hint: "Install or repair the Harness on that Host, refresh the Harness list, or start a new conversation with a different Harness.",
  },
  "harness-runtime": {
    label: "Harness runtime error",
    title: "The Harness CLI is not compatible with the current Node.js runtime",
    summary:
      "The system Node.js or Electron runtime cannot load this Harness CLI's native modules. ACP Remote uses its managed Node.js runtime when available, but the Harness was launched with an incompatible runtime.",
    hint: "Open Harness settings, run Check health or Recheck, and install or repair the Harness component so ACP Remote can use its managed Node.js runtime. If the problem persists, make sure the system Node.js version satisfies the plugin requirement.",
  },
  "harness-bridge": {
    label: "Harness bridge error",
    title: "The Harness ACP bridge failed to activate",
    summary:
      "The Harness process started, but its bundled ACP bridge plugin did not activate, so the client cannot initialize a session. This is usually caused by an incompatible Harness CLI and plugin version pairing or a module loading error.",
    hint: "Open Harness settings, update or reinstall the Harness plugin (for DeepSeek Harness, official.harness-dsh 0.6.2 or newer), then run Check health or retry.",
  },
  permission: {
    label: "Permission error",
    title: "Permission denied",
    summary: "The server, Host, or Harness denied permission for this operation.",
    hint: "Check the server user and file/directory permissions, then retry.",
  },
  input: {
    label: "Input error",
    title: "The operation could not be completed",
    summary: "The request parameters or current state do not meet the requirements for this operation.",
    hint: "Adjust as described below and retry.",
  },
  host: {
    label: "Host error",
    title: "Host protocol or service error",
    summary:
      "An RPC call between the client and the Host failed, or the Host returned an internal error.",
    hint: "Try refreshing or reconnecting the Host. If it keeps happening, check the original error and report it to the client maintainers.",
  },
  unknown: {
    label: "Unknown error",
    title: "Operation failed",
    summary: "The client received an error it cannot classify yet.",
    hint: "Expand the original error for technical details. Retry, or report the original error to the maintainers.",
  },
});

/** Chinese copy for the English message keys above and for dynamic facts. */
const ZH_CN = {
  // Error kinds
  "Harness configuration error": "Harness 配置错误",
  "Harness configuration file has errors": "Harness 配置文件有误",
  "The Harness failed to start or load its configuration and the process exited. This is a Harness configuration problem, not an SSH connection problem and not caused by the message you sent.":
    "Harness 在启动或加载配置时失败，进程随之退出。这属于 Harness 自身的配置问题，不是 SSH 连接问题，也不是你发送的消息导致的。",
  "Fix the configuration file described below and retry. If another tool generated it, check that the tool or Harness version matches.":
    "根据下面的配置信息修正对应文件后重试；如果配置由其他工具自动生成，请检查生成它的工具或 Harness 版本是否匹配。",
  "ACP internal error": "ACP 内部错误",
  "ACP / Harness process error": "ACP / Harness 进程异常",
  "The Harness (ACP agent) process exited unexpectedly, the ACP protocol is incompatible, or it returned a Harness/ACP internal error. This is not a lost server connection and may not be caused by your action.":
    "Harness（ACP Agent）进程异常退出、ACP 协议不兼容，或返回了 Harness/ACP 内部错误。这不是服务器连接断开，也不一定是你的操作问题。",
  "Retry or start a new conversation. If this keeps happening, expand the original error and share the Harness logs or stack trace with the Harness provider.":
    "可以重试或新建对话；如果反复出现，请展开原始错误，把 Harness 的日志或堆栈反馈给 Harness 提供方。",
  "Model service error": "模型服务错误",
  "The model service returned an error": "模型服务返回了错误",
  "The Harness is running, but a call to the model service (Provider / API gateway) failed. Common causes are an invalid key, quota, model name, or an upstream outage.":
    "Harness 已正常运行，但调用模型服务（Provider / API 网关）失败。常见原因是密钥、额度、模型名或上游服务异常。",
  "Check the model and Provider settings, or switch models below the composer and retry.":
    "检查模型与 Provider 配置，或在输入框下方切换模型后重试。",
  "Authentication error": "认证错误",
  "Authentication is required": "需要认证",
  "The Harness requires valid credentials before it can start or continue this conversation.":
    "Harness 需要有效的认证凭据才能启动或继续此会话。",
  "Open Harness settings to save an API key, sign in, or reuse the Host CLI login/config, then retry.":
    "请打开 Harness 设置保存 API Key、完成登录，或复用 Host 上已有的 CLI 登录/配置后重试。",
  "Cannot continue this request": "无法继续上次请求",
  "The current session cannot continue the previous request": "当前会话无法自动继续上次请求",
  "This Harness does not support automatic continuation for interrupted requests, or the continuation path for this interruption is already used up. The conversation history is preserved.":
    "当前 Harness 不支持自动继续被中断的请求，或本次中断的可继续路径已用尽；会话记录仍然保留。",
  "Send a new message describing what to do next, or start a new conversation. You can also resend your previous request.":
    "请直接输入新消息说明下一步，或新建对话；也可以重新发送上一条请求。",
  "Connection error": "连接错误",
  "Failed to connect to or mount the server": "与服务器的连接或挂载失败",
  "Something went wrong with the client-to-Host connection, the SSH reverse tunnel, or the workspace mount.":
    "客户端与 Host 之间的连接、SSH 反向隧道或工作区挂载出了问题。",
  "Check the connection status for the Host and reconnect if needed. Shared mounts also require sshfs and TCP forwarding on the server.":
    "检查对应 Host 的连接状态，必要时重新连接；共享挂载还需要服务器安装 sshfs 且允许 TCP 转发。",
  "Harness unavailable": "Harness 不可用",
  "This Harness cannot be used on the current Host": "当前 Host 上无法使用这个 Harness",
  "The target Host does not have this Harness installed, its command cannot be found, or the Harness does not support the selected execution mode.":
    "目标 Host 上没有安装该 Harness、命令找不到，或该 Harness 不支持当前选择的运行方式。",
  "Install or repair the Harness on that Host, refresh the Harness list, or start a new conversation with a different Harness.":
    "在对应 Host 上安装或修复 Harness 后刷新 Harness 列表，或新建对话选择其他 Harness。",
  "Harness runtime error": "Harness 运行时错误",
  "The Harness CLI is not compatible with the current Node.js runtime":
    "Harness CLI 与当前 Node.js 运行时版本不兼容",
  "The system Node.js or Electron runtime cannot load this Harness CLI's native modules. ACP Remote uses its managed Node.js runtime when available, but the Harness was launched with an incompatible runtime.":
    "系统 Node.js 或 Electron 运行时无法加载该 Harness CLI 的原生模块。ACP Remote 会在可用时使用托管 Node.js 运行时，但当前 Harness 是使用不兼容的运行时启动的。",
  "Open Harness settings, run Check health or Recheck, and install or repair the Harness component so ACP Remote can use its managed Node.js runtime. If the problem persists, make sure the system Node.js version satisfies the plugin requirement.":
    "请打开 Harness 设置，运行“检查健康状态”或“重新检测”，并安装或修复 Harness 组件，以便 ACP Remote 使用其托管 Node.js 运行时。如果问题仍然存在，请确认系统 Node.js 版本满足插件要求。",
  "Harness bridge error": "Harness 桥接错误",
  "The Harness ACP bridge failed to activate": "Harness ACP 桥接入口未能激活",
  "The Harness process started, but its bundled ACP bridge plugin did not activate, so the client cannot initialize a session. This is usually caused by an incompatible Harness CLI and plugin version pairing or a module loading error.":
    "Harness 进程已启动，但随插件打包的 ACP 桥接入口未能激活，客户端因此无法初始化会话。常见原因是 Harness CLI 与插件版本不匹配，或模块加载失败。",
  "Open Harness settings, update or reinstall the Harness plugin (for DeepSeek Harness, official.harness-dsh 0.6.2 or newer), then run Check health or retry.":
    "请打开 Harness 设置，更新或重新安装 Harness 插件（DeepSeek Harness 请安装 official.harness-dsh 0.6.2 或更新版本），然后运行“检查健康状态”或重试。",
  "Permission error": "权限错误",
  "Permission denied": "权限不足或被拒绝",
  "The server, Host, or Harness denied permission for this operation.":
    "服务器、Host 或 Harness 拒绝了当前操作的权限。",
  "Check the server user and file/directory permissions, then retry.":
    "检查服务器用户、文件或目录权限后重试。",
  "Input error": "操作错误",
  "The operation could not be completed": "操作无法完成",
  "The request parameters or current state do not meet the requirements for this operation.":
    "请求的参数或当前状态不满足操作条件。",
  "Adjust as described below and retry.": "根据下方说明调整后重试。",
  "Host error": "Host 错误",
  "Host protocol or service error": "Host 协议或服务出错",
  "An RPC call between the client and the Host failed, or the Host returned an internal error.":
    "客户端与 Host 之间的协议调用失败，或 Host 返回了内部错误。",
  "Try refreshing or reconnecting the Host. If it keeps happening, check the original error and report it to the client maintainers.":
    "尝试刷新或重新连接对应 Host；如果持续出现，请查看原始错误并反馈给客户端维护者。",
  "Unknown error": "未知错误",
  "Operation failed": "操作失败",
  "The client received an error it cannot classify yet.": "客户端收到了一个暂时无法归类的错误。",
  "Expand the original error for technical details. Retry, or report the original error to the maintainers.":
    "展开原始错误查看技术细节；可以重试，或把原始错误反馈给维护者。",
  // Dynamic facts and hints
  "Harness configuration file could not be parsed; the process exited":
    "Harness 配置文件无法解析，进程已退出",
  "Configuration key: {key}": "配置项：{key}",
  "Configuration file: {path}": "配置文件：{path}",
  "Unsupported value: {value}{location}": "不支持的值：{value}{location}",
  " (line {line}, column {column})": "（第 {line} 行第 {column} 列）",
  "Failed to parse at line {line}, column {column}": "解析失败位置：第 {line} 行第 {column} 列",
  "Supported values: {values}": "支持的值：{values}",
  "Check the configuration file {path}, fix any values not supported by the current Harness version, then retry.":
    "检查配置文件 {path}，修正其中不被当前 Harness 版本支持的值后重试。",
  "Error code: {code}": "错误代码：{code}",
  "The Harness returned an internal error; a common cause is that the selected model is not supported by the server gateway/Provider. Switch models below the composer and retry, or start a new conversation.":
    "Harness 返回了内部错误；常见原因是当前所选模型不被服务端网关/Provider 支持。可以在输入框下方切换模型后重试，或新建对话。",
  "{label}: {title}": "{label}：{title}",
};

function normalizeLocale(locale) {
  return matchLocale(locale) || DEFAULT_LOCALE;
}

const HARNESS_RUNTIME_FAILURE_RE =
  /node-addon-require-builtin|unsupported\/no-(?:getter|context)|x64 sysv getter|vptr_image|unsupported electron runtime fingerprint|harness runtime error|harness 运行时错误|not compatible with the current node\.js runtime|not compatible with this harness cli|harness cli.*not compatible|harness cli.*不兼容|node\.js.*not compatible|node\.js 运行时.*(?:不兼容|不满足)|运行时.*不兼容|node\.js runtime .*does not satisfy|node\.js runtime.*not available for this harness/i;

const HARNESS_BRIDGE_FAILURE_RE =
  /ERR_REQUIRE_ESM_RACE_CONDITION|ERR_REQUIRE_ASYNC_MODULE|acp-remote-bridge[\s\S]{0,300}?failed to (?:import|activate)|harness acp bridge failed to activate|harness acp 桥接入口未能激活|harness bridge failed to activate|harness 桥接入口未能激活/i;

const MODEL_UNSUPPORTED_RE =
  /model[\s\S]{0,60}?(?:not[\s_ -]+(?:found|supported|available|valid|enabled|allowed)|unsupported|unavailable|invalid|does[\s_ -]+not[\s_ -]+exist)|(?:unsupported|unknown|invalid|unavailable)[\s_ -]+model|does[\s_ -]+not[\s_ -]+support[\s\S]{0,40}?model|模型[\s\S]{0,40}?(?:不支持|不被[\s\S]{0,20}?支持|不存在|不可用|无效|未找到|没有找到)|不支持[\s\S]{0,40}?模型/i;

const AUTH_REQUIRED_RE =
  /\bauthentication (?:is )?(?:required|needed|not configured|not set up)\b|\b(?:not authenticated|unauthenticated)\b|\b(?:login|sign[- ]?in) (?:is )?required\b|\bplease (?:log|sign) in\b|\bplugin harness is missing secrets\b|\bharness is missing secrets\b|\bmissing (?:api key|credentials?|authentication)\b|\b(?:api key|credentials?) (?:is |are )?(?:missing|not configured|required)\b|需要认证|尚未认证|未认证|请先登录|需要登录|未登录|缺少(?:认证|凭据|密钥)|插件 harness 缺少密钥/i;

const TOKEN_REFRESH_AUTH_FAILURE_RE =
  /\baccess token could not be refreshed\b|\brefresh token (?:was|has been|is) (?:revoked|expired|already used)\b|\b(?:log|sign) out and (?:sign|log) in again\b|\byou have been logged out\b|\binvalidated oauth token\b|\btoken_revoked\b|刷新令牌.*(?:撤销|过期)|访问令牌.*无法刷新/i;

const CONTINUATION_UNAVAILABLE_RE =
  /generation continuation is not available for this session|generation continuation is unavailable|当前会话无法继续上次请求|无法继续上次请求|cannot continue the (?:previous|last) request|continuation (?:is )?(?:not available|unavailable)/i;

/** Whether a raw error indicates an incompatible Node.js / Electron runtime. */
export function isHarnessRuntimeError(input) {
  const message = asErrorParts(input).message;
  return Boolean(message && HARNESS_RUNTIME_FAILURE_RE.test(message));
}

/** Whether an error describes a Harness ACP bridge that never activated. */
export function isHarnessBridgeError(input) {
  const message = asErrorParts(input).message;
  return Boolean(message && HARNESS_BRIDGE_FAILURE_RE.test(message));
}

/** Whether a raw error says the Harness cannot continue the last request. */
export function isContinuationUnavailableError(input, code = null) {
  const message = asErrorParts(input, code).message;
  return Boolean(message && CONTINUATION_UNAVAILABLE_RE.test(message));
}

/**
 * Whether a prompt/setOption error says the selected model is not supported.
 * The renderer uses this to refresh the Harness model catalog automatically.
 */
export function isModelUnsupportedError(input, code = null) {
  const message = asErrorParts(input, code).message;
  return Boolean(message && MODEL_UNSUPPORTED_RE.test(message));
}

/** Translate a message, falling back to the English source key. */
function localize(locale, key, vars) {
  const template = locale === "zh-CN" ? ZH_CN[key] ?? key : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

function localizedKind(locale, kind) {
  const meta = ERROR_KINDS[kind];
  return {
    label: localize(locale, meta.label),
    title: localize(locale, meta.title),
    summary: localize(locale, meta.summary),
    hint: localize(locale, meta.hint),
  };
}

function asErrorParts(input, code) {
  if (typeof input === "string") {
    return { message: input.trim(), code: code || null };
  }
  if (input && typeof input === "object") {
    const message = input.message ?? input.error ?? "";
    return {
      message: String(message).trim(),
      code: code || (typeof input.code === "string" ? input.code : null),
    };
  }
  return { message: String(input ?? "").trim(), code: code || null };
}

function extractConfigFacts(rawMessage, locale) {
  const facts = [];
  const parseMatch = rawMessage.match(
    /failed to parse\s+([A-Za-z0-9_.-]+)\s+path\s+[`'"]([^`'"]+)[`'"]/i,
  );
  const configKey = parseMatch?.[1] || null;
  const configPath = parseMatch?.[2] || null;
  const variantMatch = rawMessage.match(/unknown variant\s+[`'"]([^`'"]+)[`'"]/i);
  const invalidValue = variantMatch?.[1] || null;
  const expectedMatch = rawMessage.match(
    /expected one of\s+([\s\S]+?)(?=\s+at line\s+\d+\s+column\s+\d+|\s*$)/i,
  );
  const expected = expectedMatch?.[1]
    ? expectedMatch[1]
        .replace(/[`'"]/g, "")
        .split(/\s*,\s*/)
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  const locationMatch = rawMessage.match(/at line\s+(\d+)\s+column\s+(\d+)/i);
  const line = locationMatch?.[1] || null;
  const column = locationMatch?.[2] || null;

  if (configKey) facts.push(localize(locale, "Configuration key: {key}", { key: configKey }));
  if (configPath) facts.push(localize(locale, "Configuration file: {path}", { path: configPath }));
  if (invalidValue) {
    const where =
      line && column
        ? localize(locale, " (line {line}, column {column})", { line, column })
        : "";
    facts.push(
      localize(locale, "Unsupported value: {value}{location}", {
        value: invalidValue,
        location: where,
      }),
    );
  } else if (line && column) {
    facts.push(localize(locale, "Failed to parse at line {line}, column {column}", { line, column }));
  }
  if (expected.length) {
    facts.push(
      localize(locale, "Supported values: {values}", {
        values: expected.join(locale === "zh-CN" ? "、" : ", "),
      }),
    );
  }
  return { facts, configPath };
}

function pick(message, pattern) {
  return pattern.test(message);
}

/**
 * Classify a raw error string / Error object into a user-facing error card.
 * The classifier is intentionally message-based (with optional ACP/Host code)
 * so legacy hosts and plain thrown errors work without protocol changes.
 */
export function classifyError(input, code = null, locale = DEFAULT_LOCALE) {
  const activeLocale = normalizeLocale(locale);
  const parts = asErrorParts(input, code);
  const message = parts.message;
  const errorCode = parts.code;
  const lower = message.toLowerCase();
  const normalizedCode = String(errorCode || "").toUpperCase();

  let kind = "unknown";
  let facts = [];
  let hint = null;
  let title = ERROR_KINDS.unknown.title;
  let summary = ERROR_KINDS.unknown.summary;

  const isConfigError =
    pick(message, /error loading config/i) ||
    pick(message, /failed to parse\s+[^\s]+\s+path/i) ||
    (pick(message, /unknown variant/i) && pick(message, /expected one of/i)) ||
    pick(message, /invalid (?:config|configuration)/i) ||
    pick(message, /(?:config|configuration).*(?:invalid|error|failed)/i);

  if (isHarnessRuntimeError(message)) {
    kind = "harness-runtime";
    title = ERROR_KINDS[kind].title;
  } else if (normalizedCode === "EACP_BRIDGE" || isHarnessBridgeError(message)) {
    kind = "harness-bridge";
    title = ERROR_KINDS[kind].title;
    const code = message.match(/\bERR_[A-Z0-9_]+\b/)?.[0];
    if (code) facts.push(localize(activeLocale, "Error code: {code}", { code }));
  } else if (isConfigError) {
    kind = "harness-config";
    const extracted = extractConfigFacts(message, activeLocale);
    facts = extracted.facts;
    if (extracted.configPath) {
      hint = localize(
        activeLocale,
        "Check the configuration file {path}, fix any values not supported by the current Harness version, then retry.",
        { path: extracted.configPath },
      );
    }
    title = extracted.configPath
      ? localize(activeLocale, "Harness configuration file could not be parsed; the process exited")
      : ERROR_KINDS[kind].title;
  } else if (AUTH_REQUIRED_RE.test(message) || TOKEN_REFRESH_AUTH_FAILURE_RE.test(message)) {
    kind = "auth";
    title = ERROR_KINDS[kind].title;
  } else if (
    pick(message, /\bauth\b|invalid api key|unauthorized|authentication failed|rate ?limit|quota|insufficient|billing|payment required/i) ||
    pick(message, /model.*(?:not found|not supported|unsupported|unavailable|invalid)/i) ||
    /\b(?:401|402|403|429|500|502|503|504)\b/.test(lower) ||
    pick(message, /upstream|bad gateway|provider/i)
  ) {
    kind = "provider";
  } else if (isContinuationUnavailableError(message, errorCode)) {
    kind = "continuation-unavailable";
    title = ERROR_KINDS[kind].title;
  } else if (
    normalizedCode === "EACP_UNSUPPORTED" &&
    !pick(message, /auth|unauthori[sz]ed|api key|invalid key|credential|401|403/i) ||
    pick(
      message,
      /未找到命令|harness 不可用|选择的 harness 实例不存在|没有这个会话使用的 harness|harness.*不支持|不支持.*harness|command not found|harness.*unavailable|selected harness instance does not exist|no harness\b|harness.*does not support|does not support.*harness|harness.*not support|unsupported.*harness/i,
    )
  ) {
    kind = "harness-unavailable";
  } else if (
    normalizedCode.startsWith("EACP") ||
    pick(
      message,
      /harness 进程已退出|harness 连接已关闭|harness 未运行|harness rpc error|harness 的 |session\/new|session\/prompt|acp (?:协议|内部)|^internal error\b|harness 内部错误|harness process (?:has )?exited|harness connection (?:is )?closed|harness (?:is )?not running|harness internal error|harness returned an internal error|acp (?:protocol|internal)/i,
    )
  ) {
    kind = "acp-internal";
  } else if (
    normalizedCode === "EMOUNT" ||
    pick(
      message,
      /host 未连接|host 连接已断开|该服务器当前未连接|服务器.*未连接|连接已断开|sshfs|反向隧道|sftp|工作区挂载|mount\.(?:create|remove)|econnrefused|etimedout|enotfound|ehostunreach|host (?:is )?not connected|host connection (?:is )?closed|host input channel|not connected to (?:a server|the target server|the other computer)|connection (?:is )?(?:closed|lost|cancelled|changed|failed)|ssh connection failed|ssh client.*not found|node(?:\.js)?.*not found|failed to connect|cannot connect|reverse tunnel|remote forwarding|workspace[- ]mount|the peer (?:closed|refused).*connection|the peer connection was lost/i,
    )
  ) {
    kind = "connection";
  } else if (
    normalizedCode === "EACCES" ||
    normalizedCode === "EPERM" ||
    pick(message, /权限不足|没有权限|拒绝访问|permission denied|eacces|eperm/i)
  ) {
    kind = "permission";
  } else if (
    normalizedCode === "ENOTFOUND" ||
    pick(message, /unknown method|host 请求失败|host 协议|host request failed|host protocol/i)
  ) {
    kind = "host";
  } else if (
    normalizedCode === "EINVAL" ||
    normalizedCode === "EBUSY" ||
    pick(
      message,
      /会话不存在|消息不能为空|不能为空|必须|无效|不存在|无法切换|当前回合仍在运行|请选择|invalid\b|must\b|does not exist|cannot\b|not found|still running|please select|already running|already connected|already deleted|requires\b|missing\b/i,
    )
  ) {
    kind = "input";
  }

  const meta = localizedKind(activeLocale, kind);
  if (
    kind === "acp-internal" &&
    pick(message, /^internal error\b|harness 内部错误|harness internal error|internal error/i)
  ) {
    hint = localize(
      activeLocale,
      "The Harness returned an internal error; a common cause is that the selected model is not supported by the server gateway/Provider. Switch models below the composer and retry, or start a new conversation.",
    );
  }
  return {
    kind,
    label: meta.label,
    title:
      kind === "unknown"
        ? message || meta.title
        : localize(activeLocale, title) || meta.title,
    summary: kind === "unknown" ? meta.summary : meta.summary,
    hint: hint || meta.hint,
    facts,
    detail: message || meta.title,
    code: errorCode || null,
  };
}

/** Short one-line form for toasts and compact status text. */
export function errorBrief(input, code = null, locale = DEFAULT_LOCALE) {
  const activeLocale = normalizeLocale(locale);
  const info = classifyError(input, code, activeLocale);
  if (info.kind === "unknown") return info.detail || info.title;
  return localize(activeLocale, "{label}: {title}", {
    label: info.label,
    title: info.title,
  });
}
