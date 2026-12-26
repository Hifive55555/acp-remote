// Per-plugin secret storage. Secrets are scoped by plugin id and encrypted
// with Electron safeStorage when the host provides a codec; otherwise they are
// stored in a 0600 JSON file (readable by the user's account) and marked plain.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

export class SecretStore {
  constructor({ file, codec = null, log } = {}) {
    if (!file) throw new Error("SecretStore 需要 file");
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
      this.log("warn", null, `无法读取插件密钥存储：${error?.message || error}`);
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
      this.log("error", null, `保存插件密钥失败：${error?.message || error}`);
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
        this.log("warn", pluginId, `无法解密插件密钥 ${key}：${error?.message || error}`);
        return null;
      }
    }
    return entry.value;
  }

  set(pluginId, key, value) {
    this.ensureLoaded();
    if (typeof pluginId !== "string" || !pluginId) throw new Error("缺少插件 id");
    if (typeof key !== "string" || !KEY_RE.test(key)) throw new Error(`无效的密钥名：${String(key)}`);
    if (value === null || value === undefined) return this.delete(pluginId, key);
    const text = String(value);
    let entry = { enc: "plain", value: text };
    if (this.codec) {
      try {
        entry = { enc: "safeStorage", value: this.codec.encrypt(text) };
      } catch (error) {
        this.log("warn", pluginId, `加密插件密钥失败，改为本地明文存储：${error?.message || error}`);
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
