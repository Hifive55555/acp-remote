// Per-plugin key/value storage backing `ctx.storage`. Each plugin owns
// <stateDir>/plugin-data/<pluginId>.json: writes are atomic (temp file +
// rename), files are created 0600, and corrupt files are logged and treated as
// empty so one bad file can never take the plugin host down. Storage data is
// kept out of state.json and out of plugin secrets.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import {
  PLUGIN_STORAGE_MAX_BYTES,
  isJsonValue,
  isValidPluginStorageKey,
} from "./plugin-protocol.mjs";
import { t } from "./i18n.mjs";

// Plugin manifest ids may contain letters, digits and . _ @ -, and must start
// with a letter or digit. The same shape is safe as a file name (no path
// separators, no leading dot); the length cap keeps ids usable as file names.
const STORAGE_PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,199}$/;

function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function displayKey(key) {
  let text;
  if (typeof key === "string") text = JSON.stringify(key);
  else {
    try {
      text = String(key);
    } catch {
      text = "<unprintable>";
    }
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

export class PluginStorage {
  constructor({ dir, log } = {}) {
    if (!dir) throw new Error(t("PluginStorage requires dir"));
    this.dir = resolve(dir);
    this.log = typeof log === "function" ? log : () => {};
    /** pluginId -> Map<key, serialized JSON string>. Loaded lazily. */
    this.cache = new Map();
  }

  assertPluginId(pluginId) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    if (!STORAGE_PLUGIN_ID_RE.test(pluginId)) {
      throw new Error(t("Invalid plugin id: {pluginId}", { pluginId: displayKey(pluginId) }));
    }
  }

  assertKey(key) {
    if (!isValidPluginStorageKey(key)) {
      throw new Error(
        t("Invalid plugin storage key: {key} (must be 1-120 characters without control characters)", {
          key: displayKey(key),
        }),
      );
    }
  }

  fileFor(pluginId) {
    const file = resolve(this.dir, `${pluginId}.json`);
    if (!isInside(this.dir, file)) {
      throw new Error(t("Invalid plugin id: {pluginId}", { pluginId: displayKey(pluginId) }));
    }
    return file;
  }

  /** Load a plugin's data once; a missing or corrupt file degrades to empty. */
  load(pluginId) {
    const cached = this.cache.get(pluginId);
    if (cached) return cached;
    const values = new Map();
    const file = this.fileFor(pluginId);
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8"));
        const raw =
          parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
          parsed.values && typeof parsed.values === "object" && !Array.isArray(parsed.values)
            ? parsed.values
            : null;
        if (!raw) {
          this.log(
            "warn",
            pluginId,
            t("Unable to read plugin storage for {pluginId}: {error}", {
              pluginId,
              error: t("Invalid plugin storage file format"),
            }),
          );
        } else {
          for (const [key, value] of Object.entries(raw)) {
            // Ignore keys that could not have been written through the API.
            if (!isValidPluginStorageKey(key)) continue;
            values.set(key, JSON.stringify(value));
          }
        }
      } catch (error) {
        this.log(
          "warn",
          pluginId,
          t("Unable to read plugin storage for {pluginId}: {error}", {
            pluginId,
            error: error?.message || error,
          }),
        );
      }
    }
    this.cache.set(pluginId, values);
    return values;
  }

  get(pluginId, key) {
    this.assertPluginId(pluginId);
    this.assertKey(key);
    const serialized = this.load(pluginId).get(key);
    if (serialized === undefined) return null;
    try {
      return JSON.parse(serialized);
    } catch {
      return null;
    }
  }

  set(pluginId, key, value) {
    this.assertPluginId(pluginId);
    this.assertKey(key);
    if (!isJsonValue(value)) {
      throw new Error(t("Plugin storage value must be JSON-serializable"));
    }
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch {
      throw new Error(t("Plugin storage value must be JSON-serializable"));
    }
    if (serialized === undefined) {
      throw new Error(t("Plugin storage value must be JSON-serializable"));
    }
    const current = this.load(pluginId);
    const next = new Map(current);
    next.set(key, serialized);
    this.persist(pluginId, next);
    this.cache.set(pluginId, next);
    return true;
  }

  delete(pluginId, key) {
    this.assertPluginId(pluginId);
    this.assertKey(key);
    const current = this.load(pluginId);
    if (!current.has(key)) return true;
    const next = new Map(current);
    next.delete(key);
    this.persist(pluginId, next);
    this.cache.set(pluginId, next);
    return true;
  }

  persist(pluginId, values) {
    const file = this.fileFor(pluginId);
    const rawValues = Object.create(null);
    for (const [key, serialized] of values) rawValues[key] = JSON.parse(serialized);
    const json = JSON.stringify({ version: 1, values: rawValues });
    const bytes = Buffer.byteLength(json, "utf8");
    if (bytes > PLUGIN_STORAGE_MAX_BYTES) {
      throw new Error(
        t('Plugin storage for "{pluginId}" exceeds the 1 MiB limit ({bytes} bytes)', {
          pluginId,
          bytes,
        }),
      );
    }
    const dir = dirname(file);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, json, { mode: 0o600 });
      renameSync(tmp, file);
    } catch (error) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        /* best effort cleanup */
      }
      const message = t("Failed to save plugin storage for {pluginId}: {error}", {
        pluginId,
        error: error?.message || error,
      });
      this.log("error", pluginId, message);
      throw new Error(message);
    }
  }
}
