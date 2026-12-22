/**
 * Configuration file support for Difflux.
 * Reads JSON config from ~/.config/difflux/config.json.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const CONFIG_DIR = join(homedir(), ".config", "difflux");
const CONFIG_FILE = join(CONFIG_DIR, "config.json");

const MAX_TREE_INDENT = 10;

const MIN_SIDEBAR_WIDTH = 16;
const MAX_SIDEBAR_WIDTH = 60;

const HIGHLIGHT_MODES = new Set(["lineNumberFG", "gutterBG", "lineBG"]);

const DIFF_MODES = new Set(["grouped", "stacked"]);

const DEFAULT_CONFIG = {
  context: 0,
  hScrollStep: 1,
  treeIndent: 3,
  syntaxHighlight: true,
  highlight: "lineBG",
  diffMode: "grouped",
  typewriterCursor: false,
  wordWrap: false,
  sidebarWidth: 30,
};

/**
 * Read and validate the user's difflux configuration.
 * @param {string|null} [configPath] - Override path for config file (used in tests).
 * @returns {object} Validated configuration object.
 * @throws {Error} If the config file exists but contains invalid JSON.
 * @throws {Error} If the context value is not a non-negative integer.
 * @throws {Error} If the hScrollStep value is not a positive integer.
 * @throws {Error} If the treeIndent value is not a non-negative integer between 0 and 10.
 * @throws {Error} If the syntaxHighlight value is not a boolean.
 * @throws {Error} If the highlight value is not one of "lineNumberFG", "gutterBG", or "lineBG".
 * @throws {Error} If the diffMode value is not one of "grouped" or "stacked".
 * @throws {Error} If the typewriterCursor value is not a boolean.
 * @throws {Error} If the wordWrap value is not a boolean.
 * @throws {Error} If the sidebarWidth value is not an integer between 16 and 60.
 */
export function readConfig(configPath = null) {
  const file = configPath || CONFIG_FILE;
  try {
    const raw = readFileSync(file, "utf8");
    const config = JSON.parse(raw);

    if (config.context !== undefined) {
      if (
        !Number.isInteger(config.context) ||
        config.context < 0
      ) {
        throw new Error(
          `Invalid config: "context" must be a non-negative integer, got ${JSON.stringify(config.context)}.`,
        );
      }
    }

    if (config.hScrollStep !== undefined) {
      if (
        !Number.isInteger(config.hScrollStep) ||
        config.hScrollStep < 1
      ) {
        throw new Error(
          `Invalid config: "hScrollStep" must be a positive integer, got ${JSON.stringify(config.hScrollStep)}.`,
        );
      }
    }

    if (config.syntaxHighlight !== undefined && typeof config.syntaxHighlight !== "boolean") {
      throw new Error(
        `Invalid config: "syntaxHighlight" must be a boolean, got ${JSON.stringify(config.syntaxHighlight)}.`,
      );
    }

    if (config.highlight !== undefined && !HIGHLIGHT_MODES.has(config.highlight)) {
      throw new Error(
        `Invalid config: "highlight" must be one of "lineNumberFG", "gutterBG", or "lineBG", got ${JSON.stringify(config.highlight)}.`,
      );
    }

    if (config.diffMode !== undefined && !DIFF_MODES.has(config.diffMode)) {
      throw new Error(
        `Invalid config: "diffMode" must be one of "grouped" or "stacked", got ${JSON.stringify(config.diffMode)}.`,
      );
    }

    if (config.typewriterCursor !== undefined && typeof config.typewriterCursor !== "boolean") {
      throw new Error(
        `Invalid config: "typewriterCursor" must be a boolean, got ${JSON.stringify(config.typewriterCursor)}.`,
      );
    }

    if (config.wordWrap !== undefined && typeof config.wordWrap !== "boolean") {
      throw new Error(
        `Invalid config: "wordWrap" must be a boolean, got ${JSON.stringify(config.wordWrap)}.`,
      );
    }

    if (config.treeIndent !== undefined) {
      if (
        !Number.isInteger(config.treeIndent) ||
        config.treeIndent < 0 ||
        config.treeIndent > MAX_TREE_INDENT
      ) {
        throw new Error(
          `Invalid config: "treeIndent" must be a non-negative integer between 0 and ${MAX_TREE_INDENT}, got ${JSON.stringify(config.treeIndent)}.`,
        );
      }
    }

    if (config.sidebarWidth !== undefined) {
      if (
        !Number.isInteger(config.sidebarWidth) ||
        config.sidebarWidth < MIN_SIDEBAR_WIDTH ||
        config.sidebarWidth > MAX_SIDEBAR_WIDTH
      ) {
        throw new Error(
          `Invalid config: "sidebarWidth" must be an integer between ${MIN_SIDEBAR_WIDTH} and ${MAX_SIDEBAR_WIDTH}, got ${JSON.stringify(config.sidebarWidth)}.`,
        );
      }
    }

    // hunkDisplay is deprecated and silently ignored — strip it so callers never see it again.
    delete config.hunkDisplay;

    return { ...DEFAULT_CONFIG, ...config };
  } catch (err) {
    // ENOENT means the file doesn't exist — return defaults
    if (err.code === "ENOENT") {
      return { ...DEFAULT_CONFIG };
    }

    // Any other error (parse failure, validation) re-throws
    throw err;
  }
}
