import test from "node:test";
import assert from "node:assert/strict";
import { translate } from "../src/lib/i18n.ts";
import { translate as translateBackend } from "../electron/lib/i18n.mjs";
import {
  firstMissingRequiredPluginPanelField,
  initialPluginPanelValues,
  isPluginFormFieldVisible,
  normalizePluginPanelFields,
  pluginEnvironmentFieldError,
  validatePluginPanelFields,
  visiblePluginPanelFields,
} from "../src/lib/plugin-panel.ts";

test("visibleWhen fields are normalized and hidden fields skip validation and submission", () => {
  const fields = normalizePluginPanelFields([
    {
      name: "scheduleType",
      label: "计划类型",
      type: "select",
      value: "once",
      required: true,
      options: [
        { value: "once", label: "一次" },
        { value: "cron", label: "重复" },
      ],
    },
    {
      name: "onceAt",
      label: "一次性运行时间",
      type: "text",
      value: "2026-12-31 09:00",
      required: true,
      visibleWhen: { field: "scheduleType", equals: "once" },
    },
    {
      name: "cron",
      label: "Cron 表达式",
      type: "text",
      value: "",
      required: true,
      visibleWhen: { field: "scheduleType", equals: "cron" },
    },
    {
      name: "extra",
      label: "额外选项",
      type: "text",
      required: true,
      visibleWhen: { field: "scheduleType", in: ["cron", "custom"] },
    },
    { name: "ignored", label: "忽略", visibleWhen: { field: "scheduleType" } },
  ]);
  assert.deepEqual(fields[1].visibleWhen, { field: "scheduleType", equals: "once" });
  assert.deepEqual(fields[2].visibleWhen, { field: "scheduleType", equals: "cron" });
  assert.deepEqual(fields[3].visibleWhen, { field: "scheduleType", in: ["cron", "custom"] });
  assert.equal(fields[4].visibleWhen, undefined, "conditions without an operator are ignored");

  const values = initialPluginPanelValues(fields);
  assert.equal(isPluginFormFieldVisible(fields[1], values), true);
  assert.equal(isPluginFormFieldVisible(fields[2], values), false);
  assert.deepEqual(
    visiblePluginPanelFields(fields, values).map((field) => field.name),
    ["scheduleType", "onceAt", "ignored"],
  );
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, { ...values, onceAt: "" }),
    "onceAt",
  );
  assert.equal(firstMissingRequiredPluginPanelField(fields, values), null);

  const zh = (key, vars) => translate("zh-CN", key, vars);
  let errors = validatePluginPanelFields(fields, { ...values, onceAt: "" }, zh);
  assert.deepEqual(errors, { onceAt: "请填写 一次性运行时间" });
  errors = validatePluginPanelFields(fields, { ...values, scheduleType: "cron", cron: "" }, zh);
  assert.deepEqual(errors, {
    cron: "请填写 Cron 表达式",
    extra: "请填写 额外选项",
  });
  assert.deepEqual(
    visiblePluginPanelFields(fields, { ...values, scheduleType: "cron" }).map((field) => field.name),
    ["scheduleType", "cron", "extra", "ignored"],
  );
});

test("required select fields use a localized field-specific message and env errors match the backend", () => {
  const fields = normalizePluginPanelFields([
    {
      name: "conversationId",
      label: "目标/模板会话",
      type: "select",
      required: true,
      options: [{ value: "", label: "请选择会话" }],
    },
    { name: "env", label: "环境变量", type: "textarea" },
  ]);
  const zh = (key, vars) => translate("zh-CN", key, vars);
  const en = (key, vars) => translate("en", key, vars);
  assert.deepEqual(validatePluginPanelFields(fields, { conversationId: "", env: "" }, zh), {
    conversationId: "请选择 目标/模板会话",
  });
  assert.deepEqual(validatePluginPanelFields(fields, { conversationId: "conv-1", env: "" }, en), {});
  assert.equal(
    pluginEnvironmentFieldError("OK=1\nBADLINE", zh),
    "环境变量行无效（第 2 行）：应使用 KEY=value 或 # 注释",
    "line numbering matches the backend validation",
  );
  const envErrors = validatePluginPanelFields(
    fields,
    { conversationId: "conv-1", env: "# comment\nBADLINE" },
    zh,
  );
  assert.deepEqual(envErrors, {
    env: translateBackend("zh-CN", "Invalid environment line {line}: expected KEY=value or a comment", {
      line: 2,
    }),
  });
});
