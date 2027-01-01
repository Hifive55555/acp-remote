import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  COMPACT_MIN_CENTER_WIDTH,
  LEFT_RAIL_WIDTH,
  LEFT_SIDEBAR_WIDTH,
  MIN_CENTER_WIDTH,
  NOTIFICATION_CENTER_MARGIN,
  PREVIEW_MIN_WIDTH,
  SIDEBAR_FULLSCREEN_BREAKPOINT,
  WIDE_LAYOUT_BREAKPOINT,
  computeNotificationPlacement,
  computeSidebarLayout,
} from "../src/lib/layout.ts";

const base = {
  viewportWidth: 1426,
  leftOpen: true,
  rightOpen: true,
  rightWidth: 460,
  focused: "right",
  fullscreenSidebar: null,
  hasConversation: true,
};

test("layout: wide window keeps both sidebars docked and guarantees the center", () => {
  const layout = computeSidebarLayout(base);
  assert.equal(layout.narrow, false);
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.leftPanelWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(layout.rightVisible, true);
  assert.equal(layout.rightWidth, 460);
  assert.equal(layout.centerWidth, 1426 - LEFT_SIDEBAR_WIDTH - 460);
  assert.ok(layout.centerWidth >= MIN_CENTER_WIDTH);

  const narrowLeft = computeSidebarLayout({ ...base, rightOpen: false });
  assert.equal(narrowLeft.leftCollapsed, false);
  assert.equal(narrowLeft.rightVisible, false);
  assert.ok(narrowLeft.centerWidth >= MIN_CENTER_WIDTH);
});

test("layout: docked mode auto-collapses the sidebar that was not focused just now", () => {
  const right = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "right" });
  assert.equal(right.narrow, false);
  assert.equal(right.leftCollapsed, true);
  assert.equal(right.leftAutoCollapsed, true);
  assert.equal(right.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(right.rightVisible, true);
  assert.ok(right.rightWidth >= PREVIEW_MIN_WIDTH);
  assert.ok(right.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(right.centerWidth, 1100 - LEFT_RAIL_WIDTH - right.rightWidth);

  const left = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "left" });
  assert.equal(left.leftCollapsed, false);
  assert.equal(left.leftAutoCollapsed, false);
  assert.equal(left.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(left.rightVisible, false);
  assert.equal(left.rightAutoCollapsed, true);
  assert.ok(left.centerWidth >= MIN_CENTER_WIDTH);
  // The user's right-side preference is still remembered; widening brings it back.
  const wider = computeSidebarLayout({ ...base, viewportWidth: 1320, focused: "left" });
  assert.equal(wider.rightVisible, true);
  assert.equal(wider.leftCollapsed, false);
});

test("layout: docked mode shrinks the preview width before collapsing a sidebar", () => {
  const fitBoth = computeSidebarLayout({ ...base, viewportWidth: 1280, focused: "right" });
  assert.equal(fitBoth.leftCollapsed, false);
  assert.equal(fitBoth.rightVisible, true);
  assert.ok(fitBoth.rightWidth < 460);
  assert.equal(fitBoth.rightWidth, 1280 - LEFT_SIDEBAR_WIDTH - MIN_CENTER_WIDTH);
  assert.ok(fitBoth.centerWidth >= MIN_CENTER_WIDTH);
  assert.equal(fitBoth.rightMaxWidth, fitBoth.rightWidth);

  const narrow = computeSidebarLayout({ ...base, viewportWidth: 1100, focused: "right" });
  assert.equal(narrow.leftCollapsed, true);
  assert.equal(narrow.rightVisible, true);
  const restored = computeSidebarLayout({ ...base, viewportWidth: 1426, focused: "right" });
  assert.equal(restored.leftCollapsed, false);
  assert.equal(restored.rightWidth, 460);
});

test("layout: narrow windows show either sidebar full-width and never both", () => {
  assert.equal(SIDEBAR_FULLSCREEN_BREAKPOINT, 512);
  for (const width of [320, 400, 480, SIDEBAR_FULLSCREEN_BREAKPOINT - 1]) {
    const left = computeSidebarLayout({ ...base, viewportWidth: width, fullscreenSidebar: "left" });
    assert.equal(left.narrow, true);
    assert.equal(left.fullscreenSidebar, "left");
    assert.equal(left.leftWidth, width);
    assert.equal(left.leftPanelWidth, width);
    assert.equal(left.leftCollapsed, false);
    assert.equal(left.rightVisible, false);
    assert.equal(left.centerWidth, 0);

    const right = computeSidebarLayout({ ...base, viewportWidth: width, fullscreenSidebar: "right" });
    assert.equal(right.fullscreenSidebar, "right");
    assert.equal(right.rightVisible, true);
    assert.equal(right.rightWidth, width);
    assert.equal(right.rightMaxWidth, width);
    assert.equal(right.leftWidth, 0);
    assert.equal(right.leftCollapsed, true);
    assert.equal(right.centerWidth, 0);
  }
});

test("layout: narrow windows start in the conversation, regardless of docked preferences", () => {
  const layout = computeSidebarLayout({ ...base, viewportWidth: 400 });
  assert.equal(layout.narrow, true);
  assert.equal(layout.fullscreenSidebar, null);
  assert.equal(layout.leftCollapsed, true);
  assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(layout.rightVisible, false);
  assert.equal(layout.rightAvailable, true);
  assert.equal(layout.centerWidth, 400 - LEFT_RAIL_WIDTH);
});

test("layout: narrow preview does not open without a conversation", () => {
  const layout = computeSidebarLayout({
    ...base,
    viewportWidth: 400,
    fullscreenSidebar: "right",
    hasConversation: false,
  });
  assert.equal(layout.fullscreenSidebar, null);
  assert.equal(layout.rightAvailable, false);
  assert.equal(layout.rightVisible, false);
  assert.equal(layout.centerWidth, 400 - LEFT_RAIL_WIDTH);
});

test("layout: widening ignores narrow sidebar selection and retains docked preferences", () => {
  const layout = computeSidebarLayout({ ...base, fullscreenSidebar: "left" });
  assert.equal(layout.narrow, false);
  assert.equal(layout.fullscreenSidebar, null);
  assert.equal(layout.leftCollapsed, false);
  assert.equal(layout.rightVisible, true);
  assert.equal(layout.rightWidth, 460);
});

test("layout: a manually collapsed left sidebar stays a rail and is not marked auto-collapsed", () => {
  const layout = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1100 });
  assert.equal(layout.leftCollapsed, true);
  assert.equal(layout.leftAutoCollapsed, false);
  assert.equal(layout.leftWidth, LEFT_RAIL_WIDTH);
  assert.equal(layout.rightVisible, true);
  const expanded = computeSidebarLayout({ ...base, leftOpen: false, viewportWidth: 1426 });
  assert.equal(expanded.leftCollapsed, true);
  assert.equal(expanded.rightVisible, true);
});

test("layout: every docked combination preserves the conversation width", () => {
  for (const viewportWidth of [SIDEBAR_FULLSCREEN_BREAKPOINT, 640, 800, WIDE_LAYOUT_BREAKPOINT, 1100, 1280, 1426, 1600]) {
    for (const leftOpen of [true, false]) {
      for (const rightOpen of [true, false]) {
        for (const focused of ["left", "right"]) {
          const layout = computeSidebarLayout({ ...base, viewportWidth, leftOpen, rightOpen, focused });
          const minCenter =
            viewportWidth >= WIDE_LAYOUT_BREAKPOINT ? MIN_CENTER_WIDTH : COMPACT_MIN_CENTER_WIDTH;
          assert.ok(layout.centerWidth >= minCenter);
          const used = layout.leftWidth + layout.centerWidth + (layout.rightVisible ? layout.rightWidth : 0);
          assert.equal(used, viewportWidth);
        }
      }
    }
  }
});

test("layout: compact docked windows still open sidebars at their normal width", () => {
  // 512px is the smallest docked window: the left sidebar keeps the compact minimum center.
  const left = computeSidebarLayout({ ...base, viewportWidth: 512, rightOpen: false });
  assert.equal(left.narrow, false);
  assert.equal(left.leftCollapsed, false);
  assert.equal(left.leftWidth, LEFT_SIDEBAR_WIDTH);
  assert.equal(left.centerWidth, 512 - LEFT_SIDEBAR_WIDTH);

  // At 800px the left sidebar opens while 528px stays for the conversation.
  const split = computeSidebarLayout({ ...base, viewportWidth: 800, rightOpen: false });
  assert.equal(split.leftCollapsed, false);
  assert.equal(split.centerWidth, 800 - LEFT_SIDEBAR_WIDTH);

  // The right preview can still dock in compact windows once it leaves the floor.
  const preview = computeSidebarLayout({ ...base, viewportWidth: 700, leftOpen: false, focused: "right" });
  assert.equal(preview.narrow, false);
  assert.equal(preview.rightVisible, true);
  assert.ok(preview.rightWidth >= PREVIEW_MIN_WIDTH);
  assert.ok(preview.centerWidth >= COMPACT_MIN_CENTER_WIDTH);
});

test("Android keeps one full-width touch panel even after rotation", () => {
  for (const viewportWidth of [320, 412, 820, 1080]) {
    for (const fullscreenSidebar of [null, "left", "right"]) {
      const layout = computeSidebarLayout({ ...base, viewportWidth, mobile: true, fullscreenSidebar });
      assert.equal(layout.narrow, true);
      assert.equal(layout.fullscreenSidebar, fullscreenSidebar);
      assert.equal(layout.leftWidth, fullscreenSidebar === "left" ? viewportWidth : 0);
      assert.equal(layout.rightVisible, fullscreenSidebar === "right");
      assert.equal(layout.centerWidth, fullscreenSidebar ? 0 : viewportWidth);
    }
  }
});

test("layout: notification center stays clear of the right preview toolbar", () => {
  const viewportWidth = 765;
  const layout = computeSidebarLayout({
    ...base,
    viewportWidth,
    focused: "right",
    rightOpen: true,
    rightWidth: 460,
  });
  assert.equal(layout.narrow, false);
  assert.equal(layout.rightVisible, true);
  const placement = computeNotificationPlacement(layout);
  assert.equal(placement.fullscreenPreview, false);
  assert.ok(placement.right !== null && placement.width !== null);
  const notificationRight = viewportWidth - placement.right;
  const previewLeft = viewportWidth - layout.rightWidth;
  assert.ok(
    notificationRight <= previewLeft - NOTIFICATION_CENTER_MARGIN,
    "notification right edge stays left of the preview header",
  );
  assert.ok(
    notificationRight - placement.width >= layout.leftWidth + NOTIFICATION_CENTER_MARGIN,
    "notification fits inside the conversation column",
  );

  const wide = computeSidebarLayout({
    ...base,
    viewportWidth: 1280,
    leftOpen: true,
    rightOpen: true,
    focused: "right",
  });
  const widePlacement = computeNotificationPlacement(wide);
  assert.equal(widePlacement.right, wide.rightWidth + NOTIFICATION_CENTER_MARGIN);
  assert.equal(widePlacement.width, 380);

  const closed = computeNotificationPlacement(
    computeSidebarLayout({ ...base, rightOpen: false }),
  );
  assert.deepEqual(closed, { right: null, width: null, fullscreenPreview: false });

  const narrowPreview = computeNotificationPlacement(
    computeSidebarLayout({
      ...base,
      viewportWidth: 390,
      fullscreenSidebar: "right",
    }),
  );
  assert.deepEqual(narrowPreview, { right: null, width: null, fullscreenPreview: true });
  const narrowMain = computeNotificationPlacement(
    computeSidebarLayout({ ...base, viewportWidth: 390, fullscreenSidebar: null }),
  );
  assert.deepEqual(narrowMain, { right: null, width: null, fullscreenPreview: false });
});

test("layout: notification CSS clears headers without blocking pointer events", () => {
  const styles = readFileSync(
    fileURLToPath(new URL("../src/styles.css", import.meta.url)),
    "utf8",
  );
  const baseRule = /\.notification-center\s*\{([^}]*)\}/.exec(styles);
  assert.ok(baseRule, "missing .notification-center rule");
  assert.match(baseRule[1], /top:\s*calc\(70px \+ var\(--window-titlebar-height/);
  assert.match(baseRule[1], /pointer-events:\s*none/);
  const listRule = /\.notification-list\s*\{([^}]*)\}/.exec(styles);
  assert.ok(listRule, "missing .notification-list rule");
  assert.match(listRule[1], /pointer-events:\s*auto/);

  const mobile = readFileSync(
    fileURLToPath(new URL("../src/mobile.css", import.meta.url)),
    "utf8",
  );
  const fullscreenRule =
    /\.app-shell\.narrow\s+\.notification-center\.preview-fullscreen\s*\{([^}]*)\}/.exec(
      mobile,
    );
  assert.ok(fullscreenRule, "missing narrow fullscreen-preview notification rule");
  assert.match(fullscreenRule[1], /top:\s*calc\(46px \+ 34px \+ 16px/);
});

test("settings: switching tabs resets the settings pane scroll position", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../src/components/AppSettingsModal.tsx", import.meta.url)),
    "utf8",
  );
  const paneBody = /<div className="settings-pane-body"[^>]*>/.exec(source);
  assert.ok(paneBody, "missing .settings-pane-body");
  assert.match(paneBody[0], /key=\{tab\}/);
  assert.doesNotMatch(
    source,
    /key=\{android \? tab : "desktop"\}/,
    "desktop tabs must not share one persistent scrolled pane body",
  );
});

test("layout: modal overlays leave the desktop titlebar interactive", () => {
  const styles = readFileSync(
    fileURLToPath(new URL("../src/styles.css", import.meta.url)),
    "utf8",
  );
  const titlebarRule = /\.window-titlebar\s*\{([^}]*)\}/.exec(styles);
  assert.ok(titlebarRule, "missing .window-titlebar rule");
  const overlayRule = /\.modal-overlay\s*\{([^}]*)\}/.exec(styles);
  assert.ok(overlayRule, "missing .modal-overlay rule");
  const titlebarZ = Number(/z-index:\s*(\d+)/.exec(titlebarRule[1])?.[1]);
  const overlayZ = Number(/z-index:\s*(\d+)/.exec(overlayRule[1])?.[1]);
  assert.ok(titlebarZ > overlayZ, "titlebar stacks above the modal overlay");

  const bodyRule = /body:has\(\.app-frame\.has-window-titlebar\)\s*\{([^}]*)\}/.exec(
    styles,
  );
  assert.ok(bodyRule, "missing body titlebar-height variable rule");
  assert.match(bodyRule[1], /--window-titlebar-height:\s*38px/);

  const overlayOffsetRule =
    /body:has\(\.app-frame\.has-window-titlebar\)\s+\.modal-overlay\s*\{([^}]*)\}/.exec(
      styles,
    );
  assert.ok(overlayOffsetRule, "modal overlay must start below the titlebar");
  assert.match(overlayOffsetRule[1], /top:\s*var\(--window-titlebar-height/);

  const modalRule =
    /body:has\(\.app-frame\.has-window-titlebar\)\s+\.modal\s*\{([^}]*)\}/.exec(styles);
  assert.ok(modalRule, "missing modal max-height adjustment for the titlebar");
  assert.match(
    modalRule[1],
    /max-height:\s*calc\(100vh - 48px - var\(--window-titlebar-height/,
  );
  const settingsRule =
    /body:has\(\.app-frame\.has-window-titlebar\)\s+\.modal\.settings\s*\{([^}]*)\}/.exec(
      styles,
    );
  assert.ok(settingsRule, "missing settings modal height adjustment for the titlebar");
  assert.match(
    settingsRule[1],
    /max-height:\s*calc\(100vh - 48px - var\(--window-titlebar-height/,
  );

  const ui = readFileSync(
    fileURLToPath(new URL("../src/components/ui.tsx", import.meta.url)),
    "utf8",
  );
  const targets = /function modalBackgroundTargets\(\)[\s\S]*?\n\}/.exec(ui);
  assert.ok(targets, "missing modalBackgroundTargets");
  assert.match(targets[0], /window-titlebar/);
  assert.match(targets[0], /child\.contains\(titlebar\)/);
});

test("layout: the hidden skip link is fully above the viewport below the titlebar", () => {
  const styles = readFileSync(
    fileURLToPath(new URL("../src/styles.css", import.meta.url)),
    "utf8",
  );
  const skipLink = /\.skip-link\s*\{([^}]*)\}/.exec(styles);
  assert.ok(skipLink, "missing .skip-link rule");
  assert.match(skipLink[1], /top:\s*calc\(8px \+ var\(--window-titlebar-height, 0px\)\)/);
  assert.match(
    skipLink[1],
    /transform:\s*translateY\(calc\(-100% - 16px - var\(--window-titlebar-height, 0px\)\)\)/,
  );
  const focus = /\.skip-link:focus\s*\{([^}]*)\}/.exec(styles);
  assert.ok(focus, "missing .skip-link:focus rule");
  assert.match(focus[1], /transform:\s*translateY\(0\)/);
});
