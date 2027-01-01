// Plugin discovery, enablement, lifecycle, and extension-host supervision.
//
// Plugins are trusted local code. Each enabled plugin is loaded in a separate
// host process (plugin-host.mjs) so a crash or runaway handler does not take
// down the Electron main process; the host is NOT a security sandbox.

import { Worker } from "node:worker_threads";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch as watchDirectory,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HARNESS_ENV_NAME_RE,
  HARNESS_ID_RE,
  HARNESS_SECRET_KEY_RE,
  HARNESS_SETTINGS_ID,
  HARNESS_SETUP_COMPONENT_ID_RE,
  MAX_HARNESS_ARGS,
  MAX_HARNESS_ARG_CHARS,
  MAX_HARNESS_CONNECTION_ID_CHARS,
  MAX_HARNESS_ENV_ENTRIES,
  MAX_HARNESS_NAME_CHARS,
  MAX_HARNESS_PATH_CHARS,
  MAX_HARNESS_SETUP_AUTH_ARGS,
  MAX_HARNESS_SETUP_AUTH_METHODS,
  MAX_HARNESS_SETUP_COMMAND_CHARS,
  MAX_HARNESS_SETUP_DESCRIPTION_CHARS,
  MAX_HARNESS_SETUP_DOCS_CHARS,
  MAX_HARNESS_SETUP_INSTALL_COMPONENTS,
  MAX_HARNESS_SETUP_INSTALL_PACKAGES,
  MAX_HARNESS_SETUP_LABEL_CHARS,
  MAX_HARNESS_SETUP_PACKAGE_CHARS,
  MAX_HARNESS_SETUP_PLACEHOLDER_CHARS,
  MAX_HARNESS_VERSION_CHARS,
  MAX_PLUGIN_HARNESSES,
  MAX_PLUGIN_HARNESS_FILES,
  MAX_PLUGIN_HARNESS_FILE_BYTES,
  MAX_PLUGIN_HARNESS_TOTAL_BYTES,
  MAX_PLUGIN_PETS,
  NPM_PACKAGE_SPEC_RE,
  PLUGIN_API_VERSION,
  PLUGIN_EVENT_SET,
} from "./plugin-protocol.mjs";
import {
  MAX_PLUGIN_THEME_PACKS,
  normalizeThemeContribution,
} from "./theme-protocol.mjs";
import { SecretStore } from "./plugin-secrets.mjs";
import { PluginStorage } from "./plugin-storage.mjs";
import { getLocale, t } from "./i18n.mjs";
import { localizedField, matchLocale, normalizeLocalizedFields } from "./locale.mjs";
import {
  DEFAULT_PLUGIN_MARKET_URL,
  downloadPluginPackage,
  extractPluginPackage,
  fetchMarketIndex,
  normalizePluginCategory,
  normalizePluginPlatforms,
  normalizePluginTags,
  normalizePublisher,
} from "./plugin-market.mjs";
import { withNodeEnvProxy } from "./proxy-env.mjs";

export {
  HARNESS_ENV_NAME_RE,
  HARNESS_ID_RE,
  MAX_PLUGIN_HARNESSES,
  MAX_PLUGIN_HARNESS_FILES,
  MAX_PLUGIN_HARNESS_FILE_BYTES,
  MAX_PLUGIN_HARNESS_TOTAL_BYTES,
  MAX_PLUGIN_PETS,
};

const __dirname = dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const PLUGIN_LOCALE_LIMITS = { name: 160, description: 2000, usage: 2000, changelog: 10000 };
const MAX_PENDING_EVENTS = 200;
const HOST_READY_TIMEOUT_MS = 15000;
const HOST_REQUEST_TIMEOUT_MS = 60000;
// Panel/sidebar/settings actions can create or drive conversations, which may
// wait for a slow Host session startup. Give those requests room to use the
// longer plugin core-call budget (conversations.create/send) instead of
// failing at the ordinary 60s request timeout.
// A single action may create a conversation (up to ~180s) and then send a
// prompt (up to ~180s), so leave enough room for both before the host request
// itself is abandoned.
const HOST_ACTION_TIMEOUT_MS = 400000;
const CRASH_WINDOW_MS = 60000;
const MAX_CRASHES = 3;

function readDefaultAppVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function isInside(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assignOwn(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

const PLUGIN_INSTALL_ORIGINS = new Set(["market", "package", "official", "development", "local"]);

/**
 * Normalize persisted install provenance for a plugin. Older state files only
 * contain `enabled`; missing or malformed entries fall back to path-based
 * inference in list().
 */
function normalizeInstallInfoEntry(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const origin = typeof value.origin === "string" ? value.origin : "";
  if (!PLUGIN_INSTALL_ORIGINS.has(origin)) return null;
  const marketUrl =
    typeof value.marketUrl === "string" && value.marketUrl.trim()
      ? value.marketUrl.trim().slice(0, 2000)
      : null;
  return {
    origin,
    ...(marketUrl ? { marketUrl } : {}),
    official: origin === "market" && value.official === true,
    publisher: normalizePublisher(value.publisher),
  };
}

/**
 * Validate a harness adapter-relative path. Returns null when valid, otherwise
 * a localized, actionable error string.
 */
function validateHarnessRelativePath(value, label) {
  if (typeof value !== "string" || !value) return t("{label} must be a non-empty string", { label });
  if (value.length > MAX_HARNESS_PATH_CHARS) {
    return t("{label} cannot exceed {max} characters (currently {current})", {
      label,
      max: MAX_HARNESS_PATH_CHARS,
      current: value.length,
    });
  }
  if (value.includes("\\")) {
    return t("{label} can only use forward slashes / and must not contain backslashes: {value}", {
      label,
      value,
    });
  }
  if (/[\0\r\n]/.test(value)) {
    return t("{label} must not contain NUL, CR, or LF characters", { label });
  }
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    return t("{label} must be a relative path without a drive letter: {value}", { label, value });
  }
  const segments = value.split("/");
  if (segments.some((segment) => segment === "")) {
    return t("{label} must not start or end with /, or contain //: {value}", { label, value });
  }
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return t("{label} must not contain . or .. path segments: {value}", { label, value });
  }
  return null;
}

/** Validate + normalize args/versionArgs/onlyA.args. */
function normalizeHarnessStringArray(value, field, { fallback = [] } = {}) {
  if (value === undefined || value === null) return { ok: true, value: fallback };
  if (!Array.isArray(value)) {
    return { ok: false, error: t("{field} must be an array of strings", { field }) };
  }
  if (value.length > MAX_HARNESS_ARGS) {
    return {
      ok: false,
      error: t("{field} may contain at most {max} items (currently {current})", {
        field,
        max: MAX_HARNESS_ARGS,
        current: value.length,
      }),
    };
  }
  const out = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== "string") {
      return { ok: false, error: t("{field}[{index}] must be a string", { field, index }) };
    }
    if (item.length > MAX_HARNESS_ARG_CHARS) {
      return {
        ok: false,
        error: t("{field}[{index}] cannot exceed {max} characters", {
          field,
          index,
          max: MAX_HARNESS_ARG_CHARS,
        }),
      };
    }
    out.push(item);
  }
  return { ok: true, value: out };
}

/** Validate + normalize an env object: identifier keys, scalar values. */
function normalizeHarnessEnvObject(value, field) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!isPlainObject(value)) return { ok: false, error: t("{field} must be an object", { field }) };
  const entries = Object.entries(value);
  if (entries.length > MAX_HARNESS_ENV_ENTRIES) {
    return {
      ok: false,
      error: t("{field} may contain at most {max} entries (currently {current})", {
        field,
        max: MAX_HARNESS_ENV_ENTRIES,
        current: entries.length,
      }),
    };
  }
  const out = {};
  for (const [key, entry] of entries) {
    if (!HARNESS_ENV_NAME_RE.test(key)) {
      return {
        ok: false,
        error: t("{field} has an invalid environment variable name: {key} (must match {pattern})", {
          field,
          key: JSON.stringify(key),
          pattern: HARNESS_ENV_NAME_RE,
        }),
      };
    }
    if (typeof entry !== "string" && typeof entry !== "number" && typeof entry !== "boolean") {
      return {
        ok: false,
        error: t("{field}.{key} must be a string, number, or boolean", { field, key }),
      };
    }
    assignOwn(out, key, String(entry));
  }
  return { ok: true, value: out };
}

/** Validate + normalize a secrets mapping: env name -> SecretStore key name. */
function normalizeHarnessSecrets(value) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (!isPlainObject(value)) {
    return {
      ok: false,
      error: t("secrets must be an object mapping environment variable names to secret names"),
    };
  }
  const entries = Object.entries(value);
  if (entries.length > MAX_HARNESS_ENV_ENTRIES) {
    return {
      ok: false,
      error: t("secrets may contain at most {max} entries (currently {current})", {
        max: MAX_HARNESS_ENV_ENTRIES,
        current: entries.length,
      }),
    };
  }
  const out = {};
  for (const [key, entry] of entries) {
    if (!HARNESS_ENV_NAME_RE.test(key)) {
      return {
        ok: false,
        error: t("secrets has an invalid environment variable name: {key} (must match {pattern})", {
          key: JSON.stringify(key),
          pattern: HARNESS_ENV_NAME_RE,
        }),
      };
    }
    if (typeof entry !== "string" || !entry) {
      return { ok: false, error: t("secrets.{key} must be a non-empty secret name", { key }) };
    }
    if (!HARNESS_SECRET_KEY_RE.test(entry)) {
      return {
        ok: false,
        error: t(
          "secrets.{key} has an invalid secret name: {entry} (only letters, digits, . _ : - are allowed, up to 120 characters)",
          { key, entry: JSON.stringify(entry) },
        ),
      };
    }
    assignOwn(out, key, entry);
  }
  return { ok: true, value: out };
}

function isHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Validate the optional `setup` metadata that plugins attach to a Harness
 * contribution. It drives the core-rendered installation guide and is never
 * sent to a Host, so it is intentionally kept separate from the synced
 * descriptor.
 */
export function normalizeHarnessSetup(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!isPlainObject(raw)) return { ok: false, error: t("setup must be an object") };
  const setup = {};

  if (raw.docs !== undefined && raw.docs !== null) {
    if (typeof raw.docs !== "string") {
      return { ok: false, error: t("setup.docs must be a string") };
    }
    const docs = raw.docs.trim();
    if (docs) {
      if (docs.length > MAX_HARNESS_SETUP_DOCS_CHARS) {
        return {
          ok: false,
          error: t("setup.docs cannot exceed {max} characters (currently {current})", {
            max: MAX_HARNESS_SETUP_DOCS_CHARS,
            current: docs.length,
          }),
        };
      }
      if (!isHttpUrl(docs)) {
        return { ok: false, error: t("setup.docs must be an http(s) URL") };
      }
      setup.docs = docs;
    }
  }

  if (raw.envHint !== undefined && raw.envHint !== null) {
    if (typeof raw.envHint !== "string") {
      return { ok: false, error: t("setup.envHint must be a string") };
    }
    const envHint = raw.envHint.trim();
    if (envHint) {
      if (envHint.length > MAX_HARNESS_SETUP_DESCRIPTION_CHARS) {
        return {
          ok: false,
          error: t("setup.envHint cannot exceed {max} characters (currently {current})", {
            max: MAX_HARNESS_SETUP_DESCRIPTION_CHARS,
            current: envHint.length,
          }),
        };
      }
      setup.envHint = envHint;
    }
  }

  if (raw.envTemplate !== undefined && raw.envTemplate !== null) {
    if (typeof raw.envTemplate !== "string") {
      return { ok: false, error: t("setup.envTemplate must be a string") };
    }
    const envTemplate = raw.envTemplate.trim();
    if (envTemplate) {
      if (envTemplate.length > MAX_HARNESS_SETUP_DESCRIPTION_CHARS) {
        return {
          ok: false,
          error: t("setup.envTemplate cannot exceed {max} characters (currently {current})", {
            max: MAX_HARNESS_SETUP_DESCRIPTION_CHARS,
            current: envTemplate.length,
          }),
        };
      }
      setup.envTemplate = envTemplate;
    }
  }

  if (raw.install !== undefined && raw.install !== null) {
    if (!Array.isArray(raw.install)) {
      return { ok: false, error: t("setup.install must be an array") };
    }
    if (raw.install.length > MAX_HARNESS_SETUP_INSTALL_COMPONENTS) {
      return {
        ok: false,
        error: t("setup.install may contain at most {max} items (currently {current})", {
          max: MAX_HARNESS_SETUP_INSTALL_COMPONENTS,
          current: raw.install.length,
        }),
      };
    }
    const ids = new Set();
    const install = [];
    for (let index = 0; index < raw.install.length; index += 1) {
      const item = raw.install[index];
      if (!isPlainObject(item)) {
        return { ok: false, error: t("setup.install[{index}] must be an object", { index }) };
      }
      if (typeof item.id !== "string" || !HARNESS_SETUP_COMPONENT_ID_RE.test(item.id)) {
        return {
          ok: false,
          error: t("setup.install[{index}].id is invalid: {id} (must match {pattern})", {
            index,
            id: JSON.stringify(item.id),
            pattern: HARNESS_SETUP_COMPONENT_ID_RE,
          }),
        };
      }
      if (ids.has(item.id)) {
        return { ok: false, error: t("Duplicate setup.install id: {id}", { id: item.id }) };
      }
      ids.add(item.id);
      if (typeof item.label !== "string" || !item.label.trim()) {
        return {
          ok: false,
          error: t("setup.install[{index}].label must be a non-empty string", { index }),
        };
      }
      const label = item.label.trim();
      if (label.length > MAX_HARNESS_SETUP_LABEL_CHARS) {
        return {
          ok: false,
          error: t("setup.install[{index}].label cannot exceed {max} characters", {
            index,
            max: MAX_HARNESS_SETUP_LABEL_CHARS,
          }),
        };
      }
      const component = { id: item.id, label, required: true };
      if (item.description !== undefined && item.description !== null) {
        if (typeof item.description !== "string") {
          return {
            ok: false,
            error: t("setup.install[{index}].description must be a string", { index }),
          };
        }
        const description = item.description.trim();
        if (description) {
          if (description.length > MAX_HARNESS_SETUP_DESCRIPTION_CHARS) {
            return {
              ok: false,
              error: t("setup.install[{index}].description cannot exceed {max} characters", {
                index,
                max: MAX_HARNESS_SETUP_DESCRIPTION_CHARS,
              }),
            };
          }
          component.description = description;
        }
      }
      if (item.required !== undefined && item.required !== null) {
        if (typeof item.required !== "boolean") {
          return {
            ok: false,
            error: t("setup.install[{index}].required must be a boolean", { index }),
          };
        }
        component.required = item.required;
      }
      if (item.minVersion !== undefined && item.minVersion !== null) {
        if (typeof item.minVersion !== "string") {
          return {
            ok: false,
            error: t("setup.install[{index}].minVersion must be a string", { index }),
          };
        }
        const minVersion = item.minVersion.trim();
        if (minVersion) {
          if (minVersion.length > MAX_HARNESS_VERSION_CHARS || !parseSemver(minVersion)) {
            return {
              ok: false,
              error: t("setup.install[{index}].minVersion must be a valid semantic version", {
                index,
              }),
            };
          }
          component.minVersion = minVersion.replace(/^v/, "");
        }
      }
      if (item.minNodeVersion !== undefined && item.minNodeVersion !== null) {
        if (typeof item.minNodeVersion !== "string") {
          return {
            ok: false,
            error: t("setup.install[{index}].minNodeVersion must be a string", { index }),
          };
        }
        const minNodeVersion = item.minNodeVersion.trim();
        if (minNodeVersion) {
          if (minNodeVersion.length > MAX_HARNESS_VERSION_CHARS || !parseSemver(minNodeVersion)) {
            return {
              ok: false,
              error: t("setup.install[{index}].minNodeVersion must be a valid semantic version", {
                index,
              }),
            };
          }
          component.minNodeVersion = minNodeVersion.replace(/^v/, "");
        }
      }
      for (const field of ["command", "windowsCommand"]) {
        const value = item[field];
        if (value === undefined || value === null) continue;
        if (typeof value !== "string") {
          return {
            ok: false,
            error: t("setup.install[{index}].{field} must be a string", { index, field }),
          };
        }
        const command = value.trim();
        if (!command) continue;
        if (command.length > MAX_HARNESS_SETUP_COMMAND_CHARS) {
          return {
            ok: false,
            error: t("setup.install[{index}].{field} cannot exceed {max} characters", {
              index,
              field,
              max: MAX_HARNESS_SETUP_COMMAND_CHARS,
            }),
          };
        }
        if (/[\0\r\n]/.test(command)) {
          return {
            ok: false,
            error: t("setup.install[{index}].{field} must not contain NUL, CR, or LF characters", {
              index,
              field,
            }),
          };
        }
        component[field] = command;
      }
      if (item.packages !== undefined && item.packages !== null) {
        if (!Array.isArray(item.packages)) {
          return {
            ok: false,
            error: t("setup.install[{index}].packages must be an array of strings", { index }),
          };
        }
        if (item.packages.length > MAX_HARNESS_SETUP_INSTALL_PACKAGES) {
          return {
            ok: false,
            error: t(
              "setup.install[{index}].packages may contain at most {max} items (currently {current})",
              { index, max: MAX_HARNESS_SETUP_INSTALL_PACKAGES, current: item.packages.length },
            ),
          };
        }
        const packages = [];
        const seenPackages = new Set();
        for (let packageIndex = 0; packageIndex < item.packages.length; packageIndex += 1) {
          const value = item.packages[packageIndex];
          if (typeof value !== "string" || !value.trim()) {
            return {
              ok: false,
              error: t("setup.install[{index}].packages[{packageIndex}] must be a non-empty string", {
                index,
                packageIndex,
              }),
            };
          }
          const spec = value.trim();
          if (
            spec.length > MAX_HARNESS_SETUP_PACKAGE_CHARS ||
            !NPM_PACKAGE_SPEC_RE.test(spec)
          ) {
            return {
              ok: false,
              error: t(
                "setup.install[{index}].packages[{packageIndex}] is not a valid npm package spec: {value}",
                { index, packageIndex, value: JSON.stringify(value) },
              ),
            };
          }
          if (seenPackages.has(spec)) {
            return {
              ok: false,
              error: t("setup.install[{index}].packages has duplicate package: {value}", {
                index,
                value: spec,
              }),
            };
          }
          seenPackages.add(spec);
          packages.push(spec);
        }
        if (packages.length) component.packages = packages;
      }
      install.push(component);
    }
    if (install.length) setup.install = install;
  }

  if (raw.auth !== undefined && raw.auth !== null) {
    if (!isPlainObject(raw.auth)) {
      return { ok: false, error: t("setup.auth must be an object") };
    }
    const rawMethods = raw.auth.methods;
    if (rawMethods !== undefined && rawMethods !== null) {
      if (!Array.isArray(rawMethods)) {
        return { ok: false, error: t("setup.auth.methods must be an array") };
      }
      if (rawMethods.length > MAX_HARNESS_SETUP_AUTH_METHODS) {
        return {
          ok: false,
          error: t("setup.auth.methods may contain at most {max} items (currently {current})", {
            max: MAX_HARNESS_SETUP_AUTH_METHODS,
            current: rawMethods.length,
          }),
        };
      }
      const ids = new Set();
      const envNames = new Set();
      const methods = [];
      for (let index = 0; index < rawMethods.length; index += 1) {
        const item = rawMethods[index];
        if (!isPlainObject(item)) {
          return {
            ok: false,
            error: t("setup.auth.methods[{index}] must be an object", { index }),
          };
        }
        if (typeof item.id !== "string" || !HARNESS_SETUP_COMPONENT_ID_RE.test(item.id)) {
          return {
            ok: false,
            error: t("setup.auth.methods[{index}].id is invalid: {id} (must match {pattern})", {
              index,
              id: JSON.stringify(item.id),
              pattern: HARNESS_SETUP_COMPONENT_ID_RE,
            }),
          };
        }
        if (ids.has(item.id)) {
          return {
            ok: false,
            error: t("Duplicate setup.auth method id: {id}", { id: item.id }),
          };
        }
        ids.add(item.id);
        if (!["api-key", "login", "host"].includes(item.kind)) {
          return {
            ok: false,
            error: t("setup.auth.methods[{index}].kind must be one of: api-key, login, host", {
              index,
            }),
          };
        }
        if (typeof item.label !== "string" || !item.label.trim()) {
          return {
            ok: false,
            error: t("setup.auth.methods[{index}].label must be a non-empty string", { index }),
          };
        }
        const label = item.label.trim();
        if (label.length > MAX_HARNESS_SETUP_LABEL_CHARS) {
          return {
            ok: false,
            error: t("setup.auth.methods[{index}].label cannot exceed {max} characters", {
              index,
              max: MAX_HARNESS_SETUP_LABEL_CHARS,
            }),
          };
        }
        const method = { id: item.id, kind: item.kind, label };
        for (const field of ["loopback", "needsInput"]) {
          const value = item[field];
          if (value === undefined || value === null) continue;
          if (item.kind !== "login") {
            return {
              ok: false,
              error: t(
                "setup.auth.methods[{index}].{field} is only supported for login methods",
                { index, field },
              ),
            };
          }
          if (typeof value !== "boolean") {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].{field} must be a boolean", {
                index,
                field,
              }),
            };
          }
        }
        if (item.description !== undefined && item.description !== null) {
          if (typeof item.description !== "string") {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].description must be a string", { index }),
            };
          }
          const description = item.description.trim();
          if (description.length > MAX_HARNESS_SETUP_DESCRIPTION_CHARS) {
            return {
              ok: false,
              error: t(
                "setup.auth.methods[{index}].description cannot exceed {max} characters",
                { index, max: MAX_HARNESS_SETUP_DESCRIPTION_CHARS },
              ),
            };
          }
          if (description) method.description = description;
        }
        if (item.docs !== undefined && item.docs !== null) {
          if (typeof item.docs !== "string") {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].docs must be a string", { index }),
            };
          }
          const docs = item.docs.trim();
          if (docs) {
            if (docs.length > MAX_HARNESS_SETUP_DOCS_CHARS) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].docs cannot exceed {max} characters", {
                  index,
                  max: MAX_HARNESS_SETUP_DOCS_CHARS,
                }),
              };
            }
            if (!isHttpUrl(docs)) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].docs must be an http(s) URL", { index }),
              };
            }
            method.docs = docs;
          }
        }
        if (item.recommended !== undefined && item.recommended !== null) {
          if (typeof item.recommended !== "boolean") {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].recommended must be a boolean", { index }),
            };
          }
          if (item.recommended) method.recommended = true;
        }
        if (item.kind === "api-key") {
          if (typeof item.env !== "string" || !HARNESS_ENV_NAME_RE.test(item.env)) {
            return {
              ok: false,
              error: t(
                "setup.auth.methods[{index}].env is invalid: {env} (must match {pattern})",
                { index, env: JSON.stringify(item.env), pattern: HARNESS_ENV_NAME_RE },
              ),
            };
          }
          if (envNames.has(item.env)) {
            return {
              ok: false,
              error: t("Duplicate setup.auth api-key env: {env}", { env: item.env }),
            };
          }
          envNames.add(item.env);
          if (typeof item.secretKey !== "string" || !HARNESS_SECRET_KEY_RE.test(item.secretKey)) {
            return {
              ok: false,
              error: t(
                "setup.auth.methods[{index}].secretKey is invalid: {secretKey} (only letters, digits, . _ : - are allowed, up to 120 characters)",
                { index, secretKey: JSON.stringify(item.secretKey) },
              ),
            };
          }
          method.env = item.env;
          method.secretKey = item.secretKey;
          if (item.placeholder !== undefined && item.placeholder !== null) {
            if (typeof item.placeholder !== "string") {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].placeholder must be a string", { index }),
              };
            }
            const placeholder = item.placeholder.trim();
            if (placeholder.length > MAX_HARNESS_SETUP_PLACEHOLDER_CHARS) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].placeholder cannot exceed {max} characters", {
                  index,
                  max: MAX_HARNESS_SETUP_PLACEHOLDER_CHARS,
                }),
              };
            }
            if (placeholder) method.placeholder = placeholder;
          }
          for (const field of ["provision", "deprovision"]) {
            const value = item[field];
            if (value === undefined || value === null) continue;
            if (!isPlainObject(value)) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].{field} must be an object", { index, field }),
              };
            }
            if (typeof value.command !== "string" || !value.command.trim()) {
              return {
                ok: false,
                error: t(
                  "setup.auth.methods[{index}].{field}.command must be a non-empty string",
                  { index, field },
                ),
              };
            }
            const provisionCommand = value.command.trim();
            if (provisionCommand.length > MAX_HARNESS_SETUP_COMMAND_CHARS) {
              return {
                ok: false,
                error: t(
                  "setup.auth.methods[{index}].{field}.command cannot exceed {max} characters",
                  { index, field, max: MAX_HARNESS_SETUP_COMMAND_CHARS },
                ),
              };
            }
            if (/[\0\r\n]/.test(provisionCommand)) {
              return {
                ok: false,
                error: t(
                  "setup.auth.methods[{index}].{field}.command must not contain NUL, CR, or LF characters",
                  { index, field },
                ),
              };
            }
            const normalizedProvision = { command: provisionCommand };
            if (value.args !== undefined && value.args !== null) {
              if (!Array.isArray(value.args)) {
                return {
                  ok: false,
                  error: t("setup.auth.methods[{index}].{field}.args must be an array of strings", {
                    index,
                    field,
                  }),
                };
              }
              if (value.args.length > MAX_HARNESS_SETUP_AUTH_ARGS) {
                return {
                  ok: false,
                  error: t(
                    "setup.auth.methods[{index}].{field}.args may contain at most {max} items",
                    { index, field, max: MAX_HARNESS_SETUP_AUTH_ARGS },
                  ),
                };
              }
              const provisionArgs = [];
              for (let argIndex = 0; argIndex < value.args.length; argIndex += 1) {
                const arg = value.args[argIndex];
                if (typeof arg !== "string" || arg.length > MAX_HARNESS_ARG_CHARS) {
                  return {
                    ok: false,
                    error: t(
                      "setup.auth.methods[{index}].{field}.args[{argIndex}] must be a string of at most {max} characters",
                      { index, field, argIndex, max: MAX_HARNESS_ARG_CHARS },
                    ),
                  };
                }
                if (/[\0\r\n]/.test(arg)) {
                  return {
                    ok: false,
                    error: t(
                      "setup.auth.methods[{index}].{field}.args[{argIndex}] must not contain NUL, CR, or LF characters",
                      { index, field, argIndex },
                    ),
                  };
                }
                provisionArgs.push(arg);
              }
              if (provisionArgs.length) normalizedProvision.args = provisionArgs;
            }
            if (field === "provision" && value.stdin !== undefined && value.stdin !== null) {
              if (value.stdin !== "secret") {
                return {
                  ok: false,
                  error: t('setup.auth.methods[{index}].provision.stdin must be "secret"', {
                    index,
                  }),
                };
              }
              normalizedProvision.stdin = "secret";
            }
            if (field === "deprovision" && value.stdin !== undefined && value.stdin !== null) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].deprovision.stdin is not supported", {
                  index,
                }),
              };
            }
            method[field] = normalizedProvision;
          }
        } else if (item.kind === "login") {
          if (typeof item.command !== "string" || !item.command.trim()) {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].command must be a non-empty string", { index }),
            };
          }
          const command = item.command.trim();
          if (command.length > MAX_HARNESS_SETUP_COMMAND_CHARS) {
            return {
              ok: false,
              error: t("setup.auth.methods[{index}].command cannot exceed {max} characters", {
                index,
                max: MAX_HARNESS_SETUP_COMMAND_CHARS,
              }),
            };
          }
          if (/[\0\r\n]/.test(command)) {
            return {
              ok: false,
              error: t(
                "setup.auth.methods[{index}].command must not contain NUL, CR, or LF characters",
                { index },
              ),
            };
          }
          method.command = command;
          if (item.args !== undefined && item.args !== null) {
            if (!Array.isArray(item.args)) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].args must be an array of strings", { index }),
              };
            }
            if (item.args.length > MAX_HARNESS_SETUP_AUTH_ARGS) {
              return {
                ok: false,
                error: t("setup.auth.methods[{index}].args may contain at most {max} items", {
                  index,
                  max: MAX_HARNESS_SETUP_AUTH_ARGS,
                }),
              };
            }
            const args = [];
            for (let argIndex = 0; argIndex < item.args.length; argIndex += 1) {
              const value = item.args[argIndex];
              if (typeof value !== "string" || value.length > MAX_HARNESS_ARG_CHARS) {
                return {
                  ok: false,
                  error: t(
                    "setup.auth.methods[{index}].args[{argIndex}] must be a string of at most {max} characters",
                    { index, argIndex, max: MAX_HARNESS_ARG_CHARS },
                  ),
                };
              }
              if (/[\0\r\n]/.test(value)) {
                return {
                  ok: false,
                  error: t(
                    "setup.auth.methods[{index}].args[{argIndex}] must not contain NUL, CR, or LF characters",
                    { index, argIndex },
                  ),
                };
              }
              args.push(value);
            }
            if (args.length) method.args = args;
          }
          if (item.loopback === true) method.loopback = true;
          if (item.needsInput === false) method.needsInput = false;
        }
        methods.push(method);
      }
      if (methods.length) setup.auth = { methods };
    }
  }

  if (!setup.docs && !setup.envHint && !setup.envTemplate && !setup.install && !setup.auth) {
    return { ok: true, value: undefined };
  }
  return { ok: true, value: setup };
}

/**
 * Validate a single harness contribution from a plugin and resolve its adapter
 * files inside the plugin directory. Pure with respect to plugin state: it only
 * reads the plugin directory to verify and hash adapter files.
 *
 * Returns `{ ok: true, harness, files }` where `harness` is the public
 * normalized descriptor sent to the Host and `files` is metadata only
 * (`[{ path, sha256, size }]`, contents are read on demand by
 * harnessContributions()).
 */
export function normalizePluginHarness(plugin, raw) {
  const pluginId =
    plugin && typeof plugin === "object" && typeof plugin.id === "string" ? plugin.id : "";
  const prefix = pluginId ? t('Harness of plugin "{pluginId}"', { pluginId }) : t("Harness");
  const fail = (message) => ({ ok: false, error: message });
  if (!isPlainObject(raw)) return fail(t("{prefix} definition must be an object", { prefix }));
  const failOne = (message) => {
    const label = typeof raw.id === "string" && raw.id ? `Harness "${raw.id}"` : prefix;
    return fail(t("{label} is invalid: {message}", { label, message }));
  };
  if (typeof raw.id !== "string" || !HARNESS_ID_RE.test(raw.id)) {
    return fail(
      t("{prefix} id is invalid: {id} (must match {pattern})", {
        prefix,
        id: JSON.stringify(raw.id),
        pattern: HARNESS_ID_RE,
      }),
    );
  }
  const id = raw.id;
  if (typeof raw.kind !== "string" || !HARNESS_ID_RE.test(raw.kind)) {
    return failOne(
      t("kind is invalid: {kind} (must match {pattern})", {
        kind: JSON.stringify(raw.kind),
        pattern: HARNESS_ID_RE,
      }),
    );
  }
  const kind = raw.kind;
  const environment = raw.environment === undefined ? null : raw.environment;
  if (environment !== null && environment !== "auto" && environment !== "system" && environment !== "managed") {
    return failOne(t("environment must be auto, system, or managed"));
  }
  if (typeof raw.name !== "string" || !raw.name.trim()) {
    return failOne(t("name must be a non-empty string"));
  }
  const name = raw.name.trim();
  if (name.length > MAX_HARNESS_NAME_CHARS) {
    return failOne(
      t("name cannot exceed {max} characters (currently {current})", {
        max: MAX_HARNESS_NAME_CHARS,
        current: name.length,
      }),
    );
  }

  let description;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") return failOne(t("description must be a string"));
    if (raw.description.trim()) description = raw.description.trim();
  }

  const argsResult = normalizeHarnessStringArray(raw.args, "args", { fallback: [] });
  if (!argsResult.ok) return failOne(argsResult.error);
  const args = argsResult.value;

  const versionArgsResult = normalizeHarnessStringArray(raw.versionArgs, "versionArgs", {
    fallback: [],
  });
  if (!versionArgsResult.ok) return failOne(versionArgsResult.error);
  const versionArgs = versionArgsResult.value;

  let pluginConnectionId;
  if (raw.pluginConnectionId !== undefined && raw.pluginConnectionId !== null) {
    if (typeof raw.pluginConnectionId !== "string" || !raw.pluginConnectionId.trim()) {
      return failOne(t("pluginConnectionId must be a non-empty string"));
    }
    pluginConnectionId = raw.pluginConnectionId.trim();
    if (pluginConnectionId.length > MAX_HARNESS_CONNECTION_ID_CHARS) {
      return failOne(
        t("pluginConnectionId cannot exceed {max} characters", {
          max: MAX_HARNESS_CONNECTION_ID_CHARS,
        }),
      );
    }
    if (/[\x00-\x1f\x7f]/.test(pluginConnectionId)) {
      return failOne(t("pluginConnectionId must not contain control characters"));
    }
  }

  let version;
  if (raw.version !== undefined && raw.version !== null) {
    if (typeof raw.version !== "string") return failOne(t("version must be a string"));
    if (raw.version.trim()) {
      version = raw.version.trim();
      if (version.length > MAX_HARNESS_VERSION_CHARS) {
        return failOne(
          t("version cannot exceed {max} characters (currently {current})", {
            max: MAX_HARNESS_VERSION_CHARS,
            current: version.length,
          }),
        );
      }
      if (/[\0\r\n]/.test(version)) {
        return failOne(t("version must not contain NUL, CR, or LF characters"));
      }
    }
  }

  const envResult = normalizeHarnessEnvObject(raw.env, "env");
  if (!envResult.ok) return failOne(envResult.error);
  const env = envResult.value && Object.keys(envResult.value).length ? envResult.value : undefined;

  let minNodeVersion;
  if (raw.minNodeVersion !== undefined && raw.minNodeVersion !== null) {
    if (typeof raw.minNodeVersion !== "string") {
      return failOne(t("minNodeVersion must be a string"));
    }
    const value = raw.minNodeVersion.trim().replace(/^v/, "");
    if (!value) {
      minNodeVersion = undefined;
    } else if (value.length > MAX_HARNESS_VERSION_CHARS || !parseSemver(value)) {
      return failOne(t("minNodeVersion must be a valid semantic version"));
    } else {
      minNodeVersion = value;
    }
  }

  const secretsResult = normalizeHarnessSecrets(raw.secrets);
  if (!secretsResult.ok) return failOne(secretsResult.error);
  const secrets =
    secretsResult.value && Object.keys(secretsResult.value).length ? secretsResult.value : undefined;

  let supportsOnlyA = false;
  if (raw.supportsOnlyA !== undefined && raw.supportsOnlyA !== null) {
    if (typeof raw.supportsOnlyA !== "boolean") {
      return failOne(t("supportsOnlyA must be a boolean"));
    }
    supportsOnlyA = raw.supportsOnlyA;
  }
  let onlyA = null;
  if (raw.onlyA !== undefined && raw.onlyA !== null) {
    if (!isPlainObject(raw.onlyA)) return failOne(t("onlyA must be an object"));
    const onlyAArgsResult = normalizeHarnessStringArray(raw.onlyA.args, "onlyA.args", {
      fallback: [],
    });
    if (!onlyAArgsResult.ok) return failOne(onlyAArgsResult.error);
    const onlyAEnvResult = normalizeHarnessEnvObject(raw.onlyA.env, "onlyA.env");
    if (!onlyAEnvResult.ok) return failOne(onlyAEnvResult.error);
    const onlyAArgs = onlyAArgsResult.value;
    const onlyAEnv = onlyAEnvResult.value;
    const hasStrategy =
      onlyAArgs.length > 0 || Boolean(onlyAEnv && Object.keys(onlyAEnv).length > 0);
    if (hasStrategy) {
      onlyA = { args: onlyAArgs };
      if (onlyAEnv && Object.keys(onlyAEnv).length) onlyA.env = onlyAEnv;
    }
  }
  if (supportsOnlyA && !onlyA) {
    return failOne(
      t("When supportsOnlyA is true, a non-empty onlyA.args or onlyA.env is required"),
    );
  }
  let creatable = true;
  if (raw.creatable !== undefined && raw.creatable !== null) {
    if (typeof raw.creatable !== "boolean") return failOne(t("creatable must be a boolean"));
    creatable = raw.creatable;
  }

  const hasAdapter = raw.adapter !== undefined && raw.adapter !== null;
  let adapter;
  let command;
  const files = [];
  if (hasAdapter) {
    if (raw.command !== undefined && raw.command !== null) {
      return failOne(t("command cannot be provided when using adapter"));
    }
    if (!isPlainObject(raw.adapter)) return failOne(t("adapter must be an object"));
    const entryError = validateHarnessRelativePath(raw.adapter.entry, "adapter.entry");
    if (entryError) return failOne(entryError);
    const entry = raw.adapter.entry;
    if (
      raw.adapter.files !== undefined &&
      raw.adapter.files !== null &&
      !Array.isArray(raw.adapter.files)
    ) {
      return failOne(t("adapter.files must be an array of strings"));
    }
    const declared =
      raw.adapter.files === undefined || raw.adapter.files === null
        ? [entry]
        : raw.adapter.files.slice();
    for (let index = 0; index < declared.length; index += 1) {
      const fileError = validateHarnessRelativePath(
        declared[index],
        `adapter.files[${index}]`,
      );
      if (fileError) return failOne(fileError);
    }
    if (!declared.includes(entry)) declared.push(entry);
    if (declared.length > MAX_PLUGIN_HARNESS_FILES) {
      return failOne(
        t("Adapter file count exceeds the limit of {max} (currently {current})", {
          max: MAX_PLUGIN_HARNESS_FILES,
          current: declared.length,
        }),
      );
    }
    const seenPaths = new Set();
    for (const relativePath of declared) {
      if (seenPaths.has(relativePath)) {
        return failOne(t("Duplicate adapter file path: {path}", { path: relativePath }));
      }
      seenPaths.add(relativePath);
    }
    const dirInput =
      typeof plugin === "string"
        ? plugin
        : plugin && typeof plugin === "object" && typeof plugin.dir === "string"
          ? plugin.dir
          : "";
    if (!dirInput) return failOne(t("Missing plugin directory; cannot validate adapter files"));
    const pluginDir = resolve(dirInput);
    let pluginDirReal;
    try {
      pluginDirReal = realpathSync(pluginDir);
    } catch {
      return failOne(t("Plugin directory does not exist: {dir}", { dir: dirInput }));
    }
    let totalBytes = 0;
    for (const relativePath of declared) {
      const absPath = resolve(pluginDir, ...relativePath.split("/"));
      if (!isInside(pluginDir, absPath)) {
        return failOne(
          t("Adapter file path is outside the plugin directory: {path}", { path: relativePath }),
        );
      }
      let realPath;
      try {
        realPath = realpathSync(absPath);
      } catch {
        return failOne(t("Adapter file does not exist: {path}", { path: relativePath }));
      }
      if (!isInside(pluginDirReal, realPath)) {
        return failOne(
          t(
            "Adapter file must be inside the plugin directory (symlinks pointing outside the plugin directory are not allowed): {path}",
            { path: relativePath },
          ),
        );
      }
      let stat;
      try {
        stat = statSync(realPath);
      } catch {
        return failOne(t("Adapter file does not exist: {path}", { path: relativePath }));
      }
      if (!stat.isFile()) {
        return failOne(t("Adapter file must be a regular file: {path}", { path: relativePath }));
      }
      if (stat.size > MAX_PLUGIN_HARNESS_FILE_BYTES) {
        return failOne(
          t("Adapter file exceeds the single-file size limit ({max} bytes): {path}", {
            max: MAX_PLUGIN_HARNESS_FILE_BYTES,
            path: relativePath,
          }),
        );
      }
      let buffer;
      try {
        buffer = readFileSync(realPath);
      } catch (error) {
        return failOne(
          t("Unable to read adapter file {path}: {error}", {
            path: relativePath,
            error: error?.message || error,
          }),
        );
      }
      if (buffer.length > MAX_PLUGIN_HARNESS_FILE_BYTES) {
        return failOne(
          t("Adapter file exceeds the single-file size limit ({max} bytes): {path}", {
            max: MAX_PLUGIN_HARNESS_FILE_BYTES,
            path: relativePath,
          }),
        );
      }
      // Files are shipped to the Host as UTF-8 text; reject binary content up
      // front instead of failing the whole Host sync with a sha256 mismatch.
      if (!Buffer.from(buffer.toString("utf8"), "utf8").equals(buffer)) {
        return failOne(t("Adapter file must be UTF-8 text: {path}", { path: relativePath }));
      }
      totalBytes += buffer.length;
      if (totalBytes > MAX_PLUGIN_HARNESS_TOTAL_BYTES) {
        return failOne(
          t("Adapter files exceed the total size limit ({max} bytes)", {
            max: MAX_PLUGIN_HARNESS_TOTAL_BYTES,
          }),
        );
      }
      files.push({
        path: relativePath,
        sha256: createHash("sha256").update(buffer).digest("hex"),
        size: buffer.length,
      });
    }
    adapter = { entry };
  } else {
    if (typeof raw.command !== "string" || !raw.command.trim()) {
      return failOne(t("Must provide an adapter or a non-empty command"));
    }
    command = raw.command.trim();
  }

  const harness = { id, kind, name };
  if (description !== undefined) harness.description = description;
  if (command !== undefined) harness.command = command;
  if (environment) harness.environment = environment;
  harness.args = args;
  if (versionArgs.length) harness.versionArgs = versionArgs;
  if (version !== undefined) harness.version = version;
  if (pluginConnectionId !== undefined) harness.pluginConnectionId = pluginConnectionId;
  if (minNodeVersion !== undefined) harness.minNodeVersion = minNodeVersion;
  if (env) harness.env = env;
  harness.supportsOnlyA = supportsOnlyA;
  if (!creatable) harness.creatable = false;
  if (onlyA) harness.onlyA = onlyA;
  if (adapter) harness.adapter = adapter;
  if (secrets) harness.secrets = secrets;
  const setupResult = normalizeHarnessSetup(raw.setup);
  if (!setupResult.ok) return failOne(setupResult.error);
  if (setupResult.value) harness.setup = setupResult.value;
  return { ok: true, harness, files };
}

/**
 * Highest minimum Node.js version required by a Harness contribution, from
 * either its explicit metadata or its setup install components.
 */
export function harnessMinNodeVersion(harness) {
  const candidates = [];
  const add = (value) => {
    if (typeof value !== "string") return;
    const text = value.trim().replace(/^v/, "");
    if (text && parseSemver(text)) candidates.push(text);
  };
  add(harness?.minNodeVersion);
  const install = Array.isArray(harness?.setup?.install) ? harness.setup.install : [];
  for (const component of install) add(component?.minNodeVersion);
  if (!candidates.length) return null;
  let best = candidates[0];
  for (const candidate of candidates.slice(1)) {
    if (compareSemver(parseSemver(candidate), parseSemver(best)) > 0) best = candidate;
  }
  return best;
}

/** Deep-enough copy of a public harness descriptor returned to the controller. */
function cloneHarnessDescriptor(harness) {
  const clone = { ...harness };
  // Setup metadata stays on the client (settings UI); only the launch
  // descriptor is synced to a Host.
  delete clone.setup;
  clone.args = [...(harness.args || [])];
  if (Array.isArray(harness.versionArgs)) clone.versionArgs = [...harness.versionArgs];
  if (harness.env) clone.env = { ...harness.env };
  if (harness.onlyA) {
    clone.onlyA = { args: [...(harness.onlyA.args || [])] };
    if (harness.onlyA.env) clone.onlyA.env = { ...harness.onlyA.env };
  }
  if (harness.creatable === false) clone.creatable = false;
  if (harness.adapter) clone.adapter = { ...harness.adapter };
  if (harness.secrets) clone.secrets = { ...harness.secrets };
  if (harness.environment) clone.environment = harness.environment;
  return clone;
}

/**
 * Validate theme packs returned by the extension host. The host already
 * validates `ctx.themes.register` contributions; this second pass keeps the
 * main process safe if a host message is malformed or a plugin registers
 * themes dynamically.
 */
function normalizePluginThemes(rawThemes) {
  const list = Array.isArray(rawThemes) ? rawThemes : [];
  if (list.length > MAX_PLUGIN_THEME_PACKS) {
    return {
      themes: [],
      error: t("Plugin theme pack count exceeds the limit of {max}", {
        max: MAX_PLUGIN_THEME_PACKS,
      }),
    };
  }
  const themes = [];
  const seenIds = new Set();
  for (const raw of list) {
    const normalized = normalizeThemeContribution(raw);
    if (!normalized.ok) {
      return { themes: [], error: t(normalized.error.key, normalized.error.vars) };
    }
    if (seenIds.has(normalized.theme.id)) {
      return {
        themes: [],
        error: t("Duplicate theme pack id: {id}", { id: normalized.theme.id }),
      };
    }
    seenIds.add(normalized.theme.id);
    themes.push(normalized.theme);
  }
  return { themes, error: null };
}

/**
 * Validate desktop pet metadata returned by the extension host. The host
 * already validates `ctx.pets.register` contributions; this second pass keeps
 * the main process safe if a host message is malformed and enforces the
 * per-plugin cap. The view returned by `pet.render` stays declarative and is
 * sanitized again in the renderer before it reaches the DOM.
 */
function normalizePluginPets(rawPets) {
  const list = Array.isArray(rawPets) ? rawPets : [];
  if (list.length > MAX_PLUGIN_PETS) {
    return {
      pets: [],
      error: t("Plugin pet count exceeds the limit of {max}", { max: MAX_PLUGIN_PETS }),
    };
  }
  const pets = [];
  const seenIds = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { pets: [], error: t("Plugin returned invalid pet data") };
    }
    if (typeof raw.id !== "string" || !raw.id) {
      return { pets: [], error: t("Plugin returned invalid pet data") };
    }
    if (seenIds.has(raw.id)) {
      return { pets: [], error: t("Duplicate pet id: {id}", { id: raw.id }) };
    }
    seenIds.add(raw.id);
    pets.push({
      id: raw.id,
      title: typeof raw.title === "string" && raw.title ? raw.title : raw.id,
      description: typeof raw.description === "string" ? raw.description : "",
    });
  }
  return { pets, error: null };
}

/** Reset all harness contribution state on a plugin descriptor. */
export function clearHarnessState(plugin) {
  if (!plugin || typeof plugin !== "object") return;
  plugin.harnesses = [];
  plugin.harnessErrors = [];
  plugin.harnessFiles = [];
}

export function parseSemver(value) {
  const match = String(value || "")
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] || "",
  };
}

function comparePrerelease(a, b) {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xn) {
      return -1;
    } else if (yn) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1;
  }
  return comparePrerelease(a.pre, b.pre);
}

/** Check a version against a small but practical subset of semver ranges. */
export function satisfiesVersion(version, range) {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const text = String(range ?? "").trim();
  if (!text || text === "*") return true;
  for (const rawPart of text.split(/\s+/).filter(Boolean)) {
    let op = "=";
    let targetText = rawPart;
    for (const prefix of [">=", "<=", ">", "<", "^", "~", "="]) {
      if (rawPart.startsWith(prefix)) {
        op = prefix;
        targetText = rawPart.slice(prefix.length);
        break;
      }
    }
    const target = parseSemver(targetText);
    if (!target) return false;
    const cmp = compareSemver(parsed, target);
    if (op === "=" && cmp !== 0) return false;
    if (op === ">" && cmp <= 0) return false;
    if (op === ">=" && cmp < 0) return false;
    if (op === "<" && cmp >= 0) return false;
    if (op === "<=" && cmp > 0) return false;
    if (op === "^") {
      if (cmp < 0) return false;
      if (target.major > 0) {
        if (parsed.major !== target.major) return false;
      } else if (target.minor > 0) {
        if (parsed.major !== 0 || parsed.minor !== target.minor) return false;
      } else if (parsed.major !== 0 || parsed.minor !== 0 || parsed.patch !== target.patch) {
        return false;
      }
    }
    if (op === "~") {
      if (cmp < 0) return false;
      if (parsed.major !== target.major || parsed.minor !== target.minor) return false;
    }
  }
  return true;
}

export function validatePluginManifest(manifest, { dir, appVersion } = {}) {
  const errors = [];
  const warnings = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { errors: [t("plugin.json must be a JSON object")], warnings, manifest: null };
  }
  const id = typeof manifest.id === "string" ? manifest.id.trim() : "";
  if (!id) errors.push(t("Missing id"));
  else if (!ID_RE.test(id)) errors.push(t("id may only contain letters, digits, . _ - @"));
  const name =
    typeof manifest.name === "string" && manifest.name.trim()
      ? manifest.name.trim()
      : id || t("Unnamed plugin");
  const version =
    typeof manifest.version === "string" && manifest.version.trim() ? manifest.version.trim() : "0.0.0";
  const description = typeof manifest.description === "string" ? manifest.description : "";
  const locales = normalizeLocalizedFields(manifest.locales, PLUGIN_LOCALE_LIMITS);
  const apiVersion = manifest.apiVersion;
  if (!Number.isInteger(apiVersion)) errors.push(t("apiVersion must be an integer"));
  else if (apiVersion !== PLUGIN_API_VERSION) {
    errors.push(
      t("Unsupported plugin API version {apiVersion}; currently supports {supported}", {
        apiVersion,
        supported: PLUGIN_API_VERSION,
      }),
    );
  }
  const main = typeof manifest.main === "string" ? manifest.main.trim() : "";
  let mainPath = null;
  if (!main) errors.push(t("Missing main"));
  else if (isAbsolute(main)) errors.push(t("main must be a path relative to the plugin directory"));
  else if (dir) {
    mainPath = resolve(dir, main);
    if (!isInside(dir, mainPath)) {
      errors.push(t("main must be inside the plugin directory"));
      mainPath = null;
    } else if (!existsSync(mainPath)) {
      errors.push(t("Entry file does not exist: {main}", { main }));
    }
  }
  const transportMain =
    typeof manifest.transportMain === "string" ? manifest.transportMain.trim() : "";
  let transportMainPath = null;
  if (transportMain) {
    if (isAbsolute(transportMain)) {
      errors.push(t("transportMain must be a path relative to the plugin directory"));
    } else if (dir) {
      transportMainPath = resolve(dir, transportMain);
      if (!isInside(dir, transportMainPath)) {
        errors.push(t("transportMain must be inside the plugin directory"));
        transportMainPath = null;
      } else if (!existsSync(transportMainPath)) {
        errors.push(t("Transport entry file does not exist: {main}", { main: transportMain }));
        transportMainPath = null;
      }
    }
  }
  let engines = null;
  if (manifest.engines !== undefined) {
    if (!manifest.engines || typeof manifest.engines !== "object" || Array.isArray(manifest.engines)) {
      errors.push(t("engines must be an object"));
    } else {
      const range = manifest.engines.acpRemote;
      if (range !== undefined) {
        if (typeof range !== "string" || !range.trim()) {
          errors.push(t("engines.acpRemote must be a non-empty string"));
        } else {
          if (appVersion && !satisfiesVersion(appVersion, range)) {
            errors.push(
              t("Requires acpRemote {required}, currently {version}", {
                required: range,
                version: appVersion,
              }),
            );
          } else if (!appVersion) {
            warnings.push(t("Missing host version; cannot check engines.acpRemote"));
          }
          engines = { acpRemote: range };
        }
      }
    }
  }
  let permissions = [];
  if (manifest.permissions !== undefined) {
    if (
      !Array.isArray(manifest.permissions) ||
      manifest.permissions.some((item) => typeof item !== "string")
    ) {
      warnings.push(t("permissions must be an array of strings and was ignored"));
    } else {
      permissions = [...manifest.permissions];
    }
  }
  let category;
  if (manifest.category !== undefined) {
    const normalized = normalizePluginCategory(manifest.category, id);
    category = normalized.category;
    if (normalized.warning) warnings.push(normalized.warning);
  }
  const normalizedTags = normalizePluginTags(manifest.tags, id);
  if (normalizedTags.warning) warnings.push(normalizedTags.warning);
  const normalizedPlatforms = normalizePluginPlatforms(manifest.platforms, id);
  if (normalizedPlatforms.warning) warnings.push(normalizedPlatforms.warning);
  return {
    errors,
    warnings,
    manifest: {
      id,
      name,
      version,
      description,
      locales,
      apiVersion,
      engines,
      main,
      mainPath,
      ...(transportMain ? { transportMain, transportMainPath } : {}),
      permissions,
      category,
      platforms: normalizedPlatforms.platforms,
      tags: normalizedTags.tags,
    },
  };
}

function assertLocalFile(dir, file) {
  if (!isInside(dir, realpathSync(file)) || !lstatSync(file).isFile()) {
    throw new Error(t("main must be inside the plugin directory"));
  }
}

function stopWatching(session) {
  clearTimeout(session.timer);
  session.watcher?.close();
  session.watcher = null;
}

export class PluginManager {
  constructor({
    stateDir,
    userPluginsDir,
    officialPluginsDir,
    hostScriptPath,
    android = false,
    appVersion,
    secretCodec,
    marketUrl,
    fetchImpl,
    log,
    onChange,
    locale,
  } = {}) {
    if (!stateDir) throw new Error(t("PluginManager requires stateDir"));
    this.stateDir = stateDir;
    this.locale = matchLocale(locale) || getLocale();
    this.userPluginsDir = userPluginsDir || join(stateDir, "plugins");
    this.officialPluginsDir = officialPluginsDir || null;
    this.android = android;
    this.hostScriptPath = hostScriptPath || join(__dirname, "plugin-host.mjs");
    this.appVersion = appVersion || readDefaultAppVersion();
    this.marketUrl = marketUrl || DEFAULT_PLUGIN_MARKET_URL;
    this.fetchImpl = typeof fetchImpl === "function" ? fetchImpl : null;
    this.marketBusy = new Set();
    /** Serializes plugin-host activation commits across concurrent market operations. */
    this.marketCommitQueue = Promise.resolve();
    this.development = new Map();
    this.pluginLogs = new Map();
    this.statePath = join(stateDir, "plugins.json");
    this.log = typeof log === "function" ? log : (level, pluginId, message) => {
      if (level === "error") console.error(`[plugin${pluginId ? ` ${pluginId}` : ""}] ${message}`);
    };
    this.changeListeners = new Set();
    if (typeof onChange === "function") this.changeListeners.add(onChange);
    this.harnessChangeListeners = new Set();
    this.streamListeners = new Set();
    this.secrets = new SecretStore({
      file: join(stateDir, "plugin-secrets.json"),
      codec: secretCodec || null,
      log: (level, pluginId, message) => this.emitLog(pluginId, level, message),
    });
    // Per-plugin JSON data for ctx.storage lives in its own directory so it is
    // never serialized into state.json or mixed into the plugin secret store.
    this.storage = new PluginStorage({
      dir: join(stateDir, "plugin-data"),
      log: (level, pluginId, message) => this.emitLog(pluginId, level, message),
    });
    this.plugins = [];
    this.enabled = {};
    /** pluginId -> persisted provenance (market/package origin + publisher). */
    this.installInfo = {};
    /** pluginId -> last fetched market catalog entry, used for legacy installs. */
    this.marketCatalog = new Map();
    this.coreCall = null;
    this.generation = 0;
    this.requestSeq = 0;
    this.pendingRequests = new Map();
    this.child = null;
    this.rl = null;
    this.ready = false;
    this.activeIds = new Set();
    this.pendingEvents = [];
    this.resolveReady = null;
    this.restartTimer = null;
    this.crashTimes = [];
    this.disposed = false;
    this.hostPromise = Promise.resolve({ ok: true });
  }

  onChange(fn) {
    if (typeof fn !== "function") return () => {};
    this.changeListeners.add(fn);
    return () => this.changeListeners.delete(fn);
  }

  onHarnessChange(fn) {
    if (typeof fn !== "function") return () => {};
    this.harnessChangeListeners.add(fn);
    return () => this.harnessChangeListeners.delete(fn);
  }

  onStream(fn) {
    if (typeof fn !== "function") return () => {};
    this.streamListeners.add(fn);
    return () => this.streamListeners.delete(fn);
  }

  emitStream(message) {
    for (const listener of [...this.streamListeners]) {
      try {
        listener(message);
      } catch {
        /* stream listeners must not break plugin host supervision */
      }
    }
  }

  /**
   * Notify listeners that the set of contributed harnesses may have changed.
   * Called after a plugin host (re)start settles and after a terminal failure,
   * never during transitional loading.
   */
  emitHarnessChange() {
    for (const listener of [...this.harnessChangeListeners]) {
      try {
        listener();
      } catch {
        /* listeners must not break harness contribution lifecycle */
      }
    }
  }

  setCoreCall(fn) {
    this.coreCall = typeof fn === "function" ? fn : null;
  }

  emitChange() {
    for (const listener of [...this.changeListeners]) {
      try {
        listener();
      } catch {
        /* listeners must not break plugin lifecycle */
      }
    }
  }

  emitLog(pluginId, level, message) {
    try {
      if (pluginId && this.plugins.some((plugin) => plugin.id === pluginId)) {
        const logs = this.pluginLogs.get(pluginId) || [];
        logs.push({
          at: new Date().toISOString(),
          level: String(level).slice(0, 20),
          message: String(message ?? "").slice(0, 4096),
        });
        if (logs.length > 100) logs.shift();
        this.pluginLogs.set(pluginId, logs);
      }
      this.log(level, pluginId || null, String(message ?? ""));
    } catch {
      /* ignore logger failures */
    }
  }

  getPluginLogs(pluginId) {
    return { ok: true, logs: (this.pluginLogs.get(pluginId) || []).map((row) => ({ ...row })) };
  }

  readState() {
    let parsed = null;
    try {
      if (existsSync(this.statePath)) parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
    } catch (error) {
      this.emitLog(
        null,
        "warn",
        t("Unable to read plugin state file: {error}", { error: error.message || error }),
      );
    }
    const enabled = parsed && typeof parsed === "object" ? parsed.enabled : null;
    this.enabled =
      enabled && typeof enabled === "object" && !Array.isArray(enabled)
        ? Object.fromEntries(
            Object.entries(enabled).filter(([key, value]) => typeof key === "string" && typeof value === "boolean"),
          )
        : {};
    const installInfo = parsed && typeof parsed === "object" ? parsed.installInfo : null;
    this.installInfo = {};
    if (installInfo && typeof installInfo === "object" && !Array.isArray(installInfo)) {
      for (const [id, value] of Object.entries(installInfo)) {
        if (typeof id !== "string" || !id) continue;
        const entry = normalizeInstallInfoEntry(value);
        if (entry) this.installInfo[id] = entry;
      }
    }
  }

  saveState() {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      const payload = { version: 1, enabled: this.enabled };
      if (Object.keys(this.installInfo).length) payload.installInfo = this.installInfo;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
      renameSync(tmp, this.statePath);
    } catch (error) {
      this.emitLog(
        null,
        "error",
        t("Failed to save plugin state: {error}", { error: error.message || error }),
      );
    }
  }

  pluginEnabled(plugin) {
    if (!plugin.valid) return false;
    if (plugin.development) return this.development.get(plugin.id)?.enabled === true;
    if (Object.prototype.hasOwnProperty.call(this.enabled, plugin.id)) {
      return this.enabled[plugin.id] === true;
    }
    return plugin.source === "official";
  }

  setInstallInfo(pluginId, info, { persist = true } = {}) {
    const normalized = normalizeInstallInfoEntry(info);
    if (!normalized) return;
    this.installInfo[pluginId] = normalized;
    if (persist) this.saveState();
  }

  installationInfoFor(plugin) {
    if (!plugin) return { origin: "local", official: false, publisher: null };
    if (plugin.development) return { origin: "development", official: false, publisher: null };
    if (plugin.source === "official") return { origin: "official", official: false, publisher: null };
    const info = this.installInfo[plugin.id];
    if (info) {
      return {
        origin: info.origin,
        official: info.origin === "market" && info.official === true,
        publisher: info.publisher ? { ...info.publisher } : null,
        ...(info.marketUrl ? { marketUrl: info.marketUrl } : {}),
      };
    }
    // Legacy installs predate installInfo persistence. Prefer the current
    // market catalog entry (same id), then the official.* market namespace,
    // so old market plugins are not misreported as local user plugins.
    const entry = this.marketCatalog.get(plugin.id) || null;
    if (entry) {
      return {
        origin: "market",
        official: this.isOfficialMarketPlugin(plugin.id),
        publisher: entry.publisher ? { ...entry.publisher } : null,
        marketUrl: this.marketUrl,
      };
    }
    if (typeof plugin.id === "string" && plugin.id.startsWith("official.")) {
      return {
        origin: "market",
        official: this.isOfficialMarketPlugin(plugin.id),
        publisher: null,
        marketUrl: this.marketUrl,
      };
    }
    return { origin: "local", official: false, publisher: null };
  }

  rememberMarketIndex(index) {
    if (!index || !Array.isArray(index.plugins)) return;
    this.marketCatalog = new Map(index.plugins.map((entry) => [entry.id, entry]));
  }

  scan() {
    const found = [];
    const seen = new Set();
    const roots = [];
    if (this.officialPluginsDir) {
      roots.push({ dir: resolve(this.officialPluginsDir), source: "official" });
    }
    roots.push({ dir: resolve(this.userPluginsDir), source: "user" });
    for (const session of this.development.values()) {
      roots.push({ dir: dirname(session.path), source: "user", session });
    }
    for (const root of roots) {
      let entries = [];
      try {
        entries = root.session
          ? [{ name: basename(root.session.path) }]
          : readdirSync(root.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (!root.session && !entry.isDirectory()) continue;
        const pluginDir = resolve(root.dir, entry.name);
        const manifestPath = join(pluginDir, "plugin.json");
        if (!root.session && !existsSync(manifestPath)) continue;
        const errors = [];
        let raw = null;
        try {
          if (root.session) assertLocalFile(pluginDir, manifestPath);
          raw = JSON.parse(readFileSync(manifestPath, "utf8"));
        } catch (error) {
          errors.push(t("Unable to parse plugin.json: {error}", { error: error.message }));
        }
        let validated = { errors: [], warnings: [], manifest: null };
        if (!errors.length) {
          validated = validatePluginManifest(raw, { dir: pluginDir, appVersion: this.appVersion });
          errors.push(...validated.errors);
        }
        const manifest = validated.manifest || {};
        if (this.android && !manifest.platforms?.includes("android")) continue;
        // Keep a broken checkout detachable, and never let an edit change its
        // identity or move it into another plugin's storage/secret namespace.
        const id = root.session?.id || manifest.id || `${root.source}:${entry.name}`;
        if (root.session && !errors.length) {
          if (manifest.id !== id) errors.push(t("Expected plugin ID {id}. Reopen the folder to change it.", { id }));
          try {
            assertLocalFile(pluginDir, manifest.mainPath);
            if (manifest.transportMainPath) assertLocalFile(pluginDir, manifest.transportMainPath);
          } catch (error) {
            errors.push(error.message);
          }
        }
        if (seen.has(id)) {
          errors.push(
            t("Duplicate plugin id: {id} is already used by an earlier plugin", { id }),
          );
        }
        else seen.add(id);
        const valid = errors.length === 0;
        const descriptor = {
          id,
          name:
            manifest.name ||
            (raw && typeof raw.name === "string" && raw.name) ||
            entry.name,
          version:
            manifest.version ||
            (raw && typeof raw.version === "string" && raw.version) ||
            "0.0.0",
          description:
            manifest.description ||
            (raw && typeof raw.description === "string" && raw.description) ||
            "",
          locales: manifest.locales || null,
          source: root.source,
          development: Boolean(root.session),
          dir: pluginDir,
          apiVersion:
            manifest.apiVersion ??
            (raw && Number.isInteger(raw.apiVersion) ? raw.apiVersion : null),
          mainPath: manifest.mainPath || null,
          transportMainPath: manifest.transportMainPath || null,
          permissions: manifest.permissions || [],
          category: manifest.category || null,
          tags: manifest.tags || [],
          platforms: manifest.platforms || [],
          valid,
          errors,
          warnings: validated.warnings || [],
          enabled: false,
          panels: [],
          sidebar: [],
          pets: [],
          connections: [],
          settings: [],
          themes: [],
          harnesses: [],
          harnessErrors: [],
          harnessFiles: [],
          transports: [],
          capabilities: [],
          placements: [],
          status: valid ? "disabled" : "invalid",
          error: valid ? null : errors.join("; "),
        };
        if (valid) descriptor.enabled = this.pluginEnabled(descriptor);
        found.push(descriptor);
      }
    }
    this.plugins = found;
    return found;
  }

  list() {
    return this.plugins.map((plugin) => {
      const session = plugin.development && this.development.get(plugin.id);
      const hasSetupHarness = (plugin.harnesses || []).some(
        (harness) => harness && (!harness.adapter || harness.setup),
      );
      const settings = (plugin.settings || [])
        .filter((item) => item.id !== HARNESS_SETTINGS_ID)
        .map((item) => ({ ...item }));
      if (hasSetupHarness) {
        settings.push({
          id: HARNESS_SETTINGS_ID,
          title: t("Harness setup"),
          description: t("Install the Harness CLI or ACP adapter and customize its launch settings."),
        });
      }
      const installation = this.installationInfoFor(plugin);
      return {
        id: plugin.id,
        name: localizedField(plugin.locales, "name", this.locale, plugin.name),
        version: plugin.version,
        description: localizedField(plugin.locales, "description", this.locale, plugin.description),
        source: plugin.source,
        origin: installation.origin,
        publisher: installation.publisher ? { ...installation.publisher } : null,
        market: installation.marketUrl
          ? { url: installation.marketUrl, official: installation.official === true }
          : null,
        ...(session ? {
          development: {
            path: session.path,
            watch: Boolean(session.watcher),
            error: session.error,
            revision: this.generation,
          },
        } : {}),
        dir: plugin.dir,
        apiVersion: plugin.apiVersion,
        permissions: [...(plugin.permissions || [])],
        ...(plugin.category ? { category: plugin.category } : {}),
        tags: [...(plugin.tags || [])],
        platforms: [...(plugin.platforms || [])],
        enabled: plugin.enabled,
        panels: (plugin.panels || []).map((panel) => ({ ...panel })),
        sidebar: (plugin.sidebar || []).map((item) => ({ ...item })),
        pets: (plugin.pets || []).map((item) => ({ ...item })),
        connections: (plugin.connections || []).map((item) => ({ ...item })),
        settings,
        themes: (plugin.themes || []).map((theme) => ({
          id: theme.id,
          name: theme.name,
          ...(theme.description ? { description: theme.description } : {}),
          themes: theme.themes.map((variant) => ({
            id: variant.id,
            ...(variant.name ? { name: variant.name } : {}),
            mode: variant.mode,
            colors: { ...variant.colors },
          })),
        })),
        harnesses: (plugin.harnesses || []).map((harness) => ({
          id: harness.id,
          kind: harness.kind,
          name: harness.name,
          supportsOnlyA: Boolean(harness.supportsOnlyA),
          ...(harness.creatable === false ? { creatable: false } : {}),
          adapter: Boolean(harness.adapter),
        })),
        harnessErrors: [...(plugin.harnessErrors || [])],
        valid: plugin.valid,
        status: plugin.status,
        error: plugin.error,
      };
    });
  }

  /**
   * Core-facing Harness details for the built-in setup/settings page. Unlike
   * `list()` this carries command/args/env and the optional `setup` metadata.
   * Command-type harnesses always appear; adapter harnesses appear when they
   * declare `setup` metadata so their external CLI can still be installed
   * through the core-rendered page (adapter harnesses without setup remain
   * managed by their own plugin settings).
   */
  harnessSettingsContext(pluginId) {
    const plugin = this.plugins.find((item) => item.id === pluginId) || null;
    if (!plugin) return null;
    const active = plugin.status === "active";
    return {
      plugin: {
        id: plugin.id,
        name: localizedField(plugin.locales, "name", this.locale, plugin.name),
        version: plugin.version,
        description: localizedField(plugin.locales, "description", this.locale, plugin.description),
        status: plugin.status,
        error: plugin.error || null,
      },
      harnesses: active
        ? (plugin.harnesses || [])
            .filter((harness) => harness && (!harness.adapter || harness.setup))
            .map((harness) => ({
              id: harness.id,
              kind: harness.kind,
              name: harness.name,
              pluginId: plugin.id,
              description: harness.description || "",
              ...(harness.adapter ? { adapter: { entry: harness.adapter.entry } } : {}),
              command: harness.command,
              environment: harness.environment || undefined,
              args: [...(harness.args || [])],
              versionArgs: [...(harness.versionArgs || [])],
              env: harness.env ? { ...harness.env } : undefined,
              // Keep the environment-name to secret-store-key mapping on the
              // core settings context. The setup page uses it to render the
              // encrypted credential form when a Harness reports missing
              // credentials.
              secrets: harness.secrets ? { ...harness.secrets } : undefined,
              supportsOnlyA: Boolean(harness.supportsOnlyA),
              setup: harness.setup || null,
            }))
        : [],
    };
  }

  load() {
    this.disposed = false;
    this.readState();
    this.scan();
    this.hostPromise = this.restartHost().catch((error) => {
      this.emitLog(
        null,
        "error",
        t("Failed to start plugin host: {error}", { error: error?.message || error }),
      );
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    });
  }

  async waitReady() {
    await this.hostPromise;
  }

  async reload() {
    this.readState();
    this.scan();
    return this.restart();
  }

  /**
   * Switch the interface locale used for plugin metadata and for the plugin
   * extension host. Plugins are re-activated because their display strings
   * are produced during activation and rendering.
   */
  async setLocale(locale) {
    const next = matchLocale(locale) || getLocale();
    if (next === this.locale) return { ok: true, locale: next };
    this.locale = next;
    const result = await this.restart();
    this.emitChange();
    return { ...result, locale: next };
  }

  restart() {
    this.hostPromise = this.restartHost().catch((error) => {
      const message = error?.message ? String(error.message) : String(error);
      this.emitLog(null, "error", t("Failed to start plugin host: {error}", { error: message }));
      return { ok: false, error: message };
    });
    return this.hostPromise;
  }

  async setEnabled(pluginId, enabled) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (!plugin.valid) return { ok: false, error: t("Plugin configuration is invalid and cannot be enabled") };
    if (plugin.development) {
      this.development.get(plugin.id).enabled = enabled === true;
    } else {
      this.enabled[plugin.id] = enabled === true;
      this.saveState();
    }
    return this.restart();
  }

  getSecret(pluginId, key) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    if (typeof key !== "string" || !key) throw new Error(t("Missing secret name"));
    return this.secrets.get(pluginId, key);
  }

  setSecret(pluginId, key, value) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    if (typeof key !== "string" || !key) throw new Error(t("Missing secret name"));
    this.secrets.set(pluginId, key, value);
    return true;
  }

  deleteSecret(pluginId, key) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    if (typeof key !== "string" || !key) throw new Error(t("Missing secret name"));
    this.secrets.delete(pluginId, key);
    return true;
  }

  getStorage(pluginId, key) {
    return this.storage.get(pluginId, key);
  }

  setStorage(pluginId, key, value) {
    return this.storage.set(pluginId, key, value);
  }

  deleteStorage(pluginId, key) {
    return this.storage.delete(pluginId, key);
  }

  /**
   * Re-validate a plugin's runtime harness contributions (used by plugins that
   * register Harnesses dynamically, e.g. SmartRouter connections).
   */
  updatePluginHarnesses(pluginId, rawHarnesses) {
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin || plugin.status !== "active") return;
    const others = this.plugins.filter((item) => item.id !== pluginId && item.status === "active");
    const acceptedIds = new Map();
    const acceptedKinds = new Map();
    let acceptedTotal = 0;
    for (const other of others) {
      for (const harness of Array.isArray(other.harnesses) ? other.harnesses : []) {
        if (!harness || typeof harness.id !== "string" || typeof harness.kind !== "string") continue;
        acceptedIds.set(harness.id, other.id);
        acceptedKinds.set(harness.kind, other.id);
        acceptedTotal += 1;
      }
    }
    plugin.harnesses = [];
    plugin.harnessErrors = [];
    plugin.harnessFiles = [];
    const list = Array.isArray(rawHarnesses) ? rawHarnesses : [];
    for (const raw of list) {
      const normalized = normalizePluginHarness(plugin, raw);
      if (!normalized.ok) {
        plugin.harnessErrors.push(normalized.error);
        continue;
      }
      const { harness, files } = normalized;
      if (acceptedIds.has(harness.id)) {
        plugin.harnessErrors.push(
          t('Harness id "{id}" conflicts with the harness from plugin "{pluginId}"', {
            id: harness.id,
            pluginId: acceptedIds.get(harness.id),
          }),
        );
        continue;
      }
      if (acceptedKinds.has(harness.kind)) {
        plugin.harnessErrors.push(
          t('Harness kind "{kind}" conflicts with the harness from plugin "{pluginId}"', {
            kind: harness.kind,
            pluginId: acceptedKinds.get(harness.kind),
          }),
        );
        continue;
      }
      if (acceptedTotal >= MAX_PLUGIN_HARNESSES) {
        plugin.harnessErrors.push(
          t('Plugin harness count exceeds the limit of {max}; ignoring "{id}"', {
            max: MAX_PLUGIN_HARNESSES,
            id: harness.id,
          }),
        );
        continue;
      }
      acceptedIds.set(harness.id, plugin.id);
      acceptedKinds.set(harness.kind, plugin.id);
      acceptedTotal += 1;
      plugin.harnesses.push(harness);
      plugin.harnessFiles.push({ id: harness.id, files });
    }
    this.emitChange();
    this.emitHarnessChange();
  }

  /**
   * Re-validate a plugin's theme packs (used when a plugin registers or
   * unregisters themes after activation).
   */
  updatePluginThemes(pluginId, rawThemes) {
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin || plugin.status !== "active") return;
    const normalized = normalizePluginThemes(rawThemes);
    if (normalized.error) {
      this.emitLog(pluginId, "warn", normalized.error);
      return;
    }
    plugin.themes = normalized.themes;
    this.emitChange();
  }

  /**
   * Snapshot of the harnesses contributed by active plugins, with adapter file
   * contents read from disk now and verified against the sha256 recorded at
   * restart time. A harness whose adapter file disappeared or changed is
   * skipped and reported in `errors` instead of being synced.
   */
  harnessContributions() {
    const items = [];
    const errors = [];
    for (const plugin of this.plugins) {
      if (plugin.status !== "active") continue;
      const harnesses = Array.isArray(plugin.harnesses) ? plugin.harnesses : [];
      const fileEntries = Array.isArray(plugin.harnessFiles) ? plugin.harnessFiles : [];
      for (const harness of harnesses) {
        if (!harness || typeof harness !== "object") continue;
        const minNodeVersion = harnessMinNodeVersion(harness);
        const item = {
          pluginId: plugin.id,
          pluginVersion: plugin.version,
          ...(minNodeVersion ? { minNodeVersion } : {}),
          harness: cloneHarnessDescriptor(harness),
          files: [],
        };
        if (!harness.adapter) {
          items.push(item);
          continue;
        }
        const entry = fileEntries.find((candidate) => candidate && candidate.id === harness.id);
        const metas = Array.isArray(entry?.files) ? entry.files : [];
        if (metas.length === 0) {
          errors.push(
            t('Plugin "{pluginId}" harness "{harnessId}" is missing adapter file metadata', {
              pluginId: plugin.id,
              harnessId: harness.id,
            }),
          );
          continue;
        }
        let pluginDir;
        try {
          pluginDir = realpathSync(resolve(plugin.dir));
        } catch {
          errors.push(
            t('Plugin "{pluginId}" harness "{harnessId}" cannot read the plugin directory', {
              pluginId: plugin.id,
              harnessId: harness.id,
            }),
          );
          continue;
        }
        let failure = null;
        const files = [];
        for (const meta of metas) {
          if (!meta || typeof meta.path !== "string") continue;
          if (typeof meta.sha256 !== "string" || !meta.sha256) {
            failure = t("Missing checksum: {path}", { path: meta.path });
            break;
          }
          const absPath = resolve(pluginDir, ...meta.path.split("/"));
          if (!isInside(pluginDir, absPath)) {
            failure = t("Path is outside the plugin directory: {path}", { path: meta.path });
            break;
          }
          let realPath;
          let stat;
          try {
            realPath = realpathSync(absPath);
            stat = statSync(realPath);
          } catch {
            failure = t("File is missing: {path}", { path: meta.path });
            break;
          }
          if (!isInside(pluginDir, realPath)) {
            failure = t("File points outside the plugin directory: {path}", { path: meta.path });
            break;
          }
          if (!stat.isFile()) {
            failure = t("Not a regular file: {path}", { path: meta.path });
            break;
          }
          if (stat.size > MAX_PLUGIN_HARNESS_FILE_BYTES) {
            failure = t("File exceeds the size limit: {path}", { path: meta.path });
            break;
          }
          let buffer;
          try {
            buffer = readFileSync(realPath);
          } catch (error) {
            failure = t("Unable to read {path}: {error}", {
              path: meta.path,
              error: error?.message || error,
            });
            break;
          }
          const sha256 = createHash("sha256").update(buffer).digest("hex");
          if (
            sha256 !== meta.sha256 ||
            (typeof meta.size === "number" && buffer.length !== meta.size)
          ) {
            failure = t("File contents have changed: {path}", { path: meta.path });
            break;
          }
          files.push({ path: meta.path, content: buffer.toString("utf8"), sha256 });
        }
        if (failure) {
          errors.push(
            t('Plugin "{pluginId}" harness "{harnessId}" adapter files are unavailable ({failure})', {
              pluginId: plugin.id,
              harnessId: harness.id,
              failure,
            }),
          );
          continue;
        }
        item.files = files;
        items.push(item);
      }
    }
    return { items, errors };
  }

  /**
   * Resolve a `{ ENV_NAME: secretKey }` mapping against this plugin's secrets.
   * Returns the env object to merge into session.create and the names of the
   * env vars whose secret is missing. Never logs secret values.
   */
  resolveHarnessEnv(pluginId, mapping) {
    const env = {};
    const missing = [];
    if (typeof pluginId !== "string" || !pluginId) return { env, missing };
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
      return { env, missing };
    }
    for (const [envName, secretKey] of Object.entries(mapping)) {
      if (!HARNESS_ENV_NAME_RE.test(envName)) continue;
      if (typeof secretKey !== "string" || !secretKey) continue;
      if (!HARNESS_SECRET_KEY_RE.test(secretKey)) continue;
      let value = null;
      try {
        value = this.secrets.get(pluginId, secretKey);
      } catch {
        value = null;
      }
      if (typeof value === "string") assignOwn(env, envName, value);
      else missing.push(envName);
    }
    return { env, missing };
  }

  requestHost(method, payload, timeoutMs = HOST_REQUEST_TIMEOUT_MS) {
    if (!this.ready || !this.child?.stdin?.writable) {
      return Promise.reject(new Error(t("Plugin host is not running")));
    }
    const child = this.child;
    const id = `req-${++this.requestSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(t("Plugin request timed out")));
      }, timeoutMs);
      this.pendingRequests.set(id, { resolve, reject, timer });
      this.writeChild(child, { op: "request", id, method, payload });
    });
  }

  writeStream(message) {
    const child = this.child;
    if (!child?.stdin?.writable) return false;
    try {
      this.writeChild(child, { op: "stream", ...message });
      return true;
    } catch {
      return false;
    }
  }

  listTransports() {
    return this.plugins
      .filter((plugin) => plugin.status === "active")
      .flatMap((plugin) =>
        (plugin.transports || []).map((transport) => ({
          pluginId: plugin.id,
          ...transport,
        })),
      );
  }

  listTransportPlugins() {
    return this.plugins
      .filter((plugin) => plugin.status === "active" && plugin.transportMainPath)
      .map((plugin) => ({
        id: plugin.id,
        name: localizedField(plugin.locales, "name", this.locale, plugin.name),
        version: plugin.version,
        dir: plugin.dir,
        transportMainPath: plugin.transportMainPath,
      }));
  }

  listCapabilities() {
    return this.plugins
      .filter((plugin) => plugin.status === "active")
      .flatMap((plugin) =>
        (plugin.capabilities || []).map((capability) => ({
          pluginId: plugin.id,
          ...capability,
        })),
      );
  }

  listPlacements() {
    return this.plugins
      .filter((plugin) => plugin.status === "active")
      .flatMap((plugin) =>
        (plugin.placements || []).map((placement) => ({
          pluginId: plugin.id,
          ...placement,
        })),
      );
  }

  async callPluginService(pluginId, method, payload = {}, timeoutMs = HOST_REQUEST_TIMEOUT_MS) {
    if (typeof pluginId !== "string" || !pluginId) throw new Error(t("Missing plugin id"));
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) throw new Error(t("Plugin does not exist"));
    if (plugin.status !== "active") throw new Error(t("Plugin is not enabled or failed to load"));
    return this.requestHost(
      method,
      { pluginId, ...(payload && typeof payload === "object" ? payload : {}) },
      timeoutMs,
    );
  }

  async callCapability(pluginId, capabilityId, input = {}, context = {}) {
    return this.callPluginService(
      pluginId,
      "capability.invoke",
      { capabilityId, input, context },
      HOST_REQUEST_TIMEOUT_MS,
    );
  }

  async callPlacement(pluginId, placementId, input = {}) {
    return this.callPluginService(
      pluginId,
      "fabric.plan",
      { placementId, input },
      HOST_ACTION_TIMEOUT_MS,
    );
  }

  async renderPanel(pluginId, panelId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof panelId !== "string" || !panelId) return { ok: false, error: t("Missing panel id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const view = await this.requestHost("panel.render", {
        pluginId,
        panelId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: t("Plugin returned invalid page data") };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async panelAction(pluginId, panelId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof panelId !== "string" || !panelId) return { ok: false, error: t("Missing panel id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const result = await this.requestHost(
        "panel.action",
        {
          pluginId,
          panelId,
          action: action && typeof action === "object" ? action : {},
          input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
        },
        HOST_ACTION_TIMEOUT_MS,
      );
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: t("Plugin returned an invalid action result") };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async renderSidebar(pluginId, sidebarId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof sidebarId !== "string" || !sidebarId) return { ok: false, error: t("Missing sidebar component id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const view = await this.requestHost("sidebar.render", {
        pluginId,
        sidebarId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: t("Plugin returned invalid sidebar data") };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async sidebarAction(pluginId, sidebarId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof sidebarId !== "string" || !sidebarId) return { ok: false, error: t("Missing sidebar component id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const result = await this.requestHost(
        "sidebar.action",
        {
          pluginId,
          sidebarId,
          action: action && typeof action === "object" ? action : {},
          input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
        },
        HOST_ACTION_TIMEOUT_MS,
      );
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: t("Plugin returned an invalid action result") };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async renderPet(pluginId, petId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof petId !== "string" || !petId) return { ok: false, error: t("Missing pet id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const view = await this.requestHost("pet.render", {
        pluginId,
        petId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: t("Plugin returned invalid pet data") };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async petAction(pluginId, petId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof petId !== "string" || !petId) return { ok: false, error: t("Missing pet id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const result = await this.requestHost("pet.action", {
        pluginId,
        petId,
        action: action && typeof action === "object" ? action : {},
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      // Pet actions are optional and mostly used as notifications; the
      // renderer re-renders the pet view afterwards. Tolerate handlers that
      // return nothing while still rejecting non-object payloads.
      if (result === null || result === undefined) return { ok: true };
      if (typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: t("Plugin returned an invalid action result") };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async renderConnections(pluginId, connectionId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof connectionId !== "string" || !connectionId) {
      return { ok: false, error: t("Missing connection bar component id") };
    }
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const view = await this.requestHost("connections.render", {
        pluginId,
        connectionId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: t("Plugin returned invalid connection bar data") };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async renderSettings(pluginId, settingsId, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof settingsId !== "string" || !settingsId) return { ok: false, error: t("Missing settings page id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const view = await this.requestHost("settings.render", {
        pluginId,
        settingsId,
        input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
      });
      if (!view || typeof view !== "object" || Array.isArray(view)) {
        return { ok: false, error: t("Plugin returned invalid settings page data") };
      }
      return { ok: true, view };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async connectionAction(pluginId, connectionId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof connectionId !== "string" || !connectionId) {
      return { ok: false, error: t("Missing connection bar component id") };
    }
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const result = await this.requestHost(
        "connections.action",
        {
          pluginId,
          connectionId,
          action: action && typeof action === "object" ? action : {},
          input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
        },
        HOST_ACTION_TIMEOUT_MS,
      );
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: t("Plugin returned an invalid action result") };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async settingsAction(pluginId, settingsId, action, input) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (typeof settingsId !== "string" || !settingsId) return { ok: false, error: t("Missing settings page id") };
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.status !== "active") return { ok: false, error: t("Plugin is not enabled or failed to load") };
    try {
      const result = await this.requestHost(
        "settings.action",
        {
          pluginId,
          settingsId,
          action: action && typeof action === "object" ? action : {},
          input: input && typeof input === "object" && !Array.isArray(input) ? input : {},
        },
        HOST_ACTION_TIMEOUT_MS,
      );
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: t("Plugin returned an invalid action result") };
      }
      return result;
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  marketFetchOptions() {
    return this.fetchImpl ? { fetchImpl: this.fetchImpl } : {};
  }

  /** Run scan/restart/rollback commits one at a time so concurrent installs cannot race. */
  serializeMarketCommit(task) {
    const run = this.marketCommitQueue.then(task, task);
    this.marketCommitQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async importLocalPlugin(input, { watch = false, confirm } = {}) {
    let staging;
    try {
      if (typeof confirm !== "function") throw new Error(t("Plugin installation requires confirmation"));
      const path = realpathSync(input);
      const stat = statSync(path);
      const folder = stat.isDirectory();
      let dir = path;
      if (!folder) {
        if (!stat.isFile() || stat.size > 20 * 1024 * 1024) throw new Error(t("Plugin package is too large"));
        mkdirSync(this.userPluginsDir, { recursive: true });
        staging = mkdtempSync(join(this.userPluginsDir, ".import-"));
        dir = extractPluginPackage(path, join(staging, "extract"));
      } else if (isInside(this.userPluginsDir, path) || isInside(path, this.userPluginsDir)) {
        throw new Error(t("Choose a development folder outside the installed plugins directory"));
      }
      const file = join(dir, "plugin.json");
      assertLocalFile(dir, file);
      const raw = readFileSync(file, "utf8");
      const { manifest, errors } = validatePluginManifest(JSON.parse(raw), { dir, appVersion: this.appVersion });
      if (errors.length) throw new Error(errors.join("; "));
      assertLocalFile(dir, manifest.mainPath);
      if (manifest.transportMainPath) assertLocalFile(dir, manifest.transportMainPath);
      const { id, name, version } = manifest;
      const target = join(this.userPluginsDir, id);
      const checkAvailable = () => {
        if (this.disposed) throw new Error(t("Plugin host has stopped"));
        if (this.marketBusy.has(id) || this.plugins.some((p) => p.id === id || p.dir === dir) ||
            this.development.has(id) || lstatSync(target, { throwIfNoEntry: false })) {
          throw new Error(t("Duplicate plugin id: {id} is already used by an earlier plugin", { id }));
        }
      };
      checkAvailable();
      const accepted = await confirm({
        id, name, version, path, kind: folder ? "folder" : "archive", watch: folder && watch === true,
      });
      if (accepted !== true) return { ok: false, cancelled: true };
      checkAvailable();
      if (readFileSync(file, "utf8") !== raw) throw new Error(t("Plugin manifest changed. Please try again."));
      if (folder) {
        delete this.installInfo[id];
        mkdirSync(this.stateDir, { recursive: true });
        this.development.set(id, { id, path, enabled: true, watcher: null, error: null });
      } else {
        renameSync(dir, target);
        this.enabled[id] = true;
        this.installInfo[id] = normalizeInstallInfoEntry({
          origin: "package",
          official: false,
          publisher: null,
        });
        this.saveState();
      }
      this.scan();
      if (folder && watch === true) await this.setPluginWatch(id, true);
      const result = await this.restart();
      return { ...result, pluginId: id };
    } catch (error) {
      return { ok: false, error: error.message };
    } finally {
      if (staging) rmSync(staging, { recursive: true, force: true });
    }
  }

  async setPluginWatch(pluginId, enabled) {
    const session = this.development.get(pluginId);
    if (!session) return { ok: false, error: t("Plugin does not exist") };
    stopWatching(session);
    session.error = null;
    const fail = (error) => {
      stopWatching(session);
      session.error = error.message;
      this.emitLog(pluginId, "error", error.message);
      this.emitChange();
    };
    if (enabled === true) {
      try {
        const watcher = watchDirectory(session.path, { recursive: true, persistent: false }, (_, filename) => {
          if (session.watcher !== watcher || /(^|[/\\])(node_modules|\.git)([/\\]|$)/.test(filename)) return;
          clearTimeout(session.timer);
          session.timer = setTimeout(async () => {
            if (session.watcher !== watcher || this.disposed) return;
            try {
              const result = await this.reload();
              if (session.watcher !== watcher) return;
              const error = this.plugins.find((plugin) => plugin.id === pluginId)?.error || result.error;
              this.emitLog(pluginId, error ? "error" : "info", error || t("Plugin reloaded"));
            } catch (error) {
              if (session.watcher === watcher) fail(error);
            }
          }, 300);
        });
        session.watcher = watcher;
        watcher.on("error", (error) => {
          if (session.watcher === watcher) fail(error);
        });
      } catch (error) {
        fail(error);
        return { ok: false, error: error.message };
      }
    }
    this.emitChange();
    return { ok: true, pluginId };
  }

  async detachLocalPlugin(pluginId) {
    const session = this.development.get(pluginId);
    if (!session) return { ok: false, error: t("Plugin does not exist") };
    stopWatching(session);
    this.development.delete(pluginId);
    this.pluginLogs.delete(pluginId);
    return { ...await this.reload(), pluginId };
  }

  async removePlugin(pluginId, { confirm } = {}) {
    if (typeof pluginId !== "string" || !pluginId) {
      return { ok: false, error: t("Missing plugin id") };
    }
    const plugin = this.plugins.find((item) => item.id === pluginId);
    if (!plugin) return { ok: false, error: t("Plugin does not exist") };
    if (plugin.development) {
      return {
        ok: false,
        error: t("Development folders cannot be removed; stop debugging instead"),
      };
    }
    if (!isInside(this.userPluginsDir, plugin.dir)) {
      return {
        ok: false,
        error: t("Only plugins installed from the plugin market or a package can be removed"),
      };
    }
    if (this.marketBusy.has(pluginId)) {
      return { ok: false, error: t("This plugin is already being installed or updated") };
    }
    if (typeof confirm !== "function") {
      return { ok: false, error: t("Removing a plugin requires confirmation") };
    }
    const accepted = await confirm({
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      dir: plugin.dir,
    });
    if (accepted !== true) return { ok: false, cancelled: true };
    // The confirmation dialog is asynchronous; make sure the plugin is still
    // the same installed plugin before deleting anything.
    const current = this.plugins.find((item) => item.id === pluginId);
    if (!current || current.development) {
      return { ok: false, error: t("Plugin does not exist") };
    }
    if (this.marketBusy.has(pluginId)) {
      return { ok: false, error: t("This plugin is already being installed or updated") };
    }
    const target = resolve(current.dir);
    if (!isInside(this.userPluginsDir, target)) {
      return {
        ok: false,
        error: t("Only plugins installed from the plugin market or a package can be removed"),
      };
    }
    // Stop the extension host before touching files so the plugin cannot run
    // while its directory is being removed.
    this.stopChild();
    try {
      rmSync(target, { recursive: true, force: true });
    } catch (error) {
      await this.restart();
      return {
        ok: false,
        error: t("Failed to remove plugin: {error}", {
          error: error?.message ? String(error.message) : String(error),
        }),
      };
    }
    delete this.enabled[pluginId];
    delete this.installInfo[pluginId];
    this.saveState();
    this.pluginLogs.delete(pluginId);
    this.scan();
    const result = await this.restart();
    return { ...result, removed: Boolean(result?.ok), pluginId };
  }

  isOfficialMarketPlugin(id) {
    // A custom catalog can claim any namespace or publisher.
    return this.marketUrl === DEFAULT_PLUGIN_MARKET_URL && id.startsWith("official.");
  }

  async listPluginMarket() {
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      this.rememberMarketIndex(index);
      for (const item of index.revoked) {
        if (this.plugins.some(p => p.id === item.id && p.version === item.version)) {
          index.warnings.push(t("Market revoked {id} v{version}. Check the installed copy and disable it.", item));
        }
      }
      const plugins = index.plugins.filter(entry => !this.android ||
        (entry.platforms?.includes("android") && this.isOfficialMarketPlugin(entry.id))).map((entry) => {
        const installed = this.plugins.find((item) => item.id === entry.id) || null;
        const installedParsed = installed ? parseSemver(installed.version) : null;
        const entryParsed = parseSemver(entry.version);
        const updateAvailable = Boolean(
          installedParsed && entryParsed && compareSemver(installedParsed, entryParsed) < 0,
        );
        let compatible = true;
        let incompatibleReason = null;
        if (index.revoked.some(r => r.id === entry.id && r.version === entry.version)) {
          compatible = false;
          incompatibleReason = t("This version was withdrawn.");
        } else if (entry.apiVersion !== PLUGIN_API_VERSION) {
          compatible = false;
          incompatibleReason = t(
            "Requires plugin API version {required}, currently supports {supported}",
            { required: entry.apiVersion, supported: PLUGIN_API_VERSION },
          );
        } else if (entry.engines?.acpRemote && !satisfiesVersion(this.appVersion, entry.engines.acpRemote)) {
          compatible = false;
          incompatibleReason = t("Requires ACP Remote {required}, currently {version}", {
            required: entry.engines.acpRemote,
            version: this.appVersion,
          });
        }
        return {
          id: entry.id,
          name: localizedField(entry.locales, "name", this.locale, entry.name),
          version: entry.version,
          description: localizedField(entry.locales, "description", this.locale, entry.description),
          apiVersion: entry.apiVersion,
          permissions: [...entry.permissions],
          category: entry.category,
          tags: [...entry.tags],
          platforms: [...(entry.platforms || [])],
          detection: this.isOfficialMarketPlugin(entry.id) ? entry.detection : null,
          official: this.isOfficialMarketPlugin(entry.id),
          publisher: entry.publisher,
          usage: localizedField(entry.locales, "usage", this.locale, entry.usage),
          homepage: entry.homepage,
          license: entry.license,
          changelog: localizedField(entry.locales, "changelog", this.locale, entry.changelog),
          publishedAt: entry.publishedAt,
          installed: Boolean(installed),
          installedVersion: installed?.version || null,
          enabled: Boolean(installed?.enabled),
          installedStatus: installed?.status || null,
          updateAvailable,
          compatible,
          incompatibleReason,
        };
      });
      return {
        ok: true,
        marketUrl: this.marketUrl,
        updatedAt: index.updatedAt,
        warnings: index.warnings,
        plugins,
      };
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  /**
   * Validate, download, and replace a market plugin's package directory without
   * scanning or restarting the extension host. Callers commit the batch with a
   * single scan/restart/activation pass.
   */
  async stageMarketPlugin(
    pluginId,
    index,
    { enable = true, confirm, requireInstalled = false, onProgress } = {},
  ) {
    let stagingDir = null;
    try {
      const entry = index.plugins.find((item) => item.id === pluginId);
      if (this.android && (!entry?.platforms?.includes("android") || !this.isOfficialMarketPlugin(pluginId))) {
        return { ok: false, error: t("Plugin not found in the plugin market") };
      }
      if (!entry) return { ok: false, error: t("Plugin not found in the plugin market") };
      if (index.revoked.some(r => r.id === entry.id && r.version === entry.version)) {
        return { ok: false, error: t("This version was withdrawn.") };
      }
      if (entry.apiVersion !== PLUGIN_API_VERSION) {
        return {
          ok: false,
          error: t("Plugin requires API version {required}, currently supports {supported}", {
            required: entry.apiVersion,
            supported: PLUGIN_API_VERSION,
          }),
        };
      }
      if (
        entry.engines?.acpRemote &&
        !satisfiesVersion(this.appVersion, entry.engines.acpRemote)
      ) {
        return {
          ok: false,
          error: t("Plugin requires ACP Remote {required}, currently {version}", {
            required: entry.engines.acpRemote,
            version: this.appVersion,
          }),
        };
      }
      const localizedName = localizedField(entry.locales, "name", this.locale, entry.name);
      const report = (update) => {
        if (typeof onProgress !== "function") return;
        try {
          onProgress({ pluginId, name: localizedName, ...update });
        } catch {
          /* progress reporting is best-effort */
        }
      };
      const existing = this.plugins.find((item) => item.id === pluginId) || null;
      if (requireInstalled && !existing) {
        return { ok: false, error: t("Plugin is not installed yet") };
      }
      if (existing?.development) {
        return { ok: false, error: t("Detach the development folder before installing from the market") };
      }
      if (existing) {
        const installedParsed = parseSemver(existing.version);
        const entryParsed = parseSemver(entry.version);
        if (installedParsed && entryParsed) {
          const cmp = compareSemver(installedParsed, entryParsed);
          if (cmp > 0) {
            return {
              ok: false,
              error: t("A higher version is already installed: {version}", {
                version: existing.version,
              }),
            };
          }
          if (cmp === 0) {
            return {
              ok: true,
              installed: false,
              updated: false,
              version: existing.version,
              message: t("Already up to date"),
            };
          }
        }
      }
      // Confirm the same index snapshot used by downloadPluginPackage, including
      // its digest. Background callers have no confirmation callback.
      if (!this.isOfficialMarketPlugin(entry.id)) {
        if (!confirm) return { ok: false, error: t("Plugin installation requires confirmation") };
        report({ phase: "confirming", bytes: 0, totalBytes: null, percent: null });
        const accepted = await confirm({
          id: entry.id,
          version: entry.version,
          publisher: entry.publisher?.id,
          origin: new URL(this.marketUrl).origin,
          installedVersion: existing?.version,
        });
        if (accepted !== true) return { ok: false, cancelled: true };
      }
      const declaredBytes = Number(entry.download?.size);
      const totalBytes =
        Number.isFinite(declaredBytes) && declaredBytes > 0 ? declaredBytes : null;
      report({ phase: "downloading", bytes: 0, totalBytes, percent: totalBytes ? 0 : null });
      mkdirSync(this.userPluginsDir, { recursive: true });
      stagingDir = join(
        this.userPluginsDir,
        ".staging",
        `${entry.id}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      );
      mkdirSync(stagingDir, { recursive: true });
      const archivePath = join(stagingDir, "package.tar.gz");
      const downloaded = await downloadPluginPackage(
        entry,
        archivePath,
        {
          ...this.marketFetchOptions(),
          onProgress: (update) => report(update),
        },
      );
      report({
        phase: "extracting",
        bytes: downloaded.bytes,
        totalBytes: totalBytes || downloaded.bytes,
        percent: 100,
      });
      const packageRoot = extractPluginPackage(archivePath, join(stagingDir, "extract"));
      let manifestRaw;
      try {
        manifestRaw = JSON.parse(readFileSync(join(packageRoot, "plugin.json"), "utf8"));
      } catch (error) {
        throw new Error(
          t("Invalid plugin.json in plugin package: {error}", {
            error: error?.message ? String(error.message) : String(error),
          }),
        );
      }
      const validated = validatePluginManifest(manifestRaw, {
        dir: packageRoot,
        appVersion: this.appVersion,
      });
      if (validated.errors.length) {
        throw new Error(
          t("Invalid plugin package manifest: {errors}", {
            errors: validated.errors.join("; "),
          }),
        );
      }
      const manifest = validated.manifest;
      if (this.android && !manifest.platforms?.includes("android")) throw new Error("Android compatibility missing");
      if (manifest.id !== entry.id) {
        throw new Error(
          t("Plugin package id ({id}) does not match market entry ({marketId})", {
            id: manifest.id,
            marketId: entry.id,
          }),
        );
      }
      if (manifest.version !== entry.version) {
        throw new Error(
          t("Plugin package version ({version}) does not match market entry ({marketVersion})", {
            version: manifest.version,
            marketVersion: entry.version,
          }),
        );
      }
      let targetDir = join(this.userPluginsDir, entry.id);
      if (!existing && lstatSync(targetDir, { throwIfNoEntry: false })) {
        throw new Error(t("A plugin with the same name already exists in another directory: {dir}", { dir: targetDir }));
      }
      if (existing) {
        if (!isInside(this.userPluginsDir, existing.dir)) {
          throw new Error(
            t("A plugin with the same name already exists in another directory: {dir}", {
              dir: existing.dir,
            }),
          );
        }
        targetDir = existing.dir;
      }
      if (!isInside(this.userPluginsDir, targetDir)) {
        throw new Error(t("Plugin installation path is outside the user plugins directory"));
      }
      let backupDir = null;
      if (existsSync(targetDir)) {
        backupDir = join(stagingDir, "previous");
        renameSync(targetDir, backupDir);
      }
      try {
        renameSync(packageRoot, targetDir);
      } catch (error) {
        if (backupDir && existsSync(backupDir) && !existsSync(targetDir)) {
          try {
            renameSync(backupDir, targetDir);
          } catch {
            stagingDir = null;
            throw new Error(t("Restore failed. Backup at {path}: {error}", { path: backupDir, error: error.message }));
          }
        }
        throw new Error(
          t("Failed to install plugin: {error}", {
            error: error?.message ? String(error.message) : String(error),
          }),
        );
      }
      if (!Object.prototype.hasOwnProperty.call(this.enabled, entry.id) && enable) {
        this.enabled[entry.id] = true;
        this.saveState();
      }
      return {
        ok: true,
        installed: true,
        updated: Boolean(existing),
        version: entry.version,
        sha256: downloaded.sha256,
        staging: {
          pluginId,
          entry,
          existing,
          index,
          stagingDir,
          backupDir,
          targetDir,
        },
      };
    } catch (error) {
      if (stagingDir) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          /* best-effort cleanup */
        }
      }
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
  }

  async installMarketPlugin(pluginId, { enable = true, confirm, onProgress } = {}) {
    if (typeof pluginId !== "string" || !pluginId) return { ok: false, error: t("Missing plugin id") };
    if (this.marketBusy.has(pluginId)) {
      return { ok: false, error: t("This plugin is already being installed or updated") };
    }
    this.marketBusy.add(pluginId);
    let stagingDir = null;
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      this.rememberMarketIndex(index);
      const stagedResult = await this.stageMarketPlugin(pluginId, index, {
        enable,
        confirm,
        onProgress,
      });
      const staged = stagedResult.staging;
      if (!staged) {
        const outcome = { ...stagedResult };
        delete outcome.staging;
        if (outcome.ok && this.plugins.some((plugin) => plugin.id === pluginId)) {
          const entry = index.plugins.find((item) => item.id === pluginId);
          if (entry) {
            this.setInstallInfo(pluginId, {
              origin: "market",
              marketUrl: this.marketUrl,
              official: this.isOfficialMarketPlugin(pluginId),
              publisher: entry.publisher,
            });
          }
        }
        return outcome;
      }
      stagingDir = staged.stagingDir;
      try {
        onProgress?.({
          pluginId,
          name: localizedField(staged.entry.locales, "name", this.locale, staged.entry.name),
          phase: "activating",
          percent: 100,
        });
      } catch {
        /* progress reporting is best-effort */
      }
      return await this.serializeMarketCommit(async () => {
        this.scan();
        const started = await this.restart();
        const current = this.plugins.find(p => p.id === pluginId);
        if (!current || !current.valid || (current.enabled && (!started.ok || current.status !== "active"))) {
          const reason = current?.error || started.error || t("Activation failed");
          if (staged.backupDir) {
            // Keep the previous package even if a file lock prevents restoration.
            const recovery = staged.backupDir;
            const failed = join(staged.stagingDir, "failed");
            stagingDir = null;
            try {
              renameSync(staged.targetDir, failed);
              renameSync(recovery, staged.targetDir);
            } catch (error) {
              throw new Error(t("Restore failed. Backup at {path}: {error}", { path: recovery, error: error.message }));
            }
            stagingDir = dirname(recovery);
            // A withdrawn build must not automatically run again.
            if (staged.index.revoked.some(r => r.id === staged.existing?.id && r.version === staged.existing.version)) {
              this.enabled[staged.entry.id] = false;
              this.saveState();
            }
            this.scan();
            await this.restart();
            return { ok: false, error: t("Previous package restored. Update failed: {error}", { error: reason }) };
          }
          return { ok: false, installed: true, error: t("Installed but failed to activate: {error}", { error: reason }) };
        }
        this.setInstallInfo(pluginId, {
          origin: "market",
          marketUrl: this.marketUrl,
          official: this.isOfficialMarketPlugin(pluginId),
          publisher: staged.entry.publisher,
        });
        return {
          ok: true,
          installed: true,
          updated: Boolean(staged.existing),
          version: staged.entry.version,
          sha256: stagedResult.sha256,
        };
      });
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    } finally {
      this.marketBusy.delete(pluginId);
      if (stagingDir) {
        try {
          rmSync(stagingDir, { recursive: true, force: true });
        } catch {
          /* best-effort cleanup */
        }
      }
    }
  }

  async updateMarketPlugins(pluginIds, { confirm, onProgress } = {}) {
    const ids = Array.isArray(pluginIds)
      ? [...new Set(pluginIds.filter((pluginId) => typeof pluginId === "string" && pluginId))]
      : [];
    if (!ids.length) return { ok: true, results: [] };
    let index;
    try {
      index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      this.rememberMarketIndex(index);
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
    const results = ids.map((pluginId) => ({ id: pluginId, ok: false }));
    const stagedItems = [];
    const busyIds = [];
    try {
      for (let position = 0; position < ids.length; position += 1) {
        const pluginId = ids[position];
        const installed = this.plugins.find((item) => item.id === pluginId);
        const marketEntry = index.plugins.find((item) => item.id === pluginId);
        const name = marketEntry
          ? localizedField(marketEntry.locales, "name", this.locale, marketEntry.name)
          : installed?.name || pluginId;
        if (typeof onProgress === "function") {
          try {
            onProgress({ current: position + 1, total: ids.length, pluginId, name });
          } catch {
            /* progress reporting is best-effort */
          }
        }
        if (!installed) {
          results[position] = { id: pluginId, ok: false, error: t("Plugin is not installed yet") };
          continue;
        }
        if (this.marketBusy.has(pluginId)) {
          results[position] = {
            id: pluginId,
            ok: false,
            error: t("This plugin is already being installed or updated"),
          };
          continue;
        }
        this.marketBusy.add(pluginId);
        busyIds.push(pluginId);
        const stagedResult = await this.stageMarketPlugin(pluginId, index, {
          enable: false,
          confirm,
          requireInstalled: true,
        });
        const staged = stagedResult.staging;
        if (!staged) {
          const outcome = { ...stagedResult };
          delete outcome.staging;
          results[position] = { id: pluginId, ...outcome };
          continue;
        }
        const result = {
          id: pluginId,
          ok: true,
          installed: true,
          updated: Boolean(staged.existing),
          version: staged.entry.version,
          sha256: stagedResult.sha256,
        };
        results[position] = result;
        stagedItems.push({ staged, result });
      }
      if (stagedItems.length) await this.serializeMarketCommit(async () => {
        this.scan();
        const started = await this.restart();
        let restoredAny = false;
        for (const { staged, result } of stagedItems) {
          const current = this.plugins.find((plugin) => plugin.id === staged.entry.id);
          if (!current || !current.valid || (current.enabled && (!started.ok || current.status !== "active"))) {
            const reason = current?.error || started.error || t("Activation failed");
            if (staged.backupDir) {
              const recovery = staged.backupDir;
              const failed = join(staged.stagingDir, "failed");
              try {
                if (existsSync(staged.targetDir)) renameSync(staged.targetDir, failed);
                renameSync(recovery, staged.targetDir);
              } catch (error) {
                staged.stagingDir = null;
                result.ok = false;
                result.updated = false;
                result.error = t("Restore failed. Backup at {path}: {error}", {
                  path: recovery,
                  error: error.message,
                });
                continue;
              }
              if (index.revoked.some((r) => r.id === staged.existing?.id && r.version === staged.existing.version)) {
                this.enabled[staged.entry.id] = false;
                this.saveState();
              }
              result.ok = false;
              result.updated = false;
              result.error = t("Previous package restored. Update failed: {error}", { error: reason });
              restoredAny = true;
            } else {
              result.ok = false;
              result.updated = false;
              result.error = t("Installed but failed to activate: {error}", { error: reason });
            }
          }
        }
        if (restoredAny) {
          this.scan();
          await this.restart();
        }
        let savedInfo = false;
        for (const { staged, result } of stagedItems) {
          if (!result.ok) continue;
          this.setInstallInfo(
            staged.entry.id,
            {
              origin: "market",
              marketUrl: this.marketUrl,
              official: this.isOfficialMarketPlugin(staged.entry.id),
              publisher: staged.entry.publisher,
            },
            { persist: false },
          );
          savedInfo = true;
        }
        if (savedInfo) this.saveState();
      });
    } catch (error) {
      return {
        ok: false,
        error: error?.message ? String(error.message) : String(error),
        results,
      };
    } finally {
      for (const pluginId of busyIds) this.marketBusy.delete(pluginId);
      for (const { staged } of stagedItems) {
        if (!staged.stagingDir) continue;
        try {
          rmSync(staged.stagingDir, { recursive: true, force: true });
        } catch {
          /* best-effort cleanup */
        }
      }
    }
    return { ok: true, results };
  }

  async updateMarketPlugin(pluginId, { confirm, onProgress } = {}) {
    const existing = this.plugins.find((item) => item.id === pluginId);
    if (!existing) return { ok: false, error: t("Plugin is not installed yet") };
    try {
      const index = await fetchMarketIndex(this.marketUrl, this.marketFetchOptions());
      this.rememberMarketIndex(index);
      const entry = index.plugins.find((item) => item.id === pluginId);
      if (!entry) return { ok: false, error: t("Plugin not found in the plugin market") };
      if (index.revoked.some(r => r.id === entry.id && r.version === entry.version)) {
        return { ok: false, error: t("This version was withdrawn.") };
      }
      const installedParsed = parseSemver(existing.version);
      const entryParsed = parseSemver(entry.version);
      if (installedParsed && entryParsed && compareSemver(installedParsed, entryParsed) >= 0) {
        return { ok: true, updated: false, version: existing.version, message: t("Already up to date") };
      }
    } catch (error) {
      return { ok: false, error: error?.message ? String(error.message) : String(error) };
    }
    return this.installMarketPlugin(pluginId, { confirm, onProgress });
  }

  emitEvent(name, payload) {
    if (this.disposed) return;
    if (!PLUGIN_EVENT_SET.has(name)) {
      this.emitLog(null, "warn", t("Unknown plugin event: {event}", { event: String(name) }));
      return;
    }
    if (!this.activeIds.size) return;
    const message = { op: "event", event: name, payload };
    if (this.ready && this.child?.stdin?.writable) {
      this.writeChild(this.child, message);
    } else {
      this.pendingEvents.push(message);
      if (this.pendingEvents.length > MAX_PENDING_EVENTS) this.pendingEvents.shift();
    }
  }

  writeChild(child, message) {
    try {
      if (child?.stdin?.writable) child.stdin.write(JSON.stringify(message) + "\n");
    } catch (error) {
      this.emitLog(
        null,
        "error",
        t("Failed to write to plugin host: {error}", { error: error?.message || error }),
      );
    }
  }

  flushEvents() {
    while (this.ready && this.child?.stdin?.writable && this.pendingEvents.length) {
      const message = this.pendingEvents.shift();
      this.writeChild(this.child, message);
    }
  }

  stopChild() {
    this.generation += 1;
    for (const entry of this.pendingRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(t("Plugin host has stopped")));
    }
    this.pendingRequests.clear();
    this.emitStream({ event: "reset" });
    const child = this.child;
    this.child = null;
    try {
      this.rl?.close?.();
    } catch {
      /* ignore */
    }
    this.rl = null;
    const settle = this.resolveReady;
    this.resolveReady = null;
    this.ready = false;
    this.activeIds = new Set();
    if (child) {
      try {
        if (child.stdin?.writable) {
          child.stdin.write(JSON.stringify({ op: "shutdown" }) + "\n");
        }
      } catch {
        /* ignore */
      }
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    if (settle) settle({ stopped: true });
  }

  clearRestartTimer() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  failActive(active, message) {
    for (const plugin of active) {
      plugin.status = "failed";
      plugin.error = message;
      plugin.peer = [];
      plugin.panels = [];
      plugin.sidebar = [];
      plugin.pets = [];
      plugin.connections = [];
      plugin.settings = [];
      plugin.themes = [];
      clearHarnessState(plugin);
    }
    this.activeIds = new Set();
    this.pendingEvents = [];
    this.emitChange();
    this.emitHarnessChange();
    return { ok: false, error: message };
  }

  onHostCrash(code, signal, stderrTail) {
    const detail =
      t("Plugin host process exited unexpectedly (code={code}, signal={signal})", {
        code: code ?? "null",
        signal: signal ?? "null",
      }) + (stderrTail ? t(": {stderr}", { stderr: stderrTail.trim().slice(-400) }) : "");
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((time) => now - time < CRASH_WINDOW_MS);
    this.crashTimes.push(now);
    const active = this.plugins.filter((plugin) => this.activeIds.has(plugin.id));
    if (this.crashTimes.length >= MAX_CRASHES) {
      for (const plugin of active) {
        plugin.status = "failed";
        plugin.error = t("Plugin host crashed repeatedly; automatic restart stopped. {detail}", {
          detail,
        });
        plugin.peer = [];
        plugin.panels = [];
        plugin.sidebar = [];
        plugin.pets = [];
        plugin.connections = [];
        plugin.settings = [];
        plugin.themes = [];
        clearHarnessState(plugin);
      }
      this.activeIds = new Set();
      this.pendingEvents = [];
      this.emitChange();
      this.emitHarnessChange();
      return;
    }
    for (const plugin of active) {
      plugin.status = "loading";
      plugin.error = t("Plugin host exited unexpectedly; restarting. {detail}", { detail });
      // Clear stale contributions without emitting: the pending restart will
      // emit once it settles (or failActive will emit on failure).
      plugin.peer = [];
      plugin.panels = [];
      plugin.sidebar = [];
      plugin.pets = [];
      plugin.connections = [];
      plugin.settings = [];
      plugin.themes = [];
      clearHarnessState(plugin);
    }
    this.emitChange();
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.disposed) return;
      void this.restart();
    }, 1000);
    this.restartTimer.unref?.();
  }

  async handleCall(child, msg) {
    const pluginId = typeof msg.pluginId === "string" ? msg.pluginId : "";
    let reply;
    try {
      if (typeof this.coreCall !== "function") throw new Error(t("Plugin core call is unavailable"));
      const method = typeof msg.method === "string" ? msg.method : "";
      const params =
        msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? msg.params : {};
      const result = await this.coreCall(pluginId, method, params);
      reply = { op: "result", id: msg.id, ok: true, result: result ?? null };
    } catch (error) {
      reply = {
        op: "result",
        id: msg.id,
        ok: false,
        error: error?.message ? String(error.message) : String(error),
      };
    }
    if (this.child === child) this.writeChild(child, reply);
  }

  async restartHost() {
    this.stopChild();
    const token = this.generation;
    for (const plugin of this.plugins) clearHarnessState(plugin);
    for (const plugin of this.plugins) {
      if (!plugin.valid) {
        plugin.status = "invalid";
        plugin.enabled = false;
        continue;
      }
      plugin.enabled = this.pluginEnabled(plugin);
    }
    const active = this.plugins.filter((plugin) => plugin.valid && plugin.enabled);
    this.activeIds = new Set(active.map((plugin) => plugin.id));
    for (const plugin of this.plugins) {
      if (!plugin.valid) continue;
      plugin.peer = [];
      plugin.panels = [];
      plugin.sidebar = [];
      plugin.pets = [];
      plugin.connections = [];
      plugin.settings = [];
      plugin.themes = [];
      if (plugin.enabled) {
        plugin.status = "loading";
        plugin.error = null;
      } else {
        plugin.status = "disabled";
        plugin.error = null;
      }
    }
    this.emitChange();
    if (!active.length) {
      this.pendingEvents = [];
      this.emitHarnessChange();
      return { ok: true };
    }
    if (!this.hostScriptPath || !existsSync(this.hostScriptPath)) {
      return this.failActive(
        active,
        t("Plugin host script not found: {path}", { path: this.hostScriptPath }),
      );
    }
    let child;
    try {
      // Embedded Node cannot launch process.execPath as a standalone executable.
      // A Worker supplies the same JSON-lines streams. Like desktop plugins it is trusted code.
      if (this.android) {
        child = new Worker(this.hostScriptPath, {
          stdin: true, stdout: true, stderr: true, execArgv: [],
          env: { ...process.env, ACP_REMOTE_LOCALE: this.locale },
        });
        child.kill = () => { void child.terminate(); };
      } else child = spawn(process.execPath, [this.hostScriptPath], {
        cwd: this.stateDir,
        env: withNodeEnvProxy({
          ...process.env,
          ACP_REMOTE_LOCALE: this.locale,
          ELECTRON_RUN_AS_NODE: "1",
        }),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      return this.failActive(
        active,
        t("Unable to start plugin host: {error}", { error: error?.message || error }),
      );
    }
    this.child = child;
    this.ready = false;
    let stderrTail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      const text = String(chunk).trim();
      if (text) this.emitLog(null, "stderr", text);
    });
    let settled = false;
    let resolveReady;
    const readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolveReady(value);
    };
    this.resolveReady = settle;
    // On Windows an outstanding stdin write can report EPIPE after stopHost
    // has killed the child. A try/catch around write() cannot catch it.
    child.stdin.on("error", (error) => {
      if (this.child !== child) return;
      settle({
        error: t("Failed to write to the plugin host: {error}", {
          error: error.message || error,
        }),
      });
      // A broken pipe cannot serve new calls. The exit handler rejects
      // outstanding requests and applies the normal restart policy.
      child.kill();
    });
    const rl = createInterface({ input: child.stdout });
    this.rl = rl;
    rl.on("line", (line) => {
      if (this.child !== child) return;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      if (message.op === "ready") {
        settle({ results: Array.isArray(message.results) ? message.results : [] });
      } else if (message.op === "harnesses") {
        this.updatePluginHarnesses(message.pluginId, message.harnesses);
      } else if (message.op === "themes") {
        this.updatePluginThemes(message.pluginId, message.themes);
      } else if (message.op === "call") {
        void this.handleCall(child, message);
      } else if (message.op === "response") {
        const entry = this.pendingRequests.get(message.id);
        if (!entry) return;
        this.pendingRequests.delete(message.id);
        clearTimeout(entry.timer);
        if (message.ok) entry.resolve(message.result ?? null);
        else entry.reject(new Error(message.error || t("Plugin request failed")));
      } else if (message.op === "log") {
        this.emitLog(message.pluginId ?? null, message.level || "info", message.message ?? "");
      } else if (message.op === "stream") {
        this.emitStream(message);
      }
    });
    child.on("error", (error) => {
      settle({
        error: t("Plugin host process error: {error}", { error: error.message || error }),
      });
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      const wasReady = this.ready;
      this.child = null;
      this.ready = false;
      this.rl = null;
      for (const entry of this.pendingRequests.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(t("Plugin host has exited")));
      }
      this.pendingRequests.clear();
      this.emitStream({ event: "reset" });
      settle({ exited: true, code, signal, stderr: stderrTail });
      if (wasReady && !this.disposed) this.onHostCrash(code, signal, stderrTail);
    });
    this.writeChild(child, {
      op: "init",
      apiVersion: PLUGIN_API_VERSION,
      appVersion: this.appVersion,
      locale: this.locale,
      plugins: active.map((plugin) => ({
        id: plugin.id,
        name: localizedField(plugin.locales, "name", this.locale, plugin.name),
        version: plugin.version,
        dir: plugin.dir,
        main: plugin.mainPath,
      })),
    });
    const timeout = setTimeout(() => settle({ timeout: true }), HOST_READY_TIMEOUT_MS);
    const outcome = await readyPromise;
    clearTimeout(timeout);
    if (this.resolveReady === settle) this.resolveReady = null;
    if (token !== this.generation) return { ok: false, error: t("Plugin host has restarted") };
    if (outcome.stopped) return { ok: false, error: t("Plugin host has stopped") };
    if (outcome.timeout) {
      this.stopChild();
      return this.failActive(active, t("Plugin host startup timed out"));
    }
    if (outcome.error) {
      this.stopChild();
      return this.failActive(active, outcome.error);
    }
    if (outcome.exited) {
      this.stopChild();
      const detail =
        t("Plugin host process exited (code={code}, signal={signal})", {
          code: outcome.code ?? "null",
          signal: outcome.signal ?? "null",
        }) + (stderrTail ? t(": {stderr}", { stderr: stderrTail.trim().slice(-400) }) : "");
      return this.failActive(active, detail);
    }
    const results = new Map(
      (outcome.results || []).map((item) => [item && item.id, item]),
    );
    for (const plugin of active) {
      const result = results.get(plugin.id);
      if (result && result.ok === true) {
        const themeResult = normalizePluginThemes(result.themes);
        const petResult = normalizePluginPets(result.pets);
        if (themeResult.error || petResult.error) {
          plugin.status = "failed";
          plugin.error = themeResult.error || petResult.error;
          plugin.peer = [];
          plugin.panels = [];
          plugin.sidebar = [];
          plugin.pets = [];
          plugin.connections = [];
          plugin.settings = [];
          plugin.themes = [];
          plugin.transports = [];
          plugin.capabilities = [];
          plugin.placements = [];
          clearHarnessState(plugin);
          continue;
        }
        plugin.status = "active";
        plugin.error = null;
        plugin.themes = themeResult.themes;
        plugin.pets = petResult.pets;
        plugin.peer = Array.isArray(result.peer) ? result.peer : [];
        plugin.panels = Array.isArray(result.panels)
          ? result.panels
              .filter((panel) => panel && typeof panel.id === "string" && panel.id)
              .map((panel) => ({
                id: panel.id,
                title: typeof panel.title === "string" && panel.title ? panel.title : panel.id,
                description: typeof panel.description === "string" ? panel.description : "",
                newConversation: panel.newConversation === true,
                form: panel.form === true,
              }))
          : [];
        plugin.sidebar = Array.isArray(result.sidebar)
          ? result.sidebar
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
        plugin.connections = Array.isArray(result.connections)
          ? result.connections
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
        plugin.settings = Array.isArray(result.settings)
          ? result.settings
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
        plugin.transports = Array.isArray(result.transports)
          ? result.transports
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                name: typeof item.name === "string" && item.name ? item.name : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
        plugin.capabilities = Array.isArray(result.capabilities)
          ? result.capabilities
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                kind:
                  typeof item.kind === "string" && item.kind ? item.kind : item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
        plugin.placements = Array.isArray(result.placements)
          ? result.placements
              .filter((item) => item && typeof item.id === "string" && item.id)
              .map((item) => ({
                id: item.id,
                title: typeof item.title === "string" && item.title ? item.title : item.id,
                description: typeof item.description === "string" ? item.description : "",
              }))
          : [];
      } else {
        plugin.status = "failed";
        plugin.error = result?.error ? String(result.error) : t("Plugin host did not return a load result");
        plugin.peer = [];
        plugin.panels = [];
        plugin.sidebar = [];
        plugin.pets = [];
        plugin.connections = [];
        plugin.settings = [];
        plugin.themes = [];
        plugin.transports = [];
        plugin.capabilities = [];
        plugin.placements = [];
        clearHarnessState(plugin);
      }
    }
    // Normalize and validate contributed harnesses in deterministic plugin
    // order. Invalid contributions are reported per plugin without taking the
    // plugin down; cross-plugin id/kind collisions and the global count limit
    // are enforced here.
    const acceptedIds = new Map(); // harness id -> plugin id
    const acceptedKinds = new Map(); // harness kind -> plugin id
    let acceptedTotal = 0;
    for (const plugin of active) {
      if (plugin.status !== "active") continue;
      const result = results.get(plugin.id);
      const rawHarnesses = Array.isArray(result?.harnesses) ? result.harnesses : [];
      const harnesses = [];
      const harnessFiles = [];
      for (const raw of rawHarnesses) {
        const normalized = normalizePluginHarness(plugin, raw);
        if (!normalized.ok) {
          plugin.harnessErrors.push(normalized.error);
          continue;
        }
        const { harness, files } = normalized;
        if (acceptedIds.has(harness.id)) {
          plugin.harnessErrors.push(
            t('Harness id "{id}" conflicts with the harness from plugin "{pluginId}"', {
              id: harness.id,
              pluginId: acceptedIds.get(harness.id),
            }),
          );
          continue;
        }
        if (acceptedKinds.has(harness.kind)) {
          plugin.harnessErrors.push(
            t('Harness kind "{kind}" conflicts with the harness from plugin "{pluginId}"', {
              kind: harness.kind,
              pluginId: acceptedKinds.get(harness.kind),
            }),
          );
          continue;
        }
        if (acceptedTotal >= MAX_PLUGIN_HARNESSES) {
          plugin.harnessErrors.push(
            t('Plugin harness count exceeds the limit of {max}; ignoring "{id}"', {
              max: MAX_PLUGIN_HARNESSES,
              id: harness.id,
            }),
          );
          continue;
        }
        acceptedIds.set(harness.id, plugin.id);
        acceptedKinds.set(harness.kind, plugin.id);
        acceptedTotal += 1;
        harnesses.push(harness);
        harnessFiles.push({ id: harness.id, files });
      }
      plugin.harnesses = harnesses;
      plugin.harnessFiles = harnessFiles;
    }
    this.ready = true;
    this.emitChange();
    this.flushEvents();
    this.emitHarnessChange();
    return { ok: true };
  }

  dispose() {
    this.disposed = true;
    for (const session of this.development.values()) stopWatching(session);
    this.development.clear();
    this.pluginLogs.clear();
    this.clearRestartTimer();
    this.stopChild();
    this.pendingEvents = [];
    this.changeListeners.clear();
    this.harnessChangeListeners.clear();
  }
}
