import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = (path) =>
  readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8");

test("Pending conversation errors use the centered composer column and keep actions in the card", () => {
  const pending = source("src/components/PendingConversationView.tsx");
  assert.match(pending, /<div className="pending-conversation-notice">[\s\S]*?<div className="composer-inner">[\s\S]*?<ErrorBanner/);
  assert.doesNotMatch(pending, /<div className="composer-hint">\s*<ErrorBanner/);
  assert.match(pending, /onRetry=\{\(\) => setRefresh\(\(value\) => value \+ 1\)\}/);
});

test("Error cards stay flat: hint and original error are not nested boxes", () => {
  const card = source("src/components/ErrorBanner.tsx");
  assert.match(card, /<div className="error-card-footer">/);
  assert.match(card, /<div className="error-card-actions">/);
  const styles = source("src/styles.css");
  const hint = styles.match(/\.error-card-hint\s*\{[^}]*\}/)?.[0] || "";
  assert.doesNotMatch(hint, /(?:background|border)\s*:/);
  const detail = styles.match(/\.error-detail-pre\s*\{[^}]*\}/)?.[0] || "";
  assert.doesNotMatch(detail, /background\s*:\s*var\(--background\)/);
  assert.doesNotMatch(detail, /border\s*:\s*1px/);
});
