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
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, headless: true });
  for (const viewport of [{ width: 1152, height: 780 }, { width: 360, height: 600 }]) {
    const page = await browser.newPage({ viewport, locale: "en-US" });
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
    await page.evaluate(() => window.loadOlder());
    await previous.click();
    assert.equal(await title.innerText(), "Older");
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
