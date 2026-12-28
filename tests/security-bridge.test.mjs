// Security hardening tests: shell environment isolation, bounded/atomic file
// tools, authorized_keys migration, POSIX process-group termination, CSP and
// IPC input validation.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_LIST_ENTRIES,
  buildShellEnv,
  isSensitiveEnvKey,
  listDirOnA,
  readFileOnA,
  runShellOnA,
  writeFileOnA,
} from "../electron/lib/bridge-a.mjs";
import { ensureSftpKey, updateAuthorizedKeysText, SFTP_AUTH_OPTIONS } from "../electron/lib/sftp-key.mjs";
import { terminateProcessTree } from "../electron/lib/platform.mjs";
import {
  buildContentSecurityPolicy,
  isAllowedNavigation,
  isHttpUrl,
} from "../electron/lib/security-policy.mjs";
import {
  validateConfirmPairPayload,
  validateCreateConversation,
  validateOpenExternalUrl,
  validatePeerApprovePayload,
  validatePeerPairPayload,
  validatePeerSettingsPatch,
  validatePermissionPayload,
  validateQuestionPayload,
  validateProfile,
  validatePromptPayload,
  validateRenamePayload,
  validateContinuePayload,
  validateSetOptionPayload,
  validateSetPinnedPayload,
  validateSwitchHostPayload,
} from "../electron/lib/ipc-input.mjs";

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "acp-security-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  return { root, workspace };
}

test("bridge shell env keeps whitelisted values and drops secrets", () => {
  const env = buildShellEnv({
    PATH: "/usr/bin",
    HOME: "/home/user",
    LANG: "zh_CN.UTF-8",
    LC_ALL: "C.UTF-8",
    TERM: "xterm-256color",
    TMPDIR: "/tmp",
    SystemRoot: "C:\\Windows",
    PATHEXT: ".EXE;.CMD",
    NIX_PROFILES: "/nix/var/nix/profiles/default",
    ACP_REMOTE_ON: "SHOULD_NOT_WIN",
    DEEPSEEK_API_KEY: "sk-secret",
    GITHUB_TOKEN: "ghp-secret",
    AWS_ACCESS_KEY_ID: "AKIA...",
    AWS_SECRET_ACCESS_KEY: "aws-secret",
    OPENAI_API_KEY: "sk-openai",
    SOME_PASSWORD: "hunter2",
    MY_SECRET: "shh",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
    HTTP_PROXY: "http://user:pass@proxy",
    RANDOM_UNLISTED: "value",
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/home/user");
  assert.equal(env.LANG, "zh_CN.UTF-8");
  assert.equal(env.LC_ALL, "C.UTF-8");
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.TMPDIR, "/tmp");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.PATHEXT, ".EXE;.CMD");
  assert.equal(env.NIX_PROFILES, "/nix/var/nix/profiles/default");
  assert.equal(env.ACP_REMOTE_ON, "A");
  for (const secret of [
    "DEEPSEEK_API_KEY",
    "GITHUB_TOKEN",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "OPENAI_API_KEY",
    "SOME_PASSWORD",
    "MY_SECRET",
    "SSH_AUTH_SOCK",
    "HTTP_PROXY",
    "RANDOM_UNLISTED",
  ]) {
    assert.equal(env[secret], undefined, `${secret} must not be inherited`);
  }
  assert.equal(isSensitiveEnvKey("SOME_TOKEN"), true);
  assert.equal(isSensitiveEnvKey("AWS_REGION"), true);
  assert.equal(isSensitiveEnvKey("PATH"), false);
});

test("a shell on A does not see client secrets in its environment", { skip: process.platform === "win32" }, async (t) => {
  const { workspace } = makeWorkspace();
  const names = ["ACP_TEST_API_KEY", "ACP_TEST_PASSWORD", "ACP_TEST_TOKEN", "ACP_TEST_SECRET"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) process.env[name] = "leaked-value";
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const result = await runShellOnA({
    workspace,
    command:
      'printf "%s|%s|%s|%s|%s\\n" "$ACP_TEST_API_KEY" "$ACP_TEST_PASSWORD" "$ACP_TEST_TOKEN" "$ACP_TEST_SECRET" "$ACP_REMOTE_ON"',
    timeoutMs: 5000,
  });
  assert.equal(result.isError, false);
  assert.match(result.text, /exit: 0/);
  assert.match(result.text, /\|{4}A/);
  assert.doesNotMatch(result.text, /leaked-value/);
});

test("a_read_file rejects oversized files without loading them and keeps offset/limit behavior", async () => {
  const { workspace } = makeWorkspace();
  const big = join(workspace, "big.log");
  writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 32, 0x61));
  await assert.rejects(
    readFileOnA({ workspace, path: "big.log" }),
    /文件过大（\d+ 字节），只支持读取小于 2 MB 的文本文件/,
  );
  // Exactly at the limit is allowed.
  const edge = join(workspace, "edge.txt");
  writeFileSync(edge, "a".repeat(2 * 1024 * 1024));
  const edgeRead = await readFileOnA({ workspace, path: "edge.txt", offset: 1, limit: 1 });
  assert.match(edgeRead.text, /^1: a{10}/);

  writeFileSync(join(workspace, "lines.txt"), "one\ntwo\nthree\nfour\n");
  const slice = await readFileOnA({ workspace, path: "lines.txt", offset: 2, limit: 2 });
  assert.equal(slice.text, "2: two\n3: three");
  const toEnd = await readFileOnA({ workspace, path: "lines.txt", offset: 4 });
  assert.equal(toEnd.text, "4: four\n5: ");
  const empty = join(workspace, "empty.txt");
  writeFileSync(empty, "");
  // Empty-file behavior is unchanged from before the security hardening.
  assert.equal((await readFileOnA({ workspace, path: "empty.txt" })).text, "1: ");
});

test("a_write_file writes atomically and leaves no temp files behind", async () => {
  const { workspace } = makeWorkspace();
  const first = await writeFileOnA({ workspace, path: "nested/atomic.txt", content: "one\n" });
  assert.match(first.text, /已写入电脑 A 上的文件: nested\/atomic\.txt \(4 字符\)/);
  assert.equal(readFileSync(join(workspace, "nested", "atomic.txt"), "utf8"), "one\n");
  const second = await writeFileOnA({ workspace, path: "nested/atomic.txt", content: "two\nthree\n" });
  assert.match(second.text, /\(10 字符\)/);
  assert.equal(readFileSync(join(workspace, "nested", "atomic.txt"), "utf8"), "two\nthree\n");
  const leftovers = readdirSync(join(workspace, "nested")).filter((name) => name.includes(".tmp"));
  assert.deepEqual(leftovers, [], "no temp files should remain next to the target");
});

test("a_write_file still refuses escaping symlinks and preserves in-workspace symlinks", { skip: process.platform === "win32" }, async () => {
  const { root, workspace } = makeWorkspace();
  writeFileSync(join(root, "outside.txt"), "secret\n");
  await assert.rejects(
    writeFileOnA({ workspace, path: "../outside.txt", content: "x" }),
    /路径超出工作区范围/,
  );
  symlinkSync(join(root, "outside.txt"), join(workspace, "escape-link.txt"));
  await assert.rejects(
    writeFileOnA({ workspace, path: "escape-link.txt", content: "x" }),
    /路径通过符号链接超出了工作区范围/,
  );
  assert.equal(readFileSync(join(root, "outside.txt"), "utf8"), "secret\n");

  mkdirSync(join(workspace, "real"));
  writeFileSync(join(workspace, "real", "inside.txt"), "old\n");
  symlinkSync(join(workspace, "real", "inside.txt"), join(workspace, "inside-link.txt"));
  await writeFileOnA({ workspace, path: "inside-link.txt", content: "new\n" });
  assert.equal(readFileSync(join(workspace, "real", "inside.txt"), "utf8"), "new\n", "writes follow links inside the workspace");
});

test("a_write_file rejects oversized content", async () => {
  const { workspace } = makeWorkspace();
  await assert.rejects(
    writeFileOnA({ workspace, path: "huge.txt", content: "x".repeat(8 * 1024 * 1024 + 1) }),
    /最多写入 8 MB/,
  );
  assert.equal(existsSync(join(workspace, "huge.txt")), false);
});

test("a_list_dir caps the number of returned entries", async () => {
  const { workspace } = makeWorkspace();
  const dir = join(workspace, "many");
  mkdirSync(dir);
  const total = MAX_LIST_ENTRIES + 5;
  for (let i = 0; i < total; i++) writeFileSync(join(dir, `f${String(i).padStart(4, "0")}.txt`), "");
  const result = await listDirOnA({ workspace, path: "many" });
  const lines = result.text.split("\n");
  const entryLines = lines.filter((line) => /^file f\d+\.txt$/.test(line));
  assert.equal(entryLines.length, MAX_LIST_ENTRIES);
  assert.match(result.text, new RegExp(`还有 5 个条目未显示，共 ${total} 个`));
});

function canonicalLineFor(key) {
  const publicLine = spawnSync("ssh-keygen", ["-y", "-f", key], { encoding: "utf8" });
  assert.equal(publicLine.status, 0, publicLine.stderr);
  return `${SFTP_AUTH_OPTIONS} ${publicLine.stdout.trim()}`;
}

test("authorized_keys update migrates old restricted lines and preserves other lines", () => {
  const canonical = `${SFTP_AUTH_OPTIONS} ssh-ed25519 AAAABLOB3 acp-remote-sftp`;
  const oldLine = 'restrict,command="internal-sftp" ssh-ed25519 AAAABLOB3 acp-remote-sftp';
  const migrated = updateAuthorizedKeysText(`ssh-ed25519 EXISTING other\n${oldLine}\n`, "AAAABLOB3", canonical);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.added, false);
  assert.equal(migrated.changed, true);
  assert.equal(
    migrated.text,
    `ssh-ed25519 EXISTING other\n${canonical}\n`,
  );

  // Duplicates collapse to one canonical line.
  const deduped = updateAuthorizedKeysText(`${oldLine}\nother\n${oldLine}\n`, "AAAABLOB3", canonical);
  assert.equal(deduped.deduplicated, true);
  assert.equal(deduped.text, `${canonical}\nother\n`);

  // Already canonical: unchanged, not rewritten.
  const stable = updateAuthorizedKeysText(`other\n${canonical}\n`, "AAAABLOB3", canonical);
  assert.equal(stable.changed, false);
  assert.equal(stable.added, false);
  assert.equal(stable.migrated, false);

  // Missing key is appended without a newline glitch.
  const appended = updateAuthorizedKeysText("existing-without-newline", "AAAABLOB3", canonical);
  assert.equal(appended.added, true);
  assert.equal(appended.text, `existing-without-newline\n${canonical}\n`);
});

test("ensureSftpKey migrates an existing key line to include from=127.0.0.1", { skip: process.platform === "win32" }, (t) => {
  if (spawnSync("ssh-keygen", ["-?"], { stdio: "ignore" }).error) {
    t.skip("ssh-keygen not available");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "acp-security-sftp-"));
  const stateDir = join(dir, "state");
  mkdirSync(stateDir);
  const keyPath = join(stateDir, "sftp_key");
  const gen = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "acp-remote-sftp", "-f", keyPath], {
    encoding: "utf8",
  });
  assert.equal(gen.status, 0, gen.stderr);
  const publicLine = spawnSync("ssh-keygen", ["-y", "-f", keyPath], { encoding: "utf8" }).stdout.trim();
  const oldLine = `restrict,command="internal-sftp" ${publicLine}`;
  const authPath = join(dir, "authorized_keys");
  writeFileSync(authPath, `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExisting existing\n${oldLine}\n`, { mode: 0o644 });
  const previousAuth = process.env.ACP_REMOTE_AUTHORIZED_KEYS;
  const previousUser = process.env.ACP_REMOTE_A_USER;
  process.env.ACP_REMOTE_AUTHORIZED_KEYS = authPath;
  process.env.ACP_REMOTE_A_USER = "tester";
  t.after(() => {
    if (previousAuth === undefined) delete process.env.ACP_REMOTE_AUTHORIZED_KEYS;
    else process.env.ACP_REMOTE_AUTHORIZED_KEYS = previousAuth;
    if (previousUser === undefined) delete process.env.ACP_REMOTE_A_USER;
    else process.env.ACP_REMOTE_A_USER = previousUser;
  });

  const result = ensureSftpKey(stateDir);
  assert.equal(result.added, false);
  assert.equal(result.migrated, true);
  const text = readFileSync(authPath, "utf8");
  const lines = text.trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExisting existing");
  assert.match(lines[1], /^restrict,command="internal-sftp",from="127\.0\.0\.1" ssh-ed25519 /);
  assert.ok(lines[1].includes(publicLine));
  assert.equal(text.match(/internal-sftp"/g).length, 1, "old line is replaced, not duplicated");
  assert.equal(statSync(authPath).mode & 0o777, 0o600);
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.includes(".tmp")),
    [],
  );
  // Idempotent second run: no rewrite needed.
  const again = ensureSftpKey(stateDir);
  assert.equal(again.added, false);
  assert.equal(again.migrated, false);
});

test("terminateProcessTree kills a detached POSIX process group with its grandchild", { skip: process.platform === "win32" }, async () => {
  const { workspace } = makeWorkspace();
  const pidFile = join(workspace, "grandchild.pid");
  const child = spawn(
    "bash",
    ["-c", 'sleep 30 & echo $! > "$1"; wait', "_", pidFile],
    { detached: true, stdio: "ignore" },
  );
  const deadline = Date.now() + 5000;
  let grandchildPid = 0;
  while (Date.now() < deadline && !grandchildPid) {
    try {
      grandchildPid = Number(readFileSync(pidFile, "utf8").trim()) || 0;
    } catch {
      /* not written yet */
    }
    if (!grandchildPid) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(grandchildPid > 0, "grandchild pid should be recorded");
  await terminateProcessTree(child, { platform: "linux" });
  const gone = Date.now() + 3000;
  let alive = true;
  while (Date.now() < gone && alive) {
    try {
      process.kill(grandchildPid, 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, `grandchild ${grandchildPid} should be terminated with the group`);
});

test("CSP is strict in production and dev-only relaxed for the Vite server", () => {
  const prod = buildContentSecurityPolicy();
  assert.match(prod, /script-src 'self'(?:;|$)/);
  assert.doesNotMatch(prod, /unsafe-eval/);
  assert.doesNotMatch(prod, /unsafe-inline'[^;]*;?.*script-src/);
  assert.match(prod, /object-src 'none'/);
  assert.match(prod, /base-uri 'none'/);
  assert.match(prod, /frame-ancestors 'none'/);

  const dev = buildContentSecurityPolicy({ devServerUrl: "http://localhost:5199" });
  assert.match(dev, /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
  assert.match(dev, /connect-src 'self' http:\/\/localhost:5199 ws:\/\/localhost:5199/);

  assert.equal(isAllowedNavigation("file:///etc/passwd"), false);
  assert.equal(isAllowedNavigation("https://example.com"), false);
  assert.equal(isAllowedNavigation("http://localhost:5199/"), false);
  assert.equal(isAllowedNavigation("http://localhost:5199/app", { devServerUrl: "http://localhost:5199" }), true);
  assert.equal(isAllowedNavigation("http://localhost:5200/", { devServerUrl: "http://localhost:5199" }), false);
  assert.equal(isAllowedNavigation("https://localhost:5199/", { devServerUrl: "http://localhost:5199" }), false);

  assert.equal(isHttpUrl("https://example.com/a"), true);
  assert.equal(isHttpUrl("http://example.com"), true);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);
  assert.equal(isHttpUrl("file:///etc/passwd"), false);
  assert.equal(isHttpUrl("https://example.com/\n"), false);
});

test("IPC validators accept well-formed payloads and reject bad shapes", () => {
  assert.deepEqual(validateProfile({ mode: "manual", host: "example.com", port: "22", user: "u", id: "" }), {
    id: "",
    mode: "manual",
    host: "example.com",
    port: 22,
    user: "u",
  });
  assert.deepEqual(validateProfile({ mode: "alias", alias: "buildbox", port: undefined, extra: "ignored" }), {
    mode: "alias",
    alias: "buildbox",
  });
  assert.throws(() => validateProfile(null), /无效的参数/);
  assert.throws(() => validateProfile({ mode: "manual", host: "bad host" }), /空白字符/);
  assert.throws(() => validateProfile({ mode: "manual", host: "example.com\n" }), /无效字符|空白/);
  assert.throws(() => validateProfile({ mode: "manual", port: 70000 }), /端口/);
  assert.throws(() => validateProfile({ mode: "bogus" }), /连接方式/);
  assert.throws(() => validateProfile({ mode: "manual", alias: "a b" }), /空白字符/);

  assert.deepEqual(validateCreateConversation({ harnessId: "dsh", filesSide: "A", envAllow: "AB" }), {
    harnessId: "dsh",
    filesSide: "A",
    envAllow: "AB",
  });
  assert.throws(() => validateCreateConversation({ harnessId: "dsh", filesSide: "C" }), /文件位置/);
  assert.throws(() => validateCreateConversation({ harnessId: "" }), /不能为空/);

  assert.deepEqual(validatePromptPayload({ conversationId: "c1", text: "hello\nworld" }), {
    conversationId: "c1",
    text: "hello\nworld",
  });
  assert.throws(() => validatePromptPayload({ conversationId: "c1", text: 42 }), /无效的参数/);
  assert.throws(() => validatePromptPayload({ conversationId: "c1", text: "nul\u0000" }), /无效字符/);

  assert.deepEqual(validateSwitchHostPayload({ conversationId: "c", profileId: "p" }), {
    conversationId: "c",
    profileId: "p",
  });
  assert.deepEqual(validatePermissionPayload({ conversationId: "c", requestId: "r", optionId: null }), {
    conversationId: "c",
    requestId: "r",
    optionId: null,
  });
  assert.deepEqual(
    validateQuestionPayload({ conversationId: "c", requestId: "r", action: "accept", content: { a: "x", n: 1, b: true, list: ["y"] } }),
    { conversationId: "c", requestId: "r", action: "accept", content: { a: "x", n: 1, b: true, list: ["y"] } },
  );
  assert.deepEqual(validateQuestionPayload({ conversationId: "c", requestId: "r", action: "decline" }), {
    conversationId: "c",
    requestId: "r",
    action: "decline",
  });
  assert.throws(
    () => validateQuestionPayload({ conversationId: "c", requestId: "r", action: "accept", content: { a: { nested: 1 } } }),
    /回答内容类型/,
  );
  assert.throws(() => validateQuestionPayload({ conversationId: "c", requestId: "r", action: "maybe" }), /回答动作/);
  assert.deepEqual(validateSetOptionPayload({ conversationId: "c", configId: "model", value: "x" }), {
    conversationId: "c",
    configId: "model",
    value: "x",
  });
  assert.throws(() => validateSetOptionPayload({ conversationId: "c", configId: "model", value: {} }), /选项值/);
  assert.deepEqual(validateRenamePayload({ conversationId: "c", title: "" }), { conversationId: "c", title: "" });
  assert.deepEqual(validateContinuePayload({ conversationId: "c", text: "继续" }), {
    conversationId: "c",
    text: "继续",
  });
  assert.deepEqual(validateContinuePayload({ conversationId: "c" }), { conversationId: "c", text: "" });
  assert.deepEqual(validateSetPinnedPayload({ conversationId: "c", pinned: true }), {
    conversationId: "c",
    pinned: true,
  });
  assert.throws(() => validateSetPinnedPayload({ conversationId: "c", pinned: "yes" }), /pinned/);

  assert.throws(() => validateOpenExternalUrl("file:///etc/passwd"), /http/);
  assert.throws(() => validateOpenExternalUrl("javascript:alert(1)"), /http/);
  assert.equal(validateOpenExternalUrl("https://example.com/x"), "https://example.com/x");

  assert.deepEqual(validatePeerPairPayload({ address: "192.168.1.2", port: 45872 }), {
    address: "192.168.1.2",
    port: 45872,
  });
  assert.throws(() => validatePeerPairPayload({ address: "192.168.1.2", port: "45872" }), /端口/);
  assert.deepEqual(validateConfirmPairPayload({ pairingId: "p1", code: "123456" }), {
    pairingId: "p1",
    code: "123456",
  });
  assert.deepEqual(validatePeerApprovePayload({ peerId: "p1", approve: "peer" }), {
    peerId: "p1",
    approve: "peer",
  });
  assert.throws(() => validatePeerApprovePayload({ peerId: "p1", approve: "admin" }), /审批设置/);
  assert.deepEqual(
    validatePeerSettingsPatch({ enabled: true, discoverable: false, name: "my pc", shareMode: "read", port: 45872 }),
    { enabled: true, discoverable: false, name: "my pc", shareMode: "read", port: 45872 },
  );
  assert.throws(() => validatePeerSettingsPatch({ shareMode: "write" }), /共享模式/);
  assert.throws(() => validatePeerSettingsPatch({ port: 0 }), /端口/);
});
