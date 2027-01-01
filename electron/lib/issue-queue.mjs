// Local built-in Issue queue (Beta13 experiment).
//
// An offline, account-free, file-backed issue store intended to become the
// canonical queue for the autonomous iteration orchestrator and pre-release QA
// runs. Every mutation carries an explicit actor id (`agent:<id>`,
// `human:<name>`, `system:<id>`), validates the workflow transition, appends to
// an audit log and persists the store atomically. GitHub Issues remain an
// optional later adapter; this module never needs network access.

import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const ISSUE_QUEUE_VERSION = 1;
export const ISSUE_STATUSES = Object.freeze([
  "open",
  "in_progress",
  "fixed",
  "verified",
  "closed",
  "duplicate",
]);
export const ISSUE_SEVERITIES = Object.freeze(["blocker", "major", "minor", "polish"]);
export const ISSUE_KINDS = Object.freeze(["bug", "enhancement", "question"]);
export const ISSUE_SOURCES = Object.freeze(["qa", "test", "reviewer", "user", "agent"]);

// open -> in_progress -> fixed -> verified -> closed. Reopen and forced
// corrections are explicit so the audit trail always explains a backwards move.
export const ISSUE_TRANSITIONS = Object.freeze({
  open: Object.freeze(["in_progress", "fixed", "duplicate"]),
  in_progress: Object.freeze(["open", "fixed", "duplicate"]),
  fixed: Object.freeze(["in_progress", "verified", "duplicate"]),
  verified: Object.freeze(["fixed", "closed", "duplicate"]),
  closed: Object.freeze(["open"]),
  duplicate: Object.freeze(["open"]),
});

const ACTOR_RE = /^(?:agent|human|system):[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;
const LIMITS = Object.freeze({
  actor: 80,
  title: 300,
  body: 100_000,
  comment: 50_000,
  fingerprint: 240,
  area: 80,
  label: 48,
  labels: 16,
  evidenceType: 32,
  evidenceValue: 20_000,
  evidence: 100,
  links: 24,
  linkKey: 64,
  linkValue: 2_000,
  assignees: 16,
  history: 2_000,
  comments: 2_000,
  search: 200,
});
const STORE_FILE = "issues.json";
const BACKUP_FILE = "issues.json.bak";
const EVENTS_FILE = "events.jsonl";
const LOCK_FILE = ".lock";
const LOCK_TIMEOUT_MS = 15_000;
const LOCK_STALE_MS = 30_000;

export class IssueQueueError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "IssueQueueError";
    this.code = code;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, { max, label, multiline = false, required = false }) {
  if (value === undefined || value === null) {
    if (required) throw new IssueQueueError("EINVAL", `${label} is required`);
    return "";
  }
  if (typeof value !== "string") {
    throw new IssueQueueError("EINVAL", `${label} must be a string`);
  }
  if (value.includes("\0")) throw new IssueQueueError("EINVAL", `${label} must not contain NUL`);
  let text = multiline
    ? value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
    : value.replace(/\s+/g, " ").trim();
  if (text.length > max) {
    throw new IssueQueueError("EINVAL", `${label} is longer than ${max} characters`);
  }
  if (required && !text) throw new IssueQueueError("EINVAL", `${label} is required`);
  return text;
}

function oneOf(value, allowed, label, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new IssueQueueError(
      "EINVAL",
      `${label} must be one of: ${allowed.join(", ")} (got ${JSON.stringify(value)})`,
    );
  }
  return normalized;
}

/** Normalize an actor id. Bare names default to the `agent:` namespace. */
export function normalizeActor(value, fallback = "human:local") {
  const raw = value === undefined || value === null ? "" : String(value).trim();
  if (!raw) return normalizeActor(fallback);
  const candidate = raw.includes(":") ? raw : `agent:${raw}`;
  if (candidate.length > LIMITS.actor || !ACTOR_RE.test(candidate)) {
    throw new IssueQueueError(
      "EINVAL",
      `actor must look like agent:<id>, human:<name> or system:<id> (got ${JSON.stringify(value)})`,
    );
  }
  return candidate;
}

/** Default queue directory, aligned with the Electron app's state directory. */
export function defaultIssueQueueDir(env = process.env, platform = process.platform) {
  if (env.ACP_REMOTE_ISSUE_QUEUE_DIR?.trim()) {
    return resolve(env.ACP_REMOTE_ISSUE_QUEUE_DIR.trim());
  }
  let stateDir;
  if (env.ACP_REMOTE_STATE_DIR?.trim()) {
    stateDir = resolve(env.ACP_REMOTE_STATE_DIR.trim());
  } else if (platform === "win32") {
    stateDir = join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "acp-remote");
  } else if (platform === "darwin") {
    stateDir = join(homedir(), "Library", "Application Support", "acp-remote");
  } else {
    stateDir = join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "acp-remote");
  }
  return resolve(join(stateDir, "issue-queue"));
}

/** Derive a stable fingerprint from area/kind/title when none is supplied. */
export function deriveFingerprint({ area = "general", kind = "bug", title = "" } = {}) {
  const normalizedTitle = String(title)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const digest = createHash("sha256")
    .update(`${kind}|${area}|${normalizedTitle}`)
    .digest("hex")
    .slice(0, 32);
  return `auto:${digest}`;
}

function normalizeFingerprint(value, seed) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return deriveFingerprint(seed);
  }
  const text = String(value).replace(/\s+/g, " ").trim();
  if (!text || text.length > LIMITS.fingerprint) {
    throw new IssueQueueError("EINVAL", `fingerprint must be 1-${LIMITS.fingerprint} characters`);
  }
  return text;
}

function normalizeLabels(input) {
  if (input === undefined || input === null) return [];
  const list = Array.isArray(input) ? input : [input];
  const labels = [];
  for (const raw of list) {
    if (typeof raw !== "string") throw new IssueQueueError("EINVAL", "labels must be strings");
    const label = raw.trim().replace(/\s+/g, " ");
    if (!label) continue;
    if (label.length > LIMITS.label) {
      throw new IssueQueueError("EINVAL", `label is longer than ${LIMITS.label} characters`);
    }
    if (!labels.includes(label)) labels.push(label);
  }
  if (labels.length > LIMITS.labels) {
    throw new IssueQueueError("EINVAL", `at most ${LIMITS.labels} labels are allowed`);
  }
  return labels;
}

function normalizeEvidence(input, actor, at) {
  if (input === undefined || input === null) return [];
  const list = Array.isArray(input) ? input : [input];
  const evidence = [];
  for (const item of list) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed) continue;
      const match = /^(command|log|screenshot|file|note):([\s\S]+)$/.exec(trimmed);
      const type = match ? match[1] : "note";
      const value = (match ? match[2] : trimmed).trim();
      if (!value) continue;
      if (value.length > LIMITS.evidenceValue) {
        throw new IssueQueueError(
          "EINVAL",
          `evidence is longer than ${LIMITS.evidenceValue} characters`,
        );
      }
      evidence.push({ type, value, actor, at });
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const type = cleanText(item.type ?? "note", {
        max: LIMITS.evidenceType,
        label: "evidence type",
      }) || "note";
      const value = cleanText(item.value ?? item.text, {
        max: LIMITS.evidenceValue,
        label: "evidence",
        multiline: true,
        required: true,
      });
      evidence.push({ type, value, actor, at });
    } else {
      throw new IssueQueueError("EINVAL", "evidence must be strings or objects");
    }
  }
  if (evidence.length > LIMITS.evidence) {
    throw new IssueQueueError("EINVAL", `at most ${LIMITS.evidence} evidence entries are allowed`);
  }
  return evidence;
}

function normalizeLinks(input) {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new IssueQueueError("EINVAL", "links must be an object");
  }
  const entries = Object.entries(input);
  if (entries.length > LIMITS.links) {
    throw new IssueQueueError("EINVAL", `at most ${LIMITS.links} links are allowed`);
  }
  const links = {};
  for (const [rawKey, rawValue] of entries) {
    const key = cleanText(rawKey, { max: LIMITS.linkKey, label: "link key", required: true });
    if (rawValue === undefined || rawValue === null) continue;
    const value = cleanText(rawValue, {
      max: LIMITS.linkValue,
      label: `link ${key}`,
      multiline: true,
    });
    if (value) links[key] = value;
  }
  return links;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function freshStore() {
  const at = nowIso();
  return { version: ISSUE_QUEUE_VERSION, nextId: 1, createdAt: at, updatedAt: at, issues: [] };
}

function validateStore(value, file) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new IssueQueueError("ECORRUPT", `Invalid issue queue store: ${file}`);
  }
  if (value.version !== ISSUE_QUEUE_VERSION) {
    throw new IssueQueueError("ECORRUPT", `Unsupported issue queue version in ${file}`);
  }
  if (!Array.isArray(value.issues)) {
    throw new IssueQueueError("ECORRUPT", `Invalid issue list in ${file}`);
  }
  const ids = new Set();
  for (const issue of value.issues) {
    if (
      !issue ||
      typeof issue !== "object" ||
      typeof issue.id !== "string" ||
      !issue.id ||
      typeof issue.title !== "string" ||
      !ISSUE_STATUSES.includes(issue.status)
    ) {
      throw new IssueQueueError("ECORRUPT", `Invalid issue entry in ${file}`);
    }
    if (ids.has(issue.id)) throw new IssueQueueError("ECORRUPT", `Duplicate issue id in ${file}`);
    ids.add(issue.id);
  }
  if (!Number.isInteger(value.nextId) || value.nextId < 1) value.nextId = value.issues.length + 1;
  // Keep allocating above any existing local-NNNN id after manual recovery.
  for (const id of ids) {
    const match = /^local-(\d+)$/.exec(id);
    if (match && Number(match[1]) >= value.nextId) value.nextId = Number(match[1]) + 1;
  }
  if (!Array.isArray(value.issues)) value.issues = [];
  return value;
}

function queuePaths(dir) {
  const root = resolve(dir);
  return {
    root,
    store: join(root, STORE_FILE),
    backup: join(root, BACKUP_FILE),
    events: join(root, EVENTS_FILE),
    lock: join(root, LOCK_FILE),
  };
}

function loadStore(dir, warn = () => {}) {
  const paths = queuePaths(dir);
  if (!existsSync(paths.store)) return freshStore();
  let primaryError;
  try {
    return validateStore(JSON.parse(readFileSync(paths.store, "utf8")), paths.store);
  } catch (error) {
    primaryError = error;
  }
  if (existsSync(paths.backup)) {
    try {
      const recovered = validateStore(JSON.parse(readFileSync(paths.backup, "utf8")), paths.backup);
      warn(`issue queue store was corrupt (${primaryError.message}); recovered from ${paths.backup}`);
      return recovered;
    } catch (backupError) {
      primaryError = new IssueQueueError(
        "ECORRUPT",
        `Issue queue store is corrupt and backup is unusable: ${primaryError.message}; ${backupError.message}`,
      );
    }
  }
  if (primaryError instanceof IssueQueueError) throw primaryError;
  throw new IssueQueueError("ECORRUPT", `Unable to read issue queue store: ${primaryError.message}`);
}

function saveStore(dir, store) {
  const paths = queuePaths(dir);
  mkdirSync(dirname(paths.store), { recursive: true, mode: 0o700 });
  store.updatedAt = nowIso();
  const tmp = `${paths.store}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600 });
  try {
    if (existsSync(paths.store)) {
      // Only rotate a readable previous store into the backup slot; never
      // overwrite a good backup with a corrupted primary.
      let valid = false;
      try {
        validateStore(JSON.parse(readFileSync(paths.store, "utf8")), paths.store);
        valid = true;
      } catch {
        /* keep the previous backup */
      }
      if (valid) {
        const backupTmp = `${paths.backup}.${process.pid}.tmp`;
        copyFileSync(paths.store, backupTmp);
        renameSync(backupTmp, paths.backup);
      }
    }
    renameSync(tmp, paths.store);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function appendEvents(dir, events) {
  if (!events.length) return;
  const paths = queuePaths(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
  appendFileSync(paths.events, lines, { mode: 0o600 });
}

function sleepSync(ms) {
  const buffer = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(buffer), 0, 0, ms);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function acquireLock(dir) {
  const paths = queuePaths(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      const fd = openSync(paths.lock, "wx", 0o600);
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: nowIso() }), "utf8");
      } finally {
        closeSync(fd);
      }
      return () => {
        try {
          const current = JSON.parse(readFileSync(paths.lock, "utf8"));
          if (current?.token === token) rmSync(paths.lock, { force: true });
        } catch {
          /* lock already gone or unreadable */
        }
      };
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw new IssueQueueError("EIO", `Unable to lock issue queue: ${error.message}`);
      }
      let stale = false;
      try {
        const info = JSON.parse(readFileSync(paths.lock, "utf8"));
        const age = Date.now() - Date.parse(info.at || "");
        const alive = isProcessAlive(info.pid);
        if (!alive || (Number.isFinite(age) && age > LOCK_STALE_MS)) stale = true;
      } catch {
        try {
          if (Date.now() - statSync(paths.lock).mtimeMs > 1_000) stale = true;
        } catch {
          stale = true;
        }
      }
      if (stale) {
        rmSync(paths.lock, { force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new IssueQueueError("ELOCK", `Issue queue is busy: ${paths.lock}`);
      }
      sleepSync(12 + Math.floor(Math.random() * 20));
    }
  }
}

function normalizeId(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new IssueQueueError("EINVAL", "issue id is required");
  }
  return value.trim();
}

function appendEvent(events, actor, action, issueId, details = {}) {
  events.push({ at: nowIso(), actor, action, issueId, ...details });
}

function pushHistory(issue, entry) {
  issue.history = Array.isArray(issue.history) ? issue.history : [];
  issue.history.push(entry);
  if (issue.history.length > LIMITS.history) {
    issue.history = issue.history.slice(-LIMITS.history);
  }
}

function normalizeIssueForLoad(issue) {
  issue.assignees = Array.isArray(issue.assignees) ? issue.assignees : [];
  issue.labels = Array.isArray(issue.labels) ? issue.labels : [];
  issue.evidence = Array.isArray(issue.evidence) ? issue.evidence : [];
  issue.comments = Array.isArray(issue.comments) ? issue.comments : [];
  issue.history = Array.isArray(issue.history) ? issue.history : [];
  issue.occurrences = Number.isInteger(issue.occurrences) && issue.occurrences > 0 ? issue.occurrences : 1;
  issue.links = issue.links && typeof issue.links === "object" ? issue.links : {};
  issue.duplicateOf = issue.duplicateOf ?? null;
  issue.fixedAt = issue.fixedAt ?? null;
  issue.verifiedAt = issue.verifiedAt ?? null;
  issue.closedAt = issue.closedAt ?? null;
  return issue;
}

export class IssueQueue {
  constructor({ dir, actor, now } = {}) {
    this.dir = resolve(dir || defaultIssueQueueDir());
    this.actor = normalizeActor(actor);
    this.now = typeof now === "function" ? now : nowIso;
  }

  #resolveActor(actor) {
    return normalizeActor(actor ?? this.actor);
  }

  #mutate(fn, { events = [] } = {}) {
    const release = acquireLock(this.dir);
    try {
      const store = loadStore(this.dir);
      for (const issue of store.issues) normalizeIssueForLoad(issue);
      const result = fn(store, events);
      saveStore(this.dir, store);
      appendEvents(this.dir, events);
      return result;
    } finally {
      release();
    }
  }

  /** Ensure the queue directory and empty store exist. */
  init() {
    return this.#mutate((store) => ({ dir: this.dir, issues: store.issues.length }));
  }

  create(input = {}, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const at = this.now();
    const title = cleanText(input.title, { max: LIMITS.title, label: "title", required: true });
    const body = cleanText(input.body, {
      max: LIMITS.body,
      label: "body",
      multiline: true,
    });
    const area = cleanText(input.area ?? "general", { max: LIMITS.area, label: "area" }) || "general";
    const severity = oneOf(input.severity, ISSUE_SEVERITIES, "severity", "minor");
    const kind = oneOf(input.kind, ISSUE_KINDS, "kind", "bug");
    const source = oneOf(input.source, ISSUE_SOURCES, "source", "qa");
    const fingerprint = normalizeFingerprint(input.fingerprint, { area, kind, title });
    const labels = normalizeLabels(input.labels);
    const evidence = normalizeEvidence(input.evidence, actor, at);
    const links = normalizeLinks(input.links);
    const dedupe = options.dedupe !== false && input.dedupe !== false;

    return this.#mutate((store, events) => {
      if (dedupe) {
        const existing = store.issues.find(
          (issue) =>
            issue.fingerprint === fingerprint &&
            !["closed", "duplicate"].includes(issue.status),
        );
        if (existing) {
          normalizeIssueForLoad(existing);
          existing.occurrences += 1;
          existing.updatedAt = at;
          if (evidence.length) existing.evidence.push(...evidence);
          if (body || evidence.length) {
            existing.comments.push({
              author: actor,
              at,
              kind: "dedupe",
              body: body || "Duplicate report with matching fingerprint.",
            });
            if (existing.comments.length > LIMITS.comments) {
              existing.comments = existing.comments.slice(-LIMITS.comments);
            }
          }
          for (const [key, value] of Object.entries(links)) {
            if (!existing.links[key]) existing.links[key] = value;
          }
          for (const label of labels) {
            if (!existing.labels.includes(label)) existing.labels.push(label);
          }
          pushHistory(existing, {
            at,
            actor,
            action: "deduplicated",
            note: `fingerprint ${fingerprint}`,
          });
          appendEvent(events, actor, "issue.deduplicated", existing.id, {
            fingerprint,
            reporter: actor,
          });
          return { duplicate: true, issue: existing };
        }
      }

      const id = `local-${String(store.nextId).padStart(4, "0")}`;
      store.nextId += 1;
      const issue = {
        id,
        version: 1,
        title,
        body,
        status: "open",
        severity,
        area,
        kind,
        fingerprint,
        source,
        reporter: actor,
        assignees: [],
        labels,
        evidence,
        links,
        occurrences: 1,
        duplicateOf: null,
        comments: [],
        history: [{ at, actor, action: "created" }],
        createdAt: at,
        updatedAt: at,
        fixedAt: null,
        verifiedAt: null,
        closedAt: null,
      };
      store.issues.push(issue);
      appendEvent(events, actor, "issue.created", id, {
        title,
        severity,
        area,
        kind,
        fingerprint,
      });
      return { duplicate: false, issue };
    });
  }

  list(filters = {}) {
    const store = loadStore(this.dir);
    const statuses = filters.status
      ? (Array.isArray(filters.status) ? filters.status : [filters.status]).map((value) =>
          oneOf(value, ISSUE_STATUSES, "status"),
        )
      : null;
    const assignee = filters.assignee ? normalizeActor(filters.assignee) : null;
    const reporter = filters.reporter ? normalizeActor(filters.reporter) : null;
    const severity = filters.severity
      ? oneOf(filters.severity, ISSUE_SEVERITIES, "severity")
      : null;
    const kind = filters.kind ? oneOf(filters.kind, ISSUE_KINDS, "kind") : null;
    const area = filters.area ? String(filters.area).trim() : null;
    const label = filters.label ? String(filters.label).trim() : null;
    const search = filters.search
      ? cleanText(filters.search, { max: LIMITS.search, label: "search" }).toLowerCase()
      : null;
    return store.issues
      .map(normalizeIssueForLoad)
      .filter((issue) => {
        if (statuses && !statuses.includes(issue.status)) return false;
        if (assignee && !issue.assignees.includes(assignee)) return false;
        if (reporter && issue.reporter !== reporter) return false;
        if (severity && issue.severity !== severity) return false;
        if (kind && issue.kind !== kind) return false;
        if (area && issue.area !== area) return false;
        if (label && !issue.labels.includes(label)) return false;
        if (search) {
          const haystack = `${issue.id}\n${issue.title}\n${issue.body}\n${issue.area}`.toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      });
  }

  get(id) {
    const issueId = normalizeId(id);
    const issue = loadStore(this.dir)
      .issues.map(normalizeIssueForLoad)
      .find((item) => item.id === issueId);
    if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
    return issue;
  }

  comment(id, body, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const text = cleanText(body, {
      max: LIMITS.comment,
      label: "comment",
      multiline: true,
      required: true,
    });
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      normalizeIssueForLoad(issue);
      issue.comments.push({ author: actor, at, kind: "comment", body: text });
      if (issue.comments.length > LIMITS.comments) {
        issue.comments = issue.comments.slice(-LIMITS.comments);
      }
      issue.updatedAt = at;
      pushHistory(issue, { at, actor, action: "commented" });
      appendEvent(events, actor, "issue.comment", issueId);
      return issue;
    });
  }

  #applyAssignees(store, issue, actor, assignees, replace, at, events) {
    const normalized = [];
    for (const raw of assignees) {
      const assignee = normalizeActor(raw);
      if (!normalized.includes(assignee)) normalized.push(assignee);
    }
    if (normalized.length > LIMITS.assignees) {
      throw new IssueQueueError("EINVAL", `at most ${LIMITS.assignees} assignees are allowed`);
    }
    const before = replace ? [] : [...issue.assignees];
    const next = replace ? normalized : [...issue.assignees];
    for (const assignee of normalized) {
      if (!next.includes(assignee)) next.push(assignee);
    }
    const changed = JSON.stringify(before) !== JSON.stringify(next);
    issue.updatedAt = at;
    if (changed) {
      issue.assignees = next;
      pushHistory(issue, {
        at,
        actor,
        action: replace ? "assigned" : "assigned",
        assignees: normalized,
      });
      appendEvent(events, actor, "issue.assigned", issue.id, { assignees: normalized });
    }
    if (changed && issue.status === "open" && issue.assignees.length > 0) {
      const previous = issue.status;
      issue.status = "in_progress";
      pushHistory(issue, { at, actor, action: "status", from: previous, to: "in_progress" });
      appendEvent(events, actor, "issue.status", issue.id, {
        from: previous,
        to: "in_progress",
      });
    }
    return issue;
  }

  assign(id, assignees, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const list = Array.isArray(assignees) ? assignees : [assignees];
    if (!list.length) throw new IssueQueueError("EINVAL", "at least one assignee is required");
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      normalizeIssueForLoad(issue);
      return this.#applyAssignees(store, issue, actor, list, options.replace === true, at, events);
    });
  }

  unassign(id, assignee, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const target = normalizeActor(assignee);
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      normalizeIssueForLoad(issue);
      if (!issue.assignees.includes(target)) return issue;
      issue.assignees = issue.assignees.filter((item) => item !== target);
      issue.updatedAt = at;
      pushHistory(issue, { at, actor, action: "unassigned", assignee: target });
      appendEvent(events, actor, "issue.unassigned", issueId, { assignee: target });
      return issue;
    });
  }

  transition(id, status, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const next = oneOf(status, ISSUE_STATUSES, "status");
    const force = options.force === true;
    const note = cleanText(options.note, {
      max: LIMITS.comment,
      label: "note",
      multiline: true,
    });
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      normalizeIssueForLoad(issue);
      const previous = issue.status;
      if (previous === next) {
        throw new IssueQueueError("EINVAL", `Issue ${issueId} is already ${next}`);
      }
      if (!ISSUE_TRANSITIONS[previous].includes(next) && !force) {
        throw new IssueQueueError(
          "EINVAL",
          `Invalid transition ${previous} -> ${next}; allowed: ${ISSUE_TRANSITIONS[previous].join(", ")}`,
        );
      }
      issue.status = next;
      issue.updatedAt = at;
      if (next === "open" || next === "in_progress") {
        issue.fixedAt = null;
        issue.verifiedAt = null;
        issue.closedAt = null;
      } else if (next === "fixed") {
        issue.fixedAt = at;
        issue.verifiedAt = null;
        issue.closedAt = null;
      } else if (next === "verified") {
        issue.verifiedAt = at;
        issue.closedAt = null;
      } else if (next === "closed") {
        issue.closedAt = at;
        if (!issue.verifiedAt) issue.verifiedAt = at;
      }
      const entry = { at, actor, action: "status", from: previous, to: next };
      if (note) entry.note = note;
      if (force && !ISSUE_TRANSITIONS[previous].includes(next)) entry.forced = true;
      pushHistory(issue, entry);
      appendEvent(events, actor, "issue.status", issueId, {
        from: previous,
        to: next,
        ...(note ? { note } : {}),
        ...(entry.forced ? { forced: true } : {}),
      });
      return issue;
    });
  }

  claim(id, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      normalizeIssueForLoad(issue);
      this.#applyAssignees(store, issue, actor, [actor], false, at, events);
      if (issue.status === "open") {
        const previous = issue.status;
        issue.status = "in_progress";
        issue.updatedAt = at;
        pushHistory(issue, { at, actor, action: "status", from: previous, to: "in_progress" });
        appendEvent(events, actor, "issue.status", issueId, {
          from: previous,
          to: "in_progress",
        });
      }
      return issue;
    });
  }

  fix(id, options = {}) {
    return this.transition(id, "fixed", options);
  }

  verify(id, options = {}) {
    return this.transition(id, "verified", options);
  }

  close(id, options = {}) {
    return this.transition(id, "closed", options);
  }

  reopen(id, options = {}) {
    return this.transition(id, "open", options);
  }

  duplicate(id, ofId, options = {}) {
    const actor = this.#resolveActor(options.actor);
    const issueId = normalizeId(id);
    const canonicalId = normalizeId(ofId);
    if (issueId === canonicalId) {
      throw new IssueQueueError("EINVAL", "An issue cannot duplicate itself");
    }
    const note = cleanText(options.note, {
      max: LIMITS.comment,
      label: "note",
      multiline: true,
    });
    const at = this.now();
    return this.#mutate((store, events) => {
      const issue = store.issues.find((item) => item.id === issueId);
      if (!issue) throw new IssueQueueError("ENOENT", `Issue not found: ${issueId}`);
      const canonical = store.issues.find((item) => item.id === canonicalId);
      if (!canonical) throw new IssueQueueError("ENOENT", `Issue not found: ${canonicalId}`);
      normalizeIssueForLoad(issue);
      const previous = issue.status;
      issue.status = "duplicate";
      issue.duplicateOf = canonicalId;
      issue.updatedAt = at;
      pushHistory(issue, {
        at,
        actor,
        action: "status",
        from: previous,
        to: "duplicate",
        note: note || `duplicate of ${canonicalId}`,
      });
      appendEvent(events, actor, "issue.status", issueId, {
        from: previous,
        to: "duplicate",
        duplicateOf: canonicalId,
      });
      return issue;
    });
  }

  stats() {
    const issues = loadStore(this.dir).issues.map(normalizeIssueForLoad);
    const byStatus = Object.fromEntries(ISSUE_STATUSES.map((status) => [status, 0]));
    const bySeverity = Object.fromEntries(ISSUE_SEVERITIES.map((severity) => [severity, 0]));
    const byKind = Object.fromEntries(ISSUE_KINDS.map((kind) => [kind, 0]));
    const byArea = {};
    const byAssignee = {};
    for (const issue of issues) {
      byStatus[issue.status] = (byStatus[issue.status] || 0) + 1;
      bySeverity[issue.severity] = (bySeverity[issue.severity] || 0) + 1;
      byKind[issue.kind] = (byKind[issue.kind] || 0) + 1;
      byArea[issue.area] = (byArea[issue.area] || 0) + 1;
      for (const assignee of issue.assignees) {
        byAssignee[assignee] = (byAssignee[assignee] || 0) + 1;
      }
    }
    const unresolved = issues.filter((issue) => !["closed", "duplicate"].includes(issue.status));
    return {
      total: issues.length,
      unresolved: unresolved.length,
      openBlockers: unresolved.filter((issue) => issue.severity === "blocker").map((issue) => issue.id),
      byStatus,
      bySeverity,
      byKind,
      byArea,
      byAssignee,
    };
  }

  events({ limit } = {}) {
    const paths = queuePaths(this.dir);
    if (!existsSync(paths.events)) return [];
    const lines = readFileSync(paths.events, "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim());
    const parsed = [];
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line));
      } catch {
        /* ignore a torn final line from an abrupt crash */
      }
    }
    const max = Number.isInteger(limit) && limit >= 0 ? limit : null;
    return max === null ? parsed : parsed.slice(-max);
  }

  export(format = "markdown", filters = {}) {
    const normalizedFormat = String(format || "markdown").toLowerCase();
    const issues = this.list(filters);
    const stats = this.stats();
    if (normalizedFormat === "json") {
      return JSON.stringify(
        {
          version: ISSUE_QUEUE_VERSION,
          exportedAt: this.now(),
          stats,
          issues,
        },
        null,
        2,
      );
    }
    if (normalizedFormat === "github") {
      return JSON.stringify(
        issues.map((issue) => ({
          localId: issue.id,
          title: `[Local Issue ${issue.id}] ${issue.title}`,
          body: [
            `Reporter: ${issue.reporter}`,
            `Local ID: ${issue.id}`,
            `Area: ${issue.area}`,
            `Severity: ${issue.severity}`,
            `Kind: ${issue.kind}`,
            issue.body ? `\n${issue.body}` : "",
            issue.evidence.length
              ? `\nEvidence:\n${issue.evidence
                  .map((item) => `- [${item.type}] ${item.value}`)
                  .join("\n")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n"),
          labels: [
            issue.kind === "bug" ? "bug" : issue.kind,
            ...issue.labels.filter((label) => label !== "beta13-qa"),
          ],
          state: issue.status === "closed" || issue.status === "duplicate" ? "closed" : "open",
        })),
        null,
        2,
      );
    }
    if (normalizedFormat !== "markdown") {
      throw new IssueQueueError("EINVAL", `Unsupported export format: ${format}`);
    }
    const lines = [
      "# Local Issue Queue Report",
      "",
      `Exported: ${this.now()}`,
      `Total: ${stats.total} · Unresolved: ${stats.unresolved} · Open blockers: ${stats.openBlockers.length}`,
      "",
    ];
    for (const status of ISSUE_STATUSES) {
      const group = issues.filter((issue) => issue.status === status);
      if (!group.length) continue;
      lines.push(`## ${status} (${group.length})`, "");
      for (const issue of group) {
        lines.push(
          `- **${issue.id}** [${issue.severity}/${issue.area}] ${issue.title}`,
          `  - reporter: ${issue.reporter}; assignees: ${
            issue.assignees.length ? issue.assignees.join(", ") : "none"
          }; occurrences: ${issue.occurrences}`,
        );
        if (issue.body) {
          lines.push(
            ...issue.body.split("\n").map((line) => `    ${line}`),
          );
        }
        for (const comment of issue.comments) {
          lines.push(`    - ${comment.author} (${comment.at}): ${comment.body.replace(/\n/g, " ")}`);
        }
      }
      lines.push("");
    }
    return lines.join("\n");
  }
}

export function openIssueQueue(options = {}) {
  return new IssueQueue(options);
}
