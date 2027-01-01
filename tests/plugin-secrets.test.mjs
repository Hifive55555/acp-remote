import test from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecretStore } from "../electron/lib/plugin-secrets.mjs";
import { t as tr } from "../electron/lib/i18n.mjs";

function tempDir(t, prefix = "acp-remote-secrets-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function messagePrefix(key, extra = {}) {
  return tr(key, { ...extra, error: "" });
}

test("plugin secrets: requires a file path and defaults optional collaborators", (t) => {
  assert.throws(() => new SecretStore(), { message: tr("SecretStore requires file") });
  assert.throws(() => new SecretStore({}), { message: tr("SecretStore requires file") });
  assert.throws(() => new SecretStore({ file: "" }), { message: tr("SecretStore requires file") });

  const dir = tempDir(t);
  const file = join(dir, "secrets.json");
  const store = new SecretStore({ file, codec: undefined, log: "not-a-function" });
  assert.equal(store.file, file);
  assert.equal(store.codec, null);
  assert.equal(store.loaded, false);

  // A non-function logger falls back to a no-op instead of throwing on load.
  writeFileSync(file, "{broken json");
  assert.equal(store.load(), store);
  assert.equal(store.loaded, true);
  assert.equal(store.get("plugin", "key"), null);
});

test("plugin secrets: loads missing, corrupt, and non-object store files as empty", (t) => {
  const dir = tempDir(t);
  const missingFile = join(dir, "missing.json");
  const missingLogs = [];
  const missing = new SecretStore({
    file: missingFile,
    log: (...args) => missingLogs.push(args),
  });
  assert.equal(missing.load(), missing);
  assert.equal(missing.loaded, true);
  assert.equal(missing.get("plugin", "token"), null);
  assert.equal(existsSync(missingFile), false, "loading a missing store does not create it");
  assert.deepEqual(missingLogs, []);

  const corruptFile = join(dir, "corrupt.json");
  writeFileSync(corruptFile, "{not valid json");
  const corruptLogs = [];
  const corrupt = new SecretStore({
    file: corruptFile,
    log: (...args) => corruptLogs.push(args),
  });
  corrupt.load();
  assert.equal(corrupt.get("plugin", "token"), null);
  assert.equal(corruptLogs.length, 1);
  assert.equal(corruptLogs[0][0], "warn");
  assert.equal(corruptLogs[0][1], null);
  assert.ok(corruptLogs[0][2].startsWith(messagePrefix("Unable to read plugin secret store: {error}")));
  corrupt.set("plugin", "token", "recovered");
  assert.equal(readJson(corruptFile).values.plugin.token.value, "recovered");

  const nonObjectDocuments = [
    "null",
    "[]",
    '"just a string"',
    "42",
    "{}",
    '{"version":1}',
    '{"values":null}',
    '{"values":"not-an-object"}',
  ];
  for (const [index, raw] of nonObjectDocuments.entries()) {
    const file = join(dir, `non-object-${index}.json`);
    writeFileSync(file, raw);
    const logs = [];
    const store = new SecretStore({ file, log: (...args) => logs.push(args) });
    store.load();
    assert.equal(store.get("plugin", "token"), null, raw);
    assert.deepEqual(logs, [], raw);
    store.set("plugin", "token", "fresh");
    assert.equal(store.get("plugin", "token"), "fresh", raw);
    assert.deepEqual(readJson(file), {
      version: 1,
      values: { plugin: { token: { enc: "plain", value: "fresh" } } },
    });
  }
});

test("plugin secrets: set/get/delete persists plaintext entries and reloads them", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "nested", "secrets.json");
  const store = new SecretStore({ file });
  assert.equal(store.get("plugin.a", "token"), null);

  store.set("plugin.a", "token", "secret-value");
  store.set("plugin.a", "other:key-1.2_3", 42);
  store.set("plugin.b", "token", true);
  assert.deepEqual(readJson(file), {
    version: 1,
    values: {
      "plugin.a": {
        token: { enc: "plain", value: "secret-value" },
        "other:key-1.2_3": { enc: "plain", value: "42" },
      },
      "plugin.b": {
        token: { enc: "plain", value: "true" },
      },
    },
  });
  assert.deepEqual(readdirSync(join(dir, "nested")), ["secrets.json"]);

  const reloaded = new SecretStore({ file });
  assert.equal(reloaded.get("plugin.a", "token"), "secret-value");
  assert.equal(reloaded.get("plugin.a", "other:key-1.2_3"), "42");
  assert.equal(reloaded.get("plugin.b", "token"), "true");
  assert.equal(reloaded.get("plugin.b", "missing"), null);

  reloaded.set("plugin.a", "token", null);
  assert.equal(reloaded.get("plugin.a", "token"), null);
  assert.deepEqual(Object.keys(readJson(file).values["plugin.a"]), ["other:key-1.2_3"]);

  reloaded.set("plugin.b", "token", undefined);
  assert.equal(reloaded.get("plugin.b", "token"), null);
  assert.equal("plugin.b" in readJson(file).values, false);

  reloaded.delete("plugin.a", "missing");
  reloaded.delete("plugin.a", 42);
  assert.equal(reloaded.get("plugin.a", "other:key-1.2_3"), "42");

  reloaded.delete("plugin.a", "other:key-1.2_3");
  assert.equal(reloaded.get("plugin.a", "other:key-1.2_3"), null);
  assert.deepEqual(readJson(file), { version: 1, values: {} });
});

test("plugin secrets: validates plugin ids and secret names", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "secrets.json");
  const store = new SecretStore({ file });

  for (const pluginId of [undefined, null, "", 0, 42, false]) {
    assert.throws(
      () => store.set(pluginId, "key", "value"),
      { message: tr("Missing plugin id") },
      String(pluginId),
    );
  }
  for (const key of [undefined, null, "", " ", "bad key", "bad/slash", "é", "a".repeat(121), 42]) {
    assert.throws(
      () => store.set("plugin", key, "value"),
      { message: tr("Invalid secret name: {key}", { key: String(key) }) },
      String(key),
    );
  }
  assert.equal(existsSync(file), false, "invalid writes do not create the store");

  const maxKey = "a".repeat(120);
  store.set("plugin", maxKey, "ok");
  store.set("plugin", "._:-aZ09", "punctuation");
  assert.equal(store.get("plugin", maxKey), "ok");
  assert.equal(store.get("plugin", "._:-aZ09"), "punctuation");
  for (const key of [undefined, null, 42, "", " ", "bad key", "bad/slash", "é", "a".repeat(121)]) {
    assert.equal(store.get("plugin", key), null, String(key));
  }
});

test("plugin secrets: tolerates malformed scopes and entries", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "secrets.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      values: {
        notAScope: "text",
        arrayScope: [],
        plugin: {
          notAnEntry: "text",
          missingValue: { enc: "plain" },
          wrongType: { enc: "safeStorage", value: 7 },
          arrayEntry: [],
          valid: { enc: "plain", value: "kept" },
        },
      },
    }),
  );
  const store = new SecretStore({ file });
  assert.equal(store.get("notAScope", "key"), null);
  assert.equal(store.get("arrayScope", "key"), null);
  assert.equal(store.get("plugin", "notAnEntry"), null);
  assert.equal(store.get("plugin", "missingValue"), null);
  assert.equal(store.get("plugin", "wrongType"), null);
  assert.equal(store.get("plugin", "arrayEntry"), null);
  assert.equal(store.get("plugin", "valid"), "kept");

  store.set("notAScope", "key", "value");
  assert.equal(store.get("notAScope", "key"), "value");
  assert.equal(store.get("plugin", "valid"), "kept");
});

test("plugin secrets: uses the codec, handles decrypt failures, and falls back to plaintext on encrypt failure", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "encrypted.json");
  const calls = [];
  const codec = {
    encrypt(text) {
      calls.push(["encrypt", text]);
      return Buffer.from(text, "utf8").toString("base64").split("").reverse().join("");
    },
    decrypt(value) {
      calls.push(["decrypt", value]);
      return Buffer.from(value.split("").reverse().join(""), "base64").toString("utf8");
    },
  };
  const store = new SecretStore({ file, codec });
  store.set("plugin", "token", "s3cr3t");
  const disk = readJson(file);
  assert.equal(disk.values.plugin.token.enc, "safeStorage");
  assert.notEqual(disk.values.plugin.token.value, "s3cr3t");
  assert.equal(readFileSync(file, "utf8").includes("s3cr3t"), false);
  assert.deepEqual(calls, [["encrypt", "s3cr3t"]]);

  assert.equal(store.get("plugin", "token"), "s3cr3t");
  assert.deepEqual(calls.at(-1), ["decrypt", disk.values.plugin.token.value]);

  const reloaded = new SecretStore({ file, codec });
  assert.equal(reloaded.get("plugin", "token"), "s3cr3t");

  const withoutCodec = new SecretStore({ file });
  assert.equal(withoutCodec.get("plugin", "token"), null, "encrypted entries need a codec");

  const decryptLogs = [];
  const brokenDecrypt = new SecretStore({
    file,
    codec: {
      decrypt() {
        throw new Error("decrypt failed");
      },
    },
    log: (...args) => decryptLogs.push(args),
  });
  assert.equal(brokenDecrypt.get("plugin", "token"), null);
  assert.equal(decryptLogs.length, 1);
  assert.equal(decryptLogs[0][0], "warn");
  assert.equal(decryptLogs[0][1], "plugin");
  assert.ok(
    decryptLogs[0][2].startsWith(
      tr("Unable to decrypt plugin secret {key}: {error}", { key: "token", error: "" }),
    ),
  );
  assert.ok(decryptLogs[0][2].includes("decrypt failed"));

  const fallbackFile = join(dir, "fallback.json");
  const encryptLogs = [];
  const failingEncrypt = {
    encrypt() {
      throw new Error("encrypt failed");
    },
    decrypt() {
      throw new Error("decrypt must not be called for plaintext entries");
    },
  };
  const fallback = new SecretStore({
    file: fallbackFile,
    codec: failingEncrypt,
    log: (...args) => encryptLogs.push(args),
  });
  fallback.set("plugin", "token", "plain-fallback");
  assert.deepEqual(readJson(fallbackFile).values.plugin.token, {
    enc: "plain",
    value: "plain-fallback",
  });
  assert.equal(encryptLogs.length, 1);
  assert.equal(encryptLogs[0][0], "warn");
  assert.equal(encryptLogs[0][1], "plugin");
  assert.ok(
    encryptLogs[0][2].startsWith(
      tr("Failed to encrypt plugin secret; storing it in plaintext locally instead: {error}", {
        error: "",
      }),
    ),
  );
  assert.ok(encryptLogs[0][2].includes("encrypt failed"));
  assert.equal(fallback.get("plugin", "token"), "plain-fallback");
});

test("plugin secrets: writes the store with 0600 permissions and replaces it without leftover temp files", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "secrets.json");
  const store = new SecretStore({ file });
  store.set("plugin", "token", "first-value");
  assert.deepEqual(readdirSync(dir), ["secrets.json"]);
  assert.equal(store.get("plugin", "token"), "first-value");
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    chmodSync(file, 0o644);
    store.set("plugin", "token", "second-value");
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } else {
    store.set("plugin", "token", "second-value");
  }
  assert.deepEqual(readdirSync(dir), ["secrets.json"]);
  assert.equal(readFileSync(file, "utf8").includes("first-value"), false);
  assert.equal(new SecretStore({ file }).get("plugin", "token"), "second-value");
});

test("plugin secrets: logs save failures without throwing and keeps in-memory values", (t) => {
  const dir = tempDir(t);
  const blocker = join(dir, "not-a-directory");
  writeFileSync(blocker, "file");
  const file = join(blocker, "secrets.json");
  const logs = [];
  const store = new SecretStore({ file, log: (...args) => logs.push(args) });
  store.set("plugin", "token", "value");
  assert.equal(store.get("plugin", "token"), "value");
  assert.equal(existsSync(file), false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "error");
  assert.equal(logs[0][1], null);
  assert.ok(logs[0][2].startsWith(messagePrefix("Failed to save plugin secrets: {error}")));

  // A directory target also fails the atomic rename but is reported, not thrown.
  const directoryTarget = join(dir, "store-dir");
  mkdirSync(directoryTarget);
  const renameLogs = [];
  const renameStore = new SecretStore({
    file: directoryTarget,
    log: (...args) => renameLogs.push(args),
  });
  renameStore.set("plugin", "token", "still-in-memory");
  assert.equal(renameStore.get("plugin", "token"), "still-in-memory");
  assert.equal(renameLogs.length, 2);
  assert.equal(renameLogs[0][0], "warn");
  assert.ok(renameLogs[0][2].startsWith(messagePrefix("Unable to read plugin secret store: {error}")));
  assert.equal(renameLogs[1][0], "error");
  assert.ok(renameLogs[1][2].startsWith(messagePrefix("Failed to save plugin secrets: {error}")));
});

test("plugin secrets: prototype-sensitive names stay isolated from Object.prototype", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "secrets.json");
  const prototypeNames = Object.getOwnPropertyNames(Object.prototype).sort();
  const store = new SecretStore({ file });

  store.set("plugin", "__proto__", "proto-secret");
  store.set("plugin", "constructor", "constructor-secret");
  assert.equal(store.get("plugin", "__proto__"), "proto-secret");
  assert.equal(store.get("plugin", "constructor"), "constructor-secret");
  assert.equal(({}).token, undefined);
  assert.equal(Object.prototype.token, undefined);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), prototypeNames);

  const reloaded = new SecretStore({ file });
  assert.equal(reloaded.get("plugin", "__proto__"), "proto-secret");
  assert.equal(reloaded.get("plugin", "constructor"), "constructor-secret");
  reloaded.delete("plugin", "__proto__");
  assert.equal(reloaded.get("plugin", "__proto__"), null);
  assert.equal(new SecretStore({ file }).get("plugin", "constructor"), "constructor-secret");

  // A "__proto__" plugin scope from a crafted/legacy file is readable safely.
  const craftedFile = join(dir, "crafted.json");
  writeFileSync(
    craftedFile,
    '{"version":1,"values":{"__proto__":{"token":{"enc":"plain","value":"crafted-value"}}}}',
  );
  const crafted = new SecretStore({ file: craftedFile });
  assert.equal(crafted.get("__proto__", "token"), "crafted-value");
  assert.equal(({}).token, undefined);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), prototypeNames);

  // Setting a new "__proto__" plugin id must not pollute global prototypes.
  const protoPluginFile = join(dir, "proto-plugin.json");
  const protoPluginStore = new SecretStore({ file: protoPluginFile });
  protoPluginStore.set("__proto__", "token", "in-memory");
  assert.equal(({}).token, undefined);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), prototypeNames);
});
