import { getLocale, t } from "./i18n.ts";

export type NativeSpeechEvent =
  | { type: "listening" }
  | { type: "transcribing" }
  | { type: "partial"; text: string }
  | { type: "result"; text: string }
  | { type: "error"; code?: string }
  | { type: "cancel" };

type NativeSpeech = {
  available?: () => boolean;
  start: (language: string) => void;
  stop: () => void;
  cancel: () => void;
};

declare global {
  interface Window {
    acpSpeech?: NativeSpeech;
    acpSpeechEvent?: (event: NativeSpeechEvent) => void;
  }
}

export function hasNativeSpeech(): boolean {
  return typeof window !== "undefined" && Boolean(window.acpSpeech);
}

export function nativeSpeechAvailable(): boolean {
  if (!hasNativeSpeech()) return false;
  try {
    return window.acpSpeech?.available ? Boolean(window.acpSpeech.available()) : true;
  } catch {
    return false;
  }
}

/** Start native Android speech recognition and route its callbacks to one listener. */
export function startNativeSpeech(
  onEvent: (event: NativeSpeechEvent) => void,
): boolean {
  if (typeof window === "undefined" || !window.acpSpeech) return false;
  window.acpSpeechEvent = (event) => {
    if (!event || typeof event !== "object" || typeof event.type !== "string") return;
    onEvent(event);
  };
  try {
    window.acpSpeech.start(speechLanguageTag());
    return true;
  } catch {
    clearNativeSpeechListener();
    return false;
  }
}

export function stopNativeSpeech(): void {
  try {
    window.acpSpeech?.stop();
  } catch {
    /* the Activity may have gone away */
  }
}

export function cancelNativeSpeech(): void {
  clearNativeSpeechListener();
  try {
    window.acpSpeech?.cancel();
  } catch {
    /* the Activity may have gone away */
  }
}

export function clearNativeSpeechListener(): void {
  if (typeof window !== "undefined") delete window.acpSpeechEvent;
}

/** BCP-47 language tag for the phone's speech recognizer. */
export function speechLanguageTag(locale: string = getLocale()): string {
  return locale === "zh-CN" ? "zh-CN" : "en-US";
}

/** Replace the selected range of the pre-recording draft with transcript text. */
export function insertSpeechText(base: string, start: number, end: number, text: string): string {
  const from = Math.max(0, Math.min(Number.isFinite(start) ? start : base.length, base.length));
  const to = Math.max(from, Math.min(Number.isFinite(end) ? end : from, base.length));
  return base.slice(0, from) + text + base.slice(to);
}

/** Map native SpeechRecognizer error codes to user-facing copy. */
export function speechErrorText(code?: string): string {
  switch (code) {
    case "permission":
      return t("Microphone permission is required for voice input");
    case "unavailable":
      return t("System speech recognition is unavailable on this phone");
    case "no_match":
    case "speech_timeout":
      return t("No speech was recognized. Try again.");
    case "network":
    case "network_timeout":
    case "server":
    case "too_many_requests":
      return t("Speech recognition network error. Check your connection.");
    case "language_not_supported":
    case "language_unavailable":
      return t("The phone's speech recognition does not support this language.");
    case "busy":
      return t("Speech recognition is busy. Try again.");
    default:
      return t("Speech recognition failed. Try again.");
  }
}
