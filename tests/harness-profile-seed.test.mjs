// Managed Harness Profile seeding: isolated Codex/DSH roots must inherit the
// Host user's existing login and self-hosted provider configuration without
// overwriting files that already belong to the Profile.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyHarnessProfileEnvironment,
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

test("Codex Profile seeding copies config.toml and auth.json without overwriting Profile files", (t) => {
  const home = withIsolatedHome(t);
  const codexHome = join(home, ".codex");
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, "config.toml"), 'model_provider = "custom"\nbase_url = "http://127.0.0.1:15721/v1"\n');
  writeFileSync(join(codexHome, "auth.json"), '{"OPENAI_API_KEY":null,"tokens":{"access_token":"host-token"}}\n');
  chmodSync(join(codexHome, "auth.json"), 0o644);

  const profileId = "codex-profile-seed";
  const dir = applyHarnessProfileEnvironment({ kind: "codex" }, profileId, "rev-1");
  assert.equal(dir, expectedProfileDir(home, profileId));
  const harness = { kind: "codex" };
  applyHarnessProfileEnvironment(harness, profileId, "rev-1");
  assert.equal(harness.env.CODEX_HOME, dir);
  assert.equal(harness.env.ACP_REMOTE_PROFILE_DIR, dir);
  assert.equal(readFileSync(join(dir, "config.toml"), "utf8"), 'model_provider = "custom"\nbase_url = "http://127.0.0.1:15721/v1"\n');
  assert.match(readFileSync(join(dir, "auth.json"), "utf8"), /host-token/);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(dir, "auth.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "config.toml")).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  }

  // Existing Profile files are authoritative; only missing files are seeded.
  writeFileSync(join(dir, "config.toml"), 'model_provider = "profile-local"\n');
  writeFileSync(join(codexHome, "auth.json"), '{"tokens":{"access_token":"new-host-token"}}\n');
  let harness2 = { kind: "codex" };
  applyHarnessProfileEnvironment(harness2, profileId, "rev-2");
  assert.equal(readFileSync(join(dir, "config.toml"), "utf8"), 'model_provider = "profile-local"\n');
  assert.match(readFileSync(join(dir, "auth.json"), "utf8"), /host-token/);

  // Missing auth.json is filled from the Host even when config.toml exists.
  writeFileSync(
    join(home, ".codex", "auth.json"),
    '{"tokens":{"access_token":"fresh-host-token"}}\n',
  );
  const freshId = "codex-profile-auth-only";
  const freshDir = expectedProfileDir(home, freshId);
  mkdirSync(freshDir, { recursive: true });
  writeFileSync(join(freshDir, "config.toml"), 'model_provider = "keep-me"\n');
  let harness3 = { kind: "codex" };
  applyHarnessProfileEnvironment(harness3, freshId, null);
  assert.equal(readFileSync(join(freshDir, "config.toml"), "utf8"), 'model_provider = "keep-me"\n');
  assert.match(readFileSync(join(freshDir, "auth.json"), "utf8"), /fresh-host-token/);

  // An explicit CODEX_HOME wins and does not receive seeded files.
  const explicitDir = join(home, "custom-codex");
  let harness4 = { kind: "codex", env: { CODEX_HOME: explicitDir } };
  const explicitProfileDir = applyHarnessProfileEnvironment(harness4, "codex-explicit", null);
  assert.equal(explicitProfileDir, expectedProfileDir(home, "codex-explicit"));
  assert.equal(harness4.env.CODEX_HOME, explicitDir);
  assert.equal(existsSync(join(explicitProfileDir, "auth.json")), false);
  assert.equal(existsSync(join(explicitProfileDir, "config.toml")), false);
});

test("DSH Profile seeding copies credentials and replaces an untouched default patch", (t) => {
  const home = withIsolatedHome(t);
  const dshHome = join(home, ".dsh");
  mkdirSync(join(dshHome, "profiles", "acp"), { recursive: true });
  writeFileSync(
    join(dshHome, ".credentials.yaml"),
    "version: 1\nrecords:\n  llm-pi-ai/custom:\n    kind: api-key\n    payload:\n      apiKey: host-secret\n",
  );
  const hostPatch = "- name: llm-pi-ai\n  config:\n    providers:\n      - id: custom\n";
  writeFileSync(join(dshHome, "profiles", "acp", "cordis.patch.yml"), hostPatch);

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
  const dir = applyHarnessProfileEnvironment(harness, profileId, "rev-1");
  assert.equal(dir, profileDir);
  assert.equal(harness.env.DSH_HOME, dir);
  assert.equal(
    readFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    hostPatch,
  );
  assert.match(readFileSync(join(dir, ".credentials.yaml"), "utf8"), /host-secret/);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(dir, ".credentials.yaml")).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "profiles", "acp", "cordis.patch.yml")).mode & 0o777, 0o600);
  }

  // A customized Profile patch is never overwritten.
  const customPatch = "- name: llm-pi-ai\n  config:\n    providers:\n      - id: profile-custom\n";
  writeFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), customPatch);
  writeFileSync(join(dshHome, "profiles", "acp", "cordis.patch.yml"), "- name: changed-host\n");
  const harness2 = { kind: "dsh" };
  applyHarnessProfileEnvironment(harness2, profileId, "rev-2");
  assert.equal(
    readFileSync(join(dir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    customPatch,
  );

  // Seeding is idempotent on already-seeded directories.
  const before = readFileSync(join(dir, ".credentials.yaml"), "utf8");
  seedHarnessProfileEnvironment({ kind: "dsh" }, dir);
  assert.equal(readFileSync(join(dir, ".credentials.yaml"), "utf8"), before);

  // An explicit API key injected for this session wins over the Host
  // credentials file: copy the provider patch but not .credentials.yaml.
  const apiKeyHarness = { kind: "dsh", env: { DEEPSEEK_API_KEY: "sk-acp-remote" } };
  const apiKeyDir = applyHarnessProfileEnvironment(apiKeyHarness, "dsh-profile-api-key", null);
  assert.equal(apiKeyHarness.env.DSH_HOME, apiKeyDir);
  assert.match(
    readFileSync(join(apiKeyDir, "profiles", "acp", "cordis.patch.yml"), "utf8"),
    /changed-host/,
  );
  assert.equal(existsSync(join(apiKeyDir, ".credentials.yaml")), false);
});

test("Profile seeding handles unreadable or missing Host configuration gracefully", (t) => {
  const home = withIsolatedHome(t);
  const harness = { kind: "codex" };
  const dir = applyHarnessProfileEnvironment(harness, "codex-empty-host", null);
  assert.equal(harness.env.CODEX_HOME, dir);
  assert.equal(existsSync(join(dir, "auth.json")), false);
  // DSH with no Host config still gets its profile directory and DSH_HOME.
  const dshHarness = { kind: "dsh" };
  const dshDir = applyHarnessProfileEnvironment(dshHarness, "dsh-empty-host", null);
  assert.equal(dshHarness.env.DSH_HOME, dshDir);
  assert.equal(existsSync(join(dshDir, "profiles", "acp")), true);
  // Non-isolated kinds only get ACP_REMOTE_PROFILE_DIR (no CODEX_HOME/DSH_HOME).
  const other = { kind: "claude" };
  const otherDir = applyHarnessProfileEnvironment(other, "claude-profile", null);
  assert.equal(other.env.ACP_REMOTE_PROFILE_DIR, otherDir);
  assert.equal(other.env.CODEX_HOME, undefined);
  assert.equal(other.env.DSH_HOME, undefined);
  assert.equal(existsSync(join(home, ".dsh", "profiles", "acp", "cordis.patch.yml")), false);
});

test("Codex Profile seeding prefers the newest isolated Profile login over a stale Host auth.json", (t) => {
  const home = withIsolatedHome(t);
  const hostCodex = join(home, ".codex");
  mkdirSync(hostCodex, { recursive: true });
  writeFileSync(join(hostCodex, "config.toml"), 'model = "stale-host"\n');
  writeFileSync(
    join(hostCodex, "auth.json"),
    '{"tokens":{"refresh_token":"revoked-host-token"}}\n',
  );

  // Simulate a Profile where the user completed guided sign-in (the newer
  // credentials live only in that isolated CODEX_HOME).
  const loginProfileDir = expectedProfileDir(home, "codex-login-profile");
  mkdirSync(loginProfileDir, { recursive: true });
  writeFileSync(join(loginProfileDir, "config.toml"), 'model = "fresh-profile"\n');
  writeFileSync(
    join(loginProfileDir, "auth.json"),
    '{"tokens":{"refresh_token":"fresh-profile-token"}}\n',
  );
  const hostTime = new Date(Date.now() - 60_000);
  const profileTime = new Date(Date.now() - 10_000);
  utimesSync(join(hostCodex, "config.toml"), hostTime, hostTime);
  utimesSync(join(hostCodex, "auth.json"), hostTime, hostTime);
  utimesSync(join(loginProfileDir, "config.toml"), profileTime, profileTime);
  utimesSync(join(loginProfileDir, "auth.json"), profileTime, profileTime);

  const routeHarness = { kind: "codex" };
  const routeDir = applyHarnessProfileEnvironment(routeHarness, "codex-route-profile", "rev-1");
  assert.equal(routeHarness.env.CODEX_HOME, routeDir);
  assert.match(readFileSync(join(routeDir, "config.toml"), "utf8"), /fresh-profile/);
  assert.match(readFileSync(join(routeDir, "auth.json"), "utf8"), /fresh-profile-token/);

  // A newer Host login still wins over an older isolated Profile copy.
  writeFileSync(join(hostCodex, "auth.json"), '{"tokens":{"refresh_token":"newer-host-token"}}\n');
  const hostNewer = new Date(Date.now() + 10_000);
  utimesSync(join(hostCodex, "auth.json"), hostNewer, hostNewer);
  const hostWinsHarness = { kind: "codex" };
  const hostWinsDir = applyHarnessProfileEnvironment(hostWinsHarness, "codex-host-newer", null);
  assert.match(readFileSync(join(hostWinsDir, "auth.json"), "utf8"), /newer-host-token/);
});
