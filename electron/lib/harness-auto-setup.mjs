// Local Harness bootstrap helpers:
// - scan the local PATH for the commands declared by market plugins;
// - select the official plugins whose Harness is already installed;
// - plan the npm installs that provide a missing ACP adapter / CLI.
//
// The desktop client runs these helpers only for the localhost Host. Remote
// Hosts keep the previous manual Harness setup flow.

import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { resolveCommand } from "./platform.mjs";
import { compareSemver, parseSemver, satisfiesVersion } from "./plugins.mjs";

const LOGIN_SHELL_TIMEOUT_MS = 5000;
const WHICH_MARKER = "__ACP_REMOTE_WHICH__";

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function isExecutableFile(candidate, platform, stat) {
  try {
    const info = stat(candidate);
    if (!info.isFile()) return false;
    // Windows cannot express an executable bit; PATHEXT decides.
    if (platform !== "win32" && (info.mode & 0o111) === 0) return false;
    return true;
  } catch {
    return false;
  }
}

function execFileResult(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, options, (error, stdout) => {
      resolve({ ok: !error, stdout: typeof stdout === "string" ? stdout : "" });
    });
  });
}

/**
 * Resolve many commands with one login-shell invocation. This keeps the
 * desktop process responsive: missing commands are probed together instead of
 * starting one shell per command.
 */
async function loginShellResolveMany(commands, env) {
  if (!commands.length) return new Map();
  const script = commands
    .map(
      (command) =>
        `p=$(command -v ${shellQuote(command)} 2>/dev/null) && printf '${WHICH_MARKER}%s\\t%s\\n' ${shellQuote(command)} "$p"`,
    )
    .join("\n");
  for (const shell of ["bash", "sh"]) {
    const result = await execFileResult(shell, ["-lc", script], {
      env,
      encoding: "utf8",
      timeout: LOGIN_SHELL_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    if (!result.ok && !result.stdout) continue;
    const resolved = new Map();
    for (const line of result.stdout.split("\n")) {
      if (!line.startsWith(WHICH_MARKER)) continue;
      const body = line.slice(WHICH_MARKER.length);
      const tab = body.indexOf("\t");
      if (tab <= 0) continue;
      const command = body.slice(0, tab);
      const path = body.slice(tab + 1).trim();
      if (command && path.startsWith("/")) resolved.set(command, path);
    }
    if (resolved.size) return resolved;
  }
  return new Map();
}

/**
 * Resolve a list of bare command names against the local environment.
 * On POSIX, unresolved names get the same login-shell fallback the Host uses
 * for npm/nix global bins that a GUI process may not have on its own PATH.
 *
 * @returns {{command: string, path: string}[]}
 */
export async function findLocalCommands(commands, {
  platform = process.platform,
  env = process.env,
  cwd = process.cwd(),
  resolve = resolveCommand,
  stat = statSync,
  shellFallback = true,
} = {}) {
  const results = [];
  const seen = new Set();
  const unresolved = [];
  for (const raw of Array.isArray(commands) ? commands : []) {
    if (typeof raw !== "string") continue;
    const command = raw.trim();
    if (!command || seen.has(command)) continue;
    seen.add(command);
    let found = resolve(command, { platform, env, cwd });
    if (found && !isExecutableFile(found, platform, stat)) found = null;
    if (
      !found &&
      shellFallback &&
      platform !== "win32" &&
      !command.includes("/") &&
      !command.includes("\\")
    ) {
      unresolved.push(command);
      continue;
    }
    if (found) results.push({ command, path: found });
  }
  if (unresolved.length) {
    const resolved = await loginShellResolveMany(unresolved, env);
    for (const command of unresolved) {
      const found = resolved.get(command);
      if (found && isExecutableFile(found, platform, stat)) {
        results.push({ command, path: found });
      }
    }
  }
  return results;
}

/**
 * Pick market entries that opted into auto installation and whose detection
 * commands exist locally. `found` may be findLocalCommands() output or names.
 */
export function selectDetectedMarketPlugins(entries, found) {
  const foundCommands = new Set();
  for (const item of Array.isArray(found) ? found : []) {
    if (typeof item === "string" && item) foundCommands.add(item);
    else if (item && typeof item.command === "string" && item.command) {
      foundCommands.add(item.command);
    }
  }
  return (Array.isArray(entries) ? entries : []).filter((entry) => {
    const detection = entry?.detection;
    if (!detection || detection.autoInstall !== true) return false;
    if (!Array.isArray(detection.commands) || detection.commands.length === 0) return false;
    if (entry.compatible === false) return false;
    return detection.commands.some((command) => foundCommands.has(command));
  });
}

/** Extract a semantic version from a Harness `--version` probe result. */
export function extractHarnessVersion(text) {
  if (typeof text !== "string") return null;
  const match = text.trim().match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/);
  if (!match) return null;
  return parseSemver(match[1]) ? match[1] : null;
}

function splitPackageSpec(spec) {
  if (typeof spec !== "string") return { name: "", version: null };
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  return at === -1
    ? { name: spec, version: null }
    : { name: spec.slice(0, at), version: spec.slice(at + 1) || null };
}

/**
 * Compare a Host Harness's reported version with the requirement declared by
 * one setup install component. Requirements come from `minVersion` or from
 * versioned npm package specs; unpinned packages have no online version target
 * and are only refreshed on an explicit plugin update.
 */
export function harnessSetupComponentStatus(component, hostHarness) {
  const installedVersion = extractHarnessVersion(hostHarness?.version);
  const minVersion = extractHarnessVersion(component?.minVersion);
  if (minVersion) {
    if (!installedVersion) {
      return { installedVersion: null, requirement: `>=${minVersion}`, versioned: true, satisfied: false };
    }
    const satisfied =
      compareSemver(parseSemver(installedVersion), parseSemver(minVersion)) >= 0;
    return {
      installedVersion,
      requirement: `>=${minVersion}`,
      versioned: true,
      satisfied,
    };
  }
  const requirements = [];
  for (const spec of Array.isArray(component?.packages) ? component.packages : []) {
    const version = splitPackageSpec(spec).version;
    if (version && /[0-9]/.test(version)) requirements.push(version);
  }
  if (!requirements.length) {
    return { installedVersion, requirement: null, versioned: false, satisfied: false };
  }
  if (!installedVersion) {
    return {
      installedVersion: null,
      requirement: requirements.join(", "),
      versioned: true,
      satisfied: false,
    };
  }
  return {
    installedVersion,
    requirement: requirements.join(", "),
    versioned: true,
    satisfied: requirements.every((range) => satisfiesVersion(installedVersion, range)),
  };
}

/** Whether a component should be (re)installed for the Host's current version. */
export function harnessSetupComponentNeedsUpdate(
  component,
  hostHarness,
  { refreshUnversioned = false } = {},
) {
  const status = harnessSetupComponentStatus(component, hostHarness);
  if (!status.versioned) return refreshUnversioned;
  return !status.satisfied;
}

/**
 * Components whose npm packages should be installed automatically for a
 * detected Harness that the Host still reports as unavailable. Manual-only
 * components (commands/docs) and optional components are left to the user.
 */
export function planHarnessAutoInstall(
  context,
  hostHarnesses,
  pluginId,
  { refreshUnversioned = false } = {},
) {
  if (!context?.plugin || context.plugin.status !== "active") return [];
  const own = (Array.isArray(hostHarnesses) ? hostHarnesses : []).filter(
    (harness) => harness && harness.pluginId === (pluginId || context.plugin.id),
  );
  const byId = new Map(own.map((harness) => [harness.id, harness]));
  const plan = [];
  for (const harness of context.harnesses || []) {
    const hostHarness = byId.get(harness.id);
    if (!hostHarness) continue;
    // Automatic mode prefers the ACP Remote managed copy. A system PATH
    // command is only a fallback while the managed copy is being prepared.
    // Command harnesses report unavailable when their binary is missing.
    // Adapter harnesses always run under Host Node; when they declare setup
    // packages, a missing version probe means the external CLI is not ready.
    const missingSetupCli = Boolean(
      harness.adapter &&
        Array.isArray(harness.setup?.install) &&
        harness.setup.install.some(
          (component) =>
            component &&
            component.required !== false &&
            Array.isArray(component.packages) &&
            component.packages.length > 0,
        ) &&
        !hostHarness.version,
    );
    const missing = !hostHarness.available || hostHarness.environmentSource === "system" || missingSetupCli;
    for (const component of harness.setup?.install || []) {
      if (!component || component.required === false) continue;
      const hasInstaller =
        (Array.isArray(component.packages) && component.packages.length > 0) ||
        typeof component.command === "string" ||
        typeof component.windowsCommand === "string";
      if (!hasInstaller) continue;
      if (
        !missing &&
        !harnessSetupComponentNeedsUpdate(component, hostHarness, { refreshUnversioned })
      ) {
        continue;
      }
      plan.push({
        harnessId: harness.id,
        componentId: component.id,
        label: component.label || component.id,
        packages: Array.isArray(component.packages) ? [...component.packages] : [],
        ...(typeof component.command === "string" ? { command: component.command } : {}),
        ...(typeof component.windowsCommand === "string" ? { windowsCommand: component.windowsCommand } : {}),
        ...(typeof component.minNodeVersion === "string" ? { minNodeVersion: component.minNodeVersion } : {}),
      });
    }
  }
  return plan;
}

/** Stable state key for one automatic npm install attempt. */
export function autoInstallAttemptKey({
  pluginId,
  pluginVersion,
  harnessId,
  componentId,
  packages,
}) {
  return [
    "harness-auto",
    pluginId,
    pluginVersion || "",
    harnessId,
    componentId,
    [...(packages || [])].join(","),
  ].join("|");
}
