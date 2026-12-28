import test from "node:test";
import assert from "node:assert/strict";
import { resolveWorkspaceLink } from "../src/lib/preview.ts";

test("preview links: resolves workspace-relative markdown links", () => {
  assert.equal(
    resolveWorkspaceLink("", "./.local/reports/ACP-Remote-competitive-analysis.pdf"),
    ".local/reports/ACP-Remote-competitive-analysis.pdf",
  );
  assert.equal(
    resolveWorkspaceLink("", "./docs/competitive-analysis.md"),
    "docs/competitive-analysis.md",
  );
  assert.equal(resolveWorkspaceLink("", "docs/guide.md#install"), "docs/guide.md");
  assert.equal(resolveWorkspaceLink("", "docs/my%20guide.md"), "docs/my guide.md");
  assert.equal(resolveWorkspaceLink("docs/guide.md", "../README.md"), "README.md");
  assert.equal(resolveWorkspaceLink("docs/a/b.md", "../../docs/c.md"), "docs/c.md");
});

test("preview links: ignores external links and escapes outside the workspace", () => {
  assert.equal(resolveWorkspaceLink("", "https://example.com/a.md"), null);
  assert.equal(resolveWorkspaceLink("", "mailto:a@example.com"), null);
  assert.equal(resolveWorkspaceLink("", "#heading"), null);
  assert.equal(resolveWorkspaceLink("", "../outside.md"), null);
  assert.equal(resolveWorkspaceLink("docs/guide.md", "../../outside.md"), null);
  assert.equal(resolveWorkspaceLink("", "/absolute/path.md"), null);
  assert.equal(resolveWorkspaceLink("", "//example.com/a.md", "/home/me/project"), null);
});

test("preview links: resolves absolute paths inside the workspace", () => {
  assert.equal(
    resolveWorkspaceLink("", "/home/me/project/docs/guide.md", "/home/me/project"),
    "docs/guide.md",
  );
  assert.equal(
    resolveWorkspaceLink("", "/home/me/project/docs/guide.md#install", "/home/me/project/"),
    "docs/guide.md",
  );
  assert.equal(
    resolveWorkspaceLink("", "/home/me/project/docs/my%20guide.md", "/home/me/project"),
    "docs/my guide.md",
  );
  assert.equal(
    resolveWorkspaceLink("", "/home/me/project/../project/README.md", "/home/me/project"),
    "README.md",
  );
  // Absolute paths outside the workspace (or the workspace root itself) are rejected.
  assert.equal(resolveWorkspaceLink("", "/home/me/other/README.md", "/home/me/project"), null);
  assert.equal(resolveWorkspaceLink("", "/home/me/project", "/home/me/project"), null);
  assert.equal(resolveWorkspaceLink("", "/home/me/project/README.md"), null);
});

test("preview links: resolves Windows absolute paths inside the workspace", () => {
  assert.equal(
    resolveWorkspaceLink("", "C:\\work\\project\\docs\\guide.md", "C:\\work\\project"),
    "docs/guide.md",
  );
  assert.equal(
    resolveWorkspaceLink("", "c:/work/project/README.md", "C:\\work\\project"),
    "README.md",
  );
  assert.equal(
    resolveWorkspaceLink("", "D:\\work\\project\\README.md", "C:\\work\\project"),
    null,
  );
});
