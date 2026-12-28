import { createHash } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { HistoryIndex, saveIndex } from "./history-index.mjs";
import { writeAtomic } from "./state-store.mjs";

const fingerprint = json => createHash("sha1").update(json).digest("base64");
const MiB = 1024 * 1024;

export function readConversationLogWithStats(file) {
  let rawText;
  try {
    rawText = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    rawText = "";
  }
  const byId = new Map();
  let header = null;
  let invalidLines = 0;
  let recordCount = 0;
  for (const line of rawText.split("\n")) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); }
    catch { invalidLines++; continue; }
    if (record?.type === "message" && typeof record.message?.id === "string") {
      byId.set(record.message.id, record.message);
      recordCount++;
    } else if (record?.type === "header") {
      header ??= record;
    } else {
      invalidLines++;
    }
  }
  return { messages: [...byId.values()], recordCount, invalidLines, header, rawText, bytes: Buffer.byteLength(rawText) };
}

export function readConversationLog(file) {
  return readConversationLogWithStats(file).messages;
}

function headerLine(conversationId, createdAt = new Date().toISOString()) {
  return JSON.stringify({ type: "header", version: 1, conversationId, createdAt }) + "\n";
}

function encode(messages) {
  const entries = [];
  for (const message of messages || []) {
    if (!message?.id) continue;
    const json = JSON.stringify(message);
    const line = '{"type":"message","message":' + json + '}';
    entries.push({ id: message.id, hash: fingerprint(json), line, length: Buffer.byteLength(line) });
  }
  return entries;
}

function format(prefix, entries, start = 0) {
  let pos = start + Buffer.byteLength(prefix);
  const rows = [];
  const lines = [prefix];
  for (const { id, line, length } of entries) {
    rows.push([id, pos, length]);
    pos += length + 1;
    lines.push(line, "\n");
  }
  return { content: lines.join(""), rows, bytes: pos };
}

export function serializeConversationLog(id, messages, { createdAt } = {}) {
  return format(headerLine(id, createdAt), encode(messages)).content;
}

function prefixForAppend(file, id, size) {
  if (!size) return headerLine(id);
  // Re-check after partial writes too. Preserve even a valid final record
  // lacking a newline, and isolate a torn tail from the next append.
  const fd = openSync(file, "r");
  try {
    const last = Buffer.alloc(1);
    if (readSync(fd, last, 0, 1, size - 1) !== 1) throw new Error("Unexpected EOF");
    return last[0] === 10 ? "" : "\n";
  } finally {
    closeSync(fd);
  }
}

// Owns durable snapshots, retry ordering and derived indexes. Controller
// decides when a turn is complete and which histories must stay resident.
export class HistoryStore {
  constructor(dir) {
    this.dir = dir;
    this.index = new HistoryIndex();
    this.readCount = 0;
    this.persisted = new Map();
    this.stats = new Map();
    this.pending = new Map();
  }

  path(id) {
    return join(this.dir, String(id).replace(/[^A-Za-z0-9._-]/g, "_") + ".jsonl");
  }

  readPage(id, limit, before) {
    return this.index.readPage(this.path(id), limit, before, () => this.readCount++);
  }

  remember(id, entries, bytes, records = entries.length) {
    this.persisted.set(id, new Map(entries.map(e => [e.id, e.hash])));
    this.stats.set(id, { bytes, records, duplicateBytes: 0 });
  }

  load(id) {
    const log = readConversationLogWithStats(this.path(id));
    this.readCount++;
    const hashes = new Map();
    for (const m of log.messages) hashes.set(m.id, fingerprint(JSON.stringify(m)));
    this.persisted.set(id, hashes);
    this.stats.set(id, { bytes: log.bytes, records: log.recordCount, duplicateBytes: 0 });
    return log.messages;
  }

  replace(id, messages) {
    if (this.pending.has(id)) throw new Error("History has unsaved changes");
    const entries = encode(messages);
    const { content, rows, bytes } = format(headerLine(id), entries);
    const file = this.path(id);
    writeAtomic(file, content);
    saveIndex(file, null, rows);
    this.remember(id, entries, bytes);
  }

  append(id, messages) {
    const pending = this.pending.get(id) || new Map();
    const saved = this.persisted.get(id);
    for (const entry of encode(messages)) {
      if (!pending.has(entry.id) && saved?.get(entry.id) === entry.hash) continue;
      pending.set(entry.id, entry);
    }
    if (!pending.size) return;
    this.pending.set(id, pending);
    this.retry(id);
  }

  retry(id) {
    const entries = [...this.pending.get(id).values()];
    const file = this.path(id);
    mkdirSync(this.dir, { recursive: true });
    const previous = statSync(file, { throwIfNoEntry: false });
    const start = previous?.size ?? 0;
    const prefix = prefixForAppend(file, id, start);
    const { content, rows, bytes } = format(prefix, entries, start);
    appendFileSync(file, content, { mode: 0o600 });
    this.pending.delete(id);
    saveIndex(file, previous, rows);
    const stats = this.stats.get(id) || { records: 0, duplicateBytes: 0 };
    const saved = this.persisted.get(id) || new Map();
    for (const { id: key, length, hash } of entries) {
      if (saved.has(key)) stats.duplicateBytes += length;
      saved.set(key, hash);
    }
    stats.records += entries.length;
    stats.bytes = bytes;
    this.persisted.set(id, saved);
    this.stats.set(id, stats);
    // A large all-unique log has no reclaimable bytes. Require duplicate
    // snapshots before paying for another full scan.
    if (stats.records > Math.max(saved.size * 2, saved.size + 120) ||
        (bytes > 8 * MiB && stats.duplicateBytes >= Math.max(2 * MiB, bytes / 4))) {
      this.compact(id);
    }
  }

  compact(id) {
    const file = this.path(id);
    try {
      const log = readConversationLogWithStats(file);
      this.readCount++;
      const result = {
        ok: true, compacted: false, beforeRecords: log.recordCount + log.invalidLines,
        afterRecords: log.messages.length, beforeBytes: log.bytes, afterBytes: log.bytes,
      };
      if (!log.bytes) return result;
      if (log.invalidLines && !log.messages.length) throw new Error("No recoverable messages");
      const entries = encode(log.messages);
      const { content, rows, bytes } = format(headerLine(id, log.header?.createdAt), entries);
      if (content !== log.rawText) {
        if (log.invalidLines) writeAtomic(file + ".damaged", log.rawText);
        writeAtomic(file, content);
        saveIndex(file, null, rows);
        result.compacted = true;
        result.afterBytes = bytes;
      }
      if (this.persisted.has(id)) this.remember(id, entries, bytes);
      return result;
    } catch (error) {
      return { ok: false, compacted: false, error: error.message };
    }
  }

  forget(id) {
    this.persisted.delete(id);
    this.stats.delete(id);
  }

  remove(id) {
    this.pending.delete(id);
    this.forget(id);
    this.index.clear(this.path(id));
    for (const suffix of ["", ".idx", ".damaged"]) rmSync(this.path(id) + suffix, { force: true });
  }
}
