// Managed Harness Profile seeding and shared credential scopes: isolated
// Codex/DSH roots inherit the Host user's existing login/config, while
// credentials live in a shared per-scope canonical file linked into each
// route Profile.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyHarnessProfileEnvironment,
  credentialScopeDigest,
  managedHarnessCredentialDir,
  seedHarnessProfileEnvironment,
} from "../host/host.mjs";

function withIsolatedHome(t) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-profile-seed-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  return home;
}

function expectedProfileDir(home, profileId) {
  const digest = createHash("sha256").update(profileId).digest("hex").slice(0, 32);
  return join(home, ".acp-remote", "profiles", digest);
}

function expectedCredentialDir(home, kind, credentialRef) {
  const scopeKey =
    typeof credentialRef === "string" && credentialRef.trim()
      ? `ref:${credentialRef.trim()}`
      : `kind:${kind}`;
  const digest = createHash("sha256").update(scopeKey).digest("hex").slice(0, 32);
  return join(home, ".acp-remote", "credentials", digest);
}

function atomicReplace(file, content) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, file);
}

function setMtime(file, ms) {
  const date = new Date(ms);
  utimesSync(file, date, date);
}

function assertSharedCredential(profileDir, canonicalPath, fileName, content) {
  const profileCredential = join(profileDir, fileName);
  assert.equal(readFileSync(canonicalPath, "utf8"), content);
  assert.equal(readFileSync(profileCredential, "utf8"), content);
  assert.equal(statSync(profileCredential).ino, statSync(canonicalPath).ino);
}

test("Codex Profiles with one credentialRef share one canonical auth.json and stay in sync", (t) => {
  const home = withIsolatedHome(t);
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, "config.toml"), 'model_provider = "custom"\n');
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"host-token"}}\n');
  chmodSync(join(codexHome, "auth.json"), 0o644);

  const credentialRef = "  openai-main  ";
  const scopeDigest = credentialScopeDigest("codex", credentialRef);
  assert.equal(scopeDigest, expectedCredentialDir(home, "codex", "openai-main").split("/").pop());
  const canonicalDir = managedHarnessCredentialDir("codex", credentialRef);
  assert.equal(canonicalDir, expectedCredentialDir(home, "codex", "openai-main"));
  const canonicalPath = join(canonicalDir, "auth.json");

  const harnessA = { kind: "codex" };
  const dirA = applyHarnessProfileEnvironment(harnessA, "codex-profile-a", "rev-a", credentialRef);
  assert.equal(dirA, expectedProfileDir(home, "codex-profile-a"));
  assert.equal(harnessA.env.CODEX_HOME, dirA);
  assert.equal(harnessA.env.ACP_REMOTE_PROFILE_DIR, dirA);
  assert.equal(readFileSync(join(dirA, "config.toml"), "utf8"), 'model_provider = "custom"\n');
  assertSharedCredential(dirA, canonicalPath, "auth.json", '{"tokens":{"access_token":"host-token"}}\n');
  assert.equal(
    readFileSync(join(dirA, ".acp-remote-codex-credentials"), "utf8").trim(),
    scopeDigest,
  );
  if (process.platform !== "win32") {
    assert.equal(statSync(canonicalDir).mode & 0o777, 0o700);
    assert.equal(statSync(canonicalPath).mode & 0o777, 0o600);
    assert.equal(statSync(join(dirA, "auth.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dirA, "config.toml")).mode & 0o777, 0o600);
    assert.equal(statSync(dirA).mode & 0o777, 0o700);
    assert.equal(lstatSync(join(dirA, "auth.json")).isSymbolicLink(), true, "symlink is preferred");
  }
  assert.equal(existsSync(join(canonicalDir, ".initialized")), true);

  const harnessB = { kind: "codex" };
  const dirB = applyHarnessProfileEnvironment(harnessB, "codex-profile-b", "rev-b", "openai-main");
  assert.equal(harnessB.env.CODEX_HOME, dirB);
  assert.equal(statSync(join(dirB, "auth.json")).ino, statSync(canonicalPath).ino);
  assert.equal(statSync(join(dirA, "auth.json")).ino, statSync(join(dirB, "auth.json")).ino);
  assert.equal(
    readFileSync(join(dirB, ".acp-remote-codex-credentials"), "utf8").trim(),
    scopeDigest,
  );

  // A login writing a new regular auth.json (atomic replace) into one Profile
  // is synchronized back to the canonical file and relinked everywhere.
  const oldCanonicalInode = statSync(canonicalPath).ino;
  atomicReplace(join(dirA, "auth.json"), '{"tokens":{"access_token":"fresh-login-token"}}\n');
  setMtime(join(dirA, "auth.json"), Date.now() + 10_000);
  const harnessA2 = { kind: "codex" };
  applyHarnessProfileEnvironment(harnessA2, "codex-profile-a", "rev-a2", credentialRef);
  const newCanonicalInode = statSync(canonicalPath).ino;
  assert.notEqual(newCanonicalInode, oldCanonicalInode);
  assert.equal(readFileSync(canonicalPath, "utf8"), '{"tokens":{"access_token":"fresh-login-token"}}\n');
  assert.equal(statSync(join(dirA, "auth.json")).ino, newCanonicalInode);
  assert.equal(statSync(join(dirB, "auth.json")).ino, newCanonicalInode);
  assert.equal(
    readFileSync(join(dirB, "auth.json"), "utf8"),
    '{"tokens":{"access_token":"fresh-login-token"}}\n',
  );

  // Writing through the shared symlink updates the canonical file and every Profile.
  writeFileSync(join(dirB, "auth.json"), '{"tokens":{"access_token":"inline-refresh"}}\n');
  assert.equal(readFileSync(join(dirA, "auth.json"), "utf8"), '{"tokens":{"access_token":"inline-refresh"}}\n');
  assert.equal(readFileSync(canonicalPath, "utf8"), '{"tokens":{"access_token":"inline-refresh"}}\n');

  // A newer source with identical content must not rewrite the canonical
  // inode (no unnecessary re-linking).
  const stableInode = statSync(canonicalPath).ino;
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"inline-refresh"}}\n');
  setMtime(join(codexHome, "auth.json"), Date.now() + 20_000);
  applyHarnessProfileEnvironment({ kind: "codex" }, "codex-profile-c", null, "openai-main");
  assert.equal(statSync(canonicalPath).ino, stableInode);
  assert.equal(
    readFileSync(join(expectedProfileDir(home, "codex-profile-c"), "auth.json"), "utf8"),
    '{"tokens":{"access_token":"inline-refresh"}}\n',
  );
});

test("credentialRef scopes are isolated and the default scope is shared per Harness kind", (t) => {
  const home = withIsolatedHome(t);
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"host-token"}}\n');

  const dirA = applyHarnessProfileEnvironment({ kind: "codex" }, "scope-profile-a", null, "scope-a");
  const dirB = applyHarnessProfileEnvironment({ kind: "codex" }, "scope-profile-b", null, "scope-b");
  const canonicalA = join(expectedCredentialDir(home, "codex", "scope-a"), "auth.json");
  const canonicalB = join(expectedCredentialDir(home, "codex", "scope-b"), "auth.json");
  assert.notEqual(canonicalA, canonicalB);
  assert.equal(readFileSync(canonicalA, "utf8"), '{"tokens":{"access_token":"host-token"}}\n');
  assert.equal(readFileSync(canonicalB, "utf8"), '{"tokens":{"access_token":"host-token"}}\n');

  // Update scope A only; scope B and the default kind scope must stay separate.
  atomicReplace(join(dirA, "auth.json"), '{"tokens":{"access_token":"scope-a-token"}}\n');
  setMtime(join(dirA, "auth.json"), Date.now() + 10_000);
  applyHarnessProfileEnvironment({ kind: "codex" }, "scope-profile-a", null, "scope-a");
  assert.equal(readFileSync(canonicalA, "utf8"), '{"tokens":{"access_token":"scope-a-token"}}\n');
  assert.equal(readFileSync(join(dirB, "auth.json"), "utf8"), '{"tokens":{"access_token":"host-token"}}\n');

  const dirDefaultA = applyHarnessProfileEnvironment({ kind: "codex" }, "default-profile-a", null);
  const dirDefaultB = applyHarnessProfileEnvironment({ kind: "codex" }, "default-profile-b", null);
  const defaultDigest = credentialScopeDigest("codex", null);
  assert.equal(defaultDigest, credentialScopeDigest("codex", undefined));
  const defaultCanonical = join(expectedCredentialDir(home, "codex", null), "auth.json");
  assert.equal(
    readFileSync(join(expectedProfileDir(home, "default-profile-a"), ".acp-remote-codex-credentials"), "utf8"),
    defaultDigest,
  );
  assert.equal(statSync(join(dirDefaultA, "auth.json")).ino, statSync(defaultCanonical).ino);
  assert.equal(statSync(join(dirDefaultB, "auth.json")).ino, statSync(defaultCanonical).ino);
  assert.notEqual(statSync(join(dirDefaultA, "auth.json")).ino, statSync(canonicalA).ino);
  assert.equal(readFileSync(join(dirDefaultA, "auth.json"), "utf8"), '{"tokens":{"access_token":"host-token"}}\n');
});

test("first seeding migrates the newest legacy Profile or Host credentials and relinks all Profiles", (t) => {
  const home = withIsolatedHome(t);
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, "config.toml"), 'model = "host-config"\n');
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"stale-host-token"}}\n');

  // Simulate a legacy Beta12 Profile (no credential marker) with the newest
  // login and its own config.toml.
  const legacyId = "legacy-login-profile";
  const legacyDir = expectedProfileDir(home, legacyId);
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "config.toml"), 'model = "legacy-profile-config"\n');
  writeFileSync(join(legacyDir, "auth.json"), '{"tokens":{"access_token":"legacy-fresh-token"}}\n');
  setMtime(join(codexHome, "auth.json"), Date.now() - 60_000);
  setMtime(join(legacyDir, "auth.json"), Date.now() - 10_000);
  setMtime(join(legacyDir, "config.toml"), Date.now() - 5_000);

  const credentialRef = "migrate-main";
  const canonicalPath = join(expectedCredentialDir(home, "codex", credentialRef), "auth.json");
  const legacyHarness = { kind: "codex" };
  applyHarnessProfileEnvironment(legacyHarness, legacyId, "rev-1", credentialRef);
  assert.equal(readFileSync(canonicalPath, "utf8"), '{"tokens":{"access_token":"legacy-fresh-token"}}\n');
  assertSharedCredential(
    legacyDir,
    canonicalPath,
    "auth.json",
    '{"tokens":{"access_token":"legacy-fresh-token"}}\n',
  );
  // Existing Profile config is authoritative.
  assert.equal(readFileSync(join(legacyDir, "config.toml"), "utf8"), 'model = "legacy-profile-config"\n');

  // A new route Profile gets the shared credential and only the Host config.
  const routeId = "route-profile-migrate";
  const routeDir = expectedProfileDir(home, routeId);
  applyHarnessProfileEnvironment({ kind: "codex" }, routeId, "rev-2", credentialRef);
  assert.equal(readFileSync(join(routeDir, "config.toml"), "utf8"), 'model = "host-config"\n');
  assertSharedCredential(
    routeDir,
    canonicalPath,
    "auth.json",
    '{"tokens":{"access_token":"legacy-fresh-token"}}\n',
  );
  assert.equal(statSync(join(legacyDir, "auth.json")).ino, statSync(join(routeDir, "auth.json")).ino);

  // A newer Host login updates the canonical file and relinks every Profile.
  const oldInode = statSync(canonicalPath).ino;
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"newer-host-token"}}\n');
  setMtime(join(codexHome, "auth.json"), Date.now() + 30_000);
  const thirdId = "third-profile-migrate";
  const thirdDir = expectedProfileDir(home, thirdId);
  applyHarnessProfileEnvironment({ kind: "codex" }, thirdId, null, credentialRef);
  const newInode = statSync(canonicalPath).ino;
  assert.notEqual(newInode, oldInode);
  for (const dir of [legacyDir, routeDir, thirdDir]) {
    assert.equal(statSync(join(dir, "auth.json")).ino, newInode);
    assert.equal(readFileSync(join(dir, "auth.json"), "utf8"), '{"tokens":{"access_token":"newer-host-token"}}\n');
  }

  // mtime ties prefer the existing canonical content.
  const tied = new Date(Date.now() - 1_000);
  const canonicalMtime = statSync(canonicalPath).mtime;
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"tied-host-token"}}\n');
  utimesSync(join(codexHome, "auth.json"), tied, tied);
  utimesSync(canonicalPath, canonicalMtime, canonicalMtime);
  applyHarnessProfileEnvironment({ kind: "codex" }, "tie-profile", null, credentialRef);
  assert.equal(readFileSync(canonicalPath, "utf8"), '{"tokens":{"access_token":"newer-host-token"}}\n');
});

test("Codex config.toml only seeds from the Host and never overwrites an existing Profile config", (t) => {
  const home = withIsolatedHome(t);
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "host-one"\n');
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"host-token"}}\n');

  const legacyDir = expectedProfileDir(home, "config-legacy");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "config.toml"), 'model = "legacy-config"\n');
  applyHarnessProfileEnvironment({ kind: "codex" }, "config-legacy", null, "config-scope");
  assert.equal(readFileSync(join(legacyDir, "config.toml"), "utf8"), 'model = "legacy-config"\n');

  const routeDir = expectedProfileDir(home, "config-route");
  applyHarnessProfileEnvironment({ kind: "codex" }, "config-route", null, "config-scope");
  assert.equal(readFileSync(join(routeDir, "config.toml"), "utf8"), 'model = "host-one"\n');

  writeFileSync(join(home, ".codex", "config.toml"), 'model = "host-two"\n');
  applyHarnessProfileEnvironment({ kind: "codex" }, "config-legacy", null, "config-scope");
  applyHarnessProfileEnvironment({ kind: "codex" }, "config-route", null, "config-scope");
  assert.equal(readFileSync(join(legacyDir, "config.toml"), "utf8"), 'model = "legacy-config"\n');
  assert.equal(readFileSync(join(routeDir, "config.toml"), "utf8"), 'model = "host-one"\n');

  const newestDir = expectedProfileDir(home, "config-new");
  applyHarnessProfileEnvironment({ kind: "codex" }, "config-new", null, "config-scope");
  assert.equal(readFileSync(join(newestDir, "config.toml"), "utf8"), 'model = "host-two"\n');
});

test("an initialized scope stays logged out after credential cleanup and is not resurrected by stale Host files", (t) => {
  const home = withIsolatedHome(t);
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"stale-host-token"}}\n');
  const credentialRef = "persist-scope";
  const canonicalDir = expectedCredentialDir(home, "codex", credentialRef);
  const canonicalPath = join(canonicalDir, "auth.json");

  const dirA = applyHarnessProfileEnvironment({ kind: "codex" }, "persist-a", null, credentialRef);
  const dirB = applyHarnessProfileEnvironment({ kind: "codex" }, "persist-b", null, credentialRef);
  assert.equal(existsSync(canonicalPath), true);
  assert.equal(existsSync(join(dirA, "auth.json")), true);
  assert.equal(existsSync(join(dirB, "auth.json")), true);

  // Simulate logout cleanup: canonical and all linked Profile credentials go
  // away, markers and the initialized flag remain.
  unlinkSync(canonicalPath);
  unlinkSync(join(dirA, "auth.json"));
  unlinkSync(join(dirB, "auth.json"));
  assert.equal(existsSync(join(dirA, ".acp-remote-codex-credentials")), true);
  assert.equal(existsSync(join(dirB, ".acp-remote-codex-credentials")), true);
  assert.equal(existsSync(join(canonicalDir, ".initialized")), true);

  // Even a "newer" legacy Host auth file must not resurrect the logged-out scope.
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"must-not-resurrect"}}\n');
  setMtime(join(home, ".codex", "auth.json"), Date.now() + 60_000);
  const dirC = expectedProfileDir(home, "persist-c");
  applyHarnessProfileEnvironment({ kind: "codex" }, "persist-c", null, credentialRef);
  assert.equal(existsSync(canonicalPath), false);
  assert.equal(existsSync(join(dirA, "auth.json")), false);
  assert.equal(existsSync(join(dirB, "auth.json")), false);
  assert.equal(existsSync(join(dirC, "auth.json")), false);
  assert.equal(existsSync(join(dirC, ".acp-remote-codex-credentials")), true);

  // Re-login writes fresh credentials to the canonical file; every Profile
  // bound to the scope is relinked and shares the new login again.
  setMtime(join(home, ".codex", "auth.json"), Date.now() - 60_000);
  writeFileSync(canonicalPath, '{"tokens":{"access_token":"relogin-token"}}\n');
  applyHarnessProfileEnvironment({ kind: "codex" }, "persist-a", null, credentialRef);
  applyHarnessProfileEnvironment({ kind: "codex" }, "persist-b", null, credentialRef);
  applyHarnessProfileEnvironment({ kind: "codex" }, "persist-c", null, credentialRef);
  const inode = statSync(canonicalPath).ino;
  for (const dir of [dirA, dirB, dirC]) {
    assert.equal(statSync(join(dir, "auth.json")).ino, inode);
    assert.equal(readFileSync(join(dir, "auth.json"), "utf8"), '{"tokens":{"access_token":"relogin-token"}}\n');
  }
});

test("DSH Profiles share scoped .credentials.yaml, explicit API keys win, and patches stay Profile-local", (t) => {
  const home = withIsolatedHome(t);
  const dshHome = join(home, ".dsh");
  mkdirSync(join(dshHome, "profiles", "acp"), { recursive: true });
  writeFileSync(
    join(dshHome, ".credentials.yaml"),
    "version: 1\nrecords:\n  llm-pi-ai/custom:\n    kind: api-key\n    payload:\n      apiKey: host-secret\n",
  );
  const hostPatch = "- name: llm-pi-ai\n  config:\n    providers:\n      - id: custom\n";
  writeFileSync(join(dshHome, "profiles", "acp", "cordis.patch.yml"), hostPatch);

  const credentialRef = "deepseek-team";
  const scopeDigest = credentialScopeDigest("dsh", credentialRef);
  const canonicalDir = expectedCredentialDir(home, "dsh", credentialRef);
  const canonicalPath = join(canonicalDir, ".credentials.yaml");
  const profileId = "dsh-profile-seed";
  const profileDir = expectedProfileDir(home, profileId);
  // Simulate an existing Beta12 DSH profile that initialized its own empty
  // default patch before seeding runs.
  mkdirSync(join(profileDir, "profiles", "acp"), { recursive: true });
  writeFileSync(
    join(profileDir, "profiles", "acp", "cordis.patch.yml"),
    "# dsh profile root — an empty entry list.\n# multi-line comment\n[]\n",
  );
  const harness = { kind: "dsh" };
  const dir = applyHarnessProfileEnvironment(harness, profileId, "rev-1", credentialRef);
  assert.equal(dir, profileDir);
  assert.equal(harness.env.DSH_HOME, dir);
  assert.equal(
    readFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    hostPatch,
  );
  assertSharedCredential(
    dir,
    canonicalPath,
    ".credentials.yaml",
    "version: 1\nrecords:\n  llm-pi-ai/custom:\n    kind: api-key\n    payload:\n      apiKey: host-secret\n",
  );
  assert.equal(
    readFileSync(join(dir, ".acp-remote-dsh-credentials"), "utf8").trim(),
    scopeDigest,
  );
  if (process.platform !== "win32") {
    assert.equal(statSync(canonicalDir).mode & 0o777, 0o700);
    assert.equal(statSync(canonicalPath).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, ".credentials.yaml")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "profiles", "acp", "cordis.patch.yml")).mode & 0o777, 0o600);
  }

  const secondHarness = { kind: "dsh" };
  const secondDir = applyHarnessProfileEnvironment(secondHarness, "dsh-profile-second", null, credentialRef);
  assert.equal(
    statSync(join(secondDir, ".credentials.yaml")).ino,
    statSync(canonicalPath).ino,
  );

  // Updating one Profile credential atomically is synchronized to everyone.
  atomicReplace(join(dir, ".credentials.yaml"), "version: 1\nrecords:\n  apiKey: updated-secret\n");
  setMtime(join(dir, ".credentials.yaml"), Date.now() + 10_000);
  applyHarnessProfileEnvironment({ kind: "dsh" }, profileId, "rev-2", credentialRef);
  assert.equal(
    readFileSync(join(secondDir, ".credentials.yaml"), "utf8"),
    "version: 1\nrecords:\n  apiKey: updated-secret\n",
  );
  assert.equal(statSync(join(dir, ".credentials.yaml")).ino, statSync(canonicalPath).ino);

  // A customized Profile patch is never overwritten.
  const customPatch = "- name: llm-pi-ai\n  config:\n    providers:\n      - id: profile-custom\n";
  writeFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), customPatch);
  writeFileSync(join(dshHome, "profiles", "acp", "cordis.patch.yml"), "- name: changed-host\n");
  applyHarnessProfileEnvironment({ kind: "dsh" }, profileId, "rev-3", credentialRef);
  assert.equal(
    readFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    customPatch,
  );

  // Seeding is idempotent on already-seeded directories.
  const before = readFileSync(join(dir, ".credentials.yaml"), "utf8");
  const beforeInode = statSync(canonicalPath).ino;
  seedHarnessProfileEnvironment({ kind: "dsh" }, dir, credentialRef);
  assert.equal(readFileSync(join(dir, ".credentials.yaml"), "utf8"), before);
  assert.equal(statSync(canonicalPath).ino, beforeInode);

  // An explicit API key injected for this session wins over the shared
  // credentials file: seed the provider patch but not .credentials.yaml.
  const apiKeyHarness = { kind: "dsh", env: { DEEPSEEK_API_KEY: "sk-acp-remote" } };
  const apiKeyDir = applyHarnessProfileEnvironment(apiKeyHarness, "dsh-profile-api-key", null, credentialRef);
  assert.equal(apiKeyHarness.env.DSH_HOME, apiKeyDir);
  assert.match(
    readFileSync(join(apiKeyDir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    /changed-host/,
  );
  assert.equal(existsSync(join(apiKeyDir, ".credentials.yaml")), false);
  assert.equal(existsSync(join(apiKeyDir, ".acp-remote-dsh-credentials")), false);
  assert.equal(readFileSync(canonicalPath, "utf8"), before);

  // Re-applying an already bound Profile with an explicit API key removes its
  // managed credential link so the injected key is not shadowed.
  const explicitBoundHarness = { kind: "dsh", env: { DEEPSEEK_API_KEY: "sk-acp-remote" } };
  const explicitBoundDir = applyHarnessProfileEnvironment(
    explicitBoundHarness,
    "dsh-profile-second",
    null,
    credentialRef,
  );
  assert.equal(explicitBoundDir, secondDir);
  assert.equal(existsSync(join(secondDir, ".credentials.yaml")), false);
  assert.equal(existsSync(join(secondDir, ".acp-remote-dsh-credentials")), false);
  assert.equal(readFileSync(canonicalPath, "utf8"), before);
});

test("explicit CODEX_HOME and DSH_HOME stay authoritative and skip shared credential management", (t) => {
  const home = withIsolatedHome(t);
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), 'model = "host"\n');
  writeFileSync(join(home, ".codex", "auth.json"), '{"tokens":{"access_token":"host-token"}}\n');
  mkdirSync(join(home, ".dsh", "profiles", "acp"), { recursive: true });
  writeFileSync(join(home, ".dsh", ".credentials.yaml"), "records: { apiKey: host-secret }\n");
  writeFileSync(join(home, ".dsh", "profiles", "acp", "cordis.patch.yml"), "- name: host\n");

  const explicitCodex = join(home, "custom-codex");
  const harnessCodex = { kind: "codex", env: { CODEX_HOME: explicitCodex } };
  const codexProfileDir = applyHarnessProfileEnvironment(
    harnessCodex,
    "codex-explicit",
    null,
    "explicit-scope",
  );
  assert.equal(codexProfileDir, expectedProfileDir(home, "codex-explicit"));
  assert.equal(harnessCodex.env.CODEX_HOME, explicitCodex);
  assert.equal(existsSync(join(codexProfileDir, "auth.json")), false);
  assert.equal(existsSync(join(codexProfileDir, "config.toml")), false);
  assert.equal(existsSync(join(codexProfileDir, ".acp-remote-codex-credentials")), false);
  assert.equal(
    existsSync(expectedCredentialDir(home, "codex", "explicit-scope")),
    false,
  );

  const explicitDsh = join(home, "custom-dsh");
  const harnessDsh = { kind: "dsh", env: { DSH_HOME: explicitDsh } };
  const dshProfileDir = applyHarnessProfileEnvironment(
    harnessDsh,
    "dsh-explicit",
    null,
    "explicit-scope",
  );
  assert.equal(dshProfileDir, expectedProfileDir(home, "dsh-explicit"));
  assert.equal(harnessDsh.env.DSH_HOME, explicitDsh);
  assert.equal(existsSync(join(dshProfileDir, ".credentials.yaml")), false);
  assert.equal(existsSync(join(dshProfileDir, ".acp-remote-dsh-credentials")), false);
  assert.equal(existsSync(join(dshProfileDir, "profiles", "acp")), false);
  assert.equal(
    existsSync(expectedCredentialDir(home, "dsh", "explicit-scope")),
    false,
  );
});

test("Profile seeding handles unreadable or missing Host configuration gracefully", (t) => {
  const home = withIsolatedHome(t);
  const harness = { kind: "codex" };
  const dir = applyHarnessProfileEnvironment(harness, "codex-empty-host", null, "empty-scope");
  assert.equal(harness.env.CODEX_HOME, dir);
  assert.equal(existsSync(join(dir, "auth.json")), false);
  // DSH with no Host config still gets its profile directory and DSH_HOME.
  const dshHarness = { kind: "dsh" };
  const dshDir = applyHarnessProfileEnvironment(dshHarness, "dsh-empty-host", null, "empty-scope");
  assert.equal(dshHarness.env.DSH_HOME, dshDir);
  assert.equal(existsSync(join(dshDir, "profiles", "acp")), true);
  assert.equal(existsSync(join(dshDir, ".credentials.yaml")), false);
  // Non-isolated kinds only get ACP_REMOTE_PROFILE_DIR (no CODEX_HOME/DSH_HOME).
  const other = { kind: "claude" };
  const otherDir = applyHarnessProfileEnvironment(other, "claude-profile", null);
  assert.equal(other.env.ACP_REMOTE_PROFILE_DIR, otherDir);
  assert.equal(other.env.CODEX_HOME, undefined);
  assert.equal(other.env.DSH_HOME, undefined);
  assert.equal(existsSync(join(home, ".dsh", "profiles", "acp", "cordis.patch.yml")), false);
});
