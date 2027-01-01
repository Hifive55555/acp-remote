import { useSyncExternalStore } from "react";
import type { AppSnapshot } from "../../lib/types";

const SEEN_KEY = "acp-remote-tutorial-v2-seen";
const PROGRESS_KEY = "acp-remote-tutorial-progress-v1";
export type Guide = "intro" | "harness" | "servers" | "conversation" | "plugins";
export const GUIDE_IDS: Guide[] = ["intro", "harness", "servers", "conversation", "plugins"];
export type TutorialProgress = { run: Guide; index: number };
type Run = Guide | "library" | null;
let current: Run = null;
let startIndex = 0;
let resumeRequest: TutorialProgress | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const getRun = () => current;

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function useTutorialRun() {
  return useSyncExternalStore(subscribe, getRun, getRun);
}

export function loadTutorialProgress(): TutorialProgress | null {
  try {
    const raw = storage()?.getItem(PROGRESS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const run = (parsed as { run?: unknown }).run;
    const index = (parsed as { index?: unknown }).index;
    if (typeof run !== "string" || !GUIDE_IDS.includes(run as Guide)) return null;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return null;
    return { run: run as Guide, index };
  } catch {
    return null;
  }
}

export function saveTutorialProgress(run: Guide, index: number): void {
  try {
    const target = storage();
    if (!target) return;
    target.setItem(PROGRESS_KEY, JSON.stringify({ run, index: Math.max(0, Math.floor(index)) }));
  } catch {
    // Progress is best-effort when storage is unavailable.
  }
}

export function clearTutorialProgress(): void {
  try {
    const target = storage();
    if (!target) return;
    if (typeof target.removeItem === "function") target.removeItem(PROGRESS_KEY);
    else target.setItem(PROGRESS_KEY, "");
  } catch {
    // Ignore unavailable storage.
  }
}

function setRun(run: Run, index = 0) {
  if (current === run && startIndex === index) return;
  current = run;
  startIndex = run && run !== "library" ? index : 0;
  listeners.forEach(listener => listener());
}

export function startTutorial(run: Run = "library") {
  resumeRequest = null;
  if (run && run !== "library") clearTutorialProgress();
  setRun(run, 0);
}

/** Resume the paused tutorial stored for this profile, if any. */
export function resumeTutorial(): boolean {
  const progress = loadTutorialProgress();
  if (!progress) return false;
  resumeRequest = { ...progress };
  setRun(progress.run, progress.index);
  return true;
}

/** Progress that triggered the current resume, used to restore page context once. */
export function getTutorialResumeRequest(): TutorialProgress | null {
  return resumeRequest;
}

export function clearTutorialResumeRequest(): void {
  resumeRequest = null;
}

export function getTutorialStartIndex(run: Guide): number {
  return current === run ? startIndex : 0;
}

export function closeTutorial() {
  // Closing keeps the saved step so the tutorial library can offer Resume.
  resumeRequest = null;
  setRun(null, 0);
}

export function skipTutorial() {
  clearTutorialProgress();
  closeTutorial();
}

export function completeTutorial() {
  clearTutorialProgress();
  closeTutorial();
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
