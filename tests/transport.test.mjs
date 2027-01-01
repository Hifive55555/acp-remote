import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InProcessConnection,
  OpenSshConnection,
  createConnection,
} from "../electron/lib/transport.mjs";
import { normalizeHostCapabilities } from "../electron/lib/host-client.mjs";
import {
  Controller,
  SHARED_MOUNT_HOST_REASON,
  SHARED_MOUNT_WINDOWS_REASON,
  sharedMountUnavailableReason,
} from "../electron/lib/controller.mjs";
import { clientCapabilities } from "../electron/lib/platform.mjs";
import {
  SSH_MISSING_MESSAGE,
  WINDOWS_SYSTEM_SSH_HINT,
  findSshBinary,
  isWindowsSystemSsh,
  localProfile,
  preferredWindowsSsh,
  probeServer,
  sshBinary,
  sshExec,
  sshSpawn,
} from "../electron/lib/ssh.mjs";

const WINDOWS_MOUNT_REASON =
  "Windows 客户端暂不支持把电脑 A 的工作区共享给服务器 B（需要电脑 A 提供 SSH/SFTP 服务）；请选择“仅 A 环境”，或把工作区放到服务器 B。";
const HOST_MOUNT_REASON =
  "服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）；请选择“仅 A 环境”，或把工作区放到服务器 B。";

function withEnv(t, key, value) {
  const previous = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

test("createConnection picks OpenSshConnection for remote profiles and InProcessConnection for localhost", () => {
  const manual = createConnection({
    id: "p1",
    mode: "manual",
    host: "10.0.0.5",
    port: 2222,
    user: "root",
  });
  assert.ok(manual instanceof OpenSshConnection);
  assert.equal(manual.kind, "ssh");
  assert.deepEqual(manual.dump(), {
    kind: "ssh",
    profileId: "p1",
    alias: null,
    host: "10.0.0.5",
  });

  const alias = createConnection({ id: "a1", mode: "alias", alias: "buildbox" });
  assert.ok(alias instanceof OpenSshConnection);
  assert.deepEqual(alias.dump(), {
    kind: "ssh",
    profileId: "a1",
    alias: "buildbox",
    host: null,
  });

  const local = createConnection(localProfile(), {
    nodePath: process.execPath,
    hostScriptPath: "/tmp/host.mjs",
  });
  assert.ok(local instanceof InProcessConnection);
  assert.equal(local.kind, "local");
  assert.deepEqual(local.dump(), {
    kind: "local",
    nodePath: process.execPath,
    hostScriptPath: "/tmp/host.mjs",
  });
});

test("InProcessConnection spawns local commands with merged environment", async () => {
  const conn = new InProcessConnection(process.execPath, {
    hostScriptPath: "/tmp/host.mjs",
    env: { ACP_TEST_PARENT: "parent" },
  });
  const child = conn.spawnLocal(
    process.execPath,
    [
      "-e",
      "process.stdout.write(JSON.stringify({ parent: process.env.ACP_TEST_PARENT, child: process.env.ACP_TEST_CHILD }))",
    ],
    { env: { ACP_TEST_CHILD: "child" } },
  );
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => (stdout += chunk));
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(stdout), { parent: "parent", child: "child" });
});

test("normalizeHostCapabilities handles v2, legacy and malformed hello results", () => {
  assert.deepEqual(
    normalizeHostCapabilities({
      protocol: 2,
      capabilities: {
        localExec: { shell: "powershell" },
        clientBridge: true,
        promptAttachments: true,
        processTreeKill: true,
        mount: false,
        harnessInstall: true,
        harnessAuth: true,
        harnessCredentials: true,
        sessionContinue: true,
        workspaceGit: true,
        workspaceGitRefs: true,
        workspaceGitTurns: true,
        workspaceGitLocations: true,
      },
    }),
    {
      protocol: 2,
      capabilities: {
        localExec: { shell: "powershell" },
        clientBridge: true,
        promptAttachments: true,
        processTreeKill: true,
        mount: false,
        harnessInstall: true,
        harnessAuth: true,
        harnessCredentials: true,
        sessionContinue: true,
        workspaceGit: true,
        workspaceGitRefs: true,
        workspaceGitTurns: true,
        workspaceGitLocations: true,
      },
    },
  );

  // Legacy host: no protocol/capabilities at all.
  assert.deepEqual(normalizeHostCapabilities({ hostname: "old", harnesses: [] }), {
    protocol: null,
    capabilities: null,
  });
  assert.deepEqual(normalizeHostCapabilities({}), { protocol: null, capabilities: null });
  assert.deepEqual(normalizeHostCapabilities(null), { protocol: null, capabilities: null });

  // Unknown/newer integer protocols are passed through, not rejected.
  assert.deepEqual(normalizeHostCapabilities({ protocol: 3, capabilities: { mount: true } }), {
    protocol: 3,
    capabilities: {
      localExec: null,
      clientBridge: false,
      promptAttachments: false,
      processTreeKill: false,
      mount: true,
      harnessInstall: false,
      harnessAuth: false,
      harnessCredentials: false,
      sessionContinue: false,
      workspaceGit: false,
      workspaceGitRefs: false,
      workspaceGitTurns: false,
      workspaceGitLocations: false,
    },
  });

  // Malformed values degrade safely instead of throwing.
  assert.deepEqual(normalizeHostCapabilities({ protocol: "2", capabilities: "yes" }), {
    protocol: null,
    capabilities: null,
  });
  assert.deepEqual(normalizeHostCapabilities({ protocol: 2, capabilities: [] }), {
    protocol: 2,
    capabilities: null,
  });
  assert.deepEqual(
    normalizeHostCapabilities({ protocol: 2, capabilities: { localExec: "bash", mount: "false", promptAttachments: "true" } }),
    {
      protocol: 2,
      capabilities: {
        localExec: null,
        clientBridge: false,
        promptAttachments: false,
        processTreeKill: false,
        mount: false,
        harnessInstall: false,
        harnessAuth: false,
        harnessCredentials: false,
        sessionContinue: false,
        workspaceGit: false,
        workspaceGitRefs: false,
        workspaceGitTurns: false,
        workspaceGitLocations: false,
      },
    },
  );
});

test("sharedMountUnavailableReason blocks win32 clients and mountless hosts only", () => {
  // Localhost conversations never need a shared mount.
  assert.equal(
    sharedMountUnavailableReason({
      local: true,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "win32",
      remoteInfo: { capabilities: { mount: false } },
    }),
    null,
  );
  // Only-A on a remote server needs no mount.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "A",
      clientPlatform: "win32",
      remoteInfo: { capabilities: { mount: false } },
    }),
    null,
  );
  // Files on B have nothing to mount from A.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "B",
      envAllow: "B",
      clientPlatform: "win32",
    }),
    null,
  );

  // Windows client cannot provide the A-side SSH/SFTP service in this release.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "win32",
      remoteInfo: { capabilities: { mount: true } },
    }),
    WINDOWS_MOUNT_REASON,
  );
  assert.equal(SHARED_MOUNT_WINDOWS_REASON, WINDOWS_MOUNT_REASON);
  // Windows reason wins even when the server also lacks mount support.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "win32",
      remoteInfo: { capabilities: { mount: false } },
    }),
    WINDOWS_MOUNT_REASON,
  );

  // Legacy Linux hosts report no capabilities: keep the old sshfs attempt path.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "linux",
    }),
    null,
  );
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "linux",
      remoteInfo: { capabilities: null },
    }),
    null,
  );
  // A host with capabilities but no explicit mount: false is not blocked here.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "linux",
      remoteInfo: { capabilities: {} },
    }),
    null,
  );

  // Linux client + host that explicitly reports mount=false (e.g. no sshfs).
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "linux",
      remoteInfo: { capabilities: { mount: false } },
    }),
    HOST_MOUNT_REASON,
  );
  assert.equal(SHARED_MOUNT_HOST_REASON, HOST_MOUNT_REASON);
  // envAllow "B" with files on A still requires the mount.
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "B",
      clientPlatform: "linux",
      remoteInfo: { capabilities: { mount: false } },
    }),
    HOST_MOUNT_REASON,
  );
  assert.equal(
    sharedMountUnavailableReason({
      local: false,
      filesSide: "A",
      envAllow: "AB",
      clientPlatform: "linux",
      remoteInfo: { capabilities: { mount: true } },
    }),
    null,
  );
});

test("findSshBinary resolves ssh on Linux and Windows PATHs with injected exists", (t) => {
  withEnv(t, "ACP_REMOTE_SSH_BIN", undefined);

  const linuxExists = (candidate) => candidate === "/usr/bin/ssh";
  assert.equal(
    findSshBinary({ platform: "linux", envPath: "/bin:/usr/bin", exists: linuxExists }),
    "/usr/bin/ssh",
  );
  assert.equal(
    findSshBinary({ platform: "linux", envPath: "/bin", exists: linuxExists }),
    null,
  );

  const winExists = (candidate) => candidate === "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows\\System32;C:\\Windows\\System32\\OpenSSH",
      env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      exists: winExists,
      cwd: "C:\\Users\\me",
    }),
    "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
  );
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows",
      env: { PATHEXT: ".COM;.EXE;.BAT;.CMD" },
      exists: () => false,
      cwd: "C:\\Users\\me",
    }),
    null,
  );

  // Custom binary through ACP_REMOTE_SSH_BIN: returned only when it exists.
  const customExists = (candidate) => candidate === "C:\\tools\\ssh.exe";
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows",
      env: { ACP_REMOTE_SSH_BIN: "C:\\tools\\ssh.exe", PATHEXT: ".EXE" },
      exists: customExists,
      cwd: "C:\\Users\\me",
    }),
    "C:\\tools\\ssh.exe",
  );
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows",
      env: { ACP_REMOTE_SSH_BIN: "C:\\tools\\missing.exe", PATHEXT: ".EXE" },
      exists: customExists,
      cwd: "C:\\Users\\me",
    }),
    null,
  );
});

test("Windows prefers a MSYS2/Cygwin ssh (Git for Windows) and flags Win32-OpenSSH", (t) => {
  withEnv(t, "ACP_REMOTE_SSH_BIN", undefined);
  const gitSsh = "C:\\Program Files\\Git\\usr\\bin\\ssh.exe";
  const sysSsh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  const exists = (candidate) => candidate === gitSsh || candidate === sysSsh;

  assert.equal(preferredWindowsSsh({ env: { ProgramFiles: "C:\\Program Files" }, exists }), gitSsh);
  assert.equal(preferredWindowsSsh({ env: {}, exists }), null);

  // With both installed, the Git ssh wins over the PATH's system ssh.
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows\\System32\\OpenSSH",
      env: { ProgramFiles: "C:\\Program Files", PATHEXT: ".EXE" },
      exists,
      cwd: "C:\\Users\\me",
    }),
    gitSsh,
  );
  // Only the system ssh available: still resolved, so it can be reported clearly.
  assert.equal(
    findSshBinary({
      platform: "win32",
      envPath: "C:\\Windows\\System32\\OpenSSH",
      env: { PATHEXT: ".EXE" },
      exists: (candidate) => candidate === sysSsh,
      cwd: "C:\\Users\\me",
    }),
    sysSsh,
  );

  assert.equal(isWindowsSystemSsh(sysSsh), true);
  assert.equal(isWindowsSystemSsh("C:\\Program Files\\OpenSSH\\ssh.exe"), true);
  assert.equal(isWindowsSystemSsh(gitSsh), false);
  assert.match(WINDOWS_SYSTEM_SSH_HINT, /Git for Windows/);
});

test("sshBinary honors ACP_REMOTE_SSH_BIN and findSshBinary follows it from process.env", (t) => {
  withEnv(t, "ACP_REMOTE_SSH_BIN", undefined);
  if (process.platform === "win32") {
    // On Windows a MSYS2/Cygwin ssh (Git for Windows) may be preferred automatically.
    const resolved = sshBinary();
    assert.ok(resolved === "ssh" || /ssh\.exe$/i.test(resolved), `unexpected ssh binary: ${resolved}`);
  } else {
    assert.equal(sshBinary(), "ssh");
  }
  withEnv(t, "ACP_REMOTE_SSH_BIN", "/custom/bin/ssh");
  assert.equal(sshBinary(), "/custom/bin/ssh");
  assert.equal(
    findSshBinary({
      platform: "linux",
      envPath: "/usr/bin",
      exists: (candidate) => candidate === "/custom/bin/ssh",
    }),
    "/custom/bin/ssh",
  );
  assert.equal(
    findSshBinary({
      platform: "linux",
      envPath: "/usr/bin",
      exists: () => false,
    }),
    null,
  );
});

test("missing ssh binary produces the actionable Chinese error in sshExec, sshSpawn and probeServer", async (t) => {
  const missing = join(tmpdir(), "acp-remote-definitely-missing-ssh-binary");
  withEnv(t, "ACP_REMOTE_SSH_BIN", missing);
  const profile = { id: "p1", mode: "manual", host: "127.0.0.1", port: 22, user: "root" };

  const result = await sshExec(profile, "true", { timeoutMs: 5000 });
  assert.equal(result.code, -1);
  assert.equal(result.stderr, SSH_MISSING_MESSAGE);

  const probe = await probeServer(profile);
  assert.equal(probe.ok, false);
  assert.equal(probe.error, SSH_MISSING_MESSAGE);

  const spawnMessage = await new Promise((resolve, reject) => {
    const child = sshSpawn(profile, "true");
    const timer = setTimeout(() => reject(new Error("sshSpawn emitted no error")), 5000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve(error.message);
    });
  });
  assert.equal(spawnMessage, SSH_MISSING_MESSAGE);
});

test("controller blocks shared-mount conversations when the host reports mount=false", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-transport-snapshot-"));
  const controller = new Controller({
    statePath: join(dir, "state.json"),
    hostScriptPath: "/unused/host.mjs",
  });
  controller.load();
  t.after(() => controller.dispose());

  const profile = {
    id: "p1",
    name: "server",
    mode: "manual",
    alias: "",
    host: "10.0.0.5",
    port: 22,
    user: "root",
    identityFile: "",
  };
  const harnesses = [{ id: "mock", kind: "mock", name: "Mock", available: true, supportsOnlyA: false }];
  const infoV2 = {
    hostname: "server",
    platform: "linux",
    arch: "x64",
    node: "v20.0.0",
    home: "/home/user",
    hostVersion: "0.3.0",
    protocol: 2,
    capabilities: { localExec: { shell: "bash" }, clientBridge: true, processTreeKill: true, mount: false },
    harnesses,
  };
  const rt = { status: "online", profile, info: infoV2, probe: null, agent: {} };
  controller.state.profiles.push(profile);
  controller.state.activeProfileId = "p1";
  controller.connections.set("p1", rt);

  // Snapshot exposes client capabilities and host protocol/capabilities.
  const snapshot = controller.getSnapshot();
  assert.deepEqual(snapshot.connection.clientCapabilities, clientCapabilities());
  assert.equal(snapshot.connection.info.protocol, 2);
  assert.deepEqual(snapshot.connection.info.capabilities, infoV2.capabilities);

  // A shared-mount conversation on this host is blocked with the host reason.
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-transport-ws-"));
  writeFileSync(join(localDir, "file.txt"), "hello\n");
  const conv = {
    id: "c1",
    profileId: "p1",
    local: false,
    harnessId: "mock",
    harnessKind: "mock",
    harnessLabel: "Mock",
    filesSide: "A",
    envAllow: "AB",
    workspaceLocal: localDir,
    workspaceRemote: "/home/user/.acp-remote/workspaces/c1",
    status: "idle",
    messages: [],
  };
  controller.state.conversations.push(conv);
  assert.equal(
    controller.conversationBlockedReason(conv),
    process.platform === "win32" ? SHARED_MOUNT_WINDOWS_REASON : SHARED_MOUNT_HOST_REASON,
  );

  // Legacy host (no capabilities): mount gating is skipped, old behavior kept.
  rt.info = { ...infoV2, protocol: undefined, capabilities: undefined };
  // A Windows client is still blocked for the local reason; other clients keep
  // the old path (the mount attempt then fails with its own error).
  assert.equal(
    controller.conversationBlockedReason(conv),
    process.platform === "win32" ? SHARED_MOUNT_WINDOWS_REASON : null,
  );
  assert.equal(controller.getSnapshot().connection.info.protocol, null);
  assert.equal(controller.getSnapshot().connection.info.capabilities, null);

  // A localhost conversation ported to a remote host: only-A harness is fine;
  // a harness without supportsOnlyA needs A+B and is blocked on a mountless host.
  const localConv = {
    id: "c2",
    profileId: "localhost",
    local: true,
    harnessId: "mock",
    harnessKind: "mock",
    harnessLabel: "Mock",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: localDir,
    workspaceRemote: localDir,
    status: "idle",
    messages: [],
  };
  const remote = {
    profile: { id: "p2", name: "remote", mode: "manual", alias: "", host: "10.0.0.6", user: "root" },
    info: infoV2,
  };
  assert.deepEqual(
    { ok: false, reason: controller.conversationTargetOnServer(localConv, remote).reason },
    { ok: false, reason: process.platform === "win32" ? WINDOWS_MOUNT_REASON : HOST_MOUNT_REASON },
  );

  const onlyARemote = {
    profile: { id: "p2", name: "remote", mode: "manual", alias: "", host: "10.0.0.6", user: "root" },
    info: { ...infoV2, harnesses: [{ ...harnesses[0], supportsOnlyA: true }] },
  };
  const target = controller.conversationTargetOnServer(localConv, onlyARemote);
  assert.equal(target.ok, true, target.reason);
  assert.equal(target.model.envAllow, "A");
});
