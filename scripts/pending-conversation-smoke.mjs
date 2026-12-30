// Run after pnpm build with PLAYWRIGHT_CORE and CHROMIUM set to local installations.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller } from "../electron/lib/controller.mjs";
import { serve } from "../gateway/local.mjs";
import { writeMockHarnessPlugin } from "../tests/helpers.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const dir = mkdtempSync(join(tmpdir(), "pending-conversation-smoke-"));
process.env.HOME = dir;
process.env.USERPROFILE = dir;
const workspace = join(dir, "workspace");
mkdirSync(workspace);
const controller = new Controller({
  statePath: join(dir, "state", "state.json"),
  hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  officialPluginsDir: writeMockHarnessPlugin({ root: join(dir, "plugins"), scenario: "composer" }),
  locale: "zh-CN",
});

let browser, page;
try {
  controller.load();
  const ok = result => assert.equal(result.ok, true, result.error);
  ok(await controller.connectProfile({ mode: "local" }));
  ok(await controller.createConversation({ harnessId: "mock", localWorkspace: workspace, title: "Existing conversation" }));
  const url = await serve(controller, controller.stateDir);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, headless: true });
  page = await browser.newPage({ viewport: { width: 1200, height: 780 }, locale: "zh-CN" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  const composer = page.locator(".composer");
  const input = composer.locator("textarea");
  const workspaceRow = page.locator(".ws-group").filter({ has: page.getByText("Existing conversation", { exact: true }) });
  const openDraft = async () => {
    await workspaceRow.locator(".ws-group-add").click();
    await page.getByRole("button", { name: "打开草稿", exact: true }).click();
    await page.getByText("发送第一条消息后才会创建会话。").waitFor();
  };
  await openDraft();
  const model = composer.getByRole("button", { name: "Model", exact: true });
  const effort = composer.getByRole("button", { name: "Reasoning effort", exact: true });
  await model.waitFor();
  await effort.waitFor();
  assert.equal(await page.locator(".ws-group").count(), 1);
  assert.equal(controller.state.conversations.length, 1);
  await model.click();
  await page.getByText("Mock Model Pro", { exact: true }).click();
  await model.filter({ hasText: "Mock Model Pro" }).waitFor();
  await effort.click();
  await page.getByText("High", { exact: true }).click();
  await effort.filter({ hasText: "High" }).waitFor();
  assert.equal(controller.state.conversations.length, 1);
  await input.fill("First prompt with selected options");
  await page.getByText("Existing conversation", { exact: true }).click();
  await openDraft();
  await model.filter({ hasText: "Mock Model Pro" }).waitFor();
  await effort.filter({ hasText: "High" }).waitFor();
  assert.equal(await input.inputValue(), "First prompt with selected options");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 20;
    const context = canvas.getContext("2d");
    context.fillStyle = "blue";
    context.fillRect(0, 0, 20, 20);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await composer.locator('input[type="file"]').setInputFiles(
    ["One.png", "Two.png"].map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") })),
  );
  await composer.getByRole("button", { name: "查看图片 Two.png" }).waitFor();
  await composer.locator(".composer-send").click();
  const message = page.locator(".transcript .msg.user");
  await message.getByText("First prompt with selected options").waitFor();
  await page.locator(".transcript .msg.assistant").first().waitFor();
  assert.equal(await page.locator(".ws-group").count(), 1);
  assert.equal(controller.state.conversations.length, 2);
  const created = controller.state.conversations.find(conv => conv.title !== "Existing conversation");
  assert.equal(created.configOptions.find(option => option.id === "model").currentValue, "mock-model-pro");
  assert.equal(created.configOptions.find(option => option.id === "reasoning_effort").currentValue, "high");
  await message.getByRole("button", { name: "查看图片 One.png" }).click();
  const dialog = page.locator("dialog.reply-image-overlay[open]");
  await dialog.getByRole("img", { name: "One.png" }).waitFor();
  await dialog.getByRole("button", { name: "下一张图片" }).click();
  await dialog.getByRole("img", { name: "Two.png" }).waitFor();
  await page.keyboard.press("ArrowLeft");
  await dialog.getByRole("img", { name: "One.png" }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await input.fill("Composer is still interactive");
  assert.deepEqual(errors, []);
  console.log("Pending conversation smoke passed");
} catch (error) {
  console.error(error, (await page?.locator("body").innerText())?.slice(0, 900));
  process.exitCode = 1;
} finally {
  await browser?.close();
  controller.dispose();
  rmSync(dir, { recursive: true, force: true });
  // The loopback gateway otherwise runs for the lifetime of the process.
  process.exit(process.exitCode ?? 0);
}
