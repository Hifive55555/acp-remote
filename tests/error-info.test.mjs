import test from "node:test";
import assert from "node:assert/strict";
import { classifyError, errorBrief } from "../electron/lib/error-info.mjs";

test("error-info: classifies harness config parse failures with actionable facts", () => {
  const raw =
    "harness 进程已退出 (code=1, signal=null): Error: error loading config: " +
    "failed to parse model_catalog_json path `/home/hifive/.codex/cc-switch-model-catalog.json` as JSON: " +
    "unknown variant `max`, expected one of `none`, `minimal`, `low`, `medium`, `high`, `xhigh` at line 76 column 25";
  const info = classifyError(raw, "EACP_DISCONNECTED");
  assert.equal(info.kind, "harness-config");
  assert.match(info.label, /Harness 配置/);
  assert.match(info.title, /配置文件/);
  assert.ok(info.facts.some((f) => f.includes("model_catalog_json")));
  assert.ok(info.facts.some((f) => f.includes("/home/hifive/.codex/cc-switch-model-catalog.json")));
  assert.ok(info.facts.includes("不支持的值：max（第 76 行第 25 列）"));
  assert.ok(info.facts.some((f) => f.includes("支持的值") && f.includes("xhigh")));
  assert.match(info.hint || "", /cc-switch-model-catalog\.json/);
  assert.equal(info.detail, raw);
  assert.equal(info.code, "EACP_DISCONNECTED");
});

test("error-info: distinguishes ACP process errors, provider errors, connection errors and input errors", () => {
  const acp = classifyError("harness 进程已退出 (code=1, signal=null)", "EACP_DISCONNECTED");
  assert.equal(acp.kind, "acp-internal");

  const internal = classifyError("Internal error（Harness 内部错误）");
  assert.equal(internal.kind, "acp-internal");

  const rpc = classifyError("mock prompt failure", "EACP_RPC");
  assert.equal(rpc.kind, "acp-internal");

  const provider = classifyError("invalid api key");
  assert.equal(provider.kind, "provider");

  const connection = classifyError("Host 未连接，请先重新连接服务器");
  assert.equal(connection.kind, "connection");

  const unavailable = classifyError("选择的 Harness 实例不存在");
  assert.equal(unavailable.kind, "harness-unavailable");

  const input = classifyError("当前回合仍在运行");
  assert.equal(input.kind, "input");

  const unknown = classifyError("boom");
  assert.equal(unknown.kind, "unknown");
  assert.equal(errorBrief("boom"), "boom");
});

test("error-info: accepts Error-like objects and optional codes", () => {
  const info = classifyError({ message: "sshfs missing on server", code: "EMOUNT" });
  assert.equal(info.kind, "connection");
  assert.equal(info.code, "EMOUNT");
});
