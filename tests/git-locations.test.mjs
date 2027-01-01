import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  getGitLocations,
  getGitStatus,
} from "../electron/lib/git.mjs";
import { hostGitLocationsRpc } from "../host/host.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  validateWorkspaceGitDiffPayload,
  validateWorkspaceGitLocationsPayload,
  validateWorkspaceGitLogPayload,
  validateWorkspaceGitPayload,
  validateWorkspaceGitShowPayload,
} from "../electron/lib/ipc-input.mjs";
import { startSshd, writeMockHarnessPlugin } from "./helpers.mjs";

const cleanupDir = (dir) =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
const waitExit = (child, timeoutMs = 3000) =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no" },
  });
}

async function initRepoAt(root, { branch = "main" } = {}) {
  await mkdir(root, { recursive: true });
  git(root, "init", "-q");
  git(root, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.quotepath", "false");
  return root;
}

async function initRepo(prefix = "acp-git-loc-", options = {}) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  await initRepoAt(root, options);
  return root;
}

async function commitFiles(root, files, message) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    if (path.includes("/")) await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", message);
  return git(root, "rev-parse", "HEAD").trim();
}

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function localConversation(id, root, extra = {}) {
  const now = new Date().toISOString();
  return {
    id,
    title: id,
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
    ...extra,
  };
}

function turnDiffSidecarFiles(stateDir) {
  const base = join(stateDir, "git-turn-diffs");
  if (!existsSync(base)) return [];
  return readdirSync(base, { recursive: true })
    .filter((name) => String(name).endsWith(".json"))
    .map((name) => join(base, String(name)));
}

test("git locations: single repo, subdirectory and linked worktree workspaces", async (t) => {
  const repo = await initRepo("acp-git-loc-single-");
  t.after(() => cleanupDir(repo));
  await commitFiles(repo, { "README.md": "# Demo\n" }, "initial");

  // A nested repository inside a single-repo workspace is not scanned.
  await initRepoAt(join(repo, "child-repo"));
  const repoReal = await realpath(repo);
  assert.deepEqual(await getGitLocations(repo), {
    locations: [
      {
        id: ".",
        name: basename(repoReal),
        relativePath: "",
        root: repoReal,
        kind: "repo",
        repoRoot: repoReal,
      },
    ],
    truncated: false,
  });

  const sub = join(repo, "packages", "app");
  await mkdir(sub, { recursive: true });
  const subReal = await realpath(sub);
  assert.deepEqual(await getGitLocations(sub), {
    locations: [
      {
        id: ".",
        name: basename(repoReal),
        relativePath: "",
        root: subReal,
        kind: "repo",
        repoRoot: repoReal,
      },
    ],
    truncated: false,
  });

  const parent = await mkdtemp(join(tmpdir(), "acp-git-loc-wt-"));
  t.after(() => cleanupDir(parent));
  const worktree = join(parent, "wt");
  git(repo, "worktree", "add", "-q", worktree);
  const worktreeReal = await realpath(worktree);
  assert.deepEqual(await getGitLocations(worktree), {
    locations: [
      {
        id: ".",
        name: "wt",
        relativePath: "",
        root: worktreeReal,
        kind: "worktree",
        mainRepoRoot: repoReal,
        repoRoot: worktreeReal,
      },
    ],
    truncated: false,
  });
});

test("git locations: parent workspace discovers sorted repos, worktrees and safe symlinks", async (t) => {
  const ws = await mkdtemp(join(tmpdir(), "acp-git-loc-multi-"));
  t.after(() => cleanupDir(ws));
  const repoA = join(ws, "acp-remote");
  const repoGrouped = join(ws, "group", "repo");
  await initRepoAt(repoA);
  await commitFiles(repoA, { "README.md": "# A\n" }, "a base");
  await initRepoAt(repoGrouped, { branch: "feature" });
  await commitFiles(repoGrouped, { "g.txt": "g\n" }, "g base");
  const worktree = join(ws, "group", "wt");
  git(repoA, "worktree", "add", "-q", worktree);

  // Nested repo inside a repo and ignored/hidden directories are not scanned.
  await initRepoAt(join(repoA, "nested-repo"));
  await initRepoAt(join(ws, "node_modules", "dep-repo"));
  await initRepoAt(join(ws, ".hidden", "hidden-repo"));
  await initRepoAt(join(ws, "dist", "built-repo"));

  const outside = await mkdtemp(join(tmpdir(), "acp-git-loc-outside-"));
  t.after(() => cleanupDir(outside));
  await initRepoAt(join(outside, "repo"));
  await symlink(outside, join(ws, "outside-link"));
  await symlink(ws, join(ws, "loop-link"));
  await symlink(repoA, join(ws, "alias-link"));

  const wsReal = await realpath(ws);
  const result = await getGitLocations(ws);
  assert.equal(result.truncated, false);
  assert.deepEqual(
    result.locations.map((location) => location.relativePath),
    ["acp-remote", "group/repo", "group/wt"],
  );
  for (const location of result.locations) {
    assert.equal(location.id, location.relativePath);
    assert.ok(location.root.startsWith(`${wsReal}${sep}`), "root stays inside the real workspace");
    assert.ok(await realpath(location.root).then((value) => value.startsWith(`${wsReal}${sep}`)));
  }
  assert.deepEqual(result.locations[0], {
    id: "acp-remote",
    name: "acp-remote",
    relativePath: "acp-remote",
    root: join(wsReal, "acp-remote"),
    kind: "repo",
    repoRoot: join(wsReal, "acp-remote"),
  });
  assert.equal(result.locations[1].id, "group/repo");
  assert.equal(result.locations[1].kind, "repo");
  assert.deepEqual(result.locations[2], {
    id: "group/wt",
    name: "wt",
    relativePath: "group/wt",
    root: join(wsReal, "group", "wt"),
    kind: "worktree",
    mainRepoRoot: join(wsReal, "acp-remote"),
    repoRoot: join(wsReal, "group", "wt"),
  });

  // The Host mirror returns identical discovery results.
  assert.deepEqual(await hostGitLocationsRpc({ root: ws }), result);
});

test("git locations: empty/non-repo/bare workspaces and error handling", async (t) => {
  const plain = await mkdtemp(join(tmpdir(), "acp-git-loc-plain-"));
  t.after(() => cleanupDir(plain));
  assert.deepEqual(await getGitLocations(plain), { locations: [], truncated: false });
  assert.deepEqual(await hostGitLocationsRpc({ root: plain }), {
    locations: [],
    truncated: false,
  });
  await initRepoAt(join(plain, "node_modules", "dep-repo"));
  assert.deepEqual(await getGitLocations(plain), { locations: [], truncated: false });

  const bare = await mkdtemp(join(tmpdir(), "acp-git-loc-bare-"));
  t.after(() => cleanupDir(bare));
  git(bare, "init", "-q", "--bare");
  assert.deepEqual(await getGitLocations(bare), { locations: [], truncated: false });
  assert.deepEqual(await hostGitLocationsRpc({ root: bare }), {
    locations: [],
    truncated: false,
  });
  await assert.rejects(() => getGitStatus(bare), /裸 Git 仓库/);

  await assert.rejects(() => getGitLocations(join(plain, "missing")), /文件或目录不存在/);
  await assert.rejects(
    () => hostGitLocationsRpc({ root: join(plain, "missing") }),
    /文件或目录不存在/,
  );
  const file = join(plain, "file.txt");
  await writeFile(file, "not a directory\n");
  await assert.rejects(() => getGitLocations(file), /路径不是目录/);
  await assert.rejects(() => getGitLocations(""), /工作区目录无效/);
  await assert.rejects(() => getGitLocations(123), /工作区目录无效/);

  if (process.platform !== "win32") {
    const previousPath = process.env.PATH;
    process.env.PATH = "";
    try {
      await assert.rejects(
        () => getGitLocations(plain),
        /未安装 Git 或 PATH 中找不到 git/,
      );
    } finally {
      process.env.PATH = previousPath;
    }
  }
});

test("git locations: bounded depth and location budgets set truncated", async (t) => {
  const ws = await mkdtemp(join(tmpdir(), "acp-git-loc-budget-"));
  t.after(() => cleanupDir(ws));
  await initRepoAt(join(ws, "shallow", "repo"));
  await initRepoAt(join(ws, "d1", "d2", "d3"));
  await initRepoAt(join(ws, "a", "b", "c", "repo"));
  const depthResult = await getGitLocations(ws);
  assert.equal(depthResult.truncated, true);
  assert.deepEqual(
    depthResult.locations.map((location) => location.id),
    ["d1/d2/d3", "shallow/repo"],
  );

  const many = await mkdtemp(join(tmpdir(), "acp-git-loc-many-"));
  t.after(() => cleanupDir(many));
  for (let index = 0; index < 33; index += 1) {
    await initRepoAt(join(many, `repo-${String(index).padStart(2, "0")}`));
  }
  const manyResult = await getGitLocations(many);
  const expectedIds = Array.from(
    { length: 32 },
    (_, index) => `repo-${String(index).padStart(2, "0")}`,
  );
  assert.equal(manyResult.truncated, true);
  assert.ok(manyResult.locations.length > 0 && manyResult.locations.length <= 32);
  assert.deepEqual(
    manyResult.locations.map((location) => location.id),
    expectedIds.slice(0, manyResult.locations.length),
  );
  if (process.platform !== "win32") {
    assert.equal(manyResult.locations.length, 32);
  }
});

test("git locations: Host JSON-RPC advertises capability and answers workspace.gitLocations", async (t) => {
  const ws = await mkdtemp(join(tmpdir(), "acp-git-loc-rpc-"));
  t.after(() => cleanupDir(ws));
  await initRepoAt(join(ws, "one"));
  await initRepoAt(join(ws, "two"));
  const expected = await getGitLocations(ws);

  const hostScript = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
  const child = spawn(process.execPath, [hostScript], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ACP_REMOTE_LOCALE: "zh-CN" },
  });
  const lines = createInterface({ input: child.stdout });
  t.after(async () => {
    try {
      lines.close();
    } catch {
      /* ignore */
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    await waitExit(child);
  });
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

  const hello = await request("hello", {});
  assert.equal(hello.capabilities.workspaceGitLocations, true);
  assert.deepEqual(await request("workspace.gitLocations", { root: ws }), expected);
  await assert.rejects(
    () => request("workspace.gitLocations", { root: join(ws, "missing") }),
    /文件或目录不存在/,
  );
});

test("git locations: controller location targeting, legacy default and location cache", async (t) => {
  const ws = await mkdtemp(join(tmpdir(), "acp-git-loc-controller-"));
  t.after(() => cleanupDir(ws));
  const repoA = join(ws, "repo-a");
  const repoB = join(ws, "repo-b");
  await initRepoAt(repoA, { branch: "main" });
  await commitFiles(repoA, { "a.txt": "one\n" }, "repo A base");
  const headA = git(repoA, "rev-parse", "HEAD").trim();
  await initRepoAt(repoB, { branch: "feature" });
  const headB = await commitFiles(repoB, { "b.txt": "one\n" }, "repo B base");
  await writeFile(join(repoA, "a.txt"), "one\ntwo\n");
  await writeFile(join(repoB, "b.txt"), "one\ntwo\n");

  const stateDir = await mkdtemp(join(tmpdir(), "acp-git-loc-controller-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(async () => {
    controller.dispose();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await cleanupDir(stateDir);
  });
  controller.state.conversations.push(
    localConversation("loc-parent", ws),
    localConversation("loc-single", repoA),
  );

  const locations = await controller.getWorkspaceGitLocations("loc-parent");
  assert.equal(locations.ok, true, locations.error);
  assert.equal(locations.truncated, false);
  assert.deepEqual(
    locations.locations.map((location) => location.id),
    ["repo-a", "repo-b"],
  );

  const statusA = await controller.getWorkspaceGitStatus("loc-parent", { locationId: "repo-a" });
  assert.equal(statusA.ok, true, statusA.error);
  assert.equal(statusA.status.branch, "main");
  assert.ok(statusA.status.changes.some((change) => change.path === "a.txt"));
  const statusB = await controller.getWorkspaceGitStatus("loc-parent", { locationId: "repo-b" });
  assert.equal(statusB.ok, true, statusB.error);
  assert.equal(statusB.status.branch, "feature");
  assert.ok(statusB.status.changes.some((change) => change.path === "b.txt"));
  assert.ok(!statusA.status.changes.some((change) => change.path === "b.txt"));
  assert.ok(!statusB.status.changes.some((change) => change.path === "a.txt"));

  // Omitting locationId keeps the legacy workspace-root behavior.
  const defaultParent = await controller.getWorkspaceGitStatus("loc-parent");
  assert.equal(defaultParent.ok, false);
  assert.match(defaultParent.error, /不是 Git 仓库/);
  const defaultSingle = await controller.getWorkspaceGitStatus("loc-single");
  assert.equal(defaultSingle.ok, true, defaultSingle.error);
  assert.equal(defaultSingle.status.branch, "main");

  // Cached status is scoped per effective location root and bypassed by fresh.
  await writeFile(join(repoA, "late.txt"), "late\n");
  const cachedA = await controller.getWorkspaceGitStatus("loc-parent", { locationId: "repo-a" });
  assert.equal(cachedA.status.changes.some((change) => change.path === "late.txt"), false);
  const freshA = await controller.getWorkspaceGitStatus("loc-parent", {
    locationId: "repo-a",
    fresh: true,
  });
  assert.equal(freshA.status.changes.some((change) => change.path === "late.txt"), true);
  const cachedB = await controller.getWorkspaceGitStatus("loc-parent", { locationId: "repo-b" });
  assert.ok(cachedB.status.changes.some((change) => change.path === "b.txt"));

  const logA = await controller.getWorkspaceGitLog("loc-parent", {
    locationId: "repo-a",
    skip: 0,
    limit: 10,
  });
  assert.equal(logA.ok, true, logA.error);
  assert.deepEqual(logA.commits.map((commit) => commit.subject), ["repo A base"]);
  const logB = await controller.getWorkspaceGitLog("loc-parent", {
    locationId: "repo-b",
    skip: 0,
    limit: 10,
  });
  assert.equal(logB.ok, true, logB.error);
  assert.deepEqual(logB.commits.map((commit) => commit.subject), ["repo B base"]);

  const refsA = await controller.getWorkspaceGitRefs("loc-parent", { locationId: "repo-a" });
  assert.equal(refsA.ok, true, refsA.error);
  assert.ok(refsA.refs.some((ref) => ref.name === "main"));
  assert.ok(!refsA.refs.some((ref) => ref.name === "feature"));
  const refsB = await controller.getWorkspaceGitRefs("loc-parent", { locationId: "repo-b" });
  assert.equal(refsB.ok, true, refsB.error);
  assert.ok(refsB.refs.some((ref) => ref.name === "feature"));
  assert.ok(!refsB.refs.some((ref) => ref.name === "main"));

  const commitB = await controller.getWorkspaceGitCommit("loc-parent", headB, {
    locationId: "repo-b",
  });
  assert.equal(commitB.ok, true, commitB.error);
  assert.equal(commitB.commit.subject, "repo B base");
  assert.deepEqual(commitB.commit.files, [{ path: "b.txt", status: "A" }]);
  const commitA = await controller.getWorkspaceGitCommit("loc-parent", headA, {
    locationId: "repo-a",
  });
  assert.equal(commitA.ok, true, commitA.error);
  assert.deepEqual(commitA.commit.files, [{ path: "a.txt", status: "A" }]);

  const diffA = await controller.getWorkspaceGitDiff(
    "loc-parent",
    { scope: "working", path: "a.txt" },
    { locationId: "repo-a" },
  );
  assert.equal(diffA.ok, true, diffA.error);
  assert.match(diffA.diff.text, /\+two/);
  const diffB = await controller.getWorkspaceGitDiff(
    "loc-parent",
    { scope: "working", path: "b.txt" },
    { locationId: "repo-b" },
  );
  assert.equal(diffB.ok, true, diffB.error);
  assert.match(diffB.diff.text, /\+two/);

  const unknown = await controller.getWorkspaceGitStatus("loc-parent", {
    locationId: "missing-repo",
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /未找到 Git 仓库位置/);
  const unknownDiff = await controller.getWorkspaceGitDiff(
    "loc-parent",
    { scope: "working", path: "a.txt" },
    { locationId: "../escape" },
  );
  assert.equal(unknownDiff.ok, false);
  assert.match(unknownDiff.error, /未找到 Git 仓库位置/);

  const sharedLocations = await controller.getWorkspaceGitLocations("peer:peer-1:conv-1");
  assert.equal(sharedLocations.ok, false);
  assert.match(sharedLocations.error, /共享工作区暂不支持 Git 视图/);

  // Location discovery is cached for the workspace root and refreshed by fresh.
  await initRepoAt(join(ws, "repo-c"));
  const cachedLocations = await controller.getWorkspaceGitLocations("loc-parent");
  assert.deepEqual(
    cachedLocations.locations.map((location) => location.id),
    ["repo-a", "repo-b"],
  );
  const freshLocations = await controller.getWorkspaceGitLocations("loc-parent", {
    fresh: true,
  });
  assert.deepEqual(
    freshLocations.locations.map((location) => location.id),
    ["repo-a", "repo-b", "repo-c"],
  );
  const afterFresh = await controller.getWorkspaceGitLocations("loc-parent");
  assert.deepEqual(
    afterFresh.locations.map((location) => location.id),
    ["repo-a", "repo-b", "repo-c"],
  );
});

test("git locations: controller accepts cross-platform absolute roots from a remote Host", async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-git-loc-win-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(async () => {
    controller.dispose();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await cleanupDir(stateDir);
  });
  const winRoot = "C:\\Users\\dev\\acp-remote-workspace";
  const repoRoot = `${winRoot}\\acp-remote`;
  const requests = [];
  const fakeAgent = {
    request: async (method, params) => {
      requests.push([method, params]);
      if (method === "workspace.gitLocations") {
        return {
          locations: [
            {
              id: "acp-remote",
              name: "acp-remote",
              relativePath: "acp-remote",
              root: repoRoot,
              kind: "repo",
              repoRoot,
            },
          ],
          truncated: false,
        };
      }
      if (method === "workspace.gitStatus") {
        return {
          branch: "main",
          detached: false,
          head: "1111111111111111111111111111111111111111",
          upstream: null,
          ahead: 0,
          behind: 0,
          dirty: false,
          shallow: false,
          changes: [],
        };
      }
      return {};
    },
  };
  const fakeRuntime = {
    status: "online",
    info: {
      capabilities: {
        workspaceGit: true,
        workspaceGitLocations: true,
      },
    },
    agent: fakeAgent,
  };
  const previousConnectionFor = controller.connectionFor.bind(controller);
  controller.connectionFor = () => fakeRuntime;
  controller.state.conversations.push(
    localConversation("loc-windows-host", "", {
      profileId: "win-profile",
      local: false,
      filesSide: "B",
      workspaceLocal: "",
      workspaceRemote: winRoot,
    }),
  );

  const locations = await controller.getWorkspaceGitLocations("loc-windows-host");
  assert.equal(locations.ok, true, locations.error);
  assert.deepEqual(
    locations.locations.map((location) => [location.id, location.root]),
    [["acp-remote", repoRoot]],
  );
  const status = await controller.getWorkspaceGitStatus("loc-windows-host", {
    locationId: "acp-remote",
  });
  assert.equal(status.ok, true, status.error);
  assert.equal(status.status.branch, "main");
  assert.deepEqual(
    requests.filter(([method]) => method === "workspace.gitStatus").map(([, params]) => params.root),
    [repoRoot],
  );
  controller.connectionFor = previousConnectionFor;
});

test(
  "git locations: remote B discovery, location targeting and old Host fallback",
  { timeout: 120000, skip: process.platform === "win32" },
  async (t) => {
    const sshd = await startSshd();
    t.after(() => sshd.stop());
    const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: false });
    t.after(() => cleanupDir(officialPluginsDir));
    const stateDir = await mkdtemp(join(tmpdir(), "acp-git-loc-remote-state-"));
    const controller = new Controller({
      statePath: join(stateDir, "state.json"),
      hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
      officialPluginsDir,
    });
    controller.load();
    t.after(async () => {
      controller.dispose();
      await new Promise((resolve) => setTimeout(resolve, 150));
      await cleanupDir(stateDir);
    });

    const connected = await controller.connectProfile({
      ...sshd.profile,
      name: "git locations server",
    });
    assert.equal(connected.ok, true, connected.error);
    const workspaceDir = join(sshd.home, "git-locations-workspace");
    await mkdir(workspaceDir, { recursive: true });
    const repoA = join(workspaceDir, "repo-a");
    const repoB = join(workspaceDir, "repo-b");
    await initRepoAt(repoA, { branch: "main" });
    await commitFiles(repoA, { "server-a.txt": "one\n" }, "remote A base");
    await initRepoAt(repoB, { branch: "feature" });
    const headB = await commitFiles(repoB, { "server-b.txt": "one\n" }, "remote B base");
    await writeFile(join(repoA, "server-a.txt"), "one\ntwo\n");
    await writeFile(join(repoB, "server-b.txt"), "one\ntwo\n");

    const created = await controller.createConversation({
      harnessId: "mock",
      filesSide: "B",
      envAllow: "B",
      remoteWorkspace: workspaceDir,
      title: "remote locations",
    });
    assert.equal(created.ok, true, created.error);

    const locations = await controller.getWorkspaceGitLocations(created.id);
    assert.equal(locations.ok, true, locations.error);
    assert.deepEqual(
      locations.locations.map((location) => location.id),
      ["repo-a", "repo-b"],
    );
    const statusB = await controller.getWorkspaceGitStatus(created.id, {
      locationId: "repo-b",
    });
    assert.equal(statusB.ok, true, statusB.error);
    assert.equal(statusB.status.branch, "feature");
    assert.ok(statusB.status.changes.some((change) => change.path === "server-b.txt"));
    const statusA = await controller.getWorkspaceGitStatus(created.id, {
      locationId: "repo-a",
    });
    assert.equal(statusA.ok, true, statusA.error);
    assert.equal(statusA.status.branch, "main");
    const logB = await controller.getWorkspaceGitLog(created.id, {
      locationId: "repo-b",
      skip: 0,
      limit: 10,
    });
    assert.equal(logB.ok, true, logB.error);
    assert.deepEqual(logB.commits.map((commit) => commit.subject), ["remote B base"]);
    const refsB = await controller.getWorkspaceGitRefs(created.id, { locationId: "repo-b" });
    assert.equal(refsB.ok, true, refsB.error);
    assert.ok(refsB.refs.some((ref) => ref.name === "feature"));
    const commitB = await controller.getWorkspaceGitCommit(created.id, headB, {
      locationId: "repo-b",
    });
    assert.equal(commitB.ok, true, commitB.error);
    assert.equal(commitB.commit.subject, "remote B base");
    const diffB = await controller.getWorkspaceGitDiff(
      created.id,
      { scope: "working", path: "server-b.txt" },
      { locationId: "repo-b" },
    );
    assert.equal(diffB.ok, true, diffB.error);
    assert.match(diffB.diff.text, /\+two/);
    const freshLocations = await controller.getWorkspaceGitLocations(created.id, {
      fresh: true,
    });
    assert.deepEqual(
      freshLocations.locations.map((location) => location.id),
      ["repo-a", "repo-b"],
    );

    // Old Hosts with workspaceGit but without workspaceGitLocations fall back
    // to a single workspace-root location named ".".
    const rt = controller.connectionFor(controller.state.activeProfileId);
    assert.equal(rt.info.capabilities.workspaceGitLocations, true);
    delete rt.info.capabilities.workspaceGitLocations;
    const fallback = await controller.getWorkspaceGitLocations(created.id, { fresh: true });
    assert.equal(fallback.ok, true, fallback.error);
    assert.equal(fallback.truncated, false);
    const remoteRoot = controller.findConversation(created.id).workspaceRemote;
    assert.deepEqual(fallback.locations, [
      {
        id: ".",
        name: basename(remoteRoot),
        relativePath: "",
        root: remoteRoot,
        kind: "repo",
      },
    ]);
    const single = await controller.createConversation({
      harnessId: "mock",
      filesSide: "B",
      envAllow: "B",
      remoteWorkspace: repoA,
      title: "remote old host single",
    });
    assert.equal(single.ok, true, single.error);
    const singleLocations = await controller.getWorkspaceGitLocations(single.id);
    assert.equal(singleLocations.ok, true, singleLocations.error);
    assert.equal(singleLocations.locations.length, 1);
    assert.equal(singleLocations.locations[0].id, ".");
    const singleStatus = await controller.getWorkspaceGitStatus(single.id, {
      locationId: ".",
    });
    assert.equal(singleStatus.ok, true, singleStatus.error);
    assert.equal(singleStatus.status.branch, "main");
    const singleDefault = await controller.getWorkspaceGitStatus(single.id);
    assert.equal(singleDefault.ok, true, singleDefault.error);
    assert.equal(singleDefault.status.branch, "main");
  },
);

test(
  "git locations: multi-repository turn changes persist v2 sidecars and clean up",
  { timeout: 120000 },
  async (t) => {
    const ws = await mkdtemp(join(tmpdir(), "acp-git-loc-turn-"));
    const repoA = join(ws, "repo-a");
    const repoB = join(ws, "repo-b");
    await initRepoAt(repoA);
    await commitFiles(repoA, { "a.txt": "one\n", "pre.txt": "pre\n" }, "A base");
    await initRepoAt(repoB);
    await commitFiles(
      repoB,
      { "b.txt": "one\n", "remove.txt": "gone\n" },
      "B base",
    );
    writeFileSync(join(repoA, "pre.txt"), "pre dirty before turn\n");

    const home = mkdtempSync(join(tmpdir(), "acp-git-loc-home-"));
    const previousHome = process.env.HOME;
    const previousUserProfile = process.env.USERPROFILE;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    const stateDir = await mkdtemp(join(tmpdir(), "acp-git-loc-turn-state-"));
    const officialPluginsDir = writeMockHarnessPlugin({
      scenario: "cancelable",
      extraArgs: ["--prompt-delay-ms", "200"],
    });
    const createController = () => {
      const controller = new Controller({
        statePath: join(stateDir, "state.json"),
        hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
        officialPluginsDir,
      });
      controller.load();
      return controller;
    };
    const controller = createController();
    let restarted = null;
    t.after(async () => {
      try {
        controller.dispose();
      } catch {
        /* ignore */
      }
      try {
        restarted?.dispose();
      } catch {
        /* ignore */
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      await cleanupDir(stateDir);
      await cleanupDir(ws);
      await cleanupDir(home);
      await cleanupDir(officialPluginsDir);
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousUserProfile;
    });

    assert.equal((await controller.connectProfile({ mode: "local" })).ok, true);
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: ws,
      title: "multi-repo turn changes",
    });
    assert.equal(created.ok, true, created.error);
    const sent = await controller.sendPrompt(created.id, "edit both repos");
    assert.equal(sent.ok, true, sent.error);
    writeFileSync(join(repoA, "a.txt"), "one\ntwo\n");
    writeFileSync(join(repoA, "new-a.txt"), "new a\n");
    writeFileSync(join(repoB, "b.txt"), "one\ntwo\n");
    rmSync(join(repoB, "remove.txt"));
    writeFileSync(join(repoB, "new-b.txt"), "new b\n");

    const conv = await waitFor(() => {
      const candidate = controller.findConversation(created.id);
      const assistant = candidate?.messages?.findLast((message) => message.role === "assistant");
      return candidate?.status === "idle" &&
        assistant?.turnStatus === "completed" &&
        assistant?.turnChanges
        ? candidate
        : null;
    });
    const assistant = conv.messages.findLast((message) => message.role === "assistant");
    assert.deepEqual(assistant.turnChanges, {
      turnId: sent.turnId,
      fileCount: 5,
      additions: 4,
      deletions: 1,
    });
    const diffResult = await controller.getWorkspaceGitTurnDiff(created.id, sent.turnId);
    assert.equal(diffResult.ok, true, diffResult.error);
    const diff = diffResult.diff;
    assert.equal(diff.fileCount, 5);
    assert.equal(diff.additions, 4);
    assert.equal(diff.deletions, 1);
    assert.equal(diff.filesTruncated, false);
    assert.equal(diff.patchTruncated, false);
    assert.deepEqual(
      diff.files.map((file) => file.path).sort(),
      ["a.txt", "b.txt", "new-a.txt", "new-b.txt", "remove.txt"],
    );
    assert.equal(diff.locations.length, 2);
    const [locationA, locationB] = diff.locations;
    assert.equal(locationA.locationId, "repo-a");
    assert.equal(locationA.name, "repo-a");
    assert.equal(locationA.relativePath, "repo-a");
    assert.equal(locationA.kind, "repo");
    assert.deepEqual(
      locationA.files.map((file) => [file.path, file.status]).sort(),
      [
        ["a.txt", "M"],
        ["new-a.txt", "A"],
      ],
    );
    assert.equal(locationA.fileCount, 2);
    assert.equal(locationA.additions, 2);
    assert.equal(locationA.deletions, 0);
    assert.match(locationA.patch, /\+two/);
    assert.match(locationA.patch, /\+new a/);
    assert.doesNotMatch(locationA.patch, /pre dirty before turn/);

    assert.equal(locationB.locationId, "repo-b");
    assert.equal(locationB.name, "repo-b");
    assert.equal(locationB.relativePath, "repo-b");
    assert.equal(locationB.kind, "repo");
    assert.deepEqual(
      locationB.files.map((file) => [file.path, file.status]).sort(),
      [
        ["b.txt", "M"],
        ["new-b.txt", "A"],
        ["remove.txt", "D"],
      ],
    );
    assert.equal(locationB.fileCount, 3);
    assert.equal(locationB.additions, 2);
    assert.equal(locationB.deletions, 1);
    assert.match(locationB.patch, /\+two/);
    assert.match(locationB.patch, /\+new b/);
    assert.match(locationB.patch, /-gone/);
    assert.equal(diff.patch, `${locationA.patch}${locationB.patch}`);

    const sidecars = turnDiffSidecarFiles(stateDir);
    assert.equal(sidecars.length, 1);
    const sidecar = JSON.parse(readFileSync(sidecars[0], "utf8"));
    assert.equal(sidecar.version, 2);
    assert.equal(sidecar.conversationId, created.id);
    assert.equal(sidecar.turnId, sent.turnId);
    assert.equal(sidecar.diff.locations.length, 2);

    // A later turn that only changes one repository still records a v2
    // locations array containing just the changed location.
    const second = await controller.sendPrompt(created.id, "only repo a");
    assert.equal(second.ok, true, second.error);
    writeFileSync(join(repoA, "a.txt"), "one\ntwo\nthree\n");
    await waitFor(() => {
      const candidate = controller.findConversation(created.id);
      const last = candidate?.messages?.findLast((message) => message.role === "assistant");
      return candidate?.status === "idle" &&
        last?.turnStatus === "completed" &&
        last?.turnChanges?.turnId === second.turnId
        ? candidate
        : null;
    });
    const secondAssistant = controller
      .findConversation(created.id)
      .messages.findLast((message) => message.role === "assistant");
    assert.deepEqual(secondAssistant.turnChanges, {
      turnId: second.turnId,
      fileCount: 1,
      additions: 1,
      deletions: 0,
    });
    const secondDiff = await controller.getWorkspaceGitTurnDiff(created.id, second.turnId);
    assert.equal(secondDiff.ok, true, secondDiff.error);
    assert.equal(secondDiff.diff.locations.length, 1);
    assert.equal(secondDiff.diff.locations[0].locationId, "repo-a");
    assert.equal(secondDiff.diff.fileCount, 1);
    assert.equal(secondDiff.diff.additions, 1);
    assert.equal(secondDiff.diff.deletions, 0);

    // Legacy v1 sidecars (no locations) and malformed locations fall back safely.
    const dirHash = createHash("sha256").update(`conversation:${created.id}`).digest("hex");
    const sidecarDir = join(stateDir, "git-turn-diffs", dirHash);
    mkdirSync(sidecarDir, { recursive: true });
    const legacyTurnId = "legacy-turn-1";
    const legacyDiff = {
      turnId: legacyTurnId,
      files: [{ path: "old.txt", status: "M" }],
      fileCount: 1,
      filesTruncated: false,
      additions: 2,
      deletions: 1,
      patch: "diff --git a/old.txt b/old.txt\n",
      patchTruncated: false,
    };
    writeFileSync(
      join(
        sidecarDir,
        `${createHash("sha256").update(legacyTurnId).digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        conversationId: created.id,
        turnId: legacyTurnId,
        diff: legacyDiff,
      }),
    );
    const badTurnId = "bad-locations-turn";
    writeFileSync(
      join(sidecarDir, `${createHash("sha256").update(badTurnId).digest("hex")}.json`),
      JSON.stringify({
        version: 2,
        conversationId: created.id,
        turnId: badTurnId,
        diff: { ...legacyDiff, turnId: badTurnId, locations: [{ locationId: "repo-a" }] },
      }),
    );
    const invalidTurnId = "invalid-turn";
    writeFileSync(
      join(sidecarDir, `${createHash("sha256").update(invalidTurnId).digest("hex")}.json`),
      JSON.stringify({
        version: 1,
        conversationId: created.id,
        turnId: invalidTurnId,
        diff: { turnId: invalidTurnId, files: [] },
      }),
    );

    // Sidecars survive a restart and retain per-location detail.
    controller.dispose();
    restarted = createController();
    const reloadedConv = restarted.findConversation(created.id);
    const restartedAssistant = reloadedConv.messages.findLast(
      (message) => message.role === "assistant" && message.turnChanges?.turnId === sent.turnId,
    );
    assert.equal(restartedAssistant.turnChanges.fileCount, 5);
    const reloaded = await restarted.getWorkspaceGitTurnDiff(created.id, sent.turnId);
    assert.equal(reloaded.ok, true, reloaded.error);
    assert.equal(reloaded.diff.locations.length, 2);
    assert.equal(reloaded.diff.locations[1].locationId, "repo-b");
    const reloadedSecond = await restarted.getWorkspaceGitTurnDiff(created.id, second.turnId);
    assert.equal(reloadedSecond.ok, true, reloadedSecond.error);
    assert.equal(reloadedSecond.diff.locations.length, 1);
    const legacy = await restarted.getWorkspaceGitTurnDiff(created.id, legacyTurnId);
    assert.equal(legacy.ok, true, legacy.error);
    assert.equal("locations" in legacy.diff, false);
    assert.deepEqual(legacy.diff.files, legacyDiff.files);
    assert.equal(legacy.diff.patch, legacyDiff.patch);
    const bad = await restarted.getWorkspaceGitTurnDiff(created.id, badTurnId);
    assert.equal(bad.ok, true, bad.error);
    assert.equal("locations" in bad.diff, false);
    const invalid = await restarted.getWorkspaceGitTurnDiff(created.id, invalidTurnId);
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /本轮改动记录已不可用/);

    assert.equal((await restarted.deleteConversation(created.id)).ok, true);
    assert.equal(turnDiffSidecarFiles(stateDir).length, 0);
  },
);

test("git locations: IPC validators and preload/main wiring", () => {
  assert.deepEqual(validateWorkspaceGitLocationsPayload({ conversationId: "c1" }), {
    conversationId: "c1",
  });
  assert.deepEqual(
    validateWorkspaceGitLocationsPayload({ conversationId: "c1", fresh: true }),
    { conversationId: "c1", fresh: true },
  );
  assert.throws(
    () => validateWorkspaceGitLocationsPayload({ conversationId: "c1", fresh: "yes" }),
    /Git 缓存标记/,
  );

  assert.deepEqual(
    validateWorkspaceGitPayload({ conversationId: "c1", locationId: "." }),
    { conversationId: "c1", locationId: "." },
  );
  assert.deepEqual(
    validateWorkspaceGitPayload({ conversationId: "c1", locationId: "group/repo" }),
    { conversationId: "c1", locationId: "group/repo" },
  );
  assert.deepEqual(
    validateWorkspaceGitPayload({ conversationId: "c1", locationId: "a/b/c", fresh: true }),
    { conversationId: "c1", locationId: "a/b/c", fresh: true },
  );
  for (const locationId of [
    "",
    "../escape",
    "a/../b",
    "a//b",
    "a/./b",
    "a/b/c/d",
    "/absolute",
    "C:\\drive",
    "a\\b",
    "a\nb",
    "a\0b",
    "x".repeat(1025),
    123,
  ]) {
    assert.throws(
      () => validateWorkspaceGitPayload({ conversationId: "c1", locationId }),
      /Git 位置/,
      `locationId ${JSON.stringify(locationId)} is rejected`,
    );
  }

  assert.deepEqual(
    validateWorkspaceGitLogPayload({
      conversationId: "c1",
      skip: 10,
      limit: 20,
      ref: "refs/heads/main",
      locationId: "repo-a",
      fresh: true,
    }),
    {
      conversationId: "c1",
      skip: 10,
      limit: 20,
      ref: "refs/heads/main",
      locationId: "repo-a",
      fresh: true,
    },
  );
  assert.throws(
    () =>
      validateWorkspaceGitLogPayload({
        conversationId: "c1",
        locationId: "../escape",
      }),
    /Git 位置/,
  );
  assert.deepEqual(
    validateWorkspaceGitShowPayload({
      conversationId: "c1",
      hash: "ABCDEF1234567",
      locationId: "repo-a",
    }),
    { conversationId: "c1", hash: "abcdef1234567", locationId: "repo-a" },
  );
  assert.deepEqual(
    validateWorkspaceGitDiffPayload({
      conversationId: "c1",
      scope: "working",
      path: "src/a.ts",
      locationId: "group/repo",
    }),
    {
      conversationId: "c1",
      scope: "working",
      path: "src/a.ts",
      locationId: "group/repo",
    },
  );

  const preload = readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8");
  assert.match(preload, /getWorkspaceGitLocations/);
  assert.match(preload, /"workspace:gitLocations"/);
  assert.match(preload, /getWorkspaceGitCommit:\s*\(conversationId, hash, options = \{\}\)/);
  assert.match(preload, /getWorkspaceGitDiff:\s*\(conversationId, request, options = \{\}\)/);
  const mainSource = readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
  assert.match(mainSource, /handle\("workspace:gitLocations"/);
});
