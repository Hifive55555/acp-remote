// Per-plugin secret storage. Secrets are scoped by plugin id and encrypted
// with Electron safeStorage when the host provides a codec; otherwise they are
// stored in a 0600 JSON file (readable by the user's account) and marked plain.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { t } from "./i18n.mjs";

const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

export class SecretStore {
  constructor({ file, codec = null, log } = {}) {
    if (!file) throw new Error(t("SecretStore requires file"));
    this.file = file;
    this.codec = codec || null;
    this.log = typeof log === "function" ? log : () => {};
    this.values = {};
    this.loaded = false;
  }

  load() {
    this.loaded = true;
    try {
      if (!existsSync(this.file)) {
        this.values = {};
        return this;
      }
      const parsed = JSON.parse(readFileSync(this.file, "utf8"));
      this.values =
        parsed && typeof parsed === "object" && parsed.values && typeof parsed.values === "object"
          ? parsed.values
          : {};
    } catch (error) {
      this.log(
        "warn",
        null,
        t("Unable to read plugin secret store: {error}", { error: error?.message || error }),
      );
      this.values = {};
    }
    return this;
  }

  ensureLoaded() {
    if (!this.loaded) this.load();
  }

  save() {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 1, values: this.values }, null, 2), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (error) {
      this.log(
        "error",
        null,
        t("Failed to save plugin secrets: {error}", { error: error?.message || error }),
      );
    }
  }

  scope(pluginId) {
    const scope = this.values[pluginId];
    return scope && typeof scope === "object" ? scope : {};
  }

  get(pluginId, key) {
    this.ensureLoaded();
    if (typeof key !== "string" || !KEY_RE.test(key)) return null;
    const entry = this.scope(pluginId)[key];
    if (!entry || typeof entry !== "object" || typeof entry.value !== "string") return null;
    if (entry.enc === "safeStorage") {
      if (!this.codec) return null;
      try {
        return this.codec.decrypt(entry.value);
      } catch (error) {
        this.log(
          "warn",
          pluginId,
          t("Unable to decrypt plugin secret {key}: {error}", {
            key,
            error: error?.message || error,
          }),
        );
        return null;
      }
    }
    return entry.value;
  }

  set(pluginId, key, value) {
    this.ensureLoaded();
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    if (typeof key !== "string" || !KEY_RE.test(key)) {
      throw new Error(t("Invalid secret name: {key}", { key: String(key) }));
    }
    if (value === null || value === undefined) return this.delete(pluginId, key);
    const text = String(value);
    let entry = { enc: "plain", value: text };
    if (this.codec) {
      try {
        entry = { enc: "safeStorage", value: this.codec.encrypt(text) };
      } catch (error) {
        this.log(
          "warn",
          pluginId,
          t("Failed to encrypt plugin secret; storing it in plaintext locally instead: {error}", {
            error: error?.message || error,
          }),
        );
      }
    }
    this.values[pluginId] = { ...this.scope(pluginId), [key]: entry };
    this.save();
  }

  delete(pluginId, key) {
    this.ensureLoaded();
    if (typeof key !== "string") return;
    const scope = { ...this.scope(pluginId) };
    if (!(key in scope)) return;
    delete scope[key];
    if (Object.keys(scope).length === 0) delete this.values[pluginId];
    else this.values[pluginId] = scope;
    this.save();
  }
}
