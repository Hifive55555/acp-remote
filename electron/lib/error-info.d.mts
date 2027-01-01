export type ErrorKind =
  | "harness-config"
  | "acp-internal"
  | "provider"
  | "auth"
  | "continuation-unavailable"
  | "connection"
  | "harness-unavailable"
  | "harness-runtime"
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

export function isHarnessRuntimeError(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
): boolean;

export function isModelUnsupportedError(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
  code?: string | null,
): boolean;

export function isContinuationUnavailableError(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
  code?: string | null,
): boolean;

export function errorBrief(
  input: string | { message?: string; error?: string; code?: string } | null | undefined,
  code?: string | null,
  locale?: string | null,
): string;
