// Run after the mobile Vite build. Requires playwright-core and a local Chromium.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { freePort, writeMockHarnessPlugin } from "../tests/helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { serve } from "../gateway/local.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const dir = mkdtempSync(join(tmpdir(), "android-smoke-"));
process.env.HOME = dir;
const plugins = writeMockHarnessPlugin({ root: join(dir, "plugins"), scenario: "basic" });
const entry = join(plugins, "mock-harness", "index.mjs");
writeFileSync(entry, readFileSync(entry, "utf8").replace("function activate(ctx) {", `function activate(ctx) {
  ctx.peer.register({
    id: "create", placement: "create", title: "Mobile test",
    render: () => ({ fields: [
      { type: "select", name: "provider", label: "Provider", required: true,
        options: [{ value: "test", label: "Test" }, { value: "second", label: "Second" }] },
    ] }),
    async action({ values }, input) {
      const result = await ctx.conversations.sync({
        workspace: input.workspace, harnessId: "mock",
        sessions: [{ nativeSessionId: "mobile-" + values.provider, title: "远程表单 " + values.provider }],
      });
      return { ok: result.ok, conversationId: result.conversations[0].conversationId };
    },
  });
  ctx.peer.register({ id: "source", placement: "status", title: "Test source",
    render: () => ({ description: "Owner plugin", fields: [] }) });
`));
function controller(name) {
  const owner = new Controller({
    statePath: join(dir, name, "state.json"), hostScriptPath: resolve("host/host.mjs"),
    officialPluginsDir: name === "desktop" ? plugins : undefined, locale: "zh-CN",
  });
  owner.load();
  return owner;
}
const phone = controller("phone");
const desktop = controller("desktop");
phone.listPluginMarket = async () => ({ ok: true, plugins: [] });
let browser, page;
const errors = [];
const ok = result => assert.equal(result.ok, true, result.error);
async function checkWidth() {
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll("html, .main, .modal, .settings-pane-body, .transcript, .phone-home")]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
  assert.deepEqual(overflow, []);
}
async function back() {
  assert.equal(await page.evaluate(() => window.acpBack()), true);
  await page.waitForTimeout(260);
}
async function run() {
  ok(await desktop.connectProfile({mode: "local"}));
  ok(await desktop.createConversation({harnessId: "mock", localWorkspace: dir, title: "电脑会话"}));
  const port = await freePort();
  ok(await desktop.setPeerSettings({enabled: true, discoverable: false, shareMode: "continue", name: "测试电脑", port}));
  const url = await serve(phone, phone.stateDir, {platform: "android"});
  browser = await chromium.launch({executablePath: process.env.CHROMIUM, headless: true});
  const computer = await browser.newPage({viewport: {width: 1152, height: 780}});
  computer.setDefaultTimeout(6000);
  computer.on("pageerror", e => errors.push(e.message));
  await computer.goto(await serve(desktop, desktop.stateDir));
  page = await browser.newPage({viewport: {width: 360, height: 760}, isMobile: true, hasTouch: true});
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    window.acpPreferences = {
      getPreference: key => sessionStorage.getItem(key),
      setPreference: (key, value) => sessionStorage.setItem(key, value),
    };
    window.__speechCalls = [];
    window.acpSpeech = {
      available: () => true,
      start: (language) => {
        window.__speechCalls.push(["start", language]);
        window.acpSpeechEvent?.({ type: "listening" });
        window.acpSpeechEvent?.({ type: "partial", text: "语音" });
      },
      stop: () => {
        window.__speechCalls.push(["stop"]);
        window.acpSpeechEvent?.({ type: "result", text: "语音输入测试" });
      },
      cancel: () => {
        window.__speechCalls.push(["cancel"]);
        window.acpSpeechEvent?.({ type: "cancel" });
      },
    };
  });
  await page.goto(url);
  const find = s => page.locator(s);
  const size = (width, height) => page.setViewportSize({width, height});
  await find(".phone-home").waitFor();
  await checkWidth();
  await find(".phone-home button").tap();
  await find(".manual-pair").waitFor();
  await checkWidth();
  assert.equal(await page.evaluate(() => document.activeElement.tagName), "BUTTON");
  await find(".manual-pair input").first().fill("127.0.0.1");
  await find(".manual-pair input").last().fill(String(port));
  await find(".manual-pair button").tap();
  const code = find(".pair-prompt input");
  await code.waitFor();
  const incoming = computer.locator(".pair-prompt");
  await incoming.waitFor();
  assert.equal(await incoming.locator(".pairing-code").count(), 0);
  await incoming.locator(".primary").click();
  const pairingCode = await incoming.locator(".pairing-code").innerText();
  assert.match(pairingCode, /^\d{6}$/);
  await size(320, 324);
  await checkWidth();
  await code.fill(pairingCode);
  await find(".pair-prompt .primary").tap();
  await page.getByText("返回对话", {exact: true}).tap();
  await size(390, 844);
  const box = find(".composer textarea");
  await box.waitFor();
  assert.equal(phone.getSnapshot().peerSettings.enabled, false);
  assert.equal(await box.isEnabled(), true);
  await box.fill("手机输入");
  await box.press("Enter");
  assert.equal(await box.inputValue(), "手机输入\n");
  await box.fill("第一行\n第二行");
  await size(360, 300);
  await checkWidth();
  await find(".composer-send").tap();
  await find(".transcript .msg.assistant").first().waitFor();
  assert.equal(await box.inputValue(), "");
  const userMessagesBeforeSpeech = await find(".transcript .msg.user").count();
  await box.fill("前缀");
  await box.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await find(".composer-mic-btn").tap();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "前缀语音");
  assert.deepEqual(await page.evaluate(() => window.__speechCalls[0]), ["start", "zh-CN"]);
  await find(".composer-mic-btn").tap();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "前缀语音输入测试");
  assert.equal(await find(".transcript .msg.user").count(), userMessagesBeforeSpeech);
  assert.equal(await page.evaluate(() => window.__speechCalls.some(call => call[0] === "stop")), true);
  await page.waitForTimeout(60);
  await box.fill("临时");
  await box.evaluate(el => el.setSelectionRange(el.value.length, el.value.length));
  await page.waitForTimeout(60);
  await find(".composer-mic-btn").tap();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "临时语音");
  await find(".composer-speech-cancel").tap();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "临时");
  assert.equal(await page.evaluate(() => window.__speechCalls.at(-1)[0]), "cancel");
  await box.fill("");
  await find('.composer input[type="file"]').setInputFiles({
    name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("hello attach"),
  });
  await find(".composer-files").filter({hasText: "note.txt"}).waitFor();
  await box.fill("带附件");
  await find(".composer-send").tap();
  await find(".msg.user .message-attachment-chip").filter({hasText: "note.txt"}).waitFor();
  await find(".composer-send:not(.stop)").waitFor();
  const source = desktop.state.conversations[0];
  const commands = (version, names) => desktop.applyUpdate(source, null, {
    sessionUpdate: "available_commands_update", availableCommandsVersion: version,
    availableCommands: names.map(name => ({ name, description: "Test command" })),
  });
  commands(30, ["compact"]);
  await box.fill("/");
  await find(".composer-suggestions").getByText("/compact", { exact: true }).tap();
  assert.equal((await box.inputValue()).trim(), "/compact");
  commands(31, []);
  await find(".composer-send").tap();
  await page.getByText(/不支持 \/compact/).first().waitFor();
  assert.equal((await box.inputValue()).trim(), "/compact");
  await box.fill("");
  await size(820, 380);
  await find(".mobile-preview-btn").tap();
  await find(".preview-collapse-btn").waitFor();
  await back();
  await find(".mobile-menu-btn").tap();
  assert.equal(await find(".show-left .new-chat-btn").count(), 0);
  assert.equal(await find(".show-left .sidebar-rail-new").count(), 0);
  const serverBar = await page.evaluate(() => {
    const icon = document.querySelector(".conn-bar .conn-icon-btn");
    const gear = document.querySelector(".conn-bar .conn-settings-btn");
    const icons = document.querySelector(".conn-bar-icons");
    return {
      icon: icon ? [Math.round(icon.getBoundingClientRect().width), Math.round(icon.getBoundingClientRect().height)] : null,
      gear: gear ? Math.round(gear.getBoundingClientRect().width) : null,
      wrap: icons ? getComputedStyle(icons).flexWrap : null,
    };
  });
  assert.deepEqual(serverBar, { icon: [28, 28], gear: 30, wrap: "wrap" });
  await find(".sidebar-search-btn").tap();
  await back();
  await find(".show-left .sidebar-collapse-btn").waitFor();
  await back();
  await size(360, 720);
  await find(".mobile-new-btn").tap();
  await find(".modal select").nth(1).selectOption("mock");
  await find(".modal input").fill("新手机会话");
  await find(".modal .btn.primary").tap();
  await find(".mobile-top-title").filter({hasText: "新手机会话"}).waitFor();
  assert.equal(desktop.state.conversations.some(item => item.title === "新手机会话"), false);
  await box.fill("手机会话的第一条消息");
  await find(".composer-send").tap();
  await find(".msg.user").filter({hasText: "手机会话的第一条消息"}).waitFor();
  await find(".mobile-sharing").filter({hasText: "在线"}).waitFor();
  assert.equal(phone.getSnapshot().peers[0]?.outgoing.online, true);
  await box.fill("未发的草稿");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "未发的草稿");
  ok(await desktop.setPeerSettings({shareMode: "read"}));
  await box.waitFor({state: "detached"});
  await find(".mobile-sharing").filter({hasText: "只读"}).waitFor();
  await find(".mobile-new-btn").tap();
  await find(".modal").waitFor();
  assert.equal(await find(".modal select").count(), 0);
  await back();
  await find(".mobile-sharing").tap();
  await find(".modal.settings").waitFor();
  await back();
  assert.equal(await page.evaluate(() => window.acpBack()), false);
  const id = phone.getSnapshot().peers[0].id;
  ok(await phone.disconnectPeer(id));
  await find(".mobile-sharing").filter({hasText: "离线"}).waitFor();
  await find(".mobile-sharing").tap();
  await find(".paired-phones button").tap();
  await page.getByText("返回对话", {exact: true}).tap();
  await find(".mobile-sharing").filter({hasText: "只读"}).waitFor();
  await find(".mobile-menu-btn").tap();
  await find(".sidebar-settings-btn").tap();
  await find('.modal .dropdown-trigger[aria-label="界面字号"]').tap();
  await find(".dropdown-menu").waitFor();
  await back();
  await find(".dropdown-menu").waitFor({state: "detached"});
  await find(".modal").waitFor();
  await back();
  await find(".show-left").waitFor();
  await back();
  assert.equal(await page.evaluate(() => window.acpBack()), false);
  await find(".mobile-sharing").tap();
  await find('[data-guide="plugins"]').tap();
  await page.getByText("市场暂时没有兼容安卓的插件。", { exact: true }).waitFor();
  await checkWidth();
  await find(".settings-nav-item").last().tap();
  await find(".update-actions button").waitFor();
  await back();
  const other = controller("other");
  try {
    const phonePort = await freePort();
    ok(await phone.setPeerSettings({enabled: true, discoverable: false, shareMode: "read", port: phonePort}));
    ok(await other.beginPeerPair({address: "127.0.0.1", port: phonePort}));
    await find(".pair-prompt").waitFor();
    await find(".pair-prompt").getByText("拒绝", {exact:true}).tap();
    await find(".pair-prompt").waitFor({state:"detached"});
    assert.equal(phone.getSnapshot().peers.length, 1);
  } finally {
    other.dispose();
  }
  ok(await desktop.setPeerSettings({shareMode: "continue"}));
  ok(await desktop.syncPluginConversations("official.mock-harness", {
    harnessId: "mock", workspace: dir, sessions: [{ nativeSessionId: "mobile-base", title: "表单来源" }],
  }));
  await phone.refreshPeer(phone.getSnapshot().peers[0].id);
  await size(320, 520);
  await find(".mobile-new-btn").tap();
  await find(".modal select").last().locator("option[value=second]").waitFor({ state: "attached" });
  await find(".modal select").last().selectOption("second");
  await checkWidth();
  await find(".modal .btn.primary").tap();
  await find(".mobile-top-title").filter({hasText: "远程表单 second"}).waitFor();
  await page.getByText("Test source", { exact: true }).tap();
  await find(".modal").filter({ hasText: "Owner plugin" }).waitFor();
  await checkWidth();
  await back();
  assert.deepEqual(errors, []);
  console.log("PASS Android UI, pairing, IME sizing, multiline send, preview, back, new conversation, draft, read-only mode, reconnect, nested back, remote plugin form, status, command withdrawal and plugin settings");
}
try {
  await run();
} catch (e) {
  console.error(e, errors, (await page?.locator("body").innerText())?.slice(0, 500));
  process.exitCode = 1;
} finally {
  await browser?.close();
  phone.dispose();
  desktop.dispose();
  rmSync(dir, {recursive: true, force: true});
  // The loopback server normally runs for the lifetime of the Android process.
  process.exit(process.exitCode || 0);
}
