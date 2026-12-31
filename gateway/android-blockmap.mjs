import { createHash } from "node:crypto";

export const APK_LIMIT = 256 * 1024 * 1024;
export const BLOCKMAP_LIMIT = 2 * 1024 * 1024;
export const LEGACY_APK_NAME = "ACP-Remote-Android.apk";
export const LEGACY_BLOCKMAP_NAME = `${LEGACY_APK_NAME}.blockmap.json`;

/** Standard release artifact names for an Android APK of the given app version. */
export function androidArtifactNames(version) {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version)) {
    throw Error("无法识别 Android 版本号");
  }
  const apk = `acp-remote-${version}-android.apk`;
  return { apk, blockmap: `${apk}.blockmap.json` };
}
const MIN_CHUNK = 16 * 1024;
const MAX_CHUNK = 256 * 1024;
const CHUNK_MASK = 32 * 1024 - 1;

// A fixed Gear hash table defines the boundaries in version 1. SHA-256 checks
// chunk equality. The rolling hash only finds stable boundaries after edits.
const gear = new Int32Array(256);
let seed = 0x701df123;
for (let i = 0; i < gear.length; i++) {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  gear[i] = seed;
}

// Use positioned reads so the caller can use the same handle to copy bytes.
export async function scanAndroidApk(file) {
  const { size } = await file.stat();
  if (size <= 0 || size > APK_LIMIT) throw Error("APK size out of bounds");
  const chunks = [];
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let length = 0, rolling = 0, hash = createHash("sha256");
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (!bytesRead) throw Error("APK read ended early");
    offset += bytesRead;
    let start = 0;
    for (let i = 0; i < bytesRead; i++) {
      rolling = ((rolling << 1) + gear[buffer[i]]) | 0;
      length++;
      if (length === MAX_CHUNK || (length >= MIN_CHUNK && (rolling & CHUNK_MASK) === 0)) {
        chunks.push([length, hash.update(buffer.subarray(start, i + 1)).digest("hex")]);
        start = i + 1;
        length = rolling = 0;
        hash = createHash("sha256");
      }
    }
    if (start < bytesRead) hash.update(buffer.subarray(start, bytesRead));
  }
  if (length) chunks.push([length, hash.digest("hex")]);
  return { format: 1, size, chunks };
}

export function parseAndroidBlockmap(text) {
  const map = JSON.parse(text);
  if (map?.format !== 1 || !Number.isSafeInteger(map.size) || map.size <= 0 || map.size > APK_LIMIT
      || !Array.isArray(map.chunks) || !map.chunks.length || map.chunks.length > Math.ceil(map.size / MIN_CHUNK)) {
    throw Error("Invalid APK blockmap");
  }
  let size = 0;
  for (const [i, chunk] of map.chunks.entries()) {
    if (!Array.isArray(chunk) || chunk.length !== 2 || !Number.isSafeInteger(chunk[0])
        || chunk[0] < (i === map.chunks.length - 1 ? 1 : MIN_CHUNK) || chunk[0] > MAX_CHUNK
        || typeof chunk[1] !== "string" || !/^[a-f0-9]{64}$/.test(chunk[1])) {
      throw Error("Invalid APK blockmap chunk");
    }
    size += chunk[0];
  }
  if (size !== map.size) throw Error("Invalid APK blockmap size");
  return map;
}

// Positions in the new APK are implicit. Copies may start anywhere in the old APK.
export function planAndroidUpdate(old, next) {
  const byHash = new Map();
  let oldOffset = 0;
  for (const [size, hash] of old.chunks) {
    const key = `${size}:${hash}`;
    if (!byHash.has(key)) byHash.set(key, oldOffset);
    oldOffset += size;
  }
  let offset = 0;
  const jobs = [];
  for (const [size, hash] of next.chunks) {
    const source = byHash.get(`${size}:${hash}`);
    const prior = jobs.at(-1);
    if (prior && (source === undefined ? prior.source === undefined
      : prior.source !== undefined && prior.source + prior.size === source)) {
      prior.size += size;
    } else {
      jobs.push({ offset, size, source });
    }
    offset += size;
  }
  // Download small gaps between remote ranges in one request to reduce latency.
  const merged = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    if (job.source === undefined) {
      while (jobs[i + 1]?.size <= 128 * 1024 && jobs[i + 2] && jobs[i + 2].source === undefined) {
        job.size += jobs[i + 1].size + jobs[i + 2].size;
        i += 2;
      }
    }
    merged.push(job);
  }
  const remote = merged.filter(job => job.source === undefined);
  const downloadSize = remote.reduce((sum, job) => sum + job.size, 0);
  if (remote.length > 16 || downloadSize >= next.size * 0.75) return null;
  return { jobs: merged, downloadSize };
}
