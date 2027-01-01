import { createHash } from "node:crypto";
import {
  configOptionChoices,
  modelConfigOption,
  reasoningConfigOption,
} from "./config-options.mjs";

export const HARNESS_PROFILE_SCHEMA_VERSION = 1;
export const HARNESS_PROFILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const MAX_HARNESS_PROFILES_PER_SCOPE = 32;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cleanText(value, max = 512) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > max || /[\0\r\n]/.test(text)) return null;
  return text;
}

function cloneSelections(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => isPlainObject(item))
    .map((item) => ({
      id: cleanText(item.id, 256),
      currentValue: cleanText(item.currentValue, 2048),
    }))
    .filter((item) => item.id && item.currentValue)
    .slice(0, 8);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function profileRevision(profile) {
  const copy = { ...(profile || {}) };
  delete copy.revision;
  return createHash("sha256").update(canonicalJson(copy)).digest("hex").slice(0, 24);
}

/**
 * Return the exact model route exposed by an ACP config option.
 * Provider information is retained only when the Harness exposes it. A bare
 * model remains a valid route and is never guessed as a provider.
 */
export function modelRouteFromConfigOptions(configOptions) {
  const options = Array.isArray(configOptions) ? configOptions : [];
  const option = modelConfigOption(options);
  if (!option || typeof option.currentValue !== "string" || !option.currentValue.trim()) return null;
  const value = option.currentValue.trim();
  const choice = configOptionChoices(option).find((item) => item && item.value === value) || null;
  const explicitProvider = cleanText(choice?.provider, 256) || cleanText(option.provider, 256);
  const separator = value.indexOf(":");
  const provider = explicitProvider || (separator > 0 ? cleanText(value.slice(0, separator), 256) : null);
  const model = separator > 0 && !explicitProvider ? cleanText(value.slice(separator + 1), 1024) : value;
  return {
    optionId: cleanText(option.id, 256) || "model",
    route: value,
    provider,
    model: model || value,
    label: cleanText(choice?.name, 512) || cleanText(option.name, 512) || value,
  };
}

export function profileScopeKey({ hostId, pluginId, harnessId }) {
  return JSON.stringify([
    cleanText(hostId, 512) || "",
    cleanText(pluginId, 256) || "",
    cleanText(harnessId, 256) || "",
  ]);
}

export function profileIdForRoute({ hostId, pluginId, harnessId, route }) {
  const scope = profileScopeKey({ hostId, pluginId, harnessId });
  const digest = createHash("sha256")
    .update(`${scope}\n${cleanText(route, 2048) || ""}`)
    .digest("hex")
    .slice(0, 20);
  return `profile-${digest}`;
}

export function defaultProfileId({ hostId, pluginId, harnessId }) {
  return profileIdForRoute({ hostId, pluginId, harnessId, route: "__default__" });
}

/**
 * Stable credential scope shared by every model-route Profile of the same
 * Host, plugin and Harness. Explicit Profile credentialRef values override it.
 */
export function defaultCredentialRef({ hostId, pluginId, harnessId } = {}) {
  const scope = profileScopeKey({ hostId, pluginId, harnessId });
  const digest = createHash("sha256")
    .update(`credentialRef\n${scope}`)
    .digest("hex")
    .slice(0, 20);
  return `credential-${digest}`;
}

export function normalizeHarnessProfile(raw, { now = new Date().toISOString() } = {}) {
  if (!isPlainObject(raw)) return null;
  const hostId = cleanText(raw.hostId, 512);
  const pluginId = cleanText(raw.pluginId, 256);
  const harnessId = cleanText(raw.harnessId, 256);
  const route = cleanText(raw.route, 2048);
  if (!hostId || !pluginId || !harnessId || !route) return null;
  const id = cleanText(raw.id, 128);
  const profile = {
    schemaVersion: HARNESS_PROFILE_SCHEMA_VERSION,
    id: id && HARNESS_PROFILE_ID_RE.test(id) ? id : profileIdForRoute({ hostId, pluginId, harnessId, route }),
    hostId,
    pluginId,
    harnessId,
    name: cleanText(raw.name, 200) || route,
    route,
    provider: cleanText(raw.provider, 256),
    model: cleanText(raw.model, 1024) || route,
    label: cleanText(raw.label, 512) || route,
    runtimeId: cleanText(raw.runtimeId, 256),
    credentialRef:
      cleanText(raw.credentialRef, 200) ||
      defaultCredentialRef({ hostId, pluginId, harnessId }),
    selections: cloneSelections(raw.selections),
    createdAt: cleanText(raw.createdAt, 64) || now,
    updatedAt: cleanText(raw.updatedAt, 64) || now,
  };
  profile.revision = profileRevision(profile);
  return profile;
}

export function profileFromConfigOptions({ hostId, pluginId, harnessId, configOptions, runtimeId, credentialRef, now } = {}) {
  const route = modelRouteFromConfigOptions(configOptions);
  if (!route) return null;
  const options = Array.isArray(configOptions) ? configOptions : [];
  const model = modelConfigOption(options);
  const reasoning = reasoningConfigOption(options);
  return normalizeHarnessProfile({
    hostId,
    pluginId,
    harnessId,
    ...route,
    runtimeId,
    credentialRef,
    selections: options
      .filter(
        (item) =>
          item &&
          (item === model ||
            item === reasoning ||
            item?.category === "model" ||
            item?.category === "thought_level" ||
            item?.id === "model"),
      )
      .map((item) => ({ id: item.id, currentValue: item.currentValue })),
    now,
  }, { now });
}

export function sanitizeHarnessProfiles(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  let count = 0;
  for (const [scope, value] of Object.entries(raw)) {
    if (count >= 256 || typeof scope !== "string" || !scope || !isPlainObject(value)) continue;
    const profiles = [];
    const seen = new Set();
    for (const item of Array.isArray(value.profiles) ? value.profiles : []) {
      const profile = normalizeHarnessProfile(item);
      if (!profile || seen.has(profile.id)) continue;
      seen.add(profile.id);
      profiles.push(profile);
      if (profiles.length >= MAX_HARNESS_PROFILES_PER_SCOPE) break;
    }
    if (!profiles.length) continue;
    const activeProfileId = typeof value.activeProfileId === "string" && seen.has(value.activeProfileId)
      ? value.activeProfileId
      : profiles[0].id;
    out[scope] = { activeProfileId, profiles };
    count += 1;
  }
  return out;
}

export function upsertHarnessProfile(store, profile) {
  const normalized = normalizeHarnessProfile(profile);
  if (!normalized) return { store: sanitizeHarnessProfiles(store), profile: null, changed: false };
  const next = sanitizeHarnessProfiles(store);
  const scope = profileScopeKey(normalized);
  const bucket = next[scope] || { activeProfileId: null, profiles: [] };
  const index = bucket.profiles.findIndex((item) => item.id === normalized.id);
  const previous = index >= 0 ? bucket.profiles[index] : null;
  const merged = previous ? { ...previous, ...normalized, createdAt: previous.createdAt } : normalized;
  merged.updatedAt = normalized.updatedAt || new Date().toISOString();
  merged.revision = profileRevision(merged);
  if (index >= 0) bucket.profiles[index] = merged;
  else bucket.profiles.unshift(merged);
  bucket.profiles = bucket.profiles.slice(0, MAX_HARNESS_PROFILES_PER_SCOPE);
  bucket.activeProfileId = merged.id;
  next[scope] = bucket;
  return {
    store: next,
    profile: merged,
    changed: JSON.stringify(previous) !== JSON.stringify(merged) || !previous,
  };
}

export function profilesForScope(store, scope) {
  const bucket = sanitizeHarnessProfiles(store)[scope];
  return bucket ? bucket.profiles.map((item) => ({ ...item, selections: cloneSelections(item.selections) })) : [];
}

export function activeProfileForScope(store, scope) {
  const bucket = sanitizeHarnessProfiles(store)[scope];
  if (!bucket) return null;
  return bucket.profiles.find((item) => item.id === bucket.activeProfileId) || bucket.profiles[0] || null;
}

export function updateHarnessProfile(store, scope, profileId, patch = {}) {
  const next = sanitizeHarnessProfiles(store);
  const bucket = next[scope];
  if (!bucket) return { store: next, profile: null, changed: false };
  const index = bucket.profiles.findIndex((item) => item.id === profileId);
  if (index < 0) return { store: next, profile: null, changed: false };
  const previous = bucket.profiles[index];
  const profile = normalizeHarnessProfile({
    ...previous,
    ...(isPlainObject(patch) ? patch : {}),
    id: previous.id,
    hostId: previous.hostId,
    pluginId: previous.pluginId,
    harnessId: previous.harnessId,
    createdAt: previous.createdAt,
    updatedAt: new Date().toISOString(),
  });
  if (!profile) return { store: next, profile: null, changed: false };
  bucket.profiles[index] = profile;
  return {
    store: next,
    profile,
    changed: JSON.stringify(previous) !== JSON.stringify(profile),
  };
}

export function setActiveHarnessProfile(store, scope, profileId) {
  const next = sanitizeHarnessProfiles(store);
  const bucket = next[scope];
  if (!bucket || !bucket.profiles.some((item) => item.id === profileId)) {
    return { store: next, changed: false };
  }
  const changed = bucket.activeProfileId !== profileId;
  bucket.activeProfileId = profileId;
  return { store: next, changed };
}

export function removeHarnessProfile(store, scope, profileId) {
  const next = sanitizeHarnessProfiles(store);
  const bucket = next[scope];
  if (!bucket) return { store: next, removed: null, changed: false };
  const removed = bucket.profiles.find((item) => item.id === profileId) || null;
  if (!removed) return { store: next, removed: null, changed: false };
  bucket.profiles = bucket.profiles.filter((item) => item.id !== profileId);
  if (!bucket.profiles.length) delete next[scope];
  else if (bucket.activeProfileId === profileId) bucket.activeProfileId = bucket.profiles[0].id;
  return { store: next, removed, changed: true };
}
