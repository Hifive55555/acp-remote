// Shared constants between the core plugin manager and the extension host
// process. Keep this file dependency-free: the packaged app copies it next to
// plugin-host.mjs as a standalone resource.

export const PLUGIN_API_VERSION = 1;

// Per-plugin desktop pet contributions (`ctx.pets.register`). Pets are
// declarative floating widgets rendered by the core; the limit matches the
// per-plugin cap used by theme packs.
export const MAX_PLUGIN_PETS = 8;

// Harness contribution limits shared by the plugin manager and the extension
// host. Keep these in sync with host/host.mjs and docs/protocol.md.
export const MAX_PLUGIN_HARNESSES = 32;
export const MAX_PLUGIN_HARNESS_FILES = 16;
export const MAX_PLUGIN_HARNESS_FILE_BYTES = 1_048_576;
export const MAX_PLUGIN_HARNESS_TOTAL_BYTES = 8_388_608;
export const HARNESS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
export const HARNESS_ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const HARNESS_SECRET_KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
export const MAX_HARNESS_ENV_ENTRIES = 100;
export const MAX_HARNESS_ARGS = 64;
export const MAX_HARNESS_ARG_CHARS = 1000;
export const MAX_HARNESS_NAME_CHARS = 120;
export const MAX_HARNESS_VERSION_CHARS = 200;
export const MAX_HARNESS_PATH_CHARS = 200;
/** Optional plugin-defined connection/scope id carried on a harness descriptor. */
export const MAX_HARNESS_CONNECTION_ID_CHARS = 200;

/** Reserved settings page id for the core-rendered Harness setup/settings UI. */
export const HARNESS_SETTINGS_ID = "core.harness-setup";

/** Limits for the optional `setup` metadata on a harness contribution. */
export const MAX_HARNESS_SETUP_INSTALL_COMPONENTS = 4;
export const MAX_HARNESS_SETUP_INSTALL_PACKAGES = 8;
export const MAX_HARNESS_SETUP_LABEL_CHARS = 120;
export const MAX_HARNESS_SETUP_DESCRIPTION_CHARS = 500;
export const MAX_HARNESS_SETUP_DOCS_CHARS = 500;
export const MAX_HARNESS_SETUP_COMMAND_CHARS = 1000;
export const MAX_HARNESS_SETUP_PACKAGE_CHARS = 200;
export const HARNESS_SETUP_COMPONENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * npm package spec: `name`, `@scope/name`, with optional `@version`/`@tag`.
 * Kept in sync with host/host.mjs's `isValidNpmPackageSpec` (Host is a
 * standalone file and cannot import this module).
 */
export const NPM_PACKAGE_SPEC_RE =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*(?:@[A-Za-z0-9^~<>=*][A-Za-z0-9._+~^<>=*-]*)?$/;

/** Limits for per-Host launch overrides entered in the Harness settings page. */
export const MAX_HARNESS_COMMAND_CHARS = 1000;
export const MAX_HARNESS_ENV_VALUE_CHARS = 4000;

export const PLUGIN_EVENTS = Object.freeze([
  "conversation.created",
  "conversation.deleted",
  "conversation.renamed",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "turn.cancelled",
  "message.completed",
]);

export const PLUGIN_EVENT_SET = new Set(PLUGIN_EVENTS);
