import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  HOST_PROTOCOL,
  HOST_VERSION,
  buildSpawnSpec,
  hostCapabilities,
  killProcessTree,
  refreshManagedHarnessPath,
  resolveCommandOnPath,
} from "../host/host.mjs";

test("HOST_PROTOCOL is 2", () => {
  assert.equal(HOST_PROTOCOL, 2);
});

test("HOST_VERSION is 0.8.0", () => {
  assert.equal(HOST_VERSION, "0.8.0");
});

test("resolveCommandOnPath finds bare commands on a POSIX PATH", () => {
  const files = new Set(["/usr/local/bin/dsh", "/opt/bin/tool"]);
  assert.equal(
    resolveCommandOnPath("dsh", {
      platform: "linux",
      envPath: "/usr/bin:/usr/local/bin:/opt/bin",
      exists: (candidate) => files.has(candidate),
      cwd: "/work",
    }),
    "/usr/local/bin/dsh",
  );
  assert.equal(
    resolveCommandOnPath("tool", {
      platform: "darwin",
      envPath: "/opt/bin",
      exists: (candidate) => files.has(candidate),
      cwd: "/work",
    }),
    "/opt/bin/tool",
  );
});

test("resolveCommandOnPath resolves path-like commands against cwd on POSIX", () => {
  const files = new Set(["/work/tools/run", "/opt/app/bin/dsh"]);
  assert.equal(
    resolveCommandOnPath("./tools/run", {
      platform: "linux",
      envPath: "",
      exists: (candidate) => files.has(candidate),
      cwd: "/work",
    }),
    "/work/tools/run",
  );
  assert.equal(
    resolveCommandOnPath("/opt/app/bin/dsh", {
      platform: "linux",
      envPath: "",
      exists: (candidate) => files.has(candidate),
      cwd: "/work",
    }),
    "/opt/app/bin/dsh",
  );
  assert.equal(
    resolveCommandOnPath("./missing", {
      platform: "linux",
      envPath: "/opt/app/bin",
      exists: (candidate) => files.has(candidate),
      cwd: "/work",
    }),
    null,
  );
});

test("resolveCommandOnPath can skip directories / non-executable candidates", () => {
  const envPath = "/opt/bin:/usr/local/bin";
  assert.equal(
    resolveCommandOnPath("agent", {
      platform: "linux",
      envPath,
      exists: () => true,
      isFile: (candidate) => candidate === "/opt/bin/agent",
      cwd: "/work",
    }),
    "/opt/bin/agent",
  );
  const bare = resolveCommandOnPath("agent", {
    platform: "linux",
    envPath,
    exists: () => true,
    isFile: () => false,
    cwd: "/work",
  });
  assert.equal(bare, null, "a directory or non-executable candidate is not a runnable command");
});

test("resolveCommandOnPath is pure: it returns null instead of falling back to bash/sh", () => {
  // `sh` exists on this machine, but the injected PATH does not contain it and
  // the helper must not consult a login shell (which is unavailable on Windows).
  assert.equal(resolveCommandOnPath("sh", { platform: "linux", envPath: "/definitely/not/here", exists: () => false }), null);
  assert.equal(resolveCommandOnPath("sh", { platform: "linux", envPath: "/definitely/not/here" }), null);
});

test("resolveCommandOnPath splits PATH by semicolons and resolves PATHEXT on win32", () => {
  const files = new Set(["C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd", "C:\\Program Files\\nodejs\\node.exe"]);
  // Default PATHEXT finds npm's .cmd shim even though env.PATHEXT is unset.
  assert.equal(
    resolveCommandOnPath("dsh", {
      platform: "win32",
      envPath: "C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd",
  );
  // Directories are searched in order; a miss in the first continues to the next.
  assert.equal(
    resolveCommandOnPath("node", {
      platform: "win32",
      envPath: "C:\\nope;C:\\Program Files\\nodejs",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\Program Files\\nodejs\\node.exe",
  );
  assert.equal(
    resolveCommandOnPath("missing", {
      platform: "win32",
      envPath: "C:\\Windows;C:\\Program Files\\nodejs",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    null,
  );
});

test("resolveCommandOnPath honors PATHEXT order and skips unlisted extensions on win32", () => {
  const files = new Set(["C:\\tools\\tool.exe", "C:\\tools\\tool.cmd"]);
  assert.equal(
    resolveCommandOnPath("tool", {
      platform: "win32",
      envPath: "C:\\tools",
      env: { PATHEXT: ".EXE;.CMD" },
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\tools\\tool.exe",
  );
  assert.equal(
    resolveCommandOnPath("tool", {
      platform: "win32",
      envPath: "C:\\tools",
      env: { PATHEXT: ".CMD;.EXE" },
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\tools\\tool.cmd",
  );
  assert.equal(
    resolveCommandOnPath("tool", {
      platform: "win32",
      envPath: "C:\\tools",
      env: { PATHEXT: ".EXE" },
      exists: (candidate) => candidate.endsWith(".cmd"),
      cwd: "C:\\work",
    }),
    null,
  );
});

test("resolveCommandOnPath prefers the Windows shim over npm's extensionless sh shim", () => {
  // npm installs both `dsh` (a sh script) and `dsh.cmd`; spawning the
  // extensionless file fails with ENOENT on Windows, so PATHEXT must win.
  const files = new Set(["C:\\Users\\me\\AppData\\Roaming\\npm\\dsh", "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd"]);
  assert.equal(
    resolveCommandOnPath("dsh", {
      platform: "win32",
      envPath: "C:\\Users\\me\\AppData\\Roaming\\npm",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd",
  );
  // If only the extensionless file exists, it is still returned as a fallback.
  assert.equal(
    resolveCommandOnPath("dsh", {
      platform: "win32",
      envPath: "C:\\Users\\me\\AppData\\Roaming\\npm",
      exists: (candidate) => candidate === "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh",
      cwd: "C:\\work",
    }),
    "C:\\Users\\me\\AppData\\Roaming\\npm\\dsh",
  );
});

test("resolveCommandOnPath resolves absolute/relative paths and applies PATHEXT when extensionless on win32", () => {
  const files = new Set(["C:\\tools\\mytool.cmd", "C:\\work\\bin\\helper.exe", "C:\\tools\\exact.exe"]);
  assert.equal(
    resolveCommandOnPath("C:\\tools\\mytool", {
      platform: "win32",
      envPath: "",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\tools\\mytool.cmd",
  );
  assert.equal(
    resolveCommandOnPath("bin\\helper", {
      platform: "win32",
      envPath: "",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\work\\bin\\helper.exe",
  );
  assert.equal(
    resolveCommandOnPath("C:\\tools\\exact.exe", {
      platform: "win32",
      envPath: "",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    "C:\\tools\\exact.exe",
  );
  assert.equal(
    resolveCommandOnPath("C:\\tools\\missing", {
      platform: "win32",
      envPath: "C:\\tools",
      exists: (candidate) => files.has(candidate),
      cwd: "C:\\work",
    }),
    null,
  );
});

test("buildSpawnSpec passes through unchanged on non-win32 platforms", () => {
  const args = ["-e", "console.log(1)"];
  const posix = buildSpawnSpec("/usr/bin/node", args, { platform: "linux" });
  assert.equal(posix.file, "/usr/bin/node");
  assert.deepEqual(posix.args, args);
  assert.equal(posix.args, args, "non-win32 returns the original args array");
  // A .cmd path is not wrapped when not on Windows.
  assert.deepEqual(buildSpawnSpec("C:\\npm\\dsh.cmd", ["--profile", "acp"], { platform: "darwin" }), {
    file: "C:\\npm\\dsh.cmd",
    args: ["--profile", "acp"],
  });
});

test("buildSpawnSpec spawns plain executables directly on win32", () => {
  assert.deepEqual(buildSpawnSpec("C:\\Program Files\\nodejs\\node.exe", ["--version"], { platform: "win32" }), {
    file: "C:\\Program Files\\nodejs\\node.exe",
    args: ["--version"],
  });
  assert.deepEqual(buildSpawnSpec("dsh.exe", [], { platform: "win32", comspec: "C:\\Windows\\System32\\cmd.exe" }), {
    file: "dsh.exe",
    args: [],
  });
});

test("buildSpawnSpec routes .cmd/.bat through cmd.exe /d /s /c with a quoted command line on win32", () => {
  const spec = buildSpawnSpec("C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd", ["--profile", "acp"], {
    platform: "win32",
    comspec: "C:\\Windows\\System32\\cmd.exe",
  });
  assert.equal(spec.file, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(spec.args.length, 4);
  assert.deepEqual(spec.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(spec.args[3], '""C:\\Users\\me\\AppData\\Roaming\\npm\\dsh.cmd" --profile acp"');

  // .BAT matches case-insensitively and defaults to cmd.exe when ComSpec is unset.
  const savedComspec = process.env.ComSpec;
  delete process.env.ComSpec;
  try {
    const bat = buildSpawnSpec("C:\\bin\\run.BAT", [], { platform: "win32" });
    assert.equal(bat.file, "cmd.exe");
    assert.deepEqual(bat.args, ["/d", "/s", "/c", '""C:\\bin\\run.BAT""']);
  } finally {
    if (savedComspec === undefined) delete process.env.ComSpec;
    else process.env.ComSpec = savedComspec;
  }
});

test("buildSpawnSpec quotes spaced and special-character arguments for cmd.exe", () => {
  const spec = buildSpawnSpec("C:\\tools\\agent.cmd", ["--cwd", "C:\\My Projects\\ws", "--flag=a&b", 'say "hi"'], {
    platform: "win32",
  });
  assert.deepEqual(spec.args, [
    "/d",
    "/s",
    "/c",
    '""C:\\tools\\agent.cmd" --cwd "C:\\My Projects\\ws" "--flag=a&b" "say \\"hi\\"""',
  ]);

  // Empty arguments stay visible as an explicitly quoted empty string.
  const empty = buildSpawnSpec("C:\\tools\\x.cmd", ["", "plain"], { platform: "win32" });
  assert.equal(empty.args[3], '""C:\\tools\\x.cmd" "" plain"');
});

test("hostCapabilities reports platform-specific capabilities", () => {
  assert.deepEqual(hostCapabilities({ platform: "win32" }), {
    localExec: { shell: "powershell" },
    clientBridge: true,
    promptAttachments: true,
    harnessInstall: true,
    harnessAuth: true,
    harnessCredentials: true,
    sessionContinue: true,
    processTreeKill: true,
    mount: false,
    workspaceGit: true,
    workspaceGitRefs: true,
    workspaceGitTurns: true,
    workspaceGitLocations: true,
  });
  // sshfs on a Windows host does not make mounts available.
  assert.equal(hostCapabilities({ platform: "win32", hasSshfs: true }).mount, false);

  assert.deepEqual(hostCapabilities({ platform: "linux", hasSshfs: true }), {
    localExec: { shell: "bash" },
    clientBridge: true,
    promptAttachments: true,
    harnessInstall: true,
    harnessAuth: true,
    harnessCredentials: true,
    sessionContinue: true,
    processTreeKill: true,
    mount: true,
    workspaceGit: true,
    workspaceGitRefs: true,
    workspaceGitTurns: true,
    workspaceGitLocations: true,
  });
  assert.equal(hostCapabilities({ platform: "linux", hasSshfs: false }).mount, false);
  assert.equal(hostCapabilities({ platform: "linux" }).mount, false);
  assert.equal(hostCapabilities({ platform: "darwin", hasSshfs: true }).mount, false);
  assert.equal(hostCapabilities({ platform: "darwin" }).mount, false);
});

test("killProcessTree sends SIGTERM on POSIX", () => {
  const signals = [];
  const proc = { pid: 4242, kill: (signal) => signals.push(signal) };
  assert.equal(killProcessTree(proc, { platform: "linux" }), true);
  assert.deepEqual(signals, ["SIGTERM"]);

  // No shelling out to taskkill on POSIX.
  assert.equal(
    killProcessTree({ pid: 1, kill: () => signals.push("darwin") }, { platform: "darwin", spawnTaskkill: () => assert.fail("must not call taskkill") }),
    true,
  );
  assert.deepEqual(signals, ["SIGTERM", "darwin"]);
});

test("killProcessTree kills the whole process tree with taskkill /pid <pid> /T /F on win32", () => {
  const calls = [];
  const spawnTaskkill = (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0 };
  };
  const proc = {
    pid: 1234,
    kill: () => assert.fail("win32 must use taskkill instead of proc.kill"),
  };
  assert.equal(killProcessTree(proc, { platform: "win32", spawnTaskkill }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "taskkill");
  assert.deepEqual(calls[0].args, ["/pid", "1234", "/T", "/F"]);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.stdio, "ignore");
  assert.equal(calls[0].options.timeout, 5000);
});

test("killProcessTree skips taskkill without a pid and swallows spawn/kill failures", () => {
  let spawned = 0;
  const spawnTaskkill = () => {
    spawned += 1;
  };
  assert.equal(killProcessTree(null, { platform: "win32", spawnTaskkill }), false);
  assert.equal(killProcessTree(undefined, { platform: "linux" }), false);
  // A proc without a pid cannot be matched by taskkill.
  assert.equal(killProcessTree({ pid: 0, kill: () => {} }, { platform: "win32", spawnTaskkill }), false);
  assert.equal(killProcessTree({ kill: () => {} }, { platform: "win32", spawnTaskkill }), false);
  assert.equal(spawned, 0);

  assert.equal(
    killProcessTree(
      { pid: 7 },
      {
        platform: "win32",
        spawnTaskkill: () => {
          throw new Error("taskkill missing");
        },
      },
    ),
    false,
  );
  assert.equal(
    killProcessTree(
      {
        kill: () => {
          throw new Error("ESRCH");
        },
      },
      { platform: "linux" },
    ),
    false,
  );
});

test("refreshManagedHarnessPath prepends managed bins and removes stale entries on the local filesystem", () => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-managed-path-"));
  try {
    const binA = join(root, "official.harness-fake", "fake-harness", "node_modules", ".bin");
    const binB = join(root, "official.harness-other", "other", "node_modules", ".bin");
    mkdirSync(binA, { recursive: true });
    mkdirSync(binB, { recursive: true });
    const env = { PATH: ["/usr/local/bin", "/usr/bin"].join(delimiter) };

    const first = refreshManagedHarnessPath({ env, rootDir: root });
    assert.deepEqual(first, [binA, binB].sort());
    assert.equal(env.PATH, [...[binA, binB].sort(), "/usr/local/bin", "/usr/bin"].join(delimiter));

    // Repeated refresh does not duplicate managed entries.
    refreshManagedHarnessPath({ env, rootDir: root });
    assert.equal(env.PATH, [...[binA, binB].sort(), "/usr/local/bin", "/usr/bin"].join(delimiter));

    // Only directories belonging to currently registered harnesses are
    // prepended; stale installs stay on disk but no longer shadow commands.
    const filteredEnv = { PATH: ["/usr/local/bin", "/usr/bin"].join(delimiter) };
    const filtered = refreshManagedHarnessPath({
      env: filteredEnv,
      rootDir: root,
      managedHarnessKeys: new Set(["official.harness-other/other"]),
    });
    assert.deepEqual(filtered, [binB]);
    assert.equal(filteredEnv.PATH, [binB, "/usr/local/bin", "/usr/bin"].join(delimiter));

    // Removed installs disappear from PATH; unrelated entries are kept.
    rmSync(binA, { recursive: true, force: true });
    const second = refreshManagedHarnessPath({ env, rootDir: root });
    assert.deepEqual(second, [binB]);
    assert.equal(env.PATH, [binB, "/usr/local/bin", "/usr/bin"].join(delimiter));

    // Stale managed entries under the root are dropped even if not tracked.
    const stale = join(root, "old.plugin", "old-harness", "node_modules", ".bin");
    env.PATH = ["/usr/bin", stale, "/bin"].join(delimiter);
    refreshManagedHarnessPath({ env, rootDir: root, managedBinDirs: [] });
    assert.equal(env.PATH, ["/usr/bin", "/bin"].join(delimiter));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("refreshManagedHarnessPath handles Windows Path/PATH keys, semicolons and stale entries", () => {
  const rootDir = "C:\\Users\\me\\.acp-remote\\harness-tools";
  const dirA = `${rootDir}\\official.harness-fake\\fake-harness\\node_modules\\.bin`;
  const dirB = `${rootDir}\\official.harness-other\\other\\node_modules\\.bin`;
  const stale = `${rootDir}\\old.plugin\\old-harness\\node_modules\\.bin`;
  const env = { Path: `C:\\Windows;${stale};C:\\Tools` };

  const current = refreshManagedHarnessPath({
    env,
    platform: "win32",
    rootDir,
    managedBinDirs: [dirA, dirB],
  });
  assert.deepEqual(current, [dirA, dirB]);
  assert.equal(env.Path, [dirA, dirB, "C:\\Windows", "C:\\Tools"].join(";"));
  assert.equal(env.PATH, undefined);

  // Repeated refresh removes the previous managed entries before re-adding.
  refreshManagedHarnessPath({ env, platform: "win32", rootDir, managedBinDirs: [dirB] });
  assert.equal(env.Path, [dirB, "C:\\Windows", "C:\\Tools"].join(";"));

  // An uppercase PATH key is honored and not duplicated as Path.
  const upper = { PATH: `C:\\Windows;${stale}` };
  refreshManagedHarnessPath({ env: upper, platform: "win32", rootDir, managedBinDirs: [dirA] });
  assert.equal(upper.PATH, [dirA, "C:\\Windows"].join(";"));
  assert.equal(upper.Path, undefined);
});
