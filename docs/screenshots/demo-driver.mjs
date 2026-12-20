#!/usr/bin/env node
/**
 * AI-driver for the difflux `ui` demo recording.
 *
 * Simulates an AI agent editing the throwaway example repo mid-session:
 *   1. ~3s after launch — modify src/api.js (bump the API timeout constant).
 *   2. ~4s after launch — modify src/utils.js (bump the truncate default).
 *   3. ~5.5s after launch — add a NEW untracked file src/logger.js.
 *
 * Uses only Node built-ins (no dependencies). Exits cleanly after completing
 * its edits (well under ~8s). Idempotent and safe if the repo is reset
 * mid-run: each edit is a no-op when its precondition is already met, and any
 * failure is swallowed so the process still exits 0.
 *
 * Usage: node demo-driver.mjs <repoDir>
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

// ~3s after launch: tracked api.js edit; ~1s later: tracked utils.js edit;
// ~1.5s later: new untracked file.
const TRACKED_EDIT_DELAY_MS = 3000;
const UTILS_EDIT_DELAY_MS = 1000;
const UNTRACKED_EDIT_DELAY_MS = 1500;

// Slice past argv[0] (node) and argv[1] (script) to get to the first argument.
const ARGV_START_INDEX = 2;
const [repoDir] = process.argv.slice(ARGV_START_INDEX);

if (!repoDir) {
  console.error("Usage: node demo-driver.mjs <repoDir>");
  process.exit(1);
}

const srcDir = path.join(repoDir, "src");
const apiPath = path.join(srcDir, "api.js");
const utilsPath = path.join(srcDir, "utils.js");
const loggerPath = path.join(srcDir, "logger.js");

/** Marker lines used to make the edits idempotent, verifiable changes. */
const BEFORE = "export const API_TIMEOUT_MS = 5000;";
const AFTER = "export const API_TIMEOUT_MS = 15000;";
const UTILS_BEFORE = "export function truncate(text, max = 60)";
const UTILS_AFTER = "export function truncate(text, max = 80)";

const LOGGER_SOURCE = [
  "// Lightweight leveled logger for task-cli.",
  "const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };",
  "const threshold = LEVELS[process.env.TASK_CLI_LOG_LEVEL ?? 'info'] ?? LEVELS.info;",
  "",
  "export function log(level, message, ...meta) {",
  "  const value = LEVELS[level] ?? LEVELS.info;",
  "  if (value < threshold) return;",
  "  const line = `[${level.toUpperCase()}] ${message}`;",
  "  if (meta.length > 0) {",
  "    console.log(line, meta);",
  "  } else {",
  "    console.log(line);",
  "  }",
  "}",
  "",
  "export function logError(message, ...meta) {",
  "  log('error', message, ...meta);",
  "}",
  "",
].join("\n");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Apply the tracked-file edit. Returns true when the file is in the edited state. */
function editApi() {
  try {
    if (!existsSync(apiPath)) return false;
    const text = readFileSync(apiPath, "utf8");
    if (text.includes(AFTER)) return true; // already edited — idempotent
    if (!text.includes(BEFORE)) return false; // unexpected content — leave alone
    writeFileSync(apiPath, text.replace(BEFORE, AFTER));
    return true;
  } catch {
    return false; // repo reset mid-run — exit cleanly
  }
}

/** Apply the utils.js edit. Returns true when the file is in the edited state. */
function editUtils() {
  try {
    if (!existsSync(utilsPath)) return false;
    const text = readFileSync(utilsPath, "utf8");
    if (text.includes(UTILS_AFTER)) return true; // already edited — idempotent
    if (!text.includes(UTILS_BEFORE)) return false; // unexpected content — leave alone
    writeFileSync(utilsPath, text.replace(UTILS_BEFORE, UTILS_AFTER));
    return true;
  } catch {
    return false; // repo reset mid-run — exit cleanly
  }
}

/** Add the new untracked file. Returns true when the file exists. */
function addLogger() {
  try {
    if (existsSync(loggerPath)) return true; // already present — idempotent
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(loggerPath, LOGGER_SOURCE);
    return true;
  } catch {
    return false; // repo reset mid-run — exit cleanly
  }
}

async function main() {
  await sleep(TRACKED_EDIT_DELAY_MS);
  editApi();
  await sleep(UTILS_EDIT_DELAY_MS);
  editUtils();
  await sleep(UNTRACKED_EDIT_DELAY_MS);
  addLogger();
}

main()
  .then(() => process.exit(0))
  .catch(() => process.exit(0));
