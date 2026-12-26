import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DraftStore, draftKey, readDrafts } from "../electron/lib/drafts.mjs";
import { validateDraftPayload } from "../electron/lib/ipc-input.mjs";

function makeFile(prefix = "acp-drafts-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return join(dir, "drafts.json");
}

test("drafts store: writes every change immediately and restores after a new instance", () => {
  const filePath = makeFile();
  const store = new DraftStore(filePath);
  store.set("conv-a", false, "first draft");
  store.set("conv-b", false, "second draft");
  store.set("conv-a", true, "shared draft");

  // File is already on disk before the process exits.
  const onDisk = JSON.parse(readFileSync(filePath, "utf8"));
  assert.deepEqual(onDisk.drafts, {
    "local:conv-a": "first draft",
    "local:conv-b": "second draft",
    "shared:conv-a": "shared draft",
  });

  const restarted = new DraftStore(filePath);
  assert.equal(draftKey("conv-a", true), "shared:conv-a");
  assert.equal(restarted.snapshot()["local:conv-a"], "first draft");
  assert.equal(restarted.snapshot()["local:conv-b"], "second draft");
  assert.equal(restarted.snapshot()["shared:conv-a"], "shared draft");

  restarted.set("conv-a", false, "");
  assert.equal(restarted.snapshot()["local:conv-a"], undefined);
  assert.equal(restarted.snapshot()["shared:conv-a"], "shared draft");
  assert.equal(new DraftStore(filePath).snapshot()["local:conv-b"], "second draft");
});

test("drafts store: tolerates missing, malformed, or legacy files", () => {
  const filePath = makeFile();
  assert.deepEqual(readDrafts(filePath), {});
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, "{not json");
  assert.deepEqual(readDrafts(filePath), {});
  writeFileSync(filePath, JSON.stringify({ "local:legacy": "text", empty: "" }));
  assert.deepEqual(readDrafts(filePath), { "local:legacy": "text" });
  writeFileSync(filePath, JSON.stringify({ version: 1, drafts: { bad: 42, ok: "kept" } }));
  assert.deepEqual(readDrafts(filePath), { ok: "kept" });
});

test("drafts store: IPC validator bounds and sanitizes draft payloads", () => {
  assert.deepEqual(
    validateDraftPayload({
      conversationId: "conv-a",
      shared: true,
      text: "line one\nline two",
    }),
    { conversationId: "conv-a", shared: true, text: "line one\nline two" },
  );
  assert.deepEqual(
    validateDraftPayload({ conversationId: "conv-a", text: "" }),
    { conversationId: "conv-a", shared: false, text: "" },
  );
  assert.throws(() => validateDraftPayload(null), /无效的参数/);
  assert.throws(() => validateDraftPayload({ conversationId: "", text: "x" }), /参数不能为空/);
  assert.throws(
    () => validateDraftPayload({ conversationId: "conv-a", text: "x".repeat(2_000_001) }),
    /参数过长/,
  );
  assert.throws(
    () => validateDraftPayload({ conversationId: "conv-a", text: "bad\u0000text" }),
    /无效字符/,
  );
});
