import test from "node:test";
import assert from "node:assert/strict";
import {
  activeProfileForScope,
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

