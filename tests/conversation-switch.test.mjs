import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const appSource = () =>
  readFileSync(fileURLToPath(new URL("../src/App.tsx", import.meta.url)), "utf8");

test("conversation switch: streaming background updates stay cached", () => {
  const app = appSource();
  const start = app.indexOf("const applyMessageEvent = useCallback");
  const end = app.indexOf("const fetchMessages = useCallback");
  assert.ok(start >= 0 && end > start, "missing applyMessageEvent");
  const apply = app.slice(start, end);
  // Switching away from a running conversation must not drop its loaded page;
  // otherwise switching back shows a loading flash while deltas keep arriving.
  assert.doesNotMatch(apply, /activeIdRef\.current !== conversationId/);
  assert.match(apply, /if \("invalidate" in event\) return invalidate\(\);/);
  assert.match(apply, /if \(!prev\.loaded\[conversationId\]\) return;/);
});

test("conversation switch: active selection and history fetch react synchronously", () => {
  const app = appSource();
  // The active id is assigned during render, not in a passive effect after paint.
  assert.match(
    app,
    /activeIdRef\.current = effectiveSelectedId;[\s\S]*?const tagEditorConversation = useMemo/,
  );
  assert.doesNotMatch(
    app,
    /useEffect\(\(\) => \{\s*activeIdRef\.current = effectiveSelectedId;/,
  );
  // Selecting an unloaded conversation fetches it once; unrelated background
  // cache updates no longer recreate the `loaded` object and retrigger fetch.
  assert.match(
    app,
    /if \(!effectiveSelectedId \|\| selectedMessagesLoaded\) return;\s*void fetchMessages\(effectiveSelectedId\);\s*\}, \[effectiveSelectedId, selectedMessagesLoaded, fetchMessages\]\);/,
  );
  assert.doesNotMatch(app, /\[effectiveSelectedId, messageCache\.loaded, fetchMessages\]/);
});
