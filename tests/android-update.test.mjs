import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { androidUpdates, newerVersion } from "../gateway/android-update.mjs";

test("Android updates compare numeric prereleases and never offer downgrades", () => {
  assert.ok(newerVersion("0.1.0-beta.10", "0.1.0-beta.9"));
  assert.ok(newerVersion("0.1.0", "0.1.0-beta.9"));
  assert.equal(newerVersion("0.1.0-beta.10", "0.1.0"), false);
  assert.equal(newerVersion("0.1.0-beta.9", "0.1.0-beta.9"), false);
  assert.throws(() => newerVersion("html", "0.1.0"));
});

test("Android downloads require a matching APK checksum and clean up failed transfers", async t => {
  const dir = await mkdtemp(join(tmpdir(), "apk-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hash = createHash("sha256").update("package").digest("hex");
  const files = {
    "latest.yml": "version: 0.1.0-beta.10",
    "SHA256SUMS.txt": "",
    "ACP-Remote-Android.apk": "corrupted",
  };
  const events = [];
  const handlers = androidUpdates(dir, "0.1.0-beta.9", state => events.push(state.status),
    async url => new Response(files[url.split("/").at(-1)]));
  assert.equal((await handlers["app:updateCheck"]()).ok, false);
  files["SHA256SUMS.txt"] = hash + "  dist/ACP-Remote-Android.apk\n";
  assert.ok((await handlers["app:updateCheck"]()).ok);
  assert.equal((await handlers["app:updateDownload"]()).ok, false);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(handlers["app:updateInstall"]().ok, false);
  files["ACP-Remote-Android.apk"] = "package";
  assert.ok((await handlers["app:updateDownload"]()).ok);
  assert.equal(await readFile(join(dir, "update.apk"), "utf8"), "package");
  assert.ok(handlers["app:updateInstall"]().ok);
  assert.ok(events.includes("downloading"));
  assert.equal(events.at(-1), "downloaded");
});
