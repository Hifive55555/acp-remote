import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setLocale } from "../src/lib/i18n.ts";
import {
  connectionDisplayName,
  isDefaultLocalProfileName,
  profileDisplayName,
} from "../src/lib/profiles.ts";
import { Controller } from "../electron/lib/controller.mjs";

test("profiles: localhost display name follows the interface language", () => {
  setLocale("zh-CN");
  assert.equal(isDefaultLocalProfileName("本机 (localhost)"), true);
  assert.equal(isDefaultLocalProfileName("Local (localhost)"), true);
  assert.equal(isDefaultLocalProfileName("localhost"), true);
  assert.equal(isDefaultLocalProfileName("My Workstation"), false);
  assert.equal(
    profileDisplayName({ id: "localhost", mode: "local", name: "Local (localhost)" }),
    "本机 (localhost)",
  );

  setLocale("en");
  assert.equal(
    profileDisplayName({ id: "localhost", mode: "local", name: "本机 (localhost)" }),
    "Local (localhost)",
  );
  assert.equal(
    profileDisplayName({ id: "localhost", mode: "local", name: "My Workstation" }),
    "My Workstation",
  );
  assert.equal(
    profileDisplayName({ id: "p1", mode: "manual", name: "Prod", alias: "", host: "host" }),
    "Prod",
  );
  assert.equal(
    connectionDisplayName({ profileId: "localhost", local: true, label: "本机 (localhost)" }),
    "Local (localhost)",
  );
  assert.equal(
    connectionDisplayName({ profileId: "localhost", local: true, label: "Custom Local" }),
    "Custom Local",
  );
  assert.equal(
    connectionDisplayName(
      { profileId: "p1", local: false, label: "prod@host" },
      { id: "p1", mode: "manual", name: "Prod", alias: "", host: "host" },
    ),
    "Prod",
  );
  setLocale("zh-CN");
});

test("controller: localhost profile name tracks locale changes and preserves custom names", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-profile-locale-"));
  const statePath = join(stateDir, "state.json");
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 3,
      profiles: [
        {
          id: "localhost",
          name: "本机 (localhost)",
          mode: "local",
          alias: "",
          host: "",
          user: "",
          identityFile: "",
        },
      ],
      activeProfileId: "localhost",
      connectedProfileIds: [],
      conversations: [],
      tags: [],
    }),
  );
  const controller = new Controller({
    statePath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    locale: "zh-CN",
  });
  controller.load();
  t.after(() => controller.dispose());

  assert.equal(controller.getSnapshot().profiles[0].name, "本机 (localhost)");
  assert.equal(controller.getSnapshot().connection.label, "本机 (localhost)");
  assert.equal((await controller.setLocale("en")).ok, true);
  assert.equal(controller.getSnapshot().profiles[0].name, "Local (localhost)");
  assert.equal(controller.getSnapshot().connection.label, "Local (localhost)");
  await controller.setLocale("zh-CN");
  assert.equal(controller.getSnapshot().profiles[0].name, "本机 (localhost)");

  const customDir = mkdtempSync(join(tmpdir(), "acp-remote-profile-custom-"));
  const customPath = join(customDir, "state.json");
  writeFileSync(
    customPath,
    JSON.stringify({
      version: 3,
      profiles: [
        {
          id: "localhost",
          name: "My Workstation",
          mode: "local",
          alias: "",
          host: "",
          user: "",
          identityFile: "",
        },
      ],
      activeProfileId: "localhost",
      connectedProfileIds: [],
      conversations: [],
      tags: [],
    }),
  );
  const custom = new Controller({
    statePath: customPath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    locale: "zh-CN",
  });
  custom.load();
  t.after(() => custom.dispose());
  assert.equal(custom.getSnapshot().profiles[0].name, "My Workstation");
  await custom.setLocale("en");
  assert.equal(custom.getSnapshot().profiles[0].name, "My Workstation");
  assert.equal(custom.getSnapshot().connection.label, "My Workstation");
});
