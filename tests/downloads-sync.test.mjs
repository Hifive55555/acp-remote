// Release-mirror selection helpers (no network or filesystem writes).

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareVersions,
  normalizeManifests,
  parseVersion,
  selectChannels,
  syncReleases,
} from "../deploy/acp-remote-downloads/sync.mjs";

test("download mirror parses release tags and orders semver versions", () => {
  const beta1 = parseVersion("v0.1.0-beta.1");
  const beta2 = parseVersion("v0.1.0-beta.2");
  const stable = parseVersion("v0.1.0");
  const nextStable = parseVersion("v0.2.0");
  assert.equal(parseVersion("not-a-version"), null);
  assert.ok(compareVersions(beta2, beta1) > 0);
  assert.ok(compareVersions(stable, beta2) > 0);
  assert.ok(compareVersions(beta1, stable) < 0);
  assert.ok(compareVersions(nextStable, stable) > 0);
  assert.equal(compareVersions(stable, parseVersion("v0.1.0")), 0);
});

test("download mirror picks the newest stable and newest overall release", () => {
  const releases = [
    { tag_name: "v0.1.0", draft: false, prerelease: false },
    { tag_name: "v0.1.1-beta.1", draft: false, prerelease: true },
    { tag_name: "v0.1.0-beta.9", draft: false, prerelease: true },
    { tag_name: "v0.9.0", draft: true, prerelease: false },
    { tag_name: "v0.0.9", draft: false, prerelease: false },
  ];
  const selected = selectChannels(releases);
  assert.equal(selected.stable.tag_name, "v0.1.0");
  assert.equal(selected.beta.tag_name, "v0.1.1-beta.1");

  const afterStable = selectChannels([
    ...releases,
    { tag_name: "v0.2.0", draft: false, prerelease: false },
  ]);
  assert.equal(afterStable.stable.tag_name, "v0.2.0");
  assert.equal(afterStable.beta.tag_name, "v0.2.0");

  const onlyBeta = selectChannels([
    { tag_name: "v0.1.0-beta.1", draft: false, prerelease: true },
  ]);
  assert.equal(onlyBeta.stable, null);
  assert.equal(onlyBeta.beta.tag_name, "v0.1.0-beta.1");
});

test("download mirror maps prerelease channel manifests to latest*.yml", async () => {
  const dir = await mkdtemp(join(tmpdir(), "acp-downloads-test-"));
  try {
    await writeFile(join(dir, "beta.yml"), "version: 0.1.0-beta.2\n");
    await writeFile(join(dir, "beta-linux.yml"), "version: 0.1.0-beta.2\n");
    await normalizeManifests(dir, "v0.1.0-beta.2");
    assert.equal(await readFile(join(dir, "latest.yml"), "utf8"), "version: 0.1.0-beta.2\n");
    assert.equal(await readFile(join(dir, "latest-linux.yml"), "utf8"), "version: 0.1.0-beta.2\n");

    const stableDir = await mkdtemp(join(tmpdir(), "acp-downloads-test-"));
    try {
      await writeFile(join(stableDir, "latest.yml"), "version: 0.2.0\n");
      await writeFile(join(stableDir, "latest-linux.yml"), "version: 0.2.0\n");
      await normalizeManifests(stableDir, "v0.2.0");
      assert.equal(await readFile(join(stableDir, "latest.yml"), "utf8"), "version: 0.2.0\n");
    } finally {
      await rm(stableDir, { recursive: true, force: true });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("download mirror syncs prerelease assets, verifies checksums and switches links atomically", async (t) => {
  const files = [
    ["acp-remote-0.1.0-beta.2-win-x64-setup.exe", Buffer.from("windows installer")],
    ["acp-remote-0.1.0-beta.2-linux-x86_64.AppImage", Buffer.from("appimage")],
    ["acp-remote-0.1.0-beta.2-linux-amd64.deb", Buffer.from("deb")],
    [
      "beta.yml",
      Buffer.from(
        "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-win-x64-setup.exe\n",
      ),
    ],
    [
      "beta-linux.yml",
      Buffer.from(
        "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-linux-x86_64.AppImage\n  - url: acp-remote-0.1.0-beta.2-linux-amd64.deb\n",
      ),
    ],
  ];
  const assets = new Map(files);
  assets.set(
    "SHA256SUMS.txt",
    Buffer.from(
      files
        .map(([name, body]) => `${createHash("sha256").update(body).digest("hex")}  dist/${name}`)
        .join("\n") + "\n",
    ),
  );
  const etag = '"fixture-etag"';
  const server = createServer((req, res) => {
    if (req.url === "/releases") {
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { ETag: etag });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json", ETag: etag });
      res.end(
        JSON.stringify([
          {
            tag_name: "v0.1.0-beta.2",
            draft: false,
            prerelease: true,
            assets: [...assets.keys()].map((name) => ({
              name,
              browser_download_url: `${baseUrl}/${name}`,
            })),
          },
        ]),
      );
      return;
    }
    const body = assets.get(decodeURIComponent(req.url.slice(1)));
    if (!body) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Length": body.length });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.close());

  const root = await mkdtemp(join(tmpdir(), "acp-downloads-sync-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = {
    releasesDir: join(root, "releases"),
    linksDir: join(root, "links"),
    stateFile: join(root, "state.json"),
    apiUrl: `${baseUrl}/releases`,
    log: { log() {} },
  };

  const first = await syncReleases(dirs);
  assert.equal(first.changed, true);
  const releaseDir = join(dirs.releasesDir, "v0.1.0-beta.2");
  assert.match(await readFile(join(releaseDir, "latest-linux.yml"), "utf8"), /version: 0\.1\.0-beta\.2/);
  assert.match(await readFile(join(releaseDir, "latest.yml"), "utf8"), /version: 0\.1\.0-beta\.2/);
  assert.equal(await readlink(join(dirs.linksDir, "beta")), releaseDir);
  assert.equal(await readlink(join(dirs.linksDir, "latest")), releaseDir);
  assert.equal(await readFile(join(releaseDir, "acp-remote-0.1.0-beta.2-linux-x86_64.AppImage"), "utf8"), "appimage");
  const index = await readFile(join(dirs.linksDir, "index.html"), "utf8");
  assert.match(index, /acp-remote-0\.1\.0-beta\.2-win-x64-setup\.exe/);
  assert.match(index, /acp-remote-0\.1\.0-beta\.2-linux-amd64\.deb/);

  const second = await syncReleases(dirs);
  assert.equal(second.changed, false);
});
