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

test("Pending conversation errors pass structured errorInfo and code to the shared error card", () => {
  const pending = source("src/components/PendingConversationView.tsx");
  assert.match(pending, /import type \{ ErrorInfo \} from "\.\.\/\.\.\/electron\/lib\/error-info\.mjs"/);
  assert.match(pending, /setOptionErrorInfo\(result\.errorInfo \?\? null\)/);
  assert.match(
    pending,
    /<ErrorBanner[\s\S]*?errorCode=\{optionErrorInfo\?\.code \?\? null\}[\s\S]*?info=\{optionErrorInfo\}/,
  );
  assert.match(pending, /isHarnessCredentialError\(optionError, optionErrorInfo\)/);
  const banner = source("src/components/ErrorBanner.tsx");
  assert.match(banner, /if \(info\?\.kind === "auth"\) return true;/);
});

test("Conversation view disables Continue when automatic continuation is unavailable", () => {
  const conversation = source("src/components/ConversationView.tsx");
  assert.match(conversation, /conversation\.continuationUnavailable === true/);
  assert.match(conversation, /conversation\.errorInfo\?\.kind === "continuation-unavailable"/);
  assert.match(conversation, /const canContinue =[\s\S]*?!continuationUnavailable/);
});
