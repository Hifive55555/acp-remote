// Normalize ACP form elicitation (`requestedSchema`) into renderable question
// fields and turn the UI draft back into the ACP `content` object.

import { t } from "./i18n.ts";
import type { PendingQuestion } from "./types";

export type QuestionOption = {
  value: string;
  label: string;
  description: string | null;
};

export type QuestionFieldKind = "string" | "number" | "integer" | "boolean" | "array" | "json";

export type QuestionField = {
  name: string;
  title: string;
  description: string | null;
  kind: QuestionFieldKind;
  required: boolean;
  /** Enum choices for a string (single-select) or array (multi-select) field. */
  options: QuestionOption[];
  min: number | null;
  max: number | null;
  defaultValue: unknown;
};

export type NormalizedQuestionForm = {
  fields: QuestionField[];
};

export type QuestionDraftValue = string | string[] | boolean;
export type QuestionDraft = Record<string, QuestionDraftValue>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function numberOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readOptions(raw: unknown): QuestionOption[] {
  if (!isRecord(raw)) return [];
  const options: QuestionOption[] = [];
  const seen = new Set<string>();
  const push = (value: string, label: unknown, description: unknown) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    options.push({
      value,
      label: typeof label === "string" && label.trim() !== "" ? label : value,
      description: typeof description === "string" && description.trim() !== "" ? description : null,
    });
  };
  if (Array.isArray(raw.enum)) {
    for (const item of raw.enum) {
      if (typeof item === "string") push(item, item, null);
    }
  }
  for (const key of ["oneOf", "anyOf"]) {
    const list = raw[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item)) continue;
      const value =
        typeof item.const === "string"
          ? item.const
          : typeof item.value === "string"
            ? item.value
            : null;
      if (value === null) continue;
      push(value, item.title, item.description);
    }
  }
  return options;
}

export function normalizeQuestionSchema(schema: unknown): NormalizedQuestionForm {
  const root = isRecord(schema) ? schema : {};
  const properties = isRecord(root.properties) ? root.properties : {};
  const required = new Set(
    Array.isArray(root.required) ? root.required.filter((name): name is string => typeof name === "string") : [],
  );
  const fields: QuestionField[] = [];
  for (const [name, rawValue] of Object.entries(properties)) {
    if (!isRecord(rawValue)) continue;
    const rawType = typeof rawValue.type === "string" ? rawValue.type : "string";
    const kind: QuestionFieldKind =
      rawType === "string" ||
      rawType === "number" ||
      rawType === "integer" ||
      rawType === "boolean" ||
      rawType === "array"
        ? rawType
        : "json";
    const options =
      kind === "string"
        ? readOptions(rawValue)
        : kind === "array"
          ? readOptions(rawValue.items)
          : [];
    fields.push({
      name,
      title: textOrNull(rawValue.title) ?? name,
      description: textOrNull(rawValue.description),
      kind,
      required: required.has(name),
      options,
      min: numberOf(rawValue.minimum),
      max: numberOf(rawValue.maximum),
      defaultValue: rawValue.default,
    });
  }
  return { fields };
}

export function normalizeQuestion(question: PendingQuestion): NormalizedQuestionForm {
  return normalizeQuestionSchema(question.requestedSchema);
}

export function initialQuestionDraft(fields: QuestionField[]): QuestionDraft {
  const draft: QuestionDraft = {};
  for (const field of fields) {
    const def = field.defaultValue;
    if (field.kind === "boolean") {
      draft[field.name] = typeof def === "boolean" ? def : false;
    } else if (field.kind === "array") {
      if (field.options.length > 0) {
        draft[field.name] = Array.isArray(def)
          ? def.filter((item): item is string => typeof item === "string" && field.options.some((o) => o.value === item))
          : [];
      } else {
        draft[field.name] = Array.isArray(def)
          ? def.filter((item): item is string => typeof item === "string").join("\n")
          : "";
      }
    } else if (field.kind === "number" || field.kind === "integer") {
      draft[field.name] = typeof def === "number" && Number.isFinite(def) ? String(def) : "";
    } else if (field.kind === "string" && field.options.length > 0) {
      draft[field.name] =
        typeof def === "string" && field.options.some((o) => o.value === def) ? def : "";
    } else if (field.kind === "json") {
      draft[field.name] = def === undefined ? "" : JSON.stringify(def);
    } else {
      draft[field.name] = typeof def === "string" ? def : "";
    }
  }
  return draft;
}

export type BuildContentResult =
  | { ok: true; content: Record<string, unknown> }
  | { ok: false; error: string };

export function buildQuestionContent(fields: QuestionField[], draft: QuestionDraft): BuildContentResult {
  const content: Record<string, unknown> = {};
  for (const field of fields) {
    const value = draft[field.name];
    const missing = () => ({
      ok: false as const,
      error: t('Please answer "{field}" first', { field: field.title }),
    });
    if (field.kind === "string" && field.options.length > 0) {
      const selected = typeof value === "string" ? value : "";
      if (!selected) {
        if (field.required) return missing();
        continue;
      }
      content[field.name] = selected;
      continue;
    }
    if (field.kind === "string") {
      const text = typeof value === "string" ? value.trim() : "";
      if (!text) {
        if (field.required) return missing();
        continue;
      }
      content[field.name] = text;
      continue;
    }
    if (field.kind === "number" || field.kind === "integer") {
      const raw = typeof value === "string" ? value.trim() : "";
      if (!raw) {
        if (field.required) return missing();
        continue;
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || (field.kind === "integer" && !Number.isInteger(parsed))) {
        return {
          ok: false,
          error: t(
            field.kind === "integer" ? '"{field}" must be an integer' : '"{field}" must be a number',
            { field: field.title },
          ),
        };
      }
      if ((field.min !== null && parsed < field.min) || (field.max !== null && parsed > field.max)) {
        return {
          ok: false,
          error: t('"{field}" must be between {min} and {max}', {
            field: field.title,
            min: field.min ?? "-∞",
            max: field.max ?? "∞",
          }),
        };
      }
      content[field.name] = parsed;
      continue;
    }
    if (field.kind === "boolean") {
      content[field.name] = Boolean(value);
      continue;
    }
    if (field.kind === "array" && field.options.length > 0) {
      const selected = Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && item !== "")
        : [];
      if (selected.length === 0) {
        if (field.required) return missing();
        continue;
      }
      content[field.name] = [...new Set(selected)];
      continue;
    }
    if (field.kind === "array") {
      const lines = (typeof value === "string" ? value : "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== "");
      if (lines.length === 0) {
        if (field.required) return missing();
        continue;
      }
      content[field.name] = lines;
      continue;
    }
    // Unknown field kinds travel as JSON so newer schema shapes stay usable.
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) {
      if (field.required) return missing();
      continue;
    }
    try {
      content[field.name] = JSON.parse(raw);
    } catch {
      return { ok: false, error: t('"{field}" must be valid JSON', { field: field.title }) };
    }
  }
  return { ok: true, content };
}
