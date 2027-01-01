// Validation for IPC payloads coming from the renderer. This is defense in
// depth: the renderer is sandboxed and navigations are blocked, but every IPC
// entry point still checks the shape and size of its arguments before they
// reach the controller or the filesystem.
//
// Every validator throws an Error with a short user-facing message; main.mjs
// catches it and returns the usual { ok: false, error, errorInfo } result.

import { isHttpUrl } from "./security-policy.mjs";
import { t } from "./i18n.mjs";
import { isValidHttpProxyUrl, NETWORK_PROXY_MODES } from "./proxy-env.mjs";

const MAX_ID = 512;
const MAX_PATH = 4096;
const MAX_NAME = 200;
const MAX_TITLE = 500;
const MAX_PROMPT_CHARS = 2_000_000;
const MAX_DRAFT_CHARS = 2_000_000;
const MAX_PEER_CODE = 64;
const MAX_PROXY_URL = 2048;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function requireObject(value, label) {
  if (!isPlainObject(value)) throw new Error(t("Invalid argument: {label}", { label }));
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
  if (typeof value !== "string") throw new Error(t("Invalid argument: {label}", { label }));
  if (value.length > maxLength) throw new Error(t("Argument too long: {label}", { label }));
  if (hasForbiddenControl(value, { multiline })) throw new Error(t("Argument contains invalid characters: {label}", { label }));
  if (!allowEmpty && value.length === 0) throw new Error(t("Argument cannot be empty: {label}", { label }));
  return value;
}

function optionalString(value, label, options = {}) {
  if (value === undefined || value === null) return undefined;
  return requireString(value, label, options);
}

function noWhitespace(value, label) {
  if (/\s/.test(value)) throw new Error(t("Argument contains whitespace: {label}", { label }));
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
  const source = requireObject(input, t("server profile"));
  const profile = {};
  if (source.id !== undefined) {
    profile.id = requireString(source.id, t("server ID"), { maxLength: MAX_NAME, allowEmpty: true });
  }
  if (source.name !== undefined && source.name !== null) {
    profile.name = requireString(source.name, t("server name"), { maxLength: MAX_NAME, allowEmpty: true });
  }
  if (source.mode !== undefined && source.mode !== null) {
    if (!["alias", "manual", "local"].includes(source.mode)) {
      throw new Error(t("Invalid server connection mode"));
    }
    profile.mode = source.mode;
  }
  if (source.alias !== undefined && source.alias !== null) {
    profile.alias = noWhitespace(
      requireString(source.alias, t("SSH alias"), { maxLength: 256, allowEmpty: true }),
      t("SSH alias"),
    );
  }
  if (source.host !== undefined && source.host !== null) {
    profile.host = noWhitespace(
      requireString(source.host, t("server address"), { maxLength: 255, allowEmpty: true }),
      t("server address"),
    );
  }
  if (source.user !== undefined && source.user !== null) {
    profile.user = noWhitespace(
      requireString(source.user, t("username"), { maxLength: 128, allowEmpty: true }),
      t("username"),
    );
  }
  if (source.port !== undefined && source.port !== null) {
    const raw = source.port;
    const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(t("Invalid port"));
    profile.port = n;
  }
  for (const [key, label] of [
    ["identityFile", t("private key file path")],
    ["knownHostsFile", t("known_hosts path")],
  ]) {
    if (source[key] !== undefined && source[key] !== null) {
      profile[key] = requireString(source[key], label, { maxLength: MAX_PATH, allowEmpty: true });
    }
  }
  return profile;
}

/** Payload for workspace:list (a conversation id and optional relative path). */
export function validateWorkspaceListPayload(payload) {
  const source = requireObject(payload, t("workspace list arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    path: optionalString(source.path, t("file path"), { maxLength: MAX_PATH, allowEmpty: true }) || "",
  };
}

/** Payload for workspace:listDraft (a draft workspace scope and optional relative path). */
export function validateDraftWorkspaceListPayload(payload) {
  const source = requireObject(payload, t("workspace list arguments"));
  const scopeSource = requireObject(source.scope, t("workspace list arguments"));
  let scope;
  if (scopeSource.peerId !== undefined || scopeSource.workspaceId !== undefined) {
    scope = {
      peerId: validateId(scopeSource.peerId, t("peer ID")),
      workspaceId: requireString(scopeSource.workspaceId, t("workspace ID"), { maxLength: MAX_ID }),
    };
  } else {
    scope = {
      ...(scopeSource.profileId !== undefined && scopeSource.profileId !== null
        ? { profileId: validateOptionalId(scopeSource.profileId, t("server ID")) }
        : {}),
      ...(scopeSource.workspacePath !== undefined && scopeSource.workspacePath !== null
        ? {
            workspacePath: requireString(scopeSource.workspacePath, t("workspace path"), {
              maxLength: MAX_PATH,
              allowEmpty: true,
            }),
          }
        : {}),
      filesSide: scopeSource.filesSide === "B" ? "B" : "A",
      local: scopeSource.local === true,
    };
  }
  return {
    scope,
    path: optionalString(source.path, t("file path"), { maxLength: MAX_PATH, allowEmpty: true }) || "",
  };
}

/** Payload for workspace:read (a conversation id and a relative file path). */
export function validateWorkspaceReadPayload(payload) {
  const source = requireObject(payload, t("workspace file arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    path: requireString(source.path, t("file path"), { maxLength: MAX_PATH }),
  };
}

const GIT_DIFF_SCOPES = new Set(["working", "staged", "untracked", "conflict", "commit"]);

function validateGitHash(value, label) {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{7,64}$/.test(value)) {
    throw new Error(t("Invalid argument: {label}", { label }));
  }
  return value.toLowerCase();
}

function validateGitDiffPath(value, label) {
  const path = requireString(value, label, { maxLength: MAX_PATH });
  if (
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(t("Invalid argument: {label}", { label }));
  }
  return path;
}

function optionalGitLogInteger(value, label, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(t("Invalid argument: {label}", { label }));
  }
  return value;
}

const GIT_REF_FILTER_RE = /^refs\/(?:heads|tags|remotes)\//;

function validateGitRefFilter(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    !GIT_REF_FILTER_RE.test(value) ||
    /[\0-\x20~^:?*[\\]/.test(value) ||
    value.includes("..") ||
    value.includes("@{") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock") ||
    value.split("/").some((part) => !part || part.startsWith("."))
  ) {
    throw new Error(t("Invalid argument: {label}", { label: t("Git ref filter") }));
  }
  return value;
}

function optionalGitFresh(value) {
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") {
    throw new Error(t("Invalid argument: {label}", { label: t("Git cache flag") }));
  }
  return value;
}

function validateGitLocationId(value) {
  if (value === undefined || value === null) return undefined;
  const invalid = () => new Error(t("Invalid argument: {label}", { label: t("Git location") }));
  if (typeof value !== "string") throw invalid();
  if (value === ".") return value;
  if (value.length === 0 || value.length > 1024) throw invalid();
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) throw invalid();
  if (/[\0\r\n\\]/.test(value) || hasForbiddenControl(value)) throw invalid();
  const segments = value.split("/");
  if (segments.length < 1 || segments.length > 3) throw invalid();
  if (segments.some((part) => part === "" || part === "." || part === "..")) throw invalid();
  return value;
}

/** Payload for workspace:gitLocations (a conversation id and optional fresh flag). */
export function validateWorkspaceGitLocationsPayload(payload) {
  const source = requireObject(payload, t("workspace Git arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    ...(optionalGitFresh(source.fresh) ? { fresh: true } : {}),
  };
}

/** Payload for workspace:gitStatus (a conversation id). */
export function validateWorkspaceGitPayload(payload) {
  const source = requireObject(payload, t("workspace Git arguments"));
  const locationId = validateGitLocationId(source.locationId);
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    ...(locationId !== undefined ? { locationId } : {}),
    ...(optionalGitFresh(source.fresh) ? { fresh: true } : {}),
  };
}

/** Payload for workspace:gitLog (paging options). */
export function validateWorkspaceGitLogPayload(payload) {
  const source = requireObject(payload, t("workspace Git arguments"));
  const conversationId = validateId(source.conversationId, t("conversation ID"));
  const skip = optionalGitLogInteger(source.skip, t("Git log options"), 0, 0, 1_000_000);
  const limit = optionalGitLogInteger(source.limit, t("Git log options"), 50, 1, 100);
  const ref = validateGitRefFilter(source.ref);
  const locationId = validateGitLocationId(source.locationId);
  return {
    conversationId,
    skip,
    limit,
    ...(ref ? { ref } : {}),
    ...(locationId !== undefined ? { locationId } : {}),
    ...(optionalGitFresh(source.fresh) ? { fresh: true } : {}),
  };
}

/** Payload for workspace:gitShow (commit hash). */
export function validateWorkspaceGitShowPayload(payload) {
  const source = requireObject(payload, t("workspace Git arguments"));
  const locationId = validateGitLocationId(source.locationId);
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    hash: validateGitHash(source.hash, t("commit hash")),
    ...(locationId !== undefined ? { locationId } : {}),
  };
}

/** Payload for workspace:gitDiff (scope, path and optional commit/old path). */
export function validateWorkspaceGitDiffPayload(payload) {
  const source = requireObject(payload, t("Git diff arguments"));
  const conversationId = validateId(source.conversationId, t("conversation ID"));
  if (typeof source.scope !== "string" || !GIT_DIFF_SCOPES.has(source.scope)) {
    throw new Error(t("Invalid argument: {label}", { label: t("Git diff scope") }));
  }
  const path = validateGitDiffPath(source.path, t("file path"));
  let oldPath;
  if (source.oldPath !== undefined && source.oldPath !== null && source.oldPath !== "") {
    oldPath = validateGitDiffPath(source.oldPath, t("old file path"));
  }
  const hash =
    source.scope === "commit" ? validateGitHash(source.hash, t("commit hash")) : undefined;
  const locationId = validateGitLocationId(source.locationId);
  return {
    conversationId,
    scope: source.scope,
    path,
    ...(oldPath ? { oldPath } : {}),
    ...(hash ? { hash } : {}),
    ...(locationId !== undefined ? { locationId } : {}),
  };
}

/** Payload for workspace:gitTurnDiff (a conversation and its turn id). */
export function validateWorkspaceGitTurnDiffPayload(payload) {
  const source = requireObject(payload, t("workspace Git arguments"));
  const turnId = requireString(source.turnId, t("turn ID"), { maxLength: 128 });
  if (!/^[A-Za-z0-9._:-]+$/.test(turnId)) {
    throw new Error(t("Invalid argument: {label}", { label: t("turn ID") }));
  }
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    turnId,
  };
}

/** Payload for message attachment preview reads. */
export function validateMessageAttachmentPayload(payload) {
  const source = requireObject(payload, t("message attachment arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    attachmentId: validateId(source.attachmentId, t("attachment ID")),
  };
}

export function validateDraftOptionSelection(input) {
  const source = requireObject(input, t("set option arguments"));
  return {
    id: requireString(source.id, t("config option ID"), { maxLength: 256 }),
    currentValue: requireString(source.currentValue, t("option value"), { maxLength: 1024, allowEmpty: true }),
  };
}

export function validateDraftOptionSelections(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 16) {
    throw new Error(t("Invalid argument: option value"));
  }
  return [...new Map(input.map((entry) => {
    const selection = validateDraftOptionSelection(entry);
    return [selection.id, selection];
  })).values()];
}

/** Options for conversation:create. */
export function validateCreateConversation(input) {
  const source = requireObject(input, t("create conversation arguments"));
  const out = {};
  out.harnessId = requireString(source.harnessId, "Harness ID", { maxLength: MAX_NAME });
  if (source.profileId !== undefined && source.profileId !== null) {
    out.profileId = requireString(source.profileId, t("server ID"), { maxLength: MAX_NAME, allowEmpty: true });
  }
  for (const [key, label] of [
    ["localWorkspace", t("local workspace path")],
    ["remoteWorkspace", t("remote workspace path")],
  ]) {
    if (source[key] !== undefined && source[key] !== null) {
      out[key] = requireString(source[key], label, { maxLength: MAX_PATH, allowEmpty: true });
    }
  }
  if (source.filesSide !== undefined && source.filesSide !== null) {
    if (!["A", "B"].includes(source.filesSide)) throw new Error(t("Invalid file location"));
    out.filesSide = source.filesSide;
  }
  if (source.envAllow !== undefined && source.envAllow !== null) {
    if (!["A", "B", "AB"].includes(source.envAllow)) throw new Error(t("Invalid execution environment"));
    out.envAllow = source.envAllow;
  }
  if (source.title !== undefined && source.title !== null) {
    out.title = requireString(source.title, t("conversation title"), { maxLength: MAX_TITLE, allowEmpty: true });
  }
  if (source.initialOptions !== undefined) out.initialOptions = validateDraftOptionSelections(source.initialOptions);
  return out;
}

export function validateConfigureNewConversationPayload(input) {
  const source = requireObject(input, t("set option arguments"));
  return {
    options: validateCreateConversation(source.options),
    selections: validateDraftOptionSelections(source.selections),
    change: source.change === undefined ? undefined : validateDraftOptionSelection(source.change),
  };
}

export function validateSwitchHostPayload(payload) {
  const source = requireObject(payload, t("switch Host arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    profileId: validateId(source.profileId, t("server ID")),
  };
}

/** Payload for conversation:fork (the source conversation and a turn message). */
export function validateForkConversationPayload(payload) {
  const source = requireObject(payload, t("fork conversation arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    messageId: validateId(source.messageId, t("message ID")),
  };
}

const ATTACHMENT_TYPES = new Set([
  "text/plain", "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp",
  "audio/wav", "audio/mpeg", "audio/ogg", "audio/mp4",
]);

// The renderer supplies File bytes, never an absolute path for the main
// process to open. Strip extra fields before handing the payload to the Host.
export function validateAttachments(items) {
  if (items === undefined) return [];
  if (!Array.isArray(items) || items.length > 4) throw new Error(t("At most 4 attachments can be sent"));
  let remaining = 2 * 1024 * 1024;
  let textRemaining = 256 * 1024;
  return Array.from(items, (item) => {
    const { name, mimeType, data } = requireObject(item, t("attachment"));
    requireString(name, t("attachment name"), { maxLength: 255 });
    if (!name.trim() || [".", ".."].includes(name.trim()) || /[\\/]/.test(name)) throw new Error(t("Invalid attachment name"));
    if (!ATTACHMENT_TYPES.has(mimeType)) throw new Error(t("Unsupported attachment type"));
    if (typeof data !== "string" || !data.length || data.length > Math.ceil(remaining / 3) * 4) {
      throw new Error(t("Attachment cannot be empty; total at most 2 MiB"));
    }
    const bytes = Buffer.from(data, "base64");
    if (bytes.toString("base64") !== data) throw new Error(t("Invalid attachment encoding"));
    remaining -= bytes.length;
    if (remaining < 0) throw new Error(t("Attachments total at most 2 MiB"));
    if (mimeType === "text/plain") {
      textRemaining -= bytes.length;
      if (textRemaining < 0) throw new Error(t("Text attachments total at most 256 KiB"));
      if (bytes.includes(0) || !Buffer.from(bytes.toString("utf8")).equals(bytes)) {
        throw new Error(t("Text attachments must be UTF-8 encoded and contain no null characters"));
      }
    }
    return { name, mimeType, data };
  });
}

export function validatePromptPayload(payload) {
  const source = requireObject(payload, t("send message arguments"));
  const attachments = validateAttachments(source.attachments);
  const text = requireString(source.text, t("message content"), {
    maxLength: MAX_PROMPT_CHARS,
    multiline: true,
    allowEmpty: attachments.length > 0,
  });
  const conversationId = validateId(source.conversationId, t("conversation ID"));
  return attachments.length ? { conversationId, text, attachments } : { conversationId, text };
}

/** Payload for drafts:set (a conversation or workspace composer draft). */
export function validateDraftPayload(payload) {
  const source = requireObject(payload, t("draft arguments"));
  const workspace = source.shared === "workspace";
  return {
    conversationId: workspace
      ? requireString(source.conversationId, t("draft arguments"), { maxLength: MAX_PATH * 6 + MAX_ID * 2 + 64 })
      : validateId(source.conversationId, t("conversation ID")),
    shared: workspace ? "workspace" : source.shared === true,
    text: requireString(source.text, t("draft content"), {
      maxLength: MAX_DRAFT_CHARS,
      allowEmpty: true,
      multiline: true,
    }),
  };
}

export function validatePermissionPayload(payload) {
  const source = requireObject(payload, t("permission reply arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    requestId: validateId(source.requestId, t("permission request ID")),
    optionId:
      source.optionId === null || source.optionId === undefined
        ? null
        : requireString(source.optionId, t("permission option ID"), { maxLength: 256 }),
  };
}

export function validateQuestionPayload(payload) {
  const source = requireObject(payload, t("question reply arguments"));
  const action = source.action;
  if (action !== "accept" && action !== "decline" && action !== "cancel") {
    throw new Error(t("Invalid argument: answer action"));
  }
  let content;
  if (action === "accept" && source.content !== undefined && source.content !== null) {
    const raw = requireObject(source.content, t("answer content"));
    content = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key.length === 0 || key.length > MAX_ID) throw new Error(t("Invalid argument: answer field name"));
      if (value === null || value === undefined) continue;
      if (typeof value === "string") {
        content[key] = requireString(value, t("answer content"), { maxLength: 100_000, allowEmpty: true, multiline: true });
      } else if (typeof value === "boolean") {
        content[key] = value;
      } else if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error(t("Invalid argument: answer number"));
        content[key] = value;
      } else if (Array.isArray(value)) {
        if (value.length > 1000) throw new Error(t("Argument too long: answer list"));
        content[key] = value.map((item) =>
          requireString(item, t("answer list item"), { maxLength: 100_000, allowEmpty: true, multiline: true }),
        );
      } else {
        throw new Error(t("Invalid argument: answer content type"));
      }
    }
  }
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    requestId: validateId(source.requestId, t("question request ID")),
    action,
    ...(content !== undefined ? { content } : {}),
  };
}

export function validateSetOptionPayload(payload) {
  const source = requireObject(payload, t("set option arguments"));
  const value = source.value;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    throw new Error(t("Invalid argument: option value"));
  }
  if (typeof value === "string" && (value.length > 1024 || hasForbiddenControl(value, { multiline: true }))) {
    throw new Error(t("Argument too long or contains invalid characters: option value"));
  }
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    configId: requireString(source.configId, t("config option ID"), { maxLength: 256 }),
    value,
  };
}

export function validateRenamePayload(payload) {
  const source = requireObject(payload, t("rename arguments"));
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    title: requireString(source.title, t("conversation title"), { maxLength: MAX_TITLE, allowEmpty: true }),
  };
}

export function validateContinuePayload(payload) {
  const source = requireObject(payload, t("send message arguments"));
  const conversationId = validateId(source.conversationId, t("conversation ID"));
  const text =
    typeof source.text === "string"
      ? requireString(source.text, t("message content"), {
          maxLength: MAX_PROMPT_CHARS,
          multiline: true,
          allowEmpty: true,
        })
      : "";
  return { conversationId, text };
}

export function validateSetPinnedPayload(payload) {
  const source = requireObject(payload, t("pin arguments"));
  if (typeof source.pinned !== "boolean") {
    throw new Error(t("Invalid argument: {label}", { label: "pinned" }));
  }
  return {
    conversationId: validateId(source.conversationId, t("conversation ID")),
    pinned: source.pinned,
  };
}

/** Optional paging options for conversation:getMessages. */
export function validateConversationHistoryOptions(options) {
  if (options === undefined || options === null) return {};
  const source = requireObject(options, t("history paging arguments"));
  const out = {};
  if (source.limit !== undefined && source.limit !== null) {
    if (!Number.isInteger(source.limit) || source.limit < 1 || source.limit > 1000) {
      throw new Error(t("Invalid page size"));
    }
    out.limit = source.limit;
  }
  if (source.before !== undefined && source.before !== null) {
    if (!Number.isInteger(source.before) || source.before < 0 || source.before > 10_000_000) {
      throw new Error(t("Invalid history position"));
    }
    out.before = source.before;
  }
  if (out.before !== undefined && out.limit === undefined) {
    throw new Error(t("Paging options are missing limit"));
  }
  return out;
}

export function validateOpenExternalUrl(url) {
  if (!isHttpUrl(url)) throw new Error(t("Only http or https links can be opened"));
  return url;
}

export function validatePeerPairPayload(payload) {
  const source = requireObject(payload, t("pairing arguments"));
  const address = noWhitespace(requireString(source.address, t("computer address"), { maxLength: 255 }), t("computer address"));
  const port = source.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t("Invalid port"));
  return { address, port };
}

export function validateConfirmPairPayload(payload) {
  const source = requireObject(payload, t("pairing confirmation arguments"));
  return {
    pairingId: validateId(source.pairingId, t("pairing ID")),
    code: requireString(source.code, t("pairing code"), { maxLength: MAX_PEER_CODE }),
  };
}

export function validatePeerApprovePayload(payload) {
  const source = requireObject(payload, t("approval setting arguments"));
  if (source.approve !== "owner" && source.approve !== "peer") throw new Error(t("Invalid approval setting"));
  return { peerId: validateId(source.peerId, t("computer ID")), approve: source.approve };
}

/** Settings patch for peer:setSettings; only known keys with valid types. */
export function validatePeerSettingsPatch(patch) {
  const source = requireObject(patch, t("sharing settings"));
  const out = {};
  if (source.enabled !== undefined) {
    if (typeof source.enabled !== "boolean") throw new Error(t("Invalid argument: enabled"));
    out.enabled = source.enabled;
  }
  if (source.discoverable !== undefined) {
    if (typeof source.discoverable !== "boolean") throw new Error(t("Invalid argument: discoverable"));
    out.discoverable = source.discoverable;
  }
  if (source.name !== undefined) {
    out.name = requireString(source.name, t("computer name"), { maxLength: 64, allowEmpty: true });
  }
  if (source.shareMode !== undefined) {
    if (!["off", "read", "continue"].includes(source.shareMode)) throw new Error(t("Invalid sharing mode"));
    out.shareMode = source.shareMode;
  }
  for (const key of ["port", "discoveryPort"]) {
    if (source[key] === undefined) continue;
    const n = source[key];
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(t("Invalid port"));
    out[key] = n;
  }
  return out;
}

/** Network proxy setting for ACP Remote's local plugin host and local Host. */
export function validateNetworkProxySettings(input) {
  const source = requireObject(input, t("proxy settings"));
  if (typeof source.mode !== "string" || !NETWORK_PROXY_MODES.includes(source.mode)) {
    throw new Error(t("Invalid proxy mode"));
  }
  const mode = source.mode;
  let url = "";
  if (source.url !== undefined && source.url !== null) {
    url = requireString(source.url, t("Proxy URL"), {
      maxLength: MAX_PROXY_URL,
      allowEmpty: true,
    }).trim();
  }
  if (mode === "manual") {
    if (!url) throw new Error(t("Enter a proxy URL"));
    if (!isValidHttpProxyUrl(url)) throw new Error(t("Only http:// and https:// proxy URLs are supported"));
  } else if (url && !isValidHttpProxyUrl(url)) {
    // Non-manual modes do not use the URL; drop an invalid draft instead of
    // failing a switch back to the system/direct modes.
    url = "";
  }
  return { mode, url };
}

export function validateCreateSharedConversationPayload(input) {
  const source = requireObject(input, t("create shared conversation arguments"));
  const out = {
    peerId: validateId(source.peerId, t("computer ID")),
    workspaceId: validateId(source.workspaceId, t("workspace ID")),
  };
  if (source.harnessId !== undefined && source.harnessId !== null) {
    out.harnessId = requireString(source.harnessId, "Harness ID", { maxLength: MAX_NAME });
  }
  if (source.title !== undefined && source.title !== null) {
    out.title = requireString(source.title, t("conversation title"), { maxLength: MAX_TITLE, allowEmpty: true });
  }
  if (source.initialOptions !== undefined) out.initialOptions = validateDraftOptionSelections(source.initialOptions);
  return out;
}

export function validateConfigureSharedConversationPayload(input) {
  const source = requireObject(input, t("create shared conversation arguments"));
  return {
    peerId: validateId(source.peerId, t("computer ID")),
    workspaceId: validateId(source.workspaceId, t("workspace ID")),
    harnessId: optionalString(source.harnessId, "Harness ID", { maxLength: MAX_NAME }),
    selections: validateDraftOptionSelections(source.selections),
    change: source.change === undefined ? undefined : validateDraftOptionSelection(source.change),
  };
}

/** Toggle for a trusted plugin: enable/disable by plugin id. */
export function validatePluginTogglePayload(payload) {
  const source = requireObject(payload, t("plugin settings arguments"));
  const pluginId = requireString(source.pluginId, t("plugin ID"), { maxLength: MAX_NAME });
  if (typeof source.enabled !== "boolean") throw new Error(t("Invalid argument: enabled"));
  return { pluginId, enabled: source.enabled };
}

const MAX_PLUGIN_VIEW_INPUT_CHARS = 256_000;

/** A plugin-provided view input: a plain object with a bounded serialized size. */
function validatePluginInput(input, label = "input") {
  if (input === undefined || input === null) return undefined;
  if (!isPlainObject(input)) throw new Error(t("Invalid argument: {label}", { label }));
  let serialized;
  try {
    serialized = JSON.stringify(input);
  } catch {
    throw new Error(t("Invalid argument: {label}", { label }));
  }
  if (serialized.length > MAX_PLUGIN_VIEW_INPUT_CHARS) throw new Error(t("Argument too large: {label}", { label }));
  return input;
}

const PLUGIN_VIEW_FIELDS = {
  panel: { idField: "panelId", idLabel: "panel ID" },
  sidebar: { idField: "sidebarId", idLabel: "sidebar component ID" },
  settings: { idField: "settingsId", idLabel: "settings page ID" },
  connection: { idField: "connectionId", idLabel: "connection bar component ID" },
  pet: { idField: "petId", idLabel: "pet ID" },
};

function pluginViewFields(kind) {
  const fields = PLUGIN_VIEW_FIELDS[kind];
  if (!fields) throw new Error(t("Unknown plugin view type: {kind}", { kind: String(kind) }));
  return fields;
}

/** Payload for plugin:panel, plugin:sidebar and plugin:settings (render a plugin view). */
export function validatePluginViewPayload(payload, kind = "panel") {
  const source = requireObject(payload, t("plugin view arguments"));
  const pluginId = requireString(source.pluginId, t("plugin ID"), { maxLength: MAX_NAME });
  const { idField, idLabel } = pluginViewFields(kind);
  const viewId = requireString(source[idField], t(idLabel), { maxLength: MAX_NAME });
  const input = validatePluginInput(source.input);
  return { pluginId, [idField]: viewId, input };
}

/** Payload for plugin:panelAction, plugin:sidebarAction and plugin:settingsAction. */
export function validatePluginActionPayload(payload, { kind = "panel" } = {}) {
  const source = requireObject(payload, t("plugin action arguments"));
  const pluginId = requireString(source.pluginId, t("plugin ID"), { maxLength: MAX_NAME });
  const { idField, idLabel } = pluginViewFields(kind);
  const viewId = requireString(source[idField], t(idLabel), { maxLength: MAX_NAME });
  let action;
  if (source.action !== undefined && source.action !== null) {
    action = validatePluginInput(source.action, "action");
  }
  const input = validatePluginInput(source.input);
  return { pluginId, [idField]: viewId, action, input };
}

/** Payload for plugin:marketInstall and plugin:marketUpdate. */
export function validatePluginMarketPayload(payload) {
  const source = requireObject(payload, t("plugin market arguments"));
  return requireString(source.pluginId, t("plugin ID"), { maxLength: MAX_NAME });
}

/** Payload for plugin:marketUpdateAll. */
export function validatePluginMarketBatchPayload(payload) {
  const source = requireObject(payload, t("plugin market arguments"));
  if (!Array.isArray(source.pluginIds)) {
    throw new Error(t("Invalid argument: {label}", { label: t("plugin IDs") }));
  }
  if (source.pluginIds.length > 64) {
    throw new Error(t("Argument too long: {label}", { label: t("plugin IDs") }));
  }
  return source.pluginIds.map((pluginId) =>
    requireString(pluginId, t("plugin ID"), { maxLength: MAX_NAME }),
  );
}
