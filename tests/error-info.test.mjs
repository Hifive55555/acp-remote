import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyError,
  errorBrief,
  isContinuationUnavailableError,
  isModelUnsupportedError,
} from "../electron/lib/error-info.mjs";

const CONFIG_ERROR =
  "harness 进程已退出 (code=1, signal=null): Error: error loading config: " +
  "failed to parse model_catalog_json path `/home/user/.codex/cc-switch-model-catalog.json` as JSON: " +
  "unknown variant `max`, expected one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh` at line 76 column 25";

test("error-info: classifies harness config parse failures with actionable facts", () => {
  const info = classifyError(CONFIG_ERROR, "EACP_DISCONNECTED", "zh-CN");
  assert.equal(info.kind, "harness-config");
  assert.match(info.label, /Harness 配置/);
  assert.match(info.title, /配置文件/);
  assert.ok(info.facts.some((f) => f.includes("model_catalog_json")));
  assert.ok(info.facts.some((f) => f.includes("/home/user/.codex/cc-switch-model-catalog.json")));
  assert.ok(info.facts.includes("不支持的值：max（第 76 行第 25 列）"));
  assert.ok(info.facts.some((f) => f.includes("支持的值") && f.includes("xhigh")));
  assert.match(info.hint || "", /cc-switch-model-catalog\.json/);
  assert.equal(info.detail, CONFIG_ERROR);
  assert.equal(info.code, "EACP_DISCONNECTED");
});

test("error-info: English is the default and unsupported locales fall back to it", () => {
  const info = classifyError(CONFIG_ERROR, "EACP_DISCONNECTED");
  assert.equal(info.kind, "harness-config");
  assert.equal(info.label, "Harness configuration error");
  assert.equal(info.title, "Harness configuration file could not be parsed; the process exited");
  assert.ok(info.facts.includes('Configuration key: model_catalog_json'));
  assert.ok(info.facts.includes("Unsupported value: max (line 76, column 25)"));
  assert.ok(info.facts.some((f) => f.startsWith("Supported values:") && f.includes("xhigh")));
  assert.match(info.hint || "", /cc-switch-model-catalog\.json/);
  assert.equal(info.detail, CONFIG_ERROR);
  assert.equal(info.code, "EACP_DISCONNECTED");

  const unsupported = classifyError("boom", null, "fr-FR");
  assert.equal(unsupported.kind, "unknown");
  assert.equal(unsupported.label, "Unknown error");
  assert.equal(unsupported.summary, "The client received an error it cannot classify yet.");
  assert.equal(errorBrief("boom", null, "fr-FR"), "boom");
});

test("error-info: distinguishes ACP process errors, provider errors, connection errors and input errors", () => {
  const acp = classifyError("harness 进程已退出 (code=1, signal=null)", "EACP_DISCONNECTED", "zh-CN");
  assert.equal(acp.kind, "acp-internal");

  const internal = classifyError("Internal error（Harness 内部错误）", null, "zh-CN");
  assert.equal(internal.kind, "acp-internal");

  const rpc = classifyError("mock prompt failure", "EACP_RPC", "zh-CN");
  assert.equal(rpc.kind, "acp-internal");

  const provider = classifyError("invalid api key", null, "zh-CN");
  assert.equal(provider.kind, "provider");

  const connection = classifyError("Host 未连接，请先重新连接服务器", null, "zh-CN");
  assert.equal(connection.kind, "connection");

  const unavailable = classifyError("选择的 Harness 实例不存在", null, "zh-CN");
  assert.equal(unavailable.kind, "harness-unavailable");

  const input = classifyError("当前回合仍在运行", null, "zh-CN");
  assert.equal(input.kind, "input");

  const unknown = classifyError("boom", null, "en-US");
  assert.equal(unknown.kind, "unknown");
  assert.equal(errorBrief("boom", null, "en-US"), "boom");
});

test("error-info: accepts Error-like objects and optional codes", () => {
  const info = classifyError({ message: "sshfs missing on server", code: "EMOUNT" });
  assert.equal(info.kind, "connection");
  assert.equal(info.code, "EMOUNT");
});

test("error-info: detects model-unsupported failures for automatic model-list refresh", () => {
  for (const message of [
    'The selected Harness does not support model "gpt-6"; using its default model',
    "model not found",
    "API error 400: model_not_found",
    "invalid_model",
    "Model is not supported by the gateway",
    "unsupported model",
    "Internal error (Harness internal error; a common cause is that the server gateway does not support the currently selected model. Switch models below the input box, or create a new conversation)",
    "Internal error（Harness 内部错误；常见原因是当前所选模型不被服务端网关支持，可在输入框下方切换模型，或新建会话）",
    "当前所选模型不被服务端网关支持",
    "模型不存在",
    "所选 Harness 不支持模型「deepseek-v9」",
  ]) {
    assert.equal(isModelUnsupportedError(message), true, message);
  }
  for (const message of [
    "invalid api key",
    "model call timed out",
    "The selected Harness instance does not exist",
    CONFIG_ERROR,
  ]) {
    assert.equal(isModelUnsupportedError(message), false, message);
  }
});

test("error-info: errorBrief uses locale punctuation", () => {
  const zh = errorBrief("invalid api key", null, "zh-CN");
  assert.match(zh, /^模型服务错误：/);
  const en = errorBrief("invalid api key", null, "en");
  assert.match(en, /^Model service error: /);
});

test("error-info: classifies English backend messages", () => {
  assert.equal(
    classifyError("Harness process exited (code=1, signal=null)", "EACP_DISCONNECTED", "en").kind,
    "acp-internal",
  );
  assert.equal(
    classifyError("Command not found", "EACP_UNSUPPORTED", "en").kind,
    "harness-unavailable",
  );
  assert.equal(
    classifyError("Host is not connected; reconnect to the server first", null, "en").kind,
    "connection",
  );
  assert.equal(
    classifyError("SSH client (ssh) not found. On Windows, install the OpenSSH Client.", null, "en").kind,
    "connection",
  );
  assert.equal(classifyError("Unknown method: foo", null, "en").kind, "host");
  assert.equal(classifyError("Message cannot be empty", null, "en").kind, "input");
  assert.equal(classifyError("Conversation not found", null, "en").kind, "input");
  assert.equal(classifyError("permission denied", null, "en").kind, "permission");
});

test("error-info: classifies native Node/Electron runtime incompatibility with localized guidance", () => {
  const raw =
    "harness 进程已退出 (code=1, signal=null): dsh: host preparation failed: " +
    "node-addon-require-builtin unsupported: Unsupported/no-getter " +
    "(x64 sysv getter is not a recognized this->field accessor)";
  const zh = classifyError(raw, "EACP_DISCONNECTED", "zh-CN");
  assert.equal(zh.kind, "harness-runtime");
  assert.match(zh.label, /Harness 运行时错误/);
  assert.match(zh.title, /Node\.js 运行时/);
  assert.match(zh.hint || "", /Harness 设置/);
  assert.equal(errorBrief(raw, "EACP_DISCONNECTED", "zh-CN").startsWith("Harness 运行时错误："), true);

  const electron = classifyError(
    "unsupported Electron runtime fingerprint: Node 24.24.0, V8 15.6.75.113-electron",
    "EACP_DISCONNECTED",
    "en",
  );
  assert.equal(electron.kind, "harness-runtime");
  assert.match(electron.title, /Node\.js runtime/);
  assert.match(electron.hint || "", /Harness settings/);

  const native = classifyError(
    "harness 进程已退出 (code=1, signal=null): vptr_image: '', require_builtin_name: '', status: 'Unsupported/no-getter'",
    "EACP_DISCONNECTED",
    "zh-CN",
  );
  assert.equal(native.kind, "harness-runtime");
});

test("error-info: classifies ACP bridge activation failures with actionable diagnostics", () => {
  const zhMessage =
    "Harness ACP 桥接入口未能激活：acp-remote-bridge: failed to import: Error [ERR_REQUIRE_ESM_RACE_CONDITION]: Cannot require() ES Module /tmp/dsh-agent/lib/index.js because it is not yet fully loaded.。请更新或重新安装 Harness 插件后重试。";
  const zh = classifyError(zhMessage, "EACP_BRIDGE", "zh-CN");
  assert.equal(zh.kind, "harness-bridge");
  assert.equal(zh.label, "Harness 桥接错误");
  assert.equal(zh.title, "Harness ACP 桥接入口未能激活");
  assert.match(zh.hint || "", /official\.harness-dsh 0\.6\.2/);
  assert.ok(zh.facts.includes("错误代码：ERR_REQUIRE_ESM_RACE_CONDITION"));
  assert.equal(zh.detail, zhMessage);

  const enMessage =
    "The Harness ACP bridge failed to activate: acp-remote-bridge: failed to import: Error [ERR_REQUIRE_ESM_RACE_CONDITION]: Cannot require() ES Module /tmp/dsh-agent/lib/index.js because it is not yet fully loaded. Update or reinstall the Harness plugin, then try again.";
  const en = classifyError(enMessage, "EACP_BRIDGE", "en");
  assert.equal(en.kind, "harness-bridge");
  assert.equal(en.label, "Harness bridge error");
  assert.equal(en.title, "The Harness ACP bridge failed to activate");
  assert.match(en.hint || "", /official\.harness-dsh 0\.6\.2 or newer/);
  assert.ok(en.facts.includes("Error code: ERR_REQUIRE_ESM_RACE_CONDITION"));
  assert.match(errorBrief(enMessage, "EACP_BRIDGE", "en"), /^Harness bridge error: /);

  // Legacy Hosts may only expose DSH's raw stderr / timeout text.
  const legacy = classifyError(
    "initialize timed out: acp-remote-bridge (file:///bridge.mjs): failed to import: Error [ERR_REQUIRE_ESM_RACE_CONDITION]: Cannot require() ES Module",
    "EACP_TIMEOUT",
    "zh-CN",
  );
  assert.equal(legacy.kind, "harness-bridge");
});

test("error-info: classifies Authentication required as a localized auth error", () => {
  for (const code of [null, "EACP_RPC", "EACP"]) {
    const zh = classifyError("Authentication required", code, "zh-CN");
    assert.equal(zh.kind, "auth", `code=${code}`);
    assert.equal(zh.label, "认证错误");
    assert.equal(zh.title, "需要认证");
    assert.match(zh.summary, /认证凭据/);
    assert.match(zh.hint || "", /API Key/);
    assert.match(zh.hint || "", /Harness 设置/);
    assert.match(zh.hint || "", /登录|Host/);
    assert.equal(zh.detail, "Authentication required");
    assert.equal(zh.code, code);
    assert.equal(errorBrief("Authentication required", code, "zh-CN"), "认证错误：需要认证");

    const en = classifyError("authentication needed", code, "en");
    assert.equal(en.kind, "auth");
    assert.equal(en.label, "Authentication error");
    assert.equal(en.title, "Authentication is required");
    assert.match(en.hint || "", /Harness settings/);
    assert.match(en.hint || "", /API key/);
  }
  assert.equal(classifyError("You are not authenticated", "EACP_RPC", "en").kind, "auth");
  assert.equal(classifyError("需要认证后才能继续", "EACP_RPC", "zh-CN").kind, "auth");
  // Invalid API keys remain model-service/provider errors, not missing credentials.
  assert.equal(classifyError("invalid api key", null, "zh-CN").kind, "provider");
});

test("error-info: classifies revoked or expired Codex login tokens as auth errors", () => {
  const revoked =
    "Internal error: Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.\n\nYou have been logged out. Please try again.";
  for (const code of [null, "EACP_RPC"]) {
    const zh = classifyError(revoked, code, "zh-CN");
    assert.equal(zh.kind, "auth", `code=${code}`);
    assert.equal(zh.label, "认证错误");
    assert.equal(zh.title, "需要认证");
    assert.match(zh.hint || "", /Harness 设置/);
    assert.equal(zh.detail, revoked);
    assert.equal(zh.code, code);
  }
  const expired = classifyError(
    "Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.",
    "EACP_RPC",
    "en",
  );
  assert.equal(expired.kind, "auth");
  assert.equal(expired.title, "Authentication is required");
  assert.match(expired.hint || "", /sign in/i);
});

test("error-info: distinguishes continuation-unavailable from Harness unavailable", () => {
  const zhMessage = "当前会话无法继续上次请求";
  const zh = classifyError(zhMessage, "EACP_UNSUPPORTED", "zh-CN");
  assert.equal(zh.kind, "continuation-unavailable");
  assert.equal(zh.label, "无法继续上次请求");
  assert.equal(zh.title, "当前会话无法自动继续上次请求");
  assert.match(zh.summary, /会话记录仍然保留/);
  assert.match(zh.hint || "", /新消息/);
  assert.match(zh.hint || "", /新建对话/);
  assert.equal(zh.code, "EACP_UNSUPPORTED");
  assert.equal(
    errorBrief(zhMessage, "EACP_UNSUPPORTED", "zh-CN"),
    "无法继续上次请求：当前会话无法自动继续上次请求",
  );

  const enMessage = "Generation continuation is not available for this session";
  const en = classifyError(enMessage, "EACP_UNSUPPORTED", "en");
  assert.equal(en.kind, "continuation-unavailable");
  assert.equal(en.label, "Cannot continue this request");
  assert.equal(en.title, "The current session cannot continue the previous request");
  assert.match(en.hint || "", /new message/);
  assert.match(en.hint || "", /new conversation/);

  assert.equal(isContinuationUnavailableError(zhMessage, "EACP_UNSUPPORTED"), true);
  assert.equal(isContinuationUnavailableError(enMessage, "EACP_UNSUPPORTED"), true);
  assert.equal(isContinuationUnavailableError("Command not found", "EACP_UNSUPPORTED"), false);
  // Generic unsupported/missing-command errors still mean Harness unavailable.
  assert.equal(classifyError("Command not found", "EACP_UNSUPPORTED", "en").kind, "harness-unavailable");
  assert.equal(classifyError("选择的 Harness 实例不存在", null, "zh-CN").kind, "harness-unavailable");
});
