#!/usr/bin/env node
// Regenerate THIRD-PARTY-NOTICES.md from the installed runtime dependency graph.
// Runtime = package.json dependencies + frontend devDependencies bundled by Vite.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(rootDir);

const manifest = JSON.parse(fs.readFileSync("package.json", "utf8"));

// These devDependencies are compiled into dist/ by Vite, so they ship to users.
const bundledDevDependencies = [
  "@fontsource-variable/inter",
  "@fontsource-variable/jetbrains-mono",
  "@mermaid-js/diagram-flowchart",
  "@mermaid-js/mermaid-base",
  "clsx",
  "katex",
  "lucide-react",
  "react",
  "react-dom",
  "react-markdown",
  "rehype-katex",
  "remark-gfm",
  "remark-math",
];

const runtimeRoots = [
  ...Object.keys(manifest.dependencies ?? {}),
  ...bundledDevDependencies,
];

const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const tree = JSON.parse(
  execFileSync(pnpm, ["list", "--depth", "0", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32",
  }),
)[0];

const direct = new Map();
for (const name of runtimeRoots) {
  const node = tree.dependencies?.[name] ?? tree.devDependencies?.[name];
  if (!node) {
    throw new Error(`Missing runtime dependency in pnpm list output: ${name}`);
  }
  direct.set(name, node.path);
}

function readPackageJsonAt(packageDir) {
  let dir = packageDir;
  while (dir !== path.dirname(dir)) {
    const file = path.join(dir, "package.json");
    if (fs.existsSync(file)) {
      try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (data.name && data.version) return { dir, data };
      } catch {
        // Some packages contain nested package.json files without metadata.
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

const packages = new Map();

function addPackage(packageDir) {
  const found = readPackageJsonAt(packageDir);
  if (!found) return;
  const { dir, data: pkg } = found;
  const key = `${pkg.name}@${pkg.version}`;
  if (packages.has(key)) return;
  packages.set(key, {
    name: pkg.name,
    version: pkg.version,
    dir,
    license: pkg.license,
    author: pkg.author,
    repository: pkg.repository,
    homepage: pkg.homepage,
  });

  const req = createRequire(path.join(dir, "package.json"));
  const dependencies = {
    ...(pkg.dependencies ?? {}),
    ...(pkg.optionalDependencies ?? {}),
    ...(pkg.peerDependencies ?? {}),
  };
  for (const dependency of Object.keys(dependencies)) {
    let resolved;
    try {
      resolved = req.resolve(dependency);
    } catch {
      // Type-only packages and platform-optional packages may not resolve here.
      continue;
    }
    addPackage(path.dirname(resolved));
  }
}

for (const dir of direct.values()) addPackage(dir);

const licenseFilePattern = /^(licen[cs]e|copying|notice)/i;

function licenseFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && licenseFilePattern.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function mitText(author) {
  const name =
    typeof author === "string"
      ? author
      : author && typeof author === "object"
        ? author.name
        : null;
  return `MIT License

Copyright (c) ${name || "the package authors"}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
}

function readLicense(pkg) {
  const files = licenseFiles(pkg.dir);
  if (files.length > 0) {
    return files
      .map((file) => {
        const text = fs
          .readFileSync(path.join(pkg.dir, file), "utf8")
          .replace(/\r\n/g, "\n")
          .trim();
        return `[${file}]\n${text}`;
      })
      .join("\n\n");
  }

  if (pkg.name.startsWith("@napi-rs/canvas-")) {
    const root = packages.get(`@napi-rs/canvas@${pkg.version}`);
    if (!root) throw new Error(`Cannot resolve license for ${pkg.name}@${pkg.version}`);
    return readLicense(root);
  }

  if (pkg.license === "MIT") return mitText(pkg.author);

  throw new Error(`No license file for ${pkg.name}@${pkg.version} (${pkg.license})`);
}

function repositoryUrl(repository) {
  if (!repository) return null;
  if (typeof repository === "string") return repository;
  if (typeof repository === "object" && repository.url) return repository.url;
  return null;
}

const sorted = [...packages.values()].sort(
  (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
);

function renderPackage(pkg) {
  const license = pkg.license || "See license text";
  const repository = repositoryUrl(pkg.repository) || pkg.homepage;
  const lines = [
    `### ${pkg.name} ${pkg.version}`,
    "",
    `- License: ${license}`,
  ];
  if (repository) lines.push(`- Repository: ${repository}`);
  lines.push("", "```text", readLicense(pkg), "```", "");
  return lines.join("\n");
}

const electronDir = path.join(rootDir, "node_modules", "electron");
const electronManifest = JSON.parse(
  fs.readFileSync(path.join(electronDir, "package.json"), "utf8"),
);
const electronLicense = fs
  .readFileSync(path.join(electronDir, "LICENSE"), "utf8")
  .replace(/\r\n/g, "\n")
  .trim();

const output = `# Third-Party Notices

ACP Remote includes the third-party components listed below. Each component
remains under its own license; this notice does not change those terms.

This file is generated by \`pnpm generate:notices\` from the installed runtime
dependency closure. Do not edit it by hand; update the generator or the
dependencies and regenerate.

The closure covers production dependencies plus frontend dependencies bundled
by Vite. Electron's bundled Chromium and Node.js license texts are shipped with
the application as \`LICENSES.chromium.html\` and \`LICENSE.electron.txt\`.

## Runtime dependencies

${sorted.map(renderPackage).join("\n")}

## Electron

### electron ${electronManifest.version}

- License: ${electronManifest.license}
- Repository: https://github.com/electron/electron

\`\`\`text
${electronLicense}
\`\`\`

## Platform-specific binaries

\`@napi-rs/canvas\` is distributed with a platform-specific binary package for
each supported platform, for example \`@napi-rs/canvas-linux-x64-gnu\` and
\`@napi-rs/canvas-win32-x64-msvc\`. The package selected for each build is
released under the MIT license and the same copyright notice as
\`@napi-rs/canvas\` reproduced above.
`;

fs.writeFileSync(path.join(rootDir, "THIRD-PARTY-NOTICES.md"), output);
console.log(
  `Wrote THIRD-PARTY-NOTICES.md (${sorted.length} runtime packages + Electron)`,
);
