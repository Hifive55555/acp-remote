import { useLayoutEffect, useReducer, type Dispatch, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  Laptop,
  Server,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { BrandMark } from "../../components/ui";
import {
  FONT_FAMILY_STORAGE_KEY,
  FONT_SIZE_STORAGE_KEY,
  fontFamilyStack,
  fontSizeScale,
} from "../../lib/appearance";
import { SampleWorkspace } from "./SampleWorkspace";
import { formatTutorialCopy, useTutorialCopy, type TutorialCopy } from "./copy";
import {
  initialTutorialState,
  TUTORIAL_STEP_COUNT,
  tutorialReducer,
  type TutorialAction,
  type TutorialState,
  type TutorialStep,
} from "./state";
import { markTutorialSeen, type TutorialRunMode } from "./store";
import "./tutorial.css";

type TutorialExperienceProps = {
  mode: TutorialRunMode;
  onExit: (destination?: "servers") => void;
};

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The main App normally applies these before its first paint. The tutorial is
 * mounted instead of App, so it applies the same saved preferences here
 * without writing any of them back.
 */
function useTutorialAppearance() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const savedTheme = readStorage("acp-remote-theme");
    let dark = false;
    if (savedTheme === "dark" || savedTheme === "light") {
      dark = savedTheme === "dark";
    } else if (typeof window.matchMedia === "function") {
      dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
    root.classList.toggle("dark", dark);
    root.style.setProperty("--font-sans", fontFamilyStack(readStorage(FONT_FAMILY_STORAGE_KEY)));
    root.style.setProperty(
      "--ui-font-scale",
      String(fontSizeScale(readStorage(FONT_SIZE_STORAGE_KEY))),
    );
  }, []);
}

function stepCopy(copy: TutorialCopy, step: TutorialStep, field: "kicker" | "title" | "body" | "hint") {
  return copy[`step.${step}.${field}` as keyof TutorialCopy];
}

function TopBar({ copy, onExit }: { copy: TutorialCopy; onExit: () => void }) {
  return (
    <header className="tut-topbar">
      <div className="tut-topbar-brand">
        <span className="tut-brand-mark">
          <BrandMark size={17} />
        </span>
        <span className="tut-brand-name">{copy["top.brand"]}</span>
        <span className="tut-badge">
          <Sparkles size={11} />
          {copy["top.badge"]}
        </span>
        <span className="tut-topbar-note">{copy["top.note"]}</span>
      </div>
      <button
        type="button"
        className="tut-exit-button"
        onClick={onExit}
        aria-label={copy["top.exit"]}
        data-tooltip={copy["top.exit"]}
      >
        <X size={14} />
        <span className="tut-exit-label">{copy["top.exit"]}</span>
      </button>
    </header>
  );
}

function RoleCard({
  icon,
  label,
  title,
  body,
}: {
  icon: ReactNode;
  label: string;
  title: string;
  body: string;
}) {
  return (
    <div className="tut-role-card">
      <div className="tut-role-label">
        {icon}
        {label}
      </div>
      <strong>{title}</strong>
      <span>{body}</span>
    </div>
  );
}

function Welcome({
  mode,
  copy,
  onStart,
  onLeave,
  onOpenServers,
}: {
  mode: TutorialRunMode;
  copy: TutorialCopy;
  onStart: () => void;
  onLeave: () => void;
  onOpenServers: () => void;
}) {
  return (
    <main className="tut-welcome">
      <div className="tut-welcome-inner">
        <div className="tut-eyebrow">{copy["welcome.eyebrow"]}</div>
        <h1>{copy["welcome.title"]}</h1>
        <p className="tut-welcome-lead">{copy["welcome.lead"]}</p>

        <div className="tut-role-flow">
          <RoleCard
            icon={<Laptop size={15} />}
            label={copy["welcome.a.label"]}
            title={copy["welcome.a.title"]}
            body={copy["welcome.a.body"]}
          />
          <span className="tut-role-arrow" aria-hidden="true">
            <ArrowRight size={16} />
          </span>
          <RoleCard
            icon={<Server size={15} />}
            label={copy["welcome.b.label"]}
            title={copy["welcome.b.title"]}
            body={copy["welcome.b.body"]}
          />
        </div>

        <div className="tut-welcome-plan">
          <Sparkles size={14} />
          <span>{copy["welcome.plan"]}</span>
        </div>

        <div className="tut-welcome-actions">
          <button type="button" className="tut-button primary large" onClick={onStart}>
            {mode === "replay" ? copy["welcome.replay"] : copy["welcome.start"]}
            <ArrowRight size={15} />
          </button>
          <button
            type="button"
            className="tut-button"
            onClick={mode === "replay" ? onLeave : onOpenServers}
          >
            {mode === "replay" ? copy["welcome.return"] : copy["welcome.connect"]}
          </button>
        </div>

        <div className="tut-welcome-foot">
          <ShieldCheck size={13} />
          <span>{copy["welcome.foot"]}</span>
        </div>
      </div>
    </main>
  );
}

function ProgressDots({ step }: { step: TutorialStep }) {
  return (
    <div className="tut-dots" aria-hidden="true">
      {Array.from({ length: TUTORIAL_STEP_COUNT }, (_, index) => {
        const value = index + 1;
        return (
          <span
            key={value}
            className={
              value === step ? "active" : value < step ? "done" : undefined
            }
          />
        );
      })}
    </div>
  );
}

function StepRail({
  state,
  copy,
  dispatch,
}: {
  state: TutorialState;
  copy: TutorialCopy;
  dispatch: Dispatch<TutorialAction>;
}) {
  const { step } = state;
  return (
    <aside className="tut-rail" aria-label={copy["rail.eyebrow"]}>
      <h1 className="tut-sr-only">{copy["rail.eyebrow"]}</h1>
      <div className="tut-rail-head">
        <div className="tut-rail-topline">
          <span className="tut-rail-eyebrow">{copy["rail.eyebrow"]}</span>
          <span className="tut-step-count">
            {formatTutorialCopy(copy["rail.progress"], {
              n: step,
              total: TUTORIAL_STEP_COUNT,
            })}
          </span>
        </div>
        <ProgressDots step={step} />
      </div>

      <div className="tut-rail-body" aria-live="polite" key={step}>
        <div className="tut-kicker">{stepCopy(copy, step, "kicker")}</div>
        <h2>{stepCopy(copy, step, "title")}</h2>
        <p>{stepCopy(copy, step, "body")}</p>
        <div className="tut-hint">
          <span className="tut-hint-label">
            <Sparkles size={12} />
            {copy["rail.try"]}
          </span>
          <span>{stepCopy(copy, step, "hint")}</span>
        </div>
        <div className="tut-rail-sample">
          <ShieldCheck size={12} />
          {copy["rail.sample"]}
        </div>
      </div>

      {step === 1 ? (
        <div className="tut-rail-actions">
          <button
            type="button"
            className="tut-button primary"
            onClick={() => dispatch({ type: "next" })}
          >
            {copy["rail.next"]}
            <ArrowRight size={14} />
          </button>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="tut-rail-actions">
          <button
            type="button"
            className="tut-button primary"
            onClick={() => dispatch({ type: "createConversation" })}
          >
            {copy["mock.setup.create"]}
          </button>
        </div>
      ) : null}

      {step === 3 ? (
        <div className="tut-rail-actions">
          <button
            type="button"
            className="tut-button primary"
            onClick={() => dispatch({ type: "sendPrompt" })}
          >
            {copy["mock.prompt.send"]}
            <ArrowRight size={14} />
          </button>
        </div>
      ) : null}

      {step === 5 ? (
        <div className="tut-rail-actions">
          <button
            type="button"
            className="tut-button primary"
            onClick={() =>
              dispatch({ type: state.previewOpen ? "finish" : "openPreview" })
            }
          >
            {state.previewOpen ? <Check size={14} /> : null}
            {state.previewOpen ? copy["rail.finish"] : copy["rail.openPreview"]}
          </button>
        </div>
      ) : null}
    </aside>
  );
}

function Complete({
  mode,
  copy,
  onLeave,
  onOpenServers,
  onReplay,
}: {
  mode: TutorialRunMode;
  copy: TutorialCopy;
  onLeave: () => void;
  onOpenServers: () => void;
  onReplay: () => void;
}) {
  return (
    <main className="tut-complete">
      <div className="tut-complete-inner">
        <div className="tut-complete-icon">
          <Check size={22} />
        </div>
        <div className="tut-eyebrow">{copy["done.eyebrow"]}</div>
        <h1>{copy["done.title"]}</h1>

        <div className="tut-recap">
          <div className="tut-recap-card">
            <span className="tut-recap-icon">
              <Server size={17} />
            </span>
            <strong>{copy["done.recap.host.title"]}</strong>
            <span>{copy["done.recap.host.body"]}</span>
          </div>
          <div className="tut-recap-card">
            <span className="tut-recap-icon">
              <Laptop size={17} />
            </span>
            <strong>{copy["done.recap.flow.title"]}</strong>
            <span>{copy["done.recap.flow.body"]}</span>
          </div>
          <div className="tut-recap-card">
            <span className="tut-recap-icon">
              <ShieldCheck size={17} />
            </span>
            <strong>{copy["done.recap.guard.title"]}</strong>
            <span>{copy["done.recap.guard.body"]}</span>
          </div>
        </div>

        <div className="tut-complete-note">
          <ShieldCheck size={13} />
          <span>{copy["done.note"]}</span>
        </div>

        <div className="tut-complete-actions">
          <button
            type="button"
            className="tut-button primary large"
            onClick={mode === "replay" ? onLeave : onOpenServers}
          >
            {mode === "replay" ? copy["done.return"] : copy["done.connect"]}
            <ArrowRight size={15} />
          </button>
          <button type="button" className="tut-button" onClick={onReplay}>
            {copy["done.replay"]}
          </button>
        </div>
        {mode === "first-run" ? (
          <div className="tut-complete-next">{copy["done.next"]}</div>
        ) : null}
      </div>
    </main>
  );
}

export default function TutorialExperience({ mode, onExit }: TutorialExperienceProps) {
  const copy = useTutorialCopy();
  const [state, dispatch] = useReducer(tutorialReducer, initialTutorialState);
  useTutorialAppearance();

  const leave = () => {
    markTutorialSeen();
    onExit();
  };
  const openServers = () => {
    markTutorialSeen();
    onExit("servers");
  };

  return (
    <div className="tut-root">
      <TopBar copy={copy} onExit={leave} />

      {state.screen === "welcome" ? (
        <Welcome
          mode={mode}
          copy={copy}
          onStart={() => {
            markTutorialSeen();
            dispatch({ type: "start" });
          }}
          onLeave={leave}
          onOpenServers={openServers}
        />
      ) : null}

      {state.screen === "tour" ? (
        <main className="tut-tour">
          <div className="tut-stage">
            <SampleWorkspace state={state} dispatch={dispatch} copy={copy} />
          </div>
          <StepRail state={state} copy={copy} dispatch={dispatch} />
        </main>
      ) : null}

      {state.screen === "complete" ? (
        <Complete
          mode={mode}
          copy={copy}
          onLeave={leave}
          onOpenServers={openServers}
          onReplay={() => dispatch({ type: "start" })}
        />
      ) : null}
    </div>
  );
}
