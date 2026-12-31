// Run with PLAYWRIGHT_CORE and CHROMIUM pointing to local installations.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const root = fileURLToPath(new URL("../", import.meta.url));
const fixtureUrl = "/conversation-image-smoke.tsx";
const fixtureId = root + fixtureUrl.slice(1);
const fixture = `
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConversationImage, ImageGalleryProvider } from "./src/components/ConversationImage";
import "./src/styles.css";
import "./src/mobile.css";

const source = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="1600"><rect width="80" height="1600" fill="green"/></svg>'
);
function Fixture() {
  const [older, setOlder] = useState(false);
  window.loadOlder = () => setOlder(true);
  return <>
    <ImageGalleryProvider>
      {older ? <ConversationImage className="reply-image-button" src={source} name="Older" /> : null}
      <ConversationImage className="reply-image-button" src={source} name="First" />
      <ConversationImage className="reply-image-button" src={source} name="Second" />
    </ImageGalleryProvider>
    <ConversationImage className="reply-image-button" src={source} name="Attachment" />
  </>;
}
createRoot(document.getElementById("root")).render(<StrictMode><Fixture /></StrictMode>);
`;

const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, hmr: false },
  plugins: [{
    name: "conversation-image-smoke",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (request.url !== "/lightbox-smoke") return next();
        response.setHeader("Content-Type", "text/html");
        response.end(await server.transformIndexHtml("/lightbox-smoke",
          `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="data:,">
          <div id="root"></div><script type="module" src="${fixtureUrl}"></script>`));
      });
    },
    resolveId(id) { if (id === fixtureUrl || id === fixtureId) return fixtureId; },
    load(id) { if (id === fixtureId) return fixture; },
  }],
});
let browser;

async function imageGeometry(dialog) {
  return dialog.locator(".preview-image").evaluate(image => {
    const { left, top, width, height } = image.getBoundingClientRect();
    return { left, top, width, height };
  });
}

async function waitForImageGeometry(dialog, { height, differentTop }) {
  await dialog.page().waitForFunction(({ height, differentTop }) => {
    const bounds = document.querySelector(".reply-image-overlay[open] .preview-image")?.getBoundingClientRect();
    return bounds &&
      (height === undefined || bounds.height > height) &&
      (differentTop === undefined || Math.abs(bounds.top - differentTop) > 5);
  }, { height, differentTop });
}

async function checkMouseGestures(page, dialog, fitted) {
  const viewport = await dialog.locator(".preview-image-scroll").boundingBox();
  const x = viewport.x + viewport.width / 2;
  const y = viewport.y + viewport.height / 2 + 45;
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -180);
  await waitForImageGeometry(dialog, { height: fitted.height + 10 });
  const zoomed = await imageGeometry(dialog);
  const anchor = (y - fitted.top) / fitted.height;
  assert.ok(Math.abs(zoomed.top + anchor * zoomed.height - y) <= 2, "wheel keeps the point under the cursor");
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 5 });
  await page.mouse.up();
  await waitForImageGeometry(dialog, { differentTop: zoomed.top });
  const panned = await imageGeometry(dialog);
  assert.ok(panned.top < zoomed.top - 5);
  await page.mouse.wheel(0, 180);
  await page.waitForFunction(height => {
    const image = document.querySelector(".reply-image-overlay[open] .preview-image");
    return image?.getBoundingClientRect().height < height - 10;
  }, zoomed.height);
  await dialog.locator(".preview-image").dblclick();
  await waitForImageGeometry(dialog, { height: fitted.height + 10 });
  await dialog.locator(".preview-image").dblclick();
  assert.equal(await dialog.getByRole("button", { name: "Fit to window" }).getAttribute("aria-pressed"), "true");
}

async function checkTouchGestures(page, dialog, fittedHeight) {
  const cdp = await page.context().newCDPSession(page);
  const viewport = await dialog.locator(".preview-image-scroll").boundingBox();
  const x = Math.round(viewport.x + viewport.width / 2);
  const y = Math.round(viewport.y + viewport.height / 2);
  const send = (type, offsets) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: offsets.map(([dy, id]) => ({ x, y: y + dy, id })),
  });
  try {
    await send("touchStart", [[-40, 0]]);
    await send("touchStart", [[-40, 0], [40, 1]]);
    await send("touchMove", [[-90, 0], [90, 1]]);
    await send("touchEnd", []);
    await waitForImageGeometry(dialog, { height: fittedHeight + 10 });
    const zoomed = await imageGeometry(dialog);
    assert.equal(await page.evaluate(() => visualViewport.scale), 1, "pinch stays inside the image viewer");
    await send("touchStart", [[0, 0]]);
    await send("touchMove", [[-35, 0]]);
    await send("touchMove", [[-70, 0]]);
    await send("touchEnd", []);
    await waitForImageGeometry(dialog, { differentTop: zoomed.top });
    assert.ok((await imageGeometry(dialog)).top < zoomed.top - 5);
  } finally {
    await cdp.detach();
  }
}

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, headless: true });
  for (const [viewport, hasTouch] of [[{ width: 1152, height: 780 }, false], [{ width: 360, height: 600 }, true]]) {
    const page = await browser.newPage({ viewport, locale: "en-US", isMobile: hasTouch, hasTouch });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/lightbox-smoke`);
    const first = page.getByRole("button", { name: "Open image: First" });
    await first.click();
    const dialog = page.locator("dialog.reply-image-overlay[open]");
    const title = dialog.locator(".reply-image-panel-title");
    const previous = dialog.getByRole("button", { name: "Previous image" });
    const next = dialog.getByRole("button", { name: "Next image" });
    assert.equal(await previous.isDisabled(), true);
    await dialog.getByRole("img", { name: "First" }).waitFor();
    await page.waitForFunction(() => {
      const image = document.querySelector(".preview-image");
      const panel = document.querySelector(".reply-image-panel");
      if (!image?.naturalHeight || !panel) return false;
      const bounds = image.getBoundingClientRect();
      const limit = panel.getBoundingClientRect();
      return bounds.height > 0 && bounds.top >= limit.top && bounds.bottom <= limit.bottom;
    });
    const fitted = await imageGeometry(dialog);
    const navStyle = await next.evaluate(button => {
      const { position, backgroundColor } = getComputedStyle(button);
      const body = button.closest(".reply-image-panel-body");
      const view = body.querySelector(".preview-image-view");
      return {
        position,
        backgroundColor,
        widthDifference: Math.abs(body.getBoundingClientRect().width - view.getBoundingClientRect().width),
      };
    });
    assert.equal(navStyle.position, "absolute");
    assert.equal(navStyle.backgroundColor, "rgba(0, 0, 0, 0)");
    assert.ok(navStyle.widthDifference < 1, "navigation leaves the full width available to the image");
    if (hasTouch) await checkTouchGestures(page, dialog, fitted.height);
    else await checkMouseGestures(page, dialog, fitted);
    await page.evaluate(() => window.loadOlder());
    await previous.click();
    assert.equal(await title.innerText(), "Older");
    assert.equal(await dialog.getByRole("button", { name: "Fit to window" }).getAttribute("aria-pressed"), "true");
    await page.keyboard.press("ArrowRight");
    assert.equal(await title.innerText(), "First");
    await next.click();
    assert.equal(await title.innerText(), "Second");
    assert.equal(await next.isDisabled(), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await first.evaluate(element => element === document.activeElement), true);
    await first.click();
    await dialog.getByRole("button", { name: "Close image preview" }).click();
    await dialog.waitFor({ state: "detached" });
    await first.click();
    await dialog.waitFor();
    await page.evaluate(() => document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ));
    await dialog.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Open image: Attachment" }).click();
    await dialog.getByRole("img", { name: "Attachment" }).waitFor();
    assert.equal(await next.count(), 0);
    await page.mouse.click(5, 5);
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("Conversation image smoke passed");
} finally {
  await browser?.close();
  await server.close();
}
