import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("UI design self-check guide is documented and linked", () => {
  const docPath = fileURLToPath(new URL("../docs/ui-design.md", import.meta.url));
  assert.equal(existsSync(docPath), true);
  const doc = read("docs/ui-design.md");
  for (const heading of [
    "核心原则",
    "收紧间距不能破坏对齐",
    "动作语义明确",
    "同组紧凑，异组留白",
    "提交前自查清单",
    "并行界面审查约定",
  ]) {
    assert.ok(doc.includes(heading), `docs/ui-design.md should cover ${heading}`);
  }
  assert.match(read("docs/README.md"), /\[界面设计与自查规范\]\(ui-design\.md\)/);
  assert.match(read("AGENT/README.md"), /界面设计与自查规范/);
});

test("settings pages keep compact alignment, hierarchy, and unambiguous close semantics", () => {
  const modal = read("src/components/AppSettingsModal.tsx");
  const conversations = modal.slice(
    modal.lastIndexOf('tab === "conversations"'),
    modal.lastIndexOf('tab === "appearance"'),
  );
  const appearance = modal.slice(
    modal.lastIndexOf('tab === "appearance"'),
    modal.lastIndexOf('tab === "language"'),
  );
  assert.match(conversations, /className="settings-rows no-dividers"/);
  assert.match(appearance, /className="settings-rows no-dividers"/);
  assert.doesNotMatch(modal, /setting-row-control-end/);
  assert.match(modal, /footer=\{!android &&[\s\S]*?t\("Close"\)/);
  assert.doesNotMatch(modal, /t\("Done"\)/);
  assert.match(modal, /className="settings-rows no-dividers about-links"/);
  assert.match(modal, /t\("Downloads"\)/);
  assert.match(modal, /DOWNLOADS_URL/);

  const network = read("src/components/NetworkSettingsPage.tsx");
  assert.match(network, /className="settings-form-actions"/);
  assert.match(network, /className="settings-form-actions-control"/);
  assert.doesNotMatch(network, /className="settings-actions"/);

  const update = read("src/components/UpdateSettingsPage.tsx");
  assert.match(update, /export const DOWNLOADS_URL/);
  assert.doesNotMatch(update, /className="settings-actions"/);

  const peer = read("src/components/PeerSettingsPage.tsx");
  assert.match(peer, /className="settings-field-grid"/);
  assert.match(peer, /className="manual-pair"/);
  assert.doesNotMatch(peer, /style=\{\{ display: "grid"/);

  const server = read("src/components/ServerSettingsPage.tsx");
  assert.match(server, /className="settings-field-grid"/);
  assert.match(server, /className="settings-actions"/);

  const css = read("src/styles.css");
  assert.match(
    css,
    /\.settings-rows\.no-dividers > \.setting-row \+ \.setting-row\s*\{[^}]*border-top:\s*0/,
  );
  assert.match(css, /\.settings-section\s*\{[^}]*gap:\s*6px/);
  assert.match(css, /\.settings-section \+ \.settings-section\s*\{[^}]*margin-top:\s*10px/);
  assert.match(css, /\.settings-section-title\s*\{[^}]*font-size:\s*calc\(13px/);
  assert.match(
    css,
    /\.settings-form-actions\s*\{[^}]*grid-template-columns:\s*minmax\(120px, 170px\) minmax\(0, 280px\)/,
  );
  assert.match(
    css,
    /\.settings-rows\.about-links \.setting-row\s*\{[^}]*grid-template-columns:\s*5\.5em/,
  );
  assert.match(css, /\.modal\.settings \.shortcut-group \+ \.shortcut-group\s*\{[^}]*margin-top:\s*12px/);
  assert.doesNotMatch(css, /\.setting-row-control-end\b/);
});
