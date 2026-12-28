import {
  copyFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export function writeAtomic(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + ".tmp";
  try {
    writeFileSync(tmp, content, { mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function readState(file) {
  const state = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(state?.conversations) ||
      state.conversations.some(c => typeof c?.id !== "string" || !c.id)) {
    throw new Error("Invalid conversation index");
  }
  return state;
}

// Only replace known-good metadata. A failed read must not turn into a
// successful save of an empty index, including during shutdown.
export class StateStore {
  constructor(file) {
    this.file = file;
    this.backup = file + ".bak";
    this.writable = false;
  }

  load() {
    this.writable = false;
    this.existing = false;
    this.recovered = false;
    try {
      const state = readState(this.file);
      this.existing = true;
      this.writable = true;
      return state;
    } catch (error) {
      const missing = error.code === "ENOENT";
      if (!missing && error.code) throw error;
      let state;
      try {
        state = readState(this.backup);
      } catch (fallback) {
        if (!missing || fallback.code !== "ENOENT") throw missing ? fallback : error;
        this.writable = true;
        return null;
      }
      if (!missing) copyFileSync(this.file, this.file + ".damaged-" + Date.now());
      this.recovered = true;
      this.writable = true;
      return state;
    }
  }

  save(metadata) {
    if (!this.writable) return;
    if (this.existing) {
      const tmp = this.backup + ".tmp";
      rmSync(tmp, { force: true });
      try {
        try { linkSync(this.file, tmp); }
        catch { copyFileSync(this.file, tmp); }
        renameSync(tmp, this.backup);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    writeAtomic(this.file, JSON.stringify(metadata));
    this.existing = true;
  }
}
