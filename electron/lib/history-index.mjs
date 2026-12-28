// A disposable offset index. Each batch covers one committed byte range.
import { appendFileSync, closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { writeAtomic } from "./state-store.mjs";

function stamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("/");
}

const checksum = data => createHash("sha256").update(data).digest("hex");

export function saveIndex(file, start, rows) {
  try {
    const stat = statSync(file);
    const json = JSON.stringify([start, stat.size, stamp(stat), rows]);
    const line = checksum(json) + " " + json + "\n";
    if (start) appendFileSync(file + ".idx", line, { mode: 0o600 });
    else writeAtomic(file + ".idx", line);
  } catch {
    // Missing, partial and stale indexes are recoverable on the next read.
  }
}

function loadIndex(file, stat) {
  try {
    const offsets = new Map();
    let end = 0;
    let version;
    const data = readFileSync(file + ".idx", "utf8");
    for (const line of data.trimEnd().split("\n")) {
      const json = line.slice(65);
      if (checksum(json) !== line.slice(0, 64)) return null;
      const [start, size, key, rows] = JSON.parse(json);
      if (start !== end || size < start || size > stat.size) return null;
      for (const [id, pos, length] of rows) {
        if (!Number.isSafeInteger(pos) || !Number.isSafeInteger(length) ||
            pos < start || length <= 0 || pos + length > size) return null;
        offsets.set(id, [id, pos, length]);
      }
      end = size;
      version = key;
    }
    return version === stamp(stat) ? [...offsets.values()] : null;
  } catch {
    return null;
  }
}

// Old logs need one scan. Keep only offsets and the current incomplete line.
// Map updates retain first-seen order and the latest snapshot for each id.
function rebuild(fd, file, stat) {
  const offsets = new Map();
  const chunk = Buffer.allocUnsafe(128 * 1024);
  let cursor = 0;
  let start = 0;
  let pieces = [];
  function consume(line) {
    const pos = start;
    start += line.length + 1;
    let record;
    try { record = JSON.parse(line.toString("utf8")); } catch { return; }
    const id = record?.message?.id;
    if (record?.type === "message" && typeof id === "string") {
      offsets.set(id, [id, pos, line.length]);
    }
  }
  while (cursor < stat.size) {
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, stat.size - cursor), cursor);
    if (!n) throw new Error("Unexpected EOF in conversation log");
    cursor += n;
    const data = chunk.subarray(0, n);
    let from = 0;
    for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, from)) {
      const tail = data.subarray(from, end);
      consume(pieces.length ? Buffer.concat([...pieces, tail]) : tail);
      pieces = [];
      from = end + 1;
    }
    if (from < n) pieces.push(Buffer.from(data.subarray(from)));
  }
  if (pieces.length) consume(Buffer.concat(pieces));
  if (stamp(statSync(file)) !== stamp(stat)) throw new Error("Conversation changed during indexing");
  const rows = [...offsets.values()];
  saveIndex(file, 0, rows);
  return rows;
}

export function readPage(file, limit, before, onScan) {
  let fd;
  try {
    fd = openSync(file, "r");
  } catch (error) {
    if (error.code === "ENOENT") return { messages: [], totalCount: 0, startIndex: 0 };
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    let rows = loadIndex(file, stat);
    if (!rows) {
      onScan();
      rows = rebuild(fd, file, stat);
    }
    const totalCount = rows.length;
    const end = Math.min(before ?? totalCount, totalCount);
    const startIndex = Math.max(0, end - limit);
    const messages = rows.slice(startIndex, end).map(([id, pos, length]) => {
      const data = Buffer.allocUnsafe(length);
      let offset = 0;
      while (offset < length) {
        const n = readSync(fd, data, offset, length - offset, pos + offset);
        if (!n) throw new Error("Unexpected EOF in conversation log");
        offset += n;
      }
      const record = JSON.parse(data.toString("utf8"));
      if (record.type !== "message" || record.message?.id !== id) throw new Error("Invalid history offset");
      return record.message;
    });
    return { messages, totalCount, startIndex };
  } finally {
    closeSync(fd);
  }
}
