// Tests for the Windows-aware bridge (computer A tools): shell selection,
// ACP_REMOTE_ON propagation, timeout tree kill, and path confinement.
// Runs without a real Windows machine: the win32 spawn target is checked by
// pointing runShellOnA at powershell.exe (missing on POSIX, so the spawn error
// names the shell that failed). Pure win32 path rules live in platform.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleBridgeRpc, runShellOnA } from "../electron/lib/bridge-a.mjs";
import { isPathInside, resolveWorkspacePath } from "../electron/lib/platform.mjs";

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "acp-bridge-win-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(root, "outside.txt"), "secret\n");
  return { root, workspace };
}

const escapeRe = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test(
  "runShellOnA uses the POSIX shell with cwd and ACP_REMOTE_ON=A",
  { skip: process.platform === "win32" },
  async () => {
    const { workspace } = makeWorkspace();
    const result = await runShellOnA({
      workspace,
      command: 'printf "on:%s\\npwd:%s\\n" "$ACP_REMOTE_ON" "$PWD"',
      timeoutMs: 5000,
    });
    assert.equal(result.isError, false);
    assert.match(result.text, /exit: 0/);
    assert.match(result.text, /on:A/);
    assert.match(result.text, new RegExp(`pwd:${escapeRe(workspace)}`));
  },
);

test("runShellOnA targets powershell.exe when platform is win32", async () => {
  const { workspace } = makeWorkspace();
  const result = await runShellOnA({
    workspace,
    command: "Write-Output 'acp-win32-ok'",
    timeoutMs: 10000,
    platform: "win32",
  });
  if (process.platform === "win32") {
    assert.equal(result.isError, false);
    assert.match(result.text, /exit: 0/);
    assert.match(result.text, /acp-win32-ok/);
  } else {
    // No powershell.exe here: the error must name the shell we tried to start.
    assert.equal(result.isError, true);
    assert.match(result.text, /^无法在电脑 A 上启动 powershell\.exe: /);
    assert.doesNotMatch(result.text, /bash/);
  }
});

test(
  "runShellOnA times out, kills the process tree and reports the timeout",
  { skip: process.platform === "win32" },
  async () => {
    const { workspace } = makeWorkspace();
    const started = Date.now();
    // `exec` replaces bash with sleep so the killed child is the process itself.
    const result = await runShellOnA({ workspace, command: "exec sleep 30", timeoutMs: 1000 });
    const elapsed = Date.now() - started;
    assert.equal(result.isError, true);
    assert.match(result.text, /命令超时（1000 ms）/);
    assert.ok(elapsed >= 2800 && elapsed < 6000, `unexpected timeout duration ${elapsed}ms`);
  },
);

test(
  "runShellOnA times out and kills the spawned process tree on win32",
  { skip: process.platform !== "win32", timeout: 30000 },
  async () => {
    const { workspace } = makeWorkspace();
    // PowerShell starts a child node process, records its PID, then sleeps.
    const command = [
      "$p = Start-Process -FilePath 'node' -ArgumentList '-e','setInterval(()=>{},1000)' -PassThru -WindowStyle Hidden",
      "Set-Content -Path 'child.pid' -Value $p.Id -Encoding ascii",
      "Start-Sleep -Seconds 30",
    ].join("; ");
    const started = Date.now();
    const result = await runShellOnA({ workspace, command, timeoutMs: 1000 });
    const elapsed = Date.now() - started;
    assert.equal(result.isError, true);
    assert.match(result.text, /命令超时（1000 ms）/);
    assert.ok(elapsed >= 2800 && elapsed < 12000, `unexpected timeout duration ${elapsed}ms`);
    const pid = Number(readFileSync(join(workspace, "child.pid"), "utf8").trim());
    assert.ok(pid > 0, "child pid should be recorded");
    // taskkill /T /F must also terminate the grandchild started by PowerShell.
    const deadline = Date.now() + 5000;
    let alive = true;
    while (Date.now() < deadline && alive) {
      try {
        process.kill(pid, 0);
        await new Promise((resolve) => setTimeout(resolve, 100));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, `grandchild ${pid} should be terminated with the tree`);
  },
);

test("bridge file tools reject traversal and absolute escapes", async () => {
  const { root, workspace } = makeWorkspace();
  const workspaceForBridge = () => workspace;

  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "../outside.txt" }, workspaceForBridge),
    /路径超出工作区范围: \.\.\/outside\.txt/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: "../escaped.txt", content: "x" }, workspaceForBridge),
    /路径超出工作区范围/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: join(root, "outside.txt") }, workspaceForBridge),
    /路径超出工作区范围/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: join(root, "abs-escape.txt"), content: "x" }, workspaceForBridge),
    /路径超出工作区范围/,
  );
  assert.equal(existsSync(join(root, "abs-escape.txt")), false);
  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "." }, workspaceForBridge),
    /路径不能是工作区根目录/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.listDir", { bridgeId: "x", path: ".." }, workspaceForBridge),
    /路径超出工作区范围/,
  );

  // Normal in-workspace reads/writes still work through the same helpers.
  await handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: "nested/ok.txt", content: "ok\n" }, workspaceForBridge);
  const read = await handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "nested/ok.txt" }, workspaceForBridge);
  assert.match(read.text, /1: ok/);
  const listed = await handleBridgeRpc("bridge.listDir", { bridgeId: "x", path: "nested" }, workspaceForBridge);
  assert.match(listed.text, /file ok\.txt/);
});

test("bridge file tools reject symlink escapes", { skip: process.platform === "win32" }, async () => {
  const { root, workspace } = makeWorkspace();
  const workspaceForBridge = () => workspace;
  symlinkSync(join(root, "outside.txt"), join(workspace, "link.txt"));
  mkdirSync(join(root, "outside-dir"));
  symlinkSync(join(root, "outside-dir"), join(workspace, "dirlink"), "dir");

  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "link.txt" }, workspaceForBridge),
    /路径通过符号链接超出了工作区范围/,
  );
  // Writes to new files under a symlinked directory are checked via the first
  // existing ancestor, so they cannot escape either.
  await assert.rejects(
    handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: "dirlink/new.txt", content: "x" }, workspaceForBridge),
    /路径通过符号链接超出了工作区范围/,
  );
  assert.equal(existsSync(join(root, "outside-dir", "new.txt")), false);

  // Symlinks that stay inside the workspace remain allowed.
  mkdirSync(join(workspace, "real"));
  writeFileSync(join(workspace, "real", "inside.txt"), "inside\n");
  symlinkSync(join(workspace, "real", "inside.txt"), join(workspace, "inside-link.txt"));
  const read = await handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "inside-link.txt" }, workspaceForBridge);
  assert.match(read.text, /1: inside/);
});

test("bridge file tools reject directory junction escapes on win32", { skip: process.platform !== "win32" }, async () => {
  const { root, workspace } = makeWorkspace();
  const workspaceForBridge = () => workspace;
  const outsideDir = join(root, "outside-dir");
  mkdirSync(outsideDir);
  writeFileSync(join(outsideDir, "secret.txt"), "secret\n");
  // Junctions can be created without admin rights, unlike file symlinks.
  symlinkSync(outsideDir, join(workspace, "junction"), "junction");
  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "junction/secret.txt" }, workspaceForBridge),
    /路径通过符号链接超出了工作区范围/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: "junction/new.txt", content: "x" }, workspaceForBridge),
    /路径通过符号链接超出了工作区范围/,
  );
  assert.equal(existsSync(join(outsideDir, "new.txt")), false);
});

test("win32 workspace helpers reject cross-drive and traversal paths", () => {
  const root = "C:\\Workspace";
  const opts = { platform: "win32" };
  assert.equal(isPathInside(root, "C:\\Workspace\\sub\\a.txt", opts), true);
  assert.equal(isPathInside(root, "D:\\Workspace\\sub\\a.txt", opts), false);
  assert.throws(() => resolveWorkspacePath(root, "..\\other", opts), {
    message: "路径超出工作区范围: ..\\other",
  });
  assert.throws(() => resolveWorkspacePath(root, "D:\\other", opts), {
    message: "路径超出工作区范围: D:\\other",
  });
  assert.throws(() => resolveWorkspacePath(root, ".", opts), {
    message: "路径不能是工作区根目录",
  });
});
