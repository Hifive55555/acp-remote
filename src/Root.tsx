import { lazy, Suspense, useEffect, useState } from "react";
import App from "./App";
import { Spinner } from "./components/ui";
import {
  closeTutorial,
  decideTutorialOffer,
  isTutorialSeen,
  startTutorial,
  useTutorialRun,
} from "./features/tutorial/store";

const TutorialExperience = lazy(() => import("./features/tutorial/TutorialExperience"));

function BootScreen() {
  return (
    <div
      style={{
        height: "100%",
        display: "grid",
        placeItems: "center",
        color: "var(--muted-foreground)",
      }}
    >
      <Spinner size={20} />
    </div>
  );
}

/**
 * The only seam between the real app and the onboarding feature. The tutorial
 * is rendered as its own surface and is lazy-loaded; AppContent never needs
 * to know whether it is running, and no tutorial data enters real state.
 */
export default function Root() {
  const tutorialRun = useTutorialRun();
  const [openServersOnMount, setOpenServersOnMount] = useState(false);
  const [preview, setPreview] = useState<{id: string} | null>(null);
  useEffect(() => window.acpRemote?.onPluginPreview?.(id => {
    closeTutorial();
    setGateReady(true);
    setOpenServersOnMount(false);
    setPreview({id});
  }), []);
  const [gateReady, setGateReady] = useState(
    () => isTutorialSeen() || !window.acpRemote,
  );

  useEffect(() => {
    // An exit destination is one-shot. Clear the previous request before a
    // replay so returning from that replay does not reopen settings.
    if (tutorialRun) {
      setOpenServersOnMount(false);
      setPreview(null);
    }
  }, [tutorialRun]);

  useEffect(() => {
    if (gateReady) return;
    let alive = true;
    let settled = false;
    const finish = (shouldOffer: boolean) => {
      if (!alive || settled) return;
      settled = true;
      if (shouldOffer) startTutorial("first-run");
      setGateReady(true);
    };
    // Onboarding must never be able to hold the real app behind a loader.
    // A stalled state read falls through to the normal UI instead.
    const timer = window.setTimeout(() => finish(false), 1500);
    void decideTutorialOffer().then(
      (decision) => finish(decision === "offer"),
      () => finish(false),
    );
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [gateReady]);

  if (tutorialRun) {
    return (
      <Suspense fallback={<BootScreen />}>
        <TutorialExperience
          mode={tutorialRun}
          onExit={(destination) => {
            if (destination === "servers") setOpenServersOnMount(true);
            closeTutorial();
          }}
        />
      </Suspense>
    );
  }

  if (!gateReady) return <BootScreen />;
  return <App openServersOnMount={openServersOnMount} preview={preview} />;
}
