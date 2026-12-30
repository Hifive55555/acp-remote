import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  MIN_NODE_MAJOR,
  SSH_BASE_ARGS,
  SSH_CONTROL_PERSIST,
  checkNodeVersion,
  closeSshControlMaster,
  createBoundedCollector,
  parseNodeVersion,
  probeServer,
  readBoundedFile,
  readTempOutput,
  shouldUseSshMultiplex,
  sshArgs,
  sshControlPath,
  sshExec,
  sshMultiplexArgs,
  sshOptionArgs,
  windowsSshSupportsMultiplex,
} from "../electron/lib/ssh.mjs";
import {
  HOST_MAX_FRAME_BYTES,
  HostAgent,
  HostLineDecoder,
  ensureHostScript,
  hostChecksum,
  hostInstallCommand,
} from "../electron/lib/host-client.mjs";
import { findSshd, startSshd } from "./helpers.mjs";

const PROFILE = {
  id: "p1",
  mode: "manual",
  host: "10.0.0.5",
  port: 2222,
  user: "root",
  identityFile: "/tmp/key",
  knownHostsFile: "/tmp/known_hosts",
};

function tempFile(content, prefix = "acp-ssh-connect-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const file = join(dir, "data");
  writeFileSync(file, content);
  return { dir, file };
}

test("parseNodeVersion accepts v-prefixed and plain versions and rejects junk", () => {
  assert.deepEqual(
    { major: parseNodeVersion("v22.12.0")?.major, minor: parseNodeVersion("v22.12.0")?.minor },
    { major: 22, minor: 12 },
  );
  assert.equal(parseNodeVersion("18.19.1").major, 18);
  assert.equal(parseNodeVersion("v20.11.1-rc.1").major, 20);
  assert.equal(parseNodeVersion("  v26.15.0\n")?.major, 26);
  // Unparseable or empty output must not look like a usable Node.js.
  for (const raw of ["", null, undefined, "node", "v18", "v18.x", "node v18.1.0", "v18.1", "x18.1.0"]) {
    assert.equal(parseNodeVersion(raw), null, `expected ${JSON.stringify(raw)} to be rejected`);
  }
});

test("checkNodeVersion requires Node.js >= 18 and rejects unparseable versions", () => {
  assert.equal(MIN_NODE_MAJOR, 18);
  const ok18 = checkNodeVersion("v18.0.0");
  assert.equal(ok18.ok, true);
  assert.equal(ok18.version.major, 18);
  assert.equal(checkNodeVersion("v26.15.0").ok, true);

  const old = checkNodeVersion("v16.20.2");
  assert.equal(old.ok, false);
  assert.match(old.error, /v16\.20\.2/);
  assert.match(old.error, /低于要求/);
  assert.match(old.error, /18/);

  const unknown = checkNodeVersion("");
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /无法识别/);
  assert.equal(checkNodeVersion("garbage").ok, false);
  assert.equal(checkNodeVersion("v18.0.0", { minimumMajor: 20 }).ok, false);
});

test("probeServer validates the Node version and keeps its result shape", async () => {
  const calls = [];
  const fake = (stdout) => async (profile, command, options) => {
    calls.push({ profile, command, options });
    return { code: 0, stdout, stderr: "" };
  };
  const base = [
    "ACP_REMOTE_PROBE",
    "uname=Linux x86_64",
    "node=/usr/bin/node",
    "nodeVersion=v20.11.1",
    "rsync=/usr/bin/rsync",
    "tar=/usr/bin/tar",
    "home=/home/dev",
  ].join("\n");

  const good = await probeServer(PROFILE, { exec: fake(base) });
  assert.equal(good.ok, true);
  assert.equal(good.nodePath, "/usr/bin/node");
  assert.equal(good.nodeVersion, "v20.11.1");
  assert.equal(good.nodeMajor, 20);
  assert.equal(good.rsync, "/usr/bin/rsync");
  assert.equal(good.tar, "/usr/bin/tar");
  assert.equal(good.uname, "Linux x86_64");
  assert.equal(good.home, "/home/dev");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].profile, PROFILE);

  const old = await probeServer(PROFILE, {
    exec: fake(base.replace("nodeVersion=v20.11.1", "nodeVersion=v16.20.2")),
  });
  assert.equal(old.ok, false);
  assert.match(old.error, /16\.20\.2/);
  assert.match(old.error, /18/);

  const unparseable = await probeServer(PROFILE, {
    exec: fake(base.replace("nodeVersion=v20.11.1", "nodeVersion=not-a-version")),
  });
  assert.equal(unparseable.ok, false);
  assert.match(unparseable.error, /无法识别/);

  const missingVersion = await probeServer(PROFILE, {
    exec: fake(base.replace("nodeVersion=v20.11.1", "")),
  });
  assert.equal(missingVersion.ok, false);

  const missingNode = await probeServer(PROFILE, {
    exec: fake("ACP_REMOTE_PROBE\nuname=Linux x86_64\nhome=/home/dev"),
  });
  assert.equal(missingNode.ok, false);
  assert.match(missingNode.error, /未找到 Node\.js/);

  const sshFailure = await probeServer(PROFILE, {
    exec: async () => ({ code: 255, stdout: "", stderr: "Permission denied" }),
  });
  assert.equal(sshFailure.ok, false);
  assert.match(sshFailure.error, /Permission denied/);
});

test("Windows ssh multiplex support is limited to MSYS2/Cygwin builds", () => {
  const gitSsh = "C:\\Program Files\\Git\\usr\\bin\\ssh.exe";
  const msysSsh = "C:\\msys64\\usr\\bin\\ssh.exe";
  const cygwinSsh = "C:\\cygwin64\\bin\\ssh.exe";
  const systemSsh = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";
  const programFilesSsh = "C:\\Program Files\\OpenSSH\\ssh.exe";
  const otherSsh = "C:\\tools\\ssh.exe";

  assert.equal(windowsSshSupportsMultiplex(gitSsh), true);
  assert.equal(windowsSshSupportsMultiplex(msysSsh), true);
  assert.equal(windowsSshSupportsMultiplex(cygwinSsh), true);
  assert.equal(windowsSshSupportsMultiplex(gitSsh.replace(/ssh\.exe$/, "ssh.EXE")), true);
  assert.equal(windowsSshSupportsMultiplex(systemSsh), false);
  assert.equal(windowsSshSupportsMultiplex(programFilesSsh), false);
  assert.equal(windowsSshSupportsMultiplex(otherSsh), false);
  assert.equal(windowsSshSupportsMultiplex("ssh"), false);
  assert.equal(windowsSshSupportsMultiplex(""), false);
  assert.equal(windowsSshSupportsMultiplex(null), false);
});

test("shouldUseSshMultiplex enables POSIX, gates Windows and honors env overrides", () => {
  assert.equal(shouldUseSshMultiplex({ binary: "ssh", platform: "linux", env: {} }), true);
  assert.equal(shouldUseSshMultiplex({ binary: "ssh", platform: "darwin", env: {} }), true);
  assert.equal(
    shouldUseSshMultiplex({ binary: "C:\\Program Files\\Git\\usr\\bin\\ssh.exe", platform: "win32", env: {} }),
    true,
  );
  assert.equal(
    shouldUseSshMultiplex({ binary: "C:\\Windows\\System32\\OpenSSH\\ssh.exe", platform: "win32", env: {} }),
    false,
  );
  assert.equal(shouldUseSshMultiplex({ binary: "ssh", platform: "win32", env: {} }), false);
  assert.equal(
    shouldUseSshMultiplex({ binary: "ssh", platform: "linux", env: { ACP_REMOTE_SSH_DISABLE_MUX: "1" } }),
    false,
  );
  assert.equal(
    shouldUseSshMultiplex({ binary: "ssh", platform: "win32", env: { ACP_REMOTE_SSH_MUX: "1" } }),
    true,
  );
  // Explicit disable wins over force.
  assert.equal(
    shouldUseSshMultiplex({
      binary: "ssh",
      platform: "win32",
      env: { ACP_REMOTE_SSH_MUX: "1", ACP_REMOTE_SSH_DISABLE_MUX: "1" },
    }),
    false,
  );
});

test("sshControlPath is per-profile, per-user and short enough for a unix socket", () => {
  const a = sshControlPath(PROFILE, { platform: "linux", tmpdir: "/tmp", user: "me:1000" });
  const b = sshControlPath(PROFILE, { platform: "linux", tmpdir: "/tmp", user: "me:1000" });
  assert.equal(a, b);
  assert.match(a, /^\/tmp\/acp-remote-ssh-[0-9a-f]{16}\.sock$/);
  assert.ok(Buffer.byteLength(a) <= 100);

  const otherPort = sshControlPath({ ...PROFILE, port: 2223 }, { platform: "linux", tmpdir: "/tmp", user: "me:1000" });
  const otherUser = sshControlPath(PROFILE, { platform: "linux", tmpdir: "/tmp", user: "other:1001" });
  const alias = sshControlPath({ mode: "alias", alias: "buildbox" }, { platform: "linux", tmpdir: "/tmp", user: "me:1000" });
  assert.notEqual(a, otherPort);
  assert.notEqual(a, otherUser);
  assert.notEqual(a, alias);

  // A very long temp dir falls back to /tmp.
  const longBase = `/very/${"long".repeat(30)}/tmp`;
  const fallback = sshControlPath(PROFILE, { platform: "linux", tmpdir: longBase, user: "me:1000" });
  assert.match(fallback, /^\/tmp\/acp-remote-ssh-[0-9a-f]{16}\.sock$/);

  // Windows (MSYS2) builds take a POSIX-style path under /tmp.
  const win = sshControlPath(PROFILE, { platform: "win32", tmpdir: "C:\\Users\\me\\AppData\\Local\\Temp", user: "me:0" });
  assert.match(win, /^\/tmp\/acp-remote-ssh-[0-9a-f]{16}\.sock$/);
});

test("sshMultiplexArgs only adds Control* options when supported", () => {
  const controlPath = "/tmp/control.sock";
  const enabled = sshMultiplexArgs(PROFILE, {
    binary: "ssh",
    platform: "linux",
    env: {},
    controlPath,
  });
  assert.deepEqual(enabled, [
    "-o",
    "ControlMaster=auto",
    "-o",
    `ControlPath=${controlPath}`,
    "-o",
    `ControlPersist=${SSH_CONTROL_PERSIST}`,
  ]);

  assert.deepEqual(
    sshMultiplexArgs(PROFILE, { binary: "ssh", platform: "linux", env: { ACP_REMOTE_SSH_DISABLE_MUX: "1" } }),
    [],
  );
  // Win32-OpenSSH and unknown Windows builds fall back to no multiplexing.
  assert.deepEqual(
    sshMultiplexArgs(PROFILE, {
      binary: "C:\\Windows\\System32\\OpenSSH\\ssh.exe",
      platform: "win32",
      env: {},
    }),
    [],
  );
  const winEnabled = sshMultiplexArgs(PROFILE, {
    binary: "C:\\Program Files\\Git\\usr\\bin\\ssh.exe",
    platform: "win32",
    env: {},
  });
  assert.deepEqual(winEnabled.slice(0, 4), ["-o", "ControlMaster=auto", "-o", `ControlPath=${winEnabled[3].slice("ControlPath=".length)}`]);
  assert.ok(winEnabled[3].startsWith("ControlPath=/tmp/"));
  assert.ok(winEnabled[3].endsWith(".sock"));
});

test("one-shot ssh args can opt into multiplexing while spawn/rsync args stay dedicated", () => {
  // Default sshArgs/sshOptionArgs remain as before (no mux), preserving rsync -e.
  for (const args of [sshArgs(PROFILE), sshOptionArgs(PROFILE)]) {
    assert.ok(!args.some((arg) => /^Control(Master|Path|Persist)=/.test(arg)));
  }

  const muxed = sshArgs(PROFILE, [], {
    multiplex: true,
    binary: "ssh",
    platform: "linux",
    env: {},
    controlPath: "/tmp/mux.sock",
  });
  const separator = muxed.indexOf("--");
  assert.ok(separator > 0);
  const options = muxed.slice(0, separator);
  assert.ok(options.includes("ControlMaster=auto"));
  assert.ok(options.includes("ControlPath=/tmp/mux.sock"));
  assert.ok(options.includes(`ControlPersist=${SSH_CONTROL_PERSIST}`));
  // Base options and target stay intact.
  for (const option of SSH_BASE_ARGS) assert.ok(options.includes(option));
  assert.deepEqual(muxed.slice(separator), ["--", "root@10.0.0.5"]);

  // Explicitly disabled: no mux options even when requested.
  const disabled = sshArgs(PROFILE, [], {
    multiplex: true,
    binary: "ssh",
    platform: "linux",
    env: { ACP_REMOTE_SSH_DISABLE_MUX: "1" },
  });
  assert.ok(!disabled.some((arg) => arg.startsWith("Control")));
});

test("readBoundedFile and readTempOutput respect maxBytes and clean up", () => {
  const { dir, file } = tempFile(Buffer.alloc(5000, "a"));
  const capped = readBoundedFile(file, 1000);
  assert.equal(capped.text.length, 1000);
  assert.equal(capped.truncated, true);
  const full = readBoundedFile(file, 5000);
  assert.equal(full.text.length, 5000);
  assert.equal(full.truncated, false);
  assert.deepEqual(readBoundedFile(join(dir, "missing"), 100), { text: "", truncated: false });
  assert.deepEqual(readBoundedFile(file, 0), { text: "", truncated: true });

  const outDir = mkdtempSync(join(tmpdir(), "acp-ssh-temp-"));
  const outFile = join(outDir, "stdout");
  const errFile = join(outDir, "stderr");
  writeFileSync(outFile, "o".repeat(3000));
  writeFileSync(errFile, "e".repeat(50));
  const result = readTempOutput(outDir, { outFile, errFile, code: 0, maxBytes: 100 });
  assert.equal(result.code, 0);
  assert.equal(result.stdout.length, 100);
  assert.equal(result.stderr.length, 50);
  assert.equal(result.truncated, true);
  assert.equal(existsSync(outDir), false, "temp dir is removed");

  // Without truncation the result keeps the original shape.
  const dir2 = mkdtempSync(join(tmpdir(), "acp-ssh-temp-"));
  const outFile2 = join(dir2, "stdout");
  const errFile2 = join(dir2, "stderr");
  writeFileSync(outFile2, "hello");
  writeFileSync(errFile2, "warn");
  const small = readTempOutput(dir2, { outFile: outFile2, errFile: errFile2, code: 2, maxBytes: 100 });
  assert.deepEqual(small, { code: 2, stdout: "hello", stderr: "warn" });
});

test("createBoundedCollector caps byte accumulation and handles split chunks", () => {
  const collector = createBoundedCollector(10);
  collector.push(Buffer.from("abc"));
  collector.push("de");
  assert.equal(collector.bytes, 5);
  assert.equal(collector.truncated, false);
  collector.push(Buffer.from("fghijklm")); // only 5 bytes fit
  assert.equal(collector.truncated, true);
  assert.equal(collector.bytes, 10);
  collector.push(Buffer.from("zzz"));
  assert.equal(collector.toString(), "abcdefghij");
  assert.equal(collector.truncated, true);

  // Multi-byte UTF-8 text round-trips when it fits.
  const utf8 = createBoundedCollector(100);
  utf8.push(Buffer.from("你好，世界", "utf8"));
  assert.equal(utf8.toString(), "你好，世界");
  assert.equal(utf8.truncated, false);
});

test("HostLineDecoder reconstructs split frames and strips CRLF", () => {
  const lines = [];
  const overflows = [];
  const decoder = new HostLineDecoder({ maxBytes: 1024, onLine: (line) => lines.push(line), onOverflow: (info) => overflows.push(info) });
  const text = '{"id":1,"result":{"text":"你好"}}\r\n\n{"method":"x"}\n';
  const bytes = Buffer.from(text, "utf8");
  // Feed one byte at a time to exercise multi-byte character splits.
  for (let i = 0; i < bytes.length; i++) decoder.push(bytes.subarray(i, i + 1));
  assert.deepEqual(overflows, []);
  assert.deepEqual(lines, ['{"id":1,"result":{"text":"你好"}}', '{"method":"x"}']);
});

test("HostLineDecoder caps oversized frames, reports once and resynchronizes", () => {
  const lines = [];
  const overflows = [];
  const decoder = new HostLineDecoder({ maxBytes: 16, onLine: (line) => lines.push(line), onOverflow: (info) => overflows.push(info) });
  decoder.push(Buffer.from("x".repeat(100))); // no newline yet -> overflow and discard mode
  assert.equal(overflows.length, 1);
  assert.equal(overflows[0].bytes, 100);
  assert.equal(overflows[0].maxBytes, 16);
  decoder.push(Buffer.from("still dropping until newline; tail\n"));
  assert.equal(overflows.length, 1, "discarded bytes do not trigger repeated overflows");
  decoder.push(Buffer.from('{"ok":true}\n'));
  assert.deepEqual(lines, ['{"ok":true}']);

  // An oversized frame terminated in the same chunk also resynchronizes on
  // the following line.
  const lines2 = [];
  const overflows2 = [];
  const decoder2 = new HostLineDecoder({ maxBytes: 8, onLine: (line) => lines2.push(line), onOverflow: (info) => overflows2.push(info) });
  decoder2.push(Buffer.from(`${"y".repeat(20)}\nnext\n`));
  assert.equal(overflows2.length, 1);
  assert.deepEqual(lines2, ["next"]);
});

test("hostInstallCommand embeds the expected checksum and installs atomically", () => {
  const content = "// host\nconsole.log('hi');\n";
  const expected = hostChecksum(content);
  assert.equal(expected.length, 64);
  const script = hostInstallCommand(expected);
  assert.ok(script.includes(expected));
  assert.ok(script.includes("sha256sum"));
  assert.ok(script.includes("shasum -a 256"));
  assert.ok(script.includes("ACP_REMOTE_HOST_UNCHANGED"));
  assert.ok(script.includes("ACP_REMOTE_HOST_UPLOADED"));
  assert.ok(script.includes("mv -f"));
  assert.throws(() => hostInstallCommand("not-a-checksum"), /无效的 Host 脚本校验和/);
  assert.throws(() => hostInstallCommand(""), /无效的 Host 脚本校验和/);
});

function fakeHostChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
  };
  return child;
}

test("HostAgent reads frames through the bounded decoder and disconnects on overflow", async () => {
  const child = fakeHostChild();
  const agent = new HostAgent(
    { mode: "manual", host: "127.0.0.1", port: 1, user: "nobody" },
    "/usr/bin/node",
    { connection: { spawnRemote: () => child }, log: () => {} },
  );
  agent.start();

  const pending = agent.request("hello", { x: 1 }, 2000);
  let sent = "";
  child.stdin.on("data", (chunk) => (sent += chunk.toString("utf8")));
  await new Promise((resolve) => setImmediate(resolve));
  const request = JSON.parse(sent.trim());
  assert.equal(request.method, "hello");
  assert.deepEqual(request.params, { x: 1 });
  child.stdout.write(`${JSON.stringify({ id: request.id, result: { ok: true } })}\n`);
  assert.deepEqual(await pending, { ok: true });
  agent.stop();

  // A frame larger than the configured cap kills the connection and rejects
  // pending requests instead of growing memory without bound.
  const child2 = fakeHostChild();
  const logs = [];
  const agent2 = new HostAgent(
    { mode: "manual", host: "127.0.0.1", port: 2, user: "nobody" },
    "/usr/bin/node",
    { connection: { spawnRemote: () => child2 }, maxFrameBytes: 64, log: (message) => logs.push(message) },
  );
  agent2.start();
  const exited = new Promise((resolve) => agent2.once("exit", resolve));
  const pending2 = agent2.request("still-waiting", {}, 5000);
  const rejected = assert.rejects(pending2, /单帧超过上限/);
  child2.stdout.write("z".repeat(200));
  const exitInfo = await exited;
  await rejected;
  assert.match(String(exitInfo.error?.message || ""), /单帧超过上限/);
  assert.equal(child2.killed, true);
  assert.ok(logs.some((message) => /单帧超过上限/.test(message)));
  assert.equal(HOST_MAX_FRAME_BYTES, 16 * 1024 * 1024);
});

test("HostAgent idle request timeout resets on session activity", async () => {
  const child = fakeHostChild();
  const agent = new HostAgent(
    { mode: "manual", host: "127.0.0.1", port: 3, user: "nobody" },
    "/usr/bin/node",
    { connection: { spawnRemote: () => child }, log: () => {} },
  );
  agent.start();
  let sent = "";
  child.stdin.on("data", (chunk) => (sent += chunk.toString("utf8")));
  const pending = agent.request(
    "session.prompt",
    { sessionId: "host-session-1", text: "long turn" },
    100,
    { idle: true },
  );
  await new Promise((resolve) => setImmediate(resolve));
  const request = JSON.parse(sent.trim());
  assert.equal(request.method, "session.prompt");

  // Keep reporting activity past the idle window, then finish the turn.
  const startedAt = Date.now();
  const interval = setInterval(() => {
    if (Date.now() - startedAt >= 350) {
      clearInterval(interval);
      child.stdout.write(
        `${JSON.stringify({ id: request.id, result: { stopReason: "end_turn" } })}\n`,
      );
      return;
    }
    child.stdout.write(
      `${JSON.stringify({
        method: "session.event",
        params: {
          sessionId: "host-session-1",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "tick" } },
        },
      })}\n`,
    );
  }, 30);

  const result = await pending;
  clearInterval(interval);
  assert.equal(result.stopReason, "end_turn");
  agent.stop();
});

test("ensureHostScript reports unchanged/uploaded in one remote call and throws clear errors", async () => {
  const content = "// host\n";
  const expected = hostChecksum(content);
  const calls = [];
  const run = (result) => async (profile, command, options) => {
    calls.push({ profile, command, options });
    return result;
  };

  const unchanged = await ensureHostScript(PROFILE, content, {
    exec: run({ code: 0, stdout: "ACP_REMOTE_HOST_UNCHANGED\n", stderr: "" }),
  });
  assert.deepEqual(unchanged, { uploaded: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.input, content);
  assert.ok(calls[0].command.includes(expected));
  assert.ok(/sha256sum/.test(calls[0].command));

  const uploaded = await ensureHostScript(PROFILE, content, {
    exec: run({ code: 0, stdout: "ACP_REMOTE_HOST_UPLOADED\n", stderr: "" }),
  });
  assert.deepEqual(uploaded, { uploaded: true });

  await assert.rejects(
    ensureHostScript(PROFILE, content, {
      exec: run({ code: 1, stdout: "", stderr: "ACP_REMOTE_HOST_CHECKSUM_MISMATCH\n" }),
    }),
    /校验不一致/,
  );

  await assert.rejects(
    ensureHostScript(PROFILE, content, {
      exec: run({ code: 1, stdout: "", stderr: "mkdir: Permission denied\n" }),
    }),
    /安装 Host 脚本失败: mkdir: Permission denied/,
  );

  await assert.rejects(
    ensureHostScript(PROFILE, content, {
      exec: run({ code: 0, stdout: "", stderr: "" }),
    }),
    /未返回完成标记/,
  );
});

test("loopback sshd: probe validates Node, host install is idempotent, mux reuses a master", {
  timeout: 60000,
  skip: process.platform === "win32" || !findSshd(),
}, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  t.after(() => closeSshControlMaster(sshd.profile).catch(() => false));
  const profile = sshd.profile;

  const probe = await probeServer(profile);
  assert.equal(probe.ok, true, probe.error);
  assert.match(String(probe.nodeVersion || ""), /^v\d+\.\d+\.\d+/);
  assert.ok(Number(probe.nodeMajor) >= MIN_NODE_MAJOR);
  assert.equal(probe.home, sshd.home);

  const content = "// host test script\nconsole.log('hi');\n";
  const first = await ensureHostScript(profile, content);
  assert.deepEqual(first, { uploaded: true });
  const remoteFile = join(sshd.home, ".acp-remote", "host.mjs");
  assert.equal(readFileSync(remoteFile, "utf8"), content);
  const second = await ensureHostScript(profile, content);
  assert.deepEqual(second, { uploaded: false });
  // External modification is detected and repaired on the next connect.
  writeFileSync(remoteFile, "tampered\n");
  const third = await ensureHostScript(profile, content);
  assert.deepEqual(third, { uploaded: true });
  assert.equal(readFileSync(remoteFile, "utf8"), content);

  // The one-shot execs above share a ControlMaster socket.
  const controlPath = sshControlPath(profile);
  const firstExec = await sshExec(profile, "printf 'one'", { timeoutMs: 15000 });
  assert.equal(firstExec.code, 0, firstExec.stderr);
  assert.equal(firstExec.stdout, "one");
  assert.equal(existsSync(controlPath), true, "ControlSocket exists after multiplexed exec");
  const secondExec = await sshExec(profile, "printf 'two'", { timeoutMs: 15000 });
  assert.equal(secondExec.code, 0, secondExec.stderr);
  assert.equal(secondExec.stdout, "two");

  const closed = await closeSshControlMaster(profile);
  assert.equal(closed, true);
  assert.equal(existsSync(controlPath), false, "ControlSocket removed on close");

  // Output beyond maxBytes is truncated and flagged.
  const capped = await sshExec(profile, "head -c 5000 /dev/zero | tr '\\0' a", { timeoutMs: 15000, maxBytes: 1000 });
  assert.equal(capped.code, 0, capped.stderr);
  assert.equal(capped.stdout.length, 1000);
  assert.equal(capped.truncated, true);
  await closeSshControlMaster(profile);
});
