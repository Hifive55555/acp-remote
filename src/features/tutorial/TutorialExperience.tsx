import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpen, ChevronRight, MessageSquarePlus, PackageOpen, Puzzle, Server, X } from "lucide-react";
import { t, useLocale } from "../../lib/i18n";
import { Spinner } from "../../components/ui";
import { harnessInstallTitle, type HarnessInstallLike } from "../../lib/harness-install-progress";
import {
  closeTutorial,
  completeTutorial,
  getTutorialStartIndex,
  loadTutorialProgress,
  resumeTutorial,
  saveTutorialProgress,
  skipTutorial,
  startTutorial,
  type Guide,
} from "./store";
import { getGuides } from "./guides";
import {
  nextTutorialPosition,
  resolveTutorialBlocker,
  TUTORIAL_MAIN_SELECTORS,
  TUTORIAL_NEW_CONVERSATION_SELECTORS,
  TUTORIAL_PLUGIN_DETAIL_SELECTORS,
  TUTORIAL_PLUGIN_LIST_SELECTORS,
  TUTORIAL_SETTINGS_NAV_SELECTORS,
  TUTORIAL_SIDEBAR_SELECTORS,
  tutorialFallbackSelector,
} from "./logic";
import "./tutorial.css";

const icons = { intro: BookOpen, harness: PackageOpen, conversation: MessageSquarePlus, servers: Server, plugins: Puzzle };

const MOBILE_MENU_SELECTOR = "[data-guide=sidebar-menu]";
const SIDEBAR_TOGGLE_SELECTOR = "[data-guide=sidebar-toggle]";
const SIDEBAR_CLOSE_SELECTOR = "[data-guide=sidebar-close]";
const CHOOSE_DIRECTORY_SELECTOR = "[data-guide=choose-directory]";

type ResolvedTarget = {
  node: HTMLElement;
  reveal: boolean;
  selector: string;
  signature: string;
};

type InstallNotice = {
  active?: HarnessInstallLike[];
  failed?: HarnessInstallLike[];
};

function isVisibleNode(node: Element | null): node is HTMLElement {
  return Boolean(
    node &&
      node instanceof HTMLElement &&
      node.getClientRects().length > 0 &&
      !node.closest("[inert]"),
  );
}

function visibleMatch(selector: string, root: ParentNode = document): HTMLElement | null {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).find(isVisibleNode) ?? null;
}

function targetSignature(node: HTMLElement): string {
  return [
    node.matches(":disabled") ? "disabled" : "enabled",
    node.getAttribute("aria-busy") || "",
    node.getAttribute("aria-expanded") || "",
    node.getAttribute("data-blocked-reason") || "",
  ].join("|");
}

function resolved(selector: string, node: HTMLElement, reveal: boolean): ResolvedTarget {
  return { node, reveal, selector, signature: targetSignature(node) };
}

/**
 * Resolve a visible, reachable target for the current step. On narrow layouts
 * sidebar controls live behind the mobile menu and the main pane is inert when
 * the sidebar overlay is open, so step targets use the visible navigation
 * control as a reveal anchor instead of disappearing.
 */
function resolveTutorialTarget(
  selector: string,
  root: Document = document,
  seen = new Set<string>(),
  depth = 0,
): ResolvedTarget | null {
  if (!selector || depth > 8 || seen.has(selector)) return null;
  seen.add(selector);

  const direct = visibleMatch(selector, root);
  if (direct) return resolved(selector, direct, false);

  const app = root.querySelector(".app-shell");
  const narrow = Boolean(app?.classList.contains("narrow"));
  const sidebarOpen = Boolean(app?.classList.contains("show-left"));
  const mobileMenu = visibleMatch(MOBILE_MENU_SELECTOR, root);
  const mainInert = Boolean(root.querySelector("main[inert]"));
  if (narrow && sidebarOpen && mainInert && TUTORIAL_MAIN_SELECTORS.has(selector)) {
    const closeSidebar = visibleMatch(SIDEBAR_CLOSE_SELECTOR, root);
    if (closeSidebar) return resolved(selector, closeSidebar, true);
  }
  if (narrow && mobileMenu && !sidebarOpen) {
    const hiddenInSidebar = Boolean(
      root.querySelector(".sidebar-panel[inert]")?.querySelector(selector),
    );
    const sidebarTarget = TUTORIAL_SIDEBAR_SELECTORS.has(selector);
    if (sidebarTarget || hiddenInSidebar) {
      return resolved(selector, mobileMenu, true);
    }
  }

  if (TUTORIAL_SIDEBAR_SELECTORS.has(selector)) {
    const toggle = visibleMatch(SIDEBAR_TOGGLE_SELECTOR, root);
    return toggle ? resolved(selector, toggle, true) : null;
  }
  if (TUTORIAL_MAIN_SELECTORS.has(selector)) return null;

  const settingsOpen = Boolean(root.querySelector(".modal.settings"));
  if (TUTORIAL_SETTINGS_NAV_SELECTORS.has(selector)) {
    if (!settingsOpen) return resolveTutorialTarget("[data-guide=settings]", root, seen, depth + 1);
    return null;
  }
  if (TUTORIAL_PLUGIN_LIST_SELECTORS.has(selector)) {
    if (!settingsOpen) return resolveTutorialTarget("[data-guide=settings]", root, seen, depth + 1);
    if (selector === "[data-guide=market-harness]" || selector === "[data-guide=harness-choice]") {
      const marketTab = visibleMatch("[data-guide=market]", root);
      if (marketTab) return resolved(selector, marketTab, true);
    }
    if (selector === "[data-guide=harness-settings]") {
      const installedTab = visibleMatch("[data-guide=installed]", root);
      if (installedTab) return resolved(selector, installedTab, true);
    }
    return null;
  }
  if (TUTORIAL_PLUGIN_DETAIL_SELECTORS.has(selector)) {
    if (!settingsOpen) return resolveTutorialTarget("[data-guide=settings]", root, seen, depth + 1);
    // If the detail page is already open and this optional/conditional section
    // has no anchor, let the step timeout decide instead of pointing back to a
    // tab that would close the detail page.
    if (root.querySelector(".plugin-settings-detail")) return null;
    return resolveTutorialTarget("[data-guide=harness-settings]", root, seen, depth + 1);
  }
  if (TUTORIAL_NEW_CONVERSATION_SELECTORS.has(selector)) {
    if (!root.querySelector(".modal.wide")) {
      const fallback = tutorialFallbackSelector(selector);
      if (fallback) return resolveTutorialTarget(fallback, root, seen, depth + 1);
    }
    return null;
  }
  return null;
}

function place(card: HTMLElement, target: HTMLElement) {
  const box = target.getBoundingClientRect();
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const gap = 14;
  const clamp = (n: number, max: number) => Math.max(10, Math.min(n, max - 10));
  let x = box.left + (box.width - w) / 2;
  let y = box.top + (box.height - h) / 2;
  if (box.right + gap + w <= innerWidth - 10) x = box.right + gap;
  else if (box.left >= w + gap + 10) x = box.left - gap - w;
  else if (innerHeight - box.bottom > box.top) y = box.bottom + gap;
  else y = box.top - gap - h;
  card.style.left = clamp(x, innerWidth - w) + "px";
  card.style.top = clamp(y, innerHeight - h) + "px";
  card.style.visibility = "visible";
}

function placeFloating(card: HTMLElement) {
  const w = card.offsetWidth;
  const h = card.offsetHeight;
  const x = Math.max(10, innerWidth - w - 16);
  const y = Math.max(10, innerHeight - h - 16);
  card.style.left = x + "px";
  card.style.top = y + "px";
  card.style.visibility = "visible";
}

function revealButtonLabel(node: HTMLElement): string {
  if (node.matches(MOBILE_MENU_SELECTOR)) {
    return node.getAttribute("aria-expanded") === "true" ? t("Close sidebar") : t("Open sidebar");
  }
  if (node.matches(SIDEBAR_TOGGLE_SELECTOR)) return t("Open sidebar");
  if (node.matches(SIDEBAR_CLOSE_SELECTOR)) return t("Close sidebar");
  if (node.matches("[data-guide=new]")) return t("New conversation");
  if (node.matches("[data-guide=settings]")) return t("Open settings");
  if (node.matches("[data-guide=installed]")) return t("Installed extensions");
  if (node.matches("[data-guide=market]")) return t("Discover plugins");
  if (node.matches("[data-guide=market-harness]")) return t("Show Harness plugins");
  if (node.matches("[data-guide=harness-settings]")) return t("Open Harness setup");
  return node.getAttribute("aria-label") || node.textContent?.trim() || t("Continue");
}

function fillHelloPrompt(target: HTMLElement) {
  if (!(target instanceof HTMLTextAreaElement)) return false;
  const value = "Hello! Please introduce yourself, confirm the active model and thinking strength, then tell me what you can do in this workspace.";
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(target, value);
  target.dispatchEvent(new Event("input", { bubbles: true }));
  target.dispatchEvent(new Event("change", { bubbles: true }));
  target.focus({ preventScroll: true });
  return true;
}

export default function TutorialExperience({ run }: { run: Guide | "library" }) {
  const locale = useLocale();
  const guides = useMemo(() => getGuides(), [locale]);
  const [index, setIndex] = useState(() => {
    if (run === "library") return 0;
    const start = getTutorialStartIndex(run);
    const count = guides[run].steps.length;
    return Math.min(Math.max(0, start), Math.max(0, count - 1));
  });
  const guide = run === "library" ? null : guides[run];
  const step = guide?.steps[index];
  const selector = step?.selector ?? "[data-guide=settings]";
  const last = Boolean(guide && index === guide.steps.length - 1);
  const [target, setTarget] = useState<ResolvedTarget | null>(null);
  const [installNotice, setInstallNotice] = useState<InstallNotice | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const stepActionKind = step?.actionKind;
  const stepAction = step?.action;
  const stepOptional = Boolean(step?.optional);
  const stepSkipIfMissing = Boolean(step?.skipIfMissing);
  const stepSkipWhenInstalled = Boolean(step?.skipWhenInstalled);
  const stepSelector = step?.selector;
  const stepCount = guide?.steps.length ?? 0;

  const finishOrAdvance = useCallback(() => {
    if (!guide) return;
    const position = nextTutorialPosition(guide.steps.length, index);
    if (position === "complete") completeTutorial();
    else setIndex(position);
  }, [guide, index]);

  useEffect(() => {
    if (!guide) return;
    saveTutorialProgress(run as Guide, index);
  }, [guide, run, index]);

  // Locate the step target and keep it updated as dialogs, tabs, disabled
  // states and the narrow sidebar/menu state change.
  useLayoutEffect(() => {
    if (run === "library") {
      setTarget(null);
      return;
    }
    let active = true;
    let frame = 0;
    const locate = () => {
      if (!active) return;
      const next = resolveTutorialTarget(selector, document);
      if (!next) {
        if (
          stepSelector === "[data-guide=close-settings]" &&
          stepCount > 0 &&
          index < stepCount - 1 &&
          !document.querySelector(".modal.settings")
        ) {
          setIndex((current) => (current === index ? current + 1 : current));
          return;
        }
        if (
          stepSelector === "[data-guide=harness-choice]" &&
          stepSkipWhenInstalled &&
          index < stepCount - 1 &&
          document.querySelector('[data-plugin-market-state="ready"]') &&
          document.querySelector('[data-installed-harnesses="true"]') &&
          !document.querySelector('.harness-install-status[aria-busy="true"]') &&
          document.querySelector('[data-guide=market][aria-pressed="true"]') &&
          !document.querySelector("[data-guide=harness-choice]")
        ) {
          setIndex((current) => (current === index ? current + 1 : current));
          return;
        }
      } else if (
        stepSelector === "[data-guide=harness-choice]" &&
        stepSkipWhenInstalled &&
        next.reveal &&
        next.node.matches("[data-guide=market]") &&
        next.node.getAttribute("aria-pressed") === "true" &&
        index < stepCount - 1 &&
        document.querySelector('[data-plugin-market-state="ready"]') &&
        document.querySelector('[data-installed-harnesses="true"]') &&
        !document.querySelector('.harness-install-status[aria-busy="true"]') &&
        !document.querySelector("[data-guide=harness-choice]")
      ) {
        setIndex((current) => (current === index ? current + 1 : current));
        return;
      }
      setTarget((previous) => {
        if (
          previous &&
          previous.selector === selector &&
          next &&
          previous.node === next.node &&
          previous.reveal === next.reveal &&
          previous.signature === next.signature
        ) {
          return previous;
        }
        if (!previous && !next) return previous;
        return next;
      });
    };
    const schedule = () => {
      if (frame || !active) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        locate();
      });
    };
    locate();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "inert",
        "disabled",
        "class",
        "style",
        "aria-hidden",
        "aria-busy",
        "aria-expanded",
        "aria-pressed",
        "hidden",
        "data-blocked-reason",
        "data-plugin-market-state",
        "data-installed-harnesses",
      ],
    });
    const interval = window.setInterval(locate, 750);
    window.addEventListener("resize", schedule);
    return () => {
      active = false;
      observer.disconnect();
      window.clearInterval(interval);
      window.removeEventListener("resize", schedule);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [selector, stepSelector, stepSkipWhenInstalled, stepCount, run, index]);

  const activeTarget = target && target.selector === selector ? target : null;

  // Optional steps wait for lazy UI, then advance automatically when the
  // control does not exist for this Host/Harness. Informational steps that are
  // not applicable to the current view advance immediately.
  useEffect(() => {
    if (run === "library" || !guide || !step) return;
    if (activeTarget) return;
    if (index >= guide.steps.length - 1) return;
    if (stepSkipIfMissing) {
      const timer = window.setTimeout(() => {
        setIndex((current) => (current === index ? current + 1 : current));
      }, 250);
      return () => window.clearTimeout(timer);
    }
    if (stepOptional) {
      const timer = window.setTimeout(() => {
        setIndex((current) => (current === index ? current + 1 : current));
      }, 4000);
      return () => window.clearTimeout(timer);
    }
  }, [run, guide, step, activeTarget, index, stepSkipIfMissing, stepOptional]);

  useEffect(() => {
    if (stepActionKind !== "waitForInstall") {
      setInstallNotice(null);
      return;
    }
    const onProgress = (event: Event) => {
      const detail = (event as CustomEvent<InstallNotice>).detail;
      setInstallNotice(detail && Array.isArray(detail.active) ? detail : null);
    };
    window.addEventListener("acp-remote:harness-install-progress", onProgress);
    return () => window.removeEventListener("acp-remote:harness-install-progress", onProgress);
  }, [stepActionKind, index, run]);

  // Highlight the target, position the card and wire step interactions.
  useLayoutEffect(() => {
    if (run === "library" || !activeTarget) return;
    const node = activeTarget.node;
    const card = cardRef.current;
    if (!card) return;
    node.classList.add("guide-highlight");
    if (!activeTarget.reveal) node.scrollIntoView({ block: "nearest", inline: "nearest" });
    const update = () => place(card, node);
    update();
    const resize = new ResizeObserver(update);
    resize.observe(node);
    resize.observe(card);
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    document.addEventListener("transitionend", update);
    document.addEventListener("animationend", update);

    const normalAction =
      Boolean(stepAction) &&
      stepActionKind !== "fillHello" &&
      stepActionKind !== "waitForInstall" &&
      stepActionKind !== "waitForCredential" &&
      stepActionKind !== "waitForHealth";
    const advance = () => {
      if (normalAction && !activeTarget.reveal) finishOrAdvance();
    };
    const actionCompleted = (event: Event) => {
      const detail = (event as CustomEvent<{ actionId?: string; ok?: boolean }>).detail;
      let expected: string[] | null = null;
      if (stepActionKind === "waitForCredential") {
        expected = [];
        if (stepSelector?.includes("[data-guide=credential-save]")) expected.push("credential-save");
        if (stepSelector?.includes("[data-guide=profile-save]")) expected.push("profile-save");
      } else if (stepActionKind === "waitForHealth") {
        expected = ["health"];
      }
      const canAdvance = stepActionKind === "waitForHealth" || detail?.ok === true;
      if (expected && detail?.actionId && expected.includes(detail.actionId) && canAdvance) {
        finishOrAdvance();
      }
    };
    const installed = () => {
      if (stepActionKind === "waitForInstall") finishOrAdvance();
    };
    const dismiss = (event: PointerEvent) => {
      if (!guide || stepActionKind === "waitForInstall") return;
      const clicked = event.target;
      if (!(clicked instanceof Element)) return;
      if (card.contains(clicked) || node.contains(clicked)) return;
      // Required interactions (directory picker, modal controls, dropdowns,
      // other guided controls) must never silently close the guide.
      if (
        clicked.closest(
          ".modal, .modal-overlay, [role=dialog], [role=menu], .dropdown-menu, .conn-menu, [data-guide]",
        )
      ) {
        return;
      }
      closeTutorial();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      const focusNode = activeTarget.node;
      closeTutorial();
      window.setTimeout(() => {
        if (focusNode.isConnected && !focusNode.closest("[inert]")) {
          focusNode.focus({ preventScroll: true });
        }
      }, 0);
    };
    if (normalAction && !activeTarget.reveal) node.addEventListener("click", advance);
    if (stepActionKind === "waitForInstall") {
      window.addEventListener("acp-remote:plugin-market-installed", installed);
    }
    if (stepActionKind === "waitForCredential" || stepActionKind === "waitForHealth") {
      window.addEventListener("acp-remote:plugin-action-complete", actionCompleted);
    }
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      node.classList.remove("guide-highlight");
      resize.disconnect();
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
      document.removeEventListener("transitionend", update);
      document.removeEventListener("animationend", update);
      node.removeEventListener("click", advance);
      window.removeEventListener("acp-remote:plugin-market-installed", installed);
      window.removeEventListener("acp-remote:plugin-action-complete", actionCompleted);
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [
    run,
    activeTarget,
    finishOrAdvance,
    guide,
    stepAction,
    stepActionKind,
    stepSelector,
  ]);

  const portalContainer =
    run === "library"
      ? document.body
      : activeTarget?.node.closest<HTMLElement>(".modal") ??
        document.querySelector<HTMLElement>(".modal") ??
        document.body;

  // Keep the card visible when the target is loading or absent, floating it at
  // a predictable viewport corner instead of hiding/disposing the guide.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (run !== "library" && activeTarget) return;
    const update = () => placeFloating(card);
    update();
    const resize = new ResizeObserver(update);
    resize.observe(card);
    window.addEventListener("resize", update);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [run, activeTarget, index, portalContainer]);

  // Move keyboard focus to the card/row when the step or portal changes,
  // without stealing focus while the target merely resolves to another node.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    if (run === "library") card.querySelector<HTMLElement>(".guide-row")?.focus({ preventScroll: true });
    else card.focus({ preventScroll: true });
  }, [index, run, portalContainer]);

  if (run === "library") {
    const progress = loadTutorialProgress();
    const resumeGuide = progress ? guides[progress.run] : null;
    return createPortal(
      <div className="guide-card" ref={cardRef} tabIndex={-1} role="region" aria-label={t("Choose a guide")}>
        <div className="guide-heading">
          <BookOpen size={15} /> {t("Choose a guide")}
          <button className="icon-btn" aria-label={t("Close")} onClick={closeTutorial}><X size={15} /></button>
        </div>
        {progress && resumeGuide ? (
          <button
            type="button"
            className="guide-row guide-resume"
            onClick={() => resumeTutorial()}
          >
            <BookOpen size={16} /> {t("Continue {title}", { title: resumeGuide.title })}
            <span>{Math.min(progress.index + 1, resumeGuide.steps.length)} / {resumeGuide.steps.length}</span>
            <ChevronRight size={14} />
          </button>
        ) : null}
        {(Object.keys(icons) as Guide[]).map(id => {
          const Icon = icons[id];
          return (
            <button className="guide-row" key={id} onClick={() => startTutorial(id)}>
              <Icon size={16} /> {guides[id].title}
              <span>{t("{count} steps", { count: guides[id].steps.length })}</span>
              <ChevronRight size={14} />
            </button>
          );
        })}
      </div>,
      document.body,
    );
  }

  const heading = guide?.title ?? t("Choose a guide");
  const blocker =
    step && activeTarget && !activeTarget.reveal
      ? resolveTutorialBlocker({
          selector,
          actionKind: stepActionKind,
          disabled: activeTarget.node.matches(":disabled"),
          ariaBusy: activeTarget.node.getAttribute("aria-busy") === "true",
          spinning: Boolean(activeTarget.node.querySelector(".spin")),
          blockedReason: activeTarget.node.getAttribute("data-blocked-reason"),
        })
      : null;
  const blockerDirectory =
    blocker === "workspace" ? visibleMatch(CHOOSE_DIRECTORY_SELECTOR, document) : null;
  const missing = !activeTarget;
  const specialAction =
    stepActionKind === "waitForInstall" || stepActionKind === "waitForCredential";
  const activeInstall = installNotice?.active?.[0];

  let body = step?.body ?? "";
  let hint: ReactNode = null;
  let primaryLabel: string | null = null;
  let primaryDisabled = false;
  let primaryAction: (() => void) | null = null;
  let primaryBusy = false;

  if (step) {
    if (blocker === "health") {
      body = t("Health check in progress…");
      hint = (
        <div className="guide-wait" role="status">
          <Spinner size={12} /> {t("The health check result will appear when it finishes.")}
        </div>
      );
      primaryLabel = t("Health check in progress…");
      primaryDisabled = true;
      primaryBusy = true;
    } else if (blocker === "workspace") {
      body = t("Choose a workspace directory first, then open the draft.");
      primaryLabel = t("Choose workspace directory");
      primaryDisabled = !blockerDirectory;
      primaryAction = () => blockerDirectory?.click();
    } else if (blocker === "harness") {
      body = t("No available Harness yet. Install and enable a Harness plugin in the plugin market, then reopen this dialog.");
    } else if (blocker === "host") {
      body = t("Connect a Host first. Open the server guide to see how.");
      primaryLabel = t("Open server guide");
      primaryAction = () => startTutorial("servers");
    } else if (blocker === "busy") {
      body = t("This control is busy right now. Wait a moment and try again.");
    } else if (blocker === "generic") {
      body = t("This step is waiting for the highlighted control to become available.");
    } else if (missing) {
      hint = (
        <div className="guide-wait" role="status">
          <Spinner size={12} /> {t("Waiting for the highlighted control to appear…")}
        </div>
      );
      if (!specialAction) {
        if (stepAction) {
          primaryLabel = stepAction;
          primaryDisabled = true;
        } else {
          primaryLabel = last ? t("End guide") : t("Next step");
          primaryAction = last ? completeTutorial : () => setIndex(index + 1);
        }
      }
    } else if (activeTarget) {
      if (specialAction) {
        if (stepActionKind === "waitForInstall" && activeInstall) {
          hint = (
            <div className="guide-wait" role="status">
              <Spinner size={12} /> {harnessInstallTitle(activeInstall)}
            </div>
          );
        }
      } else {
        primaryLabel = activeTarget.reveal
          ? revealButtonLabel(activeTarget.node)
          : stepAction ?? (last ? t("End guide") : t("Next step"));
        if (activeTarget.reveal) {
          hint = (
            <div className="guide-hint" role="note">
              {t("Use the highlighted control to open the next screen, then continue this step.")}
            </div>
          );
          primaryAction = () => activeTarget.node.click();
        } else if (stepActionKind === "fillHello") {
          primaryAction = () => {
            if (fillHelloPrompt(activeTarget.node)) finishOrAdvance();
          };
        } else if (stepAction) {
          primaryAction = () => activeTarget.node.click();
        } else if (last) {
          primaryAction = completeTutorial;
        } else {
          primaryAction = () => setIndex(index + 1);
        }
      }
    }
  }

  const showSkip = Boolean(step && (!last || stepAction));
  const showPrimary = Boolean(step && primaryLabel);
  const safePrimaryAction = primaryDisabled ? null : primaryAction;

  return createPortal(
    <div className="guide-card" ref={cardRef} tabIndex={-1} role="region" aria-label={heading}>
      <div className="guide-heading">
        <BookOpen size={15} /> {heading}
        {guide && <span>{index + 1} / {guide.steps.length}</span>}
        <button className="icon-btn" aria-label={t("Close")} onClick={closeTutorial}><X size={15} /></button>
      </div>
      {step ? (
        <>
          <div aria-live="polite">
            <strong>{step.title}</strong>
            <p>{body}</p>
            {hint}
          </div>
          <div className="guide-actions">
            {showSkip && <button className="btn ghost sm" onClick={skipTutorial}>{t("Skip guide")}</button>}
            {showPrimary && (
              <button
                className="btn primary sm"
                disabled={primaryDisabled}
                aria-busy={primaryBusy || undefined}
                onClick={safePrimaryAction ?? undefined}
              >
                {primaryBusy ? <Spinner size={12} /> : null}
                {primaryLabel}
              </button>
            )}
          </div>
        </>
      ) : null}
    </div>,
    portalContainer,
  );
}
