import test from "node:test";
import assert from "node:assert/strict";
import {
  configureDraftPersistence,
  draftStorageKey,
  hydrateDrafts,
  loadDraft,
  removeDraft,
  saveDraft,
} from "../src/lib/drafts.ts";

function makeStorage(backing = new Map()) {
  return {
    getItem(key) {
      return backing.has(key) ? backing.get(key) : null;
    },
    setItem(key, value) {
      backing.set(key, String(value));
    },
    removeItem(key) {
      backing.delete(key);
    },
    backing,
  };
}

test("drafts: persists independent drafts per conversation and scope", () => {
  const backing = new Map();
  const storage = makeStorage(backing);
  saveDraft("conv-a", "first draft", false, storage);
  saveDraft("conv-b", "second draft", false, storage);
  saveDraft("conv-a", "shared draft", true, storage);

  assert.equal(loadDraft("conv-a", false, storage), "first draft");
  assert.equal(loadDraft("conv-b", false, storage), "second draft");
  assert.equal(loadDraft("conv-a", true, storage), "shared draft");
  assert.equal(draftStorageKey("conv-a"), "local:conv-a");
  assert.equal(draftStorageKey("conv-a", true), "shared:conv-a");
});

test("drafts: survive a restart and clear only the affected conversation", () => {
  const backing = new Map();
  saveDraft("conv-a", "unsent text", false, makeStorage(backing));
  saveDraft("conv-b", "other text", false, makeStorage(backing));

  // A new process creates a fresh storage wrapper over the same persisted data.
  const restarted = makeStorage(backing);
  assert.equal(loadDraft("conv-a", false, restarted), "unsent text");
  assert.equal(loadDraft("conv-b", false, restarted), "other text");

  saveDraft("conv-a", "", false, restarted);
  assert.equal(loadDraft("conv-a", false, restarted), "");
  assert.equal(loadDraft("conv-b", false, restarted), "other text");

  removeDraft("conv-b", false, restarted);
  assert.equal(loadDraft("conv-b", false, restarted), "");
  assert.equal(backing.size, 0, "clearing the last draft drops the storage key");
});

test("drafts: tolerate malformed or unavailable storage and keep whitespace", () => {
  const malformed = makeStorage(new Map([["acp-remote-drafts", "{not json"]]));
  assert.equal(loadDraft("conv-a", false, malformed), "");
  saveDraft("conv-a", "  line one\nline two  ", false, malformed);
  assert.equal(loadDraft("conv-a", false, malformed), "  line one\nline two  ");

  const broken = {
    getItem() {
      throw new Error("storage disabled");
    },
    setItem() {
      throw new Error("storage full");
    },
    removeItem() {
      throw new Error("storage disabled");
    },
  };
  assert.equal(loadDraft("conv-a", false, broken), "");
  assert.doesNotThrow(() => saveDraft("conv-a", "draft", false, broken));
  assert.doesNotThrow(() => removeDraft("conv-a", false, broken));
});

test("drafts: hydrate from the main process and forward later changes", () => {
  const changes = [];
  hydrateDrafts({
    "local:conv-a": "restored draft",
    "shared:conv-b": "restored shared draft",
  });
  configureDraftPersistence((conversationId, shared, value) => {
    changes.push([conversationId, shared, value]);
  });

  assert.equal(loadDraft("conv-a"), "restored draft");
  assert.equal(loadDraft("conv-b", true), "restored shared draft");
  assert.equal(loadDraft("conv-missing"), "");

  saveDraft("conv-a", "edited draft");
  assert.equal(loadDraft("conv-a"), "edited draft");
  assert.deepEqual(changes.at(-1), ["conv-a", false, "edited draft"]);

  saveDraft("conv-a", "");
  assert.equal(loadDraft("conv-a"), "");
  assert.deepEqual(changes.at(-1), ["conv-a", false, ""]);

  // A fresh snapshot from main is authoritative (including deletions).
  hydrateDrafts({ "shared:conv-b": "restored shared draft" });
  assert.equal(loadDraft("conv-b", true), "restored shared draft");
  assert.equal(loadDraft("conv-a"), "");
  configureDraftPersistence(null);
});
