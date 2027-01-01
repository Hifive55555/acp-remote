import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  DEFAULT_PLUGIN_MARKET_URL,
  downloadPluginPackage,
  extractPluginPackage,
  fetchMarketIndex,
  findPluginPackageRoot,
  marketIndexUrl,
} from "../electron/lib/plugin-market.mjs";
import { t as tr } from "../electron/lib/i18n.mjs";

const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;

function tempDir(t, prefix = "acp-remote-market-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  );
  const { port } = server.address();
  return {
    server,
    url: (pathname = "/") => `http://127.0.0.1:${port}${pathname}`,
  };
}

function writeOctal(buffer, offset, length, value) {
  const text = Math.floor(value).toString(8).padStart(length - 1, "0").slice(-(length - 1));
  buffer.write(text, offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function tarHeader({ name = "", prefix = "", size = 0, type = "0", linkName = "", mode = 0o644 }) {
  const header = Buffer.alloc(512);
  Buffer.from(name, "utf8").copy(header, 0, 0, 100);
  writeOctal(header, 100, 8, mode);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = type === "" ? 0 : type.charCodeAt(0);
  if (linkName) Buffer.from(linkName, "utf8").copy(header, 157, 0, 100);
  header.write("ustar", 257, 5, "ascii");
  header[262] = 0;
  header.write("00", 263, 2, "ascii");
  if (prefix) Buffer.from(prefix, "utf8").copy(header, 345, 0, 155);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function tarEntry(name, content, options = {}) {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content ?? "", "utf8");
  const type = options.type ?? "0";
  const chunks = [tarHeader({ ...options, name, type, size: data.length })];
  if (data.length) {
    chunks.push(data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  return Buffer.concat(chunks);
}

function tarGz(entries) {
  const chunks = [];
  for (const entry of entries) {
    chunks.push(Buffer.isBuffer(entry) ? entry : tarEntry(entry.name, entry.content ?? "", entry));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function paxRecord(key, value) {
  const tail = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(tail) + 1;
  for (;;) {
    const record = `${length}${tail}`;
    if (Buffer.byteLength(record) === length) return record;
    length = Buffer.byteLength(record);
  }
}

test("plugin market fetch: rejects unsupported fetch, invalid URLs, and network failures", async () => {
  await assert.rejects(
    () =>
      fetchMarketIndex("https://example.test/index.json", {
        fetchImpl: null,
      }),
    { message: tr("Network requests are not supported in this environment") },
  );
  await assert.rejects(
    () => fetchMarketIndex("not a valid url"),
    { message: tr("Invalid plugin market URL: {url}", { url: "not a valid url" }) },
  );
  await assert.rejects(
    () =>
      fetchMarketIndex("https://example.test/index.json", {
        fetchImpl: async () => {
          throw new Error("offline boom");
        },
      }),
    { message: tr("Unable to connect to plugin market: {error}", { error: "offline boom" }) },
  );
});

test("plugin market fetch: reports HTTP and index format errors from a local server", async (t) => {
  const server = await startServer(t, (req, res) => {
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (pathname === "/unavailable") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "down" }));
      return;
    }
    if (pathname === "/not-json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{not json");
      return;
    }
    if (pathname === "/not-object") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify("plain string"));
      return;
    }
    if (pathname === "/null") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("null");
      return;
    }
    if (pathname === "/missing-plugins") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ version: 1 }));
      return;
    }
    if (pathname === "/legacy-array") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("[]");
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("missing");
  });

  await assert.rejects(
    () => fetchMarketIndex(server.url("/unavailable")),
    { message: tr("Plugin market returned HTTP {status}", { status: 503 }) },
  );
  await assert.rejects(
    () => fetchMarketIndex(server.url("/not-json")),
    { message: tr("Plugin market index is not valid JSON") },
  );
  await assert.rejects(
    () => fetchMarketIndex(server.url("/not-object")),
    { message: tr("Plugin market index must be a JSON object") },
  );
  await assert.rejects(
    () => fetchMarketIndex(server.url("/null")),
    { message: tr("Plugin market index must be a JSON object") },
  );
  await assert.rejects(
    () => fetchMarketIndex(server.url("/missing-plugins")),
    { message: tr("Plugin market index is missing the plugins array") },
  );
  await assert.rejects(
    () => fetchMarketIndex(server.url("/not-found")),
    { message: tr("Plugin market returned HTTP {status}", { status: 404 }) },
  );

  const legacy = await fetchMarketIndex(server.url("/legacy-array"));
  assert.deepEqual(legacy.plugins, []);
  assert.deepEqual(legacy.warnings, []);
  assert.equal(legacy.version, 1);
  assert.equal(legacy.updatedAt, null);
});

test("plugin market fetch: normalizes entries, resolves relative URLs, and reports warnings", async (t) => {
  const requests = [];
  const server = await startServer(t, (req, res) => {
    requests.push({ method: req.method, accept: req.headers.accept, url: req.url });
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (pathname !== "/market/index.json") {
      res.writeHead(404);
      res.end("missing");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        version: 2,
        updatedAt: "2026-01-01T00:00:00.000Z",
        plugins: [
          {
            id: "test.good",
            name: "Good Plugin",
            version: "1.2.3",
            apiVersion: 1,
            category: "harness",
            platforms: ["desktop", "ios"],
            download: { url: "packages/good.tar.gz", sha256: "A".repeat(64), size: "12" },
          },
          {
            id: "test.bad-version",
            version: "latest",
            apiVersion: 1,
            download: { url: "x.tar.gz", sha256: "a".repeat(64) },
          },
          {
            id: "test.bad-url",
            version: "1.0.0",
            apiVersion: 1,
            download: { url: "ftp://example.test/x.tar.gz", sha256: "a".repeat(64) },
          },
          {
            id: "test.good",
            version: "2.0.0",
            apiVersion: 1,
            download: { url: "other.tar.gz", sha256: "a".repeat(64) },
          },
        ],
        revoked: [
          { id: "test.good", version: "1.2.3", sha256: "b".repeat(64) },
          { id: "bad", version: "1.0.0", sha256: "not-hex" },
          null,
        ],
      }),
    );
  });

  const index = await fetchMarketIndex(server.url("/market/index.json"));
  assert.equal(index.version, 2);
  assert.equal(index.updatedAt, "2026-01-01T00:00:00.000Z");
  assert.equal(index.plugins.length, 1);
  const plugin = index.plugins[0];
  assert.equal(plugin.id, "test.good");
  assert.equal(plugin.name, "Good Plugin");
  assert.equal(plugin.version, "1.2.3");
  assert.equal(plugin.apiVersion, 1);
  assert.equal(plugin.category, "harness");
  assert.deepEqual(plugin.platforms, ["desktop"]);
  assert.equal(plugin.download.url, server.url("/market/packages/good.tar.gz"));
  assert.equal(plugin.download.sha256, "a".repeat(64));
  assert.equal(plugin.download.size, 12);
  assert.deepEqual(index.revoked, [
    { id: "test.good", version: "1.2.3", sha256: "b".repeat(64) },
  ]);
  assert.equal(index.warnings.length, 4);
  assert.ok(
    index.warnings.includes(
      tr("Plugin {id} has invalid platforms that were ignored or truncated", { id: "test.good" }),
    ),
  );
  assert.ok(
    index.warnings.includes(
      tr("Duplicate plugin id {id} in plugin market index; later entries were ignored", {
        id: "test.good",
      }),
    ),
  );
  const invalidWarnings = index.warnings.filter((warning) =>
    warning.startsWith(tr("Ignoring invalid market entry: {error}", { error: "" })),
  );
  assert.equal(invalidWarnings.length, 2);
  assert.ok(invalidWarnings.some((warning) => warning.includes("test.bad-version")));
  assert.ok(invalidWarnings.some((warning) => warning.includes("test.bad-url")));
  assert.deepEqual(requests, [
    { method: "GET", accept: "application/json", url: "/market/index.json" },
  ]);
});

test("plugin market fetch: aborts a stalled index request", { timeout: 10000 }, async (t) => {
  const server = await startServer(t, (req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    // Intentionally never respond; the client timeout must reject.
  });
  await assert.rejects(
    () => fetchMarketIndex(server.url("/stalled"), { timeoutMs: 60 }),
    (error) => {
      assert.ok(
        error.message.startsWith(tr("Unable to connect to plugin market: {error}", { error: "" })),
        error.message,
      );
      return true;
    },
  );
});

test("plugin download: downloads a verified package and extracts it", async (t) => {
  const dir = tempDir(t);
  const manifest = {
    id: "test.pkg",
    name: "Test Package",
    version: "1.0.0",
    apiVersion: 1,
    main: "index.mjs",
  };
  const archiveBytes = tarGz([
    { name: "plugin.json", content: JSON.stringify(manifest, null, 2) },
    { name: "index.mjs", content: "export default function activate() {}\n" },
  ]);
  const sha256 = createHash("sha256").update(archiveBytes).digest("hex");
  const server = await startServer(t, (req, res) => {
    if (new URL(req.url || "/", "http://127.0.0.1").pathname !== "/pkg.tar.gz") {
      res.writeHead(404);
      res.end("missing");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    res.end(archiveBytes);
  });
  const archivePath = join(dir, "downloads", "nested", "pkg.tar.gz");
  const result = await downloadPluginPackage(
    {
      download: {
        url: server.url("/pkg.tar.gz"),
        sha256,
        size: archiveBytes.length,
      },
    },
    archivePath,
  );
  assert.deepEqual(result, { archivePath, sha256, bytes: archiveBytes.length });
  assert.deepEqual(readFileSync(archivePath), archiveBytes);
  assert.equal(existsSync(join(dir, "downloads", "nested", "pkg.tar.gz")), true);

  const extractDir = join(dir, "extract");
  assert.equal(extractPluginPackage(archivePath, extractDir), extractDir);
  assert.deepEqual(
    JSON.parse(readFileSync(join(extractDir, "plugin.json"), "utf8")),
    manifest,
  );
  assert.equal(
    readFileSync(join(extractDir, "index.mjs"), "utf8"),
    "export default function activate() {}\n",
  );
});

test("plugin download: rejects HTTP errors, SHA-256 mismatches, and size mismatches", async (t) => {
  const dir = tempDir(t);
  const bytes = Buffer.from("plugin-package-bytes");
  const actualSha = createHash("sha256").update(bytes).digest("hex");
  const server = await startServer(t, (req, res) => {
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (pathname === "/missing.tar.gz") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    if (pathname === "/bytes.tar.gz") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(bytes);
      return;
    }
    res.writeHead(500);
    res.end("unexpected");
  });

  const missingPath = join(dir, "missing.tar.gz");
  await assert.rejects(
    () =>
      downloadPluginPackage(
        {
          download: {
            url: server.url("/missing.tar.gz"),
            sha256: "a".repeat(64),
          },
        },
        missingPath,
      ),
    { message: tr("Failed to download plugin package: HTTP {status}", { status: 404 }) },
  );
  assert.equal(existsSync(missingPath), false);

  const badShaPath = join(dir, "bad-sha.tar.gz");
  await assert.rejects(
    () =>
      downloadPluginPackage(
        {
          download: {
            url: server.url("/bytes.tar.gz"),
            sha256: "0".repeat(64),
          },
        },
        badShaPath,
      ),
    { message: tr("Plugin package SHA-256 verification failed") },
  );
  assert.notEqual(actualSha, "0".repeat(64));
  assert.equal(existsSync(badShaPath), false);

  const wrongSizePath = join(dir, "wrong-size.tar.gz");
  await assert.rejects(
    () =>
      downloadPluginPackage(
        {
          download: {
            url: server.url("/bytes.tar.gz"),
            sha256: actualSha,
            size: bytes.length + 1,
          },
        },
        wrongSizePath,
      ),
    { message: tr("Plugin package size does not match the market index") },
  );
  assert.equal(existsSync(wrongSizePath), false);
});

test("plugin download: rejects network failures and oversized packages", async (t) => {
  const dir = tempDir(t);
  const entry = {
    download: {
      url: "https://example.test/pkg.tar.gz",
      sha256: "a".repeat(64),
    },
  };
  await assert.rejects(
    () => downloadPluginPackage(entry, join(dir, "no-fetch.tar.gz"), { fetchImpl: null }),
    { message: tr("Network requests are not supported in this environment") },
  );
  await assert.rejects(
    () =>
      downloadPluginPackage(entry, join(dir, "network.tar.gz"), {
        fetchImpl: async () => {
          throw new Error("download boom");
        },
      }),
    {
      message: tr("Failed to download plugin package: {error}", { error: "download boom" }),
    },
  );

  let bodyRead = false;
  const oversizedHeader = {
    ok: true,
    headers: {
      get: (name) =>
        String(name).toLowerCase() === "content-length"
          ? String(MAX_PACKAGE_BYTES + 1)
          : null,
    },
    arrayBuffer: async () => {
      bodyRead = true;
      return Buffer.alloc(0);
    },
  };
  const headerPath = join(dir, "oversized-header.tar.gz");
  await assert.rejects(
    () => downloadPluginPackage(entry, headerPath, { fetchImpl: async () => oversizedHeader }),
    { message: tr("Plugin package is too large") },
  );
  assert.equal(bodyRead, false, "the content-length limit is checked before reading the body");
  assert.equal(existsSync(headerPath), false);

  const oversizedBody = {
    ok: true,
    headers: { get: () => null },
    arrayBuffer: async () => Buffer.alloc(MAX_PACKAGE_BYTES + 1),
  };
  const bodyPath = join(dir, "oversized-body.tar.gz");
  await assert.rejects(
    () => downloadPluginPackage(entry, bodyPath, { fetchImpl: async () => oversizedBody }),
    { message: tr("Plugin package is too large") },
  );
  assert.equal(existsSync(bodyPath), false);
});

test("plugin package extraction: supports pax paths, GNU long names, prefixes, and directories", (t) => {
  const dir = tempDir(t);
  const paxPath = `pkg/pax/${"a".repeat(95)}/notes.txt`;
  const longPath = `pkg/gnu/${"b".repeat(95)}/long.txt`;
  assert.ok(paxPath.length > 100);
  assert.ok(longPath.length > 100);
  const archive = join(dir, "special.tar.gz");
  writeFileSync(
    archive,
    tarGz([
      {
        name: "plugin.json",
        content: JSON.stringify({
          id: "test.special",
          name: "Special Package",
          version: "1.0.0",
          apiVersion: 1,
        }),
      },
      tarEntry("pax-header", paxRecord("path", paxPath), { type: "x" }),
      tarEntry("placeholder-pax.txt", "pax content"),
      tarEntry("././@LongLink", `${longPath}\0`, { type: "L" }),
      tarEntry("placeholder-long.txt", "long content"),
      tarEntry("pkg/", "", { type: "5" }),
      tarEntry("pkg/dir-entry", "", { type: "5" }),
      { name: "old-name.txt", content: "prefixed content", prefix: "pkg/prefixed" },
    ]),
  );
  const extractDir = join(dir, "extract");
  assert.equal(extractPluginPackage(archive, extractDir), extractDir);
  assert.equal(readFileSync(join(extractDir, paxPath), "utf8"), "pax content");
  assert.equal(readFileSync(join(extractDir, longPath), "utf8"), "long content");
  assert.equal(
    readFileSync(join(extractDir, "pkg", "prefixed", "old-name.txt"), "utf8"),
    "prefixed content",
  );
  assert.equal(existsSync(join(extractDir, "placeholder-pax.txt")), false);
  assert.equal(existsSync(join(extractDir, "placeholder-long.txt")), false);
  assert.equal(statSync(join(extractDir, "pkg", "dir-entry")).isDirectory(), true);
});

test("plugin package extraction: rejects unsupported entry types and unsafe paths", (t) => {
  const dir = tempDir(t);
  const createArchive = (name, entries) => {
    const archive = join(dir, `${name}.tar.gz`);
    writeFileSync(archive, tarGz(entries));
    return { archive, extractDir: join(dir, `extract-${name}`) };
  };

  {
    const { archive, extractDir } = createArchive("symlink", [
      { name: "plugin.json", content: JSON.stringify({ id: "test.symlink" }) },
      tarEntry("pkg/link", "", { type: "2", linkName: "/etc/passwd" }),
    ]);
    assert.throws(
      () => extractPluginPackage(archive, extractDir),
      { message: tr("Plugin package contains an unsupported file type: {type}", { type: "2" }) },
    );
    assert.equal(existsSync(join(extractDir, "pkg", "link")), false);
  }

  const absoluteTarget = join(dir, "absolute-escape.txt");
  for (const [name, tarName] of [
    ["absolute", absoluteTarget],
    ["drive", "C:/escape.txt"],
  ]) {
    const { archive, extractDir } = createArchive(name, [tarEntry(tarName, "escaped")]);
    assert.throws(
      () => extractPluginPackage(archive, extractDir),
      { message: tr("Plugin package contains an absolute path") },
    );
  }
  assert.equal(existsSync(absoluteTarget), false);

  for (const [name, tarName] of [
    ["parent", "../escape.txt"],
    ["nested-parent", "pkg/../../escape.txt"],
    ["backslash", "..\\escape.txt"],
  ]) {
    const { archive, extractDir } = createArchive(name, [tarEntry(tarName, "escaped")]);
    assert.throws(
      () => extractPluginPackage(archive, extractDir),
      { message: tr("Plugin package contains an unsafe path") },
    );
    assert.equal(existsSync(join(dir, "escape.txt")), false);
    assert.equal(existsSync(join(extractDir, "escape.txt")), false);
  }

  {
    const { archive, extractDir } = createArchive("pax-traversal", [
      tarEntry("pax-header", paxRecord("path", "../pax-escape.txt"), { type: "x" }),
      tarEntry("placeholder.txt", "escaped"),
    ]);
    assert.throws(
      () => extractPluginPackage(archive, extractDir),
      { message: tr("Plugin package contains an unsafe path") },
    );
    assert.equal(existsSync(join(dir, "pax-escape.txt")), false);
  }
});

test(
  "plugin package extraction: rejects corrupt archives, oversized packages, and decompression bombs",
  { timeout: 20000 },
  (t) => {
    const dir = tempDir(t);

    const notGzip = join(dir, "not-gzip.tar.gz");
    writeFileSync(notGzip, "this is not gzip data");
    const notGzipDir = join(dir, "extract-not-gzip");
    assert.throws(
      () => extractPluginPackage(notGzip, notGzipDir),
      (error) => {
        assert.ok(
          error.message.startsWith(tr("Unable to extract plugin package: {error}", { error: "" })),
          error.message,
        );
        return true;
      },
    );
    assert.equal(existsSync(notGzipDir), false);

    const truncated = join(dir, "truncated.tar.gz");
    const header = tarHeader({ name: "plugin.json", size: 2048, type: "0" });
    writeFileSync(truncated, gzipSync(Buffer.concat([header, Buffer.from("short")])));
    assert.throws(
      () => extractPluginPackage(truncated, join(dir, "extract-truncated")),
      { message: tr("Plugin package format is corrupted") },
    );

    const oversized = join(dir, "oversized.tar.gz");
    writeFileSync(oversized, Buffer.alloc(MAX_PACKAGE_BYTES + 1));
    assert.throws(
      () => extractPluginPackage(oversized, join(dir, "extract-oversized")),
      { message: tr("Plugin package is too large") },
    );

    const bomb = join(dir, "bomb.tar.gz");
    writeFileSync(bomb, gzipSync(Buffer.alloc(MAX_UNPACKED_BYTES + 1)));
    const bombDir = join(dir, "extract-bomb");
    assert.throws(
      () => extractPluginPackage(bomb, bombDir),
      (error) => {
        assert.ok(
          error.message.startsWith(tr("Unable to extract plugin package: {error}", { error: "" })),
          error.message,
        );
        return true;
      },
    );
    assert.equal(existsSync(bombDir), false);

    const empty = join(dir, "empty.tar.gz");
    writeFileSync(empty, gzipSync(Buffer.alloc(1024)));
    assert.throws(
      () => extractPluginPackage(empty, join(dir, "extract-empty")),
      { message: tr("Plugin package does not contain plugin.json") },
    );
  },
);

test("plugin package root: locates the package root and rejects missing or ambiguous roots", (t) => {
  const dir = tempDir(t, "acp-remote-market-root-");
  const makeDir = (name) => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  };

  const rootDir = makeDir("root-ok");
  writeFileSync(join(rootDir, "plugin.json"), "{}");
  const nestedInsideRoot = join(rootDir, "nested");
  mkdirSync(nestedInsideRoot);
  writeFileSync(join(nestedInsideRoot, "plugin.json"), "{}");
  assert.equal(findPluginPackageRoot(rootDir), rootDir, "the root plugin.json wins");

  const nestedDir = makeDir("nested-ok");
  const onlySubdir = join(nestedDir, "pkg");
  mkdirSync(onlySubdir);
  writeFileSync(join(onlySubdir, "plugin.json"), "{}");
  const macosx = join(nestedDir, "__MACOSX");
  mkdirSync(macosx);
  writeFileSync(join(macosx, "plugin.json"), "{}");
  assert.equal(findPluginPackageRoot(nestedDir), onlySubdir);

  const missingDir = makeDir("missing");
  writeFileSync(join(missingDir, "README.md"), "no manifest");
  assert.throws(
    () => findPluginPackageRoot(missingDir),
    { message: tr("Plugin package does not contain plugin.json") },
  );

  const onlyMacosx = makeDir("only-macosx");
  mkdirSync(join(onlyMacosx, "__MACOSX"));
  writeFileSync(join(onlyMacosx, "__MACOSX", "plugin.json"), "{}");
  assert.throws(
    () => findPluginPackageRoot(onlyMacosx),
    { message: tr("Plugin package does not contain plugin.json") },
  );

  const ambiguous = makeDir("ambiguous");
  for (const name of ["a", "b"]) {
    mkdirSync(join(ambiguous, name));
    writeFileSync(join(ambiguous, name, "plugin.json"), "{}");
  }
  assert.throws(
    () => findPluginPackageRoot(ambiguous),
    {
      message: tr(
        "Plugin package root directory is ambiguous: multiple directories contain plugin.json",
      ),
    },
  );
});

test("plugin package extraction: resolves the package root and rejects missing or ambiguous roots", (t) => {
  const dir = tempDir(t, "acp-remote-market-extract-root-");
  const manifest = JSON.stringify({
    id: "test.root",
    name: "Root Package",
    version: "1.0.0",
    apiVersion: 1,
  });

  const rootArchive = join(dir, "root.tar.gz");
  writeFileSync(
    rootArchive,
    tarGz([
      { name: "plugin.json", content: manifest },
      { name: "sub/plugin.json", content: "{}" },
    ]),
  );
  const rootExtract = join(dir, "root");
  assert.equal(extractPluginPackage(rootArchive, rootExtract), rootExtract);

  const nestedArchive = join(dir, "nested.tar.gz");
  writeFileSync(
    nestedArchive,
    tarGz([
      { name: "pkg/", content: "" },
      { name: "pkg/plugin.json", content: manifest },
      { name: "pkg/index.mjs", content: "export default () => {};\n" },
    ]),
  );
  const nestedExtract = join(dir, "nested");
  const nestedRoot = extractPluginPackage(nestedArchive, nestedExtract);
  assert.equal(nestedRoot, join(nestedExtract, "pkg"));
  assert.equal(
    readFileSync(join(nestedRoot, "index.mjs"), "utf8"),
    "export default () => {};\n",
  );

  const macArchive = join(dir, "macosx.tar.gz");
  writeFileSync(
    macArchive,
    tarGz([
      { name: "pkg/plugin.json", content: manifest },
      { name: "__MACOSX/pkg/plugin.json", content: "{}" },
    ]),
  );
  const macExtract = join(dir, "macosx");
  assert.equal(extractPluginPackage(macArchive, macExtract), join(macExtract, "pkg"));

  const missingArchive = join(dir, "missing.tar.gz");
  writeFileSync(missingArchive, tarGz([{ name: "README.md", content: "no plugin" }]));
  const missingExtract = join(dir, "missing");
  assert.throws(
    () => extractPluginPackage(missingArchive, missingExtract),
    { message: tr("Plugin package does not contain plugin.json") },
  );
  assert.equal(readFileSync(join(missingExtract, "README.md"), "utf8"), "no plugin");

  const ambiguousArchive = join(dir, "ambiguous.tar.gz");
  writeFileSync(
    ambiguousArchive,
    tarGz([
      { name: "a/plugin.json", content: manifest },
      { name: "b/plugin.json", content: manifest },
    ]),
  );
  assert.throws(
    () => extractPluginPackage(ambiguousArchive, join(dir, "ambiguous")),
    {
      message: tr(
        "Plugin package root directory is ambiguous: multiple directories contain plugin.json",
      ),
    },
  );
});

test("plugin market URL: honors the environment override and falls back to the default", () => {
  assert.equal(marketIndexUrl({}), DEFAULT_PLUGIN_MARKET_URL);
  assert.equal(marketIndexUrl({ ACP_REMOTE_PLUGIN_MARKET_URL: "   " }), DEFAULT_PLUGIN_MARKET_URL);
  assert.equal(
    marketIndexUrl({ ACP_REMOTE_PLUGIN_MARKET_URL: " https://mirror.example.test/index.json " }),
    "https://mirror.example.test/index.json",
  );
});
