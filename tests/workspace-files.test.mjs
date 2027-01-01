import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  listWorkspaceDirectory,
  readWorkspaceEntry,
  resolveWorkspaceFilePath,
} from "../electron/lib/workspace-files.mjs";
import { listHostWorkspace, readHostWorkspace } from "../host/host.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { workspaceIdForKey, workspaceKeyForConversation } from "../electron/lib/peer/peer-controller.mjs";
import { startSshd, writeMockHarnessPlugin } from "./helpers.mjs";

async function makeWorkspace() {
  const root = await mkdtemp(join(tmpdir(), "acp-workspace-files-"));
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "docs"), { recursive: true });
  await writeFile(join(root, "README.md"), "# Demo\n");
  await writeFile(join(root, "src", "main.ts"), "export const answer = 42;\n");
  await writeFile(join(root, "docs", "blank.pdf"), "%PDF-1.4\n");
  await writeFile(
    join(root, "docs", "pixel.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  await writeFile(join(root, "blob.bin"), Buffer.from([0, 1, 2, 3]));
  return root;
}

test("workspace files: lists directories first and lazily lists subdirectories", async (t) => {
  const root = await makeWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));

  const listing = await listWorkspaceDirectory(root, "");
  assert.equal(listing.path, "");
  assert.deepEqual(
    listing.entries.map((entry) => [entry.name, entry.path, entry.type]),
    [
      ["docs", "docs", "directory"],
      ["src", "src", "directory"],
      ["blob.bin", "blob.bin", "file"],
      ["README.md", "README.md", "file"],
    ],
  );

  const nested = await listWorkspaceDirectory(root, "src");
  assert.deepEqual(nested, {
    path: "src",
    entries: [{ name: "main.ts", path: "src/main.ts", type: "file" }],
  });
});

test("workspace files: hides .git entries from file tree listings but keeps other dotfiles", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "acp-workspace-files-git-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".git", "objects"), { recursive: true });
  await writeFile(join(root, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
  await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
  await writeFile(join(root, ".gitignore"), "dist\n");
  await writeFile(join(root, ".gitattributes"), "* text=auto\n");
  await mkdir(join(root, ".github"), { recursive: true });
  await writeFile(join(root, ".github", "workflow.yml"), "name: ci\n");
  await mkdir(join(root, "src", ".git"), { recursive: true });
  await writeFile(join(root, "src", ".git", "HEAD"), "ref: refs/heads/nested\n");
  await writeFile(join(root, "src", "main.ts"), "export const answer = 42;\n");

  const listing = await listWorkspaceDirectory(root, "");
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    [".github", "src", ".gitattributes", ".gitignore"],
  );
  assert.equal(listing.entries.some((entry) => entry.name === ".git"), false);

  const nested = await listWorkspaceDirectory(root, "src");
  assert.deepEqual(nested.entries.map((entry) => entry.name), ["main.ts"]);

  const hostListing = await listHostWorkspace({ root, path: "" });
  assert.equal(hostListing.entries.some((entry) => entry.name === ".git"), false);
  assert.ok(hostListing.entries.some((entry) => entry.name === ".gitignore" && entry.type === "file"));
  assert.ok(hostListing.entries.some((entry) => entry.name === ".github" && entry.type === "directory"));
  const hostNested = await listHostWorkspace({ root, path: "src" });
  assert.deepEqual(hostNested.entries.map((entry) => entry.name), ["main.ts"]);

  // Hiding is limited to tree listings: reading by explicit path still works.
  const config = await readWorkspaceEntry(root, ".git/config");
  assert.equal(config.kind, "text");
  assert.match(config.text, /repositoryformatversion/);
  const hostConfig = await readHostWorkspace({ root, path: ".git/config" });
  assert.equal(hostConfig.kind, "text");
  assert.match(hostConfig.text, /repositoryformatversion/);
});

test("workspace files: previews text, PDF bytes and binary metadata", async (t) => {
  const root = await makeWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));

  const text = await readWorkspaceEntry(root, "src/main.ts");
  assert.equal(text.kind, "text");
  assert.equal(text.name, "main.ts");
  assert.equal(text.path, "src/main.ts");
  assert.equal(text.text, "export const answer = 42;\n");

  const pdf = await readWorkspaceEntry(root, "docs/blank.pdf");
  assert.equal(pdf.kind, "pdf");
  assert.equal(pdf.mimeType, "application/pdf");
  assert.equal(Buffer.from(pdf.base64, "base64").toString("utf8"), "%PDF-1.4\n");

  const image = await readWorkspaceEntry(root, "docs/pixel.png");
  assert.equal(image.kind, "image");
  assert.equal(image.mimeType, "image/png");
  assert.equal(
    Buffer.from(image.base64, "base64").toString("base64"),
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  );

  const binary = await readWorkspaceEntry(root, "blob.bin");
  assert.equal(binary.kind, "binary");
  assert.equal(binary.size, 4);
  assert.equal("base64" in binary, false);
});

test("workspace files: rejects traversal, absolute escapes and symlink escapes", async (t) => {
  const root = await makeWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "acp-workspace-outside-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.txt"), "outside");
  await symlink(join(outside, "secret.txt"), join(root, "escape.txt"));
  await symlink(outside, join(root, "escape-dir"));

  await assert.rejects(() => listWorkspaceDirectory(root, ".."), /超出工作区范围/);
  await assert.rejects(() => readWorkspaceEntry(root, "../secret.txt"), /超出工作区范围/);
  await assert.rejects(() => readWorkspaceEntry(root, join(outside, "secret.txt")), /超出工作区范围/);
  await assert.rejects(() => readWorkspaceEntry(root, "escape.txt"), /符号链接/);
  await assert.rejects(() => listWorkspaceDirectory(root, "escape-dir"), /符号链接/);
  await assert.rejects(() => readWorkspaceEntry(root, "src"), /目录/);
  await assert.rejects(() => readWorkspaceEntry(root, ""), /缺少文件路径/);
  await assert.rejects(() => listWorkspaceDirectory(root, "missing"), /不存在/);
  const resolved = await resolveWorkspaceFilePath(root, "README.md");
  assert.ok(resolved.endsWith(sep + "README.md"));
  await assert.rejects(() => resolveWorkspaceFilePath(root, "escape.txt"), /符号链接/);
  await assert.rejects(() => resolveWorkspaceFilePath(root, "../secret.txt"), /超出工作区范围/);
  await assert.rejects(() => resolveWorkspaceFilePath(root, "src"), /不是文件/);
});

test("host workspace preview: lists, reads and blocks escapes", async (t) => {
  const root = await makeWorkspace();
  const outside = await mkdtemp(join(tmpdir(), "acp-host-workspace-outside-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, "secret.txt"), "outside");
  await symlink(join(outside, "secret.txt"), join(root, "escape.txt"));

  const listing = await listHostWorkspace({ root, path: "" });
  assert.equal(listing.path, "");
  assert.ok(listing.entries.some((entry) => entry.name === "src" && entry.type === "directory"));

  const text = await readHostWorkspace({ root, path: "src/main.ts" });
  assert.equal(text.kind, "text");
  assert.equal(text.text, "export const answer = 42;\n");

  const pdf = await readHostWorkspace({ root, path: "docs/blank.pdf" });
  assert.equal(pdf.kind, "pdf");
  assert.equal(Buffer.from(pdf.base64, "base64").toString("utf8"), "%PDF-1.4\n");

  const image = await readHostWorkspace({ root, path: "docs/pixel.png" });
  assert.equal(image.kind, "image");
  assert.equal(image.mimeType, "image/png");
  assert.ok(image.base64.length > 0);

  const binary = await readHostWorkspace({ root, path: "blob.bin" });
  assert.equal(binary.kind, "binary");

  await assert.rejects(() => listHostWorkspace({ root, path: ".." }), /超出工作区范围/);
  await assert.rejects(() => readHostWorkspace({ root, path: "../secret.txt" }), /超出工作区范围/);
  await assert.rejects(
    () => readHostWorkspace({ root, path: join(outside, "secret.txt") }),
    /超出工作区范围/,
  );
  await assert.rejects(() => readHostWorkspace({ root, path: "escape.txt" }), /符号链接/);
  await assert.rejects(() => readHostWorkspace({ root, path: "src" }), /目录/);
});

test("controller workspace preview: reads local files and explains offline remote workspaces", async (t) => {
  const root = await makeWorkspace();
  const stateDir = await mkdtemp(join(tmpdir(), "acp-workspace-controller-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(() => controller.dispose());

  const now = new Date().toISOString();
  controller.state.conversations.push({
    id: "ws-local",
    title: "local",
    createdAt: now,
    updatedAt: now,
    profileId: "localhost",
    hostName: "local",
    local: true,
    harnessId: "dsh",
    harnessKind: "dsh",
    harnessLabel: "DSH",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: root,
    workspaceRemote: root,
    nativeSessionId: null,
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    messages: [],
  });
  controller.state.conversations.push({
    id: "ws-remote",
    title: "remote",
    createdAt: now,
    updatedAt: now,
    profileId: "missing-profile",
    hostName: "devbox",
    harnessId: "dsh",
    harnessKind: "dsh",
    harnessLabel: "DSH",
    filesSide: "B",
    envAllow: "B",
    workspaceLocal: "",
    workspaceRemote: "/remote/workspace",
    nativeSessionId: null,
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    messages: [],
  });

  const listing = await controller.listWorkspaceFiles("ws-local", "");
  assert.equal(listing.ok, true);
  assert.ok(listing.entries.some((entry) => entry.name === "src"));
  const file = await controller.readWorkspaceFile("ws-local", "README.md");
  assert.equal(file.ok, true);
  assert.equal(file.file.kind, "text");
  assert.equal(file.file.text, "# Demo\n");
  const escaped = await controller.readWorkspaceFile("ws-local", "../secret.txt");
  assert.equal(escaped.ok, false);
  assert.match(escaped.error, /超出工作区范围/);

  const offlineList = await controller.listWorkspaceFiles("ws-remote", "");
  assert.equal(offlineList.ok, false);
  assert.match(offlineList.error, /服务器当前未连接/);
  const offlineRead = await controller.readWorkspaceFile("ws-remote", "README.md");
  assert.equal(offlineRead.ok, false);
  assert.match(offlineRead.error, /服务器当前未连接/);

  const revealed = await controller.resolveWorkspaceFileForReveal("ws-local", "README.md");
  assert.equal(revealed.ok, true);
  assert.ok(revealed.path.endsWith(sep + "README.md"));
  const revealedEscape = await controller.resolveWorkspaceFileForReveal("ws-local", "../secret.txt");
  assert.equal(revealedEscape.ok, false);
  assert.match(revealedEscape.error, /超出工作区范围/);
  const revealedRemote = await controller.resolveWorkspaceFileForReveal("ws-remote", "README.md");
  assert.equal(revealedRemote.ok, false);
  assert.match(revealedRemote.error, /服务器当前未连接/);
});

test("host process answers workspace.list and workspace.read requests", async (t) => {
  const root = await makeWorkspace();
  t.after(() => rm(root, { recursive: true, force: true }));
  const hostScript = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
  const child = spawn(process.execPath, [hostScript], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const lines = createInterface({ input: child.stdout });
  let nextId = 0;
  const pending = new Map();
  lines.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.error) entry.reject(new Error(msg.error.message));
    else entry.resolve(msg.result);
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });

  const listing = await request("workspace.list", { root, path: "" });
  assert.ok(listing.entries.some((entry) => entry.name === "src" && entry.type === "directory"));
  const file = await request("workspace.read", { root, path: "README.md" });
  assert.equal(file.kind, "text");
  assert.equal(file.text, "# Demo\n");
  await assert.rejects(() => request("workspace.read", { root, path: "../x" }), /超出工作区范围/);
});

test("peer workspace methods gate on share mode and use workspace ids", async (t) => {
  const root = await makeWorkspace();
  const stateDir = await mkdtemp(join(tmpdir(), "acp-peer-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(() => controller.dispose());
  const now = new Date().toISOString();
  const conv = {
    id: "peer-ws",
    title: "shared",
    createdAt: now,
    updatedAt: now,
    profileId: "localhost",
    hostName: "local",
    local: true,
    harnessId: "dsh",
    harnessKind: "dsh",
    harnessLabel: "DSH",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: root,
    workspaceRemote: root,
    nativeSessionId: null,
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    messages: [],
  };
  controller.state.conversations.push(conv);
  const workspaceId = workspaceIdForKey(workspaceKeyForConversation(conv));

  controller.peerStore.settings.shareMode = "off";
  await assert.rejects(
    () => controller.peerWorkspaceList({ workspaceId, path: "" }),
    (error) => error.code === "EPERM",
  );

  controller.peerStore.settings.shareMode = "read";
  const listing = await controller.peerWorkspaceList({ workspaceId, path: "" });
  assert.ok(listing.entries.some((entry) => entry.name === "README.md"));
  const read = await controller.peerWorkspaceRead({ workspaceId, path: "README.md" });
  assert.equal(read.file.kind, "text");
  assert.equal(read.file.text, "# Demo\n");
  await assert.rejects(
    () => controller.peerWorkspaceRead({ workspaceId, path: "../secret.txt" }),
    (error) => error.code === "EIO" && /超出工作区范围/.test(error.message),
  );
});

test(
  "controller previews server-side workspace files through the host",
  { timeout: 120000, skip: process.platform === "win32" },
  async (t) => {
    const sshd = await startSshd();
    t.after(() => sshd.stop());
    const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
    const stateDir = await mkdtemp(join(tmpdir(), "acp-remote-preview-state-"));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    const controller = new Controller({
      statePath: join(stateDir, "state.json"),
      hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
      officialPluginsDir,
    });
    controller.load();
    t.after(() => controller.dispose());

    const connected = await controller.connectProfile({ ...sshd.profile, name: "preview server" });
    assert.equal(connected.ok, true, connected.error);
    const workspaceDir = join(sshd.home, "preview-workspace");
    await mkdir(workspaceDir, { recursive: true });
    await writeFile(join(workspaceDir, "server.txt"), "from server\n");
    await mkdir(join(workspaceDir, "docs"), { recursive: true });
    await writeFile(join(workspaceDir, "docs", "guide.md"), "# Server guide\n");
    const created = await controller.createConversation({
      harnessId: "mock",
      filesSide: "B",
      envAllow: "B",
      remoteWorkspace: workspaceDir,
      title: "remote preview",
    });
    assert.equal(created.ok, true, created.error);

    const listing = await controller.listWorkspaceFiles(created.id, "");
    assert.equal(listing.ok, true, listing.error);
    assert.ok(listing.entries.some((entry) => entry.name === "server.txt"));
    assert.ok(listing.entries.some((entry) => entry.name === "docs" && entry.type === "directory"));
    const nested = await controller.listWorkspaceFiles(created.id, "docs");
    assert.equal(nested.ok, true, nested.error);
    assert.ok(nested.entries.some((entry) => entry.name === "guide.md"));

    const file = await controller.readWorkspaceFile(created.id, "docs/guide.md");
    assert.equal(file.ok, true, file.error);
    assert.equal(file.file.kind, "text");
    assert.equal(file.file.text, "# Server guide\n");
    const escaped = await controller.readWorkspaceFile(created.id, "../outside.txt");
    assert.equal(escaped.ok, false);
    assert.match(escaped.error, /超出工作区范围/);
  },
);
