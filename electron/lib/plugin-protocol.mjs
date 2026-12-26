// Shared constants between the core plugin manager and the extension host
// process. Keep this file dependency-free: the packaged app copies it next to
// plugin-host.mjs as a standalone resource.

export const PLUGIN_API_VERSION = 1;

// Harness contribution limits shared by the plugin manager and the extension
// host. Keep these in sync with host/host.mjs and docs/protocol.md.
export const MAX_PLUGIN_HARNESSES = 16;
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

// The host validates on registration and the manager repeats the same checks
// before exposing any command data to the renderer.
export const MAX_PLUGIN_COMMANDS = 128;

export function addPluginCommand(commands, contribution) {
  if (!contribution || typeof contribution !== "object" || Array.isArray(contribution)) {
    throw new Error("ctx.commands.register 需要一个命令对象");
  }
  const { name, description, hint, harnessId, harnessKind, prompt } = contribution;
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(name)) {
    throw new Error("命令 name 无效，请提供不含 / 的命令名（最多 128 个字符）");
  }
  if (commands.size >= MAX_PLUGIN_COMMANDS) {
    throw new Error(`插件命令数超过上限 ${MAX_PLUGIN_COMMANDS}`);
  }
  const command = { name };
  for (const [key, value, limit] of [["description", description, 512], ["hint", hint, 256]]) {
    if (key === "hint" && value === undefined) continue;
    if (typeof value !== "string" || value.length > limit || /[\x00-\x1f\x7f]/.test(value) ||
        (key === "description" && !value.trim())) {
      throw new Error(`命令 /${name} 的 ${key} 无效（单行文本，最多 ${limit} 个字符）`);
    }
    command[key] = value.trim();
  }
  for (const [key, value] of [["harnessId", harnessId], ["harnessKind", harnessKind]]) {
    if (value === undefined) continue;
    if (typeof value !== "string" || !HARNESS_ID_RE.test(value)) {
      throw new Error(`命令 /${name} 的 ${key} 无效`);
    }
    command[key] = value;
  }
  if (prompt !== undefined) {
    if (typeof prompt !== "string" || prompt.length > 4096 || !prompt.trim() ||
        prompt.trimStart().startsWith("/") || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(prompt)) {
      throw new Error(`命令 /${name} 的 prompt 必须为非空文本，不能以 / 开头（最多 4096 个字符）`);
    }
    command.prompt = prompt.trim();
    if (command.prompt.startsWith("{{args}}") || command.prompt.indexOf("{{args}}") !== command.prompt.lastIndexOf("{{args}}")) {
      throw new Error(`命令 /${name} 的 prompt 最多允许一个 {{args}}，且不能以它开头`);
    }
  } else if (!harnessId && !harnessKind) {
    throw new Error(`原生命令 /${name} 必须指定 harnessId 或 harnessKind`);
  }
  const key = JSON.stringify([name, harnessId, harnessKind]);
  if (commands.has(key)) throw new Error(`同一作用域内命令重复：/${name}`);
  commands.set(key, command);
  return key;
}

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
