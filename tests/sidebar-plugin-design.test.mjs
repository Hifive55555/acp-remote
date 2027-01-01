import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = (path) => readFileSync(`${root}${path}`, "utf8");

test("sidebar plugins use borderless rows and one surface only when expanded", () => {
  const css = source("src/styles.css");
  const widgets = source("src/components/SidebarPluginWidgets.tsx");

  const plugins = css.match(/\.sidebar-plugins\s*\{[^}]*\}/)?.[0] || "";
  assert.doesNotMatch(plugins, /border-top/);

  const card =
    css.match(
      /\.sidebar-plugin-card\s*\{[^}]*--plugin-accent:\s*var\(--muted-foreground\)[^}]*\}/,
    )?.[0] || "";
  assert.match(card, /border:\s*0\s*;/);
  assert.match(card, /background:\s*transparent\s*;/);

  const expanded = css.match(/\.sidebar-plugin-card\.expanded\s*\{[^}]*\}/)?.[0] || "";
  assert.match(expanded, /background:/);

  const foot = css.match(/\.sidebar-foot\s*\{[^}]*\}/)?.[0] || "";
  assert.doesNotMatch(foot, /border-top/);

  assert.match(widgets, /sidebar-plugin-card \$\{collapsed \? "collapsed" : "expanded"\}/);
  assert.match(widgets, /<div className="sidebar-plugin-body">\{children\}<\/div>/);
});
