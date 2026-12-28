// Transport abstraction: the rest of the client asks a Connection to start a
// process or run a command instead of calling ssh directly, so future clients
// (Android with an SSH library, Web with a gateway) can plug in another
// implementation without touching conversation/approval logic.

import { spawn } from "node:child_process";
import { closeSshControlMaster, isLocalProfile, sshExec, sshSpawn } from "./ssh.mjs";
import { withNodeEnvProxy } from "./proxy-env.mjs";

/** Connection to a remote server over the local OpenSSH client (system ssh). */
export class OpenSshConnection {
  kind = "ssh";

  constructor(profile, { sshBinary } = {}) {
    this.profile = profile;
    /** Optional override; default is ssh.mjs's sshBinary() (system ssh). */
    this.sshBinary = sshBinary || null;
  }

  /** Start a long-lived remote command, returning a child with stdio pipes. */
  spawnRemote(command, { extraArgs = [] } = {}) {
    const options = this.sshBinary ? { binary: this.sshBinary } : undefined;
    return sshSpawn(this.profile, command, extraArgs, options);
  }

  /** Run a remote command/script to completion and collect its output. */
  execRemote(script, options = {}) {
    const execOptions = this.sshBinary ? { ...options, binary: this.sshBinary } : options;
    return sshExec(this.profile, script, execOptions);
  }

  /**
   * Close the shared ControlMaster created by execRemote(), if any. The
   * HostAgent calls this when its connection exits; callers that use
   * execRemote() on their own should call it on teardown as well.
   */
  closeControlMaster(options = {}) {
    return closeSshControlMaster(this.profile, {
      ...(this.sshBinary ? { binary: this.sshBinary } : {}),
      ...options,
    });
  }

  /** Compact description for tests/debugging. */
  dump() {
    return {
      kind: this.kind,
      profileId: this.profile?.id ?? null,
      alias: this.profile?.alias || null,
      host: this.profile?.host || null,
    };
  }
}

/**
 * Localhost mode: the client is the server, so host/host.mjs runs as a direct
 * child process (Node/Electron) without any SSH layer.
 */
export class InProcessConnection {
  kind = "local";

  constructor(nodePath, { hostScriptPath, env = {} } = {}) {
    this.nodePath = nodePath;
    this.hostScriptPath = hostScriptPath || null;
    /** Extra environment entries merged over process.env when spawning. */
    this.env = env || {};
  }

  /** Spawn a local command; under Electron run the app binary as Node. */
  spawnLocal(command = this.nodePath, args = [], { env = {} } = {}) {
    const merged = withNodeEnvProxy({ ...process.env, ...this.env, ...env });
    if (process.versions.electron) merged.ELECTRON_RUN_AS_NODE = "1";
    return spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env: merged });
  }

  /** Compact description for tests/debugging. */
  dump() {
    return {
      kind: this.kind,
      nodePath: this.nodePath,
      hostScriptPath: this.hostScriptPath,
    };
  }
}

/**
 * Pick the transport for a profile: the built-in localhost profile runs
 * in-process, everything else goes through the system OpenSSH client.
 */
export function createConnection(profile, options = {}) {
  if (options.local || isLocalProfile(profile)) {
    return new InProcessConnection(options.nodePath || process.execPath, {
      hostScriptPath: options.hostScriptPath,
      env: options.env,
    });
  }
  return new OpenSshConnection(profile, { sshBinary: options.sshBinary });
}
