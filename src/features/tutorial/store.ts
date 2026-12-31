import { useSyncExternalStore } from "react";
import type { AppSnapshot } from "../../lib/types";

const SEEN_KEY = "acp-remote-tutorial-v2-seen";
export type Guide = "intro" | "harness" | "servers" | "conversation" | "plugins";
type Run = Guide | "library" | null;
let current: Run = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getRun = () => current;

export function useTutorialRun() {
  return useSyncExternalStore(subscribe, getRun, getRun);
}

export function startTutorial(run: Run = "library") {
  if (current === run) return;
  current = run;
  listeners.forEach(listener => listener());
}

export function closeTutorial() {
  startTutorial(null);
}

// Reuse the app's initial snapshot. The built-in local Host exists on fresh installs.
export function offerIntro(snapshot: AppSnapshot) {
  try {
    if (window.localStorage.getItem(SEEN_KEY) === "1") return;
    window.localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // The library remains available without persistent storage.
    return;
  }
  if (snapshot.profiles.some(p => p.mode !== "local" && p.id !== "localhost")
    || snapshot.conversations.length || snapshot.sharedConversations?.length || snapshot.peers?.length) return;
  startTutorial("harness");
}
