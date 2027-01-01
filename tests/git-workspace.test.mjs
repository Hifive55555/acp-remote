import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  getGitCommit,
  getGitDiff,
  getGitLog,
  getGitStatus,
} from "../electron/lib/git.mjs";
import {
  hostGitCommitRpc,
  hostGitDiffRpc,
  hostGitLogRpc,
  hostGitStatusRpc,
} from "../host/host.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  validateWorkspaceGitDiffPayload,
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

async function initRepo(prefix = "acp-git-workspace-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  git(root, "init", "-q");
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "config", "user.name", "Test User");
  git(root, "config", "user.email", "test@example.com");
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.quotepath", "false");
  return root;
}

async function commitFiles(root, files, message, body) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    if (path.includes("/")) await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  git(root, "add", "-A");
  const args = ["commit", "-q", "-m", message];
  if (body) args.push("-m", body);
  git(root, ...args);
  return git(root, "rev-parse", "HEAD").trim();
}

async function makeMergeRepo() {
  const root = await initRepo("acp-git-merge-");
  await writeFile(join(root, "base.txt"), "base\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "initial commit", "-m", "root body line");
  const base = git(root, "rev-parse", "HEAD").trim();
  git(root, "tag", "v1");
  git(root, "checkout", "-q", "-b", "feature");
  await writeFile(join(root, "feat.txt"), "feature line\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "feature commit");
  const feature = git(root, "rev-parse", "HEAD").trim();
  git(root, "checkout", "-q", "main");
  await writeFile(join(root, "main.txt"), "main line\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main commit");
  const mainCommit = git(root, "rev-parse", "HEAD").trim();
  git(root, "merge", "--no-ff", "-q", "-m", "merge feature", "-m", "body line 1\nbody line 2", "feature");
  const merge = git(root, "rev-parse", "HEAD").trim();
  return { root, base, feature, mainCommit, merge };
}

test("git workspace: status reports branch tracking, staged, unstaged, rename, untracked and conflicts", async (t) => {
  const root = await initRepo();
  t.after(() => cleanupDir(root));
  await writeFile(join(root, "staged.txt"), "base\n");
  await writeFile(join(root, "unstaged.txt"), "base\n");
  await writeFile(join(root, "old.txt"), "rename me\n");
  await writeFile(join(root, "conflict.txt"), "base\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "remote", "add", "origin", "https://example.com/repo.git");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "config", "branch.main.remote", "origin");
  git(root, "config", "branch.main.merge", "refs/heads/main");

  git(root, "checkout", "-q", "-b", "side");
  await writeFile(join(root, "conflict.txt"), "side\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "side change");
  git(root, "checkout", "-q", "main");
  await writeFile(join(root, "conflict.txt"), "main\n");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "main change");
  const merged = spawnSync("git", ["-C", root, "merge", "side"], {
    encoding: "utf8",
    timeout: 30000,
    env: { ...process.env, GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no" },
  });
  assert.notEqual(merged.status, 0, "merge should stop on the conflicting file");

  await writeFile(join(root, "staged.txt"), "staged change\n");
  git(root, "add", "staged.txt");
  git(root, "mv", "old.txt", "renamed.txt");
  await writeFile(join(root, "unstaged.txt"), "unstaged change\n");
  await writeFile(join(root, "notes.md"), "untracked\n");

  const status = await getGitStatus(root);
  assert.equal(status.branch, "main");
  assert.equal(status.detached, false);
  assert.equal(status.upstream, "origin/main");
  assert.equal(status.ahead, 1);
  assert.equal(status.behind, 0);
  assert.equal(status.dirty, true);
  assert.equal(status.shallow, false);
  assert.match(status.head, /^[0-9a-f]{40}$/);

  const byPath = new Map(status.changes.map((change) => [change.path, change]));
  assert.deepEqual(byPath.get("conflict.txt"), {
    path: "conflict.txt",
    indexStatus: "U",
    worktreeStatus: "U",
    untracked: false,
    conflicted: true,
  });
  assert.equal(byPath.get("staged.txt").indexStatus, "M");
  assert.equal(byPath.get("staged.txt").worktreeStatus, ".");
  assert.equal(byPath.get("unstaged.txt").indexStatus, ".");
  assert.equal(byPath.get("unstaged.txt").worktreeStatus, "M");
  assert.equal(byPath.get("notes.md").untracked, true);
  assert.equal(byPath.get("renamed.txt").oldPath, "old.txt");
  assert.equal(byPath.get("renamed.txt").indexStatus, "R");

  // Detached HEAD keeps the commit but reports no branch.
  git(root, "merge", "--abort");
  git(root, "checkout", "-q", "--detach", "HEAD");
  const detached = await getGitStatus(root);
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, null);
  assert.match(detached.head, /^[0-9a-f]{40}$/);
});

test("git workspace: status and log handle unborn, bare, shallow and subdirectory workspaces", async (t) => {
  const empty = await initRepo("acp-git-empty-");
  t.after(() => cleanupDir(empty));
  const emptyStatus = await getGitStatus(empty);
  assert.equal(emptyStatus.branch, "main");
  assert.equal(emptyStatus.head, null);
  assert.equal(emptyStatus.dirty, false);
  assert.deepEqual(emptyStatus.changes, []);
  assert.deepEqual(await getGitLog(empty), { commits: [], hasMore: false, nextSkip: 0 });

  const plain = await mkdtemp(join(tmpdir(), "acp-git-nonrepo-"));
  t.after(() => cleanupDir(plain));
  await assert.rejects(() => getGitStatus(plain), /不是 Git 仓库/);

  const bare = await mkdtemp(join(tmpdir(), "acp-git-bare-"));
  t.after(() => cleanupDir(bare));
  git(bare, "init", "-q", "--bare");
  await assert.rejects(() => getGitStatus(bare), /裸 Git 仓库/);

  const source = await makeMergeRepo();
  t.after(() => cleanupDir(source.root));
  await mkdir(join(source.root, "sub"), { recursive: true });
  await writeFile(join(source.root, "sub", "inside.txt"), "inside\n");
  await writeFile(join(source.root, "root.txt"), "root\n");
  git(source.root, "add", "-A");
  git(source.root, "commit", "-q", "-m", "add subdirectory");
  await writeFile(join(source.root, "sub", "inside.txt"), "inside changed\n");
  await writeFile(join(source.root, "root.txt"), "root changed\n");

  const subStatus = await getGitStatus(join(source.root, "sub"));
  assert.deepEqual(
    subStatus.changes.map((change) => change.path),
    ["sub/inside.txt"],
    "only changes inside the selected workspace directory are reported, with repo-relative paths",
  );
  const subLog = await getGitLog(join(source.root, "sub"), { limit: 10 });
  assert.equal(subLog.commits.length, 5);
  const subDiff = await getGitDiff(join(source.root, "sub"), {
    scope: "working",
    path: "sub/inside.txt",
  });
  assert.match(subDiff.text, /\+inside changed/);

  const cloneParent = await mkdtemp(join(tmpdir(), "acp-git-shallow-"));
  t.after(() => cleanupDir(cloneParent));
  git(cloneParent, "clone", "-q", "--depth", "1", pathToFileURL(source.root).href, "shallow");
  const shallow = await getGitStatus(join(cloneParent, "shallow"));
  assert.equal(shallow.shallow, true);
});

test(
  "git workspace: reports a missing git binary instead of crashing",
  { skip: process.platform === "win32" },
  async (t) => {
  const root = await initRepo("acp-git-missing-");
  t.after(() => cleanupDir(root));
  const previousPath = process.env.PATH;
  process.env.PATH = "";
  try {
    await assert.rejects(() => getGitStatus(root), /未安装 Git 或 PATH 中找不到 git/);
  } finally {
    process.env.PATH = previousPath;
  }
  },
);

test("git workspace: log returns structured fields, refs, topological order and paging", async (t) => {
  const { root, base, feature, mainCommit, merge } = await makeMergeRepo();
  t.after(() => cleanupDir(root));
  git(root, "remote", "add", "origin", "https://example.com/repo.git");
  git(root, "update-ref", "refs/remotes/origin/main", mainCommit);
  git(root, "branch", "--set-upstream-to=origin/main", "main");

  const firstPage = await getGitLog(root, { limit: 2, skip: 0 });
  assert.equal(firstPage.commits.length, 2);
  assert.equal(firstPage.hasMore, true);
  assert.equal(firstPage.nextSkip, 2);
  const head = firstPage.commits[0];
  assert.equal(head.hash, merge);
  assert.equal(head.shortHash, merge.slice(0, 7));
  assert.deepEqual(head.parents, [mainCommit, feature]);
  assert.equal(head.subject, "merge feature");
  assert.equal(head.body, "body line 1\nbody line 2");
  assert.equal(head.author.name, "Test User");
  assert.equal(head.author.email, "test@example.com");
  assert.match(head.date, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(
    head.refs.some((ref) => ref.name === "main" && ref.type === "branch" && ref.current === true),
  );

  const secondPage = await getGitLog(root, { limit: 10, skip: firstPage.nextSkip });
  assert.equal(secondPage.hasMore, false);
  assert.equal(secondPage.commits.length, 2);
  const all = [...firstPage.commits, ...secondPage.commits];
  assert.deepEqual(
    all.map((commit) => commit.hash).sort(),
    [base, feature, mainCommit, merge].sort(),
  );
  const position = new Map(all.map((commit, index) => [commit.hash, index]));
  for (const commit of all) {
    for (const parent of commit.parents) {
      assert.ok(
        position.get(parent) > position.get(commit.hash),
        "every parent appears after its children in topological order",
      );
    }
  }
  const featureCommit = all.find((commit) => commit.hash === feature);
  assert.ok(featureCommit.refs.some((ref) => ref.name === "feature" && ref.type === "branch"));
  const baseCommit = all.find((commit) => commit.hash === base);
  assert.ok(baseCommit.refs.some((ref) => ref.name === "v1" && ref.type === "tag"));
  assert.deepEqual(baseCommit.parents, []);
  assert.equal(baseCommit.body, "root body line");
  assert.ok(all.some((commit) => commit.refs.some((ref) => ref.type === "remote")));

  const noBody = await getGitLog(root, { limit: 1, skip: 1 });
  assert.equal(noBody.commits.length, 1);
});

test("git workspace: shallow clone grafted decorations stay out of commit refs", async (t) => {
  const source = await initRepo("acp-git-shallow-source-");
  const cloneParent = await mkdtemp(join(tmpdir(), "acp-git-shallow-clone-"));
  t.after(() => cleanupDir(source));
  t.after(() => cleanupDir(cloneParent));
  await commitFiles(source, { "base.txt": "base\n" }, "base commit");
  await commitFiles(source, { "next.txt": "next\n" }, "next commit");
  const clone = join(cloneParent, "repo");
  execFileSync(
    "git",
    ["clone", "-q", "--depth", "1", pathToFileURL(source).href, clone],
    { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
  );
  // A real branch named "grafted" must survive even though Git also emits
  // the bare pseudo-decoration "grafted" for the shallow boundary commit.
  git(clone, "branch", "grafted");
  git(clone, "branch", "feature/grafted.v1");

  const { commits } = await getGitLog(clone, { limit: 10 });
  assert.equal(commits.length, 1);
  const refs = commits[0].refs;
  assert.equal(refs.some((ref) => ref.type === "other"), false);
  assert.equal(refs.some((ref) => ref.name === "grafted" && ref.type === "other"), false);
  assert.ok(refs.some((ref) => ref.name === "main" && ref.type === "branch" && ref.current));
  assert.ok(refs.some((ref) => ref.name === "grafted" && ref.type === "branch"));
  assert.ok(refs.some((ref) => ref.name === "feature/grafted.v1" && ref.type === "branch"));
  assert.ok(refs.some((ref) => ref.name === "origin/main" && ref.type === "remote"));
  assert.ok(refs.some((ref) => ref.name === "origin/HEAD" && ref.type === "remote"));

  const detail = await getGitCommit(clone, commits[0].hash);
  assert.equal(detail.refs.some((ref) => ref.type === "other"), false);
  assert.ok(detail.refs.some((ref) => ref.name === "main" && ref.type === "branch" && ref.current));
  assert.ok(detail.refs.some((ref) => ref.name === "grafted" && ref.type === "branch"));
});

test("git workspace: commit detail and diff scopes cover root, merge, rename, untracked, binary and truncation", async (t) => {
  const { root, base, merge, feature } = await makeMergeRepo();
  t.after(() => cleanupDir(root));
  git(root, "remote", "add", "origin", "https://example.com/repo.git");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "branch", "--set-upstream-to=origin/main", "main");

  const mergeCommit = await getGitCommit(root, merge.slice(0, 7));
  assert.equal(mergeCommit.hash, merge);
  assert.equal(mergeCommit.subject, "merge feature");
  assert.equal(mergeCommit.body, "body line 1\nbody line 2");
  assert.deepEqual(mergeCommit.files, [{ path: "feat.txt", status: "A" }]);
  assert.equal(mergeCommit.fileCount, 1);
  assert.equal(mergeCommit.filesTruncated, false);
  assert.match(mergeCommit.patch, /\+feature line/);
  assert.equal(mergeCommit.patchTruncated, false);

  const rootCommit = await getGitCommit(root, base);
  assert.deepEqual(rootCommit.files, [{ path: "base.txt", status: "A" }]);
  assert.match(rootCommit.patch, /new file mode/);
  assert.match(rootCommit.patch, /\+base/);

  await assert.rejects(() => getGitCommit(root, "--format=%H"), /无效的提交哈希/);
  await assert.rejects(() => getGitCommit(root, "0".repeat(40)), /提交不存在/);

  const commitDiff = await getGitDiff(root, {
    scope: "commit",
    hash: merge,
    path: "feat.txt",
  });
  assert.equal(commitDiff.scope, "commit");
  assert.equal(commitDiff.hash, merge);
  assert.match(commitDiff.text, /\+feature line/);
  const parentDiff = await getGitDiff(root, {
    scope: "commit",
    hash: feature,
    path: "feat.txt",
  });
  assert.match(parentDiff.text, /new file mode/);

  await writeFile(join(root, "feat.txt"), "feature line\nworking change\n");
  await writeFile(join(root, "staged.txt"), "staged content\n");
  git(root, "add", "staged.txt");
  git(root, "mv", "base.txt", "moved.txt");
  await writeFile(join(root, "notes.md"), "untracked line\n");
  await writeFile(join(root, "binary.bin"), Buffer.from([0, 1, 2, 3]));

  const working = await getGitDiff(root, { scope: "working", path: "feat.txt" });
  assert.equal(working.scope, "working");
  assert.match(working.text, /\+working change/);
  assert.equal(working.binary, false);

  const staged = await getGitDiff(root, { scope: "staged", path: "staged.txt" });
  assert.match(staged.text, /\+staged content/);

  // A staged rename includes both paths so Git reports the rename header.
  const status = await getGitStatus(root);
  const renamed = status.changes.find((change) => change.path === "moved.txt");
  assert.equal(renamed.oldPath, "base.txt");
  const renameDiff = await getGitDiff(root, {
    scope: "staged",
    path: "moved.txt",
    oldPath: "base.txt",
  });
  assert.match(renameDiff.text, /rename from base\.txt/);
  assert.match(renameDiff.text, /rename to moved\.txt/);

  const untracked = await getGitDiff(root, { scope: "untracked", path: "notes.md" });
  assert.equal(untracked.binary, false);
  assert.equal(untracked.truncated, false);
  assert.match(untracked.text, /new file mode/);
  assert.match(untracked.text, /\+untracked line/);

  const binary = await getGitDiff(root, { scope: "untracked", path: "binary.bin" });
  assert.equal(binary.binary, true);
  assert.equal(binary.text, "");

  await writeFile(join(root, "large-untracked.txt"), "x".repeat(600 * 1024));
  const largeUntracked = await getGitDiff(root, {
    scope: "untracked",
    path: "large-untracked.txt",
  });
  assert.equal(largeUntracked.truncated, true);
  assert.ok(largeUntracked.text.length > 0);

  await assert.rejects(
    () => getGitDiff(root, { scope: "working", path: "../escape.txt" }),
    /无效的 Git 文件路径/,
  );
  await assert.rejects(
    () => getGitDiff(root, { scope: "working", path: "/etc/passwd" }),
    /无效的 Git 文件路径/,
  );
  await assert.rejects(
    () => getGitDiff(root, { scope: "invalid", path: "feat.txt" }),
    /无效的 Git 差异范围/,
  );

  // A conflicted working tree uses combined diff output.
  const conflictRepo = await initRepo("acp-git-conflict-");
  t.after(() => cleanupDir(conflictRepo));
  await writeFile(join(conflictRepo, "c.txt"), "base\n");
  git(conflictRepo, "add", "-A");
  git(conflictRepo, "commit", "-q", "-m", "base");
  git(conflictRepo, "checkout", "-q", "-b", "side");
  await writeFile(join(conflictRepo, "c.txt"), "side\n");
  git(conflictRepo, "commit", "-q", "-am", "side");
  git(conflictRepo, "checkout", "-q", "main");
  await writeFile(join(conflictRepo, "c.txt"), "main\n");
  git(conflictRepo, "commit", "-q", "-am", "main");
  spawnSync("git", ["-C", conflictRepo, "merge", "side"], { encoding: "utf8" });
  const conflictStatus = await getGitStatus(conflictRepo);
  assert.equal(conflictStatus.changes[0].conflicted, true);
  const conflictDiff = await getGitDiff(conflictRepo, {
    scope: "conflict",
    path: "c.txt",
  });
  assert.equal(conflictDiff.scope, "conflict");
  assert.match(conflictDiff.text, /diff --cc/);
  assert.match(conflictDiff.text, /<<<<<<< HEAD/);
});

test("git workspace: large commit patches are truncated instead of overflowing", async (t) => {
  const root = await initRepo("acp-git-large-patch-");
  t.after(() => cleanupDir(root));
  await writeFile(join(root, "large.txt"), "line\n".repeat(160 * 1024));
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "large file");
  const hash = git(root, "rev-parse", "HEAD").trim();
  const commit = await getGitCommit(root, hash);
  assert.equal(commit.patchTruncated, true);
  assert.ok(commit.patch.length > 0);
  assert.ok(commit.patch.length <= 512 * 1024 + 16);
});

test("host git RPC: host process advertises and answers workspace.git* requests", async (t) => {
  const root = await initRepo("acp-host-git-");
  const head = await commitFiles(root, { "a.txt": "one\n" }, "initial");
  await writeFile(join(root, "a.txt"), "one\ntwo\n");

  // Exported helpers share the same implementation as the JSON-RPC dispatch.
  const status = await hostGitStatusRpc({ root });
  assert.equal(status.branch, "main");
  assert.equal(status.changes[0].path, "a.txt");
  const log = await hostGitLogRpc({ root, skip: 0, limit: 10 });
  assert.equal(log.commits[0].hash, head);
  const commit = await hostGitCommitRpc({ root, hash: head });
  assert.equal(commit.files[0].path, "a.txt");
  const diff = await hostGitDiffRpc({ root, scope: "working", path: "a.txt" });
  assert.match(diff.text, /\+two/);
  await assert.rejects(() => hostGitDiffRpc({ root, scope: "working", path: "../x" }), /无效的 Git 文件路径/);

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
    await cleanupDir(root);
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
  assert.equal(hello.hostVersion, "0.8.0");
  assert.equal(hello.protocol, 2);
  assert.equal(hello.capabilities.workspaceGit, true);
  assert.equal(hello.capabilities.workspaceGitLocations, true);

  const rpcStatus = await request("workspace.gitStatus", { root });
  assert.equal(rpcStatus.branch, "main");
  assert.equal(rpcStatus.changes[0].path, "a.txt");
  const rpcLog = await request("workspace.gitLog", { root, skip: 0, limit: 1 });
  assert.equal(rpcLog.commits[0].hash, head);
  assert.equal(rpcLog.hasMore, false);
  const rpcCommit = await request("workspace.gitShow", { root, hash: head });
  assert.equal(rpcCommit.subject, "initial");
  const rpcDiff = await request("workspace.gitDiff", { root, scope: "working", path: "a.txt" });
  assert.match(rpcDiff.text, /\+two/);
  const rpcLocations = await request("workspace.gitLocations", { root });
  assert.equal(rpcLocations.truncated, false);
  assert.equal(rpcLocations.locations.length, 1);
  assert.equal(rpcLocations.locations[0].id, ".");
  assert.equal(rpcLocations.locations[0].kind, "repo");
  await assert.rejects(
    () => request("workspace.gitDiff", { root, scope: "working", path: "../x" }),
    /无效的 Git 文件路径/,
  );
});

test("controller git API: local workspace, offline remote, shared workspace and IPC validation", async (t) => {
  const root = await initRepo("acp-controller-git-");
  const stateDir = await mkdtemp(join(tmpdir(), "acp-controller-git-state-"));
  const head = await commitFiles(root, { "README.md": "# Demo\n" }, "initial");
  await writeFile(join(root, "README.md"), "# Demo\nchanged\n");

  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  t.after(async () => {
    controller.dispose();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await cleanupDir(stateDir);
    await cleanupDir(root);
  });

  const now = new Date().toISOString();
  const baseConversation = {
    createdAt: now,
    updatedAt: now,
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
  controller.state.conversations.push(
    { ...baseConversation, id: "git-local", title: "local", profileId: "localhost" },
    {
      ...baseConversation,
      id: "git-remote",
      title: "remote",
      profileId: "missing-profile",
      hostName: "devbox",
      local: false,
      filesSide: "B",
      envAllow: "B",
      workspaceLocal: "",
      workspaceRemote: "/remote/workspace",
    },
  );

  const status = await controller.getWorkspaceGitStatus("git-local");
  assert.equal(status.ok, true);
  assert.equal(status.status.branch, "main");
  assert.equal(status.status.changes[0].path, "README.md");
  const log = await controller.getWorkspaceGitLog("git-local", { skip: 0, limit: 10 });
  assert.equal(log.ok, true);
  assert.equal(log.commits[0].hash, head);
  const commit = await controller.getWorkspaceGitCommit("git-local", head);
  assert.equal(commit.ok, true);
  assert.equal(commit.commit.subject, "initial");
  const diff = await controller.getWorkspaceGitDiff("git-local", {
    scope: "working",
    path: "README.md",
  });
  assert.equal(diff.ok, true);
  assert.match(diff.diff.text, /\+changed/);
  const escaped = await controller.getWorkspaceGitDiff("git-local", {
    scope: "working",
    path: "../secret.txt",
  });
  assert.equal(escaped.ok, false);
  assert.match(escaped.error, /无效的 Git 文件路径/);

  const other = await controller.getWorkspaceGitStatus("missing");
  assert.equal(other.ok, false);
  assert.match(other.error, /会话不存在|Conversation not found/);

  const offline = await controller.getWorkspaceGitStatus("git-remote");
  assert.equal(offline.ok, false);
  assert.match(offline.error, /服务器当前未连接/);

  const shared = await controller.getWorkspaceGitStatus("peer:peer-1:conv-1");
  assert.equal(shared.ok, false);
  assert.match(shared.error, /共享工作区暂不支持 Git 视图/);

  // IPC validators keep Git options bounded and reject option/path injection.
  assert.deepEqual(validateWorkspaceGitPayload({ conversationId: "c1" }), { conversationId: "c1" });
  assert.deepEqual(
    validateWorkspaceGitLogPayload({ conversationId: "c1", skip: 25, limit: 10 }),
    { conversationId: "c1", skip: 25, limit: 10 },
  );
  assert.deepEqual(validateWorkspaceGitLogPayload({ conversationId: "c1" }), {
    conversationId: "c1",
    skip: 0,
    limit: 50,
  });
  assert.throws(
    () => validateWorkspaceGitLogPayload({ conversationId: "c1", limit: 101 }),
    /Git 历史分页参数/,
  );
  assert.throws(
    () => validateWorkspaceGitLogPayload({ conversationId: "c1", skip: -1 }),
    /Git 历史分页参数/,
  );
  assert.deepEqual(
    validateWorkspaceGitShowPayload({ conversationId: "c1", hash: "ABCDEF1234567" }),
    { conversationId: "c1", hash: "abcdef1234567" },
  );
  assert.throws(
    () => validateWorkspaceGitShowPayload({ conversationId: "c1", hash: "--all" }),
    /提交哈希/,
  );
  assert.deepEqual(
    validateWorkspaceGitDiffPayload({
      conversationId: "c1",
      scope: "commit",
      hash: "abcdef1234567",
      path: "src/a.ts",
      oldPath: "src/old.ts",
    }),
    {
      conversationId: "c1",
      scope: "commit",
      path: "src/a.ts",
      oldPath: "src/old.ts",
      hash: "abcdef1234567",
    },
  );
  assert.throws(
    () =>
      validateWorkspaceGitDiffPayload({
        conversationId: "c1",
        scope: "working",
        path: "../secret.txt",
      }),
    /文件路径/,
  );
  assert.throws(
    () =>
      validateWorkspaceGitDiffPayload({
        conversationId: "c1",
        scope: "commit",
        path: "src/a.ts",
      }),
    /提交哈希/,
  );
  assert.throws(
    () =>
      validateWorkspaceGitDiffPayload({
        conversationId: "c1",
        scope: "other",
        path: "src/a.ts",
      }),
    /Git 差异范围/,
  );
});

test(
  "controller git API: reads server-side workspace Git data through the Host and degrades on old Hosts",
  { timeout: 120000, skip: process.platform === "win32" },
  async (t) => {
    const sshd = await startSshd();
    t.after(() => sshd.stop());
    const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: false });
    const stateDir = await mkdtemp(join(tmpdir(), "acp-remote-git-state-"));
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

    const connected = await controller.connectProfile({ ...sshd.profile, name: "git server" });
    assert.equal(connected.ok, true, connected.error);
    const workspaceDir = join(sshd.home, "git-workspace");
    await mkdir(workspaceDir, { recursive: true });
    git(workspaceDir, "init", "-q");
    git(workspaceDir, "symbolic-ref", "HEAD", "refs/heads/main");
    git(workspaceDir, "config", "user.name", "Server User");
    git(workspaceDir, "config", "user.email", "server@example.com");
    const head = await commitFiles(workspaceDir, { "server.txt": "from server\n" }, "server commit");
    await writeFile(join(workspaceDir, "server.txt"), "from server\nchanged\n");
    await writeFile(join(workspaceDir, "untracked.txt"), "new\n");

    const created = await controller.createConversation({
      harnessId: "mock",
      filesSide: "B",
      envAllow: "B",
      remoteWorkspace: workspaceDir,
      title: "remote git",
    });
    assert.equal(created.ok, true, created.error);

    const status = await controller.getWorkspaceGitStatus(created.id);
    assert.equal(status.ok, true, status.error);
    assert.equal(status.status.branch, "main");
    assert.equal(status.status.head, head);
    assert.ok(status.status.changes.some((change) => change.path === "server.txt"));
    assert.ok(status.status.changes.some((change) => change.path === "untracked.txt" && change.untracked));

    const log = await controller.getWorkspaceGitLog(created.id, { skip: 0, limit: 10 });
    assert.equal(log.ok, true, log.error);
    assert.equal(log.commits[0].hash, head);
    assert.equal(log.commits[0].subject, "server commit");

    const commit = await controller.getWorkspaceGitCommit(created.id, head);
    assert.equal(commit.ok, true, commit.error);
    assert.equal(commit.commit.files[0].path, "server.txt");
    assert.match(commit.commit.patch, /\+from server/);

    const diff = await controller.getWorkspaceGitDiff(created.id, {
      scope: "working",
      path: "server.txt",
    });
    assert.equal(diff.ok, true, diff.error);
    assert.match(diff.diff.text, /\+changed/);
    const untrackedDiff = await controller.getWorkspaceGitDiff(created.id, {
      scope: "untracked",
      path: "untracked.txt",
    });
    assert.equal(untrackedDiff.ok, true, untrackedDiff.error);
    assert.match(untrackedDiff.diff.text, /\+new/);
    const escaped = await controller.getWorkspaceGitDiff(created.id, {
      scope: "working",
      path: "../outside.txt",
    });
    assert.equal(escaped.ok, false);
    assert.match(escaped.error, /无效的 Git 文件路径/);

    // Old Hosts that do not advertise capabilities.workspaceGit get a clear
    // hint instead of an unknown-method error.
    const rt = controller.connectionFor(controller.state.activeProfileId);
    assert.equal(rt.info.capabilities.workspaceGit, true);
    delete rt.info.capabilities.workspaceGit;
    const unsupported = await controller.getWorkspaceGitStatus(created.id);
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.error, /Host 暂不支持 Git 视图/);
  },
);
