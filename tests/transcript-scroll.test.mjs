import test from "node:test";
import assert from "node:assert/strict";
import {
  isTranscriptFollowActive,
  isTranscriptScrollingUp,
  shouldHandleTranscriptScroll,
} from "../src/lib/transcript-scroll.ts";

test("transcript scroll: user scrolling up wins over a renewed programmatic grace window", () => {
  // Streaming renews the follow-scroll grace window every frame; the user's
  // upward scroll must still stop auto-follow instead of snapping to bottom.
  assert.equal(
    shouldHandleTranscriptScroll({
      now: 1000,
      programmaticUntil: 1150,
      scrollingUp: true,
      nearBottom: false,
    }),
    true,
  );
  // Our own follow-scroll events stay ignored during the grace window.
  assert.equal(
    shouldHandleTranscriptScroll({
      now: 1000,
      programmaticUntil: 1150,
      scrollingUp: false,
      nearBottom: true,
    }),
    false,
  );
  // A clamp/shrink that lands near the bottom is not a user leaving it.
  assert.equal(
    shouldHandleTranscriptScroll({
      now: 1000,
      programmaticUntil: 1150,
      scrollingUp: true,
      nearBottom: true,
    }),
    false,
  );
  // Once the grace window expires every scroll event is authoritative.
  assert.equal(
    shouldHandleTranscriptScroll({
      now: 1200,
      programmaticUntil: 1150,
      scrollingUp: false,
      nearBottom: false,
    }),
    true,
  );
});

test("transcript scroll: upward detection ignores sub-pixel layout noise", () => {
  assert.equal(isTranscriptScrollingUp(99, 100), false);
  assert.equal(isTranscriptScrollingUp(100, 100), false);
  assert.equal(isTranscriptScrollingUp(400, 460), true);
});

test("transcript scroll: follow-bottom is disabled after streaming ends", () => {
  assert.equal(
    isTranscriptFollowActive({ running: true, atBottom: true }),
    true,
  );
  // A finished session must not snap back to the bottom on later layout changes.
  assert.equal(
    isTranscriptFollowActive({ running: false, atBottom: true }),
    false,
  );
  // Streaming while the user scrolled up must not follow.
  assert.equal(
    isTranscriptFollowActive({ running: true, atBottom: false }),
    false,
  );
});

test("transcript scroll: initial open settles to the newest page despite late layout", () => {
  // A freshly opened conversation pins to the bottom while content-visibility,
  // fonts and images adjust the layout, as long as the user has not scrolled away.
  assert.equal(
    isTranscriptFollowActive({ running: false, atBottom: true, settling: true }),
    true,
  );
  assert.equal(
    isTranscriptFollowActive({ running: false, atBottom: false, settling: true }),
    false,
  );
  // Once the short settle finishes, an idle session still ignores later
  // layout changes so expanding content cannot snap the reader away.
  assert.equal(
    isTranscriptFollowActive({ running: false, atBottom: true, settling: false }),
    false,
  );
});
