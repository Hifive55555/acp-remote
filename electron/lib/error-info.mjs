// Shared error classification for the Electron main process and the renderer.
// This module is plain ESM so Node (controller) and Vite (UI) can both use it.

export const ERROR_KINDS = Object.freeze({
  "harness-config": {
    label: "Harness 配置错误",
    title: "Harness 配置文件有误",
    summary:
      "Harness 在启动或加载配置时失败，进程随之退出。这属于 Harness 自身的配置问题，不是 SSH 连接问题，也不是你发送的消息导致的。",
    hint: "根据下面的配置信息修正对应文件后重试；如果配置由其他工具自动生成，请检查生成它的工具或 Harness 版本是否匹配。",
  },
  "acp-internal": {
    label: "ACP 内部错误",
    title: "ACP / Harness 进程异常",
    summary:
      "Harness（ACP Agent）进程异常退出、ACP 协议不兼容，或返回了 Harness/ACP 内部错误。这不是服务器连接断开，也不一定是你的操作问题。",
    hint: "可以重试或新建对话；如果反复出现，请展开原始错误，把 Harness 的日志或堆栈反馈给 Harness 提供方。",
  },
  provider: {
    label: "模型服务错误",
    title: "模型服务返回了错误",
    summary:
      "Harness 已正常运行，但调用模型服务（Provider / API 网关）失败。常见原因是密钥、额度、模型名或上游服务异常。",
    hint: "检查模型与 Provider 配置，或在输入框下方切换模型后重试。",
  },
  connection: {
    label: "连接错误",
    title: "与服务器的连接或挂载失败",
    summary: "客户端与 Host 之间的连接、SSH 反向隧道或工作区挂载出了问题。",
    hint: "检查对应 Host 的连接状态，必要时重新连接；共享挂载还需要服务器安装 sshfs 且允许 TCP 转发。",
  },
  "harness-unavailable": {
    label: "Harness 不可用",
    title: "当前 Host 上无法使用这个 Harness",
    summary:
      "目标 Host 上没有安装该 Harness、命令找不到，或该 Harness 不支持当前选择的运行方式。",
    hint: "在对应 Host 上安装或修复 Harness 后刷新 Harness 列表，或新建对话选择其他 Harness。",
  },
  permission: {
    label: "权限错误",
    title: "权限不足或被拒绝",
    summary: "服务器、Host 或 Harness 拒绝了当前操作的权限。",
    hint: "检查服务器用户、文件或目录权限后重试。",
  },
  input: {
    label: "操作错误",
    title: "操作无法完成",
    summary: "请求的参数或当前状态不满足操作条件。",
    hint: "根据下方说明调整后重试。",
  },
  host: {
    label: "Host 错误",
    title: "Host 协议或服务出错",
    summary: "客户端与 Host 之间的协议调用失败，或 Host 返回了内部错误。",
    hint: "尝试刷新或重新连接对应 Host；如果持续出现，请查看原始错误并反馈给客户端维护者。",
  },
  unknown: {
    label: "未知错误",
    title: "操作失败",
    summary: "客户端收到了一个暂时无法归类的错误。",
    hint: "展开原始错误查看技术细节；可以重试，或把原始错误反馈给维护者。",
  },
});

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

function extractConfigFacts(message) {
  const facts = [];
  const parseMatch = message.match(
    /failed to parse\s+([A-Za-z0-9_.-]+)\s+path\s+[`'"]([^`'"]+)[`'"]/i,
  );
  const configKey = parseMatch?.[1] || null;
  const configPath = parseMatch?.[2] || null;
  const variantMatch = message.match(/unknown variant\s+[`'"]([^`'"]+)[`'"]/i);
  const invalidValue = variantMatch?.[1] || null;
  const expectedMatch = message.match(
    /expected one of\s+([\s\S]+?)(?=\s+at line\s+\d+\s+column\s+\d+|\s*$)/i,
  );
  const expected = expectedMatch?.[1]
    ? expectedMatch[1]
        .replace(/[`'"]/g, "")
        .split(/\s*,\s*/)
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  const locationMatch = message.match(/at line\s+(\d+)\s+column\s+(\d+)/i);
  const line = locationMatch?.[1] || null;
  const column = locationMatch?.[2] || null;

  if (configKey) facts.push(`配置项：${configKey}`);
  if (configPath) facts.push(`配置文件：${configPath}`);
  if (invalidValue) {
    const where = line && column ? `（第 ${line} 行第 ${column} 列）` : "";
    facts.push(`不支持的值：${invalidValue}${where}`);
  } else if (line && column) {
    facts.push(`解析失败位置：第 ${line} 行第 ${column} 列`);
  }
  if (expected.length) facts.push(`支持的值：${expected.join("、")}`);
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
export function classifyError(input, code = null) {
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

  if (isConfigError) {
    kind = "harness-config";
    const extracted = extractConfigFacts(message);
    facts = extracted.facts;
    if (extracted.configPath) {
      hint = `检查配置文件 ${extracted.configPath}，修正其中不被当前 Harness 版本支持的值后重试。`;
    } else {
      hint = ERROR_KINDS[kind].hint;
    }
    title = extracted.configPath ? "Harness 配置文件无法解析，进程已退出" : ERROR_KINDS[kind].title;
  } else if (
    pick(message, /invalid api key|unauthorized|authentication failed|rate ?limit|quota|insufficient|billing|payment required/i) ||
    pick(message, /model.*(?:not found|not supported|unsupported|unavailable|invalid)/i) ||
    /\b(?:401|402|403|429|500|502|503|504)\b/.test(lower) ||
    pick(message, /upstream|bad gateway|provider/i)
  ) {
    kind = "provider";
  } else if (
    normalizedCode === "EACP_UNSUPPORTED" ||
    pick(message, /未找到命令|harness 不可用|选择的 harness 实例不存在|没有这个会话使用的 harness|harness.*不支持|不支持.*harness/i)
  ) {
    kind = "harness-unavailable";
  } else if (
    normalizedCode.startsWith("EACP") ||
    pick(
      message,
      /harness 进程已退出|harness 连接已关闭|harness 未运行|harness rpc error|harness 的 |session\/new|session\/prompt|acp (?:协议|内部)|^internal error$|harness 内部错误/i,
    )
  ) {
    kind = "acp-internal";
  } else if (
    normalizedCode === "EMOUNT" ||
    pick(message, /host 未连接|host 连接已断开|该服务器当前未连接|服务器.*未连接|连接已断开|sshfs|反向隧道|sftp|工作区挂载|mount\.(?:create|remove)|econnrefused|etimedout|enotfound|ehostunreach/i)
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
    pick(message, /unknown method|host 请求失败|host 协议/i)
  ) {
    kind = "host";
  } else if (
    normalizedCode === "EINVAL" ||
    normalizedCode === "EBUSY" ||
    pick(message, /会话不存在|消息不能为空|不能为空|必须|无效|不存在|无法切换|当前回合仍在运行|请选择/i)
  ) {
    kind = "input";
  }

  const meta = ERROR_KINDS[kind];
  if (
    kind === "acp-internal" &&
    pick(message, /^internal error$|harness 内部错误|internal error/i)
  ) {
    hint =
      "Harness 返回了内部错误；常见原因是当前所选模型不被服务端网关/Provider 支持。可以在输入框下方切换模型后重试，或新建对话。";
  }
  return {
    kind,
    label: meta.label,
    title: kind === "unknown" ? (message || meta.title) : title || meta.title,
    summary: kind === "unknown" ? meta.summary : meta.summary,
    hint: hint || meta.hint,
    facts,
    detail: message || meta.title,
    code: errorCode || null,
  };
}

/** Short one-line form for toasts and compact status text. */
export function errorBrief(input, code = null) {
  const info = classifyError(input, code);
  if (info.kind === "unknown") return info.detail || info.title;
  return `${info.label}：${info.title}`;
}
