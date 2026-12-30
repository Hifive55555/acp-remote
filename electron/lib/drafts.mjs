// Per-conversation composer drafts, persisted by the Electron main process.
//
// The renderer updates the in-memory composer on every keystroke and asks the
// main process to write the draft synchronously. Unlike renderer localStorage
// (which Chromium flushes lazily), this survives an abrupt client exit.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const FILE_VERSION = 1;

/** Storage key shared with the renderer. Workspace, local and shared drafts are separate. */
export function draftKey(conversationId, scope = false) {
  return `${scope === "workspace" ? scope : scope ? "shared" : "local"}:${conversationId}`;
}

/** Read and sanitize a drafts file. Malformed or missing files read as empty. */
export function readDrafts(filePath) {
  try {
    if (!existsSync(filePath)) return {};
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    const source =
      parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.drafts
        ? parsed.drafts
        : parsed;
    if (!source || typeof source !== "object" || Array.isArray(source)) return {};
    const drafts = {};
    for (const [key, value] of Object.entries(source)) {
      if (typeof key === "string" && key.length > 0 && typeof value === "string" && value.length > 0) {
        drafts[key] = value;
      }
    }
    return drafts;
  } catch {
    return {};
  }
}

/** Atomically write the drafts map so a crash cannot leave a partial file. */
export function writeDrafts(filePath, drafts) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: FILE_VERSION, drafts }), { mode: 0o600 });
  renameSync(tmp, filePath);
}

/**
 * Draft store owned by the main process: every update is written immediately.
 */
export class DraftStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.drafts = readDrafts(filePath);
  }

  snapshot() {
    return { ...this.drafts };
  }

  /** Save or clear one conversation's draft. Empty text removes the entry. */
  set(conversationId, shared, text) {
    const key = draftKey(conversationId, shared);
    const next = { ...this.drafts };
    if (text.length === 0) delete next[key];
    else next[key] = text;
    writeDrafts(this.filePath, next);
    this.drafts = next;
    return { ok: true };
  }

  remove(conversationId, shared = false) {
    return this.set(conversationId, shared, "");
  }
}
