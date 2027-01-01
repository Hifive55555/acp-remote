import test from "node:test";
import assert from "node:assert/strict";
import {
  harnessInstallElapsedSeconds,
  harnessInstallTitle,
} from "../src/lib/harness-install-progress.ts";
import { setLocale } from "../src/lib/i18n.ts";

test("Harness install progress titles localize phase, label, host, and elapsed time", () => {
  setLocale("zh-CN");
  const base = {
    label: "DeepSeek Harness CLI",
    harnessId: "dsh",
    hostName: "本机 (localhost)",
  };
  assert.equal(
    harnessInstallTitle({ ...base, phase: "preparing" }),
    "正在 本机 (localhost) 上准备 Node.js 运行时…",
  );
  assert.equal(
    harnessInstallTitle({ ...base, phase: "installing" }),
    "正在 本机 (localhost) 上安装 DeepSeek Harness CLI…",
  );
  assert.equal(
    harnessInstallTitle({ ...base, phase: "verifying" }),
    "正在 本机 (localhost) 上验证 DeepSeek Harness CLI…",
  );
  assert.equal(
    harnessInstallElapsedSeconds("2026-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:01:05.000Z")),
    65,
  );
  assert.equal(harnessInstallElapsedSeconds(null), 0);
  setLocale("en");
});
