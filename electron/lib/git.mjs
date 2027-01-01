// Read-only Git inspection helpers for a conversation workspace (Beta13
// experiment). Every command is invoked with a fixed argv array (never
// through a shell), with read-only Git options and bounded output. Refs and
// paths are validated before being passed as arguments.

import { spawn } from "node:child_process";
import { open, realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { isPathInside } from "./platform.mjs";
import { t } from "./i18n.mjs";

export const GIT_LOG_DEFAULT_LIMIT = 50;
export const GIT_LOG_MAX_LIMIT = 100;
export const GIT_LOG_MAX_SKIP = 1_000_000;
export const GIT_PATCH_MAX_BYTES = 512 * 1024;
export const GIT_COMMIT_FILES_LIMIT = 1000;
export const GIT_DIFF_SCOPES = ["working", "staged", "untracked", "conflict", "commit"];

const GIT_COMMAND_TIMEOUT_MS = 20_000;
const GIT_MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const GIT_MAX_STDERR_BYTES = 64 * 1024;

function errorMessage(error) {
  return error?.message ? String(error.message) : String(error);
}

function friendlyFsError(error) {
  switch (error?.code) {
    case "ENOENT":
      return new Error(t("File or directory does not exist"));
    case "EACCES":
    case "EPERM":
      return new Error(t("No permission to read the file or directory"));
    case "ENOTDIR":
      return new Error(t("Path is not a valid directory"));
    default:
      return error instanceof Error ? error : new Error(errorMessage(error));
  }
}

function stripAnsi(text) {
  return String(text || "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function gitSpawnError(error) {
  if (error?.code === "ENOENT") {
    return new Error(t("Git is not installed or not found in PATH"));
  }
  return new Error(t("Unable to run Git: {detail}", { detail: errorMessage(error) }));
}

function gitFailure(result) {
  const stderr = stripAnsi(result.stderr || "").trim();
  if (/not a git repository/i.test(stderr)) {
    return new Error(t("This folder is not a Git repository"));
  }
  const detail =
    stderr
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-3)
      .join(" ")
      .slice(0, 500) || `exit ${result.code}`;
  return new Error(t("Git command failed: {detail}", { detail }));
}

function gitEnvironment() {
  const env = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_LITERAL_PATHSPECS: "1",
    LC_ALL: "C",
    LANG: "C",
  };
  delete env.GIT_EXTERNAL_DIFF;
  return env;
}

function runGit(cwd, args, options = {}) {
  const timeoutMs = Math.max(100, Number(options.timeoutMs) || GIT_COMMAND_TIMEOUT_MS);
  const maxBuffer = Math.max(1, Number(options.maxBuffer) || GIT_MAX_STDOUT_BYTES);
  const killOnLimit = options.killOnLimit === true;
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(
        "git",
        ["--no-pager", "-C", cwd, "-c", "core.fsmonitor=false", "-c", "color.ui=false", ...args],
        {
          env: gitEnvironment(),
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      rejectPromise(gitSpawnError(error));
      return;
    }

    const chunks = [];
    let stdoutBytes = 0;
    let stderrText = "";
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const cleanup = () => clearTimeout(timer);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) rejectPromise(error);
      else resolvePromise(value);
    };
    const kill = () => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      if (settled) return;
      if (stdoutBytes + chunk.length > maxBuffer) {
        if (killOnLimit) {
          const remaining = Math.max(0, maxBuffer - stdoutBytes);
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining));
            stdoutBytes += remaining;
          }
          truncated = true;
          kill();
          return;
        }
        kill();
        finish(new Error(t("Git output is too large")));
        return;
      }
      chunks.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on("data", (chunk) => {
      if (stderrText.length >= GIT_MAX_STDERR_BYTES) return;
      stderrText += chunk.toString("utf8").slice(0, GIT_MAX_STDERR_BYTES - stderrText.length);
    });
    child.on("error", (error) => finish(gitSpawnError(error)));
    child.on("close", (code, signal) => {
      if (settled) return;
      if (timedOut) {
        finish(new Error(t("Git request timed out")));
        return;
      }
      finish(null, {
        code: truncated ? 0 : code ?? (signal ? 1 : 0),
        signal,
        stdout: Buffer.concat(chunks).toString("utf8"),
        stderr: stderrText,
        truncated,
      });
    });
  });
}

async function runGitChecked(cwd, args, options) {
  const result = await runGit(cwd, args, options);
  if (result.code !== 0) throw gitFailure(result);
  return result;
}

async function resolveGitContext(root) {
  if (typeof root !== "string" || !root.trim()) {
    throw new Error(t("Invalid workspace directory"));
  }
  let info;
  try {
    info = await stat(root);
  } catch (error) {
    throw friendlyFsError(error);
  }
  if (!info.isDirectory()) throw new Error(t("Path is not a directory"));

  let workspaceRoot;
  try {
    workspaceRoot = await realpath(root);
  } catch (error) {
    throw friendlyFsError(error);
  }

  const inside = await runGit(workspaceRoot, ["rev-parse", "--is-inside-work-tree"], {
    timeoutMs: 10_000,
  });
  if (inside.code !== 0) throw gitFailure(inside);
  if (inside.stdout.trim() !== "true") {
    const bare = await runGit(workspaceRoot, ["rev-parse", "--is-bare-repository"], {
      timeoutMs: 10_000,
    });
    if (bare.code === 0 && bare.stdout.trim() === "true") {
      throw new Error(t("Bare Git repositories are not supported"));
    }
    throw new Error(t("This folder is not a Git repository"));
  }

  const top = await runGit(workspaceRoot, ["rev-parse", "--show-toplevel"], {
    timeoutMs: 10_000,
  });
  if (top.code !== 0) throw gitFailure(top);
  const topPath = top.stdout.replace(/\r?\n$/, "");
  let repoRoot;
  try {
    repoRoot = await realpath(topPath);
  } catch (error) {
    throw friendlyFsError(error);
  }

  let scopePath = "";
  const rel = relative(repoRoot, workspaceRoot);
  if (rel && rel !== ".") {
    const posixRel = rel.split(sep).join("/");
    if (posixRel !== ".." && !posixRel.startsWith("../")) scopePath = posixRel;
  }
  const shallowRes = await runGit(repoRoot, ["rev-parse", "--is-shallow-repository"], {
    timeoutMs: 10_000,
  });
  return {
    workspaceRoot,
    repoRoot,
    scopePath,
    shallow: shallowRes.code === 0 && shallowRes.stdout.trim() === "true",
  };
}

function clampInteger(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(number)));
}

function normalizeGitPath(input, { optional = false } = {}) {
  if (optional && (input === undefined || input === null || input === "")) return null;
  if (typeof input !== "string") throw new Error(t("Path must be a string"));
  if (
    !input ||
    input.length > 4096 ||
    /[\0\r\n]/.test(input) ||
    input.startsWith("/") ||
    /^[A-Za-z]:/.test(input)
  ) {
    throw new Error(t("Invalid Git file path"));
  }
  if (input.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(t("Invalid Git file path"));
  }
  return input;
}

function normalizeGitHash(hash) {
  if (typeof hash !== "string" || !/^[0-9a-fA-F]{7,64}$/.test(hash)) {
    throw new Error(t("Invalid commit hash"));
  }
  return hash.toLowerCase();
}

function normalizeGitScope(scope) {
  if (typeof scope !== "string" || !GIT_DIFF_SCOPES.includes(scope)) {
    throw new Error(t("Invalid Git diff scope"));
  }
  return scope;
}

function parseRefs(raw) {
  if (!raw) return [];
  const refs = [];
  for (const rawItem of String(raw).split(", ")) {
    const item = rawItem.trim();
    if (!item) continue;
    if (item.startsWith("HEAD -> refs/heads/")) {
      refs.push({ name: item.slice("HEAD -> refs/heads/".length), type: "branch", current: true });
    } else if (item === "HEAD") {
      refs.push({ name: "HEAD", type: "head", current: true });
    } else if (item.startsWith("tag: refs/tags/")) {
      refs.push({ name: item.slice("tag: refs/tags/".length), type: "tag" });
    } else if (item.startsWith("refs/remotes/")) {
      refs.push({ name: item.slice("refs/remotes/".length), type: "remote" });
    } else if (item.startsWith("refs/heads/")) {
      refs.push({ name: item.slice("refs/heads/".length), type: "branch" });
    } else {
      const name = item.replace(/^tag:\s*/, "").replace(/^refs\/[^/]+\//, "");
      refs.push({ name, type: "other" });
    }
  }
  return refs;
}

function trimCommitBody(body) {
  return String(body || "").replace(/[\r\n]+$/, "");
}

function parseGitLog(stdout) {
  const tokens = stdout.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  const commits = [];
  const fieldsPerCommit = 8;
  for (let index = 0; index + fieldsPerCommit <= tokens.length; index += fieldsPerCommit) {
    const hash = tokens[index];
    if (!/^[0-9a-f]{7,64}$/i.test(hash)) continue;
    const parents = tokens[index + 1] ? tokens[index + 1].split(" ").filter(Boolean) : [];
    commits.push({
      hash,
      shortHash: hash.slice(0, 7),
      parents,
      author: { name: tokens[index + 2] || "", email: tokens[index + 3] || "" },
      date: tokens[index + 4] || "",
      refs: parseRefs(tokens[index + 5] || ""),
      subject: tokens[index + 6] || "",
      body: trimCommitBody(tokens[index + 7] || ""),
    });
  }
  return commits;
}

function parseGitStatus(output) {
  const tokens = output.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  let head = null;
  let branch = null;
  let detached = false;
  let upstream = null;
  let ahead = 0;
  let behind = 0;
  const changes = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith("# branch.oid ")) {
      const value = token.slice(13).trim();
      head = value && value !== "(initial)" ? value : null;
    } else if (token.startsWith("# branch.head ")) {
      const value = token.slice(14).trim();
      if (value === "(detached)") {
        detached = true;
        branch = null;
      } else {
        branch = value || null;
      }
    } else if (token.startsWith("# branch.upstream ")) {
      upstream = token.slice(18).trim() || null;
    } else if (token.startsWith("# branch.ab ")) {
      const match = /^\+(\d+) -(\d+)$/.exec(token.slice(12).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (token.startsWith("1 ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "..";
      const path = parts.slice(8).join(" ");
      if (path) {
        changes.push({
          path,
          indexStatus: xy[0] || ".",
          worktreeStatus: xy[1] || ".",
          untracked: false,
          conflicted: false,
        });
      }
    } else if (token.startsWith("2 ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "..";
      const path = parts.slice(9).join(" ");
      const oldPath = tokens[index + 1];
      index += 1;
      if (path) {
        changes.push({
          path,
          ...(oldPath ? { oldPath } : {}),
          indexStatus: xy[0] || ".",
          worktreeStatus: xy[1] || ".",
          untracked: false,
          conflicted: false,
        });
      }
    } else if (token.startsWith("u ")) {
      const parts = token.split(" ");
      const xy = parts[1] || "UU";
      const path = parts.slice(10).join(" ");
      if (path) {
        changes.push({
          path,
          indexStatus: xy[0] || "U",
          worktreeStatus: xy[1] || "U",
          untracked: false,
          conflicted: true,
        });
      }
    } else if (token.startsWith("? ")) {
      const path = token.slice(2);
      if (path) {
        changes.push({
          path,
          indexStatus: "?",
          worktreeStatus: "?",
          untracked: true,
          conflicted: false,
        });
      }
    }
  }
  return {
    branch,
    detached,
    head,
    upstream,
    ahead,
    behind,
    dirty: changes.length > 0,
    shallow: false,
    changes,
  };
}

function parseNameStatus(output, limit = GIT_COMMIT_FILES_LIMIT) {
  const tokens = output.split("\0");
  if (tokens.length && tokens[tokens.length - 1] === "") tokens.pop();
  const all = [];
  let index = 0;
  while (index < tokens.length) {
    const statusToken = tokens[index];
    index += 1;
    if (!statusToken) continue;
    const status = statusToken[0];
    if (status === "R" || status === "C") {
      const oldPath = tokens[index];
      const path = tokens[index + 1];
      index += 2;
      if (!path) break;
      const similarity = Number(statusToken.slice(1));
      all.push({
        path,
        oldPath,
        status,
        ...(Number.isFinite(similarity) ? { similarity } : {}),
      });
    } else {
      const path = tokens[index];
      index += 1;
      if (!path) break;
      all.push({ path, status });
    }
  }
  return {
    files: all.slice(0, limit),
    fileCount: all.length,
    filesTruncated: all.length > limit,
  };
}

function looksBinary(buffer) {
  const length = Math.min(buffer.length, 8192);
  for (let index = 0; index < length; index += 1) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

async function diffUntracked(ctx, path) {
  const target = resolve(ctx.repoRoot, path);
  if (!isPathInside(ctx.repoRoot, target)) throw new Error(t("Invalid Git file path"));
  let realTarget;
  try {
    realTarget = await realpath(target);
  } catch (error) {
    throw friendlyFsError(error);
  }
  if (!isPathInside(ctx.workspaceRoot, realTarget)) {
    throw new Error(t("Invalid Git file path"));
  }
  let info;
  try {
    info = await stat(realTarget);
  } catch (error) {
    throw friendlyFsError(error);
  }
  if (!info.isFile()) throw new Error(t("Path is not a file"));

  const truncated = info.size > GIT_PATCH_MAX_BYTES;
  const buffer = Buffer.alloc(Math.min(info.size, GIT_PATCH_MAX_BYTES));
  const handle = await open(realTarget, "r");
  let bytesRead = 0;
  try {
    while (bytesRead < buffer.length) {
      const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!result.bytesRead) break;
      bytesRead += result.bytesRead;
    }
  } finally {
    await handle.close();
  }
  const data = buffer.subarray(0, bytesRead);
  if (looksBinary(data)) {
    return { text: "", truncated: false, binary: true };
  }
  let text = data.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const header = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`;
  if (!text) return { text: header, truncated, binary: false };
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const body = lines.map((line) => `+${line}`).join("\n");
  return {
    text: `${header}@@ -0,0 +1,${lines.length} @@\n${body}\n`,
    truncated,
    binary: false,
  };
}

/** Read branch, upstream, ahead/behind and working-tree changes. */
export async function getGitStatus(root) {
  const ctx = await resolveGitContext(root);
  const scope = ctx.scopePath || ".";
  const result = await runGitChecked(
    ctx.repoRoot,
    [
      "-c",
      "status.relativePaths=false",
      "status",
      "--porcelain=v2",
      "--branch",
      "-z",
      "--untracked-files=all",
      "--ignore-submodules=none",
      "--",
      scope,
    ],
    { timeoutMs: 15_000 },
  );
  const status = parseGitStatus(result.stdout);
  status.shallow = ctx.shallow;
  return status;
}

/** Read a page of structured commits (newest first, topological order). */
export async function getGitLog(root, options = {}) {
  const ctx = await resolveGitContext(root);
  const skip = clampInteger(options.skip, 0, GIT_LOG_MAX_SKIP, 0);
  const limit = clampInteger(options.limit, 1, GIT_LOG_MAX_LIMIT, GIT_LOG_DEFAULT_LIMIT);
  const head = await runGit(ctx.repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"], {
    timeoutMs: 10_000,
  });
  if (head.code !== 0) {
    return { commits: [], hasMore: false, nextSkip: skip };
  }
  const format = "%H%x00%P%x00%an%x00%ae%x00%aI%x00%D%x00%s%x00%b";
  const result = await runGitChecked(
    ctx.repoRoot,
    [
      "log",
      "--topo-order",
      "--decorate=full",
      "--no-color",
      "--no-show-signature",
      `--format=${format}`,
      "-z",
      `--skip=${skip}`,
      `--max-count=${limit + 1}`,
      "--branches",
      "--tags",
      "--remotes",
      "HEAD",
    ],
    { timeoutMs: 15_000 },
  );
  const commits = parseGitLog(result.stdout);
  const hasMore = commits.length > limit;
  const page = hasMore ? commits.slice(0, limit) : commits;
  return { commits: page, hasMore, nextSkip: skip + page.length };
}

/** Read one commit's metadata, changed files and unified patch. */
export async function getGitCommit(root, rawHash) {
  const hash = normalizeGitHash(rawHash);
  const ctx = await resolveGitContext(root);
  const format = "%H%x00%P%x00%an%x00%ae%x00%aI%x00%D%x00%s%x00%b";
  const info = await runGit(
    ctx.repoRoot,
    ["show", "-s", "--no-color", "--no-show-signature", "--decorate=full", `--format=${format}`, hash],
    { timeoutMs: 15_000 },
  );
  if (info.code !== 0) {
    if (/bad object|unknown revision|invalid object|not a valid object|ambiguous argument/i.test(info.stderr)) {
      throw new Error(t("Commit not found"));
    }
    throw gitFailure(info);
  }
  const tokens = info.stdout.split("\0");
  const fullHash = /^[0-9a-f]{7,64}$/i.test(tokens[0] || "") ? tokens[0] : hash;
  const parents = tokens[1] ? tokens[1].split(" ").filter(Boolean) : [];
  const commit = {
    hash: fullHash,
    shortHash: fullHash.slice(0, 7),
    parents,
    author: { name: tokens[2] || "", email: tokens[3] || "" },
    date: tokens[4] || "",
    refs: parseRefs(tokens[5] || ""),
    subject: tokens[6] || "",
    body: trimCommitBody(tokens.slice(7).join("\0") || ""),
  };

  const parent = parents[0] || null;
  let filesResult;
  let patchResult;
  if (parent) {
    filesResult = await runGitChecked(
      ctx.repoRoot,
      ["diff", "--name-status", "-z", "-M", parent, fullHash],
      { timeoutMs: 15_000 },
    );
    patchResult = await runGit(
      ctx.repoRoot,
      ["diff", "--no-ext-diff", "--no-color", "--no-textconv", "-M", parent, fullHash],
      { timeoutMs: GIT_COMMAND_TIMEOUT_MS, maxBuffer: GIT_PATCH_MAX_BYTES, killOnLimit: true },
    );
  } else {
    filesResult = await runGitChecked(
      ctx.repoRoot,
      ["diff-tree", "--root", "--no-commit-id", "-r", "-M", "--name-status", "-z", fullHash],
      { timeoutMs: 15_000 },
    );
    patchResult = await runGit(
      ctx.repoRoot,
      [
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "-M",
        "-p",
        "--no-color",
        "--no-textconv",
        fullHash,
      ],
      { timeoutMs: GIT_COMMAND_TIMEOUT_MS, maxBuffer: GIT_PATCH_MAX_BYTES, killOnLimit: true },
    );
  }
  if (!patchResult.truncated && patchResult.code !== 0) throw gitFailure(patchResult);
  const parsedFiles = parseNameStatus(filesResult.stdout);
  return {
    ...commit,
    ...parsedFiles,
    patch: patchResult.stdout,
    patchTruncated: patchResult.truncated,
  };
}

/** Read a working-tree, staged, conflict, untracked or commit-scoped diff. */
export async function getGitDiff(root, request = {}) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error(t("Invalid Git diff scope"));
  }
  const scope = normalizeGitScope(request.scope);
  const path = normalizeGitPath(request.path);
  const oldPath = normalizeGitPath(request.oldPath, { optional: true });
  const ctx = await resolveGitContext(root);
  const hash = scope === "commit" ? normalizeGitHash(request.hash) : null;

  if (scope === "untracked") {
    const untracked = await diffUntracked(ctx, path);
    return {
      scope,
      path,
      ...(oldPath ? { oldPath } : {}),
      ...(hash ? { hash } : {}),
      ...untracked,
    };
  }

  const pathArgs = oldPath && oldPath !== path ? [oldPath, path] : [path];
  const diffOptions = [
    "--no-ext-diff",
    "--no-color",
    "--no-textconv",
    "-M",
  ];
  const runOptions = {
    timeoutMs: GIT_COMMAND_TIMEOUT_MS,
    maxBuffer: GIT_PATCH_MAX_BYTES,
    killOnLimit: true,
  };
  let result;
  if (scope === "working" || scope === "conflict") {
    result = await runGit(
      ctx.repoRoot,
      ["diff", ...diffOptions, "--", ...pathArgs],
      runOptions,
    );
  } else if (scope === "staged") {
    result = await runGit(
      ctx.repoRoot,
      ["diff", "--cached", ...diffOptions, "--", ...pathArgs],
      runOptions,
    );
  } else {
    const parents = await runGit(
      ctx.repoRoot,
      ["rev-list", "--parents", "-n", "1", hash],
      { timeoutMs: 10_000 },
    );
    if (parents.code !== 0) throw new Error(t("Commit not found"));
    const parts = parents.stdout.trim().split(/\s+/);
    if (!parts[0]) throw new Error(t("Commit not found"));
    const parent = parts[1] || null;
    if (parent) {
      result = await runGit(
        ctx.repoRoot,
        ["diff", ...diffOptions, parent, parts[0], "--", ...pathArgs],
        runOptions,
      );
    } else {
      result = await runGit(
        ctx.repoRoot,
        [
          "diff-tree",
          "--root",
          "--no-commit-id",
          "-r",
          "-M",
          "-p",
          "--no-color",
          "--no-textconv",
          parts[0],
          "--",
          ...pathArgs,
        ],
        runOptions,
      );
    }
  }
  if (!result.truncated && result.code !== 0) throw gitFailure(result);
  return {
    scope,
    path,
    ...(oldPath ? { oldPath } : {}),
    ...(hash ? { hash } : {}),
    text: result.stdout,
    truncated: result.truncated,
    binary: false,
  };
}
