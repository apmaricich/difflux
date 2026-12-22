/**
 * CLI argument parsing for Difflux.
 */

import { existsSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import {
  DEFAULT_INTERVAL_MS,
  MIN_INTERVAL_MS,
  MAX_INTERVAL_MS,
} from "./constants.js";
import { readConfig } from "./config.js";

const MAX_CONTEXT_LINES = 100;
// argv[0] is the node executable and argv[1] is the script path; parse only the rest.
const SCRIPT_PREFIX_LENGTH = 2;
const FLAG_PREFIX_LENGTH = 2;

/**
 * Tokenize raw arguments into flags and positional arguments.
 *
 * Recognized shapes per token:
 * - `--flag=value`  -> flag with an inline value
 * - `--flag`        -> boolean flag
 * - `--`            -> end of flags; everything after is positional
 * - anything else   -> positional argument
 *
 * @param {string[]} argv - Raw arguments (after skipping node and script path).
 * @returns {{ flags: Map<string, string>, booleanFlags: Set<string>, positional: string[] }}
 */
function tokenize(argv) {
  const flags = new Map();
  const booleanFlags = new Set();
  const positional = [];
  let flagsEnded = false;

  for (const token of argv) {
    if (flagsEnded) {
      positional.push(token);
      continue;
    }
    if (token === "--") {
      flagsEnded = true;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq === -1) {
        booleanFlags.add(token.slice(FLAG_PREFIX_LENGTH));
      } else {
        flags.set(token.slice(FLAG_PREFIX_LENGTH, eq), token.slice(eq + 1));
      }
      continue;
    }
    positional.push(token);
  }

  return { flags, booleanFlags, positional };
}

/**
 * Parse a finite integer flag value with a named prompt for the error message.
 * @param {string} name - Flag name shown in errors (e.g. "--interval").
 * @param {string} raw - Raw value from the flag.
 * @returns {number} Parsed integer.
 */
function parseIntegerFlag(name, raw) {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || Number.isNaN(value)) {
    throw new Error(`Invalid ${name}: ${raw}. Must be a finite number.`);
  }
  return value;
}

/**
 * Parse CLI arguments.
 * @param {string[]} argv - Process arguments (includes node executable and script path).
 * @returns {object} Parsed CLI configuration.
 */
export function parseArgs(argv) {
  const { flags, booleanFlags, positional } = tokenize(
    argv.slice(SCRIPT_PREFIX_LENGTH),
  );

  // A leading "tree" or "ui" is the command; everything else is a path target.
  const isTreeCommand = positional[0] === "tree";
  const isUiCommand = positional[0] === "ui";
  const command = isUiCommand ? "ui" : isTreeCommand ? "tree" : undefined;
  const targetArg = isUiCommand || isTreeCommand ? positional[1] : positional[0];

  const currentDir = flags.get("cwd") ?? process.cwd();
  const configPath = flags.get("config") ?? null;
  const isHelpRequested = booleanFlags.has("help");
  const isWatchMode = booleanFlags.has("watch");
  const isWordWrapRequested = booleanFlags.has("word-wrap");
  const isNoSyntaxRequested = booleanFlags.has("no-syntax");
  const isStackedRequested = booleanFlags.has("stacked");

  // --interval= requires a finite positive integer in [MIN_INTERVAL_MS, MAX_INTERVAL_MS].
  const intervalRaw = flags.get("interval");
  const intervalMs = intervalRaw !== undefined
    ? parseIntegerFlag("--interval", intervalRaw)
    : DEFAULT_INTERVAL_MS;

  if (
    intervalRaw !== undefined &&
    (intervalMs < MIN_INTERVAL_MS || intervalMs > MAX_INTERVAL_MS)
  ) {
    throw new Error(
      `Invalid --interval: ${intervalRaw}. ` +
        `Must be a finite positive integer between ${MIN_INTERVAL_MS} and ${MAX_INTERVAL_MS} milliseconds.`,
    );
  }

  // Read config file for defaults
  const config = readConfig(configPath);
  const hScrollStep = config.hScrollStep;
  const treeIndent = config.treeIndent;
  const typewriterCursor = config.typewriterCursor;
  const sidebarWidth = config.sidebarWidth;

  // --word-wrap forces the config file's wordWrap to true; otherwise the
  // config file's value (default false) is used.
  const wordWrap = isWordWrapRequested || config.wordWrap;

  // --no-syntax forces the config file's syntaxHighlight to false; otherwise
  // the config file's value (default true) is used.
  const syntaxHighlight = !isNoSyntaxRequested && config.syntaxHighlight;

  // --stacked forces the config file's diffMode to "stacked"; otherwise the
  // config file's value (default "grouped") is used.
  const diffMode = isStackedRequested ? "stacked" : config.diffMode;

  // --context= overrides the config file's context value.
  const contextRaw = flags.get("context");
  const contextLines = contextRaw !== undefined
    ? parseIntegerFlag("--context", contextRaw)
    : config.context;

  if (
    contextRaw !== undefined &&
    (contextLines < 0 || contextLines > MAX_CONTEXT_LINES)
  ) {
    throw new Error(
      `Invalid --context: ${contextRaw}. ` +
        `Must be a non-negative integer between 0 and ${MAX_CONTEXT_LINES}.`,
    );
  }

  // Resolve the target path and require it to stay inside the current directory.
  let relativeTarget = "";
  if (targetArg !== undefined) {
    if (isAbsolute(targetArg)) {
      throw new Error(
        `Target must be inside the current directory: ${targetArg}`,
      );
    }
    const targetPath = resolve(currentDir, targetArg);
    relativeTarget = relative(currentDir, targetPath);

    if (relativeTarget.startsWith("..") || isAbsolute(relativeTarget)) {
      throw new Error(
        `Target must be inside the current directory: ${targetPath}`,
      );
    }

    if (!existsSync(targetPath)) {
      throw new Error(`Target path does not exist: ${targetArg}`);
    }
  }

  return {
    currentDir,
    command,
    relativeTarget,
    isHelpRequested,
    isWatchMode,
    intervalMs,
    contextLines,
    hScrollStep,
    treeIndent,
    syntaxHighlight,
    highlight: config.highlight,
    diffMode,
    typewriterCursor,
    sidebarWidth,
    wordWrap,
  };
}
