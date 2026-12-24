#!/usr/bin/env node
// Build Codex's model catalog from the provider's GET /models endpoint.
//
// Codex ACP shows the model picker from its model catalog, which by default is
// Codex's built-in list (gpt-5.5, gpt-5.2, ...) and often does not match the
// models a custom gateway actually serves. This script keeps the Codex catalog
// in sync with the gateway's /v1/models, using a template catalog for the
// per-model metadata Codex requires.
//
// Usage on the server that runs codex-acp:
//   node scripts/sync-codex-models.mjs \
//     --template ~/.codex/model-catalog.template.json \
//     --base-url https://api.example.com/v1 \
//     --api-key-env GATEWAY_API_KEY \
//     --config ~/.codex/config.toml
//
// The API key is read from the environment or from ~/.acp-remote/env
// (KEY=VALUE lines). Only models returned by /models and present in the
// template are written to the catalog.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const ALLOWED_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh"]);
const ALLOWED_MODALITIES = new Set(["text", "image"]);

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith("--")) continue;
    const key = item.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

function loadEnvFile() {
  const file = join(homedir(), ".acp-remote", "env");
  if (!existsSync(file)) return {};
  const out = {};
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[match[1]] = value;
  }
  return out;
}

function sanitizeModel(model) {
  const copy = { ...model };
  if (Array.isArray(copy.supported_reasoning_levels)) {
    copy.supported_reasoning_levels = copy.supported_reasoning_levels.filter((level) =>
      ALLOWED_EFFORTS.has(level?.effort),
    );
  }
  if (copy.default_reasoning_level && !ALLOWED_EFFORTS.has(copy.default_reasoning_level)) {
    copy.default_reasoning_level = "high";
  }
  if (copy.multi_agent_reasoning_effort && !ALLOWED_EFFORTS.has(copy.multi_agent_reasoning_effort)) {
    copy.multi_agent_reasoning_effort = "medium";
  }
  if (Array.isArray(copy.input_modalities)) {
    copy.input_modalities = copy.input_modalities.filter((modality) => ALLOWED_MODALITIES.has(modality));
  }
  return copy;
}

function ensureCatalogConfig(configPath, catalogPath) {
  if (!configPath || !existsSync(configPath)) return false;
  const text = readFileSync(configPath, "utf8");
  const line = `model_catalog_json = ${JSON.stringify(catalogPath)}`;
  if (/^\s*model_catalog_json\s*=/m.test(text)) {
    // Leave an existing line alone; report only if it points elsewhere.
    const current = text.match(/^\s*model_catalog_json\s*=\s*"([^"]*)"/m);
    if (current && resolve(current[1]) !== resolve(catalogPath)) {
      console.error(`warning: ${configPath} already sets model_catalog_json to ${current[1]}`);
    }
    return false;
  }
  const updated = `${line}\n${text}`;
  const tmp = `${configPath}.tmp`;
  writeFileSync(tmp, updated, { mode: 0o600 });
  renameSync(tmp, configPath);
  return true;
}

const args = parseArgs(process.argv.slice(2));
const templatePath = resolve(args.template || join(homedir(), ".codex", "model-catalog.template.json"));
const outPath = resolve(args.out || join(homedir(), ".codex", "model-catalog.json"));
const configPath = args.config === true ? join(homedir(), ".codex", "config.toml") : args.config ? resolve(args.config) : null;
const baseUrl = String(args["base-url"] || process.env.CODEX_MODELS_BASE_URL || "").replace(/\/+$/, "");
if (!baseUrl) {
  console.error("missing --base-url (or CODEX_MODELS_BASE_URL)");
  process.exit(2);
}
if (!existsSync(templatePath)) {
  console.error(`template catalog not found: ${templatePath}`);
  console.error("Create it from your Codex model catalog (e.g. cc-switch's model-catalog JSON).");
  process.exit(2);
}

const envFile = loadEnvFile();
let apiKey = process.env[String(args["api-key-env"] || "GATEWAY_API_KEY")];
if (!apiKey && args["api-key-env"]) apiKey = envFile[String(args["api-key-env"])];
if (!apiKey) apiKey = process.env.OPENAI_API_KEY || envFile.OPENAI_API_KEY || envFile.GATEWAY_API_KEY;

const headers = { Accept: "application/json" };
if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
const response = await fetch(`${baseUrl}/models`, { headers });
if (!response.ok) {
  console.error(`GET ${baseUrl}/models failed: HTTP ${response.status}`);
  process.exit(1);
}
const payload = await response.json();
const modelIds = (payload?.data || [])
  .map((model) => model && typeof model.id === "string" ? model.id : null)
  .filter(Boolean);
if (!modelIds.length) {
  console.error("the provider returned no models");
  process.exit(1);
}

const template = JSON.parse(readFileSync(templatePath, "utf8"));
const templateModels = Array.isArray(template) ? template : Array.isArray(template.models) ? template.models : [];
const bySlug = new Map(templateModels.map((model) => [model.slug, model]));
const available = [];
const missing = [];
for (const id of modelIds) {
  if (/image/i.test(id)) continue;
  const entry = bySlug.get(id);
  if (!entry) {
    missing.push(id);
    continue;
  }
  available.push(sanitizeModel(entry));
}
if (!available.length) {
  console.error("none of the provider's models exist in the template catalog");
  process.exit(1);
}
const tmp = `${outPath}.tmp`;
writeFileSync(tmp, JSON.stringify({ models: available }), { mode: 0o600 });
renameSync(tmp, outPath);
const changed = ensureCatalogConfig(configPath, outPath);
console.log(`catalog: ${outPath}`);
console.log(`models: ${available.map((model) => model.slug).join(", ")}`);
if (missing.length) console.log(`skipped (not in template): ${missing.join(", ")}`);
if (changed) console.log(`updated: ${configPath}`);
