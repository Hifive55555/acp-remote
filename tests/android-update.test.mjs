import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, open, readFile, rm, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { androidUpdates, newerVersion } from "../gateway/android-update.mjs";
import {
  LEGACY_APK_NAME,
  androidArtifactNames,
  parseAndroidBlockmap,
  planAndroidUpdate,
  scanAndroidApk,
} from "../gateway/android-blockmap.mjs";

const version = "0.1.0-beta.10";
const { apk: apkName, blockmap: blockmapName } = androidArtifactNames(version);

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
    "latest.yml": `version: ${version}`,
    "SHA256SUMS.txt": "",
    [apkName]: "corrupted",
  };
  const events = [];
  const handlers = androidUpdates(dir, "0.1.0-beta.9", state => events.push(state.status),
    async url => new Response(files[url.split("/").at(-1)]));
  assert.equal((await handlers["app:updateCheck"]()).ok, false);
  files["SHA256SUMS.txt"] = hash + `  dist/${apkName}\n`;
  assert.ok((await handlers["app:updateCheck"]()).ok);
  assert.equal((await handlers["app:updateDownload"]()).ok, false);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(handlers["app:updateInstall"]().ok, false);
  files[apkName] = "package";
  assert.ok((await handlers["app:updateDownload"]()).ok);
  assert.equal(await readFile(join(dir, "update.apk"), "utf8"), "package");
  assert.ok(handlers["app:updateInstall"]().ok);
  assert.ok(events.includes("downloading"));
  assert.equal(events.at(-1), "downloaded");
});

test("Android updater accepts legacy unversioned APK names from older releases", async t => {
  const dir = await mkdtemp(join(tmpdir(), "apk-legacy-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const hash = createHash("sha256").update("legacy-package").digest("hex");
  const files = {
    "latest.yml": "version: 0.1.0-beta.9",
    "SHA256SUMS.txt": `${hash}  ${LEGACY_APK_NAME}\n`,
    [LEGACY_APK_NAME]: "legacy-package",
  };
  const handlers = androidUpdates(dir, "0.1.0-beta.8", () => {},
    async url => new Response(files[url.split("/").at(-1)]));
  assert.ok((await handlers["app:updateCheck"]()).ok);
  assert.ok((await handlers["app:updateDownload"]()).ok);
  assert.equal(await readFile(join(dir, "update.apk"), "utf8"), "legacy-package");
});

const sha256 = data => createHash("sha256").update(data).digest("hex");

async function apkFixture(t, mode) {
  const dir = await mkdtemp(join(tmpdir(), "apk-delta-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const oldPath = join(dir, "old.apk");
  const nextPath = join(dir, "next.apk");
  const old = randomBytes(4 * 1024 * 1024);
  // Shift offsets in most of the APK, and change the end. A fixed-size block
  // map anchored at byte zero would reuse only the prefix.
  const next = Buffer.concat([old.subarray(0, 500001), randomBytes(12345), old.subarray(500001), Buffer.from("new signature")]);
  await writeFile(oldPath, old);
  await writeFile(nextPath, next);
  const file = await open(nextPath);
  const map = JSON.stringify(await scanAndroidApk(file));
  await file.close();
  const nextHash = sha256(next);
  const sums = `${nextHash}  ${apkName}\n${sha256(map)}  ${blockmapName}\n`;
  const requests = [], events = [];
  let bytes = 0;
  const handlers = androidUpdates(dir, "0.1.0-beta.9", state => events.push({ ...state }), async (url, options) => {
    const name = url.split("/").at(-1);
    const range = options.headers?.range;
    requests.push({ name, range });
    switch (name) {
      case "latest.yml": return new Response(`version: ${version}`);
      case "SHA256SUMS.txt": return new Response(sums);
      case blockmapName: return new Response(mode === "bad-map" ? "{}" : map);
      case apkName: {
        if (!range || mode === "no-range") return new Response(next);
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
        const chunk = Buffer.from(next.subarray(start, end + 1));
        if (mode === "corrupted-range") chunk[0] ^= 1;
        bytes += chunk.length;
        return new Response(chunk, { status: 206, headers: { "content-range": `bytes ${start}-${end}/${next.length}` } });
      }
      default: throw Error(`Unexpected request ${name}`);
    }
  }, oldPath);
  return { dir, next, handlers, requests, events, bytes: () => bytes };
}

test("Android reuses shifted APK blocks and verifies the byte-identical reconstruction", async t => {
  const { dir, next, handlers, requests, events, bytes } = await apkFixture(t);
  assert.ok((await handlers["app:updateCheck"]()).ok);
  assert.ok((await handlers["app:updateDownload"]()).ok);
  assert.deepEqual(await readFile(join(dir, "update.apk")), next);
  assert.equal(handlers["app:updateInstall"]().ok, true);
  const transfers = requests.filter(job => job.name === apkName);
  assert.ok(transfers.length > 0 && transfers.every(job => job.range));
  assert.ok(bytes() < next.length / 3);
  assert.equal(events.at(-1).transferred, bytes());
});

for (const mode of ["no-range", "bad-map", "corrupted-range"]) {
  test(`Android falls back to a verified full APK when the delta fails (${mode})`, async t => {
    const { dir, next, handlers, requests } = await apkFixture(t, mode);
    assert.ok((await handlers["app:updateCheck"]()).ok);
    assert.ok((await handlers["app:updateDownload"]()).ok);
    assert.equal(requests.at(-1).name, apkName);
    assert.equal(requests.at(-1).range, undefined);
    assert.deepEqual(await readFile(join(dir, "update.apk")), next);
    assert.ok(!(await readdir(dir)).includes("update.apk.part"));
  });
}

test("Android blockmap rejects an invalid layout and skips unhelpful deltas", () => {
  const map = { format: 1, size: 16385, chunks: [[16384, "0".repeat(64)], [1, "1".repeat(64)]] };
  assert.deepEqual(parseAndroidBlockmap(JSON.stringify(map)), map);
  assert.throws(() => parseAndroidBlockmap(JSON.stringify({ ...map, size: 16386 })), /Invalid APK blockmap size/);
  assert.equal(planAndroidUpdate({ chunks: [[16385, "2".repeat(64)]] }, map), null);
});
