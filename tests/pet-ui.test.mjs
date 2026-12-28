// Pure helpers behind the desktop pet overlay: image validation, view
// sanitization, active-pet collection, and position/bubble math. These tests
// run without React or Electron so the overlay's safety rules and bounds stay
// easy to reason about.

import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PET_ACTIONS,
  MAX_PET_IMAGE_CHARS,
  PET_BUBBLE_MAX_HEIGHT,
  PET_BUBBLE_MAX_WIDTH,
  PET_BUBBLE_MIN_WIDTH,
  PET_IMAGE_PREFIXES,
  PET_POSITION_STORAGE_PREFIX,
  PET_REFRESH_INTERVAL_MS,
  PET_VIEW_MARGIN,
  PET_VIEW_SIZE,
  clampPetPosition,
  collectActivePets,
  defaultPetPosition,
  isValidPetImage,
  normalizePetActions,
  parseStoredPetPosition,
  petBubblePlacement,
  petDisplayTitle,
  petEntryKey,
  petGlyph,
  petPositionStorageKey,
  readStoredPetPosition,
  resolvePetPosition,
  sanitizePetAccent,
  sanitizePetView,
  serializePetPosition,
  writeStoredPetPosition,
} from "../src/lib/pet.ts";

const PREFIX = "data:image/png;base64,";
const validPng = `${PREFIX}AAAA`;
const viewport = { width: 1320, height: 880 };

test("pet-ui: image validation only accepts bounded base64 image data URLs", () => {
  assert.deepEqual([...PET_IMAGE_PREFIXES], [
    "data:image/png;base64,",
    "data:image/jpeg;base64,",
    "data:image/webp;base64,",
    "data:image/gif;base64,",
    "data:image/svg+xml;base64,",
  ]);
  for (const prefix of PET_IMAGE_PREFIXES) {
    assert.equal(isValidPetImage(`${prefix}AAAA`), true, `${prefix} is accepted`);
  }
  assert.equal(isValidPetImage(`${PREFIX}AAA=`), true, "padded base64 is accepted");
  assert.equal(isValidPetImage(`${PREFIX}AA==`), true);

  for (const bad of [
    null,
    undefined,
    42,
    {},
    [],
    "",
    "https://example.com/cat.png",
    "http://example.com/cat.png",
    "javascript:alert(1)",
    "data:image/png,AAAA", // missing ;base64
    "data:image/png;base64,", // empty payload
    "data:image/bmp;base64,AAAA", // unsupported MIME
    "data:text/html;base64,AAAA", // non-image
    "data:image/png;base64,!!!!", // invalid base64 characters
    "data:image/png;base64,AAA", // truncated base64
    "data:image/png;base64,AA=A", // misplaced padding
    "data:image/png;base64,AAAA ", // trailing whitespace
    " DATA:IMAGE/PNG;base64,AAAA",
    "DATA:IMAGE/PNG;base64,AAAA",
  ]) {
    assert.equal(isValidPetImage(bad), false, `rejects ${JSON.stringify(bad)}`);
  }

  // The length limit applies to the whole data URL (about 512 KiB).
  assert.equal(MAX_PET_IMAGE_CHARS, 512 * 1024);
  const maxPayload = Math.floor((MAX_PET_IMAGE_CHARS - PREFIX.length) / 4) * 4;
  const maxUrl = `${PREFIX}${"A".repeat(maxPayload)}`;
  assert.ok(maxUrl.length <= MAX_PET_IMAGE_CHARS);
  assert.equal(isValidPetImage(maxUrl), true, "the largest fitting image is accepted");
  const tooLong = `${PREFIX}${"A".repeat(maxPayload + 4)}`;
  assert.ok(tooLong.length > MAX_PET_IMAGE_CHARS);
  assert.equal(isValidPetImage(tooLong), false, "an oversized image is ignored");
});

test("pet-ui: sanitizePetView keeps valid fields and drops unsafe ones", () => {
  const view = sanitizePetView({
    title: "  Mochi  ",
    emoji: " 🐱 ",
    image: validPng,
    speech: "  hello\nworld  ",
    accent: "#e7935b",
    actions: [
      { id: "pat", label: " Pat " },
      { id: "feed", label: "Feed" },
    ],
    hidden: false,
    unknown: "ignored",
  });
  assert.deepEqual(view, {
    title: "Mochi",
    emoji: "🐱",
    image: validPng,
    speech: "hello\nworld",
    accent: "#e7935b",
    actions: [
      { id: "pat", label: "Pat" },
      { id: "feed", label: "Feed" },
    ],
    hidden: false,
  });

  // An invalid image is ignored so the emoji / title fallback takes over.
  const fallback = sanitizePetView({
    title: "Rocket",
    emoji: "🚀",
    image: "https://example.com/cat.png",
  });
  assert.equal(fallback.image, undefined);
  assert.equal(fallback.emoji, "🚀");
  assert.equal(fallback.title, "Rocket");

  const badImageOnly = sanitizePetView({ image: "javascript:alert(1)" });
  assert.equal(badImageOnly.image, undefined);
  assert.equal(badImageOnly.emoji, undefined);

  // hidden only counts when strictly true.
  assert.equal(sanitizePetView({ hidden: true }).hidden, true);
  assert.equal(sanitizePetView({ hidden: "true" }).hidden, false);
  assert.equal(sanitizePetView({ hidden: 1 }).hidden, false);

  // Malformed input never throws.
  assert.deepEqual(sanitizePetView(null), { actions: [], hidden: false });
  assert.deepEqual(sanitizePetView("nope"), { actions: [], hidden: false });
  assert.deepEqual(sanitizePetView([]), { actions: [], hidden: false });

  // Whitespace-only or non-string text is dropped; newlines in titles collapse.
  assert.equal(sanitizePetView({ title: "   " }).title, undefined);
  assert.equal(sanitizePetView({ title: "Line\nBreak" }).title, "Line Break");
  assert.deepEqual(sanitizePetView({ title: 123, emoji: 42, speech: {} }), {
    actions: [],
    hidden: false,
  });

  // Bounded text: long fields are truncated instead of rejected.
  const long = sanitizePetView({
    title: "x".repeat(200),
    speech: "y".repeat(1200),
    emoji: "🐱".repeat(30),
  });
  assert.equal(long.title.length, 120);
  assert.ok(long.speech.length <= 1000);
  assert.ok(long.speech.endsWith("…"));
  assert.equal(Array.from(long.emoji).length, 16);
});

test("pet-ui: actions are normalized, deduped, bounded, and safe", () => {
  assert.deepEqual(normalizePetActions(null), []);
  assert.deepEqual(normalizePetActions("pat"), []);
  assert.deepEqual(
    normalizePetActions([
      { id: "pat", label: "Pat" },
      { id: "pat", label: "Duplicate" },
      { id: "", label: "No id" },
      { id: "   ", label: "Blank id" },
      { id: "nolabel" },
      { label: "missing id" },
      null,
      "string",
      { id: 42, label: "number id" },
    ]),
    [
      { id: "pat", label: "Pat" },
      { id: "nolabel", label: "nolabel" },
    ],
  );
  // Labels are trimmed/collapsed and truncated; ids are preserved.
  const [action] = normalizePetActions([{ id: " feed ", label: "  Feed\n me  " }]);
  assert.deepEqual(action, { id: " feed ", label: "Feed me" });

  const many = Array.from({ length: 12 }, (_, index) => ({
    id: `a${index}`,
    label: `Action ${index}`,
  }));
  const normalized = normalizePetActions(many);
  assert.equal(normalized.length, MAX_PET_ACTIONS);
  assert.equal(normalized.length, 8);
  assert.deepEqual(
    normalized.map((entry) => entry.id),
    ["a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7"],
  );

  // Overlong ids are skipped (the plugin could never receive them back intact).
  const longId = "i".repeat(129);
  assert.deepEqual(normalizePetActions([{ id: longId, label: "Long" }]), []);
});

test("pet-ui: accent values are filtered like declarative CSS", () => {
  assert.equal(sanitizePetAccent("#e7935b"), "#e7935b");
  assert.equal(sanitizePetAccent(" oklch(0.7 0.2 30) "), "oklch(0.7 0.2 30)");
  assert.equal(sanitizePetAccent("color-mix(in oklab, red 40%, blue)"), "color-mix(in oklab, red 40%, blue)");
  assert.equal(sanitizePetAccent(""), undefined);
  assert.equal(sanitizePetAccent("   "), undefined);
  assert.equal(sanitizePetAccent(null), undefined);
  assert.equal(sanitizePetAccent(42), undefined);
  assert.equal(sanitizePetAccent("red; background: blue"), undefined);
  assert.equal(sanitizePetAccent("url(https://evil.example/x)"), undefined);
  assert.equal(sanitizePetAccent("expression(alert(1))"), undefined);
  assert.equal(sanitizePetAccent("red\nblue"), undefined);
  assert.equal(sanitizePetAccent("x".repeat(201)), undefined);
  // Global regex state must not leak between calls.
  assert.equal(sanitizePetAccent("red"), "red");
  assert.equal(sanitizePetAccent("red\nblue"), undefined);
  assert.equal(sanitizePetAccent("#fff"), "#fff");
});

test("pet-ui: glyph and title fallbacks work for emoji, title characters and empty pets", () => {
  assert.equal(petGlyph({ emoji: "🐱", title: "Mochi" }, "Mochi"), "🐱");
  assert.equal(petGlyph({ title: "小猫" }, "小猫"), "小");
  assert.equal(petGlyph({ title: "" }, "Rocket"), "R");
  assert.equal(petGlyph({ title: "", emoji: "" }, "🚀 Rocket"), "🚀");
  assert.equal(petGlyph(null, "Mochi"), "M");
  assert.equal(petGlyph(null, ""), "");
  assert.equal(petGlyph(null, "   "), "");
  assert.equal(petGlyph({ title: "\n" }, ""), "");

  assert.equal(petDisplayTitle({ title: "View Title" }, { id: "pet", title: "Meta" }, "Plugin"), "View Title");
  assert.equal(petDisplayTitle(null, { id: "pet", title: "Meta" }, "Plugin"), "Meta");
  assert.equal(petDisplayTitle(null, { id: "pet", title: "" }, "Plugin"), "pet");
  assert.equal(petDisplayTitle(null, null, "Plugin"), "Plugin");
  assert.equal(petDisplayTitle(null, null, null), "");
});

function plugin(overrides = {}) {
  return {
    id: "official.pets",
    name: "Pets",
    version: "0.1.0",
    description: "",
    source: "official",
    dir: "/plugins/pets",
    apiVersion: 1,
    permissions: [],
    enabled: true,
    panels: [],
    valid: true,
    status: "active",
    error: null,
    ...overrides,
  };
}

test("pet-ui: only enabled, active plugins contribute pets", () => {
  const active = plugin({
    pets: [
      { id: "mochi", title: "Mochi", description: "A cat" },
      { id: "ghost", title: "", description: "" },
      null,
      { id: "" },
      { title: "no id" },
    ],
  });
  const disabled = plugin({
    id: "official.disabled",
    enabled: false,
    pets: [{ id: "hidden-pet", title: "Hidden" }],
  });
  const failed = plugin({
    id: "official.failed",
    status: "failed",
    pets: [{ id: "broken-pet", title: "Broken" }],
  });
  const loading = plugin({
    id: "official.loading",
    status: "loading",
    pets: [{ id: "loading-pet", title: "Loading" }],
  });
  const noPets = plugin({ id: "official.empty" });

  const collected = collectActivePets([failed, disabled, active, loading, noPets]);
  assert.deepEqual(
    collected.map((entry) => `${entry.pluginId}:${entry.pet.id}`),
    ["official.pets:mochi", "official.pets:ghost"],
  );
  assert.equal(collected[0].pluginName, "Pets");
  assert.deepEqual(collected[0].pet, {
    id: "mochi",
    title: "Mochi",
    description: "A cat",
  });
  // Metadata fallbacks keep a usable title/description for the renderer.
  assert.deepEqual(collected[1].pet, { id: "ghost", title: "ghost", description: "" });

  assert.deepEqual(collectActivePets(null), []);
  assert.deepEqual(collectActivePets(undefined), []);
  assert.deepEqual(collectActivePets([]), []);
  assert.deepEqual(collectActivePets([plugin({ enabled: "yes" })]), []);
});

test("pet-ui: storage keys include both plugin and pet ids", () => {
  assert.equal(petPositionStorageKey("official.pets", "mochi"), "acp-remote-pet-position:official.pets:mochi");
  assert.ok(petPositionStorageKey("official.pets", "mochi").includes("official.pets"));
  assert.ok(petPositionStorageKey("official.pets", "mochi").includes("mochi"));
  assert.notEqual(
    petPositionStorageKey("official.pets", "mochi"),
    petPositionStorageKey("official.pets", "ghost"),
  );
  assert.ok(petPositionStorageKey("official.pets", "mochi").startsWith(PET_POSITION_STORAGE_PREFIX));
  assert.equal(petEntryKey("official.pets", "mochi"), "official.pets:mochi");
});

test("pet-ui: saved positions round-trip and malformed values are ignored", () => {
  assert.equal(serializePetPosition({ x: 10.4, y: 20.6 }), '{"x":10,"y":21}');
  assert.deepEqual(parseStoredPetPosition('{"x":120,"y":340}'), { x: 120, y: 340 });
  assert.deepEqual(parseStoredPetPosition('{"x":-5,"y":0}'), { x: -5, y: 0 });

  for (const bad of [
    null,
    undefined,
    "",
    "not json",
    "[]",
    "null",
    '{"x":"10","y":20}',
    '{"x":10}',
    '{"y":20}',
    '{"x":null,"y":20}',
    '{"x":10,"y":20,"z":30}', // extra fields are ignored, not rejected
  ]) {
    if (bad === '{"x":10,"y":20,"z":30}') {
      assert.deepEqual(parseStoredPetPosition(bad), { x: 10, y: 20 });
    } else {
      assert.equal(parseStoredPetPosition(bad), null, `rejects ${JSON.stringify(bad)}`);
    }
  }

  const map = new Map();
  const storage = {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
  };
  writeStoredPetPosition(storage, "official.pets", "mochi", { x: 10.4, y: 20.6 });
  assert.equal(
    map.get("acp-remote-pet-position:official.pets:mochi"),
    '{"x":10,"y":21}',
  );
  assert.deepEqual(readStoredPetPosition(storage, "official.pets", "mochi"), { x: 10, y: 21 });
  assert.equal(readStoredPetPosition(storage, "official.pets", "ghost"), null);
  assert.equal(readStoredPetPosition(null, "official.pets", "mochi"), null);

  const brokenStorage = {
    getItem: () => {
      throw new Error("storage disabled");
    },
    setItem: () => {
      throw new Error("quota exceeded");
    },
  };
  assert.equal(readStoredPetPosition(brokenStorage, "official.pets", "mochi"), null);
  assert.doesNotThrow(() =>
    writeStoredPetPosition(brokenStorage, "official.pets", "mochi", { x: 1, y: 2 }),
  );
});

test("pet-ui: positions stay inside the window and stagger from the bottom-right", () => {
  const first = defaultPetPosition(0, viewport);
  assert.deepEqual(first, {
    x: viewport.width - PET_VIEW_MARGIN - PET_VIEW_SIZE,
    y: viewport.height - PET_VIEW_MARGIN - PET_VIEW_SIZE,
  });
  const second = defaultPetPosition(1, viewport);
  const third = defaultPetPosition(2, viewport);
  assert.deepEqual(second, {
    x: first.x - (PET_VIEW_SIZE + 8),
    y: first.y - 20,
  });
  assert.deepEqual(third, {
    x: second.x - (PET_VIEW_SIZE + 8),
    y: second.y - 20,
  });
  for (const position of [first, second, third]) {
    assert.ok(position.x >= PET_VIEW_MARGIN);
    assert.ok(position.y >= PET_VIEW_MARGIN);
    assert.ok(position.x + PET_VIEW_SIZE <= viewport.width - PET_VIEW_MARGIN);
    assert.ok(position.y + PET_VIEW_SIZE <= viewport.height - PET_VIEW_MARGIN);
  }
  // Negative / fractional / malformed indices behave like the first slot.
  assert.deepEqual(defaultPetPosition(-1, viewport), first);
  assert.deepEqual(defaultPetPosition(Number.NaN, viewport), first);

  // Many pets in a narrow window are clamped instead of escaping the viewport.
  const narrow = { width: 320, height: 640 };
  for (let index = 0; index < 8; index += 1) {
    const position = defaultPetPosition(index, narrow);
    assert.ok(position.x >= PET_VIEW_MARGIN);
    assert.ok(position.x + PET_VIEW_SIZE <= narrow.width - PET_VIEW_MARGIN);
    assert.ok(position.y >= PET_VIEW_MARGIN);
    assert.ok(position.y + PET_VIEW_SIZE <= narrow.height - PET_VIEW_MARGIN);
  }
  // Once the staggered row runs out of room, pets stack at the left margin.
  assert.equal(defaultPetPosition(3, narrow).x, PET_VIEW_MARGIN);
});

test("pet-ui: clamping handles drags beyond edges, tiny windows and bad input", () => {
  const inBounds = { x: 300, y: 200 };
  assert.deepEqual(clampPetPosition(inBounds, viewport), inBounds);
  assert.deepEqual(clampPetPosition({ x: -50, y: -50 }, viewport), {
    x: PET_VIEW_MARGIN,
    y: PET_VIEW_MARGIN,
  });
  assert.deepEqual(clampPetPosition({ x: 5000, y: 5000 }, viewport), {
    x: viewport.width - PET_VIEW_MARGIN - PET_VIEW_SIZE,
    y: viewport.height - PET_VIEW_MARGIN - PET_VIEW_SIZE,
  });
  assert.deepEqual(clampPetPosition({ x: 10.4, y: 20.6 }, viewport), { x: 16, y: 21 });
  assert.deepEqual(clampPetPosition({ x: Number.NaN, y: 20 }, viewport), {
    x: PET_VIEW_MARGIN,
    y: 20,
  });
  // A viewport smaller than the pet still yields a valid left/top margin pair.
  assert.deepEqual(clampPetPosition({ x: 50, y: 50 }, { width: 40, height: 40 }), {
    x: PET_VIEW_MARGIN,
    y: PET_VIEW_MARGIN,
  });
});

test("pet-ui: restoring a position uses saved spots and re-clamps after resizing", () => {
  const stored = { x: 900, y: 700 };
  assert.deepEqual(
    resolvePetPosition({ stored, index: 2, viewport }),
    stored,
    "in-bounds saved position wins over the default",
  );

  // Window shrank: the saved position is clamped into the new viewport.
  const small = { width: 500, height: 400 };
  assert.deepEqual(resolvePetPosition({ stored, index: 2, viewport: small }), {
    x: small.width - PET_VIEW_MARGIN - PET_VIEW_SIZE,
    y: small.height - PET_VIEW_MARGIN - PET_VIEW_SIZE,
  });

  // No saved position: the staggered default is used.
  assert.deepEqual(
    resolvePetPosition({ stored: null, index: 1, viewport }),
    defaultPetPosition(1, viewport),
  );
  // Malformed stored coordinates also fall back to the default.
  assert.deepEqual(
    resolvePetPosition({ stored: { x: Number.NaN, y: 10 }, index: 0, viewport }),
    defaultPetPosition(0, viewport),
  );

  // Simulated resize: every saved position is clamped by clampPetPosition.
  const saved = [
    { x: 1200, y: 800 },
    { x: 20, y: 20 },
  ];
  const resized = { width: 800, height: 600 };
  const clamped = saved.map((position) => clampPetPosition(position, resized));
  assert.deepEqual(clamped, [
    { x: resized.width - PET_VIEW_MARGIN - PET_VIEW_SIZE, y: resized.height - PET_VIEW_MARGIN - PET_VIEW_SIZE },
    { x: 20, y: 20 },
  ]);
});

test("pet-ui: the speech bubble grows toward the window center and never overflows", () => {
  const bottomRight = defaultPetPosition(0, viewport);
  const placement = petBubblePlacement(bottomRight, viewport);
  assert.equal(placement.side, "left");
  assert.equal(placement.anchor, "bottom");
  assert.equal(placement.maxWidth, PET_BUBBLE_MAX_WIDTH);
  assert.equal(placement.maxHeight, PET_BUBBLE_MAX_HEIGHT);
  assert.ok(bottomRight.x - 8 - placement.maxWidth >= 0, "left bubble fits inside the window");
  assert.ok(bottomRight.y + PET_VIEW_SIZE - placement.maxHeight >= 0, "bottom-aligned bubble fits");

  const topLeft = { x: PET_VIEW_MARGIN, y: PET_VIEW_MARGIN };
  const topLeftPlacement = petBubblePlacement(topLeft, viewport);
  assert.equal(topLeftPlacement.side, "right");
  assert.equal(topLeftPlacement.anchor, "top");
  assert.equal(topLeftPlacement.maxWidth, PET_BUBBLE_MAX_WIDTH);
  assert.ok(topLeft.x + PET_VIEW_SIZE + 8 + topLeftPlacement.maxWidth <= viewport.width);
  assert.ok(topLeft.y + topLeftPlacement.maxHeight <= viewport.height);

  // In a narrow window the bubble shrinks to the available side space.
  const narrow = { width: 320, height: 640 };
  const center = { x: 124, y: 284 };
  const narrowPlacement = petBubblePlacement(center, narrow);
  assert.equal(narrowPlacement.side, "left");
  assert.ok(narrowPlacement.maxWidth <= PET_BUBBLE_MAX_WIDTH);
  assert.ok(narrowPlacement.maxWidth >= PET_BUBBLE_MIN_WIDTH);
  assert.ok(center.x - 8 - narrowPlacement.maxWidth >= 0);
  assert.ok(narrowPlacement.maxHeight <= PET_BUBBLE_MAX_HEIGHT);
  assert.ok(center.y + PET_VIEW_SIZE - narrowPlacement.maxHeight >= 0);

  // Malformed coordinates never produce NaN bounds.
  const malformed = petBubblePlacement({ x: Number.NaN, y: Number.NaN }, narrow);
  assert.ok(Number.isFinite(malformed.maxWidth));
  assert.ok(Number.isFinite(malformed.maxHeight));
});

test("pet-ui: overlay refresh cadence is about ten seconds", () => {
  assert.equal(PET_REFRESH_INTERVAL_MS, 10_000);
  assert.equal(PET_REFRESH_INTERVAL_MS, 10 * 1000);
});
