// Application state + vertical flow: connect to a remote server over SSH, list
// its harnesses, create a conversation whose workspace lives on A or B and
// whose tools run on A, B, or both, and stream ACP events.

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { HistoryStore } from "./history-store.mjs";
import { StateStore } from "./state-store.mjs";
import { normalizeConversationMarker } from "./conversation-marker.mjs";
export { readConversationLog, readConversationLogWithStats, serializeConversationLog } from "./history-store.mjs";
import { arch, homedir, platform } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { HostAgent, ensureHostScript } from "./host-client.mjs";
import { clientCapabilities } from "./platform.mjs";
import {
  LOCAL_PROFILE_ID,
  SSH_MISSING_MESSAGE_KEY,
  WINDOWS_SYSTEM_SSH_HINT_KEY,
  findSshBinary,
  isWindowsSystemSsh,
  isDefaultLocalProfileName,
  isLocalProfile,
  listSshAliases,
  localProfile,
  probeServer,
  profileLabel,
  publicProfile,
  startSshLocalForward,
} from "./ssh.mjs";
import { handleBridgeRpc } from "./bridge-a.mjs";
import { ensureSftpKey, localSshdPort } from "./sftp-key.mjs";
import { peerMethods, isPeerConversationId, parsePeerConversationId } from "./peer/peer-controller.mjs";
import {
  classifyError,
  errorBrief,
  isContinuationUnavailableError,
  isHarnessRuntimeError,
} from "./error-info.mjs";
import { getLocale, t, translate } from "./i18n.mjs";
import { intlLocale, matchLocale } from "./locale.mjs";
import {
  PluginManager,
  compareSemver,
  harnessMinNodeVersion,
  parseSemver,
} from "./plugins.mjs";
import { NetworkService } from "./node-network/service.mjs";
import {
  DEFAULT_NETWORK_PROXY,
  applyNetworkProxyEnv,
  normalizeNetworkProxy,
} from "./proxy-env.mjs";
import {
  autoInstallAttemptKey,
  findLocalCommands,
  planHarnessAutoInstall,
  selectDetectedMarketPlugins,
} from "./harness-auto-setup.mjs";
import {
  listWorkspaceDirectory,
  readWorkspaceEntry,
  resolveWorkspaceFilePath,
} from "./workspace-files.mjs";
import {
  beginGitTurnSnapshot,
  discardGitTurnSnapshot,
  finishGitTurnSnapshot,
  getGitCommit,
  getGitDiff,
  getGitLocations,
  getGitLog,
  getGitRefs,
  getGitStatus,
} from "./git.mjs";
import {
  copyConversationAttachments,
  readStoredAttachment,
  removeConversationAttachments,
  saveMessageAttachments,
} from "./message-attachments.mjs";
import {
  HARNESS_ENV_NAME_RE,
  HARNESS_SETTINGS_ID,
  MAX_HARNESS_ARGS,
  MAX_HARNESS_ARG_CHARS,
  MAX_HARNESS_COMMAND_CHARS,
  MAX_HARNESS_ENV_ENTRIES,
  MAX_HARNESS_ENV_VALUE_CHARS,
} from "./plugin-protocol.mjs";
import {
  activeProfileForScope,
  defaultCredentialRef,
  defaultProfileId,
  profileFromConfigOptions,
  profileScopeKey,
  profilesForScope,
  sanitizeHarnessProfiles,
  removeHarnessProfile,
  setActiveHarnessProfile,
  updateHarnessProfile,
  upsertHarnessProfile,
} from "./harness-profiles.mjs";
import {
  configOptionChoices,
  configOptionsShape,
  effectivePromptCapabilities,
  extractOptionCapabilityMetadata,
  extractRecommendedValue,
  modelAndReasoningDefaults,
  modelConfigOption,
  reasoningConfigOption,
} from "./config-options.mjs";

const STATUS_LABELS = {
  idle: "Ready",
};

const HARNESS_HEALTH_STATUS_KEYS = Object.freeze({
  unknown: "Not checked yet",
  checking: "Checking",
  healthy: "Healthy",
  degraded: "Degraded",
  unavailable: "Unavailable",
});

function harnessHealthStatusLabel(status) {
  return t(HARNESS_HEALTH_STATUS_KEYS[status] || "Unknown");
}

function formatHarnessHealthTimestamp(value, locale) {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const tag = intlLocale(locale);
  try {
    return new Intl.DateTimeFormat(tag, {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString(tag);
  }
}

// The Host enforces an idle timeout on session.prompt (30 minutes by default);
// mirror it with an extra minute and reset the client timer on Host session
// activity, so the Host's timeout error (and its turn cleanup) is what reaches
// the UI instead of a client-only timeout while the Host is still active.
const HOST_PROMPT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const PROMPT_IDLE_TIMEOUT_MS = HOST_PROMPT_IDLE_TIMEOUT_MS + 60_000;
// Host session.create covers initialize (30s) + session/new (60s), plus
// discovery/mount setup on slower servers.
const SESSION_CREATE_TIMEOUT_MS = 150_000;
// Do not retry an automatic npm install on every launch after it failed or
// left the command undiscoverable; the manual Harness settings action remains
// available at all times.
const HARNESS_AUTO_INSTALL_RETRY_MS = 24 * 60 * 60 * 1000;
const AUTH_JOB_START_TIMEOUT_MS = 15_000;
const AUTH_JOB_INPUT_TIMEOUT_MS = 10_000;
const AUTH_JOB_OUTPUT_LIMIT = 16_000;
const AUTH_JOB_HISTORY_LIMIT = 20;

// Limits for plugin → core conversation calls (ctx.conversations.create/send).
// They mirror the renderer IPC limits so plugins cannot bypass input bounds.
const PLUGIN_CREATE_TITLE_MAX_CHARS = 500;
const PLUGIN_PROMPT_MAX_CHARS = 2_000_000;

const DEFAULT_TAG_COLOR = "#7c8cf8";
const TAG_COLORS = ["#7c8cf8", "#3ba7ff", "#28b889", "#f0a43c", "#e56b8a", "#a479d8", "#7d8796"];

function secretEntriesForHarness(harness) {
  const entries = new Map();
  if (!isPlainObject(harness?.secrets)) return entries;
  for (const [envName, secretKey] of Object.entries(harness.secrets)) {
    if (HARNESS_ENV_NAME_RE.test(envName) && typeof secretKey === "string" && secretKey) {
      entries.set(envName, secretKey);
    }
  }
  return entries;
}

function setupAuthMethods(harness) {
  const methods = harness?.setup?.auth?.methods;
  if (!Array.isArray(methods)) return [];
  return methods.filter(
    (method) =>
      isPlainObject(method) &&
      typeof method.id === "string" &&
      (method.kind === "api-key" || method.kind === "login" || method.kind === "host"),
  );
}

/** API-key methods declared in setup.auth, keyed by the env variable they populate. */
function authSecretEntriesForHarness(harness) {
  const entries = new Map();
  for (const method of setupAuthMethods(harness)) {
    if (method.kind !== "api-key") continue;
    if (
      typeof method.env === "string" &&
      HARNESS_ENV_NAME_RE.test(method.env) &&
      typeof method.secretKey === "string" &&
      method.secretKey
    ) {
      entries.set(method.env, method.secretKey);
    }
  }
  return entries;
}

/** Every env-to-secret mapping declared by a Harness (legacy secrets + setup.auth). */
function allSecretEntriesForHarness(harness) {
  const entries = secretEntriesForHarness(harness);
  for (const [envName, secretKey] of authSecretEntriesForHarness(harness)) {
    // setup.auth is the authoritative mapping for its API-key env.
    entries.set(envName, secretKey);
  }
  return entries;
}

function stripTerminalAnsi(text) {
  return String(text || "").replace(
    /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g,
    "",
  );
}

function isLoopbackHostname(hostname) {
  const value = String(hostname || "").toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1" || value === "[::1]";
}

function rawHttpUrlsInText(text) {
  const urls = [];
  const pattern = /https?:\/\/[^\s<>"'`\x00-\x1f\x7f]+/gi;
  for (const match of String(text || "").matchAll(pattern)) {
    const raw = match[0].replace(/[)\],.;]+$/, "");
    try {
      const url = new URL(raw);
      if (url.protocol === "http:" || url.protocol === "https:") urls.push(raw);
    } catch {
      /* ignore malformed URL */
    }
  }
  return urls;
}

function parseCallbackPortValue(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const port = Number(text);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function explicitLoopbackPortFromRawUrl(raw) {
  const value = String(raw || "").trim().replace(/[)\],.;]+$/, "");
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!isLoopbackHostname(url.hostname)) return null;
  if (url.port) {
    const port = parseCallbackPortValue(url.port);
    if (port != null) return port;
  }
  // `new URL()` drops the default port for http(s) URLs (80/443); keep the
  // explicit authority port when it is present in the raw text.
  const authority = value.match(/^https?:\/\/([^/?#]+)/i)?.[1] || "";
  const explicit = authority.match(/:(\d+)$/)?.[1];
  return explicit ? parseCallbackPortValue(explicit) : null;
}

/**
 * First non-loopback http(s) URL in sign-in output, for the "Open sign-in
 * page" action. Browser sign-in prints the local callback server URL before
 * the actual authorization URL, so prefer a non-loopback host and only fall
 * back to a loopback URL when no other URL exists.
 */
export function extractAuthUrl(text) {
  const cleaned = stripTerminalAnsi(text);
  const urls = rawHttpUrlsInText(cleaned)
    .map((raw) => {
      try {
        return new URL(raw);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (!urls.length) return null;
  const preferred = urls.find((url) => !isLoopbackHostname(url.hostname)) || urls[0];
  return preferred.href;
}

/**
 * Parse the local loopback OAuth callback port from sign-in output. Supports
 * the `Starting local login server on http://localhost:<port>` line, the
 * authorization URL's `redirect_uri` query parameter, and any other explicit
 * loopback http(s) URL port.
 */
export function extractLoopbackCallbackPort(text) {
  const cleaned = stripTerminalAnsi(text);
  for (const match of cleaned.matchAll(/Starting local login server on[^\n]*/gi)) {
    for (const raw of rawHttpUrlsInText(match[0])) {
      const port = explicitLoopbackPortFromRawUrl(raw);
      if (port != null) return port;
    }
  }
  for (const match of cleaned.matchAll(/\bredirect_uri\s*=\s*([^\s&"'<>]+)/gi)) {
    let raw = match[1].replace(/[)\],.;]+$/, "");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!/%[0-9a-f]{2}/i.test(raw)) break;
      try {
        const decoded = decodeURIComponent(raw);
        if (decoded === raw) break;
        raw = decoded;
      } catch {
        break;
      }
    }
    const port = explicitLoopbackPortFromRawUrl(raw);
    if (port != null) return port;
  }
  for (const raw of rawHttpUrlsInText(cleaned)) {
    const port = explicitLoopbackPortFromRawUrl(raw);
    if (port != null) return port;
  }
  return null;
}

const AUTH_CODE_LINE_RE = /^[A-Z0-9]{4}(?:-[A-Z0-9]{3,})+$/;
const AUTH_CODE_TOKEN_RE =
  /(?<![A-Za-z0-9/._-])([A-Z0-9]{4}(?:-[A-Z0-9]{3,})+)(?![A-Za-z0-9/._-])/;
const AUTH_CODE_KEYWORD_RE = /\b(?:one[-\s]?time|device|user|verification)\s+code\b/i;

/**
 * Parse a one-time device/user verification code from sign-in output. Prefers
 * a code on the line after a "one-time/device/user/verification code" label,
 * then falls back to a standalone hyphenated uppercase code line.
 */
export function extractAuthCode(text) {
  const cleaned = stripTerminalAnsi(text).replace(/\r\n?/g, "\n");
  const lines = cleaned.split("\n");
  const lineLooksLikeUrl = (line) => /https?:\/\//i.test(line) || /:\/\//.test(line);
  const codeOnLine = (line, { allowToken = false } = {}) => {
    const trimmed = String(line || "").trim();
    if (!trimmed || lineLooksLikeUrl(trimmed)) return null;
    const normalized = trimmed
      .replace(/^[([{"'`]+/, "")
      .replace(/[)\],.;:"'`]+$/, "");
    if (AUTH_CODE_LINE_RE.test(normalized)) return normalized;
    if (!allowToken) return null;
    const match = normalized.match(AUTH_CODE_TOKEN_RE);
    return match ? match[1] : null;
  };
  for (let index = 0; index < lines.length; index += 1) {
    if (!AUTH_CODE_KEYWORD_RE.test(lines[index])) continue;
    let next = index + 1;
    while (next < lines.length && !lines[next].trim()) next += 1;
    if (next < lines.length) {
      const code = codeOnLine(lines[next], { allowToken: true });
      if (code) return code;
    }
    const inline = codeOnLine(
      lines[index].replace(AUTH_CODE_KEYWORD_RE, ""),
      { allowToken: true },
    );
    if (inline) return inline;
  }
  for (const line of lines) {
    const code = codeOnLine(line);
    if (code) return code;
  }
  return null;
}

function authJobStatusLabel(status) {
  if (status === "running") return t("Sign-in in progress");
  if (status === "succeeded") return t("Signed in");
  if (status === "failed") return t("Sign-in failed");
  if (status === "cancelled") return t("Sign-in cancelled");
  return t("Not started");
}

function normalizeTagName(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 64);
}

function normalizeTagColor(value) {
  const color = String(value ?? "").trim();
  return /^#[0-9a-f]{6}$/i.test(color) ? color : DEFAULT_TAG_COLOR;
}

function normalizeTagDefinition(tag, fallbackIndex = 0) {
  if (!tag || typeof tag !== "object") return null;
  const name = normalizeTagName(tag.name);
  if (!name) return null;
  const now = new Date().toISOString();
  return {
    id: typeof tag.id === "string" && tag.id ? tag.id : `tag-${randomUUID()}`,
    name,
    color: normalizeTagColor(tag.color || TAG_COLORS[fallbackIndex % TAG_COLORS.length]),
    createdAt: typeof tag.createdAt === "string" ? tag.createdAt : now,
    ...(typeof tag.updatedAt === "string" ? { updatedAt: tag.updatedAt } : {}),
    ...(tag.system ? { system: true } : {}),
  };
}

function ensureSystemTags(tags) {
  const list = Array.isArray(tags) ? tags.filter(Boolean) : [];
  if (!list.some((tag) => tag.id === "system:archived")) {
    list.push(normalizeTagDefinition({
      id: "system:archived",
      name: t("Archived"),
      color: "#7d8796",
      system: true,
    }, list.length));
  }
  return list;
}
const CONVERSATION_ID_MAX_CHARS = 512;
// Limits for plugin model calls (ctx.models.complete). The plugin supplies the
// prompt; the core starts a temporary Harness session and returns its text.
const PLUGIN_MODEL_PROMPT_MAX_CHARS = 120_000;
const PLUGIN_MODEL_ID_MAX_CHARS = 1_000;
const PLUGIN_MODEL_HARNESS_ID_MAX_CHARS = 500;
const PLUGIN_MODEL_RESPONSE_MAX_CHARS = 100_000;
const PLUGIN_MODEL_TIMEOUT_MS = 120_000;

// The same Harness may be configured with a different provider catalog on
// each Host. Preserve its exact option IDs and route values in that scope.
function newConversationDefaultsKey(profileId, harnessId) {
  return JSON.stringify([profileId, harnessId]);
}

function harnessProfileSelections(profile) {
  return Array.isArray(profile?.selections)
    ? profile.selections.map(({ id, currentValue }) => ({ id, currentValue }))
    : [];
}

function sanitizeNewConversationDefaults(input) {
  const defaults = Object.create(null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return defaults;
  for (const [key, options] of Object.entries(input)) {
    if (!Array.isArray(options)) continue;
    const selections = options.slice(0, 2).filter((option) =>
      typeof option?.id === "string" && option.id &&
      typeof option.currentValue === "string" && option.currentValue,
    ).map(({ id, currentValue }) => ({ id, currentValue }));
    if (selections.length) defaults[key] = selections;
  }
  return defaults;
}

/** Resolve a user-facing model id/name to one of the Harness's choices. */
function findModelChoice(option, wanted) {
  const choices = configOptionChoices(option);
  const text = String(wanted || "").trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  let match = choices.find(
    (choice) => choice && (choice.value === text || choice.name === text),
  );
  if (match) return match;
  match = choices.find(
    (choice) =>
      choice &&
      typeof choice.name === "string" &&
      choice.name.trim().toLowerCase() === lower,
  );
  if (match) return match;
  return (
    choices.find((choice) => {
      if (!choice) return false;
      if (typeof choice.name === "string") {
        const tail = choice.name.split("·").pop().trim();
        if (tail.toLowerCase() === lower) return true;
      }
      if (typeof choice.value === "string") {
        try {
          const parsed = JSON.parse(choice.value);
          if (
            Array.isArray(parsed) &&
            typeof parsed[parsed.length - 1] === "string" &&
            parsed[parsed.length - 1].toLowerCase() === lower
          ) {
            return true;
          }
        } catch {
          /* not a JSON-encoded compound value */
        }
      }
      return false;
    }) || null
  );
}

function modelSessionKey(profileId, hostSessionId) {
  return `${profileId || ""}\u0000${hostSessionId || ""}`;
}

/** Match the renderer IPC rule: reject control characters (allows \t \n \r when multiline). */
function hasForbiddenControlChars(value, { multiline = false } = {}) {
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code === 0 || code === 0x7f) return true;
    if (code < 0x20 && !(multiline && (code === 9 || code === 10 || code === 13))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// History limits
// ---------------------------------------------------------------------------

// Only a bounded number of conversation histories stay resident in the main
// process. Idle histories are dropped after being persisted and reloaded from
// their JSONL log on demand (the log is the source of truth).
const MAX_LOADED_HISTORIES = 12;

const HISTORY_CACHE_BYTES = 64 * 1024 * 1024;

// Tool payloads shown in the UI and persisted in the conversation log are
// bounded so one tool call cannot make a message/event several MB large. The
// model/harness side never receives these truncated copies.
export const TOOL_RAW_INPUT_LIMIT = 4000;
export const TOOL_SUMMARY_LIMIT = 20000;
export const TOOL_TITLE_LIMIT = 500;
export const THOUGHT_BLOCK_LIMIT = 200_000;
export const TEXT_BLOCK_LIMIT = 1_000_000;
export const COMPACTION_SUMMARY_LIMIT = 50_000;
export const COMPACTION_ERROR_LIMIT = 4_000;
export const REPLY_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const REPLY_IMAGE_MAX_COUNT = 16;
export const REPLY_IMAGE_MIME_TYPES = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const REPLY_IMAGE_MIME_SET = new Set(REPLY_IMAGE_MIME_TYPES);
/** Maximum messages returned by one paginated history request. */
export const MAX_HISTORY_PAGE_SIZE = 1000;

/** Truncate text to `limit` characters with a readable marker (result <= limit). */
export function truncateDisplayText(value, limit) {
  if (typeof value !== "string" || value.length <= limit) return value;
  const note = t("\n… (content too long and was truncated; original length {length} characters)", {
    length: value.length,
  });
  if (limit <= note.length) return value.slice(0, Math.max(0, limit));
  return value.slice(0, limit - note.length) + note;
}

/** ACP extension key carrying structured compaction details on an update. */
const COMPACTION_META_KEY = "acp-remote.compaction";

/**
 * Normalize compaction metadata from a Harness update (or a stored compaction
 * block). Unknown/malformed fields are dropped and text fields are bounded.
 */
export function normalizeCompactionData(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const statuses = {
    running: "running",
    in_progress: "running",
    done: "done",
    completed: "done",
    failed: "failed",
    cancelled: "cancelled",
    canceled: "cancelled",
  };
  const status = statuses[raw.status] || "done";
  const trigger = raw.trigger === "manual" || raw.trigger === "auto" ? raw.trigger : null;
  const numeric = (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : null;
  const summary =
    typeof raw.summary === "string" && raw.summary.trim()
      ? truncateDisplayText(raw.summary, COMPACTION_SUMMARY_LIMIT)
      : null;
  const error =
    typeof raw.error === "string" && raw.error.trim()
      ? truncateDisplayText(raw.error, COMPACTION_ERROR_LIMIT)
      : null;
  const id = typeof raw.id === "string" && raw.id ? raw.id.slice(0, 200) : null;
  return {
    status,
    trigger,
    items: numeric(raw.items),
    tokens: numeric(raw.tokens),
    preTokens: numeric(raw.preTokens),
    postTokens: numeric(raw.postTokens),
    durationMs: numeric(raw.durationMs),
    summary,
    error,
    id,
  };
}

/**
 * Validated compaction metadata as carried on a live update. Optional fields
 * are omitted unless supplied so later id-addressed updates can patch the
 * stored block without erasing earlier fields.
 */
function sanitizeCompactionMetaForUpdate(raw) {
  const normalized = normalizeCompactionData(raw);
  if (!normalized) return null;
  const out = { status: normalized.status };
  if (normalized.trigger !== null) out.trigger = normalized.trigger;
  if (normalized.items !== null) out.items = normalized.items;
  if (normalized.tokens !== null) out.tokens = normalized.tokens;
  if (normalized.preTokens !== null) out.preTokens = normalized.preTokens;
  if (normalized.postTokens !== null) out.postTokens = normalized.postTokens;
  if (normalized.durationMs !== null) out.durationMs = normalized.durationMs;
  if (normalized.summary !== null) out.summary = normalized.summary;
  if (normalized.error !== null) out.error = normalized.error;
  if (normalized.id !== null) out.id = normalized.id;
  return out;
}

function compactionContentText(content) {
  const blocks = Array.isArray(content) ? content : content ? [content] : [];
  return blocks
    .map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");
}

function sanitizeCompactionContentBlocks(blocks) {
  if (!Array.isArray(blocks)) return blocks;
  const out = [];
  let total = 0;
  for (const block of blocks.slice(0, 64)) {
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    if (block.type !== "text" || typeof block.text !== "string") continue;
    const remaining = COMPACTION_SUMMARY_LIMIT - total;
    if (remaining <= 0) break;
    const text = truncateDisplayText(block.text, remaining);
    total += text.length;
    out.push({ ...block, text });
  }
  return out;
}

function sanitizeStandardCompactionUpdate(update) {
  if (update.sessionUpdate === "compaction_update") {
    const copy = { ...update };
    if (typeof copy.compactionId === "string") copy.compactionId = copy.compactionId.slice(0, 200);
    if (typeof copy.status === "string") copy.status = copy.status.slice(0, 32);
    if (copy.summary === null) {
      // null clears the stored summary
    } else if (Array.isArray(copy.summary)) {
      copy.summary = sanitizeCompactionContentBlocks(copy.summary);
    } else {
      delete copy.summary;
    }
    if (typeof copy.error === "string") {
      copy.error = truncateDisplayText(copy.error, COMPACTION_ERROR_LIMIT);
    } else if (copy.error !== null) {
      delete copy.error;
    }
    return copy;
  }
  if (update.sessionUpdate === "compaction_summary_chunk") {
    const copy = { ...update };
    if (typeof copy.compactionId === "string") copy.compactionId = copy.compactionId.slice(0, 200);
    if (Array.isArray(copy.content)) {
      copy.content = sanitizeCompactionContentBlocks(copy.content);
    } else if (
      copy.content &&
      typeof copy.content === "object" &&
      copy.content.type === "text" &&
      typeof copy.content.text === "string"
    ) {
      copy.content = {
        ...copy.content,
        text: truncateDisplayText(copy.content.text, COMPACTION_SUMMARY_LIMIT),
      };
    }
    return copy;
  }
  return update;
}

function ensureCompactionBlock(blocks, id) {
  let block = id ? blocks.find((item) => item.type === "compaction" && item.id === id) : null;
  if (!block) {
    block = {
      type: "compaction",
      status: "running",
      trigger: null,
      items: null,
      tokens: null,
      preTokens: null,
      postTokens: null,
      durationMs: null,
      summary: null,
      error: null,
      id: id ?? null,
    };
    blocks.push(block);
  }
  return block;
}

export function applyCompactionUpdate(blocks, update, events = null) {
  const custom = update?._meta?.[COMPACTION_META_KEY];
  if (custom) {
    const compaction = normalizeCompactionData(custom);
    if (!compaction) return false;
    const existing = compaction.id
      ? blocks.find((block) => block.type === "compaction" && block.id === compaction.id)
      : null;
    if (existing) {
      // Fields omitted from a follow-up update keep their previous values so
      // an id-addressed status/error patch does not erase the summary.
      const wasDone = existing.status === "done";
      for (const key of [
        "status",
        "trigger",
        "items",
        "tokens",
        "preTokens",
        "postTokens",
        "durationMs",
        "summary",
        "error",
        "id",
      ]) {
        if (Object.prototype.hasOwnProperty.call(custom, key)) existing[key] = compaction[key];
      }
      if (!wasDone && existing.status === "done" && events) events.compactionDone = true;
    } else {
      blocks.push({ type: "compaction", ...compaction });
      if (compaction.status === "done" && events) events.compactionDone = true;
    }
    return true;
  }
  if (update?.sessionUpdate === "compaction_summary_chunk") {
    const id = typeof update.compactionId === "string" && update.compactionId ? update.compactionId.slice(0, 200) : null;
    if (!id) return false;
    const text = compactionContentText(update.content);
    if (!text) return false;
    const block = ensureCompactionBlock(blocks, id);
    block.summary = truncateDisplayText(
      (typeof block.summary === "string" ? block.summary : "") + text,
      COMPACTION_SUMMARY_LIMIT,
    );
    return true;
  }
  if (update?.sessionUpdate === "compaction_update") {
    const id = typeof update.compactionId === "string" && update.compactionId ? update.compactionId.slice(0, 200) : null;
    if (!id) return false;
    const block = ensureCompactionBlock(blocks, id);
    if (Object.prototype.hasOwnProperty.call(update, "status")) {
      if (typeof update.status === "string") {
        const wasDone = block.status === "done";
        block.status = normalizeCompactionData({ status: update.status }).status;
        if (!wasDone && block.status === "done" && events) events.compactionDone = true;
      }
    }
    if (Object.prototype.hasOwnProperty.call(update, "summary")) {
      if (update.summary === null) {
        block.summary = null;
      } else if (Array.isArray(update.summary)) {
        const text = compactionContentText(update.summary);
        block.summary = text.trim() ? truncateDisplayText(text, COMPACTION_SUMMARY_LIMIT) : null;
      }
    }
    if (Object.prototype.hasOwnProperty.call(update, "error")) {
      block.error =
        typeof update.error === "string" && update.error.trim()
          ? truncateDisplayText(update.error, COMPACTION_ERROR_LIMIT)
          : null;
    }
    return true;
  }
  return false;
}

/** Validate history paging options for getConversationMessages(). */
export function normalizeHistoryOptions(options) {
  if (options === undefined || options === null) return { limit: undefined, before: undefined };
  if (typeof options !== "object" || Array.isArray(options)) {
    return { error: t("Invalid history paging parameters") };
  }
  let limit;
  let before;
  if (options.limit !== undefined && options.limit !== null) {
    if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > MAX_HISTORY_PAGE_SIZE) {
      return { error: t("Invalid page size (1-{max})", { max: MAX_HISTORY_PAGE_SIZE }) };
    }
    limit = options.limit;
  }
  if (options.before !== undefined && options.before !== null) {
    if (!Number.isInteger(options.before) || options.before < 0) {
      return { error: t("Invalid history position") };
    }
    before = options.before;
  }
  if (before !== undefined && limit === undefined) {
    return { error: t("Paging parameters are missing limit") };
  }
  return { limit, before };
}

function nowIso() {
  return new Date().toISOString();
}

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function errorCodeOf(error) {
  return typeof error?.code === "string" && error.code ? error.code : null;
}

function nodeRuntimeVersionSatisfies(version, minimum) {
  if (typeof version !== "string" || typeof minimum !== "string") return false;
  const actual = parseSemver(version.trim());
  const required = parseSemver(minimum.trim());
  if (!actual || !required) return false;
  // A stable minimum requirement excludes prerelease runtimes (for example
  // Node v27.0.0-alpha does not satisfy >=24.22.3).
  if (actual.pre && !required.pre) return false;
  return compareSemver(actual, required) >= 0;
}

/**
 * Replace raw native runtime errors with a localized, actionable summary.
 * The original native details stay on the Host log instead of the UI banner.
 */
function userFacingHarnessError(error, locale = "en") {
  const message = errorMessage(error);
  if (!isHarnessRuntimeError(message)) return message;
  const info = classifyError(message, errorCodeOf(error), locale);
  if (info.kind !== "harness-runtime") return message;
  return `${info.title}${info.hint ? ` ${info.hint}` : ""}`;
}

function harnessRuntimeProblem(runtime, requiredVersion, environment, hostHarness = null) {
  if (!runtime) {
    return hostHarness?.runtime?.compatible === false
      ? hostHarness.runtime.error ||
          t(
            "The Harness runtime is not compatible with this Harness CLI. Open Harness settings and install or recheck the Harness so ACP Remote can use its managed Node.js runtime.",
          )
      : null;
  }
  const version =
    typeof runtime?.version === "string" && runtime.version.trim() ? runtime.version.trim() : null;
  const required =
    typeof requiredVersion === "string" && requiredVersion.trim()
      ? requiredVersion.trim().replace(/^v/, "")
      : null;
  if (required && version && !nodeRuntimeVersionSatisfies(version, required)) {
    return t(
      "Node.js runtime {version} does not satisfy the required Node.js {required} for this Harness. Open Harness settings and install or recheck the Harness so ACP Remote can use its managed Node.js runtime.",
      { version, required },
    );
  }
  if (hostHarness?.runtime?.compatible === false) {
    return (
      hostHarness.runtime.error ||
      t(
        "The Harness runtime is not compatible with this Harness CLI. Open Harness settings and install or recheck the Harness so ACP Remote can use its managed Node.js runtime.",
      )
    );
  }
  const available = runtime?.available !== false && Boolean(runtime);
  if (!available && (environment === "managed" || required)) {
    return t(
      "The ACP Remote managed Node.js runtime is not available on this Host. Open Harness settings and install or recheck the Harness component so ACP Remote can download it.",
    );
  }
  return null;
}

function formatHarnessHealthValue(health, locale = getLocale()) {
  if (!health) return t("Not checked yet");
  const parts = [harnessHealthStatusLabel(health.status)];
  const stamp = formatHarnessHealthTimestamp(health.checkedAt, locale);
  if (stamp) parts.push(stamp);
  if (health.error) {
    const info = classifyError(health.error, null, getLocale());
    parts.push(
      info.kind === "unknown" || info.kind === "harness-runtime" || info.kind === "harness-bridge"
        ? health.error
        : errorBrief(health.error, null, getLocale()),
    );
  }
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------
// Harness launch settings (per Host, per plugin Harness)
// ---------------------------------------------------------------------------

const HARNESS_SETTINGS_FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneHarnessOverride(override) {
  if (!override) return undefined;
  const copy = {};
  if (override.environment === "auto" || override.environment === "system" || override.environment === "managed") {
    copy.environment = override.environment;
  }
  if (override.command) copy.command = override.command;
  if (override.args?.length) copy.args = [...override.args];
  if (override.env && Object.keys(override.env).length) copy.env = { ...override.env };
  return Object.keys(copy).length ? copy : undefined;
}

/** Lenient validation for values read back from state.json. */
function sanitizeHarnessOverrideEntry(raw) {
  if (!isPlainObject(raw)) return undefined;
  const out = {};
  if (raw.environment === "auto" || raw.environment === "system" || raw.environment === "managed") {
    out.environment = raw.environment;
  }
  if (typeof raw.command === "string") {
    const command = raw.command.trim();
    if (
      command &&
      command.length <= MAX_HARNESS_COMMAND_CHARS &&
      !/[\0\r\n]/.test(command)
    ) {
      out.command = command;
    }
  }
  if (Array.isArray(raw.args)) {
    const args = [];
    for (const item of raw.args) {
      if (typeof item !== "string") continue;
      const value = item.trim();
      if (!value || value.length > MAX_HARNESS_ARG_CHARS) continue;
      args.push(value);
      if (args.length >= MAX_HARNESS_ARGS) break;
    }
    if (args.length) out.args = args;
  }
  if (isPlainObject(raw.env)) {
    const env = {};
    for (const [key, value] of Object.entries(raw.env)) {
      if (HARNESS_SETTINGS_FORBIDDEN_KEYS.has(key)) continue;
      if (!HARNESS_ENV_NAME_RE.test(key)) continue;
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        continue;
      }
      const text = String(value);
      if (text.length > MAX_HARNESS_ENV_VALUE_CHARS) continue;
      if (Object.keys(env).length >= MAX_HARNESS_ENV_ENTRIES) break;
      env[key] = text;
    }
    if (Object.keys(env).length) out.env = env;
  }
  return Object.keys(out).length ? out : undefined;
}

function sanitizeHarnessSettingsState(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [profileId, byPlugin] of Object.entries(raw)) {
    if (!profileId || HARNESS_SETTINGS_FORBIDDEN_KEYS.has(profileId) || !isPlainObject(byPlugin)) {
      continue;
    }
    const plugins = {};
    for (const [pluginId, byHarness] of Object.entries(byPlugin)) {
      if (!pluginId || HARNESS_SETTINGS_FORBIDDEN_KEYS.has(pluginId) || !isPlainObject(byHarness)) {
        continue;
      }
      const harnesses = {};
      for (const [harnessId, entry] of Object.entries(byHarness)) {
        if (!harnessId || HARNESS_SETTINGS_FORBIDDEN_KEYS.has(harnessId)) continue;
        const clean = sanitizeHarnessOverrideEntry(entry);
        if (clean) harnesses[harnessId] = clean;
      }
      if (Object.keys(harnesses).length) plugins[pluginId] = harnesses;
    }
    if (Object.keys(plugins).length) out[profileId] = plugins;
  }
  return out;
}

function sanitizeHarnessAutoInstallState(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 256) break;
    if (typeof key !== "string" || !key || key.length > 1024) continue;
    if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) continue;
    out[key] = value;
    count += 1;
  }
  return out;
}

function sanitizeHarnessHealth(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= 256 || !key || !isPlainObject(value)) continue;
    const status = ["unknown", "checking", "healthy", "degraded", "unavailable"].includes(value.status)
      ? value.status
      : "unknown";
    const text = (item, max = 512) => typeof item === "string" && item.length <= max && !/[\0\r\n]/.test(item) ? item : null;
    out[key] = {
      key,
      hostId: text(value.hostId, 256) || "",
      pluginId: text(value.pluginId, 256) || "",
      harnessId: text(value.harnessId, 256) || "",
      status,
      checkedAt: text(value.checkedAt, 64),
      runtime: {
        source: text(value.runtime?.source, 32),
        version: text(value.runtime?.version, 128),
        available: value.runtime?.available === true,
      },
      cli: {
        available: value.cli?.available === true,
        version: text(value.cli?.version, 256),
        command: text(value.cli?.command, 1024),
        error: text(value.cli?.error, 1000),
      },
      acp: {
        initialized: value.acp?.initialized === true,
        models: Number.isInteger(value.acp?.models) && value.acp.models >= 0 ? Math.min(value.acp.models, 256) : 0,
        providers: Array.isArray(value.acp?.providers)
          ? value.acp.providers.filter((item) => typeof item === "string").slice(0, 64)
          : [],
        error: text(value.acp?.error, 1000),
      },
      profileId: text(value.profileId, 256),
      profileRevision: text(value.profileRevision, 256),
      error: text(value.error, 1500),
    };
  }
  return out;
}

/**
 * Merge per-Host launch overrides into a Harness descriptor before syncing it
 * to that Host. Overrides never mutate the plugin's contribution and never
 * affect other Hosts.
 */
function applyHarnessOverride(harness, override) {
  if (!override) return harness;
  const next = { ...harness, args: [...(harness.args || [])] };
  if (override.environment) next.environment = override.environment;
  if (!next.adapter && override.command) next.command = override.command;
  if (override.args?.length) next.args = [...next.args, ...override.args];
  if (override.env) {
    next.env = { ...(harness.env || {}), ...override.env };
  }
  return next;
}

/**
 * Parse the three launch-setting text fields from the Harness settings form.
 * Empty fields remove the corresponding override. The plugin's own command,
 * args and env remain the defaults; extra args are appended and env keys
 * override defaults with the same name.
 */
function parseHarnessOverrideForm(values, baseHarness) {
  const raw = isPlainObject(values) ? values : {};
  const baseArgs = Array.isArray(baseHarness?.args) ? baseHarness.args : [];
  const baseEnv = isPlainObject(baseHarness?.env) ? baseHarness.env : {};

  const commandInput = typeof raw.command === "string" ? raw.command.trim() : "";
  const rawEnvironment =
    raw.environment === "system" || raw.environment === "managed" || raw.environment === "auto"
      ? raw.environment
      : null;
  const baseEnvironment =
    baseHarness?.environment === "system" ||
    baseHarness?.environment === "managed" ||
    baseHarness?.environment === "auto"
      ? baseHarness.environment
      : "auto";
  if (commandInput.length > MAX_HARNESS_COMMAND_CHARS) {
    return {
      ok: false,
      error: t("Command path cannot exceed {max} characters", { max: MAX_HARNESS_COMMAND_CHARS }),
    };
  }
  if (/[\0\r\n]/.test(commandInput)) {
    return {
      ok: false,
      error: t("Command path must not contain NUL, CR, or LF characters"),
    };
  }

  const argsInput = typeof raw.args === "string" ? raw.args : "";
  const args = argsInput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const maxOverrideArgs = Math.max(0, MAX_HARNESS_ARGS - baseArgs.length);
  if (args.length > maxOverrideArgs) {
    return {
      ok: false,
      error: t(
        "Extra arguments may contain at most {max} items (plugin defaults use {base})",
        { max: maxOverrideArgs, base: baseArgs.length },
      ),
    };
  }
  for (const arg of args) {
    if (arg.length > MAX_HARNESS_ARG_CHARS) {
      return {
        ok: false,
        error: t("Each argument cannot exceed {max} characters", { max: MAX_HARNESS_ARG_CHARS }),
      };
    }
  }

  const envInput = typeof raw.env === "string" ? raw.env : "";
  const env = {};
  const seenEnv = new Set();
  for (const [lineIndex, rawLine] of envInput.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      return {
        ok: false,
        error: t("Invalid environment line {line}: expected KEY=value or a comment", { line: lineIndex + 1 }),
      };
    }
    const key = match[1];
    const value = match[2];
    if (value.length > MAX_HARNESS_ENV_VALUE_CHARS) {
      return {
        ok: false,
        error: t("Environment variable {key} cannot exceed {max} characters", {
          key,
          max: MAX_HARNESS_ENV_VALUE_CHARS,
        }),
      };
    }
    if (seenEnv.has(key)) {
      return { ok: false, error: t("Environment variable {key} is duplicated", { key }) };
    }
    seenEnv.add(key);
    env[key] = value;
  }
  const mergedEnvKeys = new Set([...Object.keys(baseEnv), ...Object.keys(env)]);
  if (mergedEnvKeys.size > MAX_HARNESS_ENV_ENTRIES) {
    return {
      ok: false,
      error: t(
        "Environment variables may contain at most {max} items (plugin defaults use {base})",
        { max: MAX_HARNESS_ENV_ENTRIES, base: Object.keys(baseEnv).length },
      ),
    };
  }

  const override = {};
  // Persist an explicit override whenever it differs from the plugin default,
  // including "auto" (official Harnesses default to "managed", so selecting
  // automatic fallback must be stored instead of being dropped).
  if (rawEnvironment && rawEnvironment !== baseEnvironment) override.environment = rawEnvironment;
  if (commandInput) override.command = commandInput;
  if (args.length) override.args = args;
  if (Object.keys(env).length) override.env = env;
  return { ok: true, value: Object.keys(override).length ? override : undefined };
}

function serializeHarnessEnv(env) {
  if (!isPlainObject(env)) return "";
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function harnessComponentManualCommand(component, platform) {
  if (!component) return "";
  if (platform === "win32" && component.windowsCommand) return component.windowsCommand;
  if (component.command) return component.command;
  if (Array.isArray(component.packages) && component.packages.length) {
    return `npm install -g ${component.packages.join(" ")}`;
  }
  return "";
}

function harnessInstallRequest(item, platform, environment) {
  const command = platform === "win32" ? item.windowsCommand : item.command;
  return {
    packages: Array.isArray(item.packages) ? item.packages : [],
    ...(command && !(item.packages || []).length ? { command } : {}),
    ...(typeof item.minNodeVersion === "string" ? { minNodeVersion: item.minNodeVersion } : {}),
    ...(environment ? { environment } : {}),
  };
}

function managedHarnessToolsDir(pluginId, harnessId) {
  return `~/.acp-remote/harness-tools/${pluginId}/${harnessId}`;
}

/** Store a conversation error together with its code so the UI can classify it. */
function setConversationError(conv, error, locale = "en") {
  conv.error = userFacingHarnessError(error, locale);
  conv.errorCode = errorCodeOf(error);
  conv.errorInfo = classifyError(conv.error, conv.errorCode, locale);
}

function clearConversationError(conv) {
  conv.error = null;
  conv.errorCode = null;
  conv.errorInfo = null;
}

function normalizeTurnChanges(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const turnId =
    typeof raw.turnId === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(raw.turnId)
      ? raw.turnId
      : null;
  if (!turnId) return null;
  const count = (value) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : 0;
  return {
    turnId,
    fileCount: count(raw.fileCount),
    additions: count(raw.additions),
    deletions: count(raw.deletions),
  };
}

function normalizeImportedMessages(input) {
  if (!Array.isArray(input)) return [];
  const now = nowIso();
  const out = [];
  const usedIds = new Set();
  const nextId = () => {
    let id = randomUUID();
    while (usedIds.has(id)) id = randomUUID();
    usedIds.add(id);
    return id;
  };
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const role = raw.role === "user" || raw.role === "assistant" || raw.role === "system" ? raw.role : null;
    if (!role) continue;
    const id = typeof raw.id === "string" && raw.id && !usedIds.has(raw.id) ? raw.id : nextId();
    usedIds.add(id);
    const at = typeof raw.at === "string" && Number.isFinite(Date.parse(raw.at)) ? raw.at : now;
    if (role === "user" || role === "system") {
      const text = typeof raw.text === "string" ? raw.text : "";
      if (!text.trim()) continue;
      out.push({
        id,
        role,
        text,
        at,
        ...(role === "user" && raw.slashCommand === true ? { slashCommand: true } : {}),
      });
      continue;
    }
    const blocks = [];
    for (const block of Array.isArray(raw.blocks) ? raw.blocks : []) {
      if (!block || typeof block !== "object" || Array.isArray(block)) continue;
      if (block.type === "text" || block.type === "thought") {
        if (typeof block.text !== "string" || !block.text) continue;
        blocks.push({ type: block.type, text: block.text });
      } else if (block.type === "image") {
        if (blocks.filter((item) => item.type === "image").length >= REPLY_IMAGE_MAX_COUNT) continue;
        const image = normalizeReplyImageContent(block);
        if (image) {
          blocks.push(image);
          continue;
        }
        // Attachment-backed image blocks (written by this controller) keep
        // only metadata in the log; inline bytes are not repeated there.
        if (
          typeof block.attachmentId === "string" &&
          block.attachmentId &&
          typeof block.mimeType === "string" &&
          block.mimeType.startsWith("image/")
        ) {
          blocks.push({
            type: "image",
            attachmentId: block.attachmentId,
            mimeType: block.mimeType,
            name: typeof block.name === "string" ? block.name.slice(0, 200) : undefined,
            size: Number.isFinite(block.size) ? block.size : undefined,
          });
        }
      } else if (block.type === "tool") {
        const toolCallId =
          typeof block.toolCallId === "string" && block.toolCallId ? block.toolCallId : nextId();
        const statuses = new Set(["pending", "in_progress", "completed", "failed"]);
        blocks.push({
          type: "tool",
          toolCallId,
          title: typeof block.title === "string" && block.title ? block.title.slice(0, 200) : t("Tool"),
          status: statuses.has(block.status) ? block.status : "completed",
          kind: typeof block.kind === "string" ? block.kind : null,
          summary: typeof block.summary === "string" ? block.summary : null,
          rawInput:
            typeof block.rawInput === "string"
              ? block.rawInput
              : block.rawInput === undefined
                ? null
                : JSON.stringify(block.rawInput),
        });
      } else if (block.type === "plan") {
        const entries = Array.isArray(block.entries)
          ? block.entries
              .filter((entry) => entry && typeof entry === "object")
              .map((entry) => ({
                content: typeof entry.content === "string" ? entry.content : "",
                priority: typeof entry.priority === "string" ? entry.priority : "medium",
                status: typeof entry.status === "string" ? entry.status : "pending",
              }))
          : [];
        blocks.push({ type: "plan", entries });
      } else if (block.type === "compaction") {
        const compaction = normalizeCompactionData(block);
        if (compaction) blocks.push({ type: "compaction", ...compaction });
      }
    }
    if (!blocks.length) continue;
    const turnUsage = normalizeTurnUsage(raw.turnUsage);
    const turnTiming = normalizeTurnTiming(raw.turnTiming);
    const turnStatus = normalizeTurnStatus(raw.turnStatus);
    const turnChanges = normalizeTurnChanges(raw.turnChanges);
    out.push({
      id, role, blocks, at,
      ...(turnUsage ? { turnUsage } : {}),
      ...(turnTiming ? { turnTiming } : {}),
      ...(turnStatus ? { turnStatus } : {}),
      ...(turnChanges ? { turnChanges } : {}),
    });
  }
  return out;
}

/**
 * Carry local attachment metadata across a plugin history replacement when a
 * user message still has the same displayed text (including its 📎 lines).
 */
function preserveAttachmentMetadata(existing, incoming) {
  const queues = new Map();
  for (const message of Array.isArray(existing) ? existing : []) {
    if (!message || message.role !== "user" || !Array.isArray(message.attachments)) continue;
    if (!message.attachments.length) continue;
    const key = `user\u0000${message.text || ""}`;
    const list = queues.get(key) || [];
    list.push(message.attachments);
    queues.set(key, list);
  }
  if (!queues.size) return incoming;
  return (Array.isArray(incoming) ? incoming : []).map((message) => {
    if (!message || message.role !== "user") return message;
    if (Array.isArray(message.attachments) && message.attachments.length) return message;
    const list = queues.get(`user\u0000${message.text || ""}`);
    if (!list || !list.length) return message;
    return { ...message, attachments: list.shift() };
  });
}

function normalizePluginConfigOptions(input) {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.id !== "string" || !raw.id) continue;
    const choices = [];
    const rawChoices = Array.isArray(raw.choices) ? raw.choices : Array.isArray(raw.options) ? raw.options : [];
    const flattenedChoices = [];
    for (const choice of rawChoices) {
      if (typeof choice?.group === "string" && Array.isArray(choice.options)) {
        const group = {
          id: choice.group,
          name: typeof choice.name === "string" && choice.name ? choice.name : choice.group,
        };
        for (const nested of choice.options) flattenedChoices.push({ nested, group });
      } else {
        flattenedChoices.push({ nested: choice, group: null });
      }
    }
    for (const { nested: choice, group: outerGroup } of flattenedChoices) {
      if (!choice || typeof choice !== "object") continue;
      const value = typeof choice.value === "string" ? choice.value : typeof choice.id === "string" ? choice.id : null;
      if (value === null) continue;
      const metadata = extractOptionCapabilityMetadata(choice) || {};
      choices.push({
        value,
        name: typeof choice.name === "string" && choice.name ? choice.name : value,
        description: typeof choice.description === "string" ? choice.description : null,
        ...(outerGroup
          ? { group: outerGroup }
          : typeof choice.group?.id === "string" && typeof choice.group.name === "string"
            ? { group: { id: choice.group.id, name: choice.group.name } }
          : {}),
        ...metadata,
      });
    }
    const optionMetadata = extractOptionCapabilityMetadata(raw) || {};
    const recommendedValue = extractRecommendedValue(raw);
    out.push({
      id: raw.id,
      name: typeof raw.name === "string" && raw.name ? raw.name : raw.id,
      type: typeof raw.type === "string" ? raw.type : "select",
      ...(typeof raw.category === "string" ? { category: raw.category } : {}),
      ...(typeof raw.description === "string" && raw.description
        ? { description: raw.description.slice(0, 2000) }
        : {}),
      ...(recommendedValue ? { recommendedValue } : {}),
      currentValue: raw.currentValue ?? null,
      choices,
      ...optionMetadata,
    });
  }
  return out;
}

function mergePluginConfigOptions(existing, incoming) {
  const previous = Array.isArray(existing) ? existing : [];
  const byId = new Map(previous.map((option) => [option?.id, option]));
  return incoming.map((option) => {
    const old = byId.get(option.id);
    if (!old || old.currentValue == null) return option;
    const allowed = option.choices.some((choice) => choice.value === old.currentValue);
    return allowed ? { ...option, currentValue: old.currentValue } : option;
  });
}

function cloneConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option && typeof option === "object" && typeof option.id === "string" && option.id)
    .map((option) => ({
      ...option,
      choices: Array.isArray(option.choices)
        ? option.choices
            .filter((choice) => choice && typeof choice === "object" && typeof choice.value === "string")
            .map((choice) => ({ ...choice }))
        : [],
    }));
}

function configValueAllowed(option, value) {
  if (value === null || value === undefined) return false;
  if (!Array.isArray(option.choices) || option.choices.length === 0) return true;
  return option.choices.some((choice) => choice.value === value);
}

async function setDraftSessionOption(agent, sessionId, configOptions, { id, currentValue }) {
  const option = configOptions.find((entry) => entry.id === id);
  if (option?.currentValue === currentValue) return configOptions;
  if (!option?.choices?.some((choice) => choice.value === currentValue)) {
    throw new Error(t("This Harness option is no longer available. Check your settings and try again."));
  }
  const result = await agent.request("session.setOption", { sessionId, configId: id, value: currentValue }, 30000);
  const updated = cloneConfigOptions(result?.configOptions);
  return updated.length
    ? updated
    : configOptions.map((entry) => entry === option ? { ...entry, currentValue } : entry);
}

/**
 * Re-apply locally saved config selections after a native session is resumed
 * or recreated. Adapters may return fresh defaults on resume (or omit config
 * options entirely), so validate each saved choice against the live options
 * and push it back through session.setOption. Unsupported/stale choices are
 * dropped and the Harness default remains.
 */
async function restoreConversationConfigOptions(agent, sessionId, savedInput, freshInput, {
  onlyModelAndReasoning = false,
  requireChoice = false,
} = {}) {
  const saved = cloneConfigOptions(savedInput);
  const fresh = cloneConfigOptions(freshInput);
  if (!saved.length) return fresh;
  const hasFresh = fresh.length > 0;
  let current = hasFresh ? fresh : saved;
  const savedById = new Map(saved.map((option) => [option.id, option]));
  const order = [];
  const seen = new Set();
  // Apply the model first: reasoning-effort choices usually depend on it.
  const modelId = modelConfigOption(current)?.id ?? modelConfigOption(saved)?.id ?? null;
  if (modelId && savedById.has(modelId)) {
    order.push(savedById.get(modelId));
    seen.add(modelId);
  }
  for (const option of saved) {
    if (seen.has(option.id)) continue;
    order.push(option);
    seen.add(option.id);
  }
  for (const previous of order) {
    const value = previous.currentValue;
    if (value === null || value === undefined) continue;
    const target = current.find((option) => option.id === previous.id);
    if (!target) continue;
    if (onlyModelAndReasoning && target !== modelConfigOption(current) && target !== reasoningConfigOption(current)) continue;
    if (requireChoice && !target.choices.some((choice) => choice.value === value)) continue;
    if (hasFresh && !configValueAllowed(target, value)) continue;
    // An adapter that omitted options on resume did not report its current
    // state, so push every saved value; otherwise only changed values.
    if (hasFresh && target.currentValue === value) continue;
    try {
      const result = await agent.request(
        "session.setOption",
        { sessionId, configId: previous.id, value },
        30000,
      );
      const updated = cloneConfigOptions(result?.configOptions);
      if (updated.length) {
        current = updated;
      } else {
        current = current.map((option) =>
          option.id === previous.id ? { ...option, currentValue: value } : option,
        );
      }
    } catch {
      // A stale or unsupported saved choice must not block resuming the chat.
    }
  }
  return current;
}

/** Normalize a Host `session.question` payload into the stored pending shape. */
function normalizePendingQuestion(params) {
  if (!params || typeof params !== "object" || typeof params.requestId !== "string" || !params.requestId) return null;
  const schema = params.requestedSchema;
  return {
    requestId: params.requestId,
    turnId: typeof params.turnId === "string" ? params.turnId : null,
    mode: "form",
    message: typeof params.message === "string" && params.message ? params.message : t("Your answer is required"),
    requestedSchema:
      schema && typeof schema === "object" && !Array.isArray(schema)
        ? schema
        : { type: "object", properties: {} },
    toolCallId: typeof params.toolCallId === "string" ? params.toolCallId : null,
  };
}

/** Append or replace one pending question, preserving arrival order. */
function upsertPendingQuestion(conv, question) {
  if (!Array.isArray(conv.pendingQuestions)) conv.pendingQuestions = [];
  conv.pendingQuestions = conv.pendingQuestions.filter((item) => item.requestId !== question.requestId);
  conv.pendingQuestions.push(question);
}

function clearPendingQuestions(conv) {
  if (Array.isArray(conv.pendingQuestions) && conv.pendingQuestions.length === 0) return;
  conv.pendingQuestions = [];
}

/** Drop bogus version strings (e.g. a `--version` error line) saved by older hosts. */
function cleanHarnessLabel(label) {
  if (typeof label !== "string") return label;
  if (/·\s*(error:|WARNING:|unexpected argument)/i.test(label)) return label.split(" · ")[0].trim();
  return label;
}

function normalizeFilesSide(value) {
  return value === "B" ? "B" : "A";
}

function normalizeEnvAllow(value) {
  return value === "A" || value === "B" ? value : "AB";
}

function envIncludes(conv, side) {
  const env = normalizeEnvAllow(conv.envAllow);
  return env === "AB" || env === side;
}

/** Files live on A while B's harness may run commands: B mounts A's workspace. */
function usesWorkspaceMount(conv) {
  if (conv.local) return false;
  return normalizeFilesSide(conv.filesSide) === "A" && envIncludes(conv, "B");
}

const SHARED_MOUNT_WINDOWS_REASON_KEY =
  "The Windows client does not yet support sharing computer A's workspace with server B (this requires computer A to provide an SSH/SFTP service); choose \"Only A environment\", or put the workspace on server B.";
const SHARED_MOUNT_HOST_REASON_KEY =
  "The server has no available workspace-mount capability (this requires a Linux server with sshfs installed); choose \"Only A environment\", or put the workspace on server B.";
/** Legacy Chinese reason kept for callers that compare against the export. */
export const SHARED_MOUNT_WINDOWS_REASON =
  "Windows 客户端暂不支持把电脑 A 的工作区共享给服务器 B（需要电脑 A 提供 SSH/SFTP 服务）；请选择“仅 A 环境”，或把工作区放到服务器 B。";
export const SHARED_MOUNT_HOST_REASON =
  "服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）；请选择“仅 A 环境”，或把工作区放到服务器 B。";

/**
 * Why the shared workspace mount (workspace files on A, harness/tools allowed
 * on B) cannot be offered on this client/server pair, or null when it can.
 * Legacy hosts report no capabilities and keep the historical behavior.
 */
export function sharedMountUnavailableReason({
  local = false,
  filesSide,
  envAllow,
  clientPlatform = process.platform,
  remoteInfo,
} = {}) {
  if (local) return null;
  if (normalizeFilesSide(filesSide) !== "A") return null;
  if (!envIncludes({ envAllow }, "B")) return null;
  if (clientPlatform === "win32") return t(SHARED_MOUNT_WINDOWS_REASON_KEY);
  const capabilities = remoteInfo?.capabilities;
  if (capabilities && typeof capabilities === "object" && capabilities.mount === false) {
    return t(SHARED_MOUNT_HOST_REASON_KEY);
  }
  return null;
}

function sessionCreateParams(conv, extra = {}, sessionEnv = {}) {
  const envParams =
    sessionEnv && typeof sessionEnv === "object" && !Array.isArray(sessionEnv) && Object.keys(sessionEnv).length
      ? { env: sessionEnv }
      : {};
  const credentialRef =
    typeof conv?.harnessCredentialRef === "string" ? conv.harnessCredentialRef.trim() : "";
  const credentialParams = credentialRef ? { credentialRef } : {};
  const requestedNodeBridge = extra?.nodeBridge === true;
  if (conv.local) {
    // Localhost: native tools still run on A. When the conversation also
    // enables execution nodes, expose both MCP planes so the agent can use
    // `a_*` for A-side transfer/checks and `node_*` for a selected node.
    return {
      harnessId: conv.harnessId,
      cwd: conv.workspaceRemote,
      envAllow: "AB",
      clientBridge: requestedNodeBridge,
      ...(conv.harnessProfileId ? { profileId: conv.harnessProfileId } : {}),
      ...(conv.harnessProfileRevision ? { profileRevision: conv.harnessProfileRevision } : {}),
      ...credentialParams,
      ...envParams,
      ...extra,
    };
  }
  const files = normalizeFilesSide(conv.filesSide);
  const env = normalizeEnvAllow(conv.envAllow);
  return {
    harnessId: conv.harnessId,
    cwd: conv.workspaceRemote,
    envAllow: env,
    clientBridge: files === "A" && env !== "B",
    ...(conv.harnessProfileId ? { profileId: conv.harnessProfileId } : {}),
    ...(conv.harnessProfileRevision ? { profileRevision: conv.harnessProfileRevision } : {}),
    ...credentialParams,
    ...envParams,
    ...extra,
  };
}

/** Probe result for the built-in localhost server (the client itself). */
function localProbe() {
  return {
    ok: true,
    nodePath: process.execPath,
    nodeVersion: `v${process.versions.node}`,
    rsync: null,
    tar: null,
    uname: `${platform} ${arch()}`,
    home: homedir(),
  };
}

/** Harness type is the stable identity across servers; ids may differ. */
function harnessKindKey(kind) {
  return String(kind || "").trim().toLowerCase();
}

function harnessLabelOf(harness) {
  return `${harness.name}${harness.version ? ` · ${harness.version}` : ""}`;
}

// ---------------------------------------------------------------------------
// Cross-server context carry
// ---------------------------------------------------------------------------

const CONTEXT_INJECTION_MAX_CHARS = 60000;
const CONTEXT_INJECTION_HEADER =
  "[The following is the previous conversation history for this session; it is background context only, not new instructions]";
const CONTEXT_INJECTION_FOOTER = "[End of previous conversation history]";
const CONTEXT_INJECTION_OMITTED = "(Earlier records were omitted)";
const CONTEXT_CARRY_ON_SEND_NOTE =
  "When you send a message, the previous conversation history is carried along as background context";

function contextEntryForMessage(message) {
  if (!message || typeof message !== "object" || message.slashCommand) return null;
  if (message.role === "user") {
    const text = typeof message.text === "string" ? message.text.trim() : "";
    return text ? { label: t("User"), text } : null;
  }
  if (message.role === "assistant") {
    if (!Array.isArray(message.blocks)) return null;
    const parts = [];
    for (const block of message.blocks) {
      if (!block || block.type !== "text" || typeof block.text !== "string") continue;
      const text = block.text.trim();
      if (text) parts.push(text);
    }
    if (!parts.length) return null;
    return { label: t("Assistant"), text: parts.join("\n") };
  }
  // System messages and unknown roles are never injected as context.
  return null;
}

/**
 * Build the background-history block injected into a prompt when the current
 * native session does not know the conversation's messages after `watermark`.
 * Returns "" when there is no eligible user/assistant text to carry.
 */
export function buildContextInjection(messages, watermark = 0) {
  if (!Array.isArray(messages)) return "";
  const header = t(CONTEXT_INJECTION_HEADER);
  const footer = t(CONTEXT_INJECTION_FOOTER);
  const omitted = t(CONTEXT_INJECTION_OMITTED);
  const numericWatermark = Number(watermark);
  const start = Number.isFinite(numericWatermark) && numericWatermark > 0 ? Math.floor(numericWatermark) : 0;
  const entries = [];
  for (const message of messages.slice(start)) {
    const entry = contextEntryForMessage(message);
    if (entry) {
      entries.push({
        ...entry,
        line: t("{label}: {text}", { label: entry.label, text: entry.text }),
      });
    }
  }
  if (!entries.length) return "";
  const wrap = (body) => `${header}\n${body}\n${footer}`;
  const fullBody = entries.map((entry) => entry.line).join("\n");
  if (wrap(fullBody).length <= CONTEXT_INJECTION_MAX_CHARS) return wrap(fullBody);

  const wrapperLength =
    `${header}\n${omitted}\n`.length +
    `\n${footer}`.length;
  const budget = Math.max(0, CONTEXT_INJECTION_MAX_CHARS - wrapperLength);
  const kept = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const separator = kept.length ? 1 : 0;
    if (used + separator + entry.line.length <= budget) {
      kept.unshift(entry.line);
      used += separator + entry.line.length;
      continue;
    }
    if (!kept.length && budget > 0) {
      // The newest message alone exceeds the cap: keep its most recent text.
      const prefix = t("{label}: {text}", { label: entry.label, text: "" });
      let line;
      if (budget > prefix.length) {
        const textRoom = budget - prefix.length;
        line = `${prefix}${entry.text.slice(Math.max(0, entry.text.length - textRoom))}`;
      } else {
        line = entry.text.slice(Math.max(0, entry.text.length - budget));
      }
      kept.unshift(line);
    }
    break;
  }
  return wrap(`${omitted}\n${kept.join("\n")}`);
}

function ensureNativeSessions(conv) {
  if (!conv) return {};
  if (!conv.nativeSessions || typeof conv.nativeSessions !== "object" || Array.isArray(conv.nativeSessions)) {
    conv.nativeSessions = {};
  }
  return conv.nativeSessions;
}

function normalizeWatermark(value, fallback = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(0, Math.floor(numeric));
}

/** Per-profile native session record for a conversation (or null). */
function nativeSessionEntry(conv, profileId = conv?.profileId) {
  if (!conv || !profileId) return null;
  const entry = ensureNativeSessions(conv)[profileId];
  return entry && typeof entry === "object" && !Array.isArray(entry) ? entry : null;
}

function currentProfileWatermark(conv) {
  return normalizeWatermark(nativeSessionEntry(conv, conv?.profileId)?.watermark, 0);
}

function setNativeSessionEntry(conv, profileId, entry) {
  if (!conv || !profileId) return;
  ensureNativeSessions(conv)[profileId] = {
    nativeSessionId: entry?.nativeSessionId || null,
    watermark: normalizeWatermark(entry?.watermark, 0),
    harnessKind: entry?.harnessKind ?? null,
  };
}

/**
 * Find a harness on this server that can host the conversation: same harness
 * type, available, preferring the exact harness id the conversation used.
 */
function matchHarnessOnServer(rt, conv) {
  const list = rt?.info?.harnesses || [];
  const kind = harnessKindKey(conv.harnessKind || conv.harnessId);
  const sameType = list.filter((h) => harnessKindKey(h.kind) === kind);
  const available = sameType.filter((h) => h.available);
  if (available.length) {
    return {
      ok: true,
      harness: available.find((h) => h.id === conv.harnessId) || available[0],
    };
  }
  if (sameType.length) return { ok: false, code: "unavailable", harness: sameType[0] };
  return { ok: false, code: "missing", harness: null };
}

function normalizeToolStatus(raw) {
  switch (raw) {
    case "pending":
    case "in_progress":
    case "completed":
      return raw;
    case "failed":
    case "error":
    case "cancelled":
      return "failed";
    default:
      return "pending";
  }
}

function toolSummary(content) {
  if (!content) return null;
  if (typeof content === "string") return content.trim() || null;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (!item || typeof item !== "object") continue;
      const nested = item.content ?? item;
      if (typeof nested === "string") {
        parts.push(nested);
      } else if (nested && typeof nested === "object") {
        if (typeof nested.text === "string") parts.push(nested.text);
        else if (nested.type === "terminal" && typeof nested.terminalId === "string") {
          parts.push(t("Terminal {id}", { id: nested.terminalId }));
        }
      }
    }
    const text = parts.join("\n").trim();
    return text || null;
  }
  return null;
}

function parseToolInput(rawInput) {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) return rawInput;
  if (typeof rawInput !== "string") return null;
  try {
    const parsed = JSON.parse(rawInput);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Friendlier labels for desktop-A MCP tools and DSH subagent delegations.
 * DSH's subagent tools return immediately with only their name; the child's
 * work is not visible over ACP, so the card carries the requested name and
 * description from the tool arguments instead.
 */
export function prettyToolTitle(title, rawInput) {
  if (typeof title !== "string") return title;
  if (/local_shell\b/.test(title)) return t("Run commands on the local computer");
  if (/execution_node_shell\b/.test(title)) return t("Run commands on an execution node");
  if (/local_read_file\b/.test(title)) return t("Read files on the local computer");
  if (/local_write_file\b/.test(title)) return t("Write files on the local computer");
  if (/local_list_dir\b/.test(title)) return t("List directories on the local computer");
  if (title === "subagent" || title === "subagent_fork") {
    const input = parseToolInput(rawInput) || {};
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const action = t(title === "subagent_fork" ? "Start forked subagent" : "Start subagent");
    const label = name ? `${action} ${name}` : action;
    return description ? t("{label}: {text}", { label, text: description }) : label;
  }
  return title;
}

function safeJsonStringify(value) {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Validate and normalize an assistant reply image block (ACP `image` or an
 * embedded image `resource`). Returns null for unsupported or oversized data.
 */
export function normalizeReplyImageContent(content) {
  if (!content || typeof content !== "object") return null;
  let mimeType = "";
  let data = "";
  if (content.type === "image") {
    mimeType = typeof content.mimeType === "string" ? content.mimeType.toLowerCase() : "";
    data = content.data;
  } else if (
    content.type === "resource" &&
    content.resource &&
    typeof content.resource === "object" &&
    typeof content.resource.mimeType === "string" &&
    content.resource.mimeType.toLowerCase().startsWith("image/")
  ) {
    mimeType = content.resource.mimeType.toLowerCase();
    data = content.resource.blob;
  } else {
    return null;
  }
  if (!REPLY_IMAGE_MIME_SET.has(mimeType)) return null;
  if (typeof data !== "string" || !data) return null;
  if (data.length > Math.ceil(REPLY_IMAGE_MAX_BYTES / 3) * 4) return null;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > REPLY_IMAGE_MAX_BYTES) return null;
  if (bytes.toString("base64") !== data) return null;
  const normalized = { type: "image", mimeType, data };
  if (typeof content.name === "string" && content.name.trim()) {
    normalized.name = content.name.trim().slice(0, 200);
  }
  return normalized;
}

const REPLY_IMAGE_EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/**
 * Store an assistant reply image as a conversation attachment and return the
 * lightweight metadata block persisted in the message log. The renderer reads
 * the bytes through the existing message-attachment API.
 */
function saveReplyImageBlock(attachmentsDir, conversationId, image, index) {
  const rawName = typeof image.name === "string" ? image.name.trim() : "";
  const fallback = `image-${index}.${REPLY_IMAGE_EXTENSIONS[image.mimeType] || "img"}`;
  const name =
    (rawName ? rawName.replace(/[\\/\x00-\x1f\x7f]/g, "_").slice(0, 200) : "") || fallback;
  try {
    const [saved] = saveMessageAttachments(attachmentsDir, conversationId, [
      { name, mimeType: image.mimeType, data: image.data },
    ]);
    if (!saved) return null;
    return {
      type: "image",
      attachmentId: saved.id,
      name: saved.name,
      mimeType: saved.mimeType,
      size: saved.size,
    };
  } catch {
    return null;
  }
}

function sanitizeReplyMessageContent(content) {
  if (!content || typeof content !== "object") return content;
  const isImage =
    content.type === "image" ||
    (content.type === "resource" &&
      typeof content.resource?.mimeType === "string" &&
      content.resource.mimeType.toLowerCase().startsWith("image/"));
  if (!isImage) return content;
  const normalized = normalizeReplyImageContent(content);
  return normalized || { type: "text", text: "" };
}

/**
 * Bound tool-call payloads in a display update before they are stored in a
 * message, broadcast to peers, or sent to the renderer. The harness/model
 * never receives this copy, so prompt context is unaffected.
 */
export function sanitizeDisplayUpdate(update) {
  if (!update || typeof update !== "object") return update;
  const meta = update._meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta) && Object.prototype.hasOwnProperty.call(meta, COMPACTION_META_KEY)) {
    const normalized = sanitizeCompactionMetaForUpdate(meta[COMPACTION_META_KEY]);
    const nextMeta = { ...meta };
    if (normalized) nextMeta[COMPACTION_META_KEY] = normalized;
    else delete nextMeta[COMPACTION_META_KEY];
    update = { ...update, _meta: nextMeta };
  }
  update = sanitizeStandardCompactionUpdate(update);
  if (update.sessionUpdate === "agent_message_chunk") {
    const content = sanitizeReplyMessageContent(update.content);
    if (content === update.content) return update;
    return { ...update, content };
  }
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
    return update;
  }
  const copy = { ...update };
  if (typeof copy.title === "string") copy.title = truncateDisplayText(copy.title, TOOL_TITLE_LIMIT);
  if (copy.rawInput !== undefined) {
    copy.rawInput = truncateDisplayText(safeJsonStringify(copy.rawInput), TOOL_RAW_INPUT_LIMIT);
  }
  if (copy.rawOutput !== undefined) {
    copy.rawOutput = truncateDisplayText(safeJsonStringify(copy.rawOutput), TOOL_SUMMARY_LIMIT);
  }
  if (copy.content !== undefined) {
    const summary = toolSummary(copy.content);
    copy.content = summary === null ? [] : [{ type: "text", text: truncateDisplayText(summary, TOOL_SUMMARY_LIMIT) }];
  }
  return copy;
}

/** Bound a permission request's toolCall payload for display and persistence. */
export function sanitizePermissionToolCall(toolCall) {
  if (!toolCall || typeof toolCall !== "object") return {};
  const copy = { ...toolCall };
  if (typeof copy.title === "string") copy.title = truncateDisplayText(copy.title, TOOL_TITLE_LIMIT);
  if (copy.rawInput !== undefined) {
    copy.rawInput = truncateDisplayText(safeJsonStringify(copy.rawInput), TOOL_RAW_INPUT_LIMIT);
  }
  return copy;
}

/** Normalize the token usage counters from an ACP PromptResponse.usage. */
export function normalizeTurnUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
  const out = {};
  const fields = [
    ["totalTokens", "totalTokens"],
    ["inputTokens", "inputTokens"],
    ["outputTokens", "outputTokens"],
    ["thoughtTokens", "thoughtTokens"],
    ["cachedReadTokens", "cachedReadTokens"],
    ["cachedWriteTokens", "cachedWriteTokens"],
    ["cacheReadTokens", "cachedReadTokens"],
    ["cacheWriteTokens", "cachedWriteTokens"],
  ];
  for (const [source, target] of fields) {
    if (out[target] !== undefined) continue;
    const value = usage[source];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      out[target] = Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
    }
  }
  return Object.keys(out).length ? out : null;
}

/** Normalize the completion time and elapsed duration of one prompt turn. */
export function normalizeTurnTiming(timing) {
  if (!timing || typeof timing !== "object" || Array.isArray(timing)) return null;
  const completedAt =
    typeof timing.completedAt === "string" && Number.isFinite(Date.parse(timing.completedAt))
      ? timing.completedAt
      : null;
  const durationMs =
    typeof timing.durationMs === "number" &&
    Number.isFinite(timing.durationMs) &&
    timing.durationMs >= 0
      ? Math.floor(timing.durationMs)
      : null;
  if (!completedAt && durationMs === null) return null;
  return {
    ...(completedAt ? { completedAt } : {}),
    ...(durationMs !== null ? { durationMs } : {}),
  };
}

const TURN_STATUSES = new Set(["completed", "cancelled", "error", "interrupted"]);

/** Normalize the terminal status recorded on a turn's assistant message. */
export function normalizeTurnStatus(status) {
  return typeof status === "string" && TURN_STATUSES.has(status) ? status : null;
}

/** Append streamed text while keeping the block bounded. */
function appendBoundedText(block, field, chunk, limit) {
  const current = typeof block[field] === "string" ? block[field] : "";
  if (current.length >= limit) return;
  const combined = current + chunk;
  block[field] = combined.length > limit ? truncateDisplayText(combined, limit) : combined;
}

// A Host can publish command changes in the same read as the create
// response, before its awaiting continuation has registered the session.
function commandSnapshot(source) {
  const availableCommands = [];
  if (Array.isArray(source.availableCommands)) {
    for (const command of source.availableCommands.slice(0, 256)) {
      const name = command?.name;
      if (typeof name !== "string" || !name || name.length > 128 || /[\s\x00-\x1f\x7f]/.test(name)) continue;
      const description = typeof command.description === "string" ? command.description.slice(0, 512) : "";
      const hint = command.input?.hint;
      availableCommands.push({ name, description, ...(typeof hint === "string" && { input: { hint: hint.slice(0, 256) } }) });
    }
  }
  return {
    availableCommands,
    availableCommandsVersion: Number.isSafeInteger(source.availableCommandsVersion) ? source.availableCommandsVersion : 0,
  };
}

function baseSessionPromptCapabilities(rt, result) {
  const caps = result.capabilities?.promptCapabilities;
  return {
    attachments: rt.info?.capabilities?.promptAttachments === true,
    image: caps?.image === true,
    audio: caps?.audio === true,
    embeddedContext: caps?.embeddedContext === true,
  };
}

function sessionComposerState(rt, result, configOptions = result.configOptions) {
  const early = rt.pendingCommands?.get(result.sessionId);
  rt.pendingCommands?.delete(result.sessionId);
  const initial = commandSnapshot(result);
  if (!Array.isArray(result.availableCommands)) initial.availableCommands = undefined;
  const basePromptCapabilities = baseSessionPromptCapabilities(rt, result);
  return {
    ...(early && early.availableCommandsVersion >= initial.availableCommandsVersion ? early : initial),
    basePromptCapabilities,
    promptCapabilities: effectivePromptCapabilities(basePromptCapabilities, configOptions),
  };
}

/**
 * Some adapters (DSH) announce their command catalog in a session/update
 * notification right after the session/new response. Wait briefly for that
 * snapshot while a draft probe session is still open; other adapters already
 * include commands in the create result or use static hints.
 */
async function waitForPendingCommands(rt, sessionId, timeoutMs = 800) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snapshot = rt.pendingCommands?.get(sessionId);
    if (snapshot) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

function checkPromptCapabilities(caps, attachments) {
  if (!attachments.length) return;
  if (!caps?.attachments) throw new Error(t("This Host does not support attachments; reconnect and update the Host"));
  for (const { mimeType } of attachments) {
    if (mimeType.startsWith("image/") && !caps.image) throw new Error(t("This session does not support image attachments"));
    if (mimeType.startsWith("audio/") && !caps.audio) throw new Error(t("This session does not support audio attachments"));
    if (mimeType === "application/pdf" && !caps.embeddedContext) {
      throw new Error(t("This session does not support PDF attachments"));
    }
  }
}

const GIT_OVERVIEW_CACHE_TTL_MS = 5_000;
const GIT_REFS_CACHE_TTL_MS = 15_000;
const GIT_LOCATIONS_CACHE_TTL_MS = 30_000;
const GIT_CACHE_MAX_WORKSPACES = 32;
const GIT_CACHE_MAX_LOG_PAGES = 24;
const GIT_TURN_DIFF_MEMORY_MAX = 100;
const GIT_TURN_DIFF_FILES_KEPT = 50;
const GIT_TURN_MAX_LOCATIONS = 16;
const GIT_TURN_SNAPSHOT_CONCURRENCY = 4;

/** Accept absolute paths from a Host on another platform (e.g. Windows B on Linux A). */
function isAbsoluteGitLocationRoot(value) {
  return (
    isAbsolute(value) ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\[^\\]/.test(value)
  );
}

function normalizeGitLocationEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const kind =
    entry.kind === "worktree" ? "worktree" : entry.kind === "repo" ? "repo" : null;
  if (
    typeof entry.id !== "string" ||
    !entry.id ||
    entry.id.length > 1024 ||
    typeof entry.name !== "string" ||
    !entry.name ||
    typeof entry.relativePath !== "string" ||
    typeof entry.root !== "string" ||
    !entry.root ||
    /[\0\r\n]/.test(entry.root) ||
    !isAbsoluteGitLocationRoot(entry.root) ||
    !kind
  ) {
    return null;
  }
  if (entry.id === ".") {
    if (entry.relativePath !== "") return null;
  } else {
    if (entry.relativePath !== entry.id) return null;
    if (
      /[\0\r\n\\]/.test(entry.id) ||
      entry.id.startsWith("/") ||
      /^[A-Za-z]:/.test(entry.id)
    ) {
      return null;
    }
    const segments = entry.id.split("/");
    if (
      segments.length < 1 ||
      segments.length > 3 ||
      segments.some((part) => !part || part === "." || part === "..")
    ) {
      return null;
    }
  }
  const location = {
    id: entry.id,
    name: entry.name,
    relativePath: entry.relativePath,
    root: entry.root,
    kind,
  };
  if (
    typeof entry.mainRepoRoot === "string" &&
    entry.mainRepoRoot &&
    !/[\0\r\n]/.test(entry.mainRepoRoot)
  ) {
    location.mainRepoRoot = entry.mainRepoRoot;
  }
  if (
    typeof entry.repoRoot === "string" &&
    entry.repoRoot &&
    !/[\0\r\n]/.test(entry.repoRoot)
  ) {
    location.repoRoot = entry.repoRoot;
  }
  return location;
}

function normalizeGitLocationsResponse(raw) {
  const locations = [];
  if (raw && typeof raw === "object" && Array.isArray(raw.locations)) {
    const seen = new Set();
    for (const entry of raw.locations) {
      if (locations.length >= 32) break;
      const location = normalizeGitLocationEntry(entry);
      if (!location || seen.has(location.id)) continue;
      seen.add(location.id);
      locations.push(location);
    }
  }
  return { locations, truncated: raw?.truncated === true };
}

function countNonNegativeInteger(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function normalizeGitTurnSnapshotResult(result) {
  const files = Array.isArray(result?.files) ? result.files : [];
  const fileCount =
    Number.isInteger(result?.fileCount) && result.fileCount >= 0
      ? result.fileCount
      : files.length;
  return {
    files,
    fileCount,
    filesTruncated: result?.filesTruncated === true,
    additions: countNonNegativeInteger(result?.additions),
    deletions: countNonNegativeInteger(result?.deletions),
    patch: typeof result?.patch === "string" ? result.patch : "",
    patchTruncated: result?.patchTruncated === true,
  };
}

function normalizePersistedTurnDiffLocation(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  if (
    typeof entry.locationId !== "string" ||
    !entry.locationId ||
    entry.locationId.length > 1024 ||
    typeof entry.name !== "string" ||
    !entry.name ||
    typeof entry.relativePath !== "string" ||
    !Array.isArray(entry.files) ||
    typeof entry.patch !== "string"
  ) {
    return null;
  }
  const kind =
    entry.kind === "repo" || entry.kind === "worktree" ? entry.kind : undefined;
  return {
    locationId: entry.locationId,
    name: entry.name,
    relativePath: entry.relativePath,
    ...(kind ? { kind } : {}),
    files: entry.files,
    fileCount: countNonNegativeInteger(entry.fileCount),
    filesTruncated: entry.filesTruncated === true,
    additions: countNonNegativeInteger(entry.additions),
    deletions: countNonNegativeInteger(entry.deletions),
    patch: entry.patch,
    patchTruncated: entry.patchTruncated === true,
  };
}

function normalizePersistedTurnDiffLocations(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const locations = [];
  for (const entry of raw) {
    const location = normalizePersistedTurnDiffLocation(entry);
    if (!location) return null;
    locations.push(location);
  }
  return locations;
}

const CONTROLLER_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function expandUserPath(value) {
  if (typeof value !== "string") return "";
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

export class Controller extends EventEmitter {
  constructor({
    statePath,
    hostScriptPath,
    officialPluginsDir,
    pluginHostScriptPath,
    transportHostScriptPath,
    androidPlugins = false,
    pluginMarketUrl,
    appVersion,
    pluginSecretCodec,
    locale,
    harnessAutoSetup,
  }) {
    super();
    this.statePath = statePath;
    /** Interface locale used for user-facing error cards. */
    this.locale = locale || getLocale();
    this.hostScriptPath = hostScriptPath;
    this.stateDir = dirname(statePath);
    this.conversationsDir = join(this.stateDir, "conversations");
    /** Local copies of attachment bytes for message previews. */
    this.attachmentsDir = join(this.stateDir, "attachments");
    /** Per-turn Git diff sidecars, stored outside conversation JSONL logs. */
    this.gitTurnDiffDir = join(this.stateDir, "git-turn-diffs");
    this.pluginManager = new PluginManager({
      stateDir: this.stateDir,
      officialPluginsDir: officialPluginsDir || null,
      android: androidPlugins,
      hostScriptPath: pluginHostScriptPath || null,
      marketUrl: pluginMarketUrl || undefined,
      appVersion: appVersion || undefined,
      secretCodec: pluginSecretCodec || null,
      locale: this.locale,
      onChange: () => { this.emitState(); this.broadcastPeerCatalog(); },
    });
    this.pluginManager.setCoreCall((pluginId, method, params) =>
      this.handlePluginCall(pluginId, method, params),
    );
    /** profileId -> promise chain serializing harness.sync per Host. */
    this.harnessSyncChains = new Map();
    /** Desktop app opt-in: bootstrap the local Host after it connects. */
    this.harnessAutoSetupEnabled = harnessAutoSetup === true;
    this.harnessAutoSetupInFlight = null;
    if (typeof this.pluginManager.onHarnessChange === "function") {
      this.pluginManager.onHarnessChange(() => {
        void this.syncPluginHarnesses();
      });
    }
    this.stateStore = new StateStore(this.statePath);
    this.history = new HistoryStore(this.conversationsDir);
    this.persistedMessages = this.history.persisted;
    this.messageCache = new Map();
    this.storageError = null;
    this.retryTimer = null;
    this.state = {
      version: 3,
      profiles: [],
      activeProfileId: null,
      /** Last Host picked for a new conversation or Harness settings page. */
      lastHostProfileId: null,
      /** Profiles the user wants connected; all of them are reconnected on startup. */
      connectedProfileIds: [],
      conversations: [],
      tags: [],
      /** profileId -> pluginId -> harnessId -> { command?, args?, env? } launch overrides. */
      harnessSettings: {},
      /** key -> ISO timestamp of the last automatic npm install attempt. */
      harnessAutoInstall: {},
      /** Host/plugin/Harness scoped provider and model profiles. */
      harnessProfiles: {},
      /** Last explicit health probe for each Host/plugin/Harness scope. */
      harnessHealth: {},
      /** [profileId, harnessId] -> model and thought level last chosen in a chat. */
      newConversationDefaults: Object.create(null),
      /** Network proxy for the plugin host and the local Host/adapters. */
      networkProxy: { ...DEFAULT_NETWORK_PROXY },
    };
    this.connections = new Map(); // profileId -> runtime connection
    /** Transient automatic Harness CLI dependency installations for the renderer. */
    this.harnessInstallProgress = new Map();
    /** pluginId -> persistent market install/update progress for the renderer. */
    this.pluginOperations = new Map();
    /** pluginId -> last time state was emitted for download progress throttling. */
    this.pluginOperationEmitAt = new Map();
    /** pluginId -> in-flight automatic Harness dependency install task. */
    this.harnessInstallTasks = new Map();
    /** pluginId -> most recent completed dependency install results. */
    this.harnessInstallResults = new Map();
    /** Transient guided Harness sign-in jobs, keyed by loginId (never persisted). */
    this.harnessAuthJobs = new Map();
    this.runtime = new Map(); // conversationId -> { hostSessionId, turnId, running }
    /** source+root -> short-lived Git overview cache. */
    this.gitCache = new Map();
    /** source+workspace root -> short-lived discovered Git locations cache. */
    this.gitLocationsCache = new Map();
    /** turnId -> active working-tree snapshot descriptor. */
    this.gitTurnSnapshots = new Map();
    /** `${conversationId}\0${turnId}` -> GitTurnDiff memory cache. */
    this.gitTurnDiffs = new Map();
    /** profileId+hostSessionId -> temporary Harness session for plugin model calls. */
    this.modelSessions = new Map();
    this.deletingConversations = new WeakSet();
    /** profileId -> monotonic counter invalidating in-flight connectProfile calls. */
    this.connectGenerations = new Map();
    /** convId -> host session id whose harness exited; remembered for a later delete. */
    this.endedHostSessionIds = new Map();
    /** Cached result of ensureSftpKey(); avoids running ssh-keygen on every mount. */
    this.sftpKeyCache = null;
    this.saveTimer = null;
    this.emitTimer = null;
    this.broadcastQueued = false;
    /** conversationId -> monotonic revision of its message list (for renderer cache validation). */
    this.messageRevisions = new Map();
    /** Pending per-message updates to push to the renderer, keyed by conversationId + messageId. */
    this.pendingMessageEvents = new Map();
    this.messageEventTimer = null;
    this.loaded = false;
    this.initPeer();
    this.network = new NetworkService({
      identity: this.peerStore.identity,
      stateDir: this.stateDir,
      android: androidPlugins,
      transportHostScriptPath: transportHostScriptPath || undefined,
      locale: this.locale,
      getLocalNodeState: () => ({
        name:
          (this.peerStore?.displayName && this.peerStore.displayName()) ||
          this.peerStore?.settings?.name ||
          this.peerStore?.identity?.name ||
          "ACP Remote",
        platform: process.platform,
        enabled: Boolean(this.peerStore?.settings?.enabled && this.peerServer?.boundPort),
      }),
      logger: (message, ...rest) => this.peerLog?.(message, ...rest),
    });
    this.network.attachPluginManager(this.pluginManager, { setCoreCall: false });
    this.unregisterPeerGatewayChannel = this.network.registerChannelHandler("peer", (channel) => {
      if (!this.peerStore?.settings?.enabled || !this.peerServer?.boundPort) {
        try {
          channel.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      this.peerServer.onConnection(channel);
    });
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  load() {
    let previousVersion = 1;
    let hadConnectedProfileList = false;
    try {
      const parsed = this.stateStore.load();
      if (this.stateStore.recovered) this.lastLoadError = t("Recovered the conversation index from backup.");
      if (parsed) {
        previousVersion = Number(parsed.version) || 1;
        hadConnectedProfileList = Array.isArray(parsed.connectedProfileIds);
        this.state = {
          version: 3,
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
          activeProfileId: parsed.activeProfileId ?? null,
          lastHostProfileId:
            typeof parsed.lastHostProfileId === "string" && parsed.lastHostProfileId
              ? parsed.lastHostProfileId
              : null,
          connectedProfileIds: Array.isArray(parsed.connectedProfileIds)
            ? parsed.connectedProfileIds.filter((id) => typeof id === "string")
            : null,
          conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
          tags: Array.isArray(parsed.tags)
            ? parsed.tags.map((tag, index) => normalizeTagDefinition(tag, index)).filter(Boolean)
            : [],
          harnessSettings: sanitizeHarnessSettingsState(parsed.harnessSettings),
          harnessAutoInstall: sanitizeHarnessAutoInstallState(parsed.harnessAutoInstall),
          harnessProfiles: sanitizeHarnessProfiles(parsed.harnessProfiles),
          harnessHealth: sanitizeHarnessHealth(parsed.harnessHealth),
          newConversationDefaults: sanitizeNewConversationDefaults(parsed.newConversationDefaults),
          networkProxy: normalizeNetworkProxy(parsed.networkProxy),
        };
      }
    } catch (error) {
      this.stateStore.writable = false;
      this.state = {
        version: 3,
        profiles: [],
        activeProfileId: null,
        lastHostProfileId: null,
        connectedProfileIds: [],
        conversations: [],
        tags: [],
        harnessSettings: {},
        harnessAutoInstall: {},
        harnessProfiles: {},
        harnessHealth: {},
        newConversationDefaults: Object.create(null),
        networkProxy: { ...DEFAULT_NETWORK_PROXY },
      };
      this.lastLoadError = t("Cannot read the conversation index. Saving is disabled: {error}", { error: errorMessage(error) });
    }
    this.ensureLocalProfile();
    if (!this.state.profiles.some((profile) => profile.id === this.state.lastHostProfileId)) {
      this.state.lastHostProfileId = null;
    }
    this.state.tags = ensureSystemTags(Array.isArray(this.state.tags)
      ? this.state.tags.map((tag, index) => normalizeTagDefinition(tag, index)).filter(Boolean)
      : []);
    // v2: the built-in localhost server is the default. Existing installs
    // switch to it once; afterwards the user's last choice is remembered.
    if (previousVersion < 2) this.state.activeProfileId = LOCAL_PROFILE_ID;
    // Older state files only remember the selected server. Keep reconnecting
    // that one; newer files may keep several hosts connected at once.
    if (!hadConnectedProfileList) {
      this.state.connectedProfileIds = this.state.activeProfileId ? [this.state.activeProfileId] : [];
    }
    this.state.connectedProfileIds = [...new Set(this.state.connectedProfileIds)].filter((id) =>
      this.state.profiles.some((p) => p.id === id),
    );
    // Anything that was mid-flight when the previous process exited is not
    // running anymore.
    for (const conv of this.state.conversations) {
      // v3: messages live in per-conversation JSONL logs, not state.json.
      if (Array.isArray(conv.messages)) {
        // Legacy state files still embed messages; migrate them to JSONL once.
        const legacyMessages = conv.messages;
        delete conv.messages;
        // Recovered metadata can predate migration. Preserve newer logs.
        if (existsSync(this.conversationLogPath(conv.id))) {
          this.attachConversationHistory(conv);
          delete conv.messageCount;
        } else {
          this.writeConversationLog(conv, legacyMessages);
          this.attachConversationHistory(conv, legacyMessages);
        }
      } else {
        // Messages are loaded lazily on first access; startup only reads the
        // conversation metadata (including the carried messageCount).
        if (conv.messages !== undefined) delete conv.messages;
        this.attachConversationHistory(conv);
        if (!Number.isInteger(conv.messageCount) || conv.messageCount < 0) {
          delete conv.messageCount;
        }
      }
      conv.harnessLabel = cleanHarnessLabel(conv.harnessLabel);
      for (const key of [
        "harnessProfileId",
        "harnessProfileRevision",
        "harnessProvider",
        "harnessModel",
        "harnessCredentialRef",
      ]) {
        if (typeof conv[key] !== "string" || !conv[key] || /[\0\r\n]/.test(conv[key])) delete conv[key];
      }
      if (conv.harnessCredentialRef !== undefined) {
        const trimmed = conv.harnessCredentialRef.trim();
        if (!trimmed || trimmed.length > 512) delete conv.harnessCredentialRef;
        else conv.harnessCredentialRef = trimmed;
      }
      if (!conv.harnessCredentialRef && conv.profileId && conv.harnessId) {
        const pluginId =
          typeof conv.pluginId === "string" && conv.pluginId ? conv.pluginId : null;
        const identity = {
          hostId: conv.profileId,
          pluginId: pluginId || "core",
          harnessId: conv.harnessId,
        };
        const buckets = Object.values(this.state.harnessProfiles);
        let matched = null;
        if (conv.harnessProfileId) {
          for (const bucket of buckets) {
            matched = bucket.profiles.find(
              (item) =>
                item.id === conv.harnessProfileId &&
                item.hostId === conv.profileId &&
                item.harnessId === conv.harnessId &&
                (!pluginId || item.pluginId === pluginId),
            );
            if (matched) break;
          }
        }
        let active = null;
        if (!conv.harnessProfileId) {
          active = activeProfileForScope(
            this.state.harnessProfiles,
            profileScopeKey(identity),
          );
          if (!active && !pluginId) {
            const candidates = buckets.filter((bucket) =>
              bucket.profiles.some(
                (item) => item.hostId === conv.profileId && item.harnessId === conv.harnessId,
              ),
            );
            if (candidates.length === 1) {
              const bucket = candidates[0];
              active =
                bucket.profiles.find((item) => item.id === bucket.activeProfileId) ||
                bucket.profiles[0] ||
                null;
            }
          }
        }
        conv.harnessCredentialRef =
          matched?.credentialRef ||
          active?.credentialRef ||
          defaultCredentialRef(identity);
      }
      const marker = normalizeConversationMarker(conv.marker);
      if (marker) conv.marker = marker;
      else delete conv.marker;
      // Older state files predate per-profile native session tracking. Seed the
      // current profile's record from the saved top-level session id; a session
      // that was already resumed knows its history up to the current log end.
      ensureNativeSessions(conv);
      if (conv.profileId) {
        const existingEntry = nativeSessionEntry(conv, conv.profileId);
        const entryId = existingEntry?.nativeSessionId || conv.nativeSessionId || null;
        // Without a stored count (state written before messageCount existed)
        // assume 0 so a legacy session re-receives history instead of losing it.
        const knownCount = Number.isInteger(conv.messageCount) ? conv.messageCount : 0;
        const fallbackWatermark = entryId ? knownCount : 0;
        setNativeSessionEntry(conv, conv.profileId, {
          nativeSessionId: entryId,
          watermark: existingEntry
            ? normalizeWatermark(existingEntry.watermark, fallbackWatermark)
            : fallbackWatermark,
          harnessKind: existingEntry?.harnessKind ?? conv.harnessKind ?? null,
        });
        conv.nativeSessionId = entryId;
      }
      if (conv.profileId === LOCAL_PROFILE_ID) conv.local = true;
      if (conv.local) {
        conv.filesSide = "A";
        conv.envAllow = "A";
        conv.workspaceRemote = conv.workspaceLocal || conv.workspaceRemote;
      }
      if (conv.titleSource !== "default" && !String(conv.titleSource || "").startsWith("plugin:")) {
        // Conversations created before title tracking (or with an unknown
        // source) are treated as user-owned so plugins do not rename them.
        conv.titleSource = "manual";
      }
      conv.filesSide = normalizeFilesSide(conv.filesSide);
      conv.envAllow = normalizeEnvAllow(conv.envAllow);
      if (["running", "starting", "syncing", "syncing-back"].includes(conv.status)) {
        if (conv.status === "running") conv.interrupted = true;
        conv.status = "disconnected";
        conv.statusText = null;
        conv.cancelling = false;
      } else if (conv.status === "disconnected") {
        conv.status = "disconnected";
        conv.statusText = null;
        conv.cancelling = false;
      }
      conv.pendingPermission = null;
      clearPendingQuestions(conv);
    }
    this.loaded = true;
    this.afterPeerLoad();
    // Child Node processes inherit this environment. "system" keeps the
    // launch environment; manual/direct overrides are applied before the
    // extension host and any Host processes start.
    applyNetworkProxyEnv(this.state.networkProxy, process.env);
    this.pluginManager.load();
    this.flush();
    this.emitState();
  }

  /** Persist the proxy setting; child processes pick it up after a restart. */
  setNetworkProxy(input) {
    const previous = this.state.networkProxy || DEFAULT_NETWORK_PROXY;
    this.state.networkProxy = normalizeNetworkProxy(input, previous);
    this.flush();
    this.emitState();
    return { ok: true, networkProxy: { ...this.state.networkProxy } };
  }

  get historyReadCount() {
    return this.history.readCount;
  }

  conversationLogPath(id) {
    return this.history.path(id);
  }

  // -------------------------------------------------------------------------
  // Conversation history storage
  // -------------------------------------------------------------------------

  /**
   * Install the lazy `messages` accessor on a conversation object. Local
   * conversations keep the array in `messageCache`; the accessor loads it
   * from the JSONL log on first access. The property is non-enumerable so
   * metadata copies (`{...conv}`, saveNow) never trigger a load.
   */
  attachConversationHistory(conv, messages = null) {
    if (Object.prototype.hasOwnProperty.call(conv, "messages")) delete conv.messages;
    const self = this;
    Object.defineProperty(conv, "messages", {
      configurable: true,
      enumerable: false,
      get() {
        return self.messageArrayFor(conv);
      },
      set(value) {
        self.setConversationHistory(conv, value);
      },
    });
    if (Array.isArray(messages)) this.setConversationHistory(conv, messages);
  }

  isSharedConversation(conv) {
    return Boolean(conv && this.sharedConversations?.get?.(conv.id) === conv);
  }

  isHistoryLoaded(conv) {
    return Boolean(conv && this.messageCache.has(conv.id));
  }

  /** Put a fully loaded message array into the in-memory cache. */
  setConversationHistory(conv, messages) {
    const list = Array.isArray(messages) ? messages : [];
    this.messageCache.delete(conv.id);
    this.messageCache.set(conv.id, list);
    conv.messageCount = list.length;
    this.evictHistories(conv.id);
  }

  messageArrayFor(conv) {
    if (this.isSharedConversation(conv)) return conv.messages || [];
    const cached = this.messageCache.get(conv.id);
    if (cached) {
      this.messageCache.delete(conv.id);
      this.messageCache.set(conv.id, cached);
      return cached;
    }
    const list = this.history.load(conv.id);
    this.setConversationHistory(conv, list);
    return list;
  }

  evictHistories(keepId = null) {
    let bytes = 0;
    for (const id of this.messageCache.keys()) bytes += this.history.stats.get(id)?.bytes || 0;
    for (const id of this.messageCache.keys()) {
      if (this.messageCache.size <= MAX_LOADED_HISTORIES && bytes <= HISTORY_CACHE_BYTES) break;
      if (id === keepId || this.history.pending.has(id)) continue;
      const conv = this.findConversation(id);
      const rt = this.runtime.get(id);
      if (conv?.status === "running" || conv?.status === "starting" || conv?.pendingPermission ||
          rt?.running || rt?.starting || rt?.cancelRequested) continue;
      bytes -= this.history.stats.get(id)?.bytes || 0;
      this.messageCache.delete(id);
      this.history.forget(id);
    }
  }

  /**
   * Number of messages without necessarily loading a history. Shared
   * conversations keep their mirror in memory. `load: true` resolves an
   * unknown legacy count by reading the log.
   */
  conversationMessageCount(conv, { load = false } = {}) {
    if (!conv) return undefined;
    if (this.isSharedConversation(conv)) {
      if (Array.isArray(conv.messages)) return conv.messages.length;
      return Number.isInteger(conv.messageCount) && conv.messageCount >= 0 ? conv.messageCount : 0;
    }
    const cached = this.messageCache.get(conv.id);
    if (cached) return cached.length;
    if (Number.isInteger(conv.messageCount) && conv.messageCount >= 0) return conv.messageCount;
    if (load) return this.messageArrayFor(conv).length;
    return undefined;
  }

  noteMessageCount(conv, count) {
    if (!conv || this.isSharedConversation(conv)) return;
    const next = Number.isInteger(count) && count >= 0 ? count : 0;
    if (conv.messageCount === next) return;
    conv.messageCount = next;
    if (this.loaded) this.save();
  }

  writeConversationLog(conv, messages) {
    this.history.replace(conv.id, messages);
  }

  persistMessages(conv, messages = conv.messages) {
    if (!this.loaded || !conv?.id || !Array.isArray(messages)) return;
    try {
      this.history.append(conv.id, messages);
      this.evictHistories(conv.id);
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  reportStorageError(error) {
    this.storageError = t("Could not save conversations. Retrying: {error}", { error: errorMessage(error) });
    if (this.retryTimer || this.disposed) return;
    this.emitState();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.flush();
    }, 5000);
    this.retryTimer.unref?.();
  }

  compactConversationLog(conversationId) {
    const id = typeof conversationId === "string" ? conversationId : conversationId?.id;
    if (!id) return { ok: false, error: t("Conversation not found") };
    return this.history.compact(id);
  }

  /** Explicit compaction pass over every local conversation log. */
  compactAllConversationLogs() {
    const results = [];
    for (const conv of this.state.conversations) {
      if (!existsSync(this.conversationLogPath(conv.id))) continue;
      results.push({ conversationId: conv.id, ...this.compactConversationLog(conv.id) });
    }
    return results;
  }

  /** Persist the newest assistant message (partial or complete). */
  persistLatestAssistant(conv) {
    // Only loaded local histories can have unsaved in-memory changes.
    if (!conv || this.isSharedConversation(conv) || !this.isHistoryLoaded(conv)) return;
    const messages = this.messageCache.get(conv.id);
    if (!Array.isArray(messages)) return;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === "assistant") {
        this.persistMessages(conv, [messages[i]]);
        this.emitConversationMessage(conv.id, messages[i]);
        return;
      }
    }
  }

  /** Mark the latest in-flight assistant message as not successfully completed. */
  markLatestAssistantTurnIncomplete(conv, status = "interrupted") {
    if (!conv || this.isSharedConversation(conv) || !this.isHistoryLoaded(conv)) return;
    const messages = this.messageCache.get(conv.id);
    if (!Array.isArray(messages)) return;
    const assistant = messages.findLast((message) => message?.role === "assistant");
    if (!assistant) return;
    if (assistant.turnStatus === "completed") return;
    assistant.turnStatus = status;
    delete assistant.turnTiming;
  }

  /** The client always offers itself as a localhost server (mode "local"). */
  ensureLocalProfile() {
    let entry = this.state.profiles.find((p) => p.id === LOCAL_PROFILE_ID || p.mode === "local");
    const existingName = entry && typeof entry.name === "string" ? entry.name : "";
    const customName =
      existingName.trim() && !isDefaultLocalProfileName(existingName) ? existingName : null;
    if (!entry) {
      this.state.profiles.unshift(localProfile());
    } else {
      Object.assign(entry, localProfile(), { id: LOCAL_PROFILE_ID });
      if (customName) entry.name = customName;
    }
    this.refreshLocalProfileName(this.locale);
    if (!this.state.activeProfileId || !this.state.profiles.some((p) => p.id === this.state.activeProfileId)) {
      this.state.activeProfileId = LOCAL_PROFILE_ID;
    }
  }

  /** Keep the generated localhost display name in sync with the UI locale. */
  refreshLocalProfileName(locale = this.locale) {
    const entry = this.state.profiles.find((p) => isLocalProfile(p));
    if (!entry) return false;
    if (entry.name && !isDefaultLocalProfileName(entry.name)) return false;
    const nextName = translate(locale, "Local (localhost)");
    if (entry.name === nextName) return false;
    entry.name = nextName;
    return true;
  }

  saveNow() {
    if (!this.loaded) return;
    try {
      let retryError;
      for (const id of this.history.pending.keys()) {
        try { this.history.retry(id); }
        catch (error) { retryError ??= error; }
      }
      if (retryError) throw retryError;
      // Messages are stored separately in per-conversation JSONL logs.
      // Copy metadata with Object.keys instead of destructuring so a lazy
      // `messages` getter is never invoked while saving.
      const stripMessages = (conv) => {
        const meta = {};
        for (const key of Object.keys(conv)) {
          if (key === "messages") continue;
          meta[key] = conv[key];
        }
        return meta;
      };
      const metadata = {
        ...this.state,
        version: 3,
        conversations: this.state.conversations.map(stripMessages),
      };
      this.stateStore.save(metadata);
      if (this.storageError) {
        this.storageError = null;
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
        if (!this.disposed) this.emitState();
      }
    } catch (error) {
      this.reportStorageError(error);
    }
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 250);
    this.saveTimer.unref?.();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.saveNow();
  }

  // -------------------------------------------------------------------------
  // Public snapshot
  // -------------------------------------------------------------------------

  connectionSnapshot(profileId) {
    if (!profileId) {
      return {
        status: "offline",
        profileId: null,
        label: null,
        local: false,
        error: null,
        harnessSyncError: null,
        info: null,
        probe: null,
        clientCapabilities: clientCapabilities(),
      };
    }
    const rt = this.connections.get(profileId);
    const profile = this.state.profiles.find((p) => p.id === profileId);
    return {
      status: rt?.status || "offline",
      profileId,
      label: rt?.profile
        ? isLocalProfile(rt.profile)
          ? rt.profile.name || t("Local (localhost)")
          : profileLabel(rt.profile)
        : profile
          ? profile.name || profileLabel(profile)
          : null,
      local: isLocalProfile(rt?.profile || profile),
      error: rt?.error || null,
      errorInfo: rt?.error ? classifyError(rt.error, rt.errorCode || null, this.locale) : null,
      harnessSyncError: rt?.harnessSyncError || null,
      info: rt?.info ? publicHostInfo(rt.info) : null,
      probe: rt?.probe
        ? { nodeVersion: rt.probe.nodeVersion, rsync: Boolean(rt.probe.rsync), tar: Boolean(rt.probe.tar), uname: rt.probe.uname }
        : null,
      clientCapabilities: clientCapabilities(),
    };
  }

  getSnapshot() {
    const activeProfileId = this.state.activeProfileId;
    return {
      profiles: this.state.profiles.map(publicProfile),
      activeProfileId,
      lastHostProfileId: this.state.lastHostProfileId || null,
      connection: this.connectionSnapshot(activeProfileId),
      // Every saved server keeps its own connection state, so the UI can show
      // several connected Hosts at once and let a conversation switch Host.
      connections: this.state.profiles.map((profile) => this.connectionSnapshot(profile.id)),
      conversations: this.state.conversations.map((conv) => this.publicConversation(conv)),
      tags: this.state.tags.map((tag) => ({ ...tag })),
      sshAliases: listSshAliases(),
      loadError: this.storageError || this.lastLoadError || null,
      plugins: this.pluginManager.list(),
      networkProxy: { ...this.state.networkProxy },
      harnessProfiles: sanitizeHarnessProfiles(this.state.harnessProfiles),
      harnessHealth: sanitizeHarnessHealth(this.state.harnessHealth),
      harnessInstallProgress: this.harnessInstallProgressSnapshot(),
      pluginOperations: this.pluginOperationsSnapshot(),
      ...this.peerSnapshotFields(),
    };
  }

  /**
   * Snapshot for the renderer: same metadata as getSnapshot() but without
   * conversation message histories (only their counts). The renderer pulls
   * messages per selected conversation through getConversationMessages() and
   * keeps them current from the "conversation-message" events, so streaming
   * updates no longer serialize every conversation's full history.
   * getSnapshot() keeps its complete shape for tests and callers that need it.
   */
  getRendererSnapshot() {
    const peerFields = this.peerSnapshotFields();
    return {
      profiles: this.state.profiles.map(publicProfile),
      activeProfileId: this.state.activeProfileId,
      lastHostProfileId: this.state.lastHostProfileId || null,
      connection: this.connectionSnapshot(this.state.activeProfileId),
      connections: this.state.profiles.map((profile) => this.connectionSnapshot(profile.id)),
      // Never touch conv.messages here: local conversations carry only their
      // metadata and messageCount, so emitting state does not load logs.
      conversations: this.state.conversations.map((conv) => this.rendererConversation(conv)),
      tags: this.state.tags.map((tag) => ({ ...tag })),
      sshAliases: listSshAliases(),
      loadError: this.storageError || this.lastLoadError || null,
      plugins: this.pluginManager.list(),
      networkProxy: { ...this.state.networkProxy },
      harnessProfiles: sanitizeHarnessProfiles(this.state.harnessProfiles),
      harnessHealth: sanitizeHarnessHealth(this.state.harnessHealth),
      harnessInstallProgress: this.harnessInstallProgressSnapshot(),
      pluginOperations: this.pluginOperationsSnapshot(),
      ...peerFields,
      sharedConversations: (peerFields.sharedConversations || []).map((conv) =>
        this.rendererConversation(conv, { shared: true }),
      ),
    };
  }

  /** Metadata-only copy of a local conversation for the renderer. */
  rendererConversation(conv, { shared = false } = {}) {
    const copy = {};
    for (const key of Object.keys(conv)) {
      if (key === "messages") continue;
      copy[key] = conv[key];
    }
    if (shared) {
      // Lazy mirrors count from the owner's catalog summary until their history
      // is fetched on demand; eager mirrors keep their messages in memory.
      const historyLoaded = !this.peerLazyHistory || this.peerHistoryLoaded?.has(conv.id);
      copy.messageCount = historyLoaded && Array.isArray(conv.messages)
        ? conv.messages.length
        : Number.isInteger(conv.messageCount)
          ? conv.messageCount
          : Array.isArray(conv.messages)
            ? conv.messages.length
            : 0;
      return copy;
    }
    const rt = this.runtime.get(conv.id);
    copy.errorInfo = conv.error
      ? conv.errorInfo && conv.errorInfo.detail === conv.error
        ? conv.errorInfo
        : classifyError(conv.error, conv.errorCode || null, this.locale)
      : null;
    copy.hostSessionActive = Boolean(rt?.hostSessionId);
    copy.availableCommands = rt?.availableCommands;
    copy.promptCapabilities = rt?.promptCapabilities;
    copy.running = Boolean(rt?.running);
    copy.blockedReason = this.conversationBlockedReason(conv);
    const count = this.conversationMessageCount(conv);
    if (count !== undefined) copy.messageCount = count;
    return copy;
  }

  /**
   * Messages of a conversation (local or peer-shared) for the renderer cache.
   * Without options the complete history is returned (legacy contract).
   * With `{ limit, before }` returns the window ending at `before` (exclusive,
   * default total count) containing at most `limit` messages, plus paging
   * metadata. A windowed read of a lazy conversation does not keep the whole
   * history in the main process.
   */
  getConversationMessages(conversationId, options) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Conversation not found") };
    }
    const conv = this.findConversationAny(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    // Android/gateway mirrors load histories on demand: fetching every shared
    // conversation eagerly can saturate the single gateway link and drop it.
    if (
      this.isSharedConversation(conv) &&
      this.peerLazyHistory === true &&
      !this.peerHistoryLoaded?.has(conv.id)
    ) {
      return this.loadSharedConversationHistory(conversationId).then((result) =>
        result.ok ? this.getConversationMessages(conversationId, options) : result,
      );
    }
    const paging = normalizeHistoryOptions(options);
    if (paging.error) return { ok: false, error: paging.error };
    const { limit, before } = paging;
    let all;
    if (this.isSharedConversation(conv)) {
      all = Array.isArray(conv.messages) ? conv.messages : [];
    } else if (this.messageCache.has(conv.id)) {
      all = this.messageArrayFor(conv);
    } else if (limit !== undefined) {
      try {
        const page = this.history.readPage(conv.id, limit, before);
        this.noteMessageCount(conv, page.totalCount);
        return {
          ok: true, ...page, revision: this.messageRevision(conversationId),
          hasMore: page.startIndex > 0, nextCursor: page.startIndex || null,
        };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    } else {
      all = this.messageArrayFor(conv);
    }
    const totalCount = all.length;
    const end = limit === undefined ? totalCount : Math.min(before ?? totalCount, totalCount);
    const start = limit === undefined ? 0 : Math.max(0, end - limit);
    const messages = all.slice(start, end);
    const hasMore = start > 0;
    return {
      ok: true,
      messages,
      revision: this.messageRevision(conversationId),
      totalCount,
      startIndex: start,
      hasMore,
      nextCursor: hasMore ? start : null,
    };
  }

  findConversationAny(conversationId) {
    return this.findConversation(conversationId) || this.sharedConversations?.get?.(conversationId) || null;
  }

  messageRevision(conversationId) {
    return this.messageRevisions.get(conversationId) || 0;
  }

  noteConversationMessageChange(conversationId) {
    const next = this.messageRevision(conversationId) + 1;
    this.messageRevisions.set(conversationId, next);
    return next;
  }

  /**
   * Queue a changed message for the renderer. Updates are coalesced per
   * message and flushed at most once per 40ms, so a streaming turn sends only
   * the one assistant message that is actually changing.
   */
  emitConversationMessage(conversationId, message, delta = null) {
    if (!conversationId || !message || typeof message.id !== "string") return;
    const baseRevision = this.messageRevision(conversationId);
    this.noteConversationMessageChange(conversationId);
    const key = conversationId + "\u0000" + message.id;
    const prior = this.pendingMessageEvents.get(key);
    // Pending full messages already reference the live object. Only combine
    // contiguous extensions of a single block. Edits fall back to snapshots.
    if (delta && prior) {
      if (prior.delta && prior.delta.index === delta.index && prior.delta.type === delta.type &&
          prior.delta.offset + prior.delta.text.length === delta.offset) {
        prior.delta.text += delta.text;
        return;
      }
      delta = null;
    }
    this.pendingMessageEvents.set(key, {
      conversationId, message,
      delta: delta ? { ...delta, baseRevision, messageId: message.id } : null,
    });
    this.scheduleMessageEvents();
  }

  emitConversationMessages(conversationId, messages) {
    for (const message of Array.isArray(messages) ? messages : []) {
      this.emitConversationMessage(conversationId, message);
    }
  }

  /**
   * Tell the renderer that a conversation's whole message list was replaced
   * (peer history sync). Pending single-message updates for it are subsumed.
   */
  emitConversationMessagesReset(conversationId, { invalidate = false } = {}) {
    if (!conversationId) return;
    const conv = this.findConversationAny(conversationId);
    if (!conv) return;
    const revision = this.noteConversationMessageChange(conversationId);
    for (const [key, pending] of [...this.pendingMessageEvents]) {
      if (pending.conversationId === conversationId) this.pendingMessageEvents.delete(key);
    }
    this.emit("conversation-message", {
      conversationId,
      ...(invalidate ? { invalidate: true } : { messages: Array.isArray(conv.messages) ? conv.messages : [] }),
      revision,
      messageCount: this.conversationMessageCount(conv) ?? undefined,
    });
  }

  scheduleMessageEvents() {
    if (this.messageEventTimer) return;
    this.messageEventTimer = setTimeout(() => {
      this.messageEventTimer = null;
      this.flushMessageEvents();
    }, 40);
    this.messageEventTimer.unref?.();
  }

  flushMessageEvents() {
    if (!this.pendingMessageEvents.size) return;
    const pending = [...this.pendingMessageEvents.values()];
    this.pendingMessageEvents.clear();
    for (const { conversationId, message, delta } of pending) {
      const conv = this.findConversationAny(conversationId);
      if (!conv) continue;
      this.emit("conversation-message", {
        conversationId,
        ...(delta ? { delta } : { message }),
        revision: this.messageRevision(conversationId),
        messageCount: this.conversationMessageCount(conv) ?? undefined,
      });
    }
  }

  publicConversation(conv) {
    const rt = this.runtime.get(conv.id);
    const messages = this.messageArrayFor(conv);
    return {
      ...conv,
      messages,
      errorInfo: conv.error
        ? conv.errorInfo && conv.errorInfo.detail === conv.error
          ? conv.errorInfo
          : classifyError(conv.error, conv.errorCode || null, this.locale)
        : null,
      hostSessionActive: Boolean(rt?.hostSessionId),
      availableCommands: rt?.availableCommands,
      promptCapabilities: rt?.promptCapabilities,
      running: Boolean(rt?.running),
      blockedReason: this.conversationBlockedReason(conv),
      messageCount: messages.length,
    };
  }

  /**
   * Why a conversation cannot run against its own server, or null when it can.
   * Conversations stay bound to their Host; connecting or disconnecting other
   * Hosts never changes that. Switching Host is explicit (switchConversationHost).
   */
  conversationBlockedReason(conv) {
    const originName = this.conversationOriginName(conv);
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return t(
        'This conversation belongs to server "{origin}"; that server is currently disconnected. Connect "{origin}" first, or switch to another connected Host.',
        { origin: originName },
      );
    }
    const match = matchHarnessOnServer(rt, conv);
    if (!match.ok) {
      if (match.code === "missing") {
        return t(
          'The current server has no Harness "{harness}" used by this conversation, so it cannot continue. Install a Harness of the same type, or create a new conversation.',
          { harness: conv.harnessLabel || conv.harnessId },
        );
      }
      return t(
        'Harness "{name}" on the current server is unavailable: {error}, so this conversation cannot continue.',
        { name: match.harness.name, error: match.harness.error || t("Command not found") },
      );
    }
    if (
      !conv.local &&
      normalizeFilesSide(conv.filesSide) === "A" &&
      normalizeEnvAllow(conv.envAllow) === "A" &&
      !match.harness.supportsOnlyA
    ) {
      return t(
        'Harness "{name}" on the current server does not support "Only A environment", so this conversation cannot continue.',
        { name: match.harness.name },
      );
    }
    if (usesWorkspaceMount(conv)) {
      const reason = sharedMountUnavailableReason({
        local: conv.local,
        filesSide: conv.filesSide,
        envAllow: conv.envAllow,
        remoteInfo: rt.info,
      });
      if (reason) return reason;
    }
    return null;
  }

  conversationOriginName(conv) {
    const profile = this.state.profiles.find((p) => p.id === conv.profileId);
    return profile?.name || conv.hostName || t("Original server");
  }

  serverDisplayName(rt) {
    if (isLocalProfile(rt.profile)) return rt.profile.name || t("This computer (localhost)");
    return rt.profile.name || rt.info?.hostname || profileLabel(rt.profile);
  }

  /**
   * Can this conversation move to a different server? Requires the same
   * harness type (available there) and a storage model the server can host.
   */
  conversationTargetOnServer(conv, rt) {
    const targetName = this.serverDisplayName(rt);
    const originName = this.conversationOriginName(conv);
    const files = normalizeFilesSide(conv.filesSide);
    if (files !== "A") {
      return {
        ok: false,
        reason: t(
          'This conversation\'s workspace files are stored on server "{origin}", and the current server "{target}" cannot access them, so it cannot be switched. Switch back to the original server, or create a new conversation.',
          { origin: originName, target: targetName },
        ),
      };
    }
    const workspaceLocal = conv.workspaceLocal;
    if (typeof workspaceLocal !== "string" || !workspaceLocal || !existsSync(workspaceLocal)) {
      return {
        ok: false,
        reason: t(
          'This conversation\'s local workspace directory does not exist: {workspace}. It cannot continue on "{target}"; restore the directory, or create a new conversation.',
          { workspace: workspaceLocal || t("(not set)"), target: targetName },
        ),
      };
    }
    const match = matchHarnessOnServer(rt, conv);
    if (!match.ok) {
      if (match.code === "missing") {
        return {
          ok: false,
          reason: t(
            'The current server "{target}" has no Harness of the same type ({kind}) as this conversation, so it cannot be switched. Switch back to the original server, or create a new conversation.',
            { target: targetName, kind: conv.harnessKind || conv.harnessId || t("Unknown") },
          ),
        };
      }
      return {
        ok: false,
        reason: t(
          'Harness "{name}" on the current server "{target}" is unavailable: {error}, so the conversation cannot be switched. Switch back to the original server, or create a new conversation.',
          {
            name: match.harness.name,
            target: targetName,
            error: match.harness.error || t("Command not found"),
          },
        ),
      };
    }
    const targetLocal = isLocalProfile(rt.profile);
    // A localhost conversation is "workspace and environment on one machine"
    // (stored as A/A). On a remote server the same local workspace is reached
    // by the remote harness itself plus the A bridge, i.e. shared mode.
    // A localhost conversation is "workspace and environment on one machine"
    // (stored as A/A). On a remote server, keep only-A when the harness can
    // hide its native tools, otherwise use the shared A+B environment.
    const envAllow = targetLocal
      ? "A"
      : conv.local
        ? match.harness.supportsOnlyA
          ? "A"
          : "AB"
        : normalizeEnvAllow(conv.envAllow);
    if (!targetLocal && envAllow === "A" && !match.harness.supportsOnlyA) {
      return {
        ok: false,
        reason: t(
          'Harness "{name}" on the current server does not support "Only A environment", so this conversation cannot be switched. Switch back to the original server, or create a new conversation.',
          { name: match.harness.name },
        ),
      };
    }
    if (!targetLocal) {
      const mountReason = sharedMountUnavailableReason({
        local: targetLocal,
        filesSide: files,
        envAllow,
        remoteInfo: rt.info,
      });
      if (mountReason) return { ok: false, reason: mountReason };
    }
    const workspaceRemote = targetLocal
      ? workspaceLocal
      : `${rt.info?.home || "~"}/.acp-remote/workspaces/${conv.id}`;
    return {
      ok: true,
      harness: match.harness,
      model: { local: targetLocal, filesSide: "A", envAllow, workspaceLocal, workspaceRemote },
    };
  }

  /** Keep a conversation's harness id/label current when its server changes. */
  syncConversationHarness(conv, rt) {
    const match = matchHarnessOnServer(rt, conv);
    if (!match.ok) return false;
    const harness = match.harness;
    const kindChanged = conv.harnessKind !== harness.kind;
    let changed = false;
    if (conv.harnessId !== harness.id) {
      conv.harnessId = harness.id;
      changed = true;
    }
    if (kindChanged) {
      conv.harnessKind = harness.kind;
      changed = true;
    }
    const label = harnessLabelOf(harness);
    if (conv.harnessLabel !== label) {
      conv.harnessLabel = label;
      changed = true;
    }
    if (kindChanged && conv.profileId === rt.profile.id) {
      // The native session was created by a different harness kind, so it can
      // no longer be resumed; its history will be carried on the next send.
      setNativeSessionEntry(conv, rt.profile.id, {
        nativeSessionId: null,
        watermark: 0,
        harnessKind: harness.kind,
      });
      conv.nativeSessionId = null;
      conv.continuationInstructionSent = false;
      conv.continuationUnavailable = false;
    }
    return changed;
  }

  /** Move a conversation onto another server (same harness type + storage). */
  portConversation(conv, rt, target) {
    const originName = this.conversationOriginName(conv);
    const targetName = this.serverDisplayName(rt);
    const model = target.model;
    const oldProfileId = conv.profileId;
    const oldEntry = nativeSessionEntry(conv, oldProfileId);
    if (oldProfileId) {
      // Remember where the old server's native session stopped, so switching
      // back later does not re-inject messages that server already knows.
      setNativeSessionEntry(conv, oldProfileId, {
        nativeSessionId: conv.nativeSessionId || oldEntry?.nativeSessionId || null,
        watermark: normalizeWatermark(oldEntry?.watermark, 0),
        harnessKind: oldEntry?.harnessKind ?? conv.harnessKind ?? null,
      });
    }
    this.runtime.delete(conv.id);
    this.endedHostSessionIds.delete(conv.id);
    conv.profileId = rt.profile.id;
    conv.hostName = rt.info?.hostname || rt.profile.name;
    conv.local = model.local;
    conv.filesSide = model.filesSide;
    conv.envAllow = model.envAllow;
    conv.workspaceLocal = model.workspaceLocal;
    conv.workspaceRemote = model.workspaceRemote;
    conv.harnessId = target.harness.id;
    conv.harnessKind = target.harness.kind;
    conv.harnessLabel = harnessLabelOf(target.harness);
    delete conv.harnessProfileId;
    delete conv.harnessProfileRevision;
    delete conv.harnessProvider;
    delete conv.harnessModel;
    delete conv.harnessCredentialRef;
    this.ensureConversationProfileBinding(conv, target.harness);
    // Restore the target server's own native session record (if any).
    const targetEntry = nativeSessionEntry(conv, conv.profileId);
    const targetKindMatches =
      !targetEntry?.harnessKind || harnessKindKey(targetEntry.harnessKind) === harnessKindKey(target.harness.kind);
    const targetSessionId = targetEntry && targetKindMatches && targetEntry.nativeSessionId ? targetEntry.nativeSessionId : null;
    conv.nativeSessionId = targetSessionId;
    setNativeSessionEntry(conv, conv.profileId, {
      nativeSessionId: targetSessionId,
      watermark: targetEntry && targetKindMatches ? normalizeWatermark(targetEntry.watermark, 0) : 0,
      harnessKind: target.harness.kind,
    });
    conv.agentInfo = null;
    conv.configOptions = [];
    conv.usage = null;
    conv.currentModeId = null;
    conv.pendingPermission = null;
    clearPendingQuestions(conv);
    conv.status = "idle";
    conv.statusText = null;
    clearConversationError(conv);
    conv.cancelling = false;
    conv.continuationInstructionSent = false;
    conv.continuationUnavailable = false;
    conv.updatedAt = nowIso();
    const envNote = model.local
      ? ""
      : model.envAllow === "A"
        ? t("(Only A environment)")
        : model.envAllow === "B"
          ? t("(Only B environment)")
          : t("(A+B shared environment)");
    const sessionNote = targetSessionId
      ? t("will resume the existing native session on that server")
      : t("will create a new native session on the new server");
    this.pushSystemMessage(
      conv,
      t(
        'Switched from "{origin}" to "{target}" and continuing this conversation with Harness "{harness}"{envNote}; {sessionNote}, {note}.',
        {
          origin: originName,
          target: targetName,
          harness: harnessLabelOf(target.harness),
          envNote,
          sessionNote,
          note: t(CONTEXT_CARRY_ON_SEND_NOTE),
        },
      ),
    );
  }

  /**
   * Refresh harness metadata for conversations that already belong to this
   * server. Conversations on other servers are never moved here.
   */
  syncServerConversations(rt) {
    let changed = false;
    for (const conv of this.state.conversations) {
      if (this.runtime.get(conv.id)?.running) continue;
      if (conv.profileId !== rt.profile.id) continue;
      if (this.syncConversationHarness(conv, rt)) changed = true;
    }
    if (changed) this.flush();
    return changed;
  }

  emitState({ force = false } = {}) {
    // Throttle streaming updates so token chunks do not flood IPC. Explicit
    // turn-boundary updates pass `force` so a fast turn's active snapshot is
    // delivered before its completion instead of being coalesced away.
    if (this.emitTimer && !force) {
      this.broadcastQueued = true;
      return;
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.broadcastQueued = false;
    // Deliver queued message updates before the snapshot that already
    // reflects them, so the renderer's per-conversation cache skips a
    // full-window refetch on every new message.
    this.flushMessageEvents();
    this.emit("state", this.getRendererSnapshot());
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.broadcastQueued) {
        this.broadcastQueued = false;
        this.flushMessageEvents();
        this.emit("state", this.getRendererSnapshot());
      }
    }, 40);
    this.emitTimer.unref?.();
  }

  // -------------------------------------------------------------------------
  // Connection
  // -------------------------------------------------------------------------

  async connectProfile(input) {
    const local = isLocalProfile(input);
    let profile;
    if (local) {
      profile = localProfile();
      const existing = this.state.profiles.find((p) => isLocalProfile(p));
      if (existing?.name && !isDefaultLocalProfileName(existing.name)) profile.name = existing.name;
    } else {
      profile = publicProfile(input);
      profile.mode = input.mode === "manual" ? "manual" : "alias";
      if (profile.mode === "alias" && !profile.alias) return { ok: false, error: t("Please select an SSH alias") };
      if (profile.mode === "manual" && !profile.host) return { ok: false, error: t("Please enter the server address") };
      profile.id = input.id || randomUUID();
      profile.name = input.name || profileLabel(profile);
    }

    const previousRt = this.connections.get(profile.id);
    if (previousRt?.status === "connecting") {
      return { ok: false, error: t("This server is already connecting") };
    }
    // Reconnect replaces only this profile's agent. Other Hosts stay connected.
    // Old agents' exit events are ignored by identity, but their remote
    // sessions die with them, so mark this profile's conversations disconnected.
    if (previousRt) {
      if (previousRt.agent) {
        try {
          previousRt.agent.stop();
        } catch {
          /* ignore */
        }
      }
      this.markProfileDisconnected(profile.id);
      this.connections.delete(profile.id);
    }

    const previousActiveProfileId = this.state.activeProfileId;
    let entry = this.state.profiles.find((p) => p.id === profile.id);
    if (!entry) {
      entry = profile;
      if (local) this.state.profiles.unshift(entry);
      else this.state.profiles.push(entry);
    } else {
      Object.assign(entry, profile);
    }
    this.state.activeProfileId = profile.id;
    if (!this.state.connectedProfileIds.includes(profile.id)) {
      this.state.connectedProfileIds.push(profile.id);
    }
    // Every connect attempt gets a generation. disconnect() bumps it, so a
    // connect that finishes after the user clicked "断开" notices that it is
    // stale, stops the agent it created, and never resurrects the connection.
    const generation = (this.connectGenerations.get(profile.id) || 0) + 1;
    this.connectGenerations.set(profile.id, generation);
    const rt = {
      status: "connecting",
      error: null,
      agent: null,
      info: null,
      probe: null,
      profile: entry,
      generation,
      cancelled: false,
      harnessSyncError: null,
    };
    this.connections.set(profile.id, rt);
    const isCurrent = () =>
      this.connections.get(profile.id) === rt &&
      this.connectGenerations.get(profile.id) === generation &&
      !rt.cancelled;
    const cancelledResult = () => ({ ok: false, error: t("Connection cancelled") });
    this.flush();
    this.emitState();

    try {
      let agent;
      if (local) {
        // The client is its own server: spawn host/host.mjs locally, no SSH.
        rt.probe = localProbe();
        agent = new HostAgent(entry, process.execPath, {
          local: true,
          hostScriptPath: this.hostScriptPath,
        });
      } else {
        // Fail early with an actionable message when the system ssh client is
        // not installed (common on a fresh Windows for shared mount).
        if (!findSshBinary()) throw new Error(t(SSH_MISSING_MESSAGE_KEY));
        if (process.platform === "win32") {
          const sshPath = findSshBinary();
          if (sshPath && isWindowsSystemSsh(sshPath)) throw new Error(t(WINDOWS_SYSTEM_SSH_HINT_KEY));
        }
        const probe = await probeServer(entry);
        if (!isCurrent()) return cancelledResult();
        if (!probe.ok) throw new Error(probe.error || t("SSH connection failed"));
        rt.probe = probe;

        const hostScript = readFileSync(this.hostScriptPath, "utf8");
        await ensureHostScript(entry, hostScript);
        if (!isCurrent()) return cancelledResult();

        agent = new HostAgent(entry, probe.nodePath, {
          reverseForwardPort: localSshdPort(),
        });
      }
      if (!isCurrent()) {
        try {
          agent.stop();
        } catch {
          /* ignore */
        }
        return cancelledResult();
      }
      rt.agent = agent;
      agent.on("notification", (msg) => {
        if (isCurrent() && rt.agent === agent) this.onHostNotification(entry.id, msg);
      });
      agent.on("rpc", (msg) => this.onHostRpc(agent, entry.id, msg));
      agent.on("exit", (info) => this.onAgentExit(entry.id, info, agent));
      agent.start();
      const info = await agent.hello();
      if (!isCurrent()) {
        try {
          agent.stop();
        } catch {
          /* ignore */
        }
        if (rt.agent === agent) rt.agent = null;
        return cancelledResult();
      }
      rt.info = info;
      rt.status = "online";
      rt.error = null;
      this.markProfileConnected(entry.id);
      // Plugins may still be starting when the Host comes online; wait for the
      // extension host so the first harness.sync carries their contributions.
      await this.pluginManager.waitReady();
      if (!isCurrent()) {
        try {
          agent.stop();
        } catch {
          /* ignore */
        }
        if (rt.agent === agent) rt.agent = null;
        return cancelledResult();
      }
      await this.syncPluginHarnessesToHost(entry.id);
      if (!isCurrent()) {
        try {
          agent.stop();
        } catch {
          /* ignore */
        }
        if (rt.agent === agent) rt.agent = null;
        return cancelledResult();
      }
      this.syncServerConversations(rt);
      this.rememberHostProfile(entry.id, { flush: false });
      this.flush();
      this.emitState();
      if (local && this.harnessAutoSetupEnabled) {
        // Bootstrap the local Host in the background: scanning/installing must
        // not delay the connection result or session creation.
        void this.autoSetupLocalHarnesses(entry.id);
      }
      return { ok: true, info: publicHostInfo(rt.info) };
    } catch (error) {
      if (!isCurrent()) {
        // The connection was superseded by disconnect(); leave its state alone
        // and make sure the agent we created does not linger.
        if (rt.agent) {
          try {
            rt.agent.stop();
          } catch {
            /* ignore */
          }
          rt.agent = null;
        }
        return cancelledResult();
      }
      const message = errorMessage(error);
      rt.status = "error";
      rt.error = message;
      rt.errorCode = errorCodeOf(error);
      if (rt.agent) {
        try {
          rt.agent.stop();
        } catch {
          /* ignore */
        }
        rt.agent = null;
      }
      // A profile that fails to connect must not stay queued for autoConnect,
      // otherwise every app launch retries it with no backoff. An explicit
      // retry adds it back through connectProfile().
      this.state.connectedProfileIds = this.state.connectedProfileIds.filter((p) => p !== entry.id);
      // A failed connection must not steal the active/remembered Host from the
      // last working selection (or leave an offline Host as the default).
      if (this.state.activeProfileId === profile.id) {
        const fallbackActive =
          previousActiveProfileId &&
          previousActiveProfileId !== profile.id &&
          this.state.profiles.some((p) => p.id === previousActiveProfileId)
            ? previousActiveProfileId
            : this.state.profiles.find(
                (p) => p.id !== profile.id && this.connections.get(p.id)?.status === "online",
              )?.id ||
              this.state.profiles.find((p) => p.id !== profile.id)?.id ||
              previousActiveProfileId ||
              profile.id;
        this.state.activeProfileId = fallbackActive;
      }
      this.flush();
      this.emitState();
      return { ok: false, error: message };
    }
  }

  async refreshHarnesses(profileId) {
    const id = profileId || this.state.activeProfileId;
    const target = id ? this.connections.get(id) : null;
    if (!target || target.status !== "online" || !target.agent) {
      return { ok: false, error: t("Not connected to a server") };
    }
    try {
      const result = await target.agent.request("harness.list", {}, 20000);
      target.info = {
        ...target.info,
        harnesses: result.harnesses,
        warnings: result.warnings || [],
        ...(result.nodeRuntime ? { nodeRuntime: result.nodeRuntime } : {}),
      };
      this.syncServerConversations(target);
      this.broadcastPeerCatalog();
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /**
   * Push the active plugins' Harness descriptors (and adapter files) to every
   * connected Host. Syncs are serialized per profile so overlapping plugin
   * reloads cannot interleave full-state pushes.
   */
  async syncPluginHarnesses(profileId) {
    const ids = profileId ? [profileId] : [...this.connections.keys()];
    await Promise.all(ids.map((id) => this.syncPluginHarnessesToHost(id)));
  }

  async syncPluginHarnessesToHost(profileId) {
    const previous = this.harnessSyncChains.get(profileId) || Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.runHarnessSync(profileId));
    this.harnessSyncChains.set(profileId, next);
    try {
      return await next;
    } finally {
      if (this.harnessSyncChains.get(profileId) === next) this.harnessSyncChains.delete(profileId);
    }
  }

  async runHarnessSync(profileId) {
    const rt = this.connections.get(profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Not connected to a server") };
    }
    const agent = rt.agent;
    try {
      const { items, errors } = this.pluginManager.harnessContributions();
      const hostSettings = this.state.harnessSettings?.[profileId] || {};
      const harnesses = items.map((item) => {
        const override = hostSettings?.[item.pluginId]?.[item.harness.id];
        return {
          pluginId: item.pluginId,
          pluginVersion: item.pluginVersion,
          harness: applyHarnessOverride(item.harness, override),
          ...(item.minNodeVersion ? { minNodeVersion: item.minNodeVersion } : {}),
          files: item.files,
        };
      });
      await agent.request("harness.sync", { harnesses }, 60000);
      if (this.connections.get(profileId) !== rt || rt.status !== "online" || rt.agent !== agent) {
        return { ok: false, error: t("Connection changed") };
      }
      const listed = await agent.request("harness.list", {}, 20000);
      if (this.connections.get(profileId) !== rt || rt.status !== "online" || rt.agent !== agent) {
        return { ok: false, error: t("Connection changed") };
      }
      rt.info = {
        ...rt.info,
        harnesses: listed.harnesses || [],
        warnings: listed.warnings || [],
        ...(listed.nodeRuntime ? { nodeRuntime: listed.nodeRuntime } : {}),
      };
      rt.harnessSyncError = errors.length ? errors.join("; ") : null;
      this.syncServerConversations(rt);
      this.broadcastPeerCatalog();
      this.emitState();
      return { ok: true };
    } catch (error) {
      if (this.connections.get(profileId) === rt) {
        rt.harnessSyncError = errorMessage(error);
        this.emitState();
      }
      return { ok: false, error: errorMessage(error) };
    }
  }

  /**
   * Resolve the plugin secret mapping of a Harness into per-session env values.
   * Values travel to the Host only in session.create; they are never persisted
   * in Host harness descriptors or state files.
   */
  async harnessEnvForConversation(rt, harnessId) {
    const harness = (rt?.info?.harnesses || []).find((item) => item && item.id === harnessId);
    if (!harness || typeof harness.pluginId !== "string" || !harness.pluginId) return {};
    const contextHarness = this.harnessSetupContext(harness.pluginId, harness.id);
    const legacyEntries = secretEntriesForHarness(harness);
    const authEntries = authSecretEntriesForHarness(contextHarness || harness);
    const optionalEnvNames = new Set(authEntries.keys());
    const mapping = {};
    for (const [envName, secretKey] of legacyEntries) {
      if (!Object.prototype.hasOwnProperty.call(mapping, envName)) mapping[envName] = secretKey;
    }
    for (const [envName, secretKey] of authEntries) {
      // setup.auth methods own their env vars, including secret-store keys.
      mapping[envName] = secretKey;
    }
    if (!Object.keys(mapping).length) return {};
    const resolved = this.pluginManager.resolveHarnessEnv(harness.pluginId, mapping);
    const requiredMissing = (resolved?.missing || []).filter((envName) => !optionalEnvNames.has(envName));
    if (requiredMissing.length) {
      throw new Error(
        t("Plugin Harness is missing secrets: {secrets}", { secrets: requiredMissing.join(", ") }),
      );
    }
    return resolved?.env || {};
  }

  /** Setup/auth metadata for one Harness contribution on the client side. */
  harnessSetupContext(pluginId, harnessId) {
    if (typeof pluginId !== "string" || !pluginId) return null;
    return (
      this.pluginManager
        .harnessSettingsContext(pluginId)
        ?.harnesses?.find((item) => item.id === harnessId) || null
    );
  }

  activeConnection() {
    const id = this.state.activeProfileId;
    const rt = id ? this.connections.get(id) : null;
    return rt && rt.status === "online" ? rt : null;
  }

  connectionFor(profileId) {
    return this.connections.get(profileId) || null;
  }

  async disconnect(profileId) {
    const id = profileId || this.state.activeProfileId;
    const rt = id ? this.connections.get(id) : null;
    const wasConnecting = rt?.status === "connecting";
    if (id) {
      // Invalidate any connectProfile still awaiting probe/upload/hello.
      this.connectGenerations.set(id, (this.connectGenerations.get(id) || 0) + 1);
    }
    if (rt) rt.cancelled = true;
    // While still connecting the Host protocol is not up yet, so skip the
    // courtesy "bye" (it would only wait for the 3s timeout) and stop the
    // agent directly; the in-flight connect exits through its cancellation
    // check instead of marking the connection online.
    if (rt?.agent && !wasConnecting) {
      try {
        await rt.agent.request("bye", {}, 3000).catch(() => {});
      } catch {
        /* ignore */
      }
    }
    if (rt?.agent) {
      try {
        rt.agent.stop();
      } catch {
        /* ignore */
      }
    }
    if (rt) {
      rt.status = "offline";
      rt.agent = null;
      rt.error = null;
    }
    if (id) this.failHarnessAuthJobsForHost(id);
    // Only conversations that belong to this Host are paused; other Hosts and
    // their running turns must stay untouched.
    if (id) this.markProfileDisconnected(id);
    this.state.connectedProfileIds = this.state.connectedProfileIds.filter((p) => p !== id);
    if (this.state.activeProfileId === id) {
      const nextOnline = this.state.profiles.find(
        (p) => p.id !== id && this.connections.get(p.id)?.status === "online",
      );
      if (nextOnline) this.state.activeProfileId = nextOnline.id;
    }
    this.flush();
    this.emitState();
    return { ok: true };
  }

  markProfileDisconnected(profileId) {
    for (const conv of this.state.conversations) {
      if (conv.profileId !== profileId) continue;
      const state = this.runtime.get(conv.id);
      const wasRunning = conv.status === "running";
      if (state) {
        this.runtime.delete(conv.id);
        if (conv.status !== "error") conv.status = "disconnected";
        conv.statusText = null;
      }
      conv.cancelling = false;
      conv.pendingPermission = null;
      clearPendingQuestions(conv);
      if (wasRunning) {
        this.markLatestAssistantTurnIncomplete(conv, "interrupted");
        conv.interrupted = true;
        conv.status = "disconnected";
        conv.statusText = null;
      }
      this.persistLatestAssistant(conv);
    }
    this.broadcastPeerCatalog();
  }

  /**
   * The SSH/Host connection is back. A conversation paused by the outage is
   * ready to be resumed lazily: sending a message calls ensureSession(), which
   * resumes the native session (or creates a new one). Clear the stale
   * "disconnected" marker so the UI stops treating it as paused and allows
   * sending again.
   */
  markProfileConnected(profileId) {
    for (const conv of this.state.conversations) {
      if (conv.profileId !== profileId) continue;
      if (conv.status === "disconnected") {
        conv.status = "idle";
        conv.statusText = null;
      }
      conv.cancelling = false;
      conv.pendingPermission = null;
      clearPendingQuestions(conv);
    }
  }

  onAgentExit(profileId, { error }, agent) {
    const rt = this.connections.get(profileId);
    if (!rt) return;
    if (this.connections.get(profileId) !== rt) return;
    if (agent && rt.agent !== agent) return;
    rt.status = "offline";
    rt.error = errorMessage(error);
    rt.errorCode = errorCodeOf(error);
    rt.agent = null;
    this.markProfileDisconnected(profileId);
    this.failHarnessAuthJobsForHost(profileId);
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
  }

  // -------------------------------------------------------------------------
  // Conversations
  // -------------------------------------------------------------------------

  findConversation(id) {
    return this.state.conversations.find((conv) => conv.id === id) || null;
  }

  /**
   * Mount the conversation's workspace from computer A onto server B through
   * the reverse tunnel, so B's harness sees A's real files without copying.
   */
  async ensureWorkspaceMount(rt, conv) {
    if (conv.local || !usesWorkspaceMount(conv)) return { keyAdded: false };
    const agent = rt.agent;
    if (!agent) throw new Error(t("Host is not connected; reconnect to the server first"));
    const tunnelPort = await agent.waitTunnelPort();
    if (!tunnelPort) {
      throw new Error(
        t(
          "Reverse tunnel unavailable: the server may have disabled TCP port forwarding, or computer A's SSH connection does not allow remote forwarding",
        ),
      );
    }
    // ensureSftpKey() runs ssh-keygen synchronously; cache its result while the
    // key file is still present instead of spawning it on every mount.
    let key = this.sftpKeyCache;
    if (!key || !key.keyPath || !existsSync(key.keyPath)) {
      key = ensureSftpKey(this.stateDir);
      this.sftpKeyCache = key;
    }
    if (!rt.sftpInstalled) {
      const installed = await agent.request("sftp.installKey", { key: key.privateKey }, 15000);
      if (!installed?.sshfs) {
        throw new Error(
          t("sshfs is not installed on server B; install it first (for example, apt-get install sshfs)"),
        );
      }
      rt.sftpInstalled = true;
    }
    await agent.request(
      "mount.create",
      {
        mountPoint: conv.workspaceRemote,
        user: key.user,
        path: conv.workspaceLocal,
        port: tunnelPort,
      },
      70000,
    );
    return { keyAdded: key.added };
  }

  /**
   * Explicitly move a conversation to another already-connected Host. The UI
   * offers this when the conversation's own server is disconnected; nothing
   * moves conversations automatically. Incompatible moves (server-side files,
   * missing harness type, unsupported storage model) are refused with a reason.
   */
  async switchConversationHost(conversationId, profileId) {
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (!profileId) return { ok: false, error: t("Please select the Host to switch to") };
    if (conv.profileId === profileId) return { ok: true };
    const targetRt = this.connectionFor(profileId);
    if (!targetRt || targetRt.status !== "online" || !targetRt.agent) {
      return { ok: false, error: t("The target Host is not connected; connect to that server first") };
    }
    const live = this.runtime.get(conv.id);
    if (live?.running) {
      return { ok: false, error: t("The current turn is still running; cannot switch Host") };
    }
    if (live?.starting) {
      return { ok: false, error: t("The current conversation is starting; cannot switch Host") };
    }
    const target = this.conversationTargetOnServer(conv, targetRt);
    if (!target.ok) return { ok: false, error: target.reason };
    // Moving the conversation leaves its harness session (and any sshfs
    // workspace mount) behind on the old Host. Close them best-effort so the
    // old server does not keep processes/mounts for a conversation it no
    // longer owns. An offline old Host is skipped (its sessions died with it).
    const oldRt = this.connectionFor(conv.profileId);
    const oldEntry = this.runtime.get(conv.id);
    const oldHadMount = usesWorkspaceMount(conv);
    const oldMountPoint = conv.workspaceRemote;
    if (oldRt?.status === "online" && oldRt.agent) {
      if (oldEntry?.hostSessionId) {
        await oldRt.agent
          .request("session.close", { sessionId: oldEntry.hostSessionId }, 5000)
          .catch(() => {});
      }
      if (oldHadMount) {
        await oldRt.agent
          .request("mount.remove", { mountPoint: oldMountPoint }, 8000)
          .catch(() => {});
      }
    }
    this.portConversation(conv, targetRt, target);
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
    return { ok: true, id: conv.id };
  }

  harnessProfileIdentity(profileId, harness, fallbackHarnessId = "") {
    return {
      hostId: profileId,
      pluginId: harness?.pluginId || "core",
      harnessId: harness?.id || harness?.kind || fallbackHarnessId || "",
    };
  }

  harnessProfileScope(profileId, harness, fallbackHarnessId = "") {
    return profileScopeKey(this.harnessProfileIdentity(profileId, harness, fallbackHarnessId));
  }

  harnessProfileDefaults(profileId, harness) {
    const profile = activeProfileForScope(this.state.harnessProfiles, this.harnessProfileScope(profileId, harness));
    return harnessProfileSelections(profile);
  }

  /** The Profile a new session on this Host/Harness would be bound to. */
  harnessProfileBinding(profileId, harness) {
    const identity = this.harnessProfileIdentity(profileId, harness);
    const active = activeProfileForScope(
      this.state.harnessProfiles,
      profileScopeKey(identity),
    );
    return {
      id: active?.id || defaultProfileId(identity),
      revision: active?.revision || null,
      credentialRef: active?.credentialRef || defaultCredentialRef(identity),
    };
  }

  ensureConversationProfileBinding(conv, harness) {
    const identity = this.harnessProfileIdentity(conv.profileId, harness, conv.harnessId);
    const scope = profileScopeKey(identity);
    const active = activeProfileForScope(this.state.harnessProfiles, scope);
    if (!conv.harnessProfileId) {
      conv.harnessProfileId = active?.id || defaultProfileId(identity);
      if (active) {
        conv.harnessProfileRevision = active.revision;
        conv.harnessProvider = active.provider;
        conv.harnessModel = active.model;
      }
    }
    const currentCredentialRef =
      typeof conv.harnessCredentialRef === "string" ? conv.harnessCredentialRef.trim() : "";
    if (!currentCredentialRef) {
      const bound = profilesForScope(this.state.harnessProfiles, scope).find(
        (item) => item.id === conv.harnessProfileId,
      );
      conv.harnessCredentialRef = bound?.credentialRef || defaultCredentialRef(identity);
    } else if (currentCredentialRef !== conv.harnessCredentialRef) {
      conv.harnessCredentialRef = currentCredentialRef;
    }
  }

  rememberHarnessProfile(profileId, harness, configOptions) {
    const identity = this.harnessProfileIdentity(profileId, harness);
    const binding = this.harnessProfileBinding(profileId, harness);
    const profile = profileFromConfigOptions({
      ...identity,
      configOptions,
      runtimeId: harness?.version ? `${harness.environmentSource || "unknown"}:${harness.version}` : null,
      credentialRef: binding.credentialRef,
      now: nowIso(),
    });
    if (!profile) return null;
    const result = upsertHarnessProfile(this.state.harnessProfiles, profile);
    if (result.changed) this.state.harnessProfiles = result.store;
    return result.profile;
  }

  harnessProfilesFor(profileId, harness) {
    return profilesForScope(this.state.harnessProfiles, this.harnessProfileScope(profileId, harness));
  }

  harnessHealthKey(profileId, harness) {
    return this.harnessProfileScope(profileId, harness);
  }

  harnessHealthFor(profileId, harness) {
    return sanitizeHarnessHealth(this.state.harnessHealth)[this.harnessHealthKey(profileId, harness)] || null;
  }

  setHarnessHealth(profileId, harness, value) {
    const key = this.harnessHealthKey(profileId, harness);
    this.state.harnessHealth = {
      ...sanitizeHarnessHealth(this.state.harnessHealth),
      [key]: { ...value, key },
    };
  }

  async runHarnessHealthCheck(profileId, harness) {
    const rt = profileId ? this.connections.get(profileId) : null;
    const key = this.harnessHealthKey(profileId, harness);
    const checking = {
      key,
      hostId: profileId || "",
      pluginId: harness?.pluginId || "core",
      harnessId: harness?.id || harness?.kind || "",
      status: "checking",
      checkedAt: nowIso(),
      runtime: { source: rt?.info?.nodeRuntime?.source || null, version: rt?.info?.nodeRuntime?.version || null, available: rt?.info?.nodeRuntime?.available === true },
      cli: { available: false, version: null, command: null, error: null },
      acp: { initialized: false, models: 0, providers: [], error: null },
      profileId: null,
      profileRevision: null,
      error: null,
    };
    this.setHarnessHealth(profileId, harness, checking);
    this.emitState();
    if (!rt || rt.status !== "online" || !rt.agent) {
      const result = { ...checking, status: "unavailable", checkedAt: nowIso(), error: t("Host is not connected") };
      this.setHarnessHealth(profileId, harness, result);
      this.flush();
      this.emitState();
      return { ok: false, error: result.error };
    }
    const hostHarness = (rt.info?.harnesses || []).find((item) => item?.id === harness?.id);
    checking.cli = {
      available: hostHarness?.available === true,
      version: hostHarness?.version || null,
      command: hostHarness?.command || null,
      error: hostHarness?.error || null,
    };
    if (!hostHarness?.available) {
      const result = { ...checking, status: "unavailable", checkedAt: nowIso(), error: hostHarness?.error || t("Harness is not available on the Host") };
      this.setHarnessHealth(profileId, harness, result);
      this.flush();
      this.emitState();
      return { ok: false, error: result.error };
    }
    let temporarySessionId = null;
    try {
      const contextHarness = harness?.setup
        ? harness
        : this.pluginManager
            .harnessSettingsContext(harness?.pluginId)
            ?.harnesses?.find((item) => item.id === harness?.id) || harness;
      const requiredNodeVersion =
        harnessMinNodeVersion(contextHarness) || hostHarness?.minNodeVersion || null;
      const environment = hostHarness?.environment || harness?.environment || "auto";
      const runtimeProblem = harnessRuntimeProblem(
        rt.info?.nodeRuntime,
        requiredNodeVersion,
        environment,
        hostHarness,
      );
      if (runtimeProblem) {
        const result = {
          ...checking,
          status: "degraded",
          checkedAt: nowIso(),
          cli: checking.cli,
          acp: { initialized: false, models: 0, providers: [], error: runtimeProblem },
          error: runtimeProblem,
        };
        this.setHarnessHealth(profileId, harness, result);
        return { ok: false, error: runtimeProblem, health: result };
      }
      const profileBinding = this.harnessProfileBinding(profileId, harness);
      const env = await this.harnessEnvForConversation(rt, harness.id);
      const cwd = join(rt.info?.home || homedir(), ".acp-remote", "health", randomUUID());
      const result = await rt.agent.request("session.create", {
        harnessId: harness.id,
        cwd,
        envAllow: "B",
        clientBridge: false,
        env,
        profileId: profileBinding.id,
        ...(profileBinding.revision ? { profileRevision: profileBinding.revision } : {}),
        credentialRef: profileBinding.credentialRef,
      }, 120000);
      temporarySessionId = result?.sessionId || null;
      const options = Array.isArray(result?.configOptions) ? result.configOptions : [];
      const modelOptions = options.filter((item) => item?.category === "model" || item?.id === "model");
      const providers = [...new Set(modelOptions.flatMap((item) => (item.choices || []).map((choice) => {
        const value = typeof choice?.value === "string" ? choice.value : "";
        const index = value.indexOf(":");
        return index > 0 ? value.slice(0, index) : "";
      }).filter(Boolean)))].slice(0, 64);
      const health = {
        ...checking,
        status: "healthy",
        checkedAt: nowIso(),
        cli: checking.cli,
        acp: { initialized: true, models: modelOptions.reduce((sum, item) => sum + (Array.isArray(item.choices) ? item.choices.length : 0), 0), providers, error: null },
        profileId: result?.profile?.id || profileBinding.id,
        profileRevision: result?.profile?.revision || profileBinding.revision || null,
      };
      this.setHarnessHealth(profileId, harness, health);
      return { ok: true, health };
    } catch (error) {
      const message = userFacingHarnessError(error, this.locale);
      const result = {
        ...checking,
        status: "degraded",
        checkedAt: nowIso(),
        cli: checking.cli,
        acp: { initialized: false, models: 0, providers: [], error: message },
        error: message,
      };
      this.setHarnessHealth(profileId, harness, result);
      return { ok: false, error: message, health: result };
    } finally {
      if (temporarySessionId) await rt.agent.request("session.close", { sessionId: temporarySessionId }, 10000).catch(() => {});
      this.flush();
      this.emitState();
    }
  }

  async configureNewConversation({ harnessId, profileId, envAllow }, selections = [], change) {
    const targetId = profileId || this.state.activeProfileId;
    const rt = targetId ? this.connectionFor(targetId) : null;
    if (rt?.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Host is not connected; reconnect to the server first") };
    }
    this.rememberHostProfile(rt.profile.id);
    const harness = rt.info?.harnesses?.find((item) => item.id === harnessId);
    if (!harness?.available || harness.creatable === false) {
      return { ok: false, error: t("The specified harness instance is unavailable") };
    }
    const contextHarness = harness?.pluginId
      ? this.pluginManager
          .harnessSettingsContext(harness.pluginId)
          ?.harnesses?.find((item) => item.id === harness.id)
      : null;
    const requiredNodeVersion =
      harnessMinNodeVersion(contextHarness) || harness.minNodeVersion || null;
    const runtimeProblem = harnessRuntimeProblem(
      rt.info?.nodeRuntime,
      requiredNodeVersion,
      harness.environment || contextHarness?.environment || "auto",
      harness,
    );
    if (runtimeProblem) {
      return {
        ok: false,
        error: runtimeProblem,
        errorInfo: classifyError(runtimeProblem, null, this.locale),
      };
    }
    if ((this.draftOptionProbes ?? 0) >= 4) {
      return { ok: false, error: t("Too many Harness option requests. Try again in a moment.") };
    }
    const local = isLocalProfile(rt.profile);
    const { agent } = rt;
    const defaultsKey = newConversationDefaultsKey(rt.profile.id, harnessId);
    const home = rt.info?.home || (local ? homedir() : "");
    // ACP options come from session/new. Use a scratch directory and close
    // the probe without adding a conversation, mounting files or sending a turn.
    if (!home) return { ok: false, error: t("The Host did not report its home directory") };
    const cwd = `${home.replace(/[\\/]+$/, "")}/.acp-remote/session-options`;
    // Probe with the same Profile binding the real conversation will use.
    // Without it the Host's default Harness environment can expose an older
    // catalog than the Profile-bound session (for example an isolated DSH
    // home), so the draft model list would not match the live Harness.
    const profileBinding = this.harnessProfileBinding(rt.profile.id, harness);
    this.draftOptionProbes = (this.draftOptionProbes ?? 0) + 1;
    let session;
    try {
      const sessionEnv = await this.harnessEnvForConversation(rt, harnessId);
      session = await agent.request(
        "session.create",
        sessionCreateParams(
          {
            harnessId,
            local,
            envAllow,
            harnessProfileId: profileBinding.id,
            harnessProfileRevision: profileBinding.revision,
            harnessCredentialRef: profileBinding.credentialRef,
          },
          { cwd, clientBridge: false },
          sessionEnv,
        ),
        SESSION_CREATE_TIMEOUT_MS,
      );
      let configOptions = cloneConfigOptions(session.configOptions);
      if (configOptions.length) {
        const savedProfileDefaults = this.harnessProfileDefaults(rt.profile.id, harness);
        configOptions = await restoreConversationConfigOptions(
          agent,
          session.sessionId,
          this.state.newConversationDefaults[defaultsKey] || savedProfileDefaults,
          configOptions,
          { onlyModelAndReasoning: true },
        );
        configOptions = await restoreConversationConfigOptions(agent, session.sessionId, selections, configOptions, {
          requireChoice: true,
        });
      }
      if (change) {
        const saveDefaults = change.id === modelConfigOption(configOptions)?.id ||
          change.id === reasoningConfigOption(configOptions)?.id;
        configOptions = await setDraftSessionOption(agent, session.sessionId, configOptions, change);
        if (saveDefaults) {
          const preferences = modelAndReasoningDefaults(configOptions);
          if (preferences.length) this.state.newConversationDefaults[defaultsKey] = preferences;
          this.rememberHarnessProfile(rt.profile.id, harness, configOptions);
          this.flush();
        }
      }
      let composer = sessionComposerState(rt, session, configOptions);
      if (!Array.isArray(composer.availableCommands) && session.agentInfo?.name === "deepseek-harness-acp") {
        const late = await waitForPendingCommands(rt, session.sessionId);
        if (late) composer = { ...composer, ...late };
      }
      rt.pendingCommands?.delete(session.sessionId);
      return {
        ok: true,
        configOptions,
        availableCommands: composer.availableCommands,
        promptCapabilities: composer.promptCapabilities,
        agentInfo: session.agentInfo || null,
      };
    } catch (error) {
      const message = userFacingHarnessError(error, this.locale);
      return {
        ok: false,
        error: message,
        errorInfo: classifyError(message, errorCodeOf(error), this.locale),
      };
    } finally {
      if (session?.sessionId) {
        await agent.request("session.close", { sessionId: session.sessionId }, 10000).catch(() => {});
      }
      this.draftOptionProbes -= 1;
    }
  }

  async createConversation({ harnessId, profileId, localWorkspace, remoteWorkspace, filesSide, envAllow, title, initialOptions }) {
    const targetId = profileId || this.state.activeProfileId;
    const rt = targetId ? this.connectionFor(targetId) : null;
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Not connected to the target server; connect to this computer or a server first") };
    }
    this.rememberHostProfile(rt.profile.id);
    const harness = (rt.info.harnesses || []).find((h) => h.id === harnessId);
    if (!harness) return { ok: false, error: t("The selected Harness instance does not exist") };
    if (!harness.available) {
      return {
        ok: false,
        error: t("Harness unavailable: {reason}", { reason: harness.error || harness.name }),
      };
    }
    if (harness.creatable === false) {
      return {
        ok: false,
        error: t(
          'Harness "{name}" only creates conversations through its plugin, not through New Conversation',
          { name: harness.name },
        ),
      };
    }
    const defaults =
      this.state.newConversationDefaults[newConversationDefaultsKey(rt.profile.id, harnessId)] ||
      this.harnessProfileDefaults(rt.profile.id, harness);
    const local = isLocalProfile(rt.profile);
    // Localhost: workspace and environment are the same machine. Files and
    // env are stored as A/A and the host runs the harness directly here.
    const files = local ? "A" : normalizeFilesSide(filesSide);
    const env = local ? "A" : normalizeEnvAllow(envAllow);
    if (!local) {
      if (files === "B" && env !== "B") {
        return {
          ok: false,
          error: t('When workspace files are on server B, only "Only B environment" is currently supported'),
        };
      }
      if (env === "A" && !harness.supportsOnlyA) {
        return {
          ok: false,
          error: t(
            'This Harness ({name}) cannot hide server B\'s native tools, so "Only A environment" is not supported',
            { name: harness.name },
          ),
        };
      }
    }
    if (!local) {
      const mountReason = sharedMountUnavailableReason({
        local,
        filesSide: files,
        envAllow: env,
        remoteInfo: rt.info,
      });
      if (mountReason) return { ok: false, error: mountReason };
    }
    let sessionEnv = {};
    try {
      sessionEnv = await this.harnessEnvForConversation(rt, harnessId);
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    let localDir = "";
    if (local || files === "A") {
      if (typeof localWorkspace !== "string" || !localWorkspace.trim()) {
        return {
          ok: false,
          error: local
            ? t("Please select a workspace directory")
            : t("Please select a local workspace directory"),
        };
      }
      localDir = localWorkspace.trim();
      if (!existsSync(localDir)) {
        return {
          ok: false,
          error: local
            ? t("Workspace does not exist: {path}", { path: localDir })
            : t("Local workspace does not exist: {path}", { path: localDir }),
        };
      }
    }

    const id = randomUUID();
    let remoteDir = local ? localDir : `${rt.info.home || "~"}/.acp-remote/workspaces/${id}`;
    if (!local && files === "B" && typeof remoteWorkspace === "string" && remoteWorkspace.trim()) {
      remoteDir = remoteWorkspace.trim();
      if (!remoteDir.startsWith("/")) {
        return {
          ok: false,
          error: t("Workspace path on server B must be absolute (starting with /)"),
        };
      }
    }
    let mountKeyAdded = false;
    if (!local && usesWorkspaceMount({ filesSide: files, envAllow: env })) {
      try {
        const mounted = await this.ensureWorkspaceMount(rt, {
          filesSide: files,
          envAllow: env,
          workspaceLocal: localDir,
          workspaceRemote: remoteDir,
        });
        mountKeyAdded = mounted.keyAdded;
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    // Conversations created from the regular “新对话” dialog with a
    // plugin-contributed harness belong to that plugin's connection scope right
    // away, so plugin-scoped sidebars show them without waiting for a sync.
    // Their workspace was chosen by the user and must not be moved later.
    const pluginId =
      typeof harness.pluginId === "string" && harness.pluginId ? harness.pluginId : undefined;
    const pluginConnectionId =
      typeof harness.pluginConnectionId === "string" && harness.pluginConnectionId
        ? harness.pluginConnectionId
        : undefined;
    const conv = {
      id,
      title: (title && title.trim()) || (localDir ? basename(localDir) : basename(remoteDir)) || t("New conversation"),
      titleSource: title && title.trim() ? "manual" : "default",
      createdAt: nowIso(),
      updatedAt: nowIso(),
      profileId: rt.profile.id,
      hostName: rt.info.hostname || rt.profile.name,
      local,
      harnessId,
      harnessKind: harness.kind,
      harnessLabel: `${harness.name}${harness.version ? ` · ${harness.version}` : ""}`,
      filesSide: files,
      envAllow: env,
      workspaceLocal: localDir,
      workspaceRemote: remoteDir,
      ...(pluginId ? { pluginId } : {}),
      ...(pluginConnectionId ? { pluginConnectionId } : {}),
      ...(pluginId ? { pluginWorkspacePinned: true } : {}),
      nativeSessionId: null,
      nativeSessions: {},
      agentInfo: null,
      configOptions: [],
      unread: false,
      pinned: false,
      tagIds: [],
      archivedAt: null,
      interrupted: false,
      continuationInstructionSent: false,
      continuationUnavailable: false,
      usage: null,
      currentModeId: null,
      pendingPermission: null,
      pendingQuestions: [],
      status: "starting",
      statusText: t("Starting Harness…"),
      error: null,
      lastSyncedAt: null,
      messages: [],
    };
    this.ensureConversationProfileBinding(conv, harness);
    this.attachConversationHistory(conv, []);
    this.state.conversations.unshift(conv);
    if (mountKeyAdded) {
      this.pushSystemMessage(
        conv,
        t(
          "Added an SFTP-only public key to ~/.ssh/authorized_keys on computer A; server B mounts computer A's workspace through SSHFS instead of copying it.",
        ),
      );
    }
    this.emitState();
    this.flush();
    this.emitPluginEvent("conversation.created", {
      conversation: this.pluginConversationSnapshot(conv),
    });

    try {
      conv.status = "starting";
      conv.statusText = t("Starting Harness…");
      conv.updatedAt = nowIso();
      this.emitState();
      const result = await rt.agent.request(
        "session.create",
        sessionCreateParams(conv, { nodeBridge: conv.local === true }, sessionEnv),
        120000,
      );
      if (result.profile?.id) {
        conv.harnessProfileId = result.profile.id;
        conv.harnessProfileRevision = result.profile.revision || conv.harnessProfileRevision || null;
      }
      if (typeof result.profile?.credentialRef === "string" && result.profile.credentialRef) {
        conv.harnessCredentialRef = result.profile.credentialRef;
      }
      conv.nativeSessionId = result.nativeSessionId || null;
      setNativeSessionEntry(conv, conv.profileId, {
        nativeSessionId: conv.nativeSessionId,
        watermark: 0,
        harnessKind: conv.harnessKind,
      });
      conv.agentInfo = result.agentInfo || null;
      conv.configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
      if (defaults?.length && conv.configOptions.length) {
        conv.configOptions = await restoreConversationConfigOptions(
          rt.agent,
          result.sessionId,
          defaults,
          conv.configOptions,
          { onlyModelAndReasoning: true },
        );
      }
      // The model can change which effort levels and other choices exist.
      const modelId = modelConfigOption(conv.configOptions)?.id;
      const choices = [...(initialOptions ?? [])].sort((a, b) => Number(b.id === modelId) - Number(a.id === modelId));
      for (const option of choices) {
        conv.configOptions = await setDraftSessionOption(rt.agent, result.sessionId, conv.configOptions, option);
      }
      this.runtime.set(id, {
        ...sessionComposerState(rt, result, conv.configOptions),
        hostSessionId: result.sessionId,
        turnId: null,
        running: false,
        bridgeId: result.bridge?.id || null,
        profileId: conv.profileId,
      });
      // The session was already started with its bound bootstrap/default
      // Profile. Keep that immutable binding for native continuation while
      // making the selected route the default for the next conversation.
      this.rememberHarnessProfile(rt.profile.id, harness, conv.configOptions);
      conv.status = "idle";
      conv.statusText = null;
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      this.broadcastPeerCatalog();
      return { ok: true, id };
    } catch (error) {
      conv.status = "error";
      conv.statusText = null;
      setConversationError(conv, error, this.locale);
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      return { ok: false, error: conv.error, id };
    }
  }

  /** Ensure a live remote session exists for a conversation, resuming if possible. */
  async ensureSession(conv) {
    const blocked = this.conversationBlockedReason(conv);
    if (blocked) throw new Error(blocked);
    ensureNativeSessions(conv);
    const state = this.runtime.get(conv.id);
    if (state?.hostSessionId) {
      const rt = this.connectionFor(conv.profileId);
      if (rt && rt.status === "online" && rt.agent) {
        // The live session already exists; make sure this profile's record is
        // present and mirrors the top-level native session id.
        const existing = nativeSessionEntry(conv, conv.profileId);
        const nativeSessionId = existing?.nativeSessionId || conv.nativeSessionId || null;
        const watermark = normalizeWatermark(existing?.watermark, 0);
        const harnessKind = existing?.harnessKind ?? conv.harnessKind ?? null;
        if (
          !existing ||
          existing.nativeSessionId !== nativeSessionId ||
          normalizeWatermark(existing.watermark, 0) !== watermark ||
          existing.harnessKind !== harnessKind ||
          conv.nativeSessionId !== nativeSessionId
        ) {
          setNativeSessionEntry(conv, conv.profileId, { nativeSessionId, watermark, harnessKind });
          conv.nativeSessionId = nativeSessionId;
          this.flush();
        }
        state.nativeSessionFresh = false;
        return state.hostSessionId;
      }
    }
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      throw new Error(t("Host is not connected; reconnect to the server first"));
    }
    if (this.syncConversationHarness(conv, rt)) this.flush();
    const boundHarness = (rt.info?.harnesses || []).find((item) => item?.id === conv.harnessId);
    this.ensureConversationProfileBinding(conv, boundHarness);
    const profileId = conv.profileId;
    const agent = rt.agent;
    const startupError = () => {
      if (this.deletingConversations.has(conv) || this.findConversation(conv.id) !== conv) {
        return t("Conversation deleted");
      }
      if (this.runtime.get(conv.id) !== state || this.connectionFor(profileId)?.agent !== agent) {
        return t("Conversation disconnected");
      }
      return null;
    };
    const storedEntry = nativeSessionEntry(conv, profileId);
    const storedWatermark = normalizeWatermark(storedEntry?.watermark, 0);
    conv.nativeSessionId = conv.nativeSessionId || storedEntry?.nativeSessionId || null;
    conv.status = "starting";
    conv.statusText = conv.nativeSessionId ? t("Resuming conversation…") : t("Starting Harness…");
    this.emitState();
    try {
      const sessionEnv = await this.harnessEnvForConversation(rt, conv.harnessId);
      if (usesWorkspaceMount(conv)) await this.ensureWorkspaceMount(rt, conv);
      const savedConfigOptions = cloneConfigOptions(conv.configOptions);
      let result;
      let resumed = false;
      const interrupted = startupError();
      if (interrupted) throw new Error(interrupted);
      if (conv.nativeSessionId) {
        try {
          result = await agent.request(
            "session.create",
            sessionCreateParams(
              conv,
              { resumeNativeId: conv.nativeSessionId, nodeBridge: conv.local === true },
              sessionEnv,
            ),
            SESSION_CREATE_TIMEOUT_MS,
          );
          resumed = true;
        } catch (error) {
          if (startupError()) throw error;
          result = null;
        }
      }
      if (!result) {
        result = await agent.request(
          "session.create",
          sessionCreateParams(conv, { nodeBridge: conv.local === true }, sessionEnv),
          SESSION_CREATE_TIMEOUT_MS,
        );
      }
      const aborted = startupError();
      if (aborted) {
        // A deleted or disconnected conversation must not be resurrected.
        await agent.request("session.close", { sessionId: result.sessionId }, 5000).catch(() => {});
        throw new Error(aborted);
      }
      if (result.profile?.id) {
        conv.harnessProfileId = result.profile.id;
        conv.harnessProfileRevision = result.profile.revision || conv.harnessProfileRevision || null;
      }
      if (typeof result.profile?.credentialRef === "string" && result.profile.credentialRef) {
        conv.harnessCredentialRef = result.profile.credentialRef;
      }
      if (!resumed && conv.nativeSessionId) {
        this.pushSystemMessage(
          conv,
          t("The old session could not be resumed, so a new remote session was created; {note}.", {
            note: t(CONTEXT_CARRY_ON_SEND_NOTE),
          }),
        );
      }
      // A resumed native session keeps whatever history it already knows; a
      // freshly created one knows nothing, so its profile must re-inject it.
      conv.nativeSessionId = resumed
        ? result.nativeSessionId || conv.nativeSessionId || null
        : result.nativeSessionId || null;
      if (!resumed) {
        // A fresh native session has not received the hidden continuation
        // instruction yet, so allow one for the new session.
        conv.continuationInstructionSent = false;
      }
      setNativeSessionEntry(conv, profileId, {
        nativeSessionId: conv.nativeSessionId,
        watermark: resumed ? storedWatermark : 0,
        harnessKind: conv.harnessKind || storedEntry?.harnessKind || null,
      });
      if (Array.isArray(result.configOptions)) {
        conv.configOptions = await restoreConversationConfigOptions(
          agent,
          result.sessionId,
          savedConfigOptions,
          result.configOptions,
        );
        const restoreAborted = startupError();
        if (restoreAborted) {
          await agent.request("session.close", { sessionId: result.sessionId }, 5000).catch(() => {});
          throw new Error(restoreAborted);
        }
      }
      conv.agentInfo = result.agentInfo || null;
      conv.status = "idle";
      conv.statusText = null;
      clearConversationError(conv);
      // Preserve the startup claim, including a cancellation while awaiting the Host.
      const entry = Object.assign(state || {}, {
        ...sessionComposerState(rt, result, conv.configOptions),
        hostSessionId: result.sessionId,
        turnId: null,
        running: false,
        bridgeId: result.bridge?.id || null,
        profileId,
        nativeSessionFresh: !resumed,
      });
      this.runtime.set(conv.id, entry);
      this.publishPeerCapabilities(conv);
      this.flush();
      this.emitState();
      return result.sessionId;
    } catch (error) {
      if (startupError()) throw error;
      conv.status = "error";
      conv.statusText = null;
      setConversationError(conv, error, this.locale);
      this.flush();
      this.emitState();
      throw error;
    }
  }

  pushSystemMessage(conv, text) {
    const message = { id: randomUUID(), role: "system", text, at: nowIso() };
    conv.messages.push(message);
    this.noteMessageCount(conv, conv.messages.length);
    this.persistMessages(conv, [message]);
    this.emitConversationMessage(conv.id, message);
  }

  async connectSession(conversationId) {
    if (isPeerConversationId(conversationId)) {
      return this.connectSharedSession(conversationId);
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    return this.startConversationSession(conv);
  }

  /**
   * Read a fresh config-option catalog from the conversation's Harness using a
   * disposable session. The live session is left alone unless a refresh
   * actually replaces it.
   */
  async probeConversationHarnessOptions(conv, rt) {
    const harness = (rt.info?.harnesses || []).find((item) => item && item.id === conv.harnessId);
    if (!harness?.available) {
      return { ok: false, error: t("The specified Harness instance is unavailable") };
    }
    const local = isLocalProfile(rt.profile);
    const home = rt.info?.home || (local ? homedir() : "");
    if (!home) return { ok: false, error: t("The Host did not report its home directory") };
    const cwd = `${home.replace(/[\\/]+$/, "")}/.acp-remote/session-options`;
    if ((this.draftOptionProbes ?? 0) >= 4) {
      return { ok: false, error: t("Too many Harness option requests. Try again in a moment.") };
    }
    // Existing conversations stay on their bound Profile; fall back to the
    // Profile a resumed session would bind to so legacy state also matches.
    let profileBinding;
    if (conv.harnessProfileId) {
      const identity = this.harnessProfileIdentity(conv.profileId, harness, conv.harnessId);
      const bound = profilesForScope(
        this.state.harnessProfiles,
        profileScopeKey(identity),
      ).find((item) => item.id === conv.harnessProfileId);
      profileBinding = {
        id: conv.harnessProfileId,
        revision: conv.harnessProfileRevision || null,
        credentialRef:
          conv.harnessCredentialRef ||
          bound?.credentialRef ||
          defaultCredentialRef(identity),
      };
    } else {
      profileBinding = this.harnessProfileBinding(conv.profileId, harness);
    }
    this.draftOptionProbes = (this.draftOptionProbes ?? 0) + 1;
    let session;
    try {
      const sessionEnv = await this.harnessEnvForConversation(rt, conv.harnessId);
      session = await rt.agent.request(
        "session.create",
        sessionCreateParams(
          {
            harnessId: conv.harnessId,
            local,
            envAllow: conv.envAllow,
            harnessProfileId: profileBinding.id,
            harnessProfileRevision: profileBinding.revision,
            harnessCredentialRef: profileBinding.credentialRef,
          },
          { cwd, clientBridge: false },
          sessionEnv,
        ),
        SESSION_CREATE_TIMEOUT_MS,
      );
      const basePromptCapabilities = baseSessionPromptCapabilities(rt, session);
      return {
        ok: true,
        configOptions: cloneConfigOptions(session.configOptions),
        promptCapabilities: effectivePromptCapabilities(
          basePromptCapabilities,
          session.configOptions,
        ),
      };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    } finally {
      if (session?.sessionId) {
        await rt.agent.request("session.close", { sessionId: session.sessionId }, 10000).catch(() => {});
      }
      this.draftOptionProbes -= 1;
    }
  }

  /**
   * Re-read a conversation's Harness config options (model catalog, reasoning
   * efforts, permissions, commands) by reconnecting its Harness session. The
   * native session is resumed, so history is preserved; saved selections are
   * re-applied when the Harness still advertises them.
   */
  async refreshConversationOptions(conversationId) {
    if (isPeerConversationId(conversationId)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (this.deletingConversations.has(conv)) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    const existing = this.runtime.get(conv.id);
    if (existing?.running) return { ok: false, error: t("The current turn is still running") };
    if (existing?.starting || conv.status === "starting") {
      return { ok: false, error: t("The current conversation is starting; please wait") };
    }
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Host is not connected; reconnect to the server first") };
    }
    const currentRuntime = this.runtime.get(conv.id);
    const probe = await this.probeConversationHarnessOptions(conv, rt);
    if (!probe.ok) return { ok: false, error: probe.error };
    const sameShape = configOptionsShape(probe.configOptions) === configOptionsShape(conv.configOptions);
    const capsChanged =
      Boolean(currentRuntime?.promptCapabilities) &&
      JSON.stringify(probe.promptCapabilities || null) !==
        JSON.stringify(currentRuntime.promptCapabilities || null);
    if (sameShape && !capsChanged) {
      return { ok: true };
    }
    // The probe yields to the Host; a turn, a reconnect or a deletion may have
    // started while it was running. Do not replace a session that is no longer
    // the idle one we inspected.
    if (this.deletingConversations.has(conv) || this.findConversation(conv.id) !== conv) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    const current = this.runtime.get(conv.id);
    if (current?.running) return { ok: false, error: t("The current turn is still running") };
    if (current?.starting || conv.status === "starting") {
      return { ok: false, error: t("The current conversation is starting; please wait") };
    }
    if (rt.status !== "online" || !rt.agent || this.connectionFor(conv.profileId)?.agent !== rt.agent) {
      return { ok: false, error: t("Host is not connected; reconnect to the server first") };
    }
    const hostSessionId = current?.hostSessionId || existing?.hostSessionId;
    if (hostSessionId) {
      await rt.agent.request("session.close", { sessionId: hostSessionId }, 10000).catch(() => {});
    }
    this.runtime.delete(conv.id);
    this.endedHostSessionIds.delete(conv.id);
    return this.startConversationSession(conv);
  }

  /**
   * One-click recovery for an interrupted conversation: reconnect its Host if
   * needed, resume the native session, and retry the interrupted turn upstream:
   * native generation continuation when advertised, otherwise the Host sends a
   * hidden continuation instruction after the interrupted history (falling back
   * to a visible short continuation prompt on old Hosts), or send the supplied
   * text. The hidden instruction is only sent once per interruption chain;
   * later continuations can only retry natively without adding another message.
   */
  async continueConversation(conversationId, text = "") {
    if (isPeerConversationId(conversationId)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (this.deletingConversations.has(conv)) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    const existing = this.runtime.get(conv.id);
    if (existing?.running) return { ok: false, error: t("The current turn is still running") };
    if (existing?.starting || conv.status === "starting") {
      return { ok: false, error: t("The current conversation is starting; please wait") };
    }
    const customText = typeof text === "string" ? text.trim() : "";
    const continuationExhausted =
      conv.continuationUnavailable === true ||
      (conv.error &&
        (conv.errorInfo?.kind === "continuation-unavailable" ||
          isContinuationUnavailableError(conv.error, conv.errorCode)));
    if (!customText && continuationExhausted) {
      return {
        ok: false,
        error: t(
          "The previous request cannot be continued automatically. Send a new message or start a new conversation.",
        ),
      };
    }
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      if (rt?.status === "connecting") {
        return { ok: false, error: t("This server is already connecting") };
      }
      const profile = this.state.profiles.find((item) => item.id === conv.profileId);
      if (!profile) return { ok: false, error: t("Not connected to a server") };
      const connected = await this.connectProfile(profile);
      if (!connected.ok) return connected;
    }
    const blocked = this.conversationBlockedReason(conv);
    if (blocked) return { ok: false, error: blocked };
    const shouldPrompt = Boolean(customText) || Boolean(conv.interrupted);
    if (!shouldPrompt) return this.startConversationSession(conv);
    return this.startConversationSession(conv, {
      ...(customText ? { text: customText, attachments: [] } : { continuation: true }),
    });
  }

  /**
   * Build the continuation instruction sent when a Harness has no native
   * "continue interrupted work" primitive. It asks the model to resume from
   * where it stopped instead of replaying the original user prompt (which
   * would be a retry). When the native session had to be recreated, carry the
   * local history first so the model has the interrupted context.
   */
  buildContinuationPromptText(conv, freshSession = false) {
    const instruction = t("Continue");
    if (!freshSession) return instruction;
    const messages = Array.isArray(conv?.messages) ? conv.messages : [];
    const historyContext = buildContextInjection(messages, currentProfileWatermark(conv));
    return historyContext ? `${historyContext}\n\n${instruction}` : instruction;
  }

  async sendPrompt(conversationId, text, attachments = []) {
    if (isPeerConversationId(conversationId)) {
      return this.sendSharedPrompt(conversationId, text, attachments);
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (typeof text !== "string" || (!text.trim() && !attachments.length)) {
      return { ok: false, error: t("Message cannot be empty") };
    }
    return this.startConversationSession(conv, { text, attachments });
  }

  /** A connect-only startup discovers commands and options without beginning a turn. */
  async startConversationSession(conv, prompt = null) {
    if (this.deletingConversations.has(conv)) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    const blocked = this.conversationBlockedReason(conv);
    if (blocked) return { ok: false, error: blocked };
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Host is not connected; reconnect to the server first") };
    }
    const existing = this.runtime.get(conv.id);
    if (existing?.running) return { ok: false, error: t("The current turn is still running") };
    if (existing?.starting || conv.status === "starting") {
      return { ok: false, error: t("The current conversation is starting; please wait") };
    }
    // Capture the submission time before session startup, which can take
    // longer for some workspaces. Only record it if a prompt is accepted.
    const submittedAt = prompt ? nowIso() : null;

    // Claim the conversation before ensureSession()'s first await so concurrent
    // connects, prompts and option changes cannot start duplicate sessions.
    // Existing runtime fields (hostSessionId/bridgeId) are kept so ensureSession
    // can still take its "live session" fast path.
    const startClaim = {
      ...(existing || {}),
      turnId: null,
      running: false,
      starting: true,
      cancelRequested: false,
      profileId: conv.profileId,
    };
    this.runtime.set(conv.id, startClaim);

    let pendingGitTurnId = null;
    try {
      const hostSessionId = await this.ensureSession(conv);
      const claimed = this.runtime.get(conv.id);
      if (claimed !== startClaim || this.deletingConversations.has(conv)) {
        return { ok: false, error: t("Conversation disconnected") };
      }
      if (claimed.cancelRequested) {
        // cancelTurn() was called while the session was starting: do not send
        // the prompt. Keep the now-live session idle for the next message.
        claimed.starting = false;
        delete claimed.cancelRequested;
        conv.cancelling = false;
        conv.statusText = null;
        if (conv.status === "starting") conv.status = "idle";
        this.flush();
        this.emitState();
        return { ok: false, error: t("Startup cancelled") };
      }
      if (!prompt) {
        claimed.starting = false;
        delete claimed.cancelRequested;
        return { ok: true };
      }
      const continuationRequested = prompt.continuation === true;
      const continuationSupported =
        continuationRequested && rt.info?.capabilities?.sessionContinue === true;
      const profileId = conv.profileId;
      const baseCount = conv.messages.length;
      const turnId = randomUUID();
      await this.beginTurnGitSnapshot(conv, turnId);
      pendingGitTurnId = turnId;
      const stillClaimed =
        claimed === this.runtime.get(conv.id) && !this.deletingConversations.has(conv);
      if (claimed.cancelRequested || !stillClaimed) {
        pendingGitTurnId = null;
        await this.discardTurnGitSnapshot(turnId);
        if (stillClaimed) {
          claimed.starting = false;
          delete claimed.cancelRequested;
          conv.cancelling = false;
          conv.statusText = null;
          if (conv.status === "starting") conv.status = "idle";
          this.flush();
          this.emitState();
        }
        return {
          ok: false,
          error: t(claimed.cancelRequested ? "Startup cancelled" : "Conversation disconnected"),
        };
      }
      if (continuationSupported) {
        const instructionAlreadySent = conv.continuationInstructionSent === true;
        const continuationText = instructionAlreadySent
          ? null
          : this.buildContinuationPromptText(conv, claimed.nativeSessionFresh === true);
        if (conv.interrupted) {
          const previousAssistant = conv.messages.findLast((message) => message?.role === "assistant");
          if (previousAssistant && !previousAssistant.turnStatus) {
            previousAssistant.turnStatus = "interrupted";
            delete previousAssistant.turnTiming;
            this.persistMessages(conv, [previousAssistant]);
          }
        }
        conv.updatedAt = nowIso();
        clearConversationError(conv);
        conv.cancelling = false;
        conv.unread = false;
        conv.interrupted = false;
        conv.continuationUnavailable = false;
        conv.status = "running";
        conv.statusText = t("Running…");
        const entry = this.runtime.get(conv.id) || startClaim;
        entry.starting = false;
        delete entry.cancelRequested;
        entry.hostSessionId = hostSessionId;
        entry.turnId = turnId;
        entry.running = true;
        entry.profileId = profileId;
        entry.baseCount = baseCount;
        entry.deferHistory = false;
        entry.continuation = true;
        entry.assistantId = null;
        if (continuationText) {
          // Once delivered to an interruption chain, never append a second
          // hidden/visible "继续" message; later continues may only retry the
          // native session.
          conv.continuationInstructionSent = true;
        }
        this.runtime.set(conv.id, entry);
        this.flush();
        // Flush the active snapshot so a quick continuation cannot finish
        // inside the same 40ms throttle window and hide the turn transition.
        this.emitState({ force: true });
        this.broadcastPeerEvent("conversation.changed", {
          conversationId: conv.id,
          lastUserMessageAt: conv.lastUserMessageAt,
        });
        this.emitPluginEvent("turn.started", {
          conversationId: conv.id,
          turnId,
          conversation: this.pluginConversationSnapshot(conv),
        });
        const profile = rt.profile;
        const agent = rt.agent;
        const continueParams = { sessionId: hostSessionId, turnId };
        if (continuationText) continueParams.text = continuationText;
        const promptPromise = agent.request(
          "session.continue",
          continueParams,
          PROMPT_IDLE_TIMEOUT_MS,
          { idle: true },
        );
        this.runTurn(
          conv.id,
          turnId,
          promptPromise,
          profile,
          agent,
          null,
          {
            continuation: true,
            allowContinuationFallback: !instructionAlreadySent,
          },
        ).catch(() => {});
        pendingGitTurnId = null;
        return { ok: true, turnId };
      }
      // Any interruption the Harness cannot continue upstream keeps the legacy
      // short continuation prompt (and the typed draft path is unchanged).
      const text = continuationRequested ? t("Continue") : prompt.text;
      const attachments = continuationRequested ? [] : prompt.attachments;
      const operation = /^\/(compact|goal)(?=\s|$)/i.exec(text)?.[1];
      if (operation && conv.agentInfo?.name === "deepseek-harness-acp" &&
          !claimed.availableCommands?.some(({ name }) => name === operation)) {
        throw new Error(
          t("The current DSH session does not provide /{operation}; the draft was kept and not sent to the model.", {
            operation,
          }),
        );
      }
      checkPromptCapabilities(claimed?.promptCapabilities, attachments);
      const watermark = currentProfileWatermark(conv);
      // Harness commands must stay at the start of the first ACP text block.
      // Delay any pending history until the next ordinary prompt.
      const commandName = /^\/([^\s/]+)(?:\s|$)/.exec(text)?.[1];
      const slashCommand = Boolean(commandName) || Boolean(claimed?.availableCommands?.some(
        ({ name }) => text === "/" + name || text.startsWith("/" + name + " "),
      ));
      const historyContext = slashCommand ? "" : buildContextInjection(conv.messages, watermark);
      const agentPrompt = historyContext ? `${historyContext}\n\n${text}` : text;
      const assistant = { id: randomUUID(), role: "assistant", blocks: [], at: nowIso() };
      const displayText = [text, ...attachments.map(({ name }) => "📎 " + name)].filter(Boolean).join("\n");
      const storedAttachments = attachments.length
        ? saveMessageAttachments(this.attachmentsDir, conv.id, attachments)
        : [];
      const firstUserTurn = !conv.messages.some((message) => message?.role === "user");
      const userMessage = {
        id: randomUUID(),
        role: "user",
        text: displayText,
        at: submittedAt,
        ...(storedAttachments.length ? { attachments: storedAttachments } : {}),
      };
      if (slashCommand) userMessage.slashCommand = true;
      if (conv.interrupted) {
        const previousAssistant = conv.messages.findLast((message) => message?.role === "assistant");
        if (previousAssistant && !previousAssistant.turnStatus) {
          previousAssistant.turnStatus = "interrupted";
          delete previousAssistant.turnTiming;
          this.persistMessages(conv, [previousAssistant]);
        }
      }
      conv.messages.push(userMessage, assistant);
      conv.lastUserMessageAt = userMessage.at;
      this.noteMessageCount(conv, conv.messages.length);
      this.emitConversationMessages(conv.id, [userMessage, assistant]);
      // The user message is durable immediately; the assistant message is
      // appended when the turn finishes (or on disconnect / quit).
      this.persistMessages(conv, [userMessage]);
      conv.updatedAt = nowIso();
      clearConversationError(conv);
      conv.cancelling = false;
      conv.unread = false;
      conv.interrupted = false;
      conv.continuationInstructionSent = false;
      conv.continuationUnavailable = false;
      conv.status = "running";
      conv.statusText = t("Running…");
      const entry = this.runtime.get(conv.id) || startClaim;
      entry.starting = false;
      delete entry.cancelRequested;
      entry.hostSessionId = hostSessionId;
      entry.turnId = turnId;
      entry.running = true;
      entry.profileId = profileId;
      entry.baseCount = baseCount;
      entry.deferHistory = slashCommand && watermark < baseCount;
      entry.continuation = false;
      entry.assistantId = assistant.id;
      this.runtime.set(conv.id, entry);
      this.flush();
      // Deliver the active snapshot before a fast turn can complete; the
      // renderer's completion notices rely on seeing the running period.
      this.emitState({ force: true });
      this.broadcastPeerEvent("conversation.changed", {
        conversationId: conv.id,
        lastUserMessageAt: conv.lastUserMessageAt,
      });
      this.emitPluginEvent("turn.started", {
        conversationId: conv.id,
        turnId,
        conversation: this.pluginConversationSnapshot(conv),
      });
      this.emitPluginEvent("message.completed", {
        conversationId: conv.id,
        turnId,
        firstUserTurn,
        conversation: this.pluginConversationSnapshot(conv),
        message: {
          id: userMessage.id,
          role: "user",
          text: userMessage.text,
          at: userMessage.at,
        },
      });

      const profile = rt.profile;
      const agent = rt.agent;
      const promptPromise = agent.request(
        "session.prompt",
        { sessionId: hostSessionId, text: agentPrompt, turnId, ...(attachments.length > 0 && { attachments }) },
        PROMPT_IDLE_TIMEOUT_MS,
        { idle: true },
      );
      this.runTurn(conv.id, turnId, promptPromise, profile, agent, assistant.id).catch(() => {});
      pendingGitTurnId = null;
      return { ok: true, turnId };
    } catch (error) {
      if (pendingGitTurnId) {
        await this.discardTurnGitSnapshot(pendingGitTurnId);
      }
      // Release the startup claim so the conversation is not stuck "starting".
      const entry = this.runtime.get(conv.id);
      if (entry === startClaim) {
        if (entry.hostSessionId) {
          entry.starting = false;
          delete entry.cancelRequested;
        } else {
          this.runtime.delete(conv.id);
        }
      }
      return { ok: false, error: errorMessage(error) };
    }
  }

  async runTurn(convId, turnId, promptPromise, profile, agent, assistantMessageId = null, options = {}) {
    const continuation = options.continuation === true;
    const allowContinuationFallback = options.allowContinuationFallback !== false;
    let promptError = null;
    let promptErrorCode = null;
    let stopReason = null;
    let turnUsage = null;
    try {
      const result = await promptPromise;
      stopReason = result?.stopReason ?? null;
      turnUsage = normalizeTurnUsage(result?.usage);
    } catch (error) {
      promptError = errorMessage(error);
      promptErrorCode = errorCodeOf(error);
    }
    const conv = this.findConversation(convId);
    if (!conv) {
      await this.discardTurnGitSnapshot(turnId);
      this.runtime.delete(convId);
      this.resolvePeerTurnWaiters(convId, { turnId, stopReason, error: null });
      return;
    }
    const entry = this.runtime.get(conv.id);
    if (entry && (entry.starting || (entry.turnId && entry.turnId !== turnId))) {
      // A newer turn now owns this conversation; the stale turn's result must
      // not overwrite its status/messages.
      await this.discardTurnGitSnapshot(turnId);
      this.resolvePeerTurnWaiters(conv.id, { turnId, stopReason, error: promptError || null });
      return;
    }
    const continuationUnavailableFailure =
      continuation &&
      !allowContinuationFallback &&
      Boolean(promptError) &&
      (promptErrorCode === "EACP_UNSUPPORTED" ||
        isContinuationUnavailableError(promptError, promptErrorCode));
    if (continuation && promptErrorCode === "EACP_UNSUPPORTED" && !entry?.assistantId) {
      if (allowContinuationFallback) {
        // No continuation path was possible for this session (for example an
        // old Host or no replayable prompt); fall back to the legacy short
        // continuation prompt without leaving a blank assistant message behind.
        await this.discardTurnGitSnapshot(turnId);
        if (entry && entry.turnId === turnId) {
          entry.running = false;
          entry.turnId = null;
          entry.starting = false;
          entry.continuation = false;
          delete entry.assistantId;
        }
        conv.status = "error";
        conv.interrupted = true;
        this.flush();
        this.emitState();
        const fallback = await this.startConversationSession(conv, {
          text: t("Continue"),
          attachments: [],
        });
        if (!fallback.ok) {
          setConversationError(conv, fallback.error || t("Failed to continue"), this.locale);
          this.flush();
          this.emitState();
        }
        return;
      }
      // The hidden continuation instruction was already sent once; keep the
      // interrupted state instead of appending another visible "继续".
    }
    if (entry && entry.turnId === turnId) {
      entry.running = false;
      entry.turnId = null;
      entry.starting = false;
    }
    const cancelled = stopReason === "cancelled" || stopReason === "canceled";
    conv.pendingPermission = null;
    clearPendingQuestions(conv);
    conv.cancelling = false;
    const completedAt = nowIso();
    conv.updatedAt = completedAt;
    if (continuation && !entry?.assistantId && !promptError) {
      // The continued request produced no streamed update before settling.
      const placeholder = { id: randomUUID(), role: "assistant", blocks: [], at: completedAt };
      conv.messages.push(placeholder);
      this.noteMessageCount(conv, conv.messages.length);
      this.emitConversationMessage(conv.id, placeholder);
      if (entry) entry.assistantId = placeholder.id;
    }
    const assistant =
      (assistantMessageId
        ? conv.messages.find((message) => message?.id === assistantMessageId)
        : null) ||
      (entry?.assistantId
        ? conv.messages.find((message) => message?.id === entry.assistantId)
        : null) ||
      conv.messages.findLast((message) => message?.role === "assistant");
    if (assistant && assistant.role === "assistant") {
      const outcome = cancelled ? "cancelled" : promptError ? "error" : "completed";
      assistant.turnStatus = outcome;
      if (turnUsage) assistant.turnUsage = turnUsage;
      if (outcome === "completed") {
        let startedAt = null;
        if (!continuation) {
          const assistantIndex = conv.messages.indexOf(assistant);
          for (let index = assistantIndex - 1; index >= 0; index -= 1) {
            if (conv.messages[index]?.role === "user") {
              startedAt = conv.messages[index].at;
              break;
            }
          }
        }
        const startMs = Date.parse(startedAt || assistant.at || "");
        const endMs = Date.parse(completedAt);
        const durationMs =
          Number.isFinite(startMs) && Number.isFinite(endMs)
            ? Math.max(0, Math.round(endMs - startMs))
            : 0;
        assistant.turnTiming = { completedAt, durationMs };
        await this.completeTurnGitChanges(conv, turnId, assistant);
      } else {
        delete assistant.turnTiming;
        await this.discardTurnGitSnapshot(turnId);
      }
    } else {
      await this.discardTurnGitSnapshot(turnId);
    }
    this.persistLatestAssistant(conv);
    if (cancelled) {
      this.pushSystemMessage(conv, t("Generation stopped for this turn."));
    }
    if (promptError) {
      let message = userFacingHarnessError(promptError, this.locale);
      if (/^internal error$/i.test(message.trim())) {
        message =
          t(
            "Internal error (Harness internal error; a common cause is that the server gateway does not support the currently selected model. Switch models below the input box, or create a new conversation)",
          );
      }
      conv.error = message;
      conv.errorCode = promptErrorCode;
      conv.errorInfo = classifyError(message, promptErrorCode, this.locale);
      const notice = t("Remote execution failed: {message}", { message });
      if (continuationUnavailableFailure) {
        conv.continuationUnavailable = true;
        // Repeated Continue clicks must not keep appending the same failure.
        if (!conv.messages.some((item) => item?.role === "system" && item?.text === notice)) {
          this.pushSystemMessage(conv, notice);
        }
      } else {
        conv.continuationUnavailable = false;
        this.pushSystemMessage(conv, notice);
      }
    } else {
      conv.continuationUnavailable = false;
    }
    if (!promptError && !cancelled && !entry?.deferHistory) {
      // The agent has now seen everything currently in the log. On failure or
      // cancellation the watermark stays put so the next send re-injects.
      const turnProfileId = entry?.profileId || conv.profileId;
      const prior = nativeSessionEntry(conv, turnProfileId);
      const nativeSessionId =
        turnProfileId === conv.profileId
          ? conv.nativeSessionId || prior?.nativeSessionId || null
          : prior?.nativeSessionId || null;
      setNativeSessionEntry(conv, turnProfileId, {
        nativeSessionId,
        watermark: conv.messages.length,
        harnessKind: prior?.harnessKind || (turnProfileId === conv.profileId ? conv.harnessKind : null) || null,
      });
    }
    if (continuation && !promptError && !cancelled) {
      conv.continuationInstructionSent = false;
      conv.continuationUnavailable = false;
    }
    if (entry?.pendingCompactionUsage) {
      // A compaction finished but the Harness never reported the new context
      // usage during this turn. Keep the old counters in storage, but stop
      // showing them as current until a later usage_update arrives.
      conv.contextUsageUnknown = true;
      delete entry.pendingCompactionUsage;
    }
    conv.status = promptError ? "error" : "idle";
    conv.interrupted = Boolean(promptError) && !continuationUnavailableFailure;
    if (!promptError && !cancelled) conv.unread = true;
    conv.statusText = null;
    conv.updatedAt = nowIso();
    this.flush();
    this.emitState();
    this.resolvePeerTurnWaiters(conv.id, { turnId, stopReason, error: promptError || null });
    this.broadcastPeerEvent("conversation.changed", { conversationId: conv.id });
    const conversation = this.pluginConversationSnapshot(conv);
    const assistantMessage = conv.messages.findLast((message) => message.role === "assistant");
    if (assistantMessage && !cancelled) {
      const text = Array.isArray(assistantMessage.blocks)
        ? assistantMessage.blocks
            .filter((block) => block?.type === "text")
            .map((block) => block.text || "")
            .join("")
        : assistantMessage.text || "";
      this.emitPluginEvent("message.completed", {
        conversationId: conv.id,
        turnId,
        conversation,
        message: {
          id: assistantMessage.id,
          role: "assistant",
          text,
          at: assistantMessage.at,
        },
      });
    }
    if (promptError) {
      this.emitPluginEvent("turn.failed", {
        conversationId: conv.id,
        turnId,
        error: promptError,
        conversation,
      });
    } else if (cancelled) {
      this.emitPluginEvent("turn.cancelled", {
        conversationId: conv.id,
        turnId,
        stopReason,
        conversation,
      });
    } else {
      this.emitPluginEvent("turn.completed", {
        conversationId: conv.id,
        turnId,
        stopReason,
        conversation,
      });
    }
  }

  applyUpdate(conv, turnId, update) {
    if (!update || typeof update !== "object") return;
    this.touchTurnWaiters?.(conv.id);
    if (update.sessionUpdate === "available_commands_update") {
      const session = this.runtime.get(conv.id);
      if (!session?.hostSessionId) return;
      const commands = commandSnapshot(update);
      if (commands.availableCommandsVersion < (session.availableCommandsVersion || 0)) return;
      Object.assign(session, commands);
      this.publishPeerCapabilities(conv);
      this.emitState();
      return;
    }
    // Tool payloads can be huge (file contents, command output). Bound them
    // once here so the stored message, peer broadcasts and renderer events
    // all stay small regardless of whether the Host already truncated them.
    update = sanitizeDisplayUpdate(update);
    if (update.sessionUpdate === "config_option_update") {
      if (Array.isArray(update.configOptions)) {
        conv.configOptions = cloneConfigOptions(update.configOptions);
        const entry = this.runtime.get(conv.id);
        if (entry?.basePromptCapabilities) {
          entry.promptCapabilities = effectivePromptCapabilities(
            entry.basePromptCapabilities,
            conv.configOptions,
          );
        }
      }
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      this.publishPeerCapabilities(conv);
      return;
    }
    if (update.sessionUpdate === "current_mode_update") {
      if (typeof update.currentModeId === "string") conv.currentModeId = update.currentModeId;
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      this.broadcastPeerEvent("session.event", { conversationId: conv.id, turnId: turnId || null, update });
      return;
    }
    if (conv.status !== "running" && conv.status !== "disconnected") return;
    if (!turnId) return;
    const entry = this.runtime.get(conv.id);
    if (!entry || entry.turnId !== turnId) return;
    this.broadcastPeerEvent("session.event", { conversationId: conv.id, turnId, update });
    let assistant = null;
    if (entry.assistantId) {
      assistant = conv.messages.find((message) => message.id === entry.assistantId);
    } else if (!entry.continuation) {
      assistant = conv.messages.findLast((m) => m.role === "assistant");
    }
    if (!assistant && entry.continuation) {
      // Upstream continuation starts without a local user message or assistant
      // placeholder; create the placeholder when the first update arrives.
      assistant = { id: randomUUID(), role: "assistant", blocks: [], at: nowIso() };
      conv.messages.push(assistant);
      this.noteMessageCount(conv, conv.messages.length);
      entry.assistantId = assistant.id;
      this.emitConversationMessage(conv.id, assistant);
    }
    if (!assistant) return;
    if (!Array.isArray(assistant.blocks)) assistant.blocks = [];
    const blocks = assistant.blocks;
    const compactionEvents = {};
    if (applyCompactionUpdate(blocks, update, compactionEvents)) {
      if (compactionEvents.compactionDone) entry.pendingCompactionUsage = true;
      conv.updatedAt = nowIso();
      this.emitConversationMessage(conv.id, assistant);
      return;
    }
    let delta = null;
    function appendText(type, text, limit) {
      const block = blocks.at(-1);
      if (block?.type !== type) {
        blocks.push({ type, text: truncateDisplayText(text, limit) });
        return;
      }
      const offset = block.text.length;
      appendBoundedText(block, "text", text, limit);
      if (offset + text.length <= limit) {
        delta = { type, index: blocks.length - 1, offset, text };
      }
    }

    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const image = normalizeReplyImageContent(update.content);
        if (image) {
          if (blocks.filter((item) => item.type === "image").length >= REPLY_IMAGE_MAX_COUNT) return;
          const saved = saveReplyImageBlock(
            this.attachmentsDir,
            conv.id,
            image,
            blocks.filter((item) => item.type === "image").length + 1,
          );
          if (!saved) return;
          blocks.push(saved);
          break;
        }
        const text = update.content?.text;
        if (typeof text !== "string" || !text) return;
        appendText("text", text, TEXT_BLOCK_LIMIT);
        break;
      }
      case "agent_thought_chunk": {
        const text = update.content?.text;
        if (typeof text !== "string" || !text) return;
        appendText("thought", text, THOUGHT_BLOCK_LIMIT);
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const toolCallId = update.toolCallId || "tool";
        let block = blocks.find((b) => b.type === "tool" && b.toolCallId === toolCallId);
        if (!block) {
          block = {
            type: "tool",
            toolCallId,
            title: t("Tool call"),
            status: "pending",
            kind: null,
            summary: null,
          };
          blocks.push(block);
        }
        if (typeof update.title === "string" && update.title) {
          block.title = prettyToolTitle(
            truncateDisplayText(update.title, TOOL_TITLE_LIMIT),
            update.rawInput ?? block.rawInput,
          );
        }
        if (typeof update.kind === "string") block.kind = update.kind;
        if (update.status) block.status = normalizeToolStatus(update.status);
        if (update.rawInput !== undefined) {
          block.rawInput = truncateDisplayText(
            typeof update.rawInput === "string" ? update.rawInput : safeJsonStringify(update.rawInput),
            TOOL_RAW_INPUT_LIMIT,
          );
        }
        const summary = toolSummary(update.content);
        if (summary) block.summary = truncateDisplayText(summary, TOOL_SUMMARY_LIMIT);
        break;
      }
      case "plan": {
        const entries = Array.isArray(update.entries)
          ? update.entries.slice(0, 200).map((e) => ({
              content: truncateDisplayText(typeof e.content === "string" ? e.content : "", 2000),
              priority: e.priority || "medium",
              status: e.status || "pending",
            }))
          : [];
        let plan = blocks.findLast((b) => b.type === "plan");
        if (plan) plan.entries = entries;
        else blocks.push({ type: "plan", entries });
        break;
      }
      case "usage_update": {
        const used = update.used;
        conv.usage = {
          contextUsed: used ?? null,
          contextSize: update.size ?? null,
          cost: update.cost ?? null,
        };
        if (typeof used === "number" && Number.isFinite(used) && used >= 0) {
          delete entry.pendingCompactionUsage;
          delete conv.contextUsageUnknown;
        }
        break;
      }
      default:
        return;
    }
    conv.updatedAt = nowIso();
    if (update.sessionUpdate !== "usage_update") {
      this.emitConversationMessage(conv.id, assistant, delta);
      // Streamed blocks only change updatedAt in the metadata. Publish it at
      // the next usage update or turn boundary instead of on every chunk.
      return;
    }
    this.save();
    this.emitState();
  }

  onHostNotification(profileId, msg) {
    const params = msg.params || {};
    if (msg.method === "harness.authProgress") {
      this.updateHarnessAuthProgress(profileId, params);
      return;
    }
    if (msg.method === "harness.installProgress") {
      this.updateHarnessInstallProgress(profileId, params);
      return;
    }
    if (typeof params.sessionId === "string" && params.sessionId) {
      const modelCall = this.modelSessions.get(
        modelSessionKey(profileId, params.sessionId),
      );
      if (modelCall) {
        this.handleModelSessionNotification(modelCall, msg, params);
        return;
      }
    }
    if (msg.method === "session.event") {
      const conv = this.conversationForHostSession(params.sessionId, profileId);
      if (conv) this.applyUpdate(conv, params.turnId, params.update);
      else if (params.update?.sessionUpdate === "available_commands_update" && typeof params.sessionId === "string") {
        const rt = this.connectionFor(profileId);
        if (!rt || rt.status !== "online") return;
        const pending = (rt.pendingCommands ??= new Map());
        const snapshot = commandSnapshot(params.update);
        if (snapshot.availableCommandsVersion < (pending.get(params.sessionId)?.availableCommandsVersion || 0)) return;
        pending.set(params.sessionId, snapshot);
        if (pending.size > 16) pending.delete(pending.keys().next().value);
      }
      return;
    }
    if (msg.method === "session.permission") {
      const conv = this.conversationForHostSession(params.sessionId, profileId);
      if (!conv) return;
      this.touchTurnWaiters?.(conv.id);
      conv.pendingPermission = {
        requestId: params.requestId,
        turnId: params.turnId,
        toolCall: sanitizePermissionToolCall(params.toolCall),
        options: Array.isArray(params.options) ? params.options : [],
      };
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      this.broadcastPeerEvent("session.permission", {
        conversationId: conv.id,
        turnId: params.turnId || null,
        requestId: conv.pendingPermission.requestId,
        toolCall: conv.pendingPermission.toolCall,
        options: conv.pendingPermission.options,
      });
      return;
    }
    if (msg.method === "session.question") {
      const conv = this.conversationForHostSession(params.sessionId, profileId);
      if (!conv) return;
      this.touchTurnWaiters?.(conv.id);
      const question = normalizePendingQuestion(params);
      if (!question) return;
      upsertPendingQuestion(conv, question);
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      this.broadcastPeerEvent("session.question", { conversationId: conv.id, ...question });
      return;
    }
    if (msg.method === "session.interactionClosed") {
      const conv = this.conversationForHostSession(params.sessionId, profileId);
      if (!conv) return;
      this.touchTurnWaiters?.(conv.id);
      let changed = false;
      if (conv.pendingPermission?.requestId === params.requestId) {
        conv.pendingPermission = null;
        changed = true;
      }
      if (
        Array.isArray(conv.pendingQuestions) &&
        conv.pendingQuestions.some((item) => item.requestId === params.requestId)
      ) {
        conv.pendingQuestions = conv.pendingQuestions.filter((item) => item.requestId !== params.requestId);
        changed = true;
      }
      if (!changed) return;
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      this.broadcastPeerEvent("session.interactionClosed", {
        conversationId: conv.id,
        requestId: params.requestId,
      });
      return;
    }
    if (msg.method === "session.exited") {
      const conv = this.conversationForHostSession(params.sessionId, profileId);
      if (conv) {
        const entry = this.runtime.get(conv.id);
        if (entry?.hostSessionId) this.endedHostSessionIds.set(conv.id, entry.hostSessionId);
        this.runtime.delete(conv.id);
        conv.pendingPermission = null;
        conv.cancelling = false;
        conv.statusText = null;
        clearPendingQuestions(conv);
        if (conv.status === "running") {
          this.markLatestAssistantTurnIncomplete(conv, "interrupted");
          if (!conv.error) {
            setConversationError(
              conv,
              {
                code: "EACP_DISCONNECTED",
                message: t("Harness process exited (code={code}, signal={signal})", {
                  code: params.code ?? "null",
                  signal: params.signal ?? "null",
                }),
              },
              this.locale,
            );
          }
          conv.interrupted = true;
          conv.status = "error";
        } else if (conv.status === "idle" || conv.status === "starting") {
          conv.status = "disconnected";
        }
        this.persistLatestAssistant(conv);
        this.flush();
        this.emitState();
        this.broadcastPeerEvent("session.exited", {
          conversationId: conv.id,
          code: params.code ?? null,
          signal: params.signal ?? null,
        });
      }
    }
  }

  conversationForHostSession(hostSessionId, profileId) {
    for (const conv of this.state.conversations) {
      if (profileId && conv.profileId !== profileId) continue;
      const rt = this.runtime.get(conv.id);
      if (rt?.hostSessionId === hostSessionId) return conv;
    }
    return null;
  }

  /**
   * Notifications from a temporary model session never reach conversations or
   * the renderer: collect assistant text, decline tool approvals/questions,
   * and ignore the rest.
   */
  handleModelSessionNotification(call, msg, params) {
    if (msg.method === "session.event") {
      if (params.update?.sessionUpdate === "agent_message_chunk") {
        const text = params.update.content?.text;
        if (typeof text === "string" && text) {
          call.text += text;
          if (call.text.length > PLUGIN_MODEL_RESPONSE_MAX_CHARS) {
            call.text = call.text.slice(0, PLUGIN_MODEL_RESPONSE_MAX_CHARS);
          }
        }
      }
      return;
    }
    if (msg.method === "session.permission") {
      const reject = Array.isArray(params.options)
        ? params.options.find(
            (option) => typeof option?.kind === "string" && /reject|deny/i.test(option.kind),
          )
        : null;
      void call.agent
        .request(
          "session.permissionReply",
          {
            sessionId: params.sessionId,
            requestId: params.requestId,
            optionId: reject?.optionId || null,
          },
          15_000,
        )
        .catch(() => {});
      return;
    }
    if (msg.method === "session.question") {
      void call.agent
        .request(
          "session.questionReply",
          {
            sessionId: params.sessionId,
            requestId: params.requestId,
            action: "decline",
          },
          15_000,
        )
        .catch(() => {});
      return;
    }
  }

  /**
   * A Host -> client RPC: the remote harness asked for a tool that must run on
   * computer A. The workspace is resolved from the bridged conversation so
   * both file tools and the shell stay inside that local workspace.
   */
  onHostRpc(agent, profileId, msg) {
    const { id, method, params } = msg;
    let workspace = null;
    let conversation = null;
    const bridgeId = params?.bridgeId;
    for (const conv of this.state.conversations) {
      if (conv.profileId !== profileId) continue;
      const entry = this.runtime.get(conv.id);
      if (entry?.bridgeId && entry.bridgeId === bridgeId) {
        workspace = conv.workspaceLocal;
        conversation = conv;
        break;
      }
    }
    handleBridgeRpc(
      method,
      params,
      () => workspace,
      {
        listNodes: () => this.listExecutionNodes(conversation),
        invokeNode: (input) => this.invokeNodeCapabilityForConversation(conversation, input),
      },
    )
      .then((result) => agent.sendRpcResult(id, result ?? null))
      .catch((error) => agent.sendRpcError(id, error));
  }

  listExecutionNodes(conversation) {
    if (!conversation || conversation.local !== true) {
      throw new Error(t("Execution nodes are available to local conversations only"));
    }
    return {
      nodes: this.network
        .nodes()
        .filter((node) => node.id !== this.network.identity.peerId)
        .map((node) => ({
          id: node.id,
          name: node.name,
          platform: node.platform,
          enabled: node.enabled !== false,
          capabilities: (node.capabilities || []).map((capability) => ({
            pluginId: capability.pluginId,
            id: capability.id,
            kind: capability.kind,
            title: capability.title,
            description: capability.description,
            ...(capability.version ? { version: capability.version } : {}),
            ...(capability.risk ? { risk: capability.risk } : {}),
            ...(capability.streaming ? { streaming: true } : {}),
            ...(capability.artifact ? { artifact: true } : {}),
            ...(capability.inputSchema ? { inputSchema: capability.inputSchema } : {}),
            ...(capability.outputSchema ? { outputSchema: capability.outputSchema } : {}),
          })),
        })),
    };
  }

  async invokeNodeCapabilityForConversation(conversation, input) {
    if (!conversation || conversation.local !== true) {
      throw new Error(t("Execution nodes are available to local conversations only"));
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error(t("Invalid node invocation"));
    }
    const nodeId = typeof input.nodeId === "string" ? input.nodeId.trim() : "";
    const capability = input.capability;
    if (!nodeId || !capability || typeof capability !== "object" || Array.isArray(capability)) {
      throw new Error(t("Node id and capability are required"));
    }
    if (typeof capability.pluginId !== "string" || typeof capability.id !== "string" || typeof capability.kind !== "string") {
      throw new Error(t("Invalid node capability reference"));
    }
    const node = this.network.nodes().find((entry) => entry.id === nodeId);
    if (!node || node.id === this.network.identity.peerId) throw new Error(t("Execution node not found"));
    const served = (node.capabilities || []).some(
      (entry) =>
        entry.pluginId === capability.pluginId && entry.id === capability.id && entry.kind === capability.kind,
    );
    if (!served) throw new Error(t("Capability is not served by this execution node"));
    if (node.enabled === false) throw new Error(t("Execution node is offline"));
    const request = input.request && typeof input.request === "object" && !Array.isArray(input.request)
      ? input.request
      : {};
    let networkSessionId = typeof conversation.networkSessionId === "string" ? conversation.networkSessionId : "";
    if (networkSessionId) {
      try {
        this.network.requireSession(networkSessionId);
      } catch {
        networkSessionId = "";
      }
    }
    if (!networkSessionId) {
      const session = this.network.createSession({
        title: conversation.title || "ACP Remote conversation",
        ownerNodeId: this.network.identity.peerId,
      });
      networkSessionId = session.id;
      conversation.networkSessionId = networkSessionId;
      conversation.updatedAt = nowIso();
      this.flush();
    }
    const slot = `node_${nodeId.slice(2)}_${capability.id}`.slice(0, 64);
    const session = this.network.requireSession(networkSessionId);
    const current = session.binding?.slots?.[slot];
    if (
      !current ||
      current.nodeId !== nodeId ||
      current.pluginId !== capability.pluginId ||
      current.capabilityId !== capability.id ||
      current.kind !== capability.kind
    ) {
      this.network.applyBinding({
        sessionId: networkSessionId,
        principalNodeId: this.network.identity.peerId,
        slots: {
          ...(session.binding?.slots || {}),
          [slot]: {
            nodeId,
            pluginId: capability.pluginId,
            capabilityId: capability.id,
            kind: capability.kind,
          },
        },
      });
    }
    return this.network.invokeCapability(networkSessionId, slot, request, { timeoutMs: input.timeoutMs });
  }

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  async cancelTurn(conversationId) {
    if (isPeerConversationId(conversationId)) return this.cancelSharedTurn(conversationId);
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (entry?.starting) {
      // The prompt has not been sent yet; sendPrompt() will observe the flag
      // after ensureSession() returns and abort before starting the turn.
      entry.cancelRequested = true;
      conv.cancelling = true;
      conv.statusText = t("Stopping…");
      this.emitState();
      this.broadcastPeerEvent("conversation.changed", { conversationId: conv.id });
      return { ok: true };
    }
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: t("No session is running") };
    try {
      await rt.agent.request("session.cancel", { sessionId: entry.hostSessionId }, 10000);
      conv.cancelling = true;
      conv.statusText = t("Stopping…");
      this.emitState();
      this.broadcastPeerEvent("conversation.changed", { conversationId: conv.id });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async replyPermission(conversationId, requestId, optionId) {
    if (isPeerConversationId(conversationId)) {
      return this.replySharedPermission(conversationId, requestId, optionId);
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: t("Session is not connected") };
    try {
      rt.agent.noteSessionActivity?.(entry.hostSessionId);
      this.touchTurnWaiters?.(conv.id);
      await rt.agent.request(
        "session.permissionReply",
        { sessionId: entry.hostSessionId, requestId, optionId: optionId || null },
        15000,
      );
      if (conv.pendingPermission?.requestId === requestId) conv.pendingPermission = null;
      this.emitState();
      this.broadcastPeerEvent("conversation.changed", { conversationId: conv.id });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async replyQuestion(conversationId, requestId, action, content) {
    if (isPeerConversationId(conversationId)) {
      return this.replySharedQuestion(conversationId, requestId, action, content);
    }
    if (action !== "accept" && action !== "decline" && action !== "cancel") {
      return { ok: false, error: t("Invalid answer action") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: t("Session is not connected") };
    if (!Array.isArray(conv.pendingQuestions) || !conv.pendingQuestions.some((q) => q.requestId === requestId)) {
      return { ok: false, error: t("The question request does not exist or has ended") };
    }
    try {
      rt.agent.noteSessionActivity?.(entry.hostSessionId);
      this.touchTurnWaiters?.(conv.id);
      await rt.agent.request(
        "session.questionReply",
        {
          sessionId: entry.hostSessionId,
          requestId,
          action,
          ...(action === "accept" ? { content: content && typeof content === "object" ? content : {} } : {}),
        },
        15000,
      );
      conv.pendingQuestions = conv.pendingQuestions.filter((q) => q.requestId !== requestId);
      conv.updatedAt = nowIso();
      this.save();
      this.emitState();
      this.broadcastPeerEvent("conversation.changed", { conversationId: conv.id });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async setOption(conversationId, configId, value) {
    if (isPeerConversationId(conversationId)) return this.setSharedOption(conversationId, configId, value);
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    let entry = this.runtime.get(conv.id);
    let rt = this.connectionFor(conv.profileId);
    if (!entry?.hostSessionId || !rt?.agent) {
      const connected = await this.connectSession(conversationId);
      if (!connected.ok) return connected;
      entry = this.runtime.get(conv.id);
      rt = this.connectionFor(conv.profileId);
    }
    if (!entry?.hostSessionId || !rt?.agent) return { ok: false, error: t("Session is not connected") };
    try {
      const result = await rt.agent.request(
        "session.setOption",
        { sessionId: entry.hostSessionId, configId, value },
        30000,
      );
      if (Array.isArray(result.configOptions)) conv.configOptions = result.configOptions;
      if (entry?.basePromptCapabilities) {
        entry.promptCapabilities = effectivePromptCapabilities(
          entry.basePromptCapabilities,
          conv.configOptions,
        );
      }
      const model = modelConfigOption(conv.configOptions);
      const reasoning = reasoningConfigOption(conv.configOptions);
      if (configId === model?.id || configId === reasoning?.id) {
        const preferences = modelAndReasoningDefaults(conv.configOptions);
        if (preferences.length) {
          const key = newConversationDefaultsKey(conv.profileId, conv.harnessId);
          this.state.newConversationDefaults[key] = preferences;
        }
        const harness = (rt.info?.harnesses || []).find((item) => item?.id === conv.harnessId);
        // Existing native sessions keep their Profile binding. The updated
        // route is persisted for future sessions through the active Profile.
        this.rememberHarnessProfile(conv.profileId, harness, conv.configOptions);
      }
      this.publishPeerCapabilities(conv);
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async markConversationRead(conversationId) {
    if (isPeerConversationId(conversationId)) {
      const conv = this.sharedConversations?.get?.(conversationId);
      if (!conv) return { ok: false, error: t("Conversation not found") };
      if (conv.unread) {
        conv.unread = false;
        this.emitState();
      }
      return { ok: true };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (conv.unread) {
      conv.unread = false;
      conv.updatedAt = nowIso();
      this.flush();
      this.emitState();
    }
    return { ok: true };
  }

  async setConversationPinned(conversationId, pinned) {
    const next = pinned === true;
    if (isPeerConversationId(conversationId)) {
      const conv = this.sharedConversations?.get?.(conversationId);
      if (!conv) return { ok: false, error: t("Conversation not found") };
      if (Boolean(conv.pinned) !== next) {
        conv.pinned = next;
        this.emitState();
      }
      return { ok: true };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (Boolean(conv.pinned) !== next) {
      conv.pinned = next;
      this.flush();
      this.emitState();
    }
    return { ok: true };
  }

  async deleteConversation(conversationId) {
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t(
          'Shared conversations are managed by the other computer and cannot be deleted here; unpair from "Nearby computers".',
        ),
      };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    // Plugins need the linked session identity to clean up external state
    // (for example archiving a SmartRouter session); capture it before the
    // conversation object disappears from state.
    const deletedSnapshot = this.pluginConversationSnapshot(conv);
    // A native plugin session can have both a user-created conversation and an
    // older auto-mirrored duplicate. Deleting either one removes the stale
    // plugin mirrors too, so the deleted session cannot reappear as a mirror
    // and the plugin's conversation.deleted handler sees that no conversation
    // for the native session remains.
    const staleMirrors = conv.nativeSessionId
      ? this.state.conversations.filter(
          (item) =>
            item &&
            item.id !== conv.id &&
            item.nativeSessionId === conv.nativeSessionId &&
            item.pluginId &&
            item.pluginId === conv.pluginId &&
            !item.pluginWorkspacePinned &&
            item.status !== "running" &&
            item.status !== "starting" &&
            !this.runtime.get(item.id)?.running &&
            !this.deletingConversations.has(item),
        )
      : [];
    this.deletingConversations.add(conv);
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    // The harness may already have exited (runtime cleared by session.exited);
    // remember its host session id so the Host can still be told to drop it.
    const hostSessionId = entry?.hostSessionId || this.endedHostSessionIds.get(conv.id);
    if (hostSessionId && rt?.agent) {
      await rt.agent.request("session.close", { sessionId: hostSessionId }, 10000).catch(() => {});
    }
    if (rt?.agent && usesWorkspaceMount(conv)) {
      await rt.agent.request("mount.remove", { mountPoint: conv.workspaceRemote }, 15000).catch(() => {});
    }
    for (const [turnId, snapshot] of [...this.gitTurnSnapshots]) {
      if (snapshot.conversationId !== conv.id) continue;
      this.gitTurnSnapshots.delete(turnId);
      void this.discardGitSnapshotDescriptor(snapshot);
    }
    this.removeTurnDiffStore(conversationId);
    this.runtime.delete(conv.id);
    this.endedHostSessionIds.delete(conv.id);
    this.messageCache.delete(conv.id);
    this.messageRevisions.delete(conv.id);
    for (const [key, pending] of [...this.pendingMessageEvents]) {
      if (pending.conversationId === conv.id) this.pendingMessageEvents.delete(key);
    }
    this.state.conversations = this.state.conversations.filter((c) => c.id !== conversationId);
    try {
      this.history.remove(conversationId);
    } catch {
      /* the log may not exist yet */
    }
    removeConversationAttachments(this.attachmentsDir, conversationId);
    for (const mirror of staleMirrors) {
      await this.removeStalePluginConversation(mirror);
    }
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
    this.emitPluginEvent("conversation.deleted", {
      conversationId,
      conversation: deletedSnapshot,
    });
    return { ok: true };
  }

  setConversationArchived(conversationId, archived) {
    if (isPeerConversationId(conversationId)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (archived && (conv.status === "running" || conv.status === "starting")) {
      return { ok: false, error: t("A running conversation cannot be archived") };
    }
    conv.archivedAt = archived ? new Date().toISOString() : null;
    const archiveTagId = "system:archived";
    const tagIds = new Set(Array.isArray(conv.tagIds) ? conv.tagIds : []);
    if (archived) tagIds.add(archiveTagId);
    else tagIds.delete(archiveTagId);
    conv.tagIds = [...tagIds];
    if (archived) conv.pinned = false;
    this.flush();
    this.emitState();
    return { ok: true };
  }

  setConversationTags(conversationId, tagIds) {
    if (isPeerConversationId(conversationId)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const requested = Array.isArray(tagIds) ? tagIds.filter((id) => typeof id === "string") : [];
    const valid = new Set(this.state.tags.map((tag) => tag.id));
    conv.tagIds = [...new Set(requested.filter((id) => valid.has(id)))];
    if (conv.archivedAt && !conv.tagIds.includes("system:archived")) conv.tagIds.push("system:archived");
    this.flush();
    this.emitState();
    this.emitPluginEvent("conversation.tags.changed", {
      conversationId,
      conversation: this.pluginConversationSnapshot(conv),
    });
    return { ok: true };
  }

  createConversationTag(name, color) {
    const normalized = normalizeTagName(name);
    if (!normalized) return { ok: false, error: t("Tag name cannot be empty") };
    if (this.state.tags.some((tag) => tag.name.toLocaleLowerCase() === normalized.toLocaleLowerCase())) {
      return { ok: false, error: t("A tag with this name already exists") };
    }
    const tag = normalizeTagDefinition({ name: normalized, color }, this.state.tags.length);
    this.state.tags.push(tag);
    this.flush();
    this.emitState();
    return { ok: true, tag };
  }

  updateConversationTag(tagId, patch = {}) {
    const tag = this.state.tags.find((item) => item.id === tagId);
    if (!tag) return { ok: false, error: t("Tag not found") };
    if (tag.system) return { ok: false, error: t("This tag is managed by the system") };
    const name = patch.name === undefined ? tag.name : normalizeTagName(patch.name);
    if (!name) return { ok: false, error: t("Tag name cannot be empty") };
    if (this.state.tags.some((item) => item.id !== tagId && item.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      return { ok: false, error: t("A tag with this name already exists") };
    }
    tag.name = name;
    if (patch.color !== undefined) tag.color = normalizeTagColor(patch.color);
    tag.updatedAt = new Date().toISOString();
    this.flush();
    this.emitState();
    return { ok: true };
  }

  deleteConversationTag(tagId) {
    const index = this.state.tags.findIndex((tag) => tag.id === tagId);
    if (index < 0) return { ok: false, error: t("Tag not found") };
    if (this.state.tags[index].system) return { ok: false, error: t("This tag is managed by the system") };
    this.state.tags.splice(index, 1);
    for (const conv of this.state.conversations) {
      if (Array.isArray(conv.tagIds)) conv.tagIds = conv.tagIds.filter((id) => id !== tagId);
    }
    this.flush();
    this.emitState();
    return { ok: true };
  }

  async renameConversation(conversationId, title) {
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("Shared conversations are managed by the other computer and cannot be renamed here"),
      };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const next = typeof title === "string" ? title.trim() : "";
    if (!next) return { ok: false, error: t("Conversation title cannot be empty") };
    if (next.length > 120) return { ok: false, error: t("Conversation title cannot exceed 120 characters") };
    if (conv.title === next) return { ok: true };
    conv.title = next;
    conv.titleSource = "manual";
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
    this.emitPluginEvent("conversation.renamed", {
      conversationId,
      title: next,
      titleSource: conv.titleSource,
    });
    return { ok: true };
  }

  /**
   * Fork a local conversation at a completed turn: create a new conversation
   * with the same harness/workspace/options and copy the transcript up to and
   * including the turn containing `messageId`. The new conversation starts
   * with a fresh native session so the next prompt receives the copied history
   * as background context instead of branching the old native session.
   */
  async forkConversation(conversationId, messageId) {
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("Shared conversations are managed by the other computer and cannot be forked here"),
      };
    }
    const source = this.findConversation(conversationId);
    if (!source) return { ok: false, error: t("Conversation not found") };
    if (this.isSharedConversation(source)) {
      return {
        ok: false,
        error: t("Shared conversations are managed by the other computer and cannot be forked here"),
      };
    }
    if (this.deletingConversations.has(source)) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    if (typeof messageId !== "string" || !messageId) {
      return { ok: false, error: t("The selected turn was not found") };
    }
    const messages = this.messageArrayFor(source);
    const anchorIndex = messages.findIndex((message) => message?.id === messageId);
    if (anchorIndex < 0) return { ok: false, error: t("The selected turn was not found") };
    let endIndex = messages.length;
    for (let index = anchorIndex + 1; index < messages.length; index += 1) {
      if (messages[index]?.role === "user") {
        endIndex = index;
        break;
      }
    }
    if (endIndex <= 0) return { ok: false, error: t("The selected turn was not found") };
    const live = this.runtime.get(source.id);
    if (live?.starting || source.status === "starting") {
      return { ok: false, error: t("The current conversation is starting; please wait") };
    }
    if (live?.running || source.status === "running") {
      const lastUserIndex = messages.findLastIndex((message) => message?.role === "user");
      if (endIndex > lastUserIndex) {
        return { ok: false, error: t("The current turn is still running") };
      }
    }
    const baseTitle =
      (typeof source.title === "string" && source.title.trim()) || t("New conversation");
    const title = t("{title} (fork)", { title: baseTitle }).slice(0, 120);
    const created = await this.createConversation({
      harnessId: source.harnessId,
      profileId: source.profileId,
      localWorkspace: source.workspaceLocal,
      remoteWorkspace: source.workspaceRemote,
      filesSide: source.filesSide,
      envAllow: source.envAllow,
      title,
    });
    if (!created.ok) return created;
    const conv = this.findConversation(created.id);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    try {
      const forkedMessages = messages.slice(0, endIndex).map((message) => structuredClone(message));
      for (const message of forkedMessages) {
        if (message && typeof message === "object" && "turnChanges" in message) {
          delete message.turnChanges;
        }
      }
      const attachmentIds = [];
      for (const message of forkedMessages) {
        for (const attachment of message.attachments || []) {
          if (attachment?.id) attachmentIds.push(attachment.id);
        }
        for (const block of message.blocks || []) {
          if (block?.attachmentId) attachmentIds.push(block.attachmentId);
        }
      }
      copyConversationAttachments(this.attachmentsDir, source.id, conv.id, attachmentIds);
      this.writeConversationLog(conv, forkedMessages);
      this.setConversationHistory(conv, forkedMessages);
      const lastUser = [...forkedMessages].reverse().find((message) => message.role === "user");
      if (lastUser?.at) conv.lastUserMessageAt = lastUser.at;
      conv.updatedAt = nowIso();
      if (typeof source.pluginId === "string" && source.pluginId) conv.pluginId = source.pluginId;
      if (typeof source.pluginConnectionId === "string" && source.pluginConnectionId) {
        conv.pluginConnectionId = source.pluginConnectionId;
      }
      if (source.pluginWorkspacePinned) conv.pluginWorkspacePinned = true;
      const marker = normalizeConversationMarker(source.marker);
      if (marker) conv.marker = marker;
      const rt = this.connectionFor(conv.profileId);
      const entry = this.runtime.get(conv.id);
      if (
        entry?.hostSessionId &&
        rt?.agent &&
        Array.isArray(source.configOptions) &&
        source.configOptions.length
      ) {
        conv.configOptions = await restoreConversationConfigOptions(
          rt.agent,
          entry.hostSessionId,
          source.configOptions,
          conv.configOptions,
        );
      }
    } catch (error) {
      await this.deleteConversation(conv.id).catch(() => {});
      return { ok: false, error: errorMessage(error) };
    }
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
    return { ok: true, id: conv.id };
  }

  /** Where a conversation's workspace files can be read from right now. */
  workspaceReadContext(conv) {
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (!conv.local && normalizeFilesSide(conv.filesSide) === "B") {
      const rt = this.connectionFor(conv.profileId);
      if (!rt || rt.status !== "online" || !rt.agent) {
        return {
          ok: false,
          error: t(
            'This conversation\'s workspace is on server "{origin}", which is currently disconnected; reconnect before viewing files',
            { origin: this.conversationOriginName(conv) },
          ),
        };
      }
      return { ok: true, remote: true, agent: rt.agent, root: conv.workspaceRemote };
    }
    const root = conv.workspaceLocal || (conv.local ? conv.workspaceRemote : "");
    if (typeof root !== "string" || !root) {
      return { ok: false, error: t("This conversation has no readable workspace directory") };
    }
  return { ok: true, remote: false, root };
  }

  /**
   * List workspace files for a draft conversation that has not been created
   * yet (so @-mentions work in the new-conversation composer). Reads the local
   * workspace directly, asks the target Host for files on server B, or asks a
   * paired computer about a shared workspace.
   */
  async listDraftWorkspaceFiles(scope, relativePath = "") {
    if (!scope || typeof scope !== "object") {
      return { ok: false, error: t("Missing workspace") };
    }
    const requested = typeof relativePath === "string" ? relativePath : "";
    if (typeof scope.peerId === "string" && scope.peerId && typeof scope.workspaceId === "string" && scope.workspaceId) {
      if (!this.peerClient?.isConnected(scope.peerId)) {
        return {
          ok: false,
          error: t("The other computer is offline; only cached history is available. Reconnect to continue."),
        };
      }
      try {
        const result = await this.peerClient.request(
          scope.peerId,
          "workspace.list",
          { workspaceId: scope.workspaceId, path: requested },
          30000,
        );
        return {
          ok: true,
          path: result?.path ?? "",
          entries: Array.isArray(result?.entries) ? result.entries : [],
        };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    const workspacePath = typeof scope.workspacePath === "string" ? scope.workspacePath.trim() : "";
    if (!workspacePath) return { ok: true, path: "", entries: [] };
    if (!scope.local && normalizeFilesSide(scope.filesSide) === "B") {
      const profileId = scope.profileId || this.state.activeProfileId;
      const rt = profileId ? this.connectionFor(profileId) : null;
      if (!rt || rt.status !== "online" || !rt.agent) {
        return {
          ok: false,
          error: t(
            'This conversation\'s workspace is on server "{origin}", which is currently disconnected; reconnect before viewing files',
            { origin: this.conversationOriginName({ profileId }) },
          ),
        };
      }
      try {
        const result = await rt.agent.request(
          "workspace.list",
          { root: workspacePath, path: requested },
          30000,
        );
        return {
          ok: true,
          path: result?.path ?? "",
          entries: Array.isArray(result?.entries) ? result.entries : [],
        };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    try {
      const result = await listWorkspaceDirectory(workspacePath, requested);
      return { ok: true, path: result.path, entries: result.entries };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async listWorkspaceFiles(conversationId, relativePath = "") {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (isPeerConversationId(conversationId)) {
      return this.listSharedWorkspaceFiles(conversationId, relativePath);
    }
    const ctx = this.workspaceReadContext(this.findConversation(conversationId));
    if (!ctx.ok) return ctx;
    try {
      const requested = typeof relativePath === "string" ? relativePath : "";
      if (ctx.remote) {
        const result = await ctx.agent.request(
          "workspace.list",
          { root: ctx.root, path: requested },
          30000,
        );
        return {
          ok: true,
          path: result?.path ?? "",
          entries: Array.isArray(result?.entries) ? result.entries : [],
        };
      }
      const result = await listWorkspaceDirectory(ctx.root, requested);
      return { ok: true, path: result.path, entries: result.entries };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async readWorkspaceFile(conversationId, relativePath) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (isPeerConversationId(conversationId)) {
      return this.readSharedWorkspaceFile(conversationId, relativePath);
    }
    if (typeof relativePath !== "string" || !relativePath.trim()) {
      return { ok: false, error: t("Missing file path") };
    }
    const ctx = this.workspaceReadContext(this.findConversation(conversationId));
    if (!ctx.ok) return ctx;
    try {
      if (ctx.remote) {
        const file = await ctx.agent.request(
          "workspace.read",
          { root: ctx.root, path: relativePath },
          30000,
        );
        return { ok: true, file };
      }
      const file = await readWorkspaceEntry(ctx.root, relativePath);
      return { ok: true, file };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /**
   * Resolve the workspace alongside its Git source. Files on A run the local
   * read-only Git helpers; files on B use the Host RPCs when the Host
   * advertises `capabilities.workspaceGit`; shared peer workspaces are not
   * covered by the Beta13 experimental Git view yet.
   */
  workspaceGitContext(conversationId) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("This Git view is not supported for shared workspaces yet"),
      };
    }
    const conv = this.findConversation(conversationId);
    const ctx = this.workspaceReadContext(conv);
    if (!ctx.ok) return ctx;
    if (ctx.remote) {
      const rt = this.connectionFor(conv.profileId);
      if (rt?.info?.capabilities?.workspaceGit !== true) {
        return {
          ok: false,
          error: t(
            "This server's Host does not support Git view; reconnect to update the Host",
          ),
        };
      }
    }
    return ctx;
  }

  workspaceGitCacheKey(conversationId, ctx, root = ctx.root) {
    const conv = this.findConversation(conversationId);
    return ctx.remote
      ? `remote:${conv?.profileId || ""}:${root}`
      : `local:${root}`;
  }

  workspaceGitCacheEntry(key) {
    let entry = this.gitCache.get(key);
    if (!entry) {
      entry = { status: null, statusAt: 0, refs: null, refsAt: 0, log: new Map() };
      this.gitCache.set(key, entry);
      while (this.gitCache.size > GIT_CACHE_MAX_WORKSPACES) {
        const oldest = this.gitCache.keys().next().value;
        if (oldest === undefined) break;
        this.gitCache.delete(oldest);
      }
    }
    return entry;
  }

  async getWorkspaceGitLocations(conversationId, options = {}) {
    const ctx = this.workspaceGitContext(conversationId);
    if (!ctx.ok) return ctx;
    const fresh = options?.fresh === true;
    const key = this.workspaceGitCacheKey(conversationId, ctx);
    if (fresh) {
      this.gitLocationsCache.delete(key);
    } else {
      const cached = this.gitLocationsCache.get(key);
      if (cached && Date.now() - cached.at < GIT_LOCATIONS_CACHE_TTL_MS) {
        return { ok: true, locations: cached.locations, truncated: cached.truncated };
      }
    }
    try {
      let locations;
      let truncated = false;
      if (ctx.remote) {
        const conv = this.findConversation(conversationId);
        const rt = this.connectionFor(conv?.profileId);
        if (rt?.info?.capabilities?.workspaceGitLocations === true) {
          const result = await ctx.agent.request(
            "workspace.gitLocations",
            { root: ctx.root },
            30000,
          );
          const normalized = normalizeGitLocationsResponse(result);
          locations = normalized.locations;
          truncated = normalized.truncated;
        } else {
          locations = [
            {
              id: ".",
              name: basename(ctx.root) || ctx.root,
              relativePath: "",
              root: ctx.root,
              kind: "repo",
            },
          ];
          truncated = false;
        }
      } else {
        const result = await getGitLocations(ctx.root);
        locations = Array.isArray(result?.locations) ? result.locations : [];
        truncated = result?.truncated === true;
      }
      this.gitLocationsCache.set(key, { locations, truncated, at: Date.now() });
      while (this.gitLocationsCache.size > GIT_CACHE_MAX_WORKSPACES) {
        const oldest = this.gitLocationsCache.keys().next().value;
        if (oldest === undefined) break;
        this.gitLocationsCache.delete(oldest);
      }
      return { ok: true, locations, truncated };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async resolveWorkspaceGitTarget(conversationId, options = {}) {
    const ctx = this.workspaceGitContext(conversationId);
    if (!ctx.ok) return ctx;
    const locationId = options?.locationId;
    if (locationId === undefined || locationId === null) {
      return { ok: true, ctx, root: ctx.root };
    }
    if (typeof locationId !== "string" || !locationId) {
      return { ok: false, error: t("Git repository location not found") };
    }
    const result = await this.getWorkspaceGitLocations(conversationId);
    if (!result.ok) return result;
    const location = (Array.isArray(result.locations) ? result.locations : []).find(
      (item) => item && item.id === locationId,
    );
    if (!location) {
      return { ok: false, error: t("Git repository location not found") };
    }
    return { ok: true, ctx, root: location.root, location };
  }

  async getWorkspaceGitStatus(conversationId, options = {}) {
    const target = await this.resolveWorkspaceGitTarget(conversationId, options);
    if (!target.ok) return target;
    const { ctx, root } = target;
    const fresh = options?.fresh === true;
    const key = this.workspaceGitCacheKey(conversationId, ctx, root);
    if (fresh) {
      this.gitCache.delete(key);
    } else {
      const cached = this.gitCache.get(key);
      if (cached?.status && Date.now() - cached.statusAt < GIT_OVERVIEW_CACHE_TTL_MS) {
        return { ok: true, status: cached.status };
      }
    }
    try {
      const status = ctx.remote
        ? await ctx.agent.request("workspace.gitStatus", { root }, 30000)
        : await getGitStatus(root);
      const entry = this.workspaceGitCacheEntry(key);
      entry.status = status;
      entry.statusAt = Date.now();
      return { ok: true, status };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async getWorkspaceGitRefs(conversationId, options = {}) {
    const target = await this.resolveWorkspaceGitTarget(conversationId, options);
    if (!target.ok) return target;
    const { ctx, root } = target;
    const conv = this.findConversation(conversationId);
    if (ctx.remote) {
      const rt = this.connectionFor(conv?.profileId);
      if (rt?.info?.capabilities?.workspaceGitRefs !== true) {
        return { ok: true, refs: [] };
      }
    }
    const fresh = options?.fresh === true;
    const key = this.workspaceGitCacheKey(conversationId, ctx, root);
    if (fresh) {
      this.gitCache.delete(key);
    } else {
      const cached = this.gitCache.get(key);
      if (cached?.refs && Date.now() - cached.refsAt < GIT_REFS_CACHE_TTL_MS) {
        return { ok: true, refs: cached.refs };
      }
    }
    try {
      const result = ctx.remote
        ? await ctx.agent.request("workspace.gitRefs", { root }, 30000)
        : await getGitRefs(root);
      const refs = Array.isArray(result?.refs) ? result.refs : [];
      const entry = this.workspaceGitCacheEntry(key);
      entry.refs = refs;
      entry.refsAt = Date.now();
      return { ok: true, refs };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async getWorkspaceGitLog(conversationId, options = {}) {
    const target = await this.resolveWorkspaceGitTarget(conversationId, options);
    if (!target.ok) return target;
    const { ctx, root } = target;
    const conv = this.findConversation(conversationId);
    const fresh = options?.fresh === true;
    const ref = typeof options?.ref === "string" && options.ref ? options.ref : "";
    if (ref && ctx.remote) {
      const rt = this.connectionFor(conv?.profileId);
      if (rt?.info?.capabilities?.workspaceGitRefs !== true) {
        return {
          ok: false,
          error: t(
            "This server's Host does not support Git view; reconnect to update the Host",
          ),
        };
      }
    }
    const params = {
      skip: options && Number.isFinite(Number(options.skip)) ? Math.trunc(Number(options.skip)) : 0,
      limit: options && Number.isFinite(Number(options.limit)) ? Math.trunc(Number(options.limit)) : 50,
    };
    if (ref) params.ref = ref;
    const key = this.workspaceGitCacheKey(conversationId, ctx, root);
    const logCacheKey = `${ref}:${params.skip}:${params.limit}`;
    if (fresh) {
      this.gitCache.delete(key);
    } else {
      const cached = this.gitCache.get(key)?.log?.get(logCacheKey);
      if (cached && Date.now() - cached.at < GIT_OVERVIEW_CACHE_TTL_MS) {
        return cached.result;
      }
    }
    try {
      const result = ctx.remote
        ? await ctx.agent.request("workspace.gitLog", { root, ...params }, 30000)
        : await getGitLog(root, params);
      const normalized = {
        ok: true,
        commits: Array.isArray(result?.commits) ? result.commits : [],
        hasMore: result?.hasMore === true,
        nextSkip: Number.isInteger(result?.nextSkip) ? result.nextSkip : params.skip,
      };
      const entry = this.workspaceGitCacheEntry(key);
      entry.log.set(logCacheKey, { result: normalized, at: Date.now() });
      while (entry.log.size > GIT_CACHE_MAX_LOG_PAGES) {
        const oldest = entry.log.keys().next().value;
        if (oldest === undefined) break;
        entry.log.delete(oldest);
      }
      return normalized;
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async getWorkspaceGitCommit(conversationId, hash, options = {}) {
    const target = await this.resolveWorkspaceGitTarget(conversationId, options);
    if (!target.ok) return target;
    const { ctx, root } = target;
    try {
      const commit = ctx.remote
        ? await ctx.agent.request("workspace.gitShow", { root, hash }, 30000)
        : await getGitCommit(root, hash);
      return { ok: true, commit };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async getWorkspaceGitDiff(conversationId, request = {}, options = {}) {
    const target = await this.resolveWorkspaceGitTarget(conversationId, options);
    if (!target.ok) return target;
    const { ctx, root } = target;
    try {
      const payload = {
        scope: request?.scope,
        path: request?.path,
      };
      if (typeof request?.oldPath === "string" && request.oldPath) payload.oldPath = request.oldPath;
      if (typeof request?.hash === "string" && request.hash) payload.hash = request.hash;
      const diff = ctx.remote
        ? await ctx.agent.request("workspace.gitDiff", { root, ...payload }, 30000)
        : await getGitDiff(root, payload);
      return { ok: true, diff };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  async runGitSnapshotTasks(items, worker, limit = GIT_TURN_SNAPSHOT_CONCURRENCY) {
    const results = new Array(items.length).fill(null);
    let next = 0;
    const run = async () => {
      while (true) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        try {
          results[index] = await worker(items[index], index);
        } catch {
          results[index] = null;
        }
      }
    };
    const workers = [];
    for (let index = 0; index < Math.min(limit, items.length); index += 1) {
      workers.push(run());
    }
    await Promise.all(workers);
    return results;
  }

  async discardGitSnapshotLocation(snapshot, location) {
    if (!snapshot || !location || !location.token) return;
    try {
      if (snapshot.source === "remote") {
        const rt = this.connectionFor(snapshot.profileId);
        await rt?.agent?.request(
          "workspace.gitTurnDiscard",
          { root: location.root, token: location.token },
          5000,
        );
      } else {
        await discardGitTurnSnapshot(location.token);
      }
    } catch {
      /* best-effort cleanup */
    }
  }

  async beginTurnGitSnapshot(conv, turnId) {
    if (!conv || typeof turnId !== "string" || !turnId) return null;
    if (this.gitTurnSnapshots.has(turnId)) return this.gitTurnSnapshots.get(turnId);
    const ctx = this.workspaceGitContext(conv.id);
    if (!ctx.ok) return null;
    if (ctx.remote) {
      const rt = this.connectionFor(conv.profileId);
      if (rt?.info?.capabilities?.workspaceGitTurns !== true) return null;
    }
    try {
      const locationsResult = await this.getWorkspaceGitLocations(conv.id);
      if (!locationsResult.ok) return null;
      const locations = (Array.isArray(locationsResult.locations)
        ? locationsResult.locations
        : []
      ).slice(0, GIT_TURN_MAX_LOCATIONS);
      if (!locations.length) return null;
      const results = await this.runGitSnapshotTasks(locations, async (location) => {
        if (ctx.remote) {
          const result = await ctx.agent.request(
            "workspace.gitTurnBegin",
            { root: location.root },
            15000,
          );
          if (!result || typeof result.token !== "string" || !result.token) return null;
          return {
            locationId: location.id,
            name: location.name,
            relativePath: location.relativePath,
            kind: location.kind,
            root: location.root,
            token: result.token,
          };
        }
        const result = await beginGitTurnSnapshot(location.root);
        if (!result || typeof result.token !== "string" || !result.token) return null;
        return {
          locationId: location.id,
          name: location.name,
          relativePath: location.relativePath,
          kind: location.kind,
          root: location.root,
          token: result.token,
        };
      });
      const snapshots = results.filter(Boolean);
      if (!snapshots.length) return null;
      const snapshot = {
        conversationId: conv.id,
        turnId,
        source: ctx.remote ? "remote" : "local",
        ...(ctx.remote ? { profileId: conv.profileId } : {}),
        locations: snapshots,
      };
      this.gitTurnSnapshots.set(turnId, snapshot);
      return snapshot;
    } catch {
      return null;
    }
  }

  async discardGitSnapshotDescriptor(snapshot) {
    if (!snapshot) return;
    const locations = Array.isArray(snapshot.locations) ? snapshot.locations : [];
    for (const location of locations) {
      await this.discardGitSnapshotLocation(snapshot, location);
    }
  }

  async discardTurnGitSnapshot(turnId) {
    if (typeof turnId !== "string" || !turnId) return;
    const snapshot = this.gitTurnSnapshots.get(turnId);
    if (!snapshot) return;
    this.gitTurnSnapshots.delete(turnId);
    await this.discardGitSnapshotDescriptor(snapshot);
  }

  async completeTurnGitChanges(conv, turnId, assistant) {
    const snapshot = this.gitTurnSnapshots.get(turnId);
    if (!snapshot) return null;
    this.gitTurnSnapshots.delete(turnId);
    if (!assistant || assistant.role !== "assistant") {
      await this.discardGitSnapshotDescriptor(snapshot);
      return null;
    }
    try {
      if (snapshot.source === "remote") {
        const rt = this.connectionFor(snapshot.profileId);
        if (!rt?.agent || rt.info?.capabilities?.workspaceGitTurns !== true) {
          await this.discardGitSnapshotDescriptor(snapshot);
          return null;
        }
      }
      const locations = Array.isArray(snapshot.locations) ? snapshot.locations : [];
      const results = await this.runGitSnapshotTasks(locations, async (location) => {
        try {
          let result;
          if (snapshot.source === "remote") {
            const rt = this.connectionFor(snapshot.profileId);
            if (!rt?.agent) return null;
            result = await rt.agent.request(
              "workspace.gitTurnFinish",
              { root: location.root, token: location.token },
              20000,
            );
          } else {
            result = await finishGitTurnSnapshot(location.root, location.token);
          }
          const normalized = normalizeGitTurnSnapshotResult(result);
          if (normalized.fileCount <= 0) return null;
          return { location, ...normalized };
        } catch {
          await this.discardGitSnapshotLocation(snapshot, location);
          return null;
        }
      });
      const changed = results.filter(Boolean);
      if (!changed.length) return null;
      let diff;
      if (locations.length <= 1) {
        const only = changed[0];
        diff = {
          turnId,
          files: only.files,
          fileCount: only.fileCount,
          filesTruncated: only.filesTruncated,
          additions: only.additions,
          deletions: only.deletions,
          patch: only.patch,
          patchTruncated: only.patchTruncated,
        };
      } else {
        const perLocation = changed.map(({ location, ...normalized }) => ({
          locationId: location.locationId,
          name: location.name,
          relativePath: location.relativePath,
          ...(location.kind ? { kind: location.kind } : {}),
          files: normalized.files,
          fileCount: normalized.fileCount,
          filesTruncated: normalized.filesTruncated,
          additions: normalized.additions,
          deletions: normalized.deletions,
          patch: normalized.patch,
          patchTruncated: normalized.patchTruncated,
        }));
        diff = {
          turnId,
          files: perLocation.flatMap((location) => location.files),
          fileCount: perLocation.reduce((sum, location) => sum + location.fileCount, 0),
          filesTruncated: perLocation.some((location) => location.filesTruncated),
          additions: perLocation.reduce((sum, location) => sum + location.additions, 0),
          deletions: perLocation.reduce((sum, location) => sum + location.deletions, 0),
          patch: perLocation.map((location) => location.patch).join(""),
          patchTruncated: perLocation.some((location) => location.patchTruncated),
          locations: perLocation,
        };
      }
      assistant.turnChanges = {
        turnId,
        fileCount: diff.fileCount,
        additions: diff.additions,
        deletions: diff.deletions,
      };
      this.storeTurnDiff(conv.id, turnId, diff);
      return diff;
    } catch {
      await this.discardGitSnapshotDescriptor(snapshot);
      return null;
    }
  }

  turnDiffDirForConversation(conversationId) {
    const hash = createHash("sha256")
      .update(`conversation:${String(conversationId)}`)
      .digest("hex");
    return join(this.gitTurnDiffDir, hash);
  }

  turnDiffFileFor(conversationId, turnId) {
    const hash = createHash("sha256").update(String(turnId)).digest("hex");
    return join(this.turnDiffDirForConversation(conversationId), `${hash}.json`);
  }

  storeTurnDiff(conversationId, turnId, diff) {
    const cacheKey = `${conversationId}\u0000${turnId}`;
    this.gitTurnDiffs.set(cacheKey, diff);
    while (this.gitTurnDiffs.size > GIT_TURN_DIFF_MEMORY_MAX) {
      const oldest = this.gitTurnDiffs.keys().next().value;
      if (oldest === undefined) break;
      this.gitTurnDiffs.delete(oldest);
    }
    try {
      const dir = this.turnDiffDirForConversation(conversationId);
      mkdirSync(dir, { recursive: true });
      const file = this.turnDiffFileFor(conversationId, turnId);
      const version =
        Array.isArray(diff?.locations) && diff.locations.length > 0 ? 2 : 1;
      writeFileSync(file, JSON.stringify({ version, conversationId, turnId, diff }));
      const files = readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const path = join(dir, name);
          let mtime = 0;
          try {
            mtime = statSync(path).mtimeMs;
          } catch {
            /* ignore */
          }
          return { path, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const extra of files.slice(GIT_TURN_DIFF_FILES_KEPT)) {
        try {
          rmSync(extra.path, { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* the in-memory cache still works when disk persistence fails */
    }
  }

  removeTurnDiffStore(conversationId) {
    const prefix = `${conversationId}\u0000`;
    for (const key of [...this.gitTurnDiffs.keys()]) {
      if (key.startsWith(prefix)) this.gitTurnDiffs.delete(key);
    }
    try {
      rmSync(this.turnDiffDirForConversation(conversationId), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  async getWorkspaceGitTurnDiff(conversationId, turnId) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("This Git view is not supported for shared workspaces yet"),
      };
    }
    if (typeof turnId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(turnId)) {
      return { ok: false, error: t("This turn's changes are no longer available") };
    }
    if (!this.findConversation(conversationId)) {
      return { ok: false, error: t("Conversation not found") };
    }
    const cacheKey = `${conversationId}\u0000${turnId}`;
    const cached = this.gitTurnDiffs.get(cacheKey);
    if (cached) return { ok: true, diff: cached };
    try {
      const raw = readFileSync(this.turnDiffFileFor(conversationId, turnId), "utf8");
      const parsed = JSON.parse(raw);
      const source = parsed?.diff;
      if (
        parsed?.conversationId !== conversationId ||
        parsed?.turnId !== turnId ||
        !source ||
        typeof source !== "object" ||
        source.turnId !== turnId ||
        !Array.isArray(source.files) ||
        typeof source.patch !== "string"
      ) {
        throw new Error("invalid turn diff");
      }
      const count = (value) =>
        typeof value === "number" && Number.isFinite(value) && value >= 0
          ? Math.floor(value)
          : 0;
      const locations = normalizePersistedTurnDiffLocations(source.locations);
      const diff = {
        turnId,
        files: source.files,
        fileCount: count(source.fileCount),
        filesTruncated: source.filesTruncated === true,
        additions: count(source.additions),
        deletions: count(source.deletions),
        patch: source.patch,
        patchTruncated: source.patchTruncated === true,
        ...(locations ? { locations } : {}),
      };
      this.gitTurnDiffs.set(cacheKey, diff);
      while (this.gitTurnDiffs.size > GIT_TURN_DIFF_MEMORY_MAX) {
        const oldest = this.gitTurnDiffs.keys().next().value;
        if (oldest === undefined) break;
        this.gitTurnDiffs.delete(oldest);
      }
      return { ok: true, diff };
    } catch {
      return { ok: false, error: t("This turn's changes are no longer available") };
    }
  }

  /**
   * Resolve a workspace file to a local absolute path for "Reveal in folder".
   * Files living on a server or the paired computer cannot be revealed in the
   * local file manager.
   */
  async resolveWorkspaceFileForReveal(conversationId, relativePath) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t(
          "This workspace is on the other computer and cannot be shown in the local file manager",
        ),
      };
    }
    if (typeof relativePath !== "string" || !relativePath.trim()) {
      return { ok: false, error: t("Missing file path") };
    }
    const ctx = this.workspaceReadContext(this.findConversation(conversationId));
    if (!ctx.ok) return ctx;
    if (ctx.remote) {
      return {
        ok: false,
        error: t(
          "This workspace is on a remote server and cannot be shown in the local file manager",
        ),
      };
    }
    try {
      const target = await resolveWorkspaceFilePath(ctx.root, relativePath);
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  /**
   * Read a stored copy of a message attachment for the right preview sidebar.
   * Only ids referenced by a message of this conversation are readable.
   */
  async readMessageAttachment(conversationId, attachmentId) {
    if (typeof conversationId !== "string" || !conversationId) {
      return { ok: false, error: t("Missing conversation") };
    }
    if (typeof attachmentId !== "string" || !attachmentId) {
      return { ok: false, error: t("Missing attachment") };
    }
    if (isPeerConversationId(conversationId)) {
      const ids = parsePeerConversationId(conversationId);
      const conv = this.sharedConversations?.get?.(conversationId);
      if (!ids || !conv) return { ok: false, error: t("The shared conversation does not exist") };
      if (!this.peerClient?.isConnected(ids.peerId)) {
        return {
          ok: false,
          error: t("The other computer ({name}) is offline, so shared files cannot be read", {
            name: conv.shared?.peerName || t("the other computer"),
          }),
        };
      }
      try {
        const result = await this.peerClient.request(
          ids.peerId,
          "conversation.attachment",
          { conversationId: ids.convId, attachmentId },
          30000,
        );
        return result?.ok ? result : { ok: false, error: result?.error || t("Attachment not found") };
      } catch (error) {
        return { ok: false, error: errorMessage(error) };
      }
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    let metadata = null;
    for (const message of conv.messages) {
      const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
      const match =
        attachments.find((item) => item && item.id === attachmentId) ||
        (Array.isArray(message?.blocks)
          ? message.blocks.find(
              (block) => block?.type === "image" && block.attachmentId === attachmentId,
            )
          : null);
      if (match) {
        metadata =
          match.type === "image"
            ? {
                id: match.attachmentId,
                name: match.name || "image",
                mimeType: match.mimeType,
                size: match.size,
              }
            : match;
        break;
      }
    }
    if (!metadata) return { ok: false, error: t("Attachment not found") };
    try {
      const file = readStoredAttachment(this.attachmentsDir, conversationId, metadata);
      return { ok: true, file };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }

  pluginConversationSnapshot(conv) {
    return {
      id: conv.id,
      title: conv.title,
      titleSource: conv.titleSource || "manual",
      profileId: conv.profileId || null,
      local: Boolean(conv.local),
      harnessId: conv.harnessId || null,
      harnessKind: conv.harnessKind || null,
      harnessProfileId: conv.harnessProfileId || null,
      harnessProfileRevision: conv.harnessProfileRevision || null,
      harnessCredentialRef: conv.harnessCredentialRef || null,
      harnessProvider: conv.harnessProvider || null,
      harnessModel: conv.harnessModel || null,
      nativeSessionId: conv.nativeSessionId || null,
      pluginId: conv.pluginId || null,
      pluginConnectionId: conv.pluginConnectionId || null,
      marker: normalizeConversationMarker(conv.marker),
      workspaceLocal: conv.workspaceLocal || null,
      workspaceRemote: conv.workspaceRemote || null,
    };
  }

  emitPluginEvent(name, payload) {
    try {
      this.pluginManager.emitEvent(name, payload);
    } catch {
      /* plugin failures must not break the core */
    }
  }

  /** Install or refresh the official Windows execution-node agent over SSH. */
  async bootstrapWindowsNode(pluginId, input = {}) {
    if (pluginId !== "official.ssh-node-transport") {
      throw new Error("Only the official SSH node plugin can bootstrap a Windows execution node");
    }
    const host = typeof input.host === "string" ? input.host.trim() : "";
    const user = typeof input.user === "string" ? input.user.trim() : "";
    if (!host || !user) throw new Error("SSH host and Windows user are required");
    const scriptCandidates = [
      process.resourcesPath ? join(process.resourcesPath, "windows-node-agent", "deploy-windows-node.mjs") : "",
      join(CONTROLLER_ROOT, "scripts", "deploy-windows-node.mjs"),
    ].filter(Boolean);
    const scriptPath = scriptCandidates.find((candidate) => existsSync(candidate));
    if (!scriptPath) throw new Error("The Windows node deployment helper is not installed");
    const args = [scriptPath, "--host", host, "--user", user];
    const addArg = (flag, value) => {
      if (typeof value === "string" && value.trim()) args.push(flag, expandUserPath(value.trim()));
    };
    if (Number(input.port) > 0) args.push("--port", String(Number(input.port)));
    addArg("--identity-file", input.identityFile);
    addArg("--known-hosts-file", input.knownHostsFile);
    addArg("--host-key-alias", input.hostKeyAlias);
    addArg("--workspace", input.workspace);
    addArg("--remote-root", input.remoteRoot);
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: CONTROLLER_ROOT,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      const stdout = [];
      const stderr = [];
      let settled = false;
      const finish = (value, error = null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        finish(null, new Error("Windows node deployment timed out"));
      }, 180_000);
      child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
      child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
      child.once("error", (error) => finish(null, error));
      child.once("close", (code) => {
        const output = Buffer.concat(stdout).toString("utf8");
        const errorOutput = Buffer.concat(stderr).toString("utf8");
        if (code !== 0) {
          finish(null, new Error(errorOutput.trim() || output.trim() || `Windows node deployment failed with code ${code}`));
          return;
        }
        const nodeId = output.match(/nodeId:\s*(p_[0-9a-f]{16})/i)?.[1] || "";
        const publicKey = output.match(/publicKey:\s*([^\s]+)/i)?.[1] || "";
        if (!nodeId || !publicKey) {
          finish(null, new Error(`Windows node deployment did not return an identity. Output was:\n${output}`));
          return;
        }
        finish({ ok: true, nodeId, publicKey, stdout: output, stderr: errorOutput });
      });
    });
    return result;
  }

  /**
   * Core calls made by plugins through the extension host. The plugin id is
   * supplied by the host process and is trusted only within the current
   * trusted-plugin model.
   */
  async handlePluginCall(pluginId, method, params) {
    const input = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    if (method === "network.bootstrapNode") return this.bootstrapWindowsNode(pluginId, input);
    if (
      (typeof method === "string" && method.startsWith("network.")) ||
      (typeof method === "string" && method.startsWith("trust."))
    ) {
      return this.network.handlePluginCall(pluginId, method, input);
    }
    if (method === "conversations.rename") {
      const conversationId = typeof input.conversationId === "string" ? input.conversationId : "";
      const title = typeof input.title === "string" ? input.title : "";
      return this.renameConversationByPlugin(pluginId, conversationId, title);
    }
    if (method === "conversations.list") {
      return {
        tags: this.state.tags.map((tag) => ({ ...tag })),
        conversations: this.state.conversations.map((conv) => ({
          id: conv.id,
          title: conv.title,
          titleSource: conv.titleSource || "manual",
          profileId: conv.profileId,
          harnessId: conv.harnessId,
          harnessKind: conv.harnessKind,
          harnessLabel: conv.harnessLabel || null,
          nativeSessionId: conv.nativeSessionId || null,
          pluginId: conv.pluginId || null,
          pluginConnectionId: conv.pluginConnectionId || null,
          pluginWorkspacePinned: Boolean(conv.pluginWorkspacePinned),
          marker: normalizeConversationMarker(conv.marker),
          workspaceLocal: conv.workspaceLocal || null,
          workspaceRemote: conv.workspaceRemote || null,
          configOptions: Array.isArray(conv.configOptions) ? conv.configOptions : [],
          status: conv.status,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt,
          messageCount: this.conversationMessageCount(conv) ?? 0,
          tagIds: Array.isArray(conv.tagIds) ? [...conv.tagIds] : [],
          archivedAt: conv.archivedAt || null,
        })),
      };
    }
    if (method === "tags.list") {
      return { tags: this.state.tags.map((tag) => ({ ...tag })) };
    }
    if (method === "tags.create") {
      return this.createConversationTag(input.name, input.color);
    }
    if (method === "conversations.tags.set") {
      const conversationId = typeof input.conversationId === "string" ? input.conversationId : "";
      return this.setConversationTags(conversationId, input.tagIds);
    }
    if (method === "conversations.sync") {
      return this.syncPluginConversations(pluginId, input);
    }
    if (method === "conversations.create") {
      return this.createConversationFromTemplate(input);
    }
    if (method === "conversations.send") {
      return this.sendPromptByPlugin(input);
    }
    if (method === "conversations.remove") {
      const conversationId = typeof params.conversationId === "string" ? params.conversationId : "";
      return this.removePluginConversation(pluginId, conversationId);
    }
    if (method === "models.complete") {
      return this.completeWithConversationHarness(input);
    }
    if (method === "secrets.get") {
      return this.pluginManager.getSecret(pluginId, input.key);
    }
    if (method === "secrets.set") {
      if (typeof input.key !== "string" || !input.key) throw new Error(t("Missing secret name"));
      if (typeof input.value !== "string") throw new Error(t("Secret value must be a string"));
      this.pluginManager.setSecret(pluginId, input.key, input.value);
      return true;
    }
    if (method === "secrets.delete") {
      this.pluginManager.deleteSecret(pluginId, input.key);
      return true;
    }
    if (method === "storage.get") {
      return this.pluginManager.getStorage(pluginId, input.key);
    }
    if (method === "storage.set") {
      return this.pluginManager.setStorage(pluginId, input.key, input.value);
    }
    if (method === "storage.delete") {
      this.pluginManager.deleteStorage(pluginId, input.key);
      return true;
    }
    throw new Error(t("Unknown plugin core call: {method}", { method: String(method) }));
  }

  /**
   * Plugin core call: create a fresh conversation from an existing local
   * conversation's harness/workspace configuration. The template only provides
   * settings; creation runs through the normal createConversation validation
   * and session startup path (Host connection, Harness availability, workspace
   * checks, ...). Shared/peer conversations are rejected because their
   * configuration is managed by the other computer.
   */
  async createConversationFromTemplate(params) {
    const rawTemplateId = params.templateConversationId;
    const templateConversationId = typeof rawTemplateId === "string" ? rawTemplateId.trim() : "";
    if (!templateConversationId) {
      return { ok: false, error: t("Missing template conversation ID") };
    }
    if (
      templateConversationId.length > CONVERSATION_ID_MAX_CHARS ||
      hasForbiddenControlChars(templateConversationId)
    ) {
      return { ok: false, error: t("Invalid conversation ID") };
    }
    if (isPeerConversationId(templateConversationId)) {
      return { ok: false, error: t("Shared conversations cannot be used as templates") };
    }
    const template = this.findConversation(templateConversationId);
    if (!template || this.isSharedConversation(template)) {
      return { ok: false, error: t("Template conversation not found") };
    }
    if (this.deletingConversations.has(template)) {
      return { ok: false, error: t("Template conversation is being deleted") };
    }
    let title;
    if (params.title !== undefined && params.title !== null) {
      if (typeof params.title !== "string") {
        return { ok: false, error: t("Conversation title must be a string") };
      }
      if (params.title.length > PLUGIN_CREATE_TITLE_MAX_CHARS) {
        return { ok: false, error: t("Conversation title cannot exceed 500 characters") };
      }
      if (hasForbiddenControlChars(params.title)) {
        return { ok: false, error: t("Conversation title contains invalid characters") };
      }
      title = params.title;
    }
    if (typeof template.harnessId !== "string" || !template.harnessId) {
      return { ok: false, error: t("Template conversation has no Harness") };
    }
    const result = await this.createConversation({
      harnessId: template.harnessId,
      profileId: template.profileId,
      localWorkspace: template.workspaceLocal,
      remoteWorkspace: template.workspaceRemote,
      filesSide: template.filesSide,
      envAllow: template.envAllow,
      title,
    });
    if (result.ok) return { ok: true, conversationId: result.id };
    return {
      ok: false,
      error: result.error || t("Unable to create the conversation"),
      ...(result.id ? { conversationId: result.id } : {}),
    };
  }

  /**
   * Plugin core call: send a prompt into an existing conversation through the
   * normal sendPrompt path, so running/deleted/not-found/new-session checks and
   * title/event behavior stay exactly the same as for the UI. The call resolves
   * once the prompt has been accepted (which may include session startup); the
   * turn itself continues and reports through plugin events.
   */
  async sendPromptByPlugin(params) {
    const rawConversationId = params.conversationId;
    const conversationId = typeof rawConversationId === "string" ? rawConversationId.trim() : "";
    if (!conversationId) {
      return { ok: false, error: t("Missing conversation ID") };
    }
    if (
      conversationId.length > CONVERSATION_ID_MAX_CHARS ||
      hasForbiddenControlChars(conversationId)
    ) {
      return { ok: false, error: t("Invalid conversation ID") };
    }
    const text = params.text;
    if (typeof text !== "string") {
      return { ok: false, error: t("Message content must be a string") };
    }
    if (text.length > PLUGIN_PROMPT_MAX_CHARS) {
      return { ok: false, error: t("Message content is too long") };
    }
    if (hasForbiddenControlChars(text, { multiline: true })) {
      return { ok: false, error: t("Message content contains invalid characters") };
    }
    return this.sendPrompt(conversationId, text);
  }

  /**
   * Plugin core call: ask the conversation's Harness for one model completion.
   * A disposable Harness session is started in a temporary working directory,
   * so the completion does not add messages to the conversation, expose the
   * user's workspace to title generation, or use any provider credentials that
   * the core would have to store itself. The conversation's Harness supplies
   * its configured default model; `params.model` overrides the model when the
   * Harness exposes a model config option and accepts that value. `params.harnessId`
   * can select another Harness on the same Host (for example a model pinned to a
   * specific Harness by the calling plugin); otherwise the conversation's
   * Harness is used.
   */
  async completeWithConversationHarness(params) {
    const input = params && typeof params === "object" && !Array.isArray(params) ? params : {};
    const conversationId =
      typeof input.conversationId === "string" ? input.conversationId.trim() : "";
    if (!conversationId) return { ok: false, error: t("Missing conversation ID") };
    if (
      conversationId.length > CONVERSATION_ID_MAX_CHARS ||
      hasForbiddenControlChars(conversationId)
    ) {
      return { ok: false, error: t("Invalid conversation ID") };
    }
    if (isPeerConversationId(conversationId)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    if (!prompt.trim()) return { ok: false, error: t("Model prompt must not be empty") };
    if (prompt.length > PLUGIN_MODEL_PROMPT_MAX_CHARS) {
      return {
        ok: false,
        error: t("Model prompt cannot exceed {max} characters", {
          max: PLUGIN_MODEL_PROMPT_MAX_CHARS,
        }),
      };
    }
    const explicitModel = typeof input.model === "string" ? input.model.trim() : "";
    if (explicitModel.length > PLUGIN_MODEL_ID_MAX_CHARS) {
      return {
        ok: false,
        error: t("Model ID cannot exceed {max} characters", { max: PLUGIN_MODEL_ID_MAX_CHARS }),
      };
    }
    const requestedHarnessId =
      typeof input.harnessId === "string" ? input.harnessId.trim() : "";
    if (
      requestedHarnessId.length > PLUGIN_MODEL_HARNESS_ID_MAX_CHARS ||
      hasForbiddenControlChars(requestedHarnessId)
    ) {
      return { ok: false, error: t("Invalid Harness ID") };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (this.isSharedConversation(conv)) {
      return { ok: false, error: t("Shared conversations are managed by the other computer") };
    }
    if (this.deletingConversations.has(conv)) {
      return { ok: false, error: t("Conversation is being deleted") };
    }
    const convHarnessId =
      typeof conv.harnessId === "string" ? conv.harnessId.trim() : "";
    if (!requestedHarnessId && !convHarnessId) {
      return { ok: false, error: t("The conversation has no Harness") };
    }
    const rt = this.connectionFor(conv.profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Host is not connected; reconnect to the server first") };
    }
    const harness = requestedHarnessId
      ? (rt.info?.harnesses || []).find(
          (item) => item && (item.id === requestedHarnessId || item.kind === requestedHarnessId),
        )
      : (rt.info?.harnesses || []).find((item) => item && item.id === convHarnessId);
    if (!harness) {
      return { ok: false, error: t("The selected Harness instance does not exist") };
    }
    if (!harness.available) {
      return {
        ok: false,
        error: t("Harness unavailable: {reason}", {
          reason: harness.error || harness.name,
        }),
      };
    }
    // Legacy conversations may predate Profile credential references; the
    // temporary title/model session must use the conversation's bound scope.
    const convHarness =
      (rt.info?.harnesses || []).find((item) => item && item.id === convHarnessId) || harness;
    const hadProfileBinding = Boolean(conv.harnessProfileId && conv.harnessCredentialRef);
    this.ensureConversationProfileBinding(conv, convHarness);
    if (!hadProfileBinding) this.flush();
    const agent = rt.agent;
    const harnessId = harness.id;
    let sessionEnv = {};
    try {
      sessionEnv = await this.harnessEnvForConversation(rt, harnessId);
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    // A small scratch directory keeps title generation away from the user's
    // project files; Host creates it recursively when it does not exist.
    const home = typeof rt.info?.home === "string" ? rt.info.home.trim() : "";
    const cwd = home
      ? join(home, ".acp-remote", "title-session")
      : conv.workspaceRemote || conv.workspaceLocal;
    if (typeof cwd !== "string" || !cwd) {
      return { ok: false, error: t("Please select a workspace directory") };
    }
    let session;
    try {
      session = await agent.request(
        "session.create",
        sessionCreateParams(conv, { harnessId, cwd, clientBridge: false }, sessionEnv),
        SESSION_CREATE_TIMEOUT_MS,
      );
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
    const hostSessionId = session.sessionId;
    const key = modelSessionKey(conv.profileId, hostSessionId);
    const call = { profileId: conv.profileId, agent, text: "" };
    this.modelSessions.set(key, call);
    let warning = null;
    try {
      let configOptions = Array.isArray(session.configOptions) ? session.configOptions : [];
      // Default to the conversation's current model (for a new conversation
      // that is the workspace Harness's default model). An explicit plugin
      // setting overrides it when the Harness accepts that value.
      const sameHarness = harnessId === convHarnessId;
      const conversationModel = sameHarness ? modelConfigOption(conv.configOptions) : null;
      const wantedModel =
        explicitModel ||
        (typeof conversationModel?.currentValue === "string"
          ? conversationModel.currentValue
          : "");
      const modelOption = modelConfigOption(configOptions);
      if (modelOption) {
        const current =
          typeof modelOption.currentValue === "string" ? modelOption.currentValue : "";
        if (wantedModel && wantedModel !== current) {
          const match = findModelChoice(modelOption, wantedModel);
          const hasChoices = configOptionChoices(modelOption).some(
            (choice) => choice && typeof choice.value === "string" && choice.value,
          );
          if (hasChoices && !match) {
            // Some Harnesses accept unknown model IDs in setOption and only
            // fail later during the prompt (e.g. "Internal error"), so never
            // send a value that is not one of the Harness's exposed choices.
            // Keep the temporary session's default model instead.
            if (explicitModel) {
              warning = t(
                'The selected Harness does not support model "{model}"; using its default model',
                { model: explicitModel },
              );
            }
          } else {
            try {
              const result = await agent.request(
                "session.setOption",
                {
                  sessionId: hostSessionId,
                  configId: modelOption.id,
                  value: match ? match.value : wantedModel,
                },
                30_000,
              );
              if (Array.isArray(result?.configOptions)) configOptions = result.configOptions;
            } catch {
              // Model values that the Harness rejects are a configuration
              // mismatch, not a reason to lose the title: continue with the
              // Harness default.
              if (explicitModel) {
                warning = t(
                  'The selected Harness does not support model "{model}"; using its default model',
                  { model: explicitModel },
                );
              }
            }
          }
        }
      } else if (explicitModel) {
        warning = t("The selected Harness does not expose a model option");
      }
      const actualOption = modelConfigOption(configOptions);
      const actualValue =
        typeof actualOption?.currentValue === "string" ? actualOption.currentValue : "";
      const actualChoice = configOptionChoices(actualOption).find(
        (choice) => choice && choice.value === actualValue,
      );
      await agent.request(
        "session.prompt",
        { sessionId: hostSessionId, text: prompt, turnId: randomUUID() },
        PLUGIN_MODEL_TIMEOUT_MS,
      );
      const text = call.text.trim();
      if (!text) return { ok: false, error: t("The model returned no text") };
      return {
        ok: true,
        text: text.slice(0, PLUGIN_MODEL_RESPONSE_MAX_CHARS),
        ...(warning ? { warning } : {}),
        harnessId,
        harnessKind: harness.kind || conv.harnessKind || null,
        model: actualOption
          ? {
              id: actualOption.id,
              value: actualValue,
              ...(actualChoice?.name ? { name: actualChoice.name } : {}),
            }
          : null,
      };
    } catch (error) {
      const message = errorMessage(error);
      if (/timed out/i.test(message)) {
        return { ok: false, error: t("The model call timed out") };
      }
      return { ok: false, error: message };
    } finally {
      this.modelSessions.delete(key);
      await agent.request("session.close", { sessionId: hostSessionId }, 10_000).catch(() => {});
    }
  }

  /**
   * Create/update conversations linked to sessions that live in an external
   * service. Linked conversations are stored without eagerly starting a
   * harness; sendPrompt/ensureSession starts or resumes the native session on
   * demand.
   */
  async syncPluginConversations(pluginId, params) {
    const harnessRequested = typeof params.harnessId === "string" ? params.harnessId.trim() : "";
    if (!harnessRequested) return { ok: false, error: t("Missing harnessId") };
    const profileId =
      typeof params.profileId === "string" && params.profileId ? params.profileId : LOCAL_PROFILE_ID;
    const profile = this.state.profiles.find((item) => item.id === profileId);
    if (!profile) return { ok: false, error: t("Target Host does not exist") };
    if (!isLocalProfile(profile)) {
      return { ok: false, error: t("Plugin-linked conversations currently only support the local Host") };
    }
    const workspaceInput = typeof params.workspace === "string" ? params.workspace.trim() : "";
    if (workspaceInput && !isAbsolute(workspaceInput)) {
      return { ok: false, error: t("Linked conversation workspace path must be absolute") };
    }
    const workspace = workspaceInput || join(homedir(), ".acp-remote", "workspaces", "plugins", pluginId);
    const connectionId =
      typeof params.connectionId === "string" ? params.connectionId.trim().slice(0, 200) : "";
    try {
      mkdirSync(workspace, { recursive: true });
    } catch (error) {
      return {
        ok: false,
        error: t("Unable to create linked conversation workspace: {error}", { error: errorMessage(error) }),
      };
    }
    let rt = this.connectionFor(profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      const connected = await this.connectProfile({ mode: "local" });
      if (!connected.ok) return { ok: false, error: connected.error || t("Unable to connect to the local Host") };
      rt = this.connectionFor(profileId);
    }
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Local Host is not connected") };
    }
    let harness = (rt.info?.harnesses || []).find(
      (item) => item.id === harnessRequested || item.kind === harnessRequested,
    );
    if (!harness || !harness.available) {
      await this.syncPluginHarnesses(profileId);
      await this.refreshHarnesses(profileId);
      rt = this.connectionFor(profileId);
      harness = (rt?.info?.harnesses || []).find(
        (item) => item.id === harnessRequested || item.kind === harnessRequested,
      );
    }
    if (!harness) {
      return {
        ok: false,
        error: t('Harness "{harness}" is not registered locally', { harness: harnessRequested }),
      };
    }
    if (!harness.available) {
      return {
        ok: false,
        error: t('Harness "{name}" is unavailable: {error}', {
          name: harness.name || harness.id,
          error: harness.error || t("Command not found"),
        }),
      };
    }
    const sessions = Array.isArray(params.sessions) ? params.sessions : [];
    const source = `plugin:${pluginId}`;
    const result = [];
    let changed = false;
    // Pick the conversation that should represent a native session when more
    // than one exists (for example a user-created conversation from “新对话”
    // plus an older auto-mirrored one). User-created/pinned conversations win,
    // then the one with more imported history, then the most recently updated.
    const preferExistingConversation = (a, b) => {
      const aPinned = Boolean(a.pluginWorkspacePinned) || !a.pluginId;
      const bPinned = Boolean(b.pluginWorkspacePinned) || !b.pluginId;
      if (aPinned !== bPinned) return aPinned ? -1 : 1;
      if (Boolean(a.pluginId) !== Boolean(b.pluginId)) return a.pluginId ? 1 : -1;
      const aMessages = Number.isInteger(a.messageCount) ? a.messageCount : 0;
      const bMessages = Number.isInteger(b.messageCount) ? b.messageCount : 0;
      if (aMessages !== bMessages) return bMessages - aMessages;
      return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    };
    const matchesNativeSession = (conv, nativeSessionId) => {
      if (!conv || typeof conv.id !== "string" || !conv.id) return false;
      if (typeof conv.nativeSessionId !== "string" || !conv.nativeSessionId) return false;
      if (conv.nativeSessionId !== nativeSessionId) return false;
      if (conv.pluginId) {
        if (conv.pluginId !== pluginId) return false;
        if (connectionId && conv.pluginConnectionId && conv.pluginConnectionId !== connectionId) {
          return false;
        }
        return true;
      }
      // A conversation created from the regular “新对话” dialog with this
      // plugin's harness has no pluginId yet. Adopt it instead of creating a
      // duplicate mirror; require the harness to match so unrelated harnesses
      // with a colliding native id are never touched.
      const harnessId = typeof conv.harnessId === "string" ? conv.harnessId : "";
      const harnessKind = typeof conv.harnessKind === "string" ? conv.harnessKind : "";
      const harnessMatches =
        harnessId === harness.id ||
        harnessId === harness.kind ||
        harnessKind === harness.id ||
        harnessKind === harness.kind;
      return harnessMatches;
    };
    for (const item of sessions) {
      if (!item || typeof item !== "object") continue;
      const nativeSessionId = typeof item.nativeSessionId === "string" ? item.nativeSessionId.trim() : "";
      if (!nativeSessionId || nativeSessionId.length > 200 || /[\0\r\n]/.test(nativeSessionId)) continue;
      const rawTitle = typeof item.title === "string" ? item.title.trim().slice(0, 120) : "";
      const title = rawTitle || t("Untitled conversation");
      // A plugin-synced conversation with a placeholder/new-session title can
      // opt into the same auto-title lifecycle as a regular default title by
      // passing titleSource: "default". It still cannot overwrite user or
      // other-plugin titles, and explicit manual renames remain authoritative.
      const syncedTitleSource = item.titleSource === "default" ? "default" : source;
      const hasMessages = Array.isArray(item.messages);
      const messages = hasMessages ? normalizeImportedMessages(item.messages) : null;
      const configOptions = normalizePluginConfigOptions(item.configOptions);
      const hasMarker = Object.prototype.hasOwnProperty.call(item, "marker");
      const marker = hasMarker ? normalizeConversationMarker(item.marker) : null;
      const candidates = this.state.conversations.filter((conv) =>
        matchesNativeSession(conv, nativeSessionId),
      );
      const existing = candidates.length ? candidates.slice().sort(preferExistingConversation)[0] : null;
      if (!existing) {
        const id = randomUUID();
        const conv = {
          id,
          title,
          titleSource: syncedTitleSource,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          profileId,
          hostName: rt.info?.hostname || profile.name || t("This computer"),
          local: true,
          harnessId: harness.id,
          harnessKind: harness.kind,
          harnessLabel: harnessLabelOf(harness),
          filesSide: "A",
          envAllow: "A",
          workspaceLocal: workspace,
          workspaceRemote: workspace,
          nativeSessionId,
          nativeSessions: {
            [profileId]: {
              nativeSessionId,
              watermark: messages ? messages.length : 0,
              harnessKind: harness.kind,
            },
          },
          agentInfo: null,
          configOptions: [],
          unread: false,
          pinned: false,
          interrupted: false,
          usage: null,
          currentModeId: null,
          pendingPermission: null,
          status: "idle",
          statusText: null,
          error: null,
          errorCode: null,
          errorInfo: null,
          lastSyncedAt: null,
          messages: messages || [],
          pluginId,
          pluginConnectionId: connectionId || undefined,
          pluginWorkspacePinned: false,
          ...(marker ? { marker } : {}),
        };
        if (messages?.length) this.writeConversationLog(conv, messages);
        this.attachConversationHistory(conv, messages || []);
        this.state.conversations.unshift(conv);
        if (configOptions && configOptions.length) conv.configOptions = configOptions;
        changed = true;
        result.push({ nativeSessionId, conversationId: id, created: true });
        continue;
      }
      const wasLinked = existing.pluginId === pluginId;
      const targetIsLocal = existing.profileId === profileId;
      let updated = false;
      if (
        title &&
        existing.title !== title &&
        (!existing.titleSource || existing.titleSource === "default" || existing.titleSource === source)
      ) {
        existing.title = title;
        existing.titleSource = syncedTitleSource;
        updated = true;
      } else if (
        item.titleSource === "default" &&
        existing.title === title &&
        existing.titleSource === source
      ) {
        // Existing plugin-created placeholder conversations become eligible
        // for auto-title generation without touching user/other-plugin titles.
        existing.titleSource = "default";
        updated = true;
      }
      if (existing.titleSource === undefined) existing.titleSource = syncedTitleSource;
      // Adopting a conversation the user created keeps their Host and
      // workspace choices: the workspace is pinned so later syncs only update
      // the plugin/connection scope.
      if (!existing.pluginId) {
        existing.pluginId = pluginId;
        existing.pluginWorkspacePinned = true;
        updated = true;
      }
      if (connectionId && existing.pluginConnectionId !== connectionId) {
        existing.pluginConnectionId = connectionId;
        updated = true;
      }
      if (hasMarker) {
        if (marker) {
          if (JSON.stringify(existing.marker || null) !== JSON.stringify(marker)) {
            existing.marker = marker;
            updated = true;
          }
        } else if (existing.marker !== undefined) {
          delete existing.marker;
          updated = true;
        }
      }
      // Only the conversations this plugin created (or adopted while local)
      // follow the SmartRouter project-bound workspace. Remote-host
      // conversations keep their own local/remote workspace pair.
      if (
        targetIsLocal &&
        wasLinked &&
        !existing.pluginWorkspacePinned &&
        (existing.workspaceLocal !== workspace || existing.workspaceRemote !== workspace)
      ) {
        existing.workspaceLocal = workspace;
        existing.workspaceRemote = workspace;
        updated = true;
      }
      if (targetIsLocal) {
        if (
          existing.harnessId !== harness.id ||
          existing.harnessKind !== harness.kind ||
          existing.harnessLabel !== harnessLabelOf(harness)
        ) {
          existing.harnessId = harness.id;
          existing.harnessKind = harness.kind;
          existing.harnessLabel = harnessLabelOf(harness);
          updated = true;
        }
        if (configOptions && configOptions.length) {
          const merged = mergePluginConfigOptions(existing.configOptions, configOptions);
          if (JSON.stringify(existing.configOptions || []) !== JSON.stringify(merged)) {
            existing.configOptions = merged;
            updated = true;
          }
        }
        const running = existing.status === "running" || existing.status === "starting" || this.runtime.get(existing.id)?.running;
        if (hasMessages && messages && !running) {
          if (messages.length === 0 && existing.messages.length === 0) {
            /* nothing to import */
          } else if (existing.messages.length === 0 || item.replaceMessages === true) {
            const imported = preserveAttachmentMetadata(existing.messages, messages);
            this.writeConversationLog(existing, imported);
            existing.messages = imported;
            this.emitConversationMessagesReset(existing.id, { invalidate: true });
            setNativeSessionEntry(existing, profileId, {
              nativeSessionId,
              watermark: imported.length,
              harnessKind: existing.harnessKind || harness.kind,
            });
            existing.updatedAt = nowIso();
            updated = true;
          }
        }
      }
      if (updated) changed = true;
      // A user-created conversation adopted above makes an older plugin-created
      // local mirror of the same SmartRouter session redundant. Drop that stale
      // mirror without archiving the gateway session (the adopted conversation
      // still uses it).
      for (const other of candidates) {
        if (other === existing) continue;
        if (other.pluginId !== pluginId || other.profileId !== profileId) continue;
        if (
          other.status === "running" ||
          other.status === "starting" ||
          this.runtime.get(other.id)?.running ||
          this.deletingConversations.has(other)
        ) {
          continue;
        }
        await this.removeStalePluginConversation(other);
        changed = true;
      }
      result.push({ nativeSessionId, conversationId: existing.id, created: false });
    }
    if (changed) {
      this.save();
      this.emitState();
      this.broadcastPeerCatalog();
    }
    return { ok: true, conversations: result };
  }

  /** Drop a duplicate plugin-created mirror without emitting core/plugin events. */
  async removeStalePluginConversation(conv) {
    const entry = this.runtime.get(conv.id);
    const rt = this.connectionFor(conv.profileId);
    if (entry?.hostSessionId && rt?.agent) {
      await rt.agent.request("session.close", { sessionId: entry.hostSessionId }, 10000).catch(() => {});
    }
    this.runtime.delete(conv.id);
    this.endedHostSessionIds.delete(conv.id);
    this.messageCache.delete(conv.id);
    this.messageRevisions.delete(conv.id);
    for (const [key, pending] of [...this.pendingMessageEvents]) {
      if (pending.conversationId === conv.id) this.pendingMessageEvents.delete(key);
    }
    for (const [turnId, snapshot] of [...this.gitTurnSnapshots]) {
      if (snapshot.conversationId !== conv.id) continue;
      this.gitTurnSnapshots.delete(turnId);
      void this.discardGitSnapshotDescriptor(snapshot);
    }
    this.state.conversations = this.state.conversations.filter((item) => item.id !== conv.id);
    try {
      this.history.remove(conv.id);
    } catch {
      /* the log may not exist yet */
    }
    removeConversationAttachments(this.attachmentsDir, conv.id);
    this.removeTurnDiffStore(conv.id);
  }

  /**
   * Remove an auto-linked conversation owned by a plugin. User-created and
   * running conversations are protected: plugins may only clean up mirrors they
   * created themselves (for example a session that raced a user deletion).
   */
  async removePluginConversation(pluginId, conversationId) {
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("Shared conversations are managed by the other computer and cannot be removed by plugins"),
      };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    if (conv.pluginId !== pluginId) {
      return { ok: false, error: t("Plugins can only remove conversations they manage") };
    }
    if (conv.pluginWorkspacePinned) {
      return { ok: false, error: t("Plugins cannot remove conversations created by the user") };
    }
    if (
      conv.status === "running" ||
      conv.status === "starting" ||
      this.runtime.get(conv.id)?.running ||
      this.deletingConversations.has(conv)
    ) {
      return { ok: false, error: t("The current turn is still running") };
    }
    this.deletingConversations.add(conv);
    try {
      await this.removeStalePluginConversation(conv);
    } finally {
      this.deletingConversations.delete(conv);
    }
    this.save();
    this.emitState();
    this.broadcastPeerCatalog();
    return { ok: true };
  }

  async renameConversationByPlugin(pluginId, conversationId, title) {
    if (isPeerConversationId(conversationId)) {
      return {
        ok: false,
        error: t("Shared conversations are managed by the other computer and cannot be renamed by plugins"),
      };
    }
    const conv = this.findConversation(conversationId);
    if (!conv) return { ok: false, error: t("Conversation not found") };
    const next = typeof title === "string" ? title.trim() : "";
    if (!next) return { ok: false, error: t("Conversation title cannot be empty") };
    if (next.length > 120) return { ok: false, error: t("Conversation title cannot exceed 120 characters") };
    const source = `plugin:${pluginId}`;
    const owner = conv.titleSource || "manual";
    if (owner !== "default" && owner !== source) {
      return {
        ok: false,
        error: t("The conversation title was set by the user or another plugin; plugins cannot overwrite it"),
      };
    }
    if (conv.title === next && conv.titleSource === source) return { ok: true };
    conv.title = next;
    conv.titleSource = source;
    this.flush();
    this.emitState();
    this.broadcastPeerCatalog();
    this.emitPluginEvent("conversation.renamed", {
      conversationId: conv.id,
      title: next,
      titleSource: source,
    });
    return { ok: true };
  }

  async setPluginEnabled(pluginId, enabled) {
    const result = await this.pluginManager.setEnabled(pluginId, enabled);
    await this.syncPluginHarnesses();
    this.emitState();
    return result;
  }

  async reloadPlugins() {
    const result = await this.pluginManager.reload();
    await this.syncPluginHarnesses();
    this.emitState();
    return result;
  }

  async importLocalPlugin(path, options) {
    const result = await this.pluginManager.importLocalPlugin(path, options);
    if (result.cancelled) return result;
    await this.syncPluginHarnesses();
    this.emitState();
    return result;
  }

  async setPluginWatch(pluginId, enabled) {
    return this.pluginManager.setPluginWatch(pluginId, enabled);
  }

  async detachLocalPlugin(pluginId) {
    const result = await this.pluginManager.detachLocalPlugin(pluginId);
    await this.syncPluginHarnesses();
    this.emitState();
    return result;
  }

  async removePlugin(pluginId, options) {
    const result = await this.pluginManager.removePlugin(pluginId, options);
    if (result.cancelled) return result;
    await this.syncPluginHarnesses();
    this.emitState();
    return result;
  }

  getPluginLogs(pluginId) {
    return this.pluginManager.getPluginLogs(pluginId);
  }

  async setLocale(locale) {
    const next = matchLocale(locale);
    if (!next) return { ok: false, error: t("Unsupported interface language") };
    this.locale = next;
    if (this.refreshLocalProfileName(next)) this.save();
    const result = await this.pluginManager.setLocale(next);
    await this.syncPluginHarnesses();
    this.emitState();
    return { ...result, locale: next };
  }

  async renderPluginPanel(pluginId, panelId, input) {
    return this.pluginManager.renderPanel(pluginId, panelId, input);
  }

  async pluginPanelAction(pluginId, panelId, action, input) {
    return this.pluginManager.panelAction(pluginId, panelId, action, input);
  }

  async renderPluginSidebar(pluginId, sidebarId, input) {
    return this.pluginManager.renderSidebar(pluginId, sidebarId, input);
  }

  async pluginSidebarAction(pluginId, sidebarId, action, input) {
    return this.pluginManager.sidebarAction(pluginId, sidebarId, action, input);
  }

  async renderPet(pluginId, petId, input) {
    return this.pluginManager.renderPet(pluginId, petId, input);
  }

  async petAction(pluginId, petId, action, input) {
    return this.pluginManager.petAction(pluginId, petId, action, input);
  }

  // IPC-facing names follow the other renderPlugin*/plugin*Action proxies.
  async renderPluginPet(pluginId, petId, input) {
    return this.renderPet(pluginId, petId, input);
  }

  async pluginPetAction(pluginId, petId, action, input) {
    return this.petAction(pluginId, petId, action, input);
  }

  async renderPluginConnections(pluginId, connectionId, input) {
    return this.pluginManager.renderConnections(pluginId, connectionId, input);
  }

  async pluginConnectionAction(pluginId, connectionId, action, input) {
    return this.pluginManager.connectionAction(pluginId, connectionId, action, input);
  }

  /** Persist the last Host the user chose (new conversation / Harness settings). */
  rememberHostProfile(profileId, { flush = true } = {}) {
    if (typeof profileId !== "string" || !profileId) return false;
    if (!this.state.profiles.some((profile) => profile.id === profileId)) return false;
    if (this.state.lastHostProfileId === profileId) return false;
    this.state.lastHostProfileId = profileId;
    if (flush) this.flush();
    else this.save();
    return true;
  }

  async setLastHostProfile(profileId) {
    if (!this.rememberHostProfile(profileId)) {
      if (this.state.lastHostProfileId === profileId) return { ok: true };
      return { ok: false, error: t("The specified server does not exist") };
    }
    return { ok: true };
  }

  harnessSettingsEntry(profileId, pluginId, harnessId) {
    return this.state.harnessSettings?.[profileId]?.[pluginId]?.[harnessId];
  }

  setHarnessSettingsEntry(profileId, pluginId, harnessId, override) {
    if (!this.state.harnessSettings || !isPlainObject(this.state.harnessSettings)) {
      this.state.harnessSettings = {};
    }
    if (!override) {
      const byPlugin = this.state.harnessSettings[profileId];
      const byHarness = byPlugin?.[pluginId];
      if (byHarness) {
        delete byHarness[harnessId];
        if (!Object.keys(byHarness).length) delete byPlugin[pluginId];
      }
      if (byPlugin && !Object.keys(byPlugin).length) delete this.state.harnessSettings[profileId];
      return;
    }
    if (!this.state.harnessSettings[profileId]) this.state.harnessSettings[profileId] = {};
    const byPlugin = this.state.harnessSettings[profileId];
    if (!byPlugin[pluginId]) byPlugin[pluginId] = {};
    byPlugin[pluginId][harnessId] = override;
  }

  resolveHarnessSettingsTarget(pluginId, context, input) {
    const inputProfileId =
      isPlainObject(input) && typeof input.profileId === "string" ? input.profileId : null;
    const isProfileOnline = (item) => {
      if (!item) return false;
      const itemRt = this.connections.get(item.id);
      return Boolean(itemRt && itemRt.status === "online" && itemRt.agent);
    };
    let profile = inputProfileId
      ? this.state.profiles.find((item) => item.id === inputProfileId) || null
      : null;
    if (!profile) {
      const remembered = this.state.profiles.find(
        (item) => item.id === this.state.lastHostProfileId,
      ) || null;
      const active = this.state.profiles.find(
        (item) => item.id === this.state.activeProfileId,
      ) || null;
      if (remembered) {
        if (isProfileOnline(remembered)) profile = remembered;
        else if (active && active.id !== remembered.id && isProfileOnline(active)) profile = active;
        else profile = this.state.profiles.find(isProfileOnline) || active || remembered;
      } else {
        profile = active || this.state.profiles[0] || null;
      }
    }
    const profileId = profile?.id || null;
    const rt = profileId ? this.connections.get(profileId) : null;
    const online = Boolean(rt && rt.status === "online" && rt.agent);
    const inputHarnessId =
      isPlainObject(input) && typeof input.harnessId === "string" ? input.harnessId : null;
    const harness =
      context.harnesses.find((item) => item.id === inputHarnessId) || context.harnesses[0];
    const hostHarness = online
      ? (rt.info?.harnesses || []).find(
          (item) => item && item.id === harness.id && item.pluginId === pluginId,
        ) || null
      : null;
    const override = profileId ? this.harnessSettingsEntry(profileId, pluginId, harness.id) : undefined;
    return {
      profile,
      profileId,
      rt,
      online,
      harness,
      hostHarness,
      override,
    };
  }

  pruneHarnessAuthJobs() {
    if (this.harnessAuthJobs.size <= AUTH_JOB_HISTORY_LIMIT) return;
    const finished = [...this.harnessAuthJobs.values()]
      .filter((job) => job.status !== "running")
      .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    while (this.harnessAuthJobs.size > AUTH_JOB_HISTORY_LIMIT && finished.length) {
      const oldest = finished.shift();
      if (oldest) {
        void this.closeHarnessAuthTunnel(oldest);
        this.harnessAuthJobs.delete(oldest.id);
      }
    }
  }

  /** Latest sign-in job for one Harness authentication method (prefer running). */
  harnessAuthJobFor(profileId, pluginId, harnessId, methodId) {
    let latest = null;
    for (const job of this.harnessAuthJobs.values()) {
      if (
        job.profileId !== profileId ||
        job.pluginId !== pluginId ||
        job.harnessId !== harnessId ||
        job.methodId !== methodId
      ) {
        continue;
      }
      if (job.status === "running") return job;
      if (!latest || String(job.startedAt) >= String(latest.startedAt)) latest = job;
    }
    return latest;
  }

  failHarnessAuthJobsForHost(profileId, reason) {
    let changed = false;
    for (const job of this.harnessAuthJobs.values()) {
      if (job.profileId !== profileId || job.status !== "running") continue;
      job.status = "failed";
      job.error = reason || t("Host disconnected before sign-in completed");
      job.finishedAt = nowIso();
      void this.closeHarnessAuthTunnel(job);
      changed = true;
    }
    if (changed) this.emitState();
  }

  /**
   * Invalidate any in-flight tunnel setup and close the dedicated ssh local
   * forward for a sign-in job. Safe to call repeatedly and when no tunnel
   * exists; returns a promise that resolves once the child has exited.
   */
  closeHarnessAuthTunnel(job) {
    if (!job) return Promise.resolve();
    job.tunnelToken = (Number(job.tunnelToken) || 0) + 1;
    const tunnel = job.tunnel;
    job.tunnel = null;
    const handle = tunnel?.handle;
    if (!handle || typeof handle.close !== "function") return Promise.resolve();
    try {
      return Promise.resolve(handle.close()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }

  discardHarnessAuthJob(loginId) {
    const job = this.harnessAuthJobs.get(loginId);
    if (job) void this.closeHarnessAuthTunnel(job);
    this.harnessAuthJobs.delete(loginId);
  }

  maybeStartHarnessAuthTunnel(job) {
    if (!job || !job.loopback || job.status !== "running" || job.tunnel) return;
    const rt = this.connectionFor(job.profileId);
    const profile =
      rt?.profile || this.state.profiles.find((item) => item.id === job.profileId) || null;
    const isLocalHost = isLocalProfile(profile);
    const port = extractLoopbackCallbackPort(job.output);
    if (port == null) {
      if (isLocalHost && !job.tunnel && extractAuthUrl(job.output)) {
        job.tunnel = {
          status: "ready",
          mode: "local",
          port: null,
          localPort: null,
          handle: null,
        };
      }
      return;
    }
    if (job.callbackPort === port) return;
    job.callbackPort = port;
    if (isLocalHost) {
      job.tunnel = {
        status: "ready",
        mode: "local",
        port,
        localPort: port,
        handle: null,
      };
      return;
    }
    const token = (Number(job.tunnelToken) || 0) + 1;
    job.tunnelToken = token;
    job.tunnel = {
      status: "starting",
      mode: "remote",
      port,
      localPort: port,
      handle: null,
    };
    void this.startHarnessAuthTunnel(job, port, token);
  }

  async startHarnessAuthTunnel(job, port, token) {
    const rt = this.connectionFor(job.profileId);
    const profile =
      rt?.profile || this.state.profiles.find((item) => item.id === job.profileId) || null;
    const tunnelValid = () =>
      this.harnessAuthJobs.get(job.id) === job &&
      job.status === "running" &&
      job.tunnelToken === token &&
      job.tunnel?.status === "starting";
    let handle = null;
    try {
      if (!profile) throw new Error(t("Host is not connected"));
      const binary = rt?.agent?.connection?.sshBinary;
      handle = await startSshLocalForward(profile, {
        localPort: port,
        remoteHost: "127.0.0.1",
        remotePort: port,
        ...(binary ? { binary } : {}),
      });
      if (!tunnelValid()) {
        try {
          await handle.close();
        } catch {
          /* ignore */
        }
        return;
      }
      job.tunnel = {
        status: "ready",
        mode: "remote",
        port,
        localPort: handle.localPort ?? port,
        handle,
      };
    } catch (error) {
      if (!tunnelValid()) {
        if (handle) {
          try {
            await handle.close();
          } catch {
            /* ignore */
          }
        }
        return;
      }
      let message;
      if (error?.code === "ELOCALPORT") {
        message = t(
          "Local browser callback port {port} is already in use. Switch to device-code sign-in instead.",
          { port },
        );
      } else {
        const reason = errorMessage(error).trim().slice(0, 300) || t("Unknown error");
        message = t(
          "Could not establish the local browser callback tunnel: {error}. Switch to device-code sign-in instead.",
          { error: reason },
        );
      }
      job.tunnel = {
        status: "failed",
        mode: "remote",
        port,
        localPort: port,
        error: message,
      };
    }
  }

  updateHarnessAuthProgress(profileId, params) {
    const loginId = typeof params?.loginId === "string" ? params.loginId : "";
    const job = loginId ? this.harnessAuthJobs.get(loginId) : null;
    if (!job || job.profileId !== profileId) return;
    if (
      (typeof params.pluginId === "string" && params.pluginId && params.pluginId !== job.pluginId) ||
      (typeof params.harnessId === "string" && params.harnessId && params.harnessId !== job.harnessId) ||
      (typeof params.methodId === "string" && params.methodId && params.methodId !== job.methodId)
    ) {
      return;
    }
    const phase = typeof params.phase === "string" ? params.phase : "";
    if (phase === "running") {
      if (typeof params.chunk === "string" && params.chunk) {
        job.output = `${job.output}${params.chunk}`.slice(-AUTH_JOB_OUTPUT_LIMIT);
      }
      this.maybeStartHarnessAuthTunnel(job);
      return;
    }
    if (phase === "succeeded" || phase === "failed" || phase === "cancelled") {
      if (typeof params.chunk === "string" && params.chunk) {
        job.output = `${job.output}${params.chunk}`.slice(-AUTH_JOB_OUTPUT_LIMIT);
      }
      job.status = phase;
      job.error =
        phase === "failed"
          ? typeof params.error === "string" && params.error
            ? params.error.slice(0, 2000)
            : t("Sign-in failed")
          : null;
      job.exitCode = Number.isInteger(params.exitCode) ? params.exitCode : null;
      job.finishedAt = nowIso();
      void this.closeHarnessAuthTunnel(job);
    }
  }

  async runHarnessAuthCommand(
    target,
    profileId,
    pluginId,
    harness,
    methodId,
    spec,
    { stdin = null, timeoutMs = 60000, includeSecrets = true } = {},
  ) {
    if (!profileId || !target?.rt?.agent) throw new Error(t("Host is not connected"));
    if (target.rt.info?.capabilities?.harnessAuth !== true) {
      throw new Error(
        t("The connected Host does not support sign-in commands; reconnect to update the Host"),
      );
    }
    const binding = this.harnessProfileBinding(profileId, harness);
    const launchEnv = {
      ...(isPlainObject(target.override?.env) ? target.override.env : {}),
      ...(includeSecrets ? await this.harnessEnvForConversation(target.rt, harness.id) : {}),
    };
    const result = await target.rt.agent.request(
      "harness.auth",
      {
        pluginId,
        harnessId: harness.id,
        methodId,
        command: spec.command,
        args: Array.isArray(spec.args) ? spec.args : [],
        env: launchEnv,
        profileId: binding.id,
        ...(binding.revision ? { profileRevision: binding.revision } : {}),
        credentialRef: binding.credentialRef,
        ...(stdin ? { stdin } : {}),
        wait: true,
        timeoutMs,
      },
      timeoutMs + 5000,
    );
    if (!result || result.ok !== true) {
      const detail = result?.error || t("Failed to start sign-in");
      const output =
        typeof result?.output === "string" ? result.output.trim().slice(-2000) : "";
      throw new Error(output ? `${detail}\n${output}` : detail);
    }
    return result;
  }

  async renderHarnessSettings(pluginId, input) {
    const context = this.pluginManager.harnessSettingsContext(pluginId);
    if (!context) return { ok: false, error: t("Plugin does not exist") };
    if (context.plugin.status !== "active") {
      return { ok: false, error: t("Plugin is not enabled or failed to load") };
    }
    if (!context.harnesses.length) {
      return { ok: false, error: t("This plugin does not provide a configurable Harness") };
    }
    const target = this.resolveHarnessSettingsTarget(pluginId, context, input);
    const { profile, profileId, online, harness, hostHarness, override } = target;
    if (profileId) this.rememberHostProfile(profileId);
    const setup = isPlainObject(harness.setup) ? harness.setup : {};
    const install = Array.isArray(setup.install) ? setup.install : [];
    const isAdapter = Boolean(harness.adapter);
    const hasInstallPackages = install.some(
      (component) => Array.isArray(component.packages) && component.packages.length > 0,
    );
    const customCommand =
      !isAdapter && typeof override?.command === "string" && override.command.trim() !== ""
        ? override.command
        : "";
    const overrideEnvironment =
      override?.environment === "auto" ||
      override?.environment === "system" ||
      override?.environment === "managed"
        ? override.environment
        : null;
    const harnessEnvironment =
      harness.environment === "auto" ||
      harness.environment === "system" ||
      harness.environment === "managed"
        ? harness.environment
        : "auto";
    const environment = overrideEnvironment || harnessEnvironment;
    const hostName = profile?.name || (profile ? profileLabel(profile) : t("Unknown"));
    const hostPlatform = target.rt?.info?.platform || null;
    const installSupported = Boolean(
      online && target.rt?.info?.capabilities?.harnessInstall === true,
    );
    const requiredNodeVersion =
      harnessMinNodeVersion(harness) || hostHarness?.minNodeVersion || null;
    const runtimeProblem = online
      ? harnessRuntimeProblem(
          target.rt?.info?.nodeRuntime,
          requiredNodeVersion,
          environment,
          hostHarness,
        )
      : null;
    const ready =
      Boolean(hostHarness?.available) &&
      !(isAdapter && hasInstallPackages && !hostHarness?.version) &&
      !runtimeProblem;
    const commandLine = isAdapter
      ? harness.adapter.entry
      : [harness.command, ...(harness.args || [])].filter(Boolean).join(" ");
    const managedProfiles = profileId ? this.harnessProfilesFor(profileId, harness) : [];
    const activeManagedProfile = profileId
      ? activeProfileForScope(this.state.harnessProfiles, this.harnessProfileScope(profileId, harness))
      : null;
    const health = profileId ? this.harnessHealthFor(profileId, harness) : null;
    const authMethods = setupAuthMethods(harness);
    const authApiKeyMethods = authMethods.filter((method) => method.kind === "api-key");
    const authLoginMethods = authMethods.filter((method) => method.kind === "login");
    const authHostMethods = authMethods.filter((method) => method.kind === "host");
    const authHasApiKey = authApiKeyMethods.length > 0;
    const authHasLogin = authLoginMethods.length > 0;
    const authHasHost = authHostMethods.length > 0;
    const authRowHint =
      authHasLogin && authHasApiKey
        ? authHasHost
          ? t("Choose a sign-in method or API key below, or reuse the Host CLI login/config.")
          : t("Choose a sign-in method or API key below.")
        : authHasLogin
          ? authHasHost
            ? t("Choose a sign-in method below, or reuse the Host CLI login/config.")
            : t("Choose a sign-in method below.")
          : authHasApiKey
            ? authHasHost
              ? t("Save an API key below, or reuse the Host CLI login/config.")
              : t("Save an API key below.")
            : t("Reuse the Host CLI login/config.");
    const authListHint =
      authHasLogin && authHasApiKey
        ? t(
            "Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host; API keys are stored encrypted and injected only when this Harness starts.",
          )
        : authHasLogin
          ? authHasHost
            ? t(
                "Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host, or reuse the Host CLI login/config.",
              )
            : t("Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host.")
          : authHasApiKey
            ? authHasHost
              ? t(
                  "Choose one authentication method. API keys are stored encrypted and injected only when this Harness starts, or reuse the Host CLI login/config.",
                )
              : t(
                  "Save an API key. API keys are stored encrypted and injected only when this Harness starts.",
                )
            : t("Reuse the Host's existing CLI login/config.");
    const authApiKeyEnvNames = new Set(authApiKeyMethods.map((method) => method.env));
    const secretConfigured = (secretKey) => {
      try {
        const value = this.pluginManager.getSecret(pluginId, secretKey);
        return typeof value === "string" && value.trim() !== "";
      } catch {
        return false;
      }
    };
    const authApiKeyConfigured = new Map(
      authApiKeyMethods.map((method) => [method.id, secretConfigured(method.secretKey)]),
    );
    const authLoginJobs = new Map(
      authLoginMethods.map((method) => [
        method.id,
        profileId ? this.harnessAuthJobFor(profileId, pluginId, harness.id, method.id) : null,
      ]),
    );
    const runningAuthJobs = [...authLoginJobs.values()].filter(
      (job) => job && job.status === "running",
    );
    const loginSucceeded = authLoginMethods.some(
      (method) => authLoginJobs.get(method.id)?.status === "succeeded",
    );
    const apiKeySaved = authApiKeyMethods.some((method) => authApiKeyConfigured.get(method.id));
    const secretEntries = isPlainObject(harness.secrets)
      ? Object.entries(harness.secrets).filter(([envName, secretKey]) =>
          HARNESS_ENV_NAME_RE.test(envName) &&
          typeof secretKey === "string" &&
          Boolean(secretKey) &&
          !authApiKeyEnvNames.has(envName),
        )
      : [];
    const missingSecretEnv = secretEntries
      .filter(([, secretKey]) => {
        try {
          return typeof this.pluginManager.getSecret(pluginId, secretKey) !== "string";
        } catch {
          return true;
        }
      })
      .map(([envName]) => envName);

    const controls = [];
    if (this.state.profiles.length > 1) {
      controls.push({
        id: "profileId",
        value: profileId,
        options: this.state.profiles.map((item) => {
          const itemRt = this.connections.get(item.id);
          const itemOnline = Boolean(itemRt && itemRt.status === "online" && itemRt.agent);
          const label = item.name || profileLabel(item);
          return {
            value: item.id,
            label: itemOnline ? label : `${label} (${t("Offline")})`,
          };
        }),
      });
    }
    if (context.harnesses.length > 1) {
      controls.push({
        id: "harnessId",
        value: harness.id,
        options: context.harnesses.map((item) => ({ value: item.id, label: item.name })),
      });
    }

    const notices = [];
    if (!online) {
      notices.push({
        tone: "warn",
        text: t(
          "Host is offline. You can still save launch settings; installation and detection require a connected Host.",
        ),
      });
    } else if (!hostHarness) {
      notices.push({
        tone: "warn",
        text: t(
          "The Host does not list this Harness yet. Run Recheck; if you just enabled or updated the plugin, reconnect the Host.",
        ),
      });
    } else if (!ready) {
      notices.push({
        tone: "warn",
        text: runtimeProblem || (customCommand
          ? t(
              "Custom command {command} was not found on {host}. Fix it under Launch settings, or reset to the plugin defaults.",
              { command: customCommand, host: hostName },
            )
          : hostHarness.available
            ? t(
                "{harness} is not ready on {host}. ACP Remote can install the required component from this Harness page. If installation has already run, use Recheck.",
                { host: hostName, harness: harness.name },
              )
            : t(
                "{harness} command {command} was not found on {host}. ACP Remote will install the required component when the plugin provides an installer.",
                { command: harness.command || hostHarness.command || "", host: hostName, harness: harness.name },
              )),
      });
    }
    if (online && target.rt?.harnessSyncError) {
      notices.push({
        tone: "warn",
        text: t("Harness sync failed: {error}", {
          error: String(target.rt.harnessSyncError).slice(0, 500),
        }),
      });
    }
    if (online && !installSupported && install.some((component) => component.packages?.length || component.command || component.windowsCommand)) {
      notices.push({
        tone: "warn",
        text: t(
          "This Host does not support one-click installation. Reconnect to update the Host, or run the install command manually.",
        ),
      });
    }
    if (missingSecretEnv.length) {
      notices.push({
        tone: "warn",
        text: t("Credentials are not configured: {secrets}. Save them below before starting a conversation.", {
          secrets: missingSecretEnv.join(", "),
        }),
      });
    }
    if (authMethods.length) {
      const hasOtherMethod = authHasApiKey || authHasLogin;
      if (hasOtherMethod && !apiKeySaved && !loginSucceeded && !runningAuthJobs.length) {
        if (authHasHost) {
          if (authHasLogin && authHasApiKey) {
            notices.push({
              tone: "info",
              text: t(
                "No API key or completed sign-in in ACP Remote yet. You can reuse the Host's existing CLI login/config, sign in below, or save an API key.",
              ),
            });
          } else if (authHasLogin) {
            notices.push({
              tone: "info",
              text: t(
                "No completed sign-in in ACP Remote yet. You can reuse the Host's existing CLI login/config, or sign in below.",
              ),
            });
          } else {
            notices.push({
              tone: "info",
              text: t(
                "No API key in ACP Remote yet. You can reuse the Host's existing CLI login/config, or save an API key.",
              ),
            });
          }
        } else if (authHasApiKey && authHasLogin) {
          notices.push({
            tone: "warn",
            text: t(
              "Authentication is not configured yet. Save an API key or use a sign-in method below before starting a conversation.",
            ),
          });
        } else if (authHasLogin) {
          notices.push({
            tone: "warn",
            text: t(
              "Authentication is not configured yet. Use a sign-in method below before starting a conversation.",
            ),
          });
        } else {
          notices.push({
            tone: "warn",
            text: t(
              "Authentication is not configured yet. Save an API key below before starting a conversation.",
            ),
          });
        }
      }
    }
    if (!ready && !install.length) {
      notices.push({
        tone: "info",
        text: t(
          "No installation guide is provided by this plugin. Install a CLI that provides {command} on the Host, or set a custom command path below.",
          { command: harness.command || "" },
        ),
      });
    }

    const rows = [
      {
        label: t("Target Host"),
        value: `${hostName} · ${online ? t("Online") : t("Offline")}`,
      },
      { label: t("Default command"), value: commandLine || "—" },
    ];
    if (online) {
      rows.push({
        label: t("Resolved command"),
        value: hostHarness?.command || t("Not synced on this Host"),
      });
      const runtime = target.rt?.info?.nodeRuntime;
      const runtimeSource =
        runtime?.source === "managed" ? t("ACP Remote managed runtime") : t("System runtime");
      rows.push({
        label: t("Node.js runtime"),
        value:
          runtime?.available || (runtimeProblem && runtime?.version)
            ? `${runtimeSource}${runtime.version ? ` · ${runtime.version}` : ""}`
          : t("Will be downloaded automatically when needed"),
        ...(runtimeProblem ? { hint: runtimeProblem } : {}),
      });
      rows.push({ label: t("Version"), value: hostHarness?.version || "—" });
      rows.push({
        label: t("Status"),
        value: !hostHarness
          ? t("Not synced on this Host")
          : runtimeProblem
            ? runtimeProblem
            : hostHarness.available
              ? t("Ready")
              : hostHarness.error || t("Not available"),
      });
    }
    rows.push({
      label: t("Launch settings"),
      value: override ? t("Customized") : t("Plugin defaults"),
    });
    rows.push({
      label: t("Execution environment"),
      value: environment === "managed"
        ? t("ACP Remote managed tools")
        : environment === "system"
          ? t("System PATH")
        : t("Automatic (ACP Remote managed tools first, system PATH fallback)"),
    });
    rows.push({
      label: t("Managed tools directory"),
      value: managedHarnessToolsDir(pluginId, harness.id),
    });
    rows.push({
      label: t("Managed profiles"),
      value: managedProfiles.length
        ? managedProfiles.map((item) => `${item.label}${item.provider ? ` · ${item.provider}` : ""}`).join(" / ")
        : t("Created automatically after selecting a model"),
    });
    if (online && Array.isArray(target.rt?.info?.managedProfiles)) {
      rows.push({
        label: t("Profiles found on Host"),
        value: String(target.rt.info.managedProfiles.length),
        hint: t("These are isolated ACP Remote Profile directories detected on this Host."),
      });
    }
    rows.push({
      label: t("Health"),
      value: formatHarnessHealthValue(health, this.locale),
      guide: "health-status",
    });
    if (!managedProfiles.length) {
      rows.push({
        label: t("Profile"),
        value: t("Created after choosing a model in the first conversation"),
        hint: t("The first model/provider choice creates an isolated Profile for this Host and Harness."),
        guide: "profile-status",
      });
    }
    if (secretEntries.length) {
      rows.push({
        label: t("Credentials"),
        value: missingSecretEnv.length ? t("Missing") : t("Configured"),
      });
    }
    if (authMethods.length) {
      let authStatusValue = t("Not configured");
      if (runningAuthJobs.length) authStatusValue = t("Sign-in in progress");
      else if (apiKeySaved) authStatusValue = t("API key configured");
      else if (loginSucceeded) authStatusValue = t("Signed in");
      else if (authHostMethods.length) authStatusValue = t("Host login/config available");
      rows.push({
        label: t("Authentication"),
        value: authStatusValue,
        hint: authRowHint,
        guide: "auth-status",
      });
      rows.push({
        label: t("Next step"),
        value: !online
          ? t("Connect the Host first")
          : !ready
            ? t("Finish installing the Harness first")
            : health?.status === "healthy"
              ? t("Create a conversation and choose a model")
              : t("Run Check health, then create a conversation and choose a model"),
        guide: "auth-next-step",
      });
    }

    const actions = [];
    // Installing the plugin's default npm package cannot fix a broken custom
    // command path; offer reset/probe instead of a one-click loop.
    if (!ready && hostHarness && installSupported && !customCommand) {
      for (const component of install) {
        if (!component.packages?.length && !component.command && !component.windowsCommand) continue;
        actions.push({
          id: `install:${component.id}`,
          label: t("Install {label}", { label: component.label || component.id }),
          values: { componentId: component.id },
          primary: true,
        });
      }
    }
    if (online) {
      actions.push({ id: "probe", label: t("Recheck") });
      actions.push({ id: "health", label: t("Check health"), primary: true });
    }
    for (const method of authLoginMethods) {
      const job = authLoginJobs.get(method.id);
      const authUrl = job ? extractAuthUrl(job.output) : null;
      if (authUrl) {
        const canOpen =
          !method.loopback ||
          isLocalProfile(profile) ||
          job.tunnel?.status === "ready";
        if (canOpen && !actions.some((action) => action.openUrl === authUrl)) {
          actions.push({
            id: `auth-open:${method.id}`,
            label: t("Open sign-in page"),
            openUrl: authUrl,
            ...(method.loopback ? { primary: true } : {}),
          });
        }
      }
      const authCode = job && job.status === "running" ? extractAuthCode(job.output) : null;
      if (authCode) {
        const copyActionId = `auth-copy-code:${method.id}`;
        if (!actions.some((action) => action.id === copyActionId)) {
          actions.push({
            id: copyActionId,
            label: t("Copy code"),
            copyText: authCode,
          });
        }
      }
    }
    if (setup.docs) {
      actions.push({
        id: "docs",
        label: t("Installation docs"),
        openUrl: setup.docs,
      });
    }
    if (override) {
      actions.push({ id: "reset", label: t("Reset launch settings") });
    }

    const sections = [];
    for (const notice of notices) sections.push({ type: "notice", ...notice });
    sections.push({ type: "rows", title: t("Harness status"), items: rows });

    if (secretEntries.length) {
      sections.push({
        type: "form",
        id: "credential-save",
        title: t("Harness credentials"),
        hint: t("Secret values are encrypted in the plugin secret store and injected only when this Harness starts. They are never written to Profile state or Host logs."),
        submitLabel: t("Save credential"),
        fields: [
          {
            name: "secretKey",
            label: t("Credential type"),
            type: "select",
            value: secretEntries[0][0],
            options: secretEntries.map(([envName]) => ({ value: envName, label: envName })),
          },
          {
            name: "secretValue",
            label: t("API key or secret"),
            type: "password",
            value: "",
            placeholder: missingSecretEnv.length ? t("Required before the first conversation") : t("Enter a new value to replace the saved credential"),
            required: true,
          },
        ],
      });
    }

    if (authMethods.length) {
      const authItems = authMethods.map((method) => {
        const subtitleParts = [];
        if (method.description) subtitleParts.push(method.description);
        let meta = t("Not started");
        let action;
        if (method.kind === "api-key") {
          const configured = Boolean(authApiKeyConfigured.get(method.id));
          subtitleParts.push(t("Injected as {env}.", { env: method.env }));
          meta = configured ? t("Configured") : t("Not configured");
          if (configured) {
            action = { id: `auth-clear:${method.id}`, label: t("Remove API key") };
          }
        } else if (method.kind === "login") {
          const commandLine = [method.command, ...(method.args || [])].filter(Boolean).join(" ");
          if (commandLine) {
            subtitleParts.push(t("Command: {command}", { command: commandLine }));
          }
          const job = authLoginJobs.get(method.id);
          meta = job ? authJobStatusLabel(job.status) : t("Not started");
          if (job?.status === "running") {
            action = { id: `auth-cancel:${job.id}`, label: t("Cancel sign-in") };
          } else {
            action = {
              id: `auth-login:${method.id}`,
              label: job?.status === "succeeded" ? t("Sign in again") : t("Sign in"),
            };
          }
        } else {
          meta = t("Host login/config");
        }
        if (method.docs) subtitleParts.push(method.docs);
        return {
          id: method.id,
          title: `${method.label}${method.recommended ? ` · ${t("Recommended")}` : ""}`,
          subtitle: subtitleParts.join(" "),
          meta,
          ...(action ? { action } : {}),
        };
      });
      sections.push({
        type: "list",
        title: t("Authentication"),
        hint: authListHint,
        items: authItems,
      });
      for (const method of authLoginMethods) {
        const job = authLoginJobs.get(method.id);
        if (!job) continue;
        const remoteLoopback = method.loopback === true && !isLocalProfile(profile);
        if (job.error) {
          sections.push({
            type: "notice",
            tone: "error",
            text: `${method.label}: ${job.error}`,
          });
        }
        if (remoteLoopback && job.tunnel?.status === "failed") {
          const tunnelError =
            job.tunnel.error ||
            t(
              "Could not establish the local browser callback tunnel: {error}. Switch to device-code sign-in instead.",
              { error: t("Unknown error") },
            );
          sections.push({
            type: "notice",
            tone: "error",
            text: `${method.label}: ${tunnelError}`,
          });
        }
        if (remoteLoopback && job.status === "running") {
          const callbackPortKnown =
            job.callbackPort != null || extractLoopbackCallbackPort(job.output) != null;
          if (
            job.tunnel?.status === "starting" ||
            (callbackPortKnown &&
              job.tunnel?.status !== "ready" &&
              job.tunnel?.status !== "failed")
          ) {
            sections.push({
              type: "notice",
              tone: "info",
              text: t("Preparing local browser callback port…"),
            });
          }
        }
        const authCode = job.status === "running" ? extractAuthCode(job.output) : null;
        if (authCode) {
          sections.push({
            type: "notice",
            tone: "info",
            text: `${t("One-time code")}: ${authCode}`,
          });
        }
        if (job.output) {
          const outputText = job.output.length > 6000 ? job.output.slice(-6000) : job.output;
          sections.push({
            type: "notice",
            tone: job.status === "failed" ? "error" : job.status === "cancelled" ? "warn" : "info",
            text: `${t("Sign-in output")} · ${method.label}\n${outputText.trimEnd()}`,
          });
        }
        if (job.status === "running" && method.needsInput !== false) {
          sections.push({
            type: "form",
            id: `auth-input:${job.id}`,
            title: t("Complete sign-in"),
            hint: t(
              "Open the sign-in page from the output or the button above. If the CLI asks you to paste a code or confirmation here, send it below.",
            ),
            submitLabel: t("Send"),
            fields: [
              {
                name: "input",
                label: t("Verification code or response"),
                value: "",
                placeholder: t("Paste the code printed by the CLI"),
                required: true,
              },
            ],
          });
        } else if (job.status === "succeeded") {
          sections.push({
            type: "notice",
            tone: "info",
            text: t("Sign-in completed. Click Check health to verify, then start a conversation."),
          });
        }
      }
      for (const method of authApiKeyMethods) {
        const configured = Boolean(authApiKeyConfigured.get(method.id));
        const hintParts = [];
        if (method.description) hintParts.push(method.description);
        hintParts.push(
          t(
            "The key is encrypted in the plugin secret store and injected as {env} when this Harness starts.",
            { env: method.env },
          ),
        );
        if (method.provision) {
          hintParts.push(
            t("Saving this API key also configures it for this Harness on the target Host."),
          );
        }
        if (method.docs) hintParts.push(method.docs);
        sections.push({
          type: "form",
          id: `auth-save:${method.id}`,
          title: method.label,
          hint: hintParts.join(" "),
          submitLabel: configured ? t("Replace API key") : t("Save API key"),
          fields: [
            {
              name: "value",
              label: t("API key"),
              type: "password",
              value: "",
              placeholder: method.placeholder || t("Paste the API key"),
              required: true,
            },
          ],
        });
      }
    }

    if (managedProfiles.length) {
      sections.push({
        type: "list",
        title: t("Profiles"),
        hint: t("Profiles are isolated by Host, plugin, Harness and provider/model route. The active Profile is used for new sessions."),
        items: managedProfiles.map((item) => ({
          id: item.id,
          title: `${item.name}${item.id === activeManagedProfile?.id ? ` · ${t("Active")}` : ""}`,
          subtitle: `${item.label}${item.provider ? ` · ${item.provider}` : ""}${item.model ? ` · ${item.model}` : ""}`,
          meta: item.revision.slice(0, 12),
          action: item.id === activeManagedProfile?.id
            ? { id: "profile-save", label: t("Edit"), values: { profileId: item.id, profileName: item.name, credentialRef: item.credentialRef || "" } }
            : { id: "profile-active", label: t("Use for new sessions"), values: { profileId: item.id } },
        })),
      });
      sections.push({
        type: "form",
        id: "profile-save",
        title: t("Profile metadata"),
        hint: t("Credential reference is a label only. Secret values stay in the plugin secret store or Host environment and are never written to Profile state."),
        submitLabel: t("Save Profile"),
        fields: [
          { name: "profileId", label: t("Profile"), type: "select", value: activeManagedProfile?.id || managedProfiles[0].id, options: managedProfiles.map((item) => ({ value: item.id, label: item.name })) },
          { name: "profileName", label: t("Profile name"), value: activeManagedProfile?.name || "" },
          { name: "credentialRef", label: t("Credential reference"), value: activeManagedProfile?.credentialRef || "", hint: t("Optional reference such as openai-main or deepseek-team. It does not contain the key.") },
        ],
      });
    }

    if (install.length) {
      const customCommandBroken = Boolean(customCommand);
      const hasInstallable = install.some((component) => component.packages?.length || component.command || component.windowsCommand);
      const listHint =
        hasInstallable && installSupported
          ? customCommandBroken
            ? t(
                "A custom command is set, so one-click install is hidden. Fix or reset the command path above, or install the component manually.",
              )
            : t(
                "One-click install runs the official installer on {host} and keeps npm packages under the ACP Remote managed tools directory.",
                { host: hostName },
              )
          : t("Install the following components on {host}, then click Recheck.", {
              host: hostName,
            });
      sections.push({
        type: "list",
        title: t("Install {harness}", { harness: harness.name }),
        hint: listHint,
        items: install.map((component) => {
          const manualCommand = harnessComponentManualCommand(component, hostPlatform);
          const subtitleParts = [];
          if (component.description) subtitleParts.push(component.description);
          if (manualCommand) {
            subtitleParts.push(t("Manual install command: {command}", { command: manualCommand }));
          }
          if ((component.packages?.length || component.command || component.windowsCommand) && installSupported && !customCommandBroken) {
            subtitleParts.push(
              t(
                "One-click install uses the managed tools directory and does not modify the global npm prefix.",
              ),
            );
          }
          return {
            id: component.id,
            title: component.label,
            subtitle: subtitleParts.join(" "),
            meta: component.required === false ? t("Optional") : t("Required"),
          };
        }),
      });
    }

    const envHint = setup.envHint
      ? `${setup.envHint} ${t("Use the template in the field as a starting point. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.")}`
      : t(
          "Use the template in the field as a starting point. One KEY=value per line; lines starting with # are ignored. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.",
        );
    const launchFields = [];
    launchFields.push({
      name: "environment",
      label: t("Execution environment"),
      type: "select",
      value: environment,
      options: [
        { value: "auto", label: t("Automatic (ACP Remote managed tools first, system PATH fallback)") },
        { value: "system", label: t("System PATH only") },
        { value: "managed", label: t("ACP Remote managed tools only") },
      ],
      hint: t(
        "Automatic uses the ACP Remote managed tools directory first, then a compatible executable on the Host PATH. Managed mode ignores the system PATH.",
      ),
    });
    if (!isAdapter) {
      launchFields.push({
        name: "command",
        label: t("Command path"),
        value: customCommand || "",
        placeholder: harness.command || "",
        hint: t(
          "Resolved on the target Host. Enter a command name or path to an executable file (~ and $HOME are expanded); leave empty for the plugin default.",
        ),
      });
    }
    launchFields.push(
      {
        name: "args",
        label: t("Extra arguments"),
        type: "textarea",
        rows: 2,
        value: (override?.args || []).join("\n"),
        placeholder: (harness.args || []).join("\n"),
        hint: t("One argument per line; appended after the default arguments."),
      },
      {
        name: "env",
        label: t("Environment variables"),
        type: "textarea",
        rows: 3,
        value: serializeHarnessEnv(override?.env),
        placeholder:
          setup.envTemplate ||
          t("# Example for a non-secret variable\n# BASE_URL=https://api.example.com\n# LOG_LEVEL=info"),
        hint: envHint,
      },
    );
    sections.push({
      type: "form",
      id: "save",
      title: t("Launch settings"),
      hint: `${t(
        "These settings apply only to {host}. Leave a field empty to use the plugin defaults.",
        { host: hostName },
      )} ${t("Launch settings are stored in plaintext; do not put API keys or tokens here.")}`,
      submitLabel: t("Save launch settings"),
      fields: launchFields,
    });

    return {
      ok: true,
      view: {
        title: t("Harness setup"),
        description: t(
          "{plugin}: install the Harness CLI or ACP adapter and customize how it starts on each Host.",
          { plugin: context.plugin.name },
        ),
        controls,
        actions,
        sections,
        ...(runningAuthJobs.length ? { autoRefreshMs: 1000 } : {}),
      },
    };
  }

  async saveHarnessSettings(pluginId, profileId, harness, override) {
    const online = Boolean(
      profileId &&
        this.connections.get(profileId)?.status === "online" &&
        this.connections.get(profileId)?.agent,
    );
    const previous = profileId ? this.harnessSettingsEntry(profileId, pluginId, harness.id) : undefined;
    this.setHarnessSettingsEntry(profileId, pluginId, harness.id, override);
    this.flush();
    this.emitState();
    if (!online) return { ok: true };
    const synced = await this.syncPluginHarnessesToHost(profileId);
    if (synced.ok) return { ok: true };
    // Keep the previously working launch descriptor if the Host rejects the
    // new one, so one bad setting cannot break every Harness on this Host.
    this.setHarnessSettingsEntry(profileId, pluginId, harness.id, previous);
    this.flush();
    this.emitState();
    try {
      await this.syncPluginHarnessesToHost(profileId);
    } catch {
      /* best effort rollback */
    }
    return { ok: false, error: synced.error || t("Failed to sync Harness settings to the Host") };
  }

  async harnessSettingsAction(pluginId, action, input) {
    const context = this.pluginManager.harnessSettingsContext(pluginId);
    if (!context) return { ok: false, error: t("Plugin does not exist") };
    if (context.plugin.status !== "active") {
      return { ok: false, error: t("Plugin is not enabled or failed to load") };
    }
    if (!context.harnesses.length) {
      return { ok: false, error: t("This plugin does not provide a configurable Harness") };
    }
    const target = this.resolveHarnessSettingsTarget(pluginId, context, input);
    const { profileId, online, harness } = target;
    if (profileId) this.rememberHostProfile(profileId);
    const actionId = typeof action?.id === "string" ? action.id : "";
    const values = isPlainObject(action?.values) ? action.values : {};

    if (actionId === "health") {
      if (!profileId) return { ok: false, error: t("Missing Host") };
      return this.runHarnessHealthCheck(profileId, harness);
    }
    if (actionId === "credential-save") {
      const envName = typeof values.secretKey === "string" ? values.secretKey : "";
      const secretKey = secretEntriesForHarness(harness).get(envName);
      const secretValue = typeof values.secretValue === "string" ? values.secretValue : "";
      if (!secretKey) return { ok: false, error: t("Unknown credential type") };
      if (!secretValue.trim() || secretValue.length > 20000) {
        return { ok: false, error: t("Credential value is required") };
      }
      this.pluginManager.setSecret(pluginId, secretKey, secretValue);
      this.flush();
      this.emitState();
      return { ok: true };
    }
    if (
      actionId.startsWith("auth-save:") ||
      actionId.startsWith("auth-clear:") ||
      actionId.startsWith("auth-login:") ||
      actionId.startsWith("auth-cancel:") ||
      actionId.startsWith("auth-input:")
    ) {
      const methods = setupAuthMethods(harness);
      if (actionId.startsWith("auth-save:") || actionId.startsWith("auth-clear:")) {
        const isSave = actionId.startsWith("auth-save:");
        const methodId = actionId.slice(isSave ? "auth-save:".length : "auth-clear:".length);
        const method = methods.find((item) => item.id === methodId && item.kind === "api-key");
        if (!method) return { ok: false, error: t("Unknown authentication method") };
        if (isSave) {
          const secretValue = typeof values.value === "string" ? values.value.trim() : "";
          if (!secretValue || secretValue.length > 20000) {
            return { ok: false, error: t("Credential value is required") };
          }
          if (method.provision) {
            if (!profileId || !online) {
              return { ok: false, error: t("Connect the Host to configure this API key") };
            }
            try {
              await this.runHarnessAuthCommand(
                target,
                profileId,
                pluginId,
                harness,
                method.id,
                method.provision,
                {
                  stdin: method.provision.stdin === "secret" ? secretValue : null,
                  timeoutMs: 60000,
                },
              );
            } catch (error) {
              return {
                ok: false,
                error: t("Failed to configure API key: {error}", { error: errorMessage(error) }),
              };
            }
          }
          this.pluginManager.setSecret(pluginId, method.secretKey, secretValue);
          this.flush();
          this.emitState();
          return { ok: true, message: t("Credential saved") };
        }
        if (method.deprovision) {
          if (!profileId || !online) {
            return { ok: false, error: t("Connect the Host to remove this API key") };
          }
          try {
            await this.runHarnessAuthCommand(
              target,
              profileId,
              pluginId,
              harness,
              method.id,
              method.deprovision,
              { timeoutMs: 60000, includeSecrets: false },
            );
          } catch (error) {
            return {
              ok: false,
              error: t("Failed to clear API key on the Host: {error}", {
                error: errorMessage(error),
              }),
            };
          }
        }
        this.pluginManager.deleteSecret(pluginId, method.secretKey);
        this.flush();
        this.emitState();
        return { ok: true, message: t("Credential removed") };
      }
      if (actionId.startsWith("auth-login:")) {
        const methodId = actionId.slice("auth-login:".length);
        const method = methods.find((item) => item.id === methodId && item.kind === "login");
        if (!method) return { ok: false, error: t("Unknown authentication method") };
        if (!profileId || !online || !target.rt?.agent) {
          return { ok: false, error: t("Host is not connected") };
        }
        if (target.rt.info?.capabilities?.harnessAuth !== true) {
          return {
            ok: false,
            error: t(
              "The connected Host does not support sign-in commands; reconnect to update the Host",
            ),
          };
        }
        if (this.harnessAuthJobFor(profileId, pluginId, harness.id, method.id)?.status === "running") {
          return { ok: false, error: t("A sign-in is already in progress") };
        }
        const loginId = randomUUID();
        const job = {
          id: loginId,
          profileId,
          pluginId,
          harnessId: harness.id,
          methodId: method.id,
          status: "running",
          output: "",
          error: null,
          exitCode: null,
          loopback: method.loopback === true,
          needsInput: method.needsInput !== false,
          tunnel: null,
          tunnelToken: 0,
          callbackPort: null,
          startedAt: nowIso(),
          finishedAt: null,
        };
        this.harnessAuthJobs.set(loginId, job);
        this.pruneHarnessAuthJobs();
        let launchEnv;
        try {
          launchEnv = {
            ...(isPlainObject(target.override?.env) ? target.override.env : {}),
            ...(await this.harnessEnvForConversation(target.rt, harness.id)),
          };
        } catch (error) {
          this.discardHarnessAuthJob(loginId);
          return { ok: false, error: errorMessage(error) };
        }
        const binding = this.harnessProfileBinding(profileId, harness);
        try {
          const result = await target.rt.agent.request(
            "harness.auth",
            {
              pluginId,
              harnessId: harness.id,
              methodId: method.id,
              loginId,
              command: method.command,
              args: Array.isArray(method.args) ? method.args : [],
              env: launchEnv,
              profileId: binding.id,
              ...(binding.revision ? { profileRevision: binding.revision } : {}),
              credentialRef: binding.credentialRef,
            },
            AUTH_JOB_START_TIMEOUT_MS,
          );
          if (!result || result.ok !== true || result.loginId !== loginId) {
            this.discardHarnessAuthJob(loginId);
            return { ok: false, error: t("Failed to start sign-in") };
          }
        } catch (error) {
          this.discardHarnessAuthJob(loginId);
          return {
            ok: false,
            error: t("Failed to start sign-in: {error}", { error: errorMessage(error) }),
          };
        }
        return { ok: true, message: t("Sign-in started") };
      }
      if (actionId.startsWith("auth-cancel:")) {
        const loginId = actionId.slice("auth-cancel:".length);
        const job = this.harnessAuthJobs.get(loginId);
        if (
          !job ||
          job.profileId !== profileId ||
          job.pluginId !== pluginId ||
          job.harnessId !== harness.id ||
          job.status !== "running"
        ) {
          return { ok: false, error: t("Sign-in job is not running") };
        }
        if (target.rt?.agent) {
          try {
            await target.rt.agent.request(
              "harness.authCancel",
              { loginId },
              AUTH_JOB_INPUT_TIMEOUT_MS,
            );
          } catch (error) {
            return {
              ok: false,
              error: t("Cancel sign-in failed: {error}", { error: errorMessage(error) }),
            };
          }
        }
        if (job.status === "running") {
          job.status = "cancelled";
          job.finishedAt = nowIso();
        }
        await this.closeHarnessAuthTunnel(job);
        return { ok: true, message: t("Sign-in cancelled") };
      }
      if (actionId.startsWith("auth-input:")) {
        const loginId = actionId.slice("auth-input:".length);
        const job = this.harnessAuthJobs.get(loginId);
        if (
          !job ||
          job.profileId !== profileId ||
          job.pluginId !== pluginId ||
          job.harnessId !== harness.id ||
          job.status !== "running"
        ) {
          return { ok: false, error: t("Sign-in job is not running") };
        }
        if (!target.rt?.agent) return { ok: false, error: t("Host is not connected") };
        const input = typeof values.input === "string" ? values.input.trim() : "";
        if (!input || input.length > 4000 || /[\0\r\n]/.test(input)) {
          return { ok: false, error: t("Enter the verification code or confirmation text") };
        }
        try {
          await target.rt.agent.request(
            "harness.authInput",
            { loginId, input },
            AUTH_JOB_INPUT_TIMEOUT_MS,
          );
        } catch (error) {
          return {
            ok: false,
            error: t("Send sign-in input failed: {error}", { error: errorMessage(error) }),
          };
        }
        return { ok: true, message: t("Sent") };
      }
      return { ok: false, error: t("Unsupported Harness settings action") };
    }
    if (actionId === "profile-active" || actionId === "profile-delete" || actionId === "profile-save") {
      if (!profileId) return { ok: false, error: t("Missing Host") };
      const scope = this.harnessProfileScope(profileId, harness);
      const profileIdValue = typeof values.profileId === "string" ? values.profileId : "";
      if (!profileIdValue) return { ok: false, error: t("Missing Profile") };
      if (actionId === "profile-active") {
        const result = setActiveHarnessProfile(this.state.harnessProfiles, scope, profileIdValue);
        if (!result.changed) return { ok: false, error: t("Profile does not exist") };
        this.state.harnessProfiles = result.store;
        this.flush();
        this.emitState();
        return { ok: true };
      }
      if (actionId === "profile-delete") {
        const result = removeHarnessProfile(this.state.harnessProfiles, scope, profileIdValue);
        if (!result.changed) return { ok: false, error: t("Profile does not exist") };
        this.state.harnessProfiles = result.store;
        this.flush();
        this.emitState();
        return { ok: true };
      }
      const name = typeof values.profileName === "string" ? values.profileName.trim() : "";
      if (!name || name.length > 200 || /[\0\r\n]/.test(name)) {
        return { ok: false, error: t("Profile name is invalid") };
      }
      const credentialRef = typeof values.credentialRef === "string" ? values.credentialRef.trim() : "";
      const patch = {
        name,
        ...(Object.prototype.hasOwnProperty.call(values, "credentialRef")
          ? { credentialRef: credentialRef || null }
          : {}),
      };
      const result = updateHarnessProfile(this.state.harnessProfiles, scope, profileIdValue, patch);
      if (!result.changed) return { ok: false, error: t("Profile does not exist") };
      this.state.harnessProfiles = result.store;
      this.flush();
      this.emitState();
      return { ok: true };
    }

    if (actionId === "save") {
      if (!profileId) return { ok: false, error: t("Missing Host") };
      const parsed = parseHarnessOverrideForm(values, harness);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      // Users often paste `DEEPSEEK_API_KEY=...` into the environment editor
      // even though Harness-declared secrets have a dedicated credential form.
      // Accept that input, move it into the encrypted plugin secret store, and
      // keep the launch override free of plaintext credentials.
      const secretEntries = allSecretEntriesForHarness(harness);
      const migrated = [];
      let override = parsed.value;
      if (override?.env && secretEntries.size) {
        const nextEnv = { ...override.env };
        for (const [envName, secretKey] of secretEntries) {
          if (!Object.prototype.hasOwnProperty.call(nextEnv, envName)) continue;
          const value = nextEnv[envName];
          if (typeof value !== "string" || !value.trim()) continue;
          let previous;
          try {
            previous = this.pluginManager.getSecret(pluginId, secretKey);
          } catch {
            previous = undefined;
          }
          this.pluginManager.setSecret(pluginId, secretKey, value);
          migrated.push({ secretKey, previous });
          delete nextEnv[envName];
        }
        override = { ...override };
        if (Object.keys(nextEnv).length) override.env = nextEnv;
        else delete override.env;
        if (!Object.keys(override).length) override = undefined;
      }
      const result = await this.saveHarnessSettings(pluginId, profileId, harness, override);
      if (!result.ok && migrated.length) {
        for (const item of migrated) {
          if (typeof item.previous === "string") this.pluginManager.setSecret(pluginId, item.secretKey, item.previous);
          else this.pluginManager.deleteSecret(pluginId, item.secretKey);
        }
        this.flush();
        this.emitState();
      }
      return result;
    }
    if (actionId === "reset") {
      if (!profileId) return { ok: false, error: t("Missing Host") };
      return this.saveHarnessSettings(pluginId, profileId, harness, undefined);
    }
    if (actionId === "probe") {
      if (!online) return { ok: false, error: t("Host is not connected") };
      // A full sync also re-pushes the launch settings and clears the Host's
      // discovery cache before it re-probes commands.
      return this.syncPluginHarnessesToHost(profileId);
    }
    if (actionId === "install" || actionId.startsWith("install:")) {
      if (!online) return { ok: false, error: t("Host is not connected") };
      const rt = this.connections.get(profileId);
      if (rt?.info?.capabilities?.harnessInstall !== true) {
        return { ok: false, error: t("Package installation is not supported by this Host") };
      }
      const componentId =
        typeof values.componentId === "string"
          ? values.componentId
          : actionId.startsWith("install:")
            ? actionId.slice("install:".length)
            : "";
      const component = (harness.setup?.install || []).find((item) => item.id === componentId);
      if (!component) return { ok: false, error: t("Missing install component") };
      const installCommand = harnessComponentManualCommand(component, target.rt?.info?.platform);
      if ((!Array.isArray(component.packages) || !component.packages.length) && !installCommand) {
        return { ok: false, error: t("This component has no one-click installer") };
      }
      try {
        const installed = await rt.agent.request(
          "harness.install",
            {
              pluginId,
              harnessId: harness.id,
              ...harnessInstallRequest(
                { ...component, command: component.command || installCommand },
                target.rt?.info?.platform,
                target.override?.environment || harness.environment || undefined,
              ),
            },
          660000,
        );
        if (!installed || installed.ok !== true) {
          return { ok: false, error: t("Installation failed") };
        }
        const refreshed = await this.refreshHarnesses(profileId);
        if (!refreshed.ok) {
          return {
            ok: false,
            error: t(
              "The packages were installed, but refreshing the Harness list failed: {error}",
              { error: refreshed.error || "" },
            ),
          };
        }
        this.emitState();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: t("Installation failed: {error}", { error: errorMessage(error) }) };
      }
    }
    return { ok: false, error: t("Unsupported Harness settings action") };
  }

  async renderPluginSettings(pluginId, settingsId, input) {
    if (settingsId === HARNESS_SETTINGS_ID) return this.renderHarnessSettings(pluginId, input);
    return this.pluginManager.renderSettings(pluginId, settingsId, input);
  }

  async pluginSettingsAction(pluginId, settingsId, action, input) {
    if (settingsId === HARNESS_SETTINGS_ID) return this.harnessSettingsAction(pluginId, action, input);
    return this.pluginManager.settingsAction(pluginId, settingsId, action, input);
  }

  async listPluginMarket() {
    return this.pluginManager.listPluginMarket();
  }

  pluginMarketOperationName(pluginId) {
    const catalog = this.pluginManager.marketCatalog?.get?.(pluginId);
    if (catalog && typeof catalog.name === "string" && catalog.name) return catalog.name;
    const installed = this.pluginManager.list().find((plugin) => plugin.id === pluginId);
    return installed?.name || pluginId;
  }

  startPluginOperation(pluginId, kind) {
    const now = nowIso();
    const entry = {
      pluginId,
      name: this.pluginMarketOperationName(pluginId),
      kind,
      status: "running",
      phase: "queued",
      bytes: 0,
      totalBytes: null,
      percent: null,
      error: null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    this.pluginOperations.set(pluginId, entry);
    this.pluginOperationEmitAt.delete(pluginId);
    this.emitState();
    return entry;
  }

  updatePluginOperation(pluginId, update) {
    const entry = this.pluginOperations.get(pluginId);
    if (!entry || entry.status !== "running" || !update || typeof update !== "object") return;
    let phaseChanged = false;
    if (typeof update.name === "string" && update.name) entry.name = update.name;
    if (typeof update.phase === "string" && update.phase) {
      phaseChanged = update.phase !== entry.phase;
      entry.phase = update.phase;
    }
    if (typeof update.bytes === "number" && Number.isFinite(update.bytes)) {
      entry.bytes = Math.max(0, update.bytes);
    }
    if (update.totalBytes === null) entry.totalBytes = null;
    else if (
      typeof update.totalBytes === "number" &&
      Number.isFinite(update.totalBytes) &&
      update.totalBytes > 0
    ) {
      entry.totalBytes = update.totalBytes;
    }
    if (update.percent === null) entry.percent = null;
    else if (typeof update.percent === "number" && Number.isFinite(update.percent)) {
      entry.percent = Math.max(0, Math.min(100, Math.round(update.percent)));
    }
    entry.updatedAt = nowIso();
    const now = Date.now();
    const last = this.pluginOperationEmitAt.get(pluginId) || 0;
    if (phaseChanged || entry.percent === 100 || now - last >= 100) {
      this.pluginOperationEmitAt.set(pluginId, now);
      this.emitState();
    }
  }

  finishPluginOperation(pluginId, outcome = {}) {
    const entry = this.pluginOperations.get(pluginId);
    if (!entry) return;
    const now = nowIso();
    entry.status = outcome.status || "succeeded";
    entry.phase = outcome.phase || entry.phase;
    entry.error = outcome.error ?? null;
    if (outcome.percent !== undefined) entry.percent = outcome.percent;
    if (outcome.bytes !== undefined) entry.bytes = outcome.bytes;
    if (outcome.totalBytes !== undefined) entry.totalBytes = outcome.totalBytes;
    entry.updatedAt = now;
    entry.finishedAt = now;
    this.pluginOperationEmitAt.set(pluginId, Date.now());
    this.emitState();
    if (entry.status === "succeeded") {
      const finishedAt = entry.finishedAt;
      const timer = setTimeout(() => {
        if (this.pluginOperations.get(pluginId)?.finishedAt === finishedAt) {
          this.pluginOperations.delete(pluginId);
          this.pluginOperationEmitAt.delete(pluginId);
          this.emitState();
        }
      }, 4000);
      timer.unref?.();
    }
  }

  dismissPluginOperation(pluginId) {
    if (this.pluginOperations.delete(pluginId)) {
      this.pluginOperationEmitAt.delete(pluginId);
      this.emitState();
    }
    return { ok: true };
  }

  pluginOperationsSnapshot() {
    return [...this.pluginOperations.values()].map((entry) => ({ ...entry }));
  }

  async installPluginFromMarket(pluginId, options = {}) {
    if (this.pluginOperations.get(pluginId)?.status === "running") {
      return { ok: false, error: t("This plugin is already being installed or updated") };
    }
    this.startPluginOperation(pluginId, "install");
    try {
      const result = await this.pluginManager.installMarketPlugin(pluginId, {
        ...options,
        onProgress: (update) => this.updatePluginOperation(pluginId, update),
      });
      if (result.cancelled) {
        this.pluginOperations.delete(pluginId);
        this.pluginOperationEmitAt.delete(pluginId);
        this.emitState();
        return result;
      }
      await this.syncPluginHarnesses();
      if (result.ok) {
        this.clearHarnessInstallEntries(pluginId);
      }
      this.finishPluginOperation(pluginId, {
        status: result.ok ? "succeeded" : "failed",
        phase: result.ok ? "installed" : "failed",
        ...(result.ok ? { percent: 100 } : {}),
        error: result.ok ? null : result.error || t("Operation failed"),
      });
      if (result.ok) {
        // Return as soon as the plugin package itself is installed so the
        // renderer releases this plugin's busy state. Harness CLI dependency
        // installation continues in the background and is reported through
        // harnessInstallProgress (with retryable failure entries).
        const task = this.startPluginHarnessDependencies(pluginId);
        if (options?.awaitHarnessDependencies === true) {
          result.harnessInstalls = await task;
        } else {
          result.harnessInstallPending = true;
          void task.then((installs) => {
            result.harnessInstalls = installs;
          });
        }
      }
      return result;
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error);
      this.finishPluginOperation(pluginId, {
        status: "failed",
        phase: "failed",
        error: message,
      });
      throw error;
    }
  }

  /**
   * Deduplicate background dependency installs for one plugin and keep the
   * promise available to explicit callers such as Harness auto-setup and tests.
   */
  startPluginHarnessDependencies(pluginId) {
    const existing = this.harnessInstallTasks.get(pluginId);
    if (existing) return existing;
    this.harnessInstallResults.delete(pluginId);
    const task = this.installPluginHarnessDependencies(pluginId)
      .catch((error) => {
        const message = errorMessage(error);
        this.pluginManager.emitLog(
          pluginId,
          "warn",
          t("Automatic Harness dependency installation failed: {label}", { label: message }),
        );
        return [{ profileId: "", pluginId, harnessId: "", ok: false, error: message }];
      })
      .then((installs) => {
        this.harnessInstallResults.set(pluginId, installs);
        return installs;
      })
      .finally(() => {
        if (this.harnessInstallTasks.get(pluginId) === task) {
          this.harnessInstallTasks.delete(pluginId);
        }
      });
    this.harnessInstallTasks.set(pluginId, task);
    return task;
  }

  /** Await an in-flight background dependency installation for a plugin. */
  async waitForPluginHarnessDependencies(pluginId) {
    if (typeof pluginId !== "string" || !pluginId) return [];
    const task = this.harnessInstallTasks.get(pluginId);
    if (task) return await task;
    return this.harnessInstallResults.get(pluginId) || [];
  }

  async updatePluginFromMarket(pluginId, options) {
    if (this.pluginOperations.get(pluginId)?.status === "running") {
      return { ok: false, error: t("This plugin is already being installed or updated") };
    }
    this.startPluginOperation(pluginId, "update");
    try {
      const result = await this.pluginManager.updateMarketPlugin(pluginId, {
        ...options,
        onProgress: (update) => this.updatePluginOperation(pluginId, update),
      });
      if (result.cancelled) {
        this.pluginOperations.delete(pluginId);
        this.pluginOperationEmitAt.delete(pluginId);
        this.emitState();
        return result;
      }
      await this.syncPluginHarnesses();
      if (result.ok && result.updated) {
        result.harnessUpdates = await this.autoUpdatePluginHarnesses(pluginId);
      }
      this.finishPluginOperation(pluginId, {
        status: result.ok ? "succeeded" : "failed",
        phase: result.ok ? "installed" : "failed",
        ...(result.ok ? { percent: 100 } : {}),
        error: result.ok ? null : result.error || t("Operation failed"),
      });
      return result;
    } catch (error) {
      const message = error?.message ? String(error.message) : String(error);
      this.finishPluginOperation(pluginId, {
        status: "failed",
        phase: "failed",
        error: message,
      });
      throw error;
    }
  }

  async updatePluginsFromMarket(pluginIds, options) {
    const result = await this.pluginManager.updateMarketPlugins(pluginIds, options);
    if (result.ok && result.results?.length) {
      await this.syncPluginHarnesses();
      this.emitState();
    }
    return result;
  }

  harnessInstallProgressSnapshot() {
    return [...this.harnessInstallProgress.values()].map((entry) => ({
      ...entry,
      packages: Array.isArray(entry.packages) ? [...entry.packages] : [],
    }));
  }

  clearHarnessInstallEntries(pluginId) {
    for (const [id, entry] of this.harnessInstallProgress) {
      if (pluginId && entry.pluginId !== pluginId) continue;
      this.harnessInstallProgress.delete(id);
    }
  }

  updateHarnessInstallProgress(profileId, params) {
    const pluginId = typeof params?.pluginId === "string" ? params.pluginId : "";
    const harnessId = typeof params?.harnessId === "string" ? params.harnessId : "";
    if (!pluginId || !harnessId) return;
    let changed = false;
    for (const entry of this.harnessInstallProgress.values()) {
      if (
        entry.profileId !== profileId ||
        entry.pluginId !== pluginId ||
        entry.harnessId !== harnessId ||
        entry.status !== "installing"
      ) {
        continue;
      }
      if (typeof params.phase === "string" && /^(queued|preparing|installing|verifying)$/.test(params.phase)) {
        entry.phase = params.phase;
      }
      if (typeof params.dir === "string") entry.dir = params.dir;
      if (Array.isArray(params.packages)) {
        entry.packages = params.packages.filter((item) => typeof item === "string");
      }
      if (typeof params.command === "string") entry.command = params.command;
      if (typeof params.environment === "string") entry.environment = params.environment;
      entry.phaseUpdatedAt = nowIso();
      changed = true;
    }
    if (changed) this.emitState();
  }

  async retryPluginHarnessDependencies(pluginId) {
    const context = this.pluginManager.harnessSettingsContext(pluginId);
    if (!context || context.plugin.status !== "active") {
      return { ok: false, error: t("Plugin is not enabled or failed to load") };
    }
    this.clearHarnessInstallEntries(pluginId);
    this.emitState();
    const harnessInstalls = await this.installPluginHarnessDependencies(pluginId);
    const failures = harnessInstalls.filter((item) => !item.ok);
    if (failures.length) {
      return {
        ok: false,
        error: failures.map((item) => item.error).filter(Boolean).join("\n") || t("Installation failed"),
        harnessInstalls,
      };
    }
    return { ok: true, harnessInstalls };
  }

  /** Install every required official Harness component after a market install. */
  async installPluginHarnessDependencies(pluginId) {
    // console.error("installPluginHarnessDependencies", pluginId);
    const context = this.pluginManager.harnessSettingsContext(pluginId);
    if (!context || context.plugin.status !== "active") return [];
    const installs = [];
    for (const [profileId, rt] of this.connections) {
      if (!rt || rt.status !== "online" || !rt.agent) continue;
      if (rt.info?.capabilities?.harnessInstall !== true) continue;
      const plan = planHarnessAutoInstall(context, rt.info?.harnesses || [], pluginId);
      for (const item of plan) {
        const override = this.harnessSettingsEntry(profileId, pluginId, item.harnessId);
        const contextHarness = context.harnesses.find((entry) => entry.id === item.harnessId);
        if (override?.command) continue;
        const entryId = `${profileId}|${pluginId}|${item.harnessId}|${item.componentId}`;
        const hostProfile =
          this.state.profiles.find((profile) => profile.id === profileId) || rt.profile;
        const hostName =
          rt.profile?.name ||
          (hostProfile ? profileLabel(hostProfile) : "") ||
          profileId;
        const entry = {
          id: entryId,
          pluginId,
          pluginName: context.plugin.name || pluginId,
          harnessId: item.harnessId,
          componentId: item.componentId,
          label: item.label || item.harnessId,
          packages: Array.isArray(item.packages) ? [...item.packages] : [],
          command: item.command || null,
          environment: "auto",
          profileId,
          hostName,
          phase: "queued",
          status: "installing",
          startedAt: nowIso(),
          phaseUpdatedAt: nowIso(),
          finishedAt: null,
          dir: null,
          error: null,
          log: null,
          canRetry: false,
        };
        this.harnessInstallProgress.set(entryId, entry);
        this.emitState();
        try {
          const installed = await rt.agent.request(
            "harness.install",
            {
              pluginId,
              harnessId: item.harnessId,
              ...harnessInstallRequest(
                item,
                rt.info?.platform,
                override?.environment || contextHarness?.environment || undefined,
              ),
            },
            660000,
          );
          const record = {
            profileId,
            pluginId,
            harnessId: item.harnessId,
            componentId: item.componentId,
            ok: installed?.ok === true,
            ...(installed?.ok === true ? {} : { error: installed?.error || t("Installation failed") }),
          };
          installs.push(record);
          if (record.ok) {
            const current = this.harnessInstallProgress.get(entryId);
            if (current) {
              current.phase = "verifying";
              current.phaseUpdatedAt = nowIso();
              this.emitState();
            }
            await this.refreshHarnesses(profileId);
            if (this.harnessInstallProgress.get(entryId) === current) {
              this.harnessInstallProgress.delete(entryId);
              this.emitState();
            }
          } else {
            const current = this.harnessInstallProgress.get(entryId);
            if (current) {
              current.status = "failed";
              current.phase = "failed";
              current.error = record.error || t("Installation failed");
              current.log = current.error;
              current.canRetry = true;
              current.finishedAt = nowIso();
              this.emitState();
            }
            this.pluginManager.emitLog(
              pluginId,
              "warn",
              t("Automatic Harness dependency installation failed: {label}", {
                label: `${item.label} (${record.error})`,
              }),
            );
          }
        } catch (error) {
          const message = errorMessage(error);
          const current = this.harnessInstallProgress.get(entryId);
          if (current) {
            current.status = "failed";
            current.phase = "failed";
            current.error = message;
            current.log = message;
            current.canRetry = true;
            current.finishedAt = nowIso();
            this.emitState();
          }
          installs.push({
            profileId,
            pluginId,
            harnessId: item.harnessId,
            componentId: item.componentId,
            ok: false,
            error: message,
          });
          this.pluginManager.emitLog(
            pluginId,
            "warn",
            t("Automatic Harness dependency installation failed: {label}", {
              label: `${item.label} (${message})`,
            }),
          );
        }
      }
    }
    return installs;
  }

  /**
   * After a market plugin update, compare each contributed Harness's reported
   * version with the updated setup requirements and refresh outdated/missing
   * ACP adapters through harness.install on connected Hosts that support it.
   * Unversioned package specs are refreshed because the plugin update itself
   * may depend on a newer adapter build.
   */
  async autoUpdatePluginHarnesses(pluginId) {
    const context = this.pluginManager.harnessSettingsContext(pluginId);
    if (!context || context.plugin.status !== "active") return [];
    const updates = [];
    for (const [profileId, rt] of this.connections) {
      if (!rt || rt.status !== "online" || !rt.agent) continue;
      if (rt.info?.capabilities?.harnessInstall !== true) continue;
      const plan = planHarnessAutoInstall(
        context,
        rt.info?.harnesses || [],
        pluginId,
        { refreshUnversioned: true },
      );
      for (const item of plan) {
        const override = this.harnessSettingsEntry(profileId, pluginId, item.harnessId);
        if (override?.command) continue;
        const key = autoInstallAttemptKey({
          pluginId,
          pluginVersion: context.plugin.version,
          harnessId: item.harnessId,
          componentId: item.componentId,
          packages: item.packages,
        });
        try {
          const installed = await rt.agent.request(
            "harness.install",
            {
              pluginId,
              harnessId: item.harnessId,
              ...harnessInstallRequest(
                item,
                rt.info?.platform,
                override?.environment ||
                  rt.info?.harnesses?.find((entry) => entry?.id === item.harnessId)?.environment ||
                  "managed",
              ),
            },
            660000,
          );
          this.state.harnessAutoInstall[key] = nowIso();
          this.save();
          if (!installed || installed.ok !== true) {
            const error = installed?.error || t("Installation failed");
            this.pluginManager.emitLog(
              pluginId,
              "warn",
              t("Automatic Harness dependency installation failed: {label}", {
                label: `${item.label} (${error})`,
              }),
            );
            updates.push({
              profileId,
              pluginId,
              harnessId: item.harnessId,
              componentId: item.componentId,
              ok: false,
              error,
            });
            continue;
          }
          updates.push({
            profileId,
            pluginId,
            harnessId: item.harnessId,
            componentId: item.componentId,
            ok: true,
          });
          await this.refreshHarnesses(profileId);
        } catch (error) {
          this.state.harnessAutoInstall[key] = nowIso();
          this.save();
          const message = errorMessage(error);
          this.pluginManager.emitLog(
            pluginId,
            "warn",
            t("Automatic Harness dependency installation failed: {label}", {
              label: `${item.label} (${message})`,
            }),
          );
          updates.push({
            profileId,
            pluginId,
            harnessId: item.harnessId,
            componentId: item.componentId,
            ok: false,
            error: message,
          });
        }
      }
    }
    if (updates.length) this.emitState();
    return updates;
  }

  /**
   * Bootstrap the local Host: detect already-installed Harness CLIs, install
   * the matching official market plugins, then install missing ACP adapters
   * through harness.install. Runs in the background after the local Host
   * connects; explicit calls (tests, future retry UI) reuse the same promise.
   */
  async autoSetupLocalHarnesses(profileId = LOCAL_PROFILE_ID) {
    if (this.harnessAutoSetupInFlight) return this.harnessAutoSetupInFlight;
    const run = this.runHarnessAutoSetup(profileId)
      .catch((error) => ({ ok: false, error: errorMessage(error) }))
      .finally(() => {
        if (this.harnessAutoSetupInFlight === run) this.harnessAutoSetupInFlight = null;
      });
    this.harnessAutoSetupInFlight = run;
    return run;
  }

  autoInstallRecentlyAttempted(key, now = Date.now()) {
    const stamp = this.state.harnessAutoInstall?.[key];
    if (typeof stamp !== "string") return false;
    const at = Date.parse(stamp);
    return Number.isFinite(at) && now - at < HARNESS_AUTO_INSTALL_RETRY_MS;
  }

  async runHarnessAutoSetup(profileId) {
    const rt = this.connections.get(profileId);
    if (!rt || rt.status !== "online" || !rt.agent) {
      return { ok: false, error: t("Not connected to a server") };
    }
    if (!isLocalProfile(rt.profile)) {
      return { ok: true, skipped: true, installedPlugins: [], installedPackages: [] };
    }
    const market = await this.pluginManager.listPluginMarket();
    if (!market || market.ok !== true) {
      return { ok: false, error: market?.error || t("Failed to load plugin market") };
    }
    const entries = (market.plugins || []).filter(
      (entry) => entry?.detection?.autoInstall === true,
    );
    if (!entries.length) {
      return { ok: true, installedPlugins: [], installedPackages: [] };
    }
    const commands = [...new Set(entries.flatMap((entry) => entry.detection.commands || []))];
    const found = await findLocalCommands(commands);
    const detected = selectDetectedMarketPlugins(entries, found);
    if (!detected.length) {
      return { ok: true, installedPlugins: [], installedPackages: [] };
    }

    const installedPlugins = [];
    const installedPackages = [];
    for (const entry of detected) {
      if (entry.installed) continue;
      const result = await this.installPluginFromMarket(entry.id, {
        awaitHarnessDependencies: true,
      });
      if (result?.ok) {
        installedPlugins.push(entry.id);
        for (const install of result.harnessInstalls || []) {
          if (install.ok) {
            installedPackages.push({
              pluginId: install.pluginId,
              harnessId: install.harnessId,
              componentId: install.componentId,
            });
          }
        }
      } else {
        this.pluginManager.emitLog(
          null,
          "warn",
          t("Automatic Harness plugin installation failed: {error}", {
            error: result?.error || "",
          }),
        );
      }
    }
    // The market install path syncs the Host itself. When every detected
    // plugin was already installed, sync once so host availability reflects
    // the current plugin state before we decide whether an adapter is needed.
    if (!installedPlugins.length) {
      await this.syncPluginHarnessesToHost(profileId);
    }

    for (const entry of detected) {
      const context = this.pluginManager.harnessSettingsContext(entry.id);
      if (!context || context.plugin.status !== "active") continue;
      const target = this.connections.get(profileId);
      if (!target || target.status !== "online" || !target.agent) continue;
      if (target.info?.capabilities?.harnessInstall !== true) continue;
      const plan = planHarnessAutoInstall(context, target.info?.harnesses || [], entry.id);
      for (const item of plan) {
        // Respect an explicit custom command: npm install would not affect it.
        const override = this.harnessSettingsEntry(profileId, entry.id, item.harnessId);
        if (override?.command) continue;
        const key = autoInstallAttemptKey({
          pluginId: entry.id,
          pluginVersion: context.plugin.version,
          harnessId: item.harnessId,
          componentId: item.componentId,
          packages: item.packages,
        });
        if (this.autoInstallRecentlyAttempted(key)) continue;
        try {
          const installed = await target.agent.request(
            "harness.install",
            {
              pluginId: entry.id,
              harnessId: item.harnessId,
              ...harnessInstallRequest(item, target.info?.platform, "managed"),
            },
            660000,
          );
          this.state.harnessAutoInstall[key] = nowIso();
          this.save();
          if (!installed || installed.ok !== true) {
            this.pluginManager.emitLog(
              entry.id,
              "warn",
              t("Automatic Harness dependency installation failed: {label}", {
                label: `${item.label} (${installed?.error || ""})`,
              }),
            );
            continue;
          }
          installedPackages.push({
            pluginId: entry.id,
            harnessId: item.harnessId,
            componentId: item.componentId,
          });
          await this.refreshHarnesses(profileId);
        } catch (error) {
          this.state.harnessAutoInstall[key] = nowIso();
          this.save();
          this.pluginManager.emitLog(
            entry.id,
            "warn",
            t("Automatic Harness dependency installation failed: {label}", {
              label: `${item.label} (${errorMessage(error)})`,
            }),
          );
        }
      }
    }
    this.emitState();
    return {
      ok: true,
      detected: detected.map((entry) => entry.id),
      installedPlugins,
      installedPackages,
    };
  }

  async autoConnect() {
    const ids = [...new Set(this.state.connectedProfileIds || [])];
    const profiles = ids
      .map((id) => this.state.profiles.find((p) => p.id === id))
      .filter(Boolean);
    if (!profiles.length) return { ok: false, error: t("No saved servers") };
    const activeId = this.state.activeProfileId;
    // Connect saved Hosts in parallel; one slow or failing Host must not delay
    // or block the others.
    const results = await Promise.all(
      profiles.map((profile) =>
        Promise.resolve()
          .then(() => this.connectProfile(profile))
          .catch((error) => ({ ok: false, error: errorMessage(error) })),
      ),
    );
    let ok = false;
    let lastError = null;
    for (const result of results) {
      if (result?.ok) ok = true;
      else lastError = result?.error || lastError;
    }
    // Reconnecting each Host must not change which Host is the default for new
    // conversations; keep the user's saved selection.
    if (activeId && this.state.profiles.some((p) => p.id === activeId)) {
      this.state.activeProfileId = activeId;
      this.flush();
      this.emitState();
    }
    return ok ? { ok: true } : { ok: false, error: lastError || t("Connection failed") };
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    for (const job of this.harnessAuthJobs.values()) {
      void this.closeHarnessAuthTunnel(job);
    }
    this.harnessAuthJobs.clear();
    for (const snapshot of this.gitTurnSnapshots.values()) {
      if (snapshot.source !== "local") continue;
      for (const location of snapshot.locations || []) {
        if (location?.token) void discardGitTurnSnapshot(location.token);
      }
    }
    this.gitTurnSnapshots.clear();
    this.disposePeer();
    try {
      this.network?.close();
    } catch {
      /* ignore */
    }
    try {
      this.pluginManager.dispose();
    } catch {
      /* ignore */
    }
    for (const conv of this.state.conversations) {
      const rt = this.runtime.get(conv.id);
      if (rt?.running || conv.status === "running") {
        this.markLatestAssistantTurnIncomplete(conv, "interrupted");
      }
      this.persistLatestAssistant(conv);
    }
    for (const [id, rt] of this.connections) {
      // Invalidate in-flight connects and make stale results harmless.
      rt.cancelled = true;
      this.connectGenerations.set(id, (this.connectGenerations.get(id) || 0) + 1);
      try {
        rt.agent?.stop();
      } catch {
        /* ignore */
      }
      rt.agent = null;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    clearTimeout(this.messageEventTimer);
    this.pendingMessageEvents.clear();
    this.flush();
  }
}

Object.assign(Controller.prototype, peerMethods);

function publicHostInfo(info) {
  if (!info) return null;
  return {
    hostname: info.hostname,
    platform: info.platform,
    arch: info.arch,
    node: info.node,
    home: info.home,
    hostVersion: info.hostVersion,
    protocol: info.protocol ?? null,
    capabilities: info.capabilities ?? null,
    nodeRuntime: info.nodeRuntime || null,
    managedProfiles: Array.isArray(info.managedProfiles)
      ? info.managedProfiles.map((item) => ({ id: item.id, directory: item.directory || null }))
      : [],
    harnesses: (info.harnesses || []).map((h) => ({
      id: h.id,
      kind: h.kind,
      name: h.name,
      source: h.source,
      pluginId: h.pluginId || null,
      pluginConnectionId: h.pluginConnectionId || null,
      command: h.command,
      args: h.args,
      available: h.available,
      version: h.version,
      error: h.error || null,
      supportsOnlyA: Boolean(h.supportsOnlyA),
      environment: h.environment || "auto",
      ...(h.creatable === false ? { creatable: false } : {}),
    })),
    warnings: info.warnings || [],
  };
}
