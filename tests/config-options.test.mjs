// Shared ACP config-option helpers: reasoning detection, per-model modality
// metadata, effective prompt capabilities, catalog shape comparison, and
// Harness Profile selections.

import test from "node:test";
import assert from "node:assert/strict";
import {
  configOptionsShape,
  effectivePromptCapabilities,
  extractOptionCapabilityMetadata,
  extractRecommendedValue,
  modelAndReasoningDefaults,
  modelConfigOption,
  reasoningConfigOption,
} from "../electron/lib/config-options.mjs";
import { profileFromConfigOptions } from "../electron/lib/harness-profiles.mjs";

const FULL_CAPS = {
  attachments: true,
  image: true,
  audio: true,
  embeddedContext: true,
};

function modelOption(choices, currentValue) {
  return {
    id: "model",
    name: "Model",
    type: "select",
    category: "model",
    currentValue,
    choices,
  };
}

test("config option helpers recognize expanded model and reasoning option shapes", () => {
  assert.equal(
    modelConfigOption([{ id: "primary-model", name: "Primary", category: "model" }])?.id,
    "primary-model",
  );
  assert.equal(
    modelConfigOption([{ id: "provider_route", name: "模型" }])?.id,
    "provider_route",
  );
  assert.equal(reasoningConfigOption([{ id: "thinking_level", name: "Thinking" }])?.id, "thinking_level");
  assert.equal(reasoningConfigOption([{ id: "x", name: "推理强度" }])?.id, "x");
  assert.equal(
    reasoningConfigOption([{ id: "reasoning", category: "thought_level", name: "Reasoning" }])?.id,
    "reasoning",
  );
  assert.equal(
    reasoningConfigOption([{ id: "reasoning_summary", name: "Reasoning summary" }]),
    null,
    "an unrelated reasoning-summary option is not treated as effort",
  );
  const defaults = modelAndReasoningDefaults([
    { id: "thinking_level", name: "Thinking", currentValue: "high" },
    { id: "model", name: "Model", category: "model", currentValue: "pro" },
  ]);
  assert.deepEqual(defaults, [
    { id: "model", currentValue: "pro" },
    { id: "thinking_level", currentValue: "high" },
  ]);
});

test("per-model capability metadata is extracted from direct fields and namespaced _meta", () => {
  assert.deepEqual(
    extractOptionCapabilityMetadata({
      _meta: { inputModalities: ["TEXT", "image", "image", ""] },
    }),
    { inputModalities: ["text", "image"] },
  );
  assert.deepEqual(
    extractOptionCapabilityMetadata({
      _meta: {
        "acp-remote": {
          inputModalities: ["text", "audio"],
          promptCapabilities: { image: false, embeddedContext: true },
        },
      },
    }),
    {
      inputModalities: ["text", "audio"],
      promptCapabilities: { image: false, embeddedContext: true },
    },
  );
  assert.deepEqual(
    extractOptionCapabilityMetadata({
      _meta: { "acp-remote.promptCapabilities": { audio: false, pdf: false } },
    }),
    { promptCapabilities: { embeddedContext: false, audio: false } },
  );
  assert.equal(extractOptionCapabilityMetadata({ _meta: { inputModalities: "image" } }), null);
  assert.equal(extractOptionCapabilityMetadata({ description: "plain" }), null);
  assert.equal(
    extractRecommendedValue({
      _meta: { jetbrains: { air: { recommendedValue: "mock-model-pro" } } },
    }),
    "mock-model-pro",
  );
  assert.equal(extractRecommendedValue({ _meta: { recommendedValue: "line\nbreak" } }), null);
});

test("effective prompt capabilities narrow base capabilities by the selected model", () => {
  const configOptions = [
    modelOption(
      [
        {
          value: "text-only",
          name: "Text Only",
          inputModalities: ["text"],
        },
        {
          value: "vision",
          name: "Vision",
          inputModalities: ["text", "image"],
          promptCapabilities: { audio: true },
        },
        {
          value: "no-image",
          name: "No Image",
          inputModalities: ["text", "image"],
          promptCapabilities: { image: false },
        },
      ],
      "text-only",
    ),
  ];
  assert.deepEqual(effectivePromptCapabilities(FULL_CAPS, configOptions), {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: true,
  });
  configOptions[0].currentValue = "vision";
  assert.deepEqual(effectivePromptCapabilities(FULL_CAPS, configOptions), {
    attachments: true,
    image: true,
    audio: true,
    embeddedContext: true,
  });
  configOptions[0].currentValue = "no-image";
  assert.deepEqual(effectivePromptCapabilities(FULL_CAPS, configOptions), {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: true,
  });
  // No per-model metadata: keep the session/Host capabilities unchanged.
  assert.deepEqual(
    effectivePromptCapabilities(FULL_CAPS, [modelOption([{ value: "x", name: "X" }], "x")]),
    FULL_CAPS,
  );
  // Option-level metadata applies when the selected choice has none.
  const optionLevel = [
    {
      ...modelOption([{ value: "x", name: "X" }], "x"),
      inputModalities: ["text"],
      promptCapabilities: { embeddedContext: false },
    },
  ];
  assert.deepEqual(effectivePromptCapabilities(FULL_CAPS, optionLevel), {
    attachments: true,
    image: false,
    audio: false,
    embeddedContext: false,
  });
  // Base capabilities are an upper bound: model metadata cannot enable a
  // capability the Harness did not advertise.
  assert.deepEqual(
    effectivePromptCapabilities(
      { attachments: true, image: false, audio: false, embeddedContext: false },
      configOptions,
    ),
    { attachments: true, image: false, audio: false, embeddedContext: false },
  );
});

test("catalog shape includes capability metadata but ignores current selections", () => {
  const base = [
    modelOption(
      [
        { value: "a", name: "A", inputModalities: ["text"] },
        { value: "b", name: "B" },
      ],
      "a",
    ),
    { id: "reasoning_effort", name: "Reasoning effort", currentValue: "medium", choices: [] },
  ];
  const selectionChanged = JSON.parse(JSON.stringify(base));
  selectionChanged[0].currentValue = "b";
  selectionChanged[1].currentValue = "high";
  assert.equal(configOptionsShape(selectionChanged), configOptionsShape(base));

  const metadataChanged = JSON.parse(JSON.stringify(base));
  metadataChanged[0].choices[0].inputModalities = ["text", "image"];
  assert.notEqual(configOptionsShape(metadataChanged), configOptionsShape(base));
});

test("Harness Profiles preserve model and id-matched reasoning selections", () => {
  const profile = profileFromConfigOptions({
    hostId: "localhost",
    pluginId: "official.harness-test",
    harnessId: "test",
    configOptions: [
      {
        id: "route",
        name: "Model",
        category: "model",
        currentValue: "provider:model-pro",
        choices: [{ value: "provider:model-pro", name: "Model Pro" }],
      },
      {
        id: "thinking_level",
        name: "Thinking",
        currentValue: "high",
        choices: [{ value: "high", name: "High" }],
      },
      {
        id: "permission_mode",
        name: "Permission",
        category: "permission_mode",
        currentValue: "default",
        choices: [{ value: "default", name: "Default" }],
      },
    ],
  });
  assert.ok(profile);
  assert.equal(profile.provider, "provider");
  assert.equal(profile.model, "model-pro");
  assert.deepEqual(profile.selections, [
    { id: "route", currentValue: "provider:model-pro" },
    { id: "thinking_level", currentValue: "high" },
  ]);
});
