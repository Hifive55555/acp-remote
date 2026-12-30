// Unit tests for electron/lib/platform.mjs. All pure helpers are exercised on
// any OS by injecting `platform`, `exists`, `cwd` and `env`; process/terminate
// tests use real POSIX children where available and fake children on win32.
// Run on Linux even though the win32 branches use path.win32 semantics.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  clientCapabilities,
  defaultShellName,
  isPathInside,
  isWindows,
  resolveCommand,
  resolveWorkspacePath,
  shellInvocation,
  splitPathList,
  terminateProcessTree,
} from "../electron/lib/platform.mjs";

/** Build an injected `exists` predicate from a list of paths. */
function makeExists(files, { caseInsensitive = false } = {}) {
  const set = new Set(caseInsensitive ? files.map((file) => file.toLowerCase()) : files);
  return (candidate) => set.has(caseInsensitive ? candidate.toLowerCase() : candidate);
}

test("isWindows, defaultShellName and shellInvocation per platform", () => {
  assert.equal(isWindows("win32"), true);
  assert.equal(isWindows("linux"), false);
  assert.equal(isWindows("darwin"), false);

  assert.equal(defaultShellName("win32"), "powershell");
  assert.equal(defaultShellName("linux"), "bash");
  assert.equal(defaultShellName("darwin"), "bash");

  assert.deepEqual(shellInvocation("Get-ChildItem", { platform: "win32" }), {
    file: "powershell.exe",
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Get-ChildItem"],
  });
  assert.deepEqual(shellInvocation("pwd", { platform: "linux" }), {
    file: "bash",
    args: ["-lc", "pwd"],
  });
  assert.deepEqual(shellInvocation("pwd", { platform: "darwin" }), {
    file: "bash",
    args: ["-lc", "pwd"],
  });
});

test("splitPathList uses ; on win32 and : elsewhere, dropping empty entries", () => {
  assert.deepEqual(splitPathList("C:\\Windows;C:\\Tools;;D:\\Bin;", "win32"), [
    "C:\\Windows",
    "C:\\Tools",
    "D:\\Bin",
  ]);
  assert.deepEqual(splitPathList("/usr/local/bin:/usr/bin::/bin:", "linux"), [
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ]);
  assert.deepEqual(splitPathList("", "linux"), []);
  assert.deepEqual(splitPathList(undefined, "win32"), []);
});

test("resolveCommand finds bare commands on POSIX via PATH", () => {
  const exists = makeExists(["/usr/local/bin/git", "/usr/bin/node", "/opt/only-there/tool", "/proj/node_modules/.bin/tool"]);
  assert.equal(resolveCommand("git", { platform: "linux", envPath: "/usr/local/bin:/usr/bin", exists }), "/usr/local/bin/git");
  assert.equal(resolveCommand("node", { platform: "linux", envPath: "/usr/local/bin:/usr/bin", exists }), "/usr/bin/node");
  assert.equal(resolveCommand("missing", { platform: "linux", envPath: "/usr/local/bin:/usr/bin", exists }), null);
  assert.equal(resolveCommand("", { platform: "linux", envPath: "/usr/bin", exists }), null);

  // PATH entries may be relative to cwd; the injected cwd is honored.
  assert.equal(
    resolveCommand("tool", { platform: "linux", envPath: "node_modules/.bin:/usr/bin", cwd: "/proj", exists }),
    "/proj/node_modules/.bin/tool",
  );
  assert.equal(
    resolveCommand("tool", { platform: "linux", envPath: "/opt/only-there", exists }),
    "/opt/only-there/tool",
  );
  // Without an explicit envPath, PATH is read from the injected env.
  assert.equal(
    resolveCommand("tool", { platform: "linux", env: { PATH: "/proj/node_modules/.bin:/usr/bin" }, cwd: "/proj", exists }),
    "/proj/node_modules/.bin/tool",
  );
});

test("resolveCommand resolves explicit POSIX paths against cwd", () => {
  const exists = makeExists(["/opt/tools/run", "/work/scripts/build.sh"]);
  assert.equal(
    resolveCommand("/opt/tools/run", { platform: "linux", cwd: "/work", exists }),
    "/opt/tools/run",
  );
  assert.equal(
    resolveCommand("./scripts/build.sh", { platform: "linux", cwd: "/work", exists }),
    "/work/scripts/build.sh",
  );
  assert.equal(
    resolveCommand("scripts/build.sh", { platform: "linux", cwd: "/work", exists }),
    "/work/scripts/build.sh",
  );
  assert.equal(resolveCommand("/opt/tools/nope", { platform: "linux", cwd: "/work", exists }), null);
});

test("resolveCommand does not apply PATHEXT on POSIX", () => {
  const exists = makeExists(["/usr/local/bin/tool.exe", "/usr/local/bin/tool"]);
  assert.equal(
    resolveCommand("tool.exe", { platform: "linux", envPath: "/usr/local/bin", env: { PATHEXT: ".EXE" }, exists }),
    "/usr/local/bin/tool.exe",
  );
  // A bare name only matches the exact name on POSIX, never a PATHEXT variant.
  assert.equal(resolveCommand("tool", { platform: "linux", envPath: "/usr/local/bin", env: { PATHEXT: ".EXE" }, exists }), "/usr/local/bin/tool");
  const onlyExe = makeExists(["/usr/local/bin/tool.exe"]);
  assert.equal(resolveCommand("tool", { platform: "linux", envPath: "/usr/local/bin", env: { PATHEXT: ".EXE" }, exists: onlyExe }), null);
});

test("resolveCommand finds bare commands on win32 via ; PATH and PATHEXT", () => {
  const cwd = "C:\\Work";
  const exists = makeExists(
    ["C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd", "C:\\Windows\\System32\\cmd.exe", "C:\\Tools\\run.bat"],
    { caseInsensitive: true },
  );
  const env = { PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const envPath = "C:\\Windows\\System32;C:\\Users\\me\\AppData\\Roaming\\npm;C:\\Tools";
  assert.equal(resolveCommand("dsh", { platform: "win32", cwd, envPath, env, exists }), "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd");
  assert.equal(resolveCommand("cmd", { platform: "win32", cwd, envPath, env, exists }), "C:\\Windows\\System32\\cmd.exe");
  assert.equal(resolveCommand("run", { platform: "win32", cwd, envPath, env, exists }), "C:\\Tools\\run.bat");
  assert.equal(resolveCommand("missing", { platform: "win32", cwd, envPath, env, exists }), null);

  // Without PATHEXT in env, the default .COM;.EXE;.BAT;.CMD list applies.
  assert.equal(
    resolveCommand("dsh", { platform: "win32", cwd, envPath, env: {}, exists }),
    "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd",
  );
});

test("resolveCommand prefers earlier PATHEXT entries and exact names on win32", () => {
  const cwd = "C:\\Work";
  const envPath = "C:\\Bin";
  const both = makeExists(["C:\\Bin\\tool.exe", "C:\\Bin\\tool.cmd", "C:\\Bin\\tool.bat"], { caseInsensitive: true });

  // Default PATHEXT order picks .exe ahead of .cmd.
  assert.equal(
    resolveCommand("tool", { platform: "win32", cwd, envPath, env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" }, exists: both }),
    "C:\\Bin\\tool.exe",
  );
  // Reordering PATHEXT changes the winner.
  assert.equal(
    resolveCommand("tool", { platform: "win32", cwd, envPath, env: { PATHEXT: ".CMD;.EXE" }, exists: both }),
    "C:\\Bin\\tool.cmd",
  );
  // PATHEXT wins over an extensionless file with the same name: npm installs an
  // extensionless sh shim (`dsh`) next to `dsh.cmd`, and the shim cannot be
  // spawned on Windows. cmd.exe resolves bare names the same way.
  const withExact = makeExists(["C:\\Bin\\tool", "C:\\Bin\\tool.exe"], { caseInsensitive: true });
  assert.equal(
    resolveCommand("tool", { platform: "win32", cwd, envPath, env: { PATHEXT: ".EXE" }, exists: withExact }),
    "C:\\Bin\\tool.exe",
  );
  // When only the extensionless file exists it is still returned (explicit
  // extensionless executables keep working).
  const exactOnly = makeExists(["C:\\Bin\\tool"], { caseInsensitive: true });
  assert.equal(
    resolveCommand("tool", { platform: "win32", cwd, envPath, env: { PATHEXT: ".EXE" }, exists: exactOnly }),
    "C:\\Bin\\tool",
  );
  // Lowercase extension candidates are tried as well (PATHEXT is usually uppercase).
  const lower = makeExists(["C:\\Bin\\tool.exe"]);
  assert.equal(
    resolveCommand("tool", { platform: "win32", cwd, envPath, env: { PATHEXT: ".EXE" }, exists: lower }),
    "C:\\Bin\\tool.exe",
  );
});

test("resolveCommand handles win32 explicit and relative paths with PATHEXT", () => {
  const cwd = "C:\\Work";
  const env = { PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const exists = makeExists(
    ["C:\\Tools\\mytool.cmd", "C:\\Tools\\exact.exe", "C:\\Work\\bin\\app.cmd", "C:\\Work\\scripts\\run.cmd"],
    { caseInsensitive: true },
  );

  // Absolute path without extension: PATHEXT suffixes are appended.
  assert.equal(resolveCommand("C:\\Tools\\mytool", { platform: "win32", cwd, env, exists }), "C:\\Tools\\mytool.cmd");
  assert.equal(resolveCommand("C:\\Tools\\exact", { platform: "win32", cwd, env, exists }), "C:\\Tools\\exact.exe");
  // Absolute path with an extension is used exactly as given.
  assert.equal(resolveCommand("C:\\Tools\\exact.exe", { platform: "win32", cwd, env, exists }), "C:\\Tools\\exact.exe");
  assert.equal(resolveCommand("C:\\Tools\\nope", { platform: "win32", cwd, env, exists }), null);
  // Relative paths resolve against cwd.
  assert.equal(resolveCommand("bin\\app", { platform: "win32", cwd, env, exists }), "C:\\Work\\bin\\app.cmd");
  assert.equal(resolveCommand("scripts/run.cmd", { platform: "win32", cwd, env, exists }), "C:\\Work\\scripts\\run.cmd");
  // Relative PATH entries also resolve against cwd.
  assert.equal(
    resolveCommand("app", { platform: "win32", cwd, envPath: "bin", env, exists }),
    "C:\\Work\\bin\\app.cmd",
  );
});

test("isPathInside enforces POSIX workspace boundaries", () => {
  const opts = { platform: "linux" };
  assert.equal(isPathInside("/work", "/work", opts), true);
  assert.equal(isPathInside("/work/", "/work/a/b", opts), true);
  assert.equal(isPathInside("/work", "/work/a/../b", opts), true);
  assert.equal(isPathInside("/work", "/work/..hidden", opts), true);
  assert.equal(isPathInside("/work", "/work/../other", opts), false);
  assert.equal(isPathInside("/work", "/workspace", opts), false);
  assert.equal(isPathInside("/work", "/", opts), false);
  assert.equal(isPathInside("/work", "/work2/other", opts), false);
});

test("isPathInside handles Windows drives, case and traversal", () => {
  const opts = { platform: "win32" };
  assert.equal(isPathInside("C:\\Root", "C:\\Root", opts), true);
  assert.equal(isPathInside("C:\\Root\\", "c:\\root\\", opts), true);
  assert.equal(isPathInside("C:\\Root", "C:\\Root\\sub\\file.txt", opts), true);
  // Windows paths are case-insensitive.
  assert.equal(isPathInside("C:\\Root", "c:\\root\\Sub\\FILE.txt", opts), true);
  assert.equal(isPathInside("c:\\root", "C:\\Root\\sub", opts), true);
  // A different drive is never inside, even with the same suffix.
  assert.equal(isPathInside("C:\\Root", "D:\\other", opts), false);
  assert.equal(isPathInside("C:\\Root", "D:\\Root\\sub", opts), false);
  // `..` escapes and sibling prefixes are outside.
  assert.equal(isPathInside("C:\\Root", "C:\\Root\\..\\Other", opts), false);
  assert.equal(isPathInside("C:\\Root", "c:\\root\\..\\other", opts), false);
  assert.equal(isPathInside("C:\\Root", "C:\\Root2\\sub", opts), false);
  // `..` that resolves back inside is allowed.
  assert.equal(isPathInside("C:\\Root", "C:\\Root\\..\\Root\\sub", opts), true);
});

test("resolveWorkspacePath confines POSIX paths with existing Chinese errors", () => {
  const root = "/home/user/work";
  assert.equal(resolveWorkspacePath(root, "notes/a.txt", { platform: "linux" }), "/home/user/work/notes/a.txt");
  assert.equal(resolveWorkspacePath(root, "./a/../b.txt", { platform: "linux" }), "/home/user/work/b.txt");
  assert.equal(resolveWorkspacePath(root, ".", { platform: "linux", allowRoot: true }), root);
  assert.equal(resolveWorkspacePath(root, root, { platform: "linux", allowRoot: true }), root);

  assert.throws(() => resolveWorkspacePath(root, ".", { platform: "linux" }), {
    message: "路径不能是工作区根目录",
  });
  assert.throws(() => resolveWorkspacePath(root, root, { platform: "linux" }), {
    message: "路径不能是工作区根目录",
  });
  assert.throws(() => resolveWorkspacePath(root, "../outside.txt", { platform: "linux" }), {
    message: "路径超出工作区范围: ../outside.txt",
  });
  assert.throws(() => resolveWorkspacePath(root, "/etc/passwd", { platform: "linux" }), {
    message: "路径超出工作区范围: /etc/passwd",
  });
  assert.throws(() => resolveWorkspacePath(root, 42, { platform: "linux" }), {
    message: "path 必须是字符串",
  });
});

test("resolveWorkspacePath confines Windows paths including cross-drive absolutes", () => {
  const root = "C:\\Workspace";
  const opts = { platform: "win32" };
  assert.equal(resolveWorkspacePath(root, "src\\app.js", opts), "C:\\Workspace\\src\\app.js");
  assert.equal(resolveWorkspacePath(root, "src/app.js", opts), "C:\\Workspace\\src\\app.js");
  assert.equal(resolveWorkspacePath(root, ".", { ...opts, allowRoot: true }), root);
  assert.equal(resolveWorkspacePath(root, "C:\\Workspace", { ...opts, allowRoot: true }), root);
  // Absolute path on the same drive inside the workspace is allowed, even with
  // different casing or a `..` that resolves back inside.
  assert.doesNotThrow(() => resolveWorkspacePath(root, "c:\\workspace\\Sub", opts));
  assert.equal(
    resolveWorkspacePath(root, "C:\\Workspace\\..\\Workspace\\sub", opts),
    "C:\\Workspace\\sub",
  );

  assert.throws(() => resolveWorkspacePath(root, ".", opts), {
    message: "路径不能是工作区根目录",
  });
  assert.throws(() => resolveWorkspacePath(root, "..\\other", opts), {
    message: "路径超出工作区范围: ..\\other",
  });
  // Critical Windows case: an absolute path on another drive is outside, even
  // though it shares the workspace's trailing path components.
  assert.throws(() => resolveWorkspacePath(root, "D:\\other", opts), {
    message: "路径超出工作区范围: D:\\other",
  });
  assert.throws(() => resolveWorkspacePath(root, "D:\\Workspace\\sub", opts), {
    message: "路径超出工作区范围: D:\\Workspace\\sub",
  });
  assert.throws(() => resolveWorkspacePath(root, "C:\\Workspace2\\x", opts), {
    message: "路径超出工作区范围: C:\\Workspace2\\x",
  });
  assert.throws(() => resolveWorkspacePath(root, "/etc/passwd", opts), {
    message: "路径超出工作区范围: /etc/passwd",
  });
});

test("clientCapabilities reports shell and mount support per platform", () => {
  assert.deepEqual(clientCapabilities("win32"), {
    platform: "win32",
    localExec: { shell: "powershell" },
    mount: false,
    fileService: false,
    elicitation: { form: true },
    session: { compaction: {} },
  });
  assert.deepEqual(clientCapabilities("linux"), {
    platform: "linux",
    localExec: { shell: "bash" },
    mount: true,
    fileService: false,
    elicitation: { form: true },
    session: { compaction: {} },
  });
  assert.deepEqual(clientCapabilities("darwin"), {
    platform: "darwin",
    localExec: { shell: "bash" },
    mount: true,
    fileService: false,
    elicitation: { form: true },
    session: { compaction: {} },
  });
});

test("terminateProcessTree kills a real child on POSIX", { skip: process.platform === "win32" }, async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const spawned = new Promise((resolveSpawn) => child.once("spawn", resolveSpawn));
  const closed = new Promise((resolveClose) => child.once("close", resolveClose));
  await spawned;
  await terminateProcessTree(child, { platform: "linux" });
  await closed;
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, "SIGKILL");
});

/** Put a fake `taskkill` first on PATH for POSIX-host tests of the win32 branch. */
function installFakeTaskkill(t, body) {
  const dir = mkdtempSync(join(tmpdir(), "acp-platform-taskkill-"));
  const script = join(dir, "taskkill");
  writeFileSync(script, `#!/bin/sh\n${body}\n`);
  chmodSync(script, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${previousPath ?? ""}`;
  t.after(() => {
    process.env.PATH = previousPath;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("terminateProcessTree runs taskkill /pid <pid> /T /F on win32", { skip: process.platform === "win32" }, async (t) => {
  const dir = installFakeTaskkill(t, "printf '%s\\n' \"$@\" > \"$ACP_FAKE_TASKKILL_LOG\"");
  const log = join(dir, "args.txt");
  const previousLog = process.env.ACP_FAKE_TASKKILL_LOG;
  process.env.ACP_FAKE_TASKKILL_LOG = log;
  t.after(() => {
    if (previousLog === undefined) delete process.env.ACP_FAKE_TASKKILL_LOG;
    else process.env.ACP_FAKE_TASKKILL_LOG = previousLog;
  });

  let killed = false;
  const fakeChild = {
    pid: 4321,
    kill() {
      killed = true;
    },
  };
  await terminateProcessTree(fakeChild, { platform: "win32", waitMs: 2000 });
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["/pid", "4321", "/T", "/F"]);
  // taskkill succeeded, so no fallback to child.kill() is needed.
  assert.equal(killed, false);
});

test("terminateProcessTree resolves after waitMs when taskkill hangs", { skip: process.platform === "win32" }, async (t) => {
  const dir = installFakeTaskkill(t, 'printf \'%s\' "$$" > "$ACP_FAKE_TASKKILL_PID"\nsleep 1');
  const pidFile = join(dir, "taskkill.pid");
  const previousPidFile = process.env.ACP_FAKE_TASKKILL_PID;
  process.env.ACP_FAKE_TASKKILL_PID = pidFile;
  t.after(() => {
    if (previousPidFile === undefined) delete process.env.ACP_FAKE_TASKKILL_PID;
    else process.env.ACP_FAKE_TASKKILL_PID = previousPidFile;
  });

  let killed = false;
  const fakeChild = {
    pid: 4322,
    kill() {
      killed = true;
    },
  };
  const started = Date.now();
  await terminateProcessTree(fakeChild, { platform: "win32", waitMs: 80 });
  const elapsed = Date.now() - started;
  // The spawned taskkill sleeps for 1s and never closes on its own; the waitMs
  // bound (80ms) must win well before that.
  assert.ok(elapsed >= 40 && elapsed < 800, `expected waitMs bound, got ${elapsed}ms`);
  // The taskkill spawn did not fail, so the fallback is not invoked.
  assert.equal(killed, false);

  // Clean up the lingering fake taskkill so the test process can exit promptly.
  let pid = 0;
  for (let i = 0; i < 30 && !pid; i++) {
    try {
      pid = Number(readFileSync(pidFile, "utf8").trim()) || 0;
    } catch {
      /* not written yet */
    }
    if (!pid) await new Promise((r) => setTimeout(r, 10));
  }
  if (pid) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});

test("terminateProcessTree falls back to child.kill and never rejects", async () => {
  // win32 child without a pid: no taskkill, immediate fallback to kill().
  let killed = false;
  await terminateProcessTree(
    {
      pid: undefined,
      kill() {
        killed = true;
      },
    },
    { platform: "win32", waitMs: 50 },
  );
  assert.equal(killed, true);

  // A throwing kill() is swallowed.
  await assert.doesNotReject(
    terminateProcessTree(
      {
        pid: undefined,
        kill() {
          throw new Error("kill failed");
        },
      },
      { platform: "win32", waitMs: 50 },
    ),
  );

  // POSIX branch: kill failures are swallowed too.
  await assert.doesNotReject(
    terminateProcessTree(
      {
        kill() {
          throw new Error("kill failed");
        },
      },
      { platform: "linux" },
    ),
  );
});

test("terminateProcessTree kills a real child tree on win32", { skip: process.platform !== "win32", timeout: 30000 }, async () => {
  // Parent node spawns a grandchild node and prints the grandchild pid.
  const parent = spawn(
    process.execPath,
    [
      "-e",
      "const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.stdout.write(String(c.pid));setInterval(()=>{},1000);",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const grandchildPid = await new Promise((resolve, reject) => {
    let text = "";
    parent.stdout.on("data", (chunk) => {
      text += chunk;
      if (/^\d+$/.test(text.trim())) resolve(Number(text.trim()));
    });
    parent.once("error", reject);
  });
  await terminateProcessTree(parent);
  // taskkill /T /F is synchronous in effect; give the OS a moment to reap.
  const deadline = Date.now() + 5000;
  let alive = true;
  while (Date.now() < deadline && alive) {
    try {
      process.kill(grandchildPid, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } catch {
      alive = false;
    }
  }
  assert.equal(alive, false, `grandchild ${grandchildPid} should be terminated with the tree`);
});
