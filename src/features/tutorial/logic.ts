// Pure helpers shared by the tutorial overlay and its unit tests. Keeping the
// blocker and navigation decisions free of DOM APIs makes the onboarding rules
// easy to reason about and lets tests cover them without a browser.

export type TutorialActionKind =
  | "click"
  | "fillHello"
  | "waitForInstall"
  | "waitForCredential"
  | "waitForHealth";

export type TutorialBlockerKind =
  | "host"
  | "workspace"
  | "harness"
  | "health"
  | "busy"
  | "generic";

export type TutorialBlockerInput = {
  selector: string;
  actionKind?: TutorialActionKind;
  disabled: boolean;
  ariaBusy?: boolean;
  spinning?: boolean;
  blockedReason?: string | null;
};

/** Resolve what a disabled target is actually waiting for. */
export function resolveTutorialBlocker(input: TutorialBlockerInput): TutorialBlockerKind | null {
  if (!input.disabled) return null;
  if (
    input.blockedReason === "host" ||
    input.blockedReason === "workspace" ||
    input.blockedReason === "harness"
  ) {
    return input.blockedReason;
  }
  if (input.actionKind === "waitForHealth") {
    return input.ariaBusy || input.spinning ? "health" : "busy";
  }
  if (input.blockedReason === "busy") return "busy";
  if (input.selector.includes("[data-guide=new]")) return "host";
  if (input.selector.includes("[data-guide=send]")) return "busy";
  return input.ariaBusy || input.spinning ? "busy" : "generic";
}

/** A final actionable step completes the guide instead of advancing past it. */
export function nextTutorialPosition(stepCount: number, index: number): number | "complete" {
  if (stepCount <= 0 || index >= stepCount - 1) return "complete";
  return index + 1;
}

export const TUTORIAL_SIDEBAR_SELECTORS = new Set([
  "[data-guide=settings]",
  "[data-guide=new]",
  "[data-guide=search]",
]);

export const TUTORIAL_MAIN_SELECTORS = new Set(["[data-guide=empty-workspace]"]);

export const TUTORIAL_SETTINGS_NAV_SELECTORS = new Set([
  "[data-guide=plugins]",
  "[data-guide=servers]",
  "[data-guide=add]",
  "#server-name",
]);

export const TUTORIAL_PLUGIN_LIST_SELECTORS = new Set([
  "[data-guide=installed]",
  "[data-guide=market]",
  "[data-guide=market-harness]",
  "[data-guide=harness-choice]",
  "[data-guide=harness-settings]",
]);

export const TUTORIAL_CREDENTIAL_SELECTOR =
  '[data-guide^="auth-save:"], [data-guide=credential-save], [data-guide=profile-save], [data-guide=auth-status]';

export const TUTORIAL_PLUGIN_DETAIL_SELECTORS = new Set([
  TUTORIAL_CREDENTIAL_SELECTOR,
  "[data-guide=credential-save], [data-guide=profile-save]",
  '[data-guide^="auth-save:"]',
  "[data-guide=credential-save]",
  "[data-guide=profile-save]",
  "[data-guide=auth-status]",
  "[data-guide=health]",
  "[data-guide=health-status]",
  "[data-guide=profile-status]",
]);

export const TUTORIAL_NEW_CONVERSATION_SELECTORS = new Set([
  "[data-guide=create]",
  "[data-guide=host]",
  "[data-guide=harness]",
  "[data-guide=directory]",
  "[data-guide=choose-directory]",
]);

/** Whether a completed plugin action satisfies the credential setup step. */
export function tutorialCredentialActionMatches(
  selector: string,
  actionId: string | null | undefined,
): boolean {
  if (!selector || !actionId) return false;
  if (actionId === "credential-save") return selector.includes("[data-guide=credential-save]");
  if (actionId === "profile-save") return selector.includes("[data-guide=profile-save]");
  if (actionId.startsWith("auth-save:")) return selector.includes("auth-save");
  return false;
}

/**
 * Preferred entry point to reveal when a step target is not mounted in the
 * current view. The overlay resolves the fallback recursively, so nested
 * states (narrow sidebar, closed Settings modal, closed New Conversation
 * dialog) can be recovered one screen at a time.
 */
export function tutorialFallbackSelector(selector: string): string | null {
  if (selector === "[data-guide=create]" || selector === "[data-guide=choose-directory]") {
    return "[data-guide=new]";
  }
  if (TUTORIAL_SETTINGS_NAV_SELECTORS.has(selector)) return "[data-guide=settings]";
  if (selector === "[data-guide=market-harness]" || selector === "[data-guide=harness-choice]") {
    return "[data-guide=market]";
  }
  if (selector === "[data-guide=harness-settings]") return "[data-guide=installed]";
  if (TUTORIAL_PLUGIN_DETAIL_SELECTORS.has(selector)) return "[data-guide=harness-settings]";
  if (selector === "[data-guide=host]" || selector === "[data-guide=harness]" || selector === "[data-guide=directory]") {
    return "[data-guide=create]";
  }
  return null;
}
