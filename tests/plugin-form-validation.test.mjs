import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { translate } from "../src/lib/i18n.ts";
import { translate as translateBackend } from "../electron/lib/i18n.mjs";
import zhBackend from "../electron/lib/i18n/zh-CN/index.mjs";
import {
  firstMissingRequiredPluginPanelField,
  initialPluginPanelValues,
  isPluginFormFieldVisible,
  normalizePluginPanelFields,
  pluginEnvironmentFieldError,
  validatePluginPanelFields,
  visiblePluginPanelFields,
} from "../src/lib/plugin-panel.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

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

test("harness and plugin zh-CN translations cover the new UI strings", () => {
  assert.equal(translateBackend("zh-CN", "Healthy"), "健康");
  assert.equal(translateBackend("zh-CN", "Degraded"), "降级");
  assert.equal(translateBackend("zh-CN", "Unavailable"), "不可用");
  assert.equal(translateBackend("zh-CN", "Checking"), "检查中");
  assert.equal(
    translateBackend(
      "zh-CN",
      "Use the template in the field as a starting point. One KEY=value per line; lines starting with # are ignored. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.",
    ),
    "可以以字段中的模板作为起点。每行一个 KEY=value；以 # 开头的行为注释。这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  );
  assert.equal(
    translateBackend(
      "zh-CN",
      "Use the template in the field as a starting point. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.",
    ),
    "可以以字段中的模板作为起点。这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  );
  assert.equal(translate("zh-CN", "Open conversations"), "打开会话列表");
  assert.equal(translate("zh-CN", "Saved"), "已保存");
  assert.equal(translate("zh-CN", "Please fill in {label}", { label: "任务名称" }), "请填写 任务名称");
  assert.equal(translate("zh-CN", "Please fill in {label}", { label: "API Key" }), "请填写 API Key");
  assert.equal(translate("zh-CN", "Please select {label}", { label: "目标会话" }), "请选择 目标会话");
  assert.equal(
    translateBackend("zh-CN", "Create a conversation and choose a model"),
    "新建会话并选择模型",
  );
  assert.equal(
    translateBackend(
      "zh-CN",
      "No API key in ACP Remote yet. You can reuse the Host's existing CLI login/config, or save an API key.",
    ),
    "ACP Remote 中还没有 API Key。你可以复用 Host 上已有的 CLI 登录/配置，或保存 API Key。",
  );
  assert.equal(
    translateBackend(
      "zh-CN",
      "Choose one authentication method. API keys are stored encrypted and injected only when this Harness starts, or reuse the Host CLI login/config.",
    ),
    "选择一种认证方式。API Key 会加密保存，并仅在此 Harness 启动时注入；也可以复用 Host 上已有的 CLI 登录/配置。",
  );
  assert.equal(
    translateBackend(
      "zh-CN",
      "The previous request cannot be continued automatically. Send a new message or start a new conversation.",
    ),
    "上次请求无法自动继续，请直接发送新消息或新建对话。",
  );
});

test("every static controller message key has a zh-CN translation", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../electron/lib/controller.mjs", import.meta.url)),
    "utf8",
  );
  const re = /\bt\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  const missing = [];
  let match;
  while ((match = re.exec(source))) {
    const [, quote, body] = match;
    if (body.includes("${")) continue;
    let key;
    try {
      key = quote === "`" ? body : eval(quote + body + quote);
    } catch {
      continue;
    }
    if (!(key in zhBackend)) missing.push(key);
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("plugin panel notifies sidebar views after failed settings and panel actions", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/components/PluginPanelView.tsx", import.meta.url)),
    "utf8",
  );
  for (const [start, end] of [
    ["const submitForm = useCallback", "const runPanelAction = useCallback"],
    ["const runPanelAction = useCallback", "const runListAction = useCallback"],
  ]) {
    const body = source.slice(source.indexOf(start), source.indexOf(end));
    const failureStart = body.indexOf("if (!result.ok) {");
    assert.ok(failureStart >= 0, `${start}: failure branch exists`);
    const failureBlock = body.slice(failureStart, body.indexOf("return", failureStart));
    assert.match(failureBlock, /announcePluginAction\(/, `${start}: announces failure`);
    assert.match(
      failureBlock,
      /onActionComplete\?\.\(\);/,
      `${start}: refreshes sidebar/plugin views even when the action fails`,
    );
  }
});

test("plugin panel actions show their success message after reloading the view", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/components/PluginPanelView.tsx", import.meta.url)),
    "utf8",
  );
  const submitBody = source.slice(
    source.indexOf("const submitForm = useCallback"),
    source.indexOf("const runPanelAction = useCallback"),
  );
  const actionBody = source.slice(
    source.indexOf("const runPanelAction = useCallback"),
    source.indexOf("const runListAction = useCallback"),
  );
  for (const [label, body] of [
    ["submitForm", submitBody],
    ["runPanelAction", actionBody],
  ]) {
    const loadIndex = body.indexOf("await load(actionInput)");
    const successIndex = body.indexOf("setSuccessMessage(result.message", loadIndex);
    assert.ok(loadIndex >= 0, `${label}: reloads the panel after a successful action`);
    assert.ok(successIndex > loadIndex, `${label}: sets result.message after load() clears the notice`);
  }
  assert.match(
    actionBody.slice(actionBody.indexOf("await load(actionInput)")),
    /if \(result\.message\) setSuccessMessage\(result\.message\)|setSuccessMessage\(result\.message \|\| t\("Saved"\)\)/,
  );
});
