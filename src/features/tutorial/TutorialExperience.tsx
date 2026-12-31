import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, ChevronRight, MessageSquarePlus, PackageOpen, Puzzle, Server, X } from "lucide-react";
import { t } from "../../lib/i18n";
import { closeTutorial, startTutorial, type Guide } from "./store";
import { getGuides } from "./guides";
import "./tutorial.css";

const icons = { intro: BookOpen, harness: PackageOpen, conversation: MessageSquarePlus, servers: Server, plugins: Puzzle };

function findTarget(selector: string) {
  return Array.from(document.querySelectorAll<HTMLElement>(selector))
    .find(node => !node.closest("[inert]") && node.getClientRects().length);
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
  const guides = getGuides();
  const [index, setIndex] = useState(0);
  const guide = run === "library" ? null : guides[run];
  const step = guide?.steps[index];
  const selector = step?.selector ?? "[data-guide=settings]";
  const [target, setTarget] = useState<HTMLElement>();
  const cardRef = useRef<HTMLDivElement>(null);

  // Settings and conversation dialogs load lazily. Re-resolve the anchor when
  // the sidebar switches between its full panel and compact rail.
  useLayoutEffect(() => {
    const locate = () => {
      const node = findTarget(selector);
      // A guided action commonly replaces the current target. Keep the guide
      // alive while React renders the next screen, then resolve the next
      // selector instead of treating the transition as a dismissal.
      if (!node) {
        setTarget(undefined);
        return;
      }
      setTarget(node);
    };
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ["inert", "disabled"] });
    const timeout = window.setTimeout(() => {
      if (!findTarget(selector) && step?.optional && guide && index < guide.steps.length - 1) setIndex(index + 1);
      else if (!findTarget(selector)) closeTutorial();
    }, 4000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
    };
  }, [selector]);

  useLayoutEffect(() => {
    if (!target || !target.matches(selector)) return;
    const card = cardRef.current!;
    const update = () => place(card, target);
    target.classList.add("guide-highlight");
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    update();
    const resize = new ResizeObserver(update);
    resize.observe(target);
    resize.observe(card);
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    document.addEventListener("transitionend", update);
    document.addEventListener("animationend", update);
    const advance = () => {
      if (step?.action && step.actionKind !== "fillHello" && step.actionKind !== "waitForInstall" && guide && index < guide.steps.length - 1) setIndex(index + 1);
    };
    const actionCompleted = (event: Event) => {
      const detail = (event as CustomEvent<{ actionId?: string; ok?: boolean }>).detail;
      const expected = step?.actionKind === "waitForCredential"
        ? "credential-save"
        : step?.actionKind === "waitForHealth"
          ? "health"
          : null;
      const canAdvance = step?.actionKind === "waitForHealth" || detail?.ok === true;
      if (expected && detail?.actionId === expected && canAdvance && guide && index < guide.steps.length - 1) {
        setIndex(index + 1);
      }
    };
    const installed = () => {
      if (step?.actionKind === "waitForInstall" && guide && index < guide.steps.length - 1) setIndex(index + 1);
    };
    const dismiss = (event: PointerEvent) => {
      const node = event.target as Node;
      if (step?.actionKind === "waitForInstall") return;
      if (!card.contains(node) && !target.contains(node)) closeTutorial();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      closeTutorial();
      target.focus({ preventScroll: true });
    };
    if (
      step?.actionKind !== "fillHello" &&
      step?.actionKind !== "waitForInstall" &&
      step?.actionKind !== "waitForCredential" &&
      step?.actionKind !== "waitForHealth"
    ) target.addEventListener("click", advance);
    if (step?.actionKind === "waitForInstall") window.addEventListener("acp-remote:plugin-market-installed", installed);
    if (step?.actionKind === "waitForCredential" || step?.actionKind === "waitForHealth") {
      window.addEventListener("acp-remote:plugin-action-complete", actionCompleted);
    }
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", escape, true);
    if (run === "library") card.querySelector<HTMLElement>(".guide-row")?.focus({ preventScroll: true });
    else card.focus({ preventScroll: true });
    return () => {
      target.classList.remove("guide-highlight");
      resize.disconnect();
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
      document.removeEventListener("transitionend", update);
      document.removeEventListener("animationend", update);
      target.removeEventListener("click", advance);
      window.removeEventListener("acp-remote:plugin-market-installed", installed);
      window.removeEventListener("acp-remote:plugin-action-complete", actionCompleted);
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [target, selector, index, run, step?.action, guide?.steps.length]);

  if (!target || !target.matches(selector)) return null;
  const blocked = step?.action && target.matches(":disabled");
  const last = guide && index === guide.steps.length - 1;
  const heading = guide?.title ?? t("Choose a guide");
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
            <p>{blocked ? t("Connect a Host first. Open the server guide to see how.") : step.body}</p>
          </div>
          <div className="guide-actions">
            {(!last || step.action) && <button className="btn ghost sm" onClick={closeTutorial}>{t("Skip guide")}</button>}
            {step.actionKind !== "waitForInstall" && step.actionKind !== "waitForCredential" && <button className="btn primary sm" onClick={() => {
              if (blocked) startTutorial("servers");
              else if (step.actionKind === "fillHello") {
                if (fillHelloPrompt(target) && guide && index < guide.steps.length - 1) setIndex(index + 1);
              }
              else if (step.action) target.click();
              else if (last) closeTutorial();
              else setIndex(index + 1);
            }}>
              {blocked ? t("Open server guide") : step.action ?? (last ? t("End guide") : t("Next step"))}
            </button>}
          </div>
        </>
      ) : (Object.keys(icons) as Guide[]).map(id => {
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
    target.closest(".modal") ?? document.body,
  );
}
