export const TUTORIAL_STEP_COUNT = 5;

export type TutorialScreen = "welcome" | "tour" | "complete";
export type TutorialStep = 1 | 2 | 3 | 4 | 5;
export type TutorialDecision = "allow" | "deny";

export type TutorialState = {
  screen: TutorialScreen;
  step: TutorialStep;
  decision: TutorialDecision | null;
  previewOpen: boolean;
};

export type TutorialAction =
  | { type: "start" }
  | { type: "next" }
  | { type: "createConversation" }
  | { type: "sendPrompt" }
  | { type: "decide"; decision: TutorialDecision }
  | { type: "openPreview" }
  | { type: "closePreview" }
  | { type: "finish" }
  | { type: "restart" };

export const initialTutorialState: TutorialState = {
  screen: "welcome",
  step: 1,
  decision: null,
  previewOpen: false,
};

const startState: TutorialState = {
  screen: "tour",
  step: 1,
  decision: null,
  previewOpen: false,
};

/**
 * The walkthrough is a small, deterministic state machine. Keeping this in a
 * pure module makes the scripted path easy to test without mounting React or
 * touching the desktop bridge, profiles, or workspace files.
 */
export function tutorialReducer(state: TutorialState, action: TutorialAction): TutorialState {
  switch (action.type) {
    case "start":
    case "restart":
      return { ...startState };
    case "next":
      return state.screen === "tour" && state.step === 1
        ? { ...state, step: 2 }
        : state;
    case "createConversation":
      return state.screen === "tour" && state.step === 2
        ? { ...state, step: 3 }
        : state;
    case "sendPrompt":
      return state.screen === "tour" && state.step === 3
        ? { ...state, step: 4 }
        : state;
    case "decide":
      return state.screen === "tour" && state.step === 4
        ? { ...state, step: 5, decision: action.decision }
        : state;
    case "openPreview":
      return state.screen === "tour" && state.step === 5
        ? { ...state, previewOpen: true }
        : state;
    case "closePreview":
      return { ...state, previewOpen: false };
    case "finish":
      return state.screen === "tour" && state.step === 5 && state.previewOpen
        ? { ...state, screen: "complete" }
        : state;
    default:
      return state;
  }
}
