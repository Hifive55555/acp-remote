import test from "node:test";
import assert from "node:assert/strict";
import {
  activeProfileForScope,
  defaultCredentialRef,
  defaultProfileId,
  modelRouteFromConfigOptions,
  profileFromConfigOptions,
  profileRevision,
  profileScopeKey,
  profilesForScope,
  sanitizeHarnessProfiles,
  upsertHarnessProfile,
} from "../electron/lib/harness-profiles.mjs";

const scope = { hostId: "host-a", pluginId: "official.harness-dsh", harnessId: "dsh" };

test("model routes preserve provider-qualified values", () => {
  assert.deepEqual(
    modelRouteFromConfigOptions([
      {
        id: "model",
        name: "Model",
        type: "select",
        currentValue: "deepseek-official:deepseek-files",
        choices: [{ value: "deepseek-official:deepseek-files", name: "DeepSeek Files" }],
      },
    ]),
    {
      optionId: "model",
      route: "deepseek-official:deepseek-files",
      provider: "deepseek-official",
      model: "deepseek-files",
      label: "DeepSeek Files",
    },
  );
});

test("profile revisions are stable and change with the selected route", () => {
  const first = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", category: "model", currentValue: "gpt-6.3-astra", choices: [] }],
    now: "2026-12-31T00:00:00.000Z",
  });
  const second = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", category: "model", currentValue: "gpt-6.2-sol", choices: [] }],
    now: "2026-12-31T00:00:00.000Z",
  });
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.revision, profileRevision(first));
  assert.notEqual(first.id, second.id);
  assert.notEqual(first.revision, second.revision);
  assert.equal(defaultProfileId(scope).startsWith("profile-"), true);
});

test("profiles are isolated by Host, plugin, Harness and route", () => {
  const first = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", currentValue: "provider-a:model-a", choices: [] }],
  });
  const second = profileFromConfigOptions({
    ...scope,
    hostId: "host-b",
    configOptions: [{ id: "model", currentValue: "provider-a:model-a", choices: [] }],
  });
  let store = {};
  store = upsertHarnessProfile(store, first).store;
  store = upsertHarnessProfile(store, second).store;
  assert.equal(profilesForScope(store, profileScopeKey(scope)).length, 1);
  assert.equal(profilesForScope(store, profileScopeKey({ ...scope, hostId: "host-b" })).length, 1);
  assert.equal(activeProfileForScope(store, profileScopeKey(scope)).id, first.id);
});

test("malformed profile state is dropped without affecting valid entries", () => {
  const valid = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", currentValue: "provider:model", choices: [] }],
  });
  const scopeKey = profileScopeKey(scope);
  const clean = sanitizeHarnessProfiles({
    [scopeKey]: { activeProfileId: valid.id, profiles: [valid, { id: "bad" }] },
    broken: { profiles: [{ id: "bad" }] },
  });
  assert.equal(clean[scopeKey].profiles.length, 1);
  assert.equal(clean.broken, undefined);
});

test("default credential references are shared across routes and scoped by Host/plugin/Harness", () => {
  const defaultRef = defaultCredentialRef(scope);
  assert.match(defaultRef, /^credential-[0-9a-f]{20}$/);
  assert.equal(defaultCredentialRef(scope), defaultRef, "default reference is stable");

  const first = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", currentValue: "provider-a:model-a", choices: [] }],
    now: "2026-12-31T00:00:00.000Z",
  });
  const second = profileFromConfigOptions({
    ...scope,
    configOptions: [{ id: "model", currentValue: "provider-a:model-b", choices: [] }],
    now: "2026-12-31T00:00:00.000Z",
  });
  assert.notEqual(first.id, second.id, "model routes remain distinct Profiles");
  assert.equal(first.credentialRef, defaultRef);
  assert.equal(second.credentialRef, defaultRef, "routes share one credential scope");

  assert.notEqual(defaultCredentialRef({ ...scope, hostId: "host-b" }), defaultRef);
  assert.notEqual(defaultCredentialRef({ ...scope, pluginId: "other.plugin" }), defaultRef);
  assert.notEqual(defaultCredentialRef({ ...scope, harnessId: "other-harness" }), defaultRef);
});

test("explicit credential references are preserved and affect the Profile revision", () => {
  const configOptions = [{ id: "model", currentValue: "provider-a:model-a", choices: [] }];
  const now = "2026-12-31T00:00:00.000Z";
  const defaultProfile = profileFromConfigOptions({ ...scope, configOptions, now });
  const explicit = profileFromConfigOptions({
    ...scope,
    configOptions,
    credentialRef: "openai-main",
    now,
  });
  const otherExplicit = profileFromConfigOptions({
    ...scope,
    configOptions,
    credentialRef: "deepseek-team",
    now,
  });
  assert.equal(explicit.id, defaultProfile.id, "credentialRef does not change the route Profile ID");
  assert.equal(explicit.credentialRef, "openai-main");
  assert.equal(explicit.revision, profileRevision(explicit));
  assert.notEqual(explicit.revision, defaultProfile.revision);
  assert.notEqual(explicit.revision, otherExplicit.revision);

  const invalid = profileFromConfigOptions({
    ...scope,
    configOptions,
    credentialRef: "bad\nreference",
    now,
  });
  assert.equal(invalid.credentialRef, defaultCredentialRef(scope));
});

test("legacy profiles without a credential reference migrate to the default", () => {
  const legacy = {
    schemaVersion: 1,
    id: defaultProfileId(scope),
    hostId: scope.hostId,
    pluginId: scope.pluginId,
    harnessId: scope.harnessId,
    name: "legacy route",
    route: "provider-a:model-a",
    provider: "provider-a",
    model: "model-a",
    label: "Legacy",
    runtimeId: null,
    credentialRef: null,
    selections: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  legacy.revision = profileRevision(legacy);
  const scopeKey = profileScopeKey(scope);
  const migratedStore = sanitizeHarnessProfiles({
    [scopeKey]: { activeProfileId: legacy.id, profiles: [legacy] },
  });
  const migrated = migratedStore[scopeKey].profiles[0];
  assert.equal(migrated.credentialRef, defaultCredentialRef(scope));
  assert.equal(migrated.revision, profileRevision(migrated));
  assert.notEqual(migrated.revision, legacy.revision, "revision changes when the default ref is added");
});
