// Renderer-side ACP form elicitation logic: schema normalization, draft
// initialization and turning the draft into ACP `content`.
import test from "node:test";
import assert from "node:assert/strict";
import { getLocale, setLocale } from "../src/lib/i18n.ts";
import {
  buildQuestionContent,
  initialQuestionDraft,
  normalizeQuestion,
  normalizeQuestionSchema,
} from "../src/lib/questions.ts";

function withLocale(locale) {
  const previous = getLocale();
  setLocale(locale);
  return () => setLocale(previous);
}

function field(overrides = {}) {
  return {
    name: "field",
    title: "Field",
    description: null,
    kind: "string",
    required: false,
    options: [],
    min: null,
    max: null,
    defaultValue: undefined,
    ...overrides,
  };
}

test("questions logic: normalizeQuestionSchema tolerates malformed schemas and properties", () => {
  for (const schema of [undefined, null, "text", 42, true, [], ["properties"], {}, { properties: null }]) {
    assert.deepEqual(normalizeQuestionSchema(schema), { fields: [] });
  }
  assert.deepEqual(normalizeQuestionSchema({ properties: [] }), { fields: [] });
  assert.deepEqual(normalizeQuestionSchema({ properties: "nope" }), { fields: [] });
  assert.deepEqual(
    normalizeQuestionSchema({
      properties: { valid: { type: "string" }, nullEntry: null, textEntry: "value", arrayEntry: [], numEntry: 7 },
    }),
    {
      fields: [
        {
          name: "valid",
          title: "valid",
          description: null,
          kind: "string",
          required: false,
          options: [],
          min: null,
          max: null,
          defaultValue: undefined,
        },
      ],
    },
  );
});

test("questions logic: normalizes field kinds, metadata, required flags and numeric bounds", () => {
  const form = normalizeQuestionSchema({
    required: ["text", 123, null, "flag", false],
    properties: {
      text: { type: "string", title: "  Name  ", description: "  Describe  " },
      count: { type: "number", minimum: 0, maximum: 10.5, default: 2 },
      whole: { type: "integer", minimum: -3, maximum: 3 },
      flag: { type: "boolean", default: true },
      list: { type: "array" },
      freeform: {},
      objectLike: { type: "object" },
      nullable: { type: ["string", "null"] },
      numericType: { type: 7, title: "" },
      badBounds: { type: "number", minimum: "1", maximum: Infinity },
      unnamedNumber: { type: "number", minimum: NaN },
      withDefault: { type: "string", default: "hello" },
      omittedType: { title: "No type", description: 5 },
    },
  });

  assert.deepEqual(
    form.fields.map((entry) => entry.name),
    [
      "text",
      "count",
      "whole",
      "flag",
      "list",
      "freeform",
      "objectLike",
      "nullable",
      "numericType",
      "badBounds",
      "unnamedNumber",
      "withDefault",
      "omittedType",
    ],
  );

  const byName = Object.fromEntries(form.fields.map((entry) => [entry.name, entry]));
  assert.equal(byName.text.title, "  Name  ");
  assert.equal(byName.text.description, "  Describe  ");
  assert.equal(byName.text.required, true);
  assert.equal(byName.text.kind, "string");

  assert.equal(byName.count.kind, "number");
  assert.equal(byName.count.min, 0);
  assert.equal(byName.count.max, 10.5);
  assert.equal(byName.count.defaultValue, 2);
  assert.equal(byName.count.required, false);

  assert.equal(byName.whole.kind, "integer");
  assert.equal(byName.whole.min, -3);
  assert.equal(byName.whole.max, 3);
  assert.equal(byName.flag.kind, "boolean");
  assert.equal(byName.flag.required, true);
  assert.equal(byName.flag.defaultValue, true);
  assert.equal(byName.list.kind, "array");

  // Missing/blank titles fall back to the property name; other description
  // values become null. Unknown string types are rendered as JSON, while a
  // non-string type falls back to string.
  assert.equal(byName.freeform.kind, "string");
  assert.equal(byName.freeform.title, "freeform");
  assert.equal(byName.freeform.description, null);
  assert.equal(byName.objectLike.kind, "json");
  assert.equal(byName.nullable.kind, "string");
  assert.equal(byName.numericType.title, "numericType");
  assert.equal(byName.badBounds.min, null);
  assert.equal(byName.badBounds.max, null);
  assert.equal(byName.unnamedNumber.min, null);
  assert.equal(byName.withDefault.defaultValue, "hello");
  assert.equal(byName.omittedType.title, "No type");
  assert.equal(byName.omittedType.description, null);
});

test("questions logic: normalizes enum, oneOf and anyOf options with deduplication", () => {
  const form = normalizeQuestionSchema({
    properties: {
      color: {
        type: "string",
        enum: ["red", "", "blue", "red", 7, "green"],
        oneOf: [
          { const: "blue", title: "Blue duplicate" },
          { const: "purple", title: "Purple", description: "Violet" },
          { const: "", title: "empty" },
          { title: "no value" },
          { value: "violet", title: "Violet value", description: "desc" },
          { value: 5, title: "numeric" },
        ],
        anyOf: [
          { const: "red", title: "duplicate red" },
          { value: "cyan", title: "  Cyan  ", description: " " },
          { const: "amber" },
        ],
      },
      choiceOnly: {
        type: "string",
        oneOf: [
          { value: "one" },
          { value: "two", title: "", description: 9 },
          { const: "const-wins", value: "ignored", title: "Const wins" },
        ],
      },
      multi: {
        type: "array",
        enum: ["ignored"],
        items: {
          enum: ["a", "b"],
          oneOf: [
            { const: "c", title: "C" },
            { value: "a", title: "A duplicate" },
          ],
        },
      },
      arrayWithoutItems: { type: "array" },
      numberWithEnum: { type: "number", enum: ["1", "2"] },
      booleanWithEnum: { type: "boolean", enum: ["yes", "no"] },
    },
  });
  const byName = Object.fromEntries(form.fields.map((entry) => [entry.name, entry]));

  assert.deepEqual(byName.color.options, [
    { value: "red", label: "red", description: null },
    { value: "blue", label: "blue", description: null },
    { value: "green", label: "green", description: null },
    { value: "purple", label: "Purple", description: "Violet" },
    { value: "violet", label: "Violet value", description: "desc" },
    { value: "cyan", label: "  Cyan  ", description: null },
    { value: "amber", label: "amber", description: null },
  ]);
  assert.deepEqual(byName.choiceOnly.options, [
    { value: "one", label: "one", description: null },
    { value: "two", label: "two", description: null },
    { value: "const-wins", label: "Const wins", description: null },
  ]);
  assert.deepEqual(byName.multi.options, [
    { value: "a", label: "a", description: null },
    { value: "b", label: "b", description: null },
    { value: "c", label: "C", description: null },
  ]);
  assert.deepEqual(byName.arrayWithoutItems.options, []);
  assert.deepEqual(byName.numberWithEnum.options, []);
  assert.deepEqual(byName.booleanWithEnum.options, []);
});

test("questions logic: normalizeQuestion uses requestedSchema", () => {
  const form = normalizeQuestion({
    requestedSchema: {
      required: ["name"],
      properties: {
        name: { type: "string", title: "Your name", description: "Shown on the form" },
        tags: { type: "array", items: { enum: ["a", "b"] } },
      },
    },
  });
  assert.deepEqual(form.fields, [
    {
      name: "name",
      title: "Your name",
      description: "Shown on the form",
      kind: "string",
      required: true,
      options: [],
      min: null,
      max: null,
      defaultValue: undefined,
    },
    {
      name: "tags",
      title: "tags",
      description: null,
      kind: "array",
      required: false,
      options: [
        { value: "a", label: "a", description: null },
        { value: "b", label: "b", description: null },
      ],
      min: null,
      max: null,
      defaultValue: undefined,
    },
  ]);
  assert.deepEqual(normalizeQuestion({}), { fields: [] });
  assert.deepEqual(normalizeQuestion({ requestedSchema: "invalid" }), { fields: [] });
});

test("questions logic: initialQuestionDraft applies typed defaults", () => {
  const draft = initialQuestionDraft([
    field({ name: "boolTrue", kind: "boolean", defaultValue: true }),
    field({ name: "boolTruthy", kind: "boolean", defaultValue: "yes" }),
    field({ name: "boolMissing", kind: "boolean" }),
    field({
      name: "multiKnown",
      kind: "array",
      options: [
        { value: "a", label: "a", description: null },
        { value: "b", label: "b", description: null },
      ],
      defaultValue: ["a", "z", "b", "a", 2],
    }),
    field({
      name: "multiInvalid",
      kind: "array",
      options: [{ value: "a", label: "a", description: null }],
      defaultValue: "a",
    }),
    field({ name: "lines", kind: "array", defaultValue: ["line1", "line2", 5] }),
    field({ name: "linesInvalid", kind: "array", defaultValue: "line1" }),
    field({ name: "number", kind: "number", defaultValue: 3.5 }),
    field({ name: "numberZero", kind: "integer", defaultValue: 0 }),
    field({ name: "numberString", kind: "number", defaultValue: "3" }),
    field({ name: "numberNaN", kind: "number", defaultValue: NaN }),
    field({
      name: "enumValid",
      kind: "string",
      options: [
        { value: "a", label: "a", description: null },
        { value: "b", label: "b", description: null },
      ],
      defaultValue: "b",
    }),
    field({
      name: "enumInvalid",
      kind: "string",
      options: [{ value: "a", label: "a", description: null }],
      defaultValue: "z",
    }),
    field({ name: "plain", defaultValue: "text" }),
    field({ name: "plainInvalid", defaultValue: false }),
    field({ name: "jsonMissing", kind: "json" }),
    field({ name: "jsonNull", kind: "json", defaultValue: null }),
    field({ name: "jsonObject", kind: "json", defaultValue: { a: [1] } }),
    field({ name: "jsonString", kind: "json", defaultValue: "hi" }),
    field({ name: "jsonNumber", kind: "json", defaultValue: 5 }),
    field({ name: "jsonFalse", kind: "json", defaultValue: false }),
  ]);

  assert.deepEqual(draft, {
    boolTrue: true,
    boolTruthy: false,
    boolMissing: false,
    multiKnown: ["a", "b", "a"],
    multiInvalid: [],
    lines: "line1\nline2",
    linesInvalid: "",
    number: "3.5",
    numberZero: "0",
    numberString: "",
    numberNaN: "",
    enumValid: "b",
    enumInvalid: "",
    plain: "text",
    plainInvalid: "",
    jsonMissing: "",
    jsonNull: "null",
    jsonObject: '{"a":[1]}',
    jsonString: '"hi"',
    jsonNumber: "5",
    jsonFalse: "false",
  });
});

test("questions logic: buildQuestionContent validates strings, enums and booleans", () => {
  const restore = withLocale("en");
  try {
    const fields = [
      field({ name: "name", title: "Name", required: true }),
      field({ name: "note", title: "Note" }),
      field({
        name: "choice",
        title: "Choice",
        required: true,
        options: [
          { value: "a", label: "A", description: null },
          { value: "b", label: "B", description: null },
        ],
      }),
      field({
        name: "optionalChoice",
        title: "Optional choice",
        options: [{ value: "x", label: "X", description: null }],
      }),
      field({ name: "flag", title: "Flag", kind: "boolean" }),
      field({ name: "subscribe", title: "Subscribe", kind: "boolean" }),
    ];

    assert.deepEqual(buildQuestionContent(fields, { name: "   " }), {
      ok: false,
      error: 'Please answer "Name" first',
    });
    assert.deepEqual(buildQuestionContent(fields, { name: "  Ada  ", flag: true }), {
      ok: false,
      error: 'Please answer "Choice" first',
    });
    assert.deepEqual(
      buildQuestionContent(fields, {
        name: "  Ada  ",
        note: "   ",
        choice: "b",
        optionalChoice: "",
        flag: true,
        subscribe: false,
      }),
      {
        ok: true,
        content: { name: "Ada", choice: "b", flag: true, subscribe: false },
      },
    );
    // Optional fields are omitted when unset; a boolean with no draft value
    // still resolves to false instead of being dropped.
    assert.deepEqual(
      buildQuestionContent(fields, { name: "Ada", choice: "a" }),
      {
        ok: true,
        content: { name: "Ada", choice: "a", flag: false, subscribe: false },
      },
    );
    assert.deepEqual(buildQuestionContent([], {}), { ok: true, content: {} });
  } finally {
    restore();
  }
});

test("questions logic: buildQuestionContent parses numbers, integers and bounds", () => {
  const restore = withLocale("en");
  try {
    const amount = field({ name: "amount", title: "Amount", kind: "number", min: 1, max: 10, required: true });
    const count = field({ name: "count", title: "Count", kind: "integer", required: true });
    const optionalNumber = field({ name: "optional", title: "Optional", kind: "number" });
    const minOnly = field({ name: "minOnly", title: "Min only", kind: "number", min: 1 });
    const maxOnly = field({ name: "maxOnly", title: "Max only", kind: "number", max: 5 });
    const fields = [amount, count, optionalNumber, minOnly, maxOnly];

    assert.deepEqual(buildQuestionContent(fields, {}), {
      ok: false,
      error: 'Please answer "Amount" first',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: " 2.5 ", count: " 3 " }), {
      ok: true,
      content: { amount: 2.5, count: 3 },
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "1", count: "10", optional: " 4.25 " }), {
      ok: true,
      content: { amount: 1, count: 10, optional: 4.25 },
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "abc", count: "3" }), {
      ok: false,
      error: '"Amount" must be a number',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "Infinity", count: "3" }), {
      ok: false,
      error: '"Amount" must be a number',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "2", count: "3.5" }), {
      ok: false,
      error: '"Count" must be an integer',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "2", count: "abc" }), {
      ok: false,
      error: '"Count" must be an integer',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "0.9", count: "3" }), {
      ok: false,
      error: '"Amount" must be between 1 and 10',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "10.1", count: "3" }), {
      ok: false,
      error: '"Amount" must be between 1 and 10',
    });
    assert.deepEqual(buildQuestionContent(fields, { amount: "2", count: "3", optional: "  " }), {
      ok: true,
      content: { amount: 2, count: 3 },
    });
    assert.deepEqual(buildQuestionContent([minOnly], { minOnly: "0" }), {
      ok: false,
      error: '"Min only" must be between 1 and ∞',
    });
    assert.deepEqual(buildQuestionContent([maxOnly], { maxOnly: "6" }), {
      ok: false,
      error: '"Max only" must be between -∞ and 5',
    });
  } finally {
    restore();
  }
});

test("questions logic: buildQuestionContent validates arrays and JSON fields", () => {
  const restore = withLocale("en");
  try {
    const options = [
      { value: "a", label: "A", description: null },
      { value: "b", label: "B", description: null },
      { value: "c", label: "C", description: null },
    ];
    const fields = [
      field({ name: "tags", title: "Tags", kind: "array", options, required: true }),
      field({ name: "optionalTags", title: "Optional tags", kind: "array", options }),
      field({ name: "lines", title: "Lines", kind: "array", required: true }),
      field({ name: "optionalLines", title: "Optional lines", kind: "array" }),
      field({ name: "payload", title: "Payload", kind: "json", required: true }),
      field({ name: "optionalJson", title: "Optional JSON", kind: "json" }),
    ];

    assert.deepEqual(buildQuestionContent(fields, { tags: [], lines: "x", payload: "{}" }), {
      ok: false,
      error: 'Please answer "Tags" first',
    });
    assert.deepEqual(
      buildQuestionContent(fields, { tags: ["c", "a", "a", "", 3, "b"], lines: "x", payload: "{}" }),
      {
        ok: true,
        content: { tags: ["c", "a", "b"], lines: ["x"], payload: {} },
      },
    );
    assert.deepEqual(buildQuestionContent(fields, { tags: ["a"], lines: " \r\n\n ", payload: "{}" }), {
      ok: false,
      error: 'Please answer "Lines" first',
    });
    assert.deepEqual(
      buildQuestionContent(fields, {
        tags: ["a"],
        optionalTags: [],
        lines: "  one \r\n two\n\n three  ",
        optionalLines: "  \n ",
        payload: ' {"a":1} ',
        optionalJson: "  ",
      }),
      {
        ok: true,
        content: { tags: ["a"], lines: ["one", "two", "three"], payload: { a: 1 } },
      },
    );
    assert.deepEqual(
      buildQuestionContent(
        [field({ name: "payload", title: "Payload", kind: "json" })],
        { payload: "{bad" },
      ),
      { ok: false, error: '"Payload" must be valid JSON' },
    );
    assert.deepEqual(
      buildQuestionContent(
        [field({ name: "payload", title: "Payload", kind: "json" })],
        { payload: "  " },
      ),
      { ok: true, content: {} },
    );
    const jsonField = [field({ name: "data", title: "Data", kind: "json" })];
    for (const [text, expected] of [
      ["[1,2]", [1, 2]],
      ['"text"', "text"],
      ["42", 42],
      ["null", null],
      ["false", false],
    ]) {
      assert.deepEqual(buildQuestionContent(jsonField, { data: text }), {
        ok: true,
        content: { data: expected },
      });
    }
  } finally {
    restore();
  }
});

test("questions logic: localized validation errors for en and zh-CN", () => {
  const missing = [field({ name: "a", title: "Title", required: true })];
  const numField = field({ name: "n", title: "Num", kind: "number", min: 1, max: 10, required: true });
  const intField = field({ name: "i", title: "Int", kind: "integer", required: true });
  const jsonField = field({ name: "d", title: "Data", kind: "json", required: true });

  const cases = [
    ["en", 'Please answer "Title" first', () => buildQuestionContent(missing, {})],
    ["en", '"Num" must be between 1 and 10', () => buildQuestionContent([numField], { n: "0" })],
    ["en", '"Num" must be a number', () => buildQuestionContent([numField], { n: "abc" })],
    ["en", '"Int" must be an integer', () => buildQuestionContent([intField], { i: "1.5" })],
    ["en", '"Data" must be valid JSON', () => buildQuestionContent([jsonField], { d: "{" })],
    ["zh-CN", "请先回答「Title」", () => buildQuestionContent(missing, {})],
    ["zh-CN", "「Num」需要介于 1 和 10 之间", () => buildQuestionContent([numField], { n: "11" })],
    ["zh-CN", "「Num」需要是数字", () => buildQuestionContent([numField], { n: "abc" })],
    ["zh-CN", "「Int」需要是整数", () => buildQuestionContent([intField], { i: "1.5" })],
    ["zh-CN", "「Data」需要是合法的 JSON", () => buildQuestionContent([jsonField], { d: "{" })],
  ];

  for (const [locale, expected, run] of cases) {
    const restore = withLocale(locale);
    try {
      assert.deepEqual(run(), { ok: false, error: expected }, `${locale}: ${expected}`);
    } finally {
      restore();
    }
  }
});
