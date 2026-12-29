import test from "node:test";
import assert from "node:assert/strict";
import {
  cancelNativeSpeech,
  insertSpeechText,
  nativeSpeechAvailable,
  speechErrorText,
  speechLanguageTag,
  startNativeSpeech,
  stopNativeSpeech,
} from "../src/lib/speech.ts";
import { setLocale } from "../src/lib/i18n.ts";

setLocale("zh-CN");

test("speech: transcript replaces the selected draft range and clamps bounds", () => {
  assert.equal(insertSpeechText("hello world", 6, 11, "手机"), "hello 手机");
  assert.equal(insertSpeechText("前缀", 2, 2, "语音"), "前缀语音");
  assert.equal(insertSpeechText("abc", -5, 99, "x"), "x");
  assert.equal(insertSpeechText("abc", Number.NaN, Number.NaN, "x"), "abcx");
});

test("speech: language tag and user-facing errors follow the interface locale", () => {
  assert.equal(speechLanguageTag("zh-CN"), "zh-CN");
  assert.equal(speechLanguageTag("en"), "en-US");
  assert.equal(speechErrorText("permission"), "语音输入需要麦克风权限");
  assert.equal(speechErrorText("unavailable"), "此手机的系统语音识别不可用");
  assert.equal(speechErrorText("no_match"), "没有识别到语音，请重试");
  assert.equal(speechErrorText("network"), "语音识别网络错误，请检查网络");
  assert.equal(speechErrorText("unknown"), "语音识别失败，请重试");
});

test("speech: native bridge availability, start/stop/cancel and listener cleanup", () => {
  const calls = [];
  const previous = globalThis.window;
  globalThis.window = {
    acpSpeech: {
      available: () => true,
      start: (language) => calls.push(["start", language]),
      stop: () => calls.push(["stop"]),
      cancel: () => calls.push(["cancel"]),
    },
  };
  try {
    assert.equal(nativeSpeechAvailable(), true);
    const events = [];
    assert.equal(startNativeSpeech((event) => events.push(event)), true);
    assert.deepEqual(calls, [["start", "zh-CN"]]);
    window.acpSpeechEvent({ type: "partial", text: "你好" });
    window.acpSpeechEvent({ type: "result", text: "你好世界" });
    assert.deepEqual(events, [
      { type: "partial", text: "你好" },
      { type: "result", text: "你好世界" },
    ]);
    stopNativeSpeech();
    assert.deepEqual(calls.at(-1), ["stop"]);
    cancelNativeSpeech();
    assert.deepEqual(calls.at(-1), ["cancel"]);
    assert.equal(window.acpSpeechEvent, undefined);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
