import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const hostScript = join(here, "..", "host", "host.mjs");
const SKIP_WIN32 = process.platform === "win32";

const SAMPLE_KEY = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW",
  "QyNTUxOQAAACDg5v8f0l4Q0m9w0hH1tX2yWwzJ0K1e2f3g4h5i6j7k8wAAAJg=",
  "-----END OPENSSH PRIVATE KEY-----",
  "",
].join("\n");

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-host-mount-"));
  const home = join(root, "home");
  const bin = join(root, "bin");
  mkdirSync(join(home, ".acp-remote"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  return { root, home, bin };
}

function startHost(t, { root, home, path }) {
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: home, USERPROFILE: home, PATH: path },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  proc.stdin.on("error", () => {});
  const pending = new Map();
  let nextId = 1;
  const rl = createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id === undefined || msg.method !== undefined) return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.error) {
      const error = new Error(msg.error.message || "host error");
      error.code = msg.error.code;
      entry.reject(error);
    } else {
      entry.resolve(msg.result);
    }
  });
  proc.on("exit", (code, signal) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`host exited (${code ?? signal}); stderr=${stderr}`));
    }
    pending.clear();
  });
  const request = (method, params = {}, timeoutMs = 15000) =>
    new Promise((resolveRequest, rejectRequest) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectRequest(new Error(`${method} timed out; stderr=${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve: resolveRequest, reject: rejectRequest, timer });
      proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => resolveExit(), 1000);
        proc.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
        try {
          proc.kill("SIGKILL");
        } catch {
          clearTimeout(timer);
          resolveExit();
        }
      });
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { proc, request, get stderr() { return stderr; } };
}

async function rejectsWithCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, error.message);
    return true;
  });
}

test(
  "host mount: sftp.installKey stores the private key with 0600 permissions",
  { timeout: 30000, skip: SKIP_WIN32 },
  async (t) => {
    const { root, home, bin } = makeFixture(t);
    const host = startHost(t, { root, home, path: bin });

    const installed = await host.request("sftp.installKey", { key: SAMPLE_KEY });
    assert.equal(installed.ok, true);
    assert.equal(installed.sshfs, null, "PATH without sshfs reports no sshfs binary");
    assert.equal(installed.fusermount, null, "PATH without fusermount reports no fusermount binary");

    const keyPath = join(home, ".acp-remote", "sftp_key");
    assert.equal(existsSync(keyPath), true);
    assert.equal(readFileSync(keyPath, "utf8"), SAMPLE_KEY);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);

    // Reinstalling replaces the stored key and keeps the permissions tight.
    const replacement = SAMPLE_KEY.replace("b3BlbnNzaC1rZXktdjE", "cmVwbGFjZW1lbnQta2V5");
    assert.equal((await host.request("sftp.installKey", { key: replacement })).ok, true);
    assert.equal(readFileSync(keyPath, "utf8"), replacement);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
  },
);

test(
  "host mount: mount.create validates parameters and reports missing sshfs without creating the mount point",
  { timeout: 30000, skip: SKIP_WIN32 },
  async (t) => {
    const { root, home, bin } = makeFixture(t);
    const host = startHost(t, { root, home, path: bin });

    const mountPoint = join(home, ".acp-remote", "workspaces", "shared");
    const user = "alice";
    const remotePath = "/home/alice/project";
    const port = 2222;
    const valid = { mountPoint, user, path: remotePath, port };

    await rejectsWithCode(
      host.request("mount.create", { ...valid, mountPoint: "/tmp/outside-workspace" }),
      "EINVAL",
    );
    await rejectsWithCode(
      host.request("mount.create", { ...valid, mountPoint: "relative/mount" }),
      "EINVAL",
    );

    for (const badUser of ["", "bad user", "a".repeat(65), 42]) {
      await rejectsWithCode(host.request("mount.create", { ...valid, user: badUser }), "EINVAL");
    }
    for (const badPath of ["relative/path", "", "/abs/\nnewline", null]) {
      await rejectsWithCode(host.request("mount.create", { ...valid, path: badPath }), "EINVAL");
    }
    for (const badPort of [0, 65536, 1.5, "abc", null]) {
      await rejectsWithCode(host.request("mount.create", { ...valid, port: badPort }), "EINVAL");
    }

    assert.equal((await host.request("sftp.installKey", { key: SAMPLE_KEY })).ok, true);
    await assert.rejects(host.request("mount.create", valid), (error) => {
      assert.equal(error.code, "EUNSUPPORTED");
      assert.match(error.message, /sshfs/);
      return true;
    });
    assert.equal(
      existsSync(mountPoint),
      false,
      "mount.create must not create the mount point when sshfs is missing",
    );
  },
);

test(
  "host mount: mount.create requires the installed key and reports fake sshfs failures with its arguments",
  { timeout: 30000, skip: SKIP_WIN32 },
  async (t) => {
    const { root, home, bin } = makeFixture(t);
    const sshfsPath = join(bin, "sshfs");
    const argsLog = join(root, "sshfs-args.log");
    writeFileSync(
      sshfsPath,
      `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsLog)}\necho "fake sshfs failed: boom" >&2\nexit 1\n`,
    );
    chmodSync(sshfsPath, 0o755);
    const host = startHost(t, { root, home, path: bin });

    const mountPoint = join(home, ".acp-remote", "workspaces", "mount-one");
    const user = "alice";
    const remotePath = "/srv/workspace";
    const port = 23456;
    const payload = { mountPoint, user, path: remotePath, port };

    await assert.rejects(host.request("mount.create", payload), (error) => {
      assert.equal(error.code, "EINVAL");
      assert.match(error.message, /sftp\.installKey/);
      return true;
    });
    assert.equal(existsSync(argsLog), false, "sshfs is not spawned before the key check");
    assert.equal(existsSync(mountPoint), false);

    const installed = await host.request("sftp.installKey", { key: SAMPLE_KEY });
    assert.equal(installed.ok, true);
    assert.equal(installed.sshfs, sshfsPath);
    assert.equal(installed.fusermount, null);
    const keyPath = join(home, ".acp-remote", "sftp_key");

    await assert.rejects(host.request("mount.create", payload), (error) => {
      assert.equal(error.code, "EMOUNT");
      assert.match(error.message, /fake sshfs failed: boom/);
      return true;
    });

    assert.equal(existsSync(mountPoint), true, "mount.create creates the mount directory before spawning sshfs");
    assert.equal(existsSync(argsLog), true);
    const args = readFileSync(argsLog, "utf8").trimEnd().split("\n");
    assert.equal(args[0], `${user}@127.0.0.1:${remotePath}`);
    assert.equal(args[1], resolve(mountPoint));
    assert.equal(args[args.indexOf("-p") + 1], String(port));
    assert.ok(args.includes(`IdentityFile=${keyPath}`));
    assert.ok(args.includes("StrictHostKeyChecking=no"));
    assert.ok(args.includes("UserKnownHostsFile=/dev/null"));
    assert.ok(args.includes("BatchMode=yes"));
    assert.ok(args.includes("IdentitiesOnly=yes"));
    assert.ok(args.includes("reconnect"));
  },
);
