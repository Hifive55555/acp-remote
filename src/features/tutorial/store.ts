import { useSyncExternalStore } from "react";

export type TutorialRunMode = "first-run" | "replay";
export type TutorialOfferDecision = "offer" | "skip" | "existing";

const SEEN_KEY = "acp-remote-tutorial-v1-seen";

let activeRun: TutorialRunMode | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return activeRun;
}

function readSeen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function isTutorialSeen(): boolean {
  return readSeen();
}

export function markTutorialSeen(): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // A locked-down webview can still play the tutorial; it just may offer it
    // again on the next launch.
  }
}

/** Start a tutorial from inside the app, or after the first-run gate accepts. */
export function startTutorial(mode: TutorialRunMode = "replay"): void {
  if (activeRun === mode) return;
  activeRun = mode;
  emit();
}

export function closeTutorial(): void {
  if (activeRun === null) return;
  activeRun = null;
  emit();
}

export function useTutorialRun(): TutorialRunMode | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Decide whether this launch should offer the first-run walkthrough.
 *
 * The tutorial owns this policy rather than `AppContent`. It is allowed to
 * read the existing snapshot, but never to write to profiles, drafts, or
 * conversations. Existing installations are marked as seen so the gate stays
 * quiet on every later launch.
 */
export async function decideTutorialOffer(): Promise<TutorialOfferDecision> {
  if (isTutorialSeen()) return "skip";
  if (typeof window === "undefined") return "skip";
  const bridge = window.acpRemote;
  if (!bridge) return "skip";
  try {
    const snapshot = await bridge.getState();
    const profiles = Array.isArray(snapshot.profiles) ? snapshot.profiles : [];
    // The desktop controller always exposes the built-in localhost Host. That
    // profile exists even on a fresh install, so it is not evidence that the
    // user has started using the app yet.
    const hasSavedRemoteHost = profiles.some(
      (profile) => profile.mode !== "local" && profile.id !== "localhost",
    );
    const usedBefore =
      hasSavedRemoteHost ||
      (snapshot.conversations?.length ?? 0) > 0 ||
      (snapshot.sharedConversations?.length ?? 0) > 0 ||
      (snapshot.peers?.length ?? 0) > 0;
    if (usedBefore) {
      markTutorialSeen();
      return "existing";
    }
    return "offer";
  } catch {
    // Do not block or interrupt startup when state cannot be read. The user
    // can still open the walkthrough from Settings → About & updates.
    return "skip";
  }
}
