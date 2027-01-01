// Pure helpers for ACP `configOptions` shared by the controller and Harness
// Profiles. Host/host.mjs keeps an equivalent standalone implementation
// because it is deployed as a zero-dependency single file.

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function configOptionChoices(option) {
  if (!option || typeof option !== "object") return [];
  if (Array.isArray(option.choices)) return option.choices;
  if (Array.isArray(option.options)) return option.options;
  return [];
}

/** Find the model choice option exposed by an ACP Harness. */
export function modelConfigOption(configOptions) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  return (
    list.find((option) => option?.category === "model") ||
    list.find(
      (option) =>
        option &&
        typeof option === "object" &&
        (option.id === "model" ||
          /(^|[._-])model($|[._-])/i.test(String(option.id || "")) ||
          /^(model|模型)$/i.test(String(option.name || ""))),
    ) ||
    null
  );
}

const REASONING_OPTION_ID_RE =
  /^(?:reasoning(?:[._-]?(?:effort|level))?|effort|thought[._-]?level|thinking[._-]?(?:effort|level))$/i;
const REASONING_OPTION_NAME_RE =
  /(?:reasoning\s*(?:effort|level)|thought\s*level|thinking\s*(?:effort|level)|思考强度|推理强度|思考等级)/i;

function isReasoningOption(option) {
  if (!option || typeof option !== "object") return false;
  const category = String(option.category || "");
  const id = String(option.id || "");
  const name = String(option.name || "");
  return (
    category === "thought_level" ||
    /(?:^|[._-])(?:reasoning|effort|thinking|thought)(?:$|[._-])/i.test(category) ||
    REASONING_OPTION_ID_RE.test(id) ||
    REASONING_OPTION_NAME_RE.test(name) ||
    REASONING_OPTION_NAME_RE.test(category)
  );
}

/** Find the reasoning-effort / thought-level option exposed by a Harness. */
export function reasoningConfigOption(configOptions) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  return (
    list.find((option) => option?.category === "thought_level") ||
    list.find(isReasoningOption) ||
    null
  );
}

export function modelAndReasoningDefaults(configOptions) {
  return [modelConfigOption(configOptions), reasoningConfigOption(configOptions)]
    .filter(
      (option, index, list) =>
        option &&
        typeof option.id === "string" &&
        typeof option.currentValue === "string" &&
        option.currentValue &&
        list.findIndex((item) => item?.id === option.id) === index,
    )
    .map(({ id, currentValue }) => ({ id, currentValue }));
}

export function normalizeInputModalities(value) {
  if (!Array.isArray(value)) return null;
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.trim().toLowerCase();
    if (!text || text.length > 32) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= 16) break;
  }
  return out.length ? out : null;
}

export function normalizePromptCapabilityOverride(value) {
  if (!isPlainObject(value)) return null;
  const out = {};
  const keys = [
    ["image", "image"],
    ["audio", "audio"],
    ["embeddedContext", "embeddedContext"],
    ["embedded_context", "embeddedContext"],
    ["pdf", "embeddedContext"],
  ];
  for (const [key, target] of keys) {
    if (typeof value[key] === "boolean" && !(target in out)) {
      out[target] = value[key];
    }
  }
  return Object.keys(out).length ? out : null;
}

function metadataHolders(source) {
  if (!isPlainObject(source)) return [];
  const holders = [source];
  const meta = source._meta;
  if (isPlainObject(meta)) {
    holders.push(meta);
    if (isPlainObject(meta["acp-remote"])) holders.push(meta["acp-remote"]);
    if (isPlainObject(meta["acp-remote.promptCapabilities"])) {
      holders.push({ promptCapabilities: meta["acp-remote.promptCapabilities"] });
    }
    if (Array.isArray(meta["acp-remote.inputModalities"])) {
      holders.push({ inputModalities: meta["acp-remote.inputModalities"] });
    }
  }
  return holders;
}

/**
 * Extract normalized per-option/per-choice capability metadata from direct
 * fields or `_meta` (including namespaced `_meta["acp-remote"]`).
 */
export function extractOptionCapabilityMetadata(source) {
  let inputModalities = null;
  let promptCapabilities = null;
  for (const holder of metadataHolders(source)) {
    if (!inputModalities) {
      inputModalities = normalizeInputModalities(
        holder.inputModalities ?? holder.modalities ?? holder.input_modalities,
      );
    }
    if (!promptCapabilities) {
      promptCapabilities = normalizePromptCapabilityOverride(
        holder.promptCapabilities ?? holder.prompt_capabilities,
      );
    }
  }
  const out = {};
  if (inputModalities) out.inputModalities = inputModalities;
  if (promptCapabilities) out.promptCapabilities = promptCapabilities;
  return Object.keys(out).length ? out : null;
}

/** Extract a recommended option value from AIR/JetBrains or generic metadata. */
export function extractRecommendedValue(source) {
  for (const holder of metadataHolders(source)) {
    const candidates = [
      holder.recommendedValue,
      holder.jetbrains?.air?.recommendedValue,
    ];
    for (const value of candidates) {
      if (
        typeof value === "string" &&
        value.trim() &&
        value.length <= 2048 &&
        !/[\0\r\n]/.test(value)
      ) {
        return value;
      }
    }
  }
  return null;
}

function allowsModality(modalities, target) {
  const aliases =
    target === "image"
      ? ["image", "images", "vision"]
      : target === "audio"
        ? ["audio", "audios"]
        : [target];
  return modalities.some((item) => aliases.includes(item));
}

/**
 * Narrow the session/Host prompt capabilities with per-model metadata from the
 * currently selected model choice. Without model metadata, the session
 * capabilities are used unchanged.
 */
export function effectivePromptCapabilities(base, configOptions) {
  const normalized = {
    attachments: base?.attachments === true,
    image: base?.image === true,
    audio: base?.audio === true,
    embeddedContext: base?.embeddedContext === true,
  };
  const modelOption = modelConfigOption(configOptions);
  if (!modelOption) return normalized;
  const currentValue = modelOption.currentValue;
  const choice =
    configOptionChoices(modelOption).find((item) => item?.value === currentValue) || null;
  const optionMeta = extractOptionCapabilityMetadata(modelOption) || {};
  const choiceMeta = choice ? extractOptionCapabilityMetadata(choice) || {} : {};
  const modalities = choiceMeta.inputModalities || optionMeta.inputModalities || null;
  const explicit = {
    ...(optionMeta.promptCapabilities || {}),
    ...(choiceMeta.promptCapabilities || {}),
  };
  if (!modalities && !Object.keys(explicit).length) return normalized;
  const allows = (key) => {
    if (typeof explicit[key] === "boolean") return explicit[key];
    if (modalities) return allowsModality(modalities, key);
    return true;
  };
  normalized.image = normalized.image && allows("image");
  normalized.audio = normalized.audio && allows("audio");
  if (typeof explicit.embeddedContext === "boolean") {
    normalized.embeddedContext = normalized.embeddedContext && explicit.embeddedContext;
  }
  return normalized;
}

function capabilityMetadataShape(source) {
  const meta = extractOptionCapabilityMetadata(source);
  return meta
    ? {
        inputModalities: meta.inputModalities
          ? meta.inputModalities.slice().sort()
          : null,
        promptCapabilities: meta.promptCapabilities
          ? Object.keys(meta.promptCapabilities)
              .sort()
              .map((key) => [key, meta.promptCapabilities[key]])
          : null,
      }
    : null;
}

/** Compare option catalogs without their per-session current selections. */
export function configOptionsShape(configOptions) {
  const list = Array.isArray(configOptions) ? configOptions : [];
  return JSON.stringify(
    list.map((option) => ({
      id: option.id,
      name: option.name,
      description: option.description ?? null,
      type: option.type,
      category: option.category ?? null,
      recommendedValue: option.recommendedValue ?? null,
      capabilityMetadata: capabilityMetadataShape(option),
      choices: configOptionChoices(option).map((choice) => {
        const group = choice?.group;
        return {
          value: choice?.value,
          name: choice?.name,
          description: choice?.description ?? null,
          group: group && typeof group === "object" ? group.id ?? null : group ?? null,
          capabilityMetadata: capabilityMetadataShape(choice),
        };
      }),
    })),
  );
}
