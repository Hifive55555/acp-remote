export type ErrorKind =
  | "harness-config"
  | "acp-internal"
  | "provider"
  | "connection"
  | "harness-unavailable"
  | "permission"
  | "input"
  | "host"
  | "unknown";

export type ErrorInfo = {
  kind: ErrorKind;
  label: string;
  title: string;
  summary: string;
  hint: string | null;
  facts: string[];
  detail: string;
  code: string | null;
};

export const ERROR_KINDS: Record<ErrorKind, { label: string; title: string; summary: string; hint: string }>;

export function classifyError(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
  code?: string | null,
  locale?: string | null,
): ErrorInfo;

export function errorBrief(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
  code?: string | null,
  locale?: string | null,
): string;
