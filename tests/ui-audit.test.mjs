import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("new conversation footer exposes blocked reasons and hidden plugin fields stay inert", () => {
  const modal = read("src/components/NewConversationModal.tsx");
  assert.match(modal, /className="new-conversation-foot-status"/);
  assert.match(modal, /aria-describedby=\{footerStatus \? `\$\{idPrefix\}-status` : undefined\}/);
  assert.match(modal, /data-blocked-reason=\{createBlockedReason\}/);
  assert.match(modal, /No available Harness on this Host/);
  assert.match(modal, /closeDisabled=\{busy\}/);

  const form = read("src/components/PluginConversationForm.tsx");
  assert.match(form, /className="plugin-form-error"/);
  assert.match(form, /isPluginFormFieldVisible\(field, values\)/);
  assert.match(form, /isPluginFormFieldVisible\(field, currentValues\)/);

  const empty = read("src/components/EmptyState.tsx");
  assert.match(empty, /className="empty-column"/);
  assert.match(empty, /className="field-label empty-host-head"/);
  assert.match(empty, /className="field-hint empty-profile-status"/);
  assert.doesNotMatch(empty, /marginLeft:\s*"auto"/);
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
  assert.match(errorBanner, /error-card-head[\s\S]*?error-code-chip/);
  const notifications = read("src/components/NotificationCenter.tsx");
  assert.match(notifications, /<ErrorBanner\s+compact\s+announce=\{false\}/);
  assert.match(notifications, /<PermissionCard[\s\S]*?embedded/);
  assert.match(read("src/components/PermissionCard.tsx"), /embedded = false/);
  assert.match(read("src/components/ConfirmDialog.tsx"), /className="banner error" role="alert"/);
});
