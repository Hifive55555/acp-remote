// Platform abstractions so the desktop client can run on Windows, Linux and
// macOS, and so future Android/Web clients can reuse the same pure helpers.
// Everything here is dependency-free and testable on any OS: callers can pass
// a `platform` (Node's process.platform value) and inject `exists`.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { t } from "./i18n.mjs";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** True when `platformName` is Windows (Node's process.platform value). */
export function isWindows(platformName = process.platform) {
  return platformName === "win32";
}

/** Name of the default shell for a platform, used in capability reports. */
export function defaultShellName(platformName = process.platform) {
  return isWindows(platformName) ? "powershell" : "bash";
}

/** Command + arguments that run a shell command line on `platform`. */
export function shellInvocation(command, { platform = process.platform } = {}) {
  if (isWindows(platform)) {
    return {
      file: "powershell.exe",
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    };
  }
  return { file: "bash", args: ["-lc", command] };
}

/** Split a PATH-like string (";" on Windows, ":" elsewhere), dropping empty entries. */
export function splitPathList(value, platformName = process.platform) {
  if (typeof value !== "string" || value === "") return [];
  const separator = isWindows(platformName) ? ";" : ":";
  return value.split(separator).filter((entry) => entry !== "");
}

function pathModule(platformName) {
  return isWindows(platformName) ? path.win32 : path.posix;
}

function pathextExtensions(env) {
  const raw = env && typeof env.PATHEXT === "string" && env.PATHEXT.trim() ? env.PATHEXT : DEFAULT_PATHEXT;
  return raw
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean)
    .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
}

// Yield `base` + each PATHEXT suffix. Windows file names are case-insensitive
// and PATHEXT is usually uppercase (".COM;.EXE;...") while files on disk are
// usually lowercase, so try the lowercase spelling before the literal one.
// That also keeps injected, case-sensitive `exists` maps (tests on Linux) faithful.
function* candidatesWithPathext(base, extensions) {
  for (const ext of extensions) {
    const lower = ext.toLowerCase();
    if (lower !== ext) yield `${base}${lower}`;
    yield `${base}${ext}`;
  }
}

/**
 * Find an executable without shelling out. On Windows, searches PATH using
 * ";" separators and PATHEXT suffixes; bare names and extensionless paths get
 * ".COM/.EXE/.BAT/.CMD" appended in order. Returns the resolved path or null.
 */
export function resolveCommand(command, options = {}) {
  if (typeof command !== "string" || command.trim() === "") return null;
  const { platform = process.platform, env = process.env, cwd = process.cwd(), exists = existsSync } = options;
  // Explicit envPath wins; otherwise read PATH from the (possibly injected) env.
  const envPath = options.envPath ?? (env.PATH || env.Path || "");
  const pathApi = pathModule(platform);
  const windows = isWindows(platform);
  const extensions = windows ? pathextExtensions(env) : [];

  const firstExisting = (base, appendExtensions) => {
    // On Windows, prefer PATHEXT candidates over an extensionless exact file
    // (npm installs an extensionless sh shim next to the runnable `.cmd`; the
    // shim cannot be spawned by Node). On POSIX there are no PATHEXT
    // candidates, so exact lookup is unchanged.
    if (appendExtensions) {
      for (const candidate of candidatesWithPathext(base, extensions)) {
        if (exists(candidate)) return candidate;
      }
    }
    if (exists(base)) return base;
    return null;
  };

  // Explicit path ("C:\tools\tool", "./bin/tool", "/usr/bin/tool"): resolve
  // against cwd; on Windows append PATHEXT when the name has no extension.
  if (command.includes("/") || command.includes("\\") || pathApi.isAbsolute(command)) {
    const base = pathApi.resolve(cwd, command);
    return firstExisting(base, windows && pathApi.extname(base) === "");
  }

  // Bare command name: walk PATH directories in order.
  for (const dir of splitPathList(envPath, platform)) {
    const base = pathApi.join(pathApi.resolve(cwd, dir), command);
    const found = firstExisting(base, windows && pathApi.extname(command) === "");
    if (found) return found;
  }
  return null;
}

/**
 * True when `target` is `root` itself or a descendant of it. Pure path check
 * (no filesystem access). On Windows a different drive is never inside: there
 * path.win32.relative returns an absolute path, which we treat as outside.
 */
export function isPathInside(root, target, { platform = process.platform } = {}) {
  const pathApi = pathModule(platform);
  const rel = pathApi.relative(pathApi.resolve(root), pathApi.resolve(target));
  if (rel === "") return true;
  if (pathApi.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${pathApi.sep}`);
}

/**
 * Resolve `input` inside workspace `root`, rejecting absolute paths that leave
 * the workspace and `..` traversal. Throws the same Chinese errors the bridge
 * tools have always used. On Windows a path on another drive is rejected too.
 */
export function resolveWorkspacePath(root, input, { platform = process.platform, allowRoot = false } = {}) {
  if (typeof input !== "string") throw new Error(t("path must be a string"));
  const pathApi = pathModule(platform);
  const resolvedRoot = pathApi.resolve(root);
  const target = pathApi.resolve(resolvedRoot, input);
  const rel = pathApi.relative(resolvedRoot, target);
  if (rel === "") {
    if (allowRoot) return target;
    throw new Error(t("Path cannot be the workspace root"));
  }
  if (!isPathInside(resolvedRoot, target, { platform })) {
    throw new Error(t("Path is outside the workspace: {input}", { input }));
  }
  return target;
}

/**
 * Kill `child` and its descendants. POSIX kills the child's process group when
 * the child was spawned detached (its own group, pgid == pid); Windows always
 * uses `taskkill /T /F`. Never rejects: if the tree kill cannot be attempted
 * it falls back to `child.kill()`.
 */
export function terminateProcessTree(child, { platform = process.platform, waitMs = 2000 } = {}) {
  if (!child) return Promise.resolve();
  if (!isWindows(platform)) {
    // Callers that need tree termination spawn the child detached so it leads
    // its own process group. Prefer killing that group (shell + grandchildren);
    // fall back to the direct child when it is not a group leader.
    const pid = child.pid;
    if (pid) {
      try {
        process.kill(-pid, "SIGKILL");
        return Promise.resolve();
      } catch {
        /* not a process-group leader; kill only the direct child below */
      }
    }
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
    return Promise.resolve();
  }
  return new Promise((resolvePromise) => {
    let done = false;
    const finisher = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolvePromise();
    };
    const fallback = () => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    };
    const timer = setTimeout(finisher, waitMs);
    if (!child.pid) {
      fallback();
      finisher();
      return;
    }
    let killer;
    try {
      killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      fallback();
      finisher();
      return;
    }
    killer.once("error", () => {
      fallback();
      finisher();
    });
    killer.once("close", finisher);
  });
}

/** Capabilities a client advertises to the Host so the UI can hide unsupported options. */
export function clientCapabilities(platformName = process.platform) {
  return {
    platform: platformName,
    localExec: { shell: defaultShellName(platformName) },
    mount: platformName !== "win32",
    fileService: false,
    /** This client renders ACP form elicitations as question cards. */
    elicitation: { form: true },
    /** This client renders ACP ID-addressed context compaction updates. */
    session: { compaction: {} },
  };
}
