import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("new conversation keeps blockers in the body and hidden plugin fields stay inert", () => {
  const modal = read("src/components/NewConversationModal.tsx");
  assert.doesNotMatch(modal, /new-conversation-foot-status/);
  assert.doesNotMatch(modal, /Host \(Server running Harness\)/);
  assert.match(modal, /\{t\("Host"\)\}/);
  assert.match(modal, /data-blocked-reason=\{createBlockedReason\}/);
  assert.match(modal, /No available Harness on this Host/);
  assert.match(modal, /closeDisabled=\{busy\}/);
  assert.doesNotMatch(modal, /environmentHint/);
  assert.doesNotMatch(modal, /Harness runs directly in this directory/);

  const form = read("src/components/PluginConversationForm.tsx");
  assert.match(form, /className="plugin-form-error"/);
  assert.doesNotMatch(form, /plugin-form-description/);
  assert.match(form, /isPluginFormFieldVisible\(field, values\)/);
  assert.match(form, /isPluginFormFieldVisible\(field, currentValues\)/);

  const empty = read("src/components/EmptyState.tsx");
  assert.match(empty, /className="empty-column"/);
  assert.match(empty, /className="field-label empty-host-head"/);
  assert.match(empty, /className="field-hint empty-profile-status"/);
  assert.doesNotMatch(empty, /marginLeft:\s*"auto"/);
  assert.doesNotMatch(empty, /hero-tip/);
  assert.doesNotMatch(empty, /harness-side/);
});

test("modal busy state blocks every close path and dialogs use explicit semantics", () => {
  const modal = read("src/components/ui.tsx");
  assert.match(modal, /closeDisabled = false/);
  assert.match(modal, /if \(!closeDisabledRef\.current\) onCloseRef\.current\(\)/);
  assert.match(modal, /event\.target === event\.currentTarget && !closeDisabled/);
  assert.match(modal, /disabled=\{closeDisabled\}/);

  for (const [file, prop] of [
    ["ConfirmDialog.tsx", "busy"],
    ["ConversationTagsModal.tsx", "saving"],
    ["RenameConversationModal.tsx", "submitting"],
    ["NewConversationModal.tsx", "busy"],
  ]) {
    const source = read(`src/components/${file}`);
    assert.match(source, new RegExp(`closeDisabled=\\{${prop}\\}`), file);
    assert.doesNotMatch(source, /onClose=\{.*\? \(\) => \{\} : onClose\}/, file);
  }

  assert.match(read("src/components/ConversationTagsModal.tsx"), /t\("Close"\)/);
  assert.match(read("src/components/TurnUsageModal.tsx"), /footer=\{/);

  const errorBanner = read("src/components/ErrorBanner.tsx");
  assert.match(errorBanner, /error-card-head[\s\S]*?AlertTriangle/);
  assert.doesNotMatch(errorBanner, /error-kind-badge|error-code-chip|error-card-summary|error-card-hint/);
  const notifications = read("src/components/NotificationCenter.tsx");
  assert.match(notifications, /<ErrorBanner\s+compact\s+announce=\{false\}/);
  assert.match(notifications, /<PermissionCard[\s\S]*?embedded/);
  assert.match(read("src/components/PermissionCard.tsx"), /embedded = false/);
  assert.doesNotMatch(read("src/components/PermissionCard.tsx"), /perm-kind/);
  assert.match(read("src/components/ConfirmDialog.tsx"), /className="banner error" role="alert"/);
});

test("UI redo removes title tags, redundant subtitles, heavy outlines, and overly round corners", () => {
  const panel = read("src/components/PluginPanelView.tsx");
  assert.doesNotMatch(panel, /plugin-panel-description/);
  assert.doesNotMatch(panel, /plugin-panel-context/);
  assert.match(panel, /showContext/);
  assert.doesNotMatch(read("src/components/PluginSettingsPage.tsx"), /plugin-item-meta/);
  assert.doesNotMatch(read("src/components/PluginSettingsPage.tsx"), /plugin-item-id/);
  assert.doesNotMatch(read("src/components/AndroidPlugins.tsx"), /plugin-item-meta/);
  assert.doesNotMatch(read("src/App.tsx"), /error-kind-badge/);

  const tags = read("src/components/ConversationTagsModal.tsx");
  assert.doesNotMatch(tags, /No tags yet\. Type a tag/);
  assert.doesNotMatch(tags, /className="field-label"/);
  const rename = read("src/components/RenameConversationModal.tsx");
  assert.doesNotMatch(rename, /className="field-label"/);
  assert.doesNotMatch(read("src/components/PendingConversationView.tsx"), /Start a conversation with/);
  assert.doesNotMatch(read("src/components/PeerActions.tsx"), /form\.description/);

  const css = read("src/styles.css");
  assert.match(css, /--radius:\s*0\.5rem/);
  assert.match(css, /\.harness-option\.selected\s*\{[^}]*box-shadow:\s*inset 2px 0 0/);
  assert.match(css, /\.plugin-metric\s*\{[^}]*border:\s*0/);
  assert.match(css, /\.plugin-gauge\s*\{[^}]*border:\s*0/);
  assert.match(css, /\.plugin-notice\s*\{[^}]*border:\s*0/);
  assert.match(css, /\.error-card\s*\{[^}]*border:\s*0/);
  assert.match(css, /\.perm-card,\s*\.question-card\s*\{[^}]*box-shadow:\s*none/);
});
