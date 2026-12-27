// Floating desktop pet layer. Enabled plugins can contribute declarative pets
// through `ctx.pets.register`; the core renders them as draggable widgets in
// the app window. The overlay itself never intercepts pointer events, sits
// below modal dialogs (z-index 40 vs. modal 50), and keeps all plugin data
// declarative and sanitized before it reaches the DOM.

import { Bot } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { AcpRemoteBridge } from "../lib/bridge";
import { t } from "../lib/i18n";
import {
  PET_DRAG_THRESHOLD,
  PET_REFRESH_INTERVAL_MS,
  PET_VIEW_MARGIN,
  PET_VIEW_SIZE,
  clampPetPosition,
  collectActivePets,
  petBubblePlacement,
  petDisplayTitle,
  petEntryKey,
  petGlyph,
  readStoredPetPosition,
  resolvePetPosition,
  sanitizePetView,
  writeStoredPetPosition,
  type ActivePet,
  type NormalizedPetView,
  type PetPosition,
  type PetViewport,
} from "../lib/pet";
import { runningConversationIds } from "../lib/plugin-sidebar";
import type { AppSnapshot } from "../lib/types";

/** Pet click protocol: the whole pet sends `{ type: "pet", id: "pet" }`. */
export type PetActionPayload = { type: "pet"; id: "pet" } | { type: "action"; id: string };

function currentViewport(): PetViewport {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

function petStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  origin: PetPosition;
  moved: boolean;
};

function PetItem({
  entry,
  entryKey,
  index,
  position,
  viewport,
  view,
  busy,
  onMove,
  onDragEnd,
  onAction,
}: {
  entry: ActivePet;
  entryKey: string;
  index: number;
  position: PetPosition;
  viewport: PetViewport;
  view: NormalizedPetView;
  busy: boolean;
  onMove: (key: string, position: PetPosition) => void;
  onDragEnd: (entry: ActivePet, position: PetPosition) => void;
  onAction: (entry: ActivePet, action: PetActionPayload) => void;
}) {
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  const displayTitle = petDisplayTitle(view, entry.pet, entry.pluginName) || t("Desktop pet");
  const glyph = petGlyph(view, displayTitle);
  const imageSrc = view.image;
  const actions = view?.actions ?? [];
  const speech = view?.speech;
  const showBubble = Boolean(speech) || actions.length > 0;
  const bubble = showBubble
    ? petBubblePlacement(position, viewport, {
        size: PET_VIEW_SIZE,
        margin: PET_VIEW_MARGIN,
      })
    : null;

  useEffect(() => {
    // A new image gets a fresh chance to load; a broken data URL falls back
    // to the emoji / title glyph instead of showing a broken-image icon.
    setImageFailed(false);
  }, [imageSrc]);

  const clampForViewport = (next: PetPosition) =>
    clampPetPosition(next, viewport, { size: PET_VIEW_SIZE, margin: PET_VIEW_MARGIN });

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: position,
      moved: false,
    };
    suppressClickRef.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is best-effort */
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < PET_DRAG_THRESHOLD) return;
      drag.moved = true;
      setDragging(true);
    }
    onMove(entryKey, clampForViewport({ x: drag.origin.x + dx, y: drag.origin.y + dy }));
  };

  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    if (!drag.moved) return;
    // Suppress the pointer-generated click that follows this drag. The flag is
    // reset by that click, by the next pointerdown, or by keyboard activation.
    suppressClickRef.current = true;
    setDragging(false);
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    onDragEnd(entry, clampForViewport({ x: drag.origin.x + dx, y: drag.origin.y + dy }));
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    suppressClickRef.current = false;
    setDragging(false);
  };

  const handleLostPointerCapture = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    suppressClickRef.current = false;
    setDragging(false);
  };

  const handleClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      // Pointer-generated clicks (detail > 0) arrive after a drag and must not
      // trigger the pet action. Keyboard activation (detail === 0) is never a
      // drag, so it still works even if a synthetic click never arrived.
      if (event.detail > 0) return;
    }
    if (busy) return;
    onAction(entry, { type: "pet", id: "pet" });
  };

  const petStyle = {
    left: `${position.x}px`,
    top: `${position.y}px`,
    "--pet-float-delay": `${(index % 5) * 0.35}s`,
    ...(view?.accent ? { "--pet-accent": view.accent } : {}),
  } as CSSProperties;

  const bubbleStyle = bubble
    ? ({ maxWidth: `${bubble.maxWidth}px`, maxHeight: `${bubble.maxHeight}px` } as CSSProperties)
    : undefined;

  return (
    <div
      className={`pet${dragging ? " dragging" : ""}`}
      style={petStyle}
      data-plugin-id={entry.pluginId}
      data-pet-id={entry.pet.id}
    >
      {showBubble && bubble && bubbleStyle ? (
        <div
          className={`pet-bubble pet-bubble-${bubble.side} pet-bubble-${bubble.anchor}`}
          style={bubbleStyle}
        >
          {speech ? <div className="pet-speech">{speech}</div> : null}
          {actions.length > 0 ? (
            <div
              className="pet-actions"
              role="group"
              aria-label={t("Actions for {title}", { title: displayTitle })}
            >
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="pet-action"
                  aria-label={action.label}
                  disabled={busy}
                  onClick={() => onAction(entry, { type: "action", id: action.id })}
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        className="pet-figure"
        aria-label={t("Interact with {title}", { title: displayTitle })}
        aria-busy={busy || undefined}
        title={displayTitle}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handleLostPointerCapture}
        onClick={handleClick}
      >
        {imageSrc && !imageFailed ? (
          <img
            className="pet-image"
            src={imageSrc}
            alt={displayTitle}
            draggable={false}
            decoding="async"
            onError={() => setImageFailed(true)}
          />
        ) : glyph ? (
          <span className="pet-glyph" aria-hidden="true">
            {glyph}
          </span>
        ) : (
          <Bot className="pet-fallback-icon" size={30} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export function PetOverlay({
  snapshot,
  api,
}: {
  snapshot: AppSnapshot;
  api: AcpRemoteBridge;
}) {
  const entries = useMemo(() => collectActivePets(snapshot.plugins), [snapshot.plugins]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const [views, setViews] = useState<Record<string, NormalizedPetView>>({});
  const [positions, setPositions] = useState<Record<string, PetPosition>>({});
  const [viewport, setViewport] = useState<PetViewport>(currentViewport);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  const requestSeqRef = useRef<Record<string, number>>({});

  const entrySignature = entries
    .map((entry) => petEntryKey(entry.pluginId, entry.pet.id))
    .join("|");
  const pluginSignature = useMemo(
    () =>
      (snapshot.plugins ?? [])
        .map(
          (plugin) =>
            `${plugin.id}:${plugin.version}:${plugin.status}:${plugin.enabled ? "1" : "0"}:${(
              plugin.pets ?? []
            )
              .map((pet) => `${pet.id}=${pet.title ?? ""}`)
              .join(",")}`,
        )
        .join("|"),
    [snapshot.plugins],
  );

  // Refresh every contributed pet view (or only the requested keys after an
  // action). Each key tracks its own request sequence so an older poll cannot
  // overwrite a newer action-triggered refresh.
  const refresh = useCallback(
    async (targetKeys?: string[]) => {
      const list = entriesRef.current;
      if (list.length === 0) return;
      const wanted = targetKeys && targetKeys.length > 0 ? new Set(targetKeys) : null;
      const targets = wanted
        ? list.filter((entry) => wanted.has(petEntryKey(entry.pluginId, entry.pet.id)))
        : list;
      await Promise.all(
        targets.map(async (entry) => {
          const key = petEntryKey(entry.pluginId, entry.pet.id);
          const seq = (requestSeqRef.current[key] ?? 0) + 1;
          requestSeqRef.current[key] = seq;
          try {
            const result = await api.renderPluginPet(entry.pluginId, entry.pet.id, {});
            if (requestSeqRef.current[key] !== seq) return;
            // The contribution may have been removed while the request was in
            // flight; do not resurrect a stale view for it.
            if (
              !entriesRef.current.some(
                (candidate) => petEntryKey(candidate.pluginId, candidate.pet.id) === key,
              )
            ) {
              return;
            }
            if (result.ok && result.view) {
              const view = sanitizePetView(result.view);
              setViews((current) => ({ ...current, [key]: view }));
            }
          } catch {
            // Keep the last known view; the next poll retries.
          }
        }),
      );
    },
    [api],
  );

  // Plugin list changes (enable/disable/reload, contribution changes) refresh
  // all pet views immediately.
  useEffect(() => {
    if (entriesRef.current.length === 0) return;
    void refresh();
  }, [pluginSignature, refresh]);

  // Remember which conversations are running so a turn starting or finishing
  // triggers one refresh (streaming chunks do not change the running set).
  const runningKey = useMemo(
    () =>
      runningConversationIds([
        ...(snapshot.conversations ?? []),
        ...(snapshot.sharedConversations ?? []),
      ]).join("\u0000"),
    [snapshot.conversations, snapshot.sharedConversations],
  );
  const previousRunningKey = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousRunningKey.current;
    previousRunningKey.current = runningKey;
    if (previous === null || previous === runningKey) return;
    if (entriesRef.current.length === 0) return;
    void refresh();
  }, [runningKey, refresh]);

  // Drop cached views for removed pets.
  useEffect(() => {
    const valid = new Set(
      entriesRef.current.map((entry) => petEntryKey(entry.pluginId, entry.pet.id)),
    );
    setViews((current) => {
      const keys = Object.keys(current);
      if (keys.every((key) => valid.has(key))) return current;
      const next: Record<string, NormalizedPetView> = {};
      for (const key of keys) {
        if (valid.has(key)) next[key] = current[key];
      }
      return next;
    });
  }, [entrySignature]);

  // Initialize new pets from localStorage (or a staggered bottom-right slot)
  // and clamp every saved position whenever the window is resized.
  useEffect(() => {
    const currentEntries = entriesRef.current;
    setPositions((current) => {
      const next: Record<string, PetPosition> = {};
      let changed = Object.keys(current).length !== currentEntries.length;
      currentEntries.forEach((entry, index) => {
        const key = petEntryKey(entry.pluginId, entry.pet.id);
        const existing = current[key];
        if (existing) {
          const clamped = clampPetPosition(existing, viewport, {
            size: PET_VIEW_SIZE,
            margin: PET_VIEW_MARGIN,
          });
          next[key] = clamped;
          if (clamped.x !== existing.x || clamped.y !== existing.y) changed = true;
        } else {
          const stored = readStoredPetPosition(petStorage(), entry.pluginId, entry.pet.id);
          next[key] = resolvePetPosition({
            stored,
            index,
            viewport,
            size: PET_VIEW_SIZE,
            margin: PET_VIEW_MARGIN,
          });
          changed = true;
        }
      });
      return changed ? next : current;
    });
  }, [entrySignature, viewport]);

  useEffect(() => {
    const onResize = () => setViewport(currentViewport());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Poll roughly every 10 seconds while any pet contribution is active.
  useEffect(() => {
    if (!entrySignature) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refresh();
    }, PET_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [entrySignature, refresh]);

  const handleMove = useCallback((key: string, position: PetPosition) => {
    setPositions((current) => ({ ...current, [key]: position }));
  }, []);

  const handleDragEnd = useCallback((entry: ActivePet, position: PetPosition) => {
    const key = petEntryKey(entry.pluginId, entry.pet.id);
    const clamped = clampPetPosition(position, currentViewport(), {
      size: PET_VIEW_SIZE,
      margin: PET_VIEW_MARGIN,
    });
    setPositions((current) => ({ ...current, [key]: clamped }));
    writeStoredPetPosition(petStorage(), entry.pluginId, entry.pet.id, clamped);
  }, []);

  const runAction = useCallback(
    async (entry: ActivePet, action: PetActionPayload) => {
      if (busyRef.current !== null) return;
      const key = petEntryKey(entry.pluginId, entry.pet.id);
      busyRef.current = key;
      setBusyKey(key);
      try {
        await api.pluginPetAction(entry.pluginId, entry.pet.id, action, {});
      } catch {
        // Transport errors are surfaced by the plugin manager's next state
        // refresh; the pet itself stays interactive.
      } finally {
        busyRef.current = null;
        setBusyKey((current) => (current === key ? null : current));
        void refresh([key]);
      }
    },
    [api, refresh],
  );

  // Pets become visible only after their first view arrives, so a pet that
  // reports `hidden: true` never flashes on screen.
  const visibleEntries: { entry: ActivePet; key: string; view: NormalizedPetView }[] = [];
  for (const entry of entries) {
    const key = petEntryKey(entry.pluginId, entry.pet.id);
    const view = views[key];
    if (view && !view.hidden) visibleEntries.push({ entry, key, view });
  }
  if (visibleEntries.length === 0) return null;

  return (
    <div className="pet-overlay" role="region" aria-label={t("Desktop pets")}>
      {visibleEntries.map(({ entry, key, view }, index) => {
        const position = positions[key];
        if (!position) return null;
        return (
          <PetItem
            key={key}
            entry={entry}
            entryKey={key}
            index={index}
            position={position}
            viewport={viewport}
            view={view}
            busy={busyKey === key}
            onMove={handleMove}
            onDragEnd={handleDragEnd}
            onAction={(target, action) => void runAction(target, action)}
          />
        );
      })}
    </div>
  );
}
