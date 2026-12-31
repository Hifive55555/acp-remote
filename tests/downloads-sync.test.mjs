// Release-mirror selection helpers (no network or filesystem writes).

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  compareVersions,
  normalizeManifests,
  parseVersion,
  renderIndex,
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

test("download mirror refreshes assets when an existing tag is rebuilt", async (t) => {
  function buildAssets(label) {
    const files = [
      ["acp-remote-0.1.0-beta.2-win-x64-setup.exe", Buffer.from(`windows installer ${label}`)],
      ["acp-remote-0.1.0-beta.2-linux-x86_64.AppImage", Buffer.from(`appimage ${label}`)],
      ["acp-remote-0.1.0-beta.2-linux-amd64.deb", Buffer.from(`deb ${label}`)],
    ];
    const assets = new Map(files);
    assets.set(
      "SHA256SUMS.txt",
      Buffer.from(
        files
          .map(([name, body]) => `${createHash("sha256").update(body).digest("hex")}  ${name}`)
          .join("\n") + "\n",
      ),
    );
    assets.set(
      "beta.yml",
      Buffer.from(
        "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-win-x64-setup.exe\n",
      ),
    );
    assets.set(
      "beta-linux.yml",
      Buffer.from(
        "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-linux-x86_64.AppImage\n",
      ),
    );
    return assets;
  }

  let assets = buildAssets("first");
  let etag = '"fixture-rebuild-1"';
  const server = createServer((req, res) => {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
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
            assets: [...assets.entries()].map(([name, body]) => ({
              name,
              browser_download_url: `${baseUrl}/${name}`,
              digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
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
  t.after(() => server.close());

  const root = await mkdtemp(join(tmpdir(), "acp-downloads-rebuild-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = {
    releasesDir: join(root, "releases"),
    linksDir: join(root, "links"),
    stateFile: join(root, "state.json"),
    apiUrl: `http://127.0.0.1:${server.address().port}/releases`,
    log: { log() {} },
  };

  await syncReleases(dirs);
  const releaseDir = join(dirs.releasesDir, "v0.1.0-beta.2");
  const appImage = join(releaseDir, "acp-remote-0.1.0-beta.2-linux-x86_64.AppImage");
  assert.equal(await readFile(appImage, "utf8"), "appimage first");

  assets = buildAssets("second");
  etag = '"fixture-rebuild-2"';
  await syncReleases(dirs);

  assert.equal(await readFile(appImage, "utf8"), "appimage second");
  assert.equal(await readlink(join(dirs.linksDir, "beta")), releaseDir);
  assert.equal(await readlink(join(dirs.linksDir, "latest")), releaseDir);
});

test(
  "download mirror extracts APT repositories, publishes apt links and copies the keyring",
  { skip: process.platform === "win32" },
  async (t) => {
    const support = await mkdtemp(join(tmpdir(), "acp-downloads-apt-fixture-"));
    t.after(() => rm(support, { recursive: true, force: true }));
    const aptSource = join(support, "apt-source");
    await mkdir(join(aptSource, "dists", "beta", "main", "binary-amd64"), { recursive: true });
    await writeFile(join(aptSource, "dists", "beta", "InRelease"), "signed metadata");
    await writeFile(join(aptSource, "dists", "beta", "Release"), "metadata");
    await writeFile(
      join(aptSource, "dists", "beta", "main", "binary-amd64", "Packages"),
      "Package: acp-remote\n",
    );
    const aptTarball = join(support, "acp-remote-apt-beta.tar.gz");
    execFileSync("tar", ["-czf", aptTarball, "-C", aptSource, "dists"]);

    const files = [
      ["acp-remote-0.1.0-beta.2-win-x64-setup.exe", Buffer.from("windows installer")],
      ["acp-remote-0.1.0-beta.2-linux-x86_64.AppImage", Buffer.from("appimage")],
      ["acp-remote-0.1.0-beta.2-linux-amd64.deb", Buffer.from("deb")],
      ["acp-remote-apt-beta.tar.gz", await readFile(aptTarball)],
      ["acp-remote-archive-keyring.asc", Buffer.from("KEY")],
      [
        "beta.yml",
        Buffer.from(
          "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-win-x64-setup.exe\n",
        ),
      ],
      [
        "beta-linux.yml",
        Buffer.from(
          "version: 0.1.0-beta.2\nfiles:\n  - url: acp-remote-0.1.0-beta.2-linux-x86_64.AppImage\n",
        ),
      ],
    ];
    const assets = new Map(files);
    // Exercise the newer checksum format: bare filenames without `dist/`.
    assets.set(
      "SHA256SUMS.txt",
      Buffer.from(
        files
          .map(([name, body]) => `${createHash("sha256").update(body).digest("hex")}  ${name}`)
          .join("\n") + "\n",
      ),
    );

    const server = createServer((req, res) => {
      if (req.url === "/releases") {
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        res.writeHead(200, { "Content-Type": "application/json" });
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
    t.after(() => server.close());

    const root = await mkdtemp(join(tmpdir(), "acp-downloads-apt-sync-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const dirs = {
      releasesDir: join(root, "releases"),
      linksDir: join(root, "links"),
      stateFile: join(root, "state.json"),
      apiUrl: `http://127.0.0.1:${server.address().port}/releases`,
      log: { log() {} },
    };

    const result = await syncReleases(dirs);
    assert.equal(result.changed, true);
    const releaseDir = join(dirs.releasesDir, "v0.1.0-beta.2");
    assert.equal(
      await readlink(join(dirs.linksDir, "apt", "beta")),
      join(releaseDir, "apt", "beta"),
    );
    assert.equal(
      await readFile(join(releaseDir, "apt", "beta", "dists", "beta", "InRelease"), "utf8"),
      "signed metadata",
    );
    assert.equal(
      await readFile(join(dirs.linksDir, "apt", "acp-remote-archive-keyring.asc"), "utf8"),
      "KEY",
    );
    const index = await readFile(join(dirs.linksDir, "index.html"), "utf8");
    assert.match(index, /APT 源/);
    assert.match(index, /apt\/beta beta main/);
  },
);

test("download page renders channels, tabs and signed verification details", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "acp-downloads-page-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const releasesDir = join(root, "releases");
  const linksDir = join(root, "links");
  await mkdir(linksDir, { recursive: true });

  async function makeRelease(tag, version) {
    const directory = join(releasesDir, tag);
    await mkdir(directory, { recursive: true });
    const names = [
      `acp-remote-${version}-win-x64-setup.exe`,
      `acp-remote-${version}-linux-x86_64.AppImage`,
      `acp-remote-${version}-linux-amd64.deb`,
    ];
    if (tag.includes("-beta.")) names.push(`acp-remote-${version}-android.apk`);
    for (const name of names) await writeFile(join(directory, name), name);
    const manifest = `version: ${version}\nreleaseDate: '2026-01-02T03:04:05.000Z'\n`;
    await writeFile(join(directory, "latest.yml"), manifest);
    await writeFile(join(directory, "latest-linux.yml"), manifest);
    await writeFile(
      join(directory, "SHA256SUMS.txt"),
      names
        .map((name) => `${createHash("sha256").update(name).digest("hex")}  ${name}`)
        .join("\n") + "\n",
    );
    await writeFile(join(directory, "SHA256SUMS.txt.asc"), "signature\n");
    await writeFile(join(directory, `${names[1]}.asc`), "signature\n");
  }

  await makeRelease("v1.0.0", "1.0.0");
  await mkdir(join(linksDir, "android"));
  await writeFile(join(linksDir, "android", "ACP-Remote-Android.apk"), "standalone preview");
  const preview = await renderIndex(linksDir, releasesDir, { stable: { tag_name: "v1.0.0" } });
  assert.match(preview, /href="\/dl\/acp-remote\/android\/ACP-Remote-Android\.apk"/);
  await makeRelease("v1.1.0-beta.1", "1.1.0-beta.1");
  const index = await renderIndex(linksDir, releasesDir, {
    stable: { tag_name: "v1.0.0" },
    beta: { tag_name: "v1.1.0-beta.1" },
  });

  assert.match(index, /href="\/dl\/acp-remote\/beta\/acp-remote-1\.1\.0-beta\.1-android\.apk"/);
  assert.doesNotMatch(index, /href="\/dl\/acp-remote\/android\/ACP-Remote-Android\.apk"/);
  assert.doesNotMatch(index, /href="\/dl\/acp-remote\/stable\/ACP-Remote-Android\.apk"/);
  assert.match(index, /data-channel-tabs/);
  assert.match(index, /data-channel-tab="stable"/);
  assert.match(index, /data-channel-tab="beta"/);
  assert.match(index, /id="channel-stable"/);
  assert.match(index, /id="channel-beta"/);
  assert.match(index, /gpg --verify SHA256SUMS\.txt\.asc SHA256SUMS\.txt/);
  assert.match(index, /sha256sum -c SHA256SUMS\.txt/);
  assert.match(index, /4726 C98F 6EBD C4BF 3611 75EA 1ABA 6E42 C6EF FF46/);
  assert.match(index, /acp-remote-1\.1\.0-beta\.1-win-x64-setup\.exe/);
});
