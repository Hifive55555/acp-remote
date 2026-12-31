/** Keep following the transcript while the latest content is within this many px of the bottom. */
export const SCROLL_FOLLOW_THRESHOLD = 80;
/** Load the next older page when the transcript gets this close to the top. */
export const LOAD_OLDER_THRESHOLD = 140;

/** Grace period that ignores scroll events caused by our own instant scrolling. */
export const PROGRAMMATIC_SCROLL_GRACE_MS = 150;
/** Longer grace period for smooth-scrolling to the bottom from the jump button. */
export const SMOOTH_SCROLL_GRACE_MS = 800;

export function isTranscriptScrollingUp(
  scrollTop: number,
  previousScrollTop: number,
): boolean {
  return scrollTop < previousScrollTop - 1;
}

/**
 * Decide whether a scroll event reflects the user's position or is just noise
 * from our own follow-scrolling.
 *
 * While streaming, follow-scroll can renew the programmatic grace window on
 * every frame, so ignoring every event in that window would swallow a user's
 * upward scroll and snap them back to the bottom. A scroll that moves away
 * from the bottom against our initial scroll direction is always the user's
 * own gesture and must stop following.
 */
export function shouldHandleTranscriptScroll({
  now,
  programmaticUntil,
  scrollingUp,
  nearBottom,
}: {
  now: number;
  programmaticUntil: number;
  scrollingUp: boolean;
  nearBottom: boolean;
}): boolean {
  if (now >= programmaticUntil) return true;
  return scrollingUp && !nearBottom;
}

/**
 * Auto-follow only applies while a turn is streaming and the viewport is at
 * the bottom. Once the session ends (or is otherwise not streaming), leave
 * the transcript exactly where it is instead of snapping on later layout
 * changes such as images loading or the window resizing.
 */
export function isTranscriptFollowActive({
  running,
  atBottom,
}: {
  running: boolean;
  atBottom: boolean;
}): boolean {
  return running && atBottom;
}
