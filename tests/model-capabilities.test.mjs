// Per-model multimodal metadata end-to-end:
// - Host config-option normalization keeps per-model modality metadata;
// - draft probes expose effective prompt capabilities for the selected model;
// - changing models updates reasoning choices, defaults and prompt capabilities;
// - Controller and Host both reject attachments unsupported by the selected model;
// - refreshing the catalog picks up metadata changes and triggers a reconnect.

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  buildPromptBlocks,
  effectivePromptCapabilities as hostEffectivePromptCapabilities,
  normalizeConfigOptions,
} from "../host/host.mjs";

const PNG_ATTACHMENT = {
  name: "pixel.png",
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};

async function localController(t) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-model-caps-home-"));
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
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "model-capabilities" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-model-caps-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  return { home, stateDir, controller };
}

function waitFor(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (predicate()) {
          resolve();
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error("Timed out waiting for condition"));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

function optionById(configOptions, id) {
  return configOptions.find((option) => option.id === id);
}

test("Host config-option normalization preserves model metadata and gates prompts per model", () => {
  const normalized = normalizeConfigOptions([
    {
      id: "model",
      name: "Model",
      type: "select",
      category: "model",
      description: "Models for this session",
      currentValue: "text-only",
      _meta: { recommendedValue: "vision" },
      options: [
        {
          value: "text-only",
          name: "Text Only",
          description: "No images",
          _meta: { inputModalities: ["text"] },
        },
        {
          value: "vision",
          name: "Vision",
          _meta: {
            "acp-remote": {
              inputModalities: ["text", "image"],
              promptCapabilities: { audio: false },
            },
          },
        },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning effort",
      category: "thought_level",
      type: "select",
      currentValue: "medium",
      options: [{ value: "medium", name: "Medium" }],
    },
  ]);
  assert.equal(normalized[0].description, "Models for this session");
  assert.equal(normalized[0].recommendedValue, "vision");
  assert.deepEqual(normalized[0].choices[0].inputModalities, ["text"]);
  assert.deepEqual(normalized[0].choices[1].inputModalities, ["text", "image"]);
  assert.deepEqual(normalized[0].choices[1].promptCapabilities, { audio: false });

  const sessionCaps = { attachments: true, image: true, audio: true, embeddedContext: true };
  assert.deepEqual(hostEffectivePromptCapabilities(sessionCaps, normalized), {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: true,
  });
  const textOnly = hostEffectivePromptCapabilities(sessionCaps, normalized);
  assert.throws(
    () =>
      buildPromptBlocks(
        { text: "see image", attachments: [PNG_ATTACHMENT] },
        textOnly,
      ),
    /图片|image/i,
  );
  normalized[0].currentValue = "vision";
  const vision = hostEffectivePromptCapabilities(sessionCaps, normalized);
  assert.equal(vision.image, true);
  assert.equal(vision.audio, false);
  const blocks = buildPromptBlocks(
    { text: "see image", attachments: [PNG_ATTACHMENT] },
    vision,
  );
  assert.equal(blocks[1].type, "image");
});

test("draft probes sync model reasoning choices, defaults and effective prompt capabilities", {
  timeout: 120000,
}, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const target = {
    profileId: "localhost",
    harnessId: "mock",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  };

  const initial = await controller.configureNewConversation(target);
  assert.ok(initial.ok, initial.error);
  assert.deepEqual(initial.promptCapabilities, {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: true,
  });
  const initialModel = optionById(initial.configOptions, "model");
  assert.equal(initialModel.description, "Model used for this session");
  assert.deepEqual(initialModel.choices[0].inputModalities, ["text"]);
  assert.deepEqual(initialModel.choices[1].inputModalities, ["text", "image", "audio"]);
  const initialReasoning = optionById(initial.configOptions, "reasoning_effort");
  assert.deepEqual(initialReasoning.choices.map((choice) => choice.value), [
    "low",
    "medium",
    "high",
  ]);

  const switched = await controller.configureNewConversation(target, [], {
    id: "model",
    currentValue: "mock-model-pro",
  });
  assert.ok(switched.ok, switched.error);
  assert.deepEqual(switched.promptCapabilities, {
    attachments: true,
    image: true,
    audio: true,
    embeddedContext: true,
  });
  const proReasoning = optionById(switched.configOptions, "reasoning_effort");
  assert.deepEqual(proReasoning.choices.map((choice) => choice.value), ["low", "high", "max"]);
  assert.equal(proReasoning.currentValue, "high");
  assert.deepEqual(
    controller.state.newConversationDefaults[JSON.stringify(["localhost", "mock"])],
    [
      { id: "model", currentValue: "mock-model-pro" },
      { id: "reasoning_effort", currentValue: "high" },
    ],
  );

  // A new probe restores the saved model + reasoning pair (including the
  // model-dependent effort catalog).
  const restored = await controller.configureNewConversation(target);
  assert.ok(restored.ok, restored.error);
  assert.equal(optionById(restored.configOptions, "model").currentValue, "mock-model-pro");
  assert.equal(optionById(restored.configOptions, "reasoning_effort").currentValue, "high");
  assert.deepEqual(restored.promptCapabilities, switched.promptCapabilities);
});

test("model switches update effective capabilities and reject unsupported attachments", {
  timeout: 120000,
}, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const rt = controller.connectionFor("localhost");

  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
    initialOptions: [
      { id: "model", currentValue: "mock-model-pro" },
      { id: "reasoning_effort", currentValue: "max" },
    ],
  });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(optionById(conv.configOptions, "model").currentValue, "mock-model-pro");
  assert.equal(optionById(conv.configOptions, "reasoning_effort").currentValue, "max");
  assert.deepEqual(controller.runtime.get(created.id).promptCapabilities, {
    attachments: true,
    image: true,
    audio: true,
    embeddedContext: true,
  });

  const sentImage = await controller.sendPrompt(created.id, "see image", [PNG_ATTACHMENT]);
  assert.ok(sentImage.ok, sentImage.error);
  await waitFor(() => conv.status === "idle");

  const switched = await controller.setOption(created.id, "model", "mock-model");
  assert.ok(switched.ok, switched.error);
  const baseModel = optionById(conv.configOptions, "model");
  assert.equal(baseModel.currentValue, "mock-model");
  const baseReasoning = optionById(conv.configOptions, "reasoning_effort");
  assert.deepEqual(baseReasoning.choices.map((choice) => choice.value), [
    "low",
    "medium",
    "high",
  ]);
  assert.equal(baseReasoning.currentValue, "medium", "unsupported effort falls back to the model default");
  assert.deepEqual(controller.runtime.get(created.id).promptCapabilities, {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: true,
  });

  const rejected = await controller.sendPrompt(created.id, "text only", [PNG_ATTACHMENT]);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error || "", /图片|image/i);

  const hostSessionId = controller.runtime.get(created.id).hostSessionId;
  await assert.rejects(
    rt.agent.request(
      "session.prompt",
      {
        sessionId: hostSessionId,
        turnId: randomUUID(),
        text: "direct image",
        attachments: [PNG_ATTACHMENT],
      },
      15000,
    ),
    /图片|image/i,
  );
});

test("refreshConversationOptions picks up model metadata changes and reconnects once", {
  timeout: 120000,
}, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const rt = controller.connectionFor("localhost");
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const nativeSessionId = conv.nativeSessionId;
  const liveSessionId = controller.runtime.get(created.id).hostSessionId;
  assert.ok(nativeSessionId);
  assert.equal(controller.runtime.get(created.id).promptCapabilities.image, false);

  const originalRequest = rt.agent.request.bind(rt.agent);
  const calls = [];
  let exposeImage = true;
  rt.agent.request = async (method, params, ...rest) => {
    calls.push([method, params]);
    const result = await originalRequest(method, params, ...rest);
    if (exposeImage && method === "session.create" && result?.configOptions) {
      for (const option of result.configOptions) {
        if (option.id !== "model") continue;
        for (const choice of option.choices || []) {
          if (choice.value === "mock-model") choice.inputModalities = ["text", "image"];
        }
      }
    }
    return result;
  };

  const refreshed = await controller.refreshConversationOptions(created.id);
  assert.ok(refreshed.ok, refreshed.error);
  assert.equal(controller.runtime.get(created.id).promptCapabilities.image, true);
  assert.deepEqual(
    optionById(conv.configOptions, "model").choices[0].inputModalities,
    ["text", "image"],
  );
  assert.ok(
    calls.some(
      ([method, params]) => method === "session.close" && params.sessionId === liveSessionId,
    ),
  );
  assert.ok(
    calls.some(([method, params]) => method === "session.create" && params.resumeNativeId === nativeSessionId),
  );

  // The next probe sees the same catalog and effective capabilities: keep the
  // live session (no reconnect).
  calls.length = 0;
  const nextLiveSessionId = controller.runtime.get(created.id).hostSessionId;
  assert.notEqual(nextLiveSessionId, liveSessionId);
  const unchanged = await controller.refreshConversationOptions(created.id);
  assert.ok(unchanged.ok, unchanged.error);
  assert.equal(
    calls.some(
      ([method, params]) => method === "session.close" && params.sessionId === nextLiveSessionId,
    ),
    false,
  );
  assert.equal(
    calls.some(([method, params]) => method === "session.create" && params.resumeNativeId === nativeSessionId),
    false,
  );
});

test("config_option_update refreshes effective model attachment capabilities", {
  timeout: 120000,
}, async (t) => {
  const { home, controller } = await localController(t);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: home,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(controller.runtime.get(created.id).promptCapabilities.image, false);

  const nextOptions = JSON.parse(JSON.stringify(conv.configOptions));
  const model = optionById(nextOptions, "model");
  for (const choice of model.choices) {
    if (choice.value === "mock-model") choice.inputModalities = ["text", "image"];
  }
  controller.applyUpdate(conv, null, {
    sessionUpdate: "config_option_update",
    configOptions: nextOptions,
  });
  assert.equal(controller.runtime.get(created.id).promptCapabilities.image, true);
  assert.deepEqual(
    optionById(conv.configOptions, "model").choices.find((choice) => choice.value === "mock-model")
      .inputModalities,
    ["text", "image"],
  );
});
