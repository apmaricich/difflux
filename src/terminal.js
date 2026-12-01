/**
 * Terminal utilities for Difflux.
 * Handles terminal dimensions, rendering, and key input.
 */

import { ANSI, TERMINAL, STATUS_BAR_ROWS } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";

/**
 * Get terminal dimensions, falling back to environment variables and defaults.
 * @returns {{rows: number, cols: number}} Terminal dimensions.
 */
export function getTerminalDimensions() {
  // Prefer environment variables (set by shells, tmux, herdr, etc.)
  // as they reflect the actual terminal size in nested environments
  if (process.env.LINES && process.env.COLUMNS) {
    const rows = Number.parseInt(process.env.LINES, 10);
    const cols = Number.parseInt(process.env.COLUMNS, 10);
    if (rows > 0 && cols > 0) {
      return { rows, cols };
    }
  }

  // Fall back to process.stdout dimensions (available when stdout is a TTY)
  if (typeof process.stdout.columns === "number" && typeof process.stdout.rows === "number") {
    const cols = process.stdout.columns;
    const rows = process.stdout.rows;
    if (cols > 0 && rows > 0) {
      return { rows, cols };
    }
  }

  // Last resort: defaults
  return { rows: 24, cols: 80 };
}

/**
 * Format the top status bar text.
 * The bar shows `difflux: <commit message>` on the left and the diff
 * summary (file/total counts) right-aligned, so the two never bleed
 * together. Plain text keeps the bar compact and lets it be truncated
 * to maxWidth — the commit message truncates first, the summary wins.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary (e.g. "3 files changed, +86 -101").
 * @param {number} [maxWidth] - Optional max visible width; text is truncated with an ellipsis.
 * @returns {string} Formatted top status bar.
 */
export function formatTopStatusBar(commitMessage, summary = null, maxWidth = null) {
  const message = commitMessage ? sanitizeForTerminal(commitMessage) : "no commits";
  const summaryText = summary ? sanitizeForTerminal(summary) : "";
  const leftBase = `difflux: ${message}`;

  if (!maxWidth) {
    const content = summaryText ? `${leftBase} · ${summaryText}` : leftBase;
    return `${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}${ANSI.BOLD} ${content} ${ANSI.RESET}`;
  }

  let left = leftBase;
  let right = summaryText;

  if (right.length > maxWidth - 1) {
    // Summary alone is too wide: give it the whole bar and truncate it.
    // Leave one column for the trailing ellipsis.
    // eslint-disable-next-line no-magic-numbers
    right = `${right.slice(0, Math.max(0, maxWidth - 2))}…`;
    left = "";
  } else {
    // Truncate the commit message to leave room for the summary,
    // keeping at least one gap column between the two.
    // eslint-disable-next-line no-magic-numbers
    const leftBudget = Math.max(0, maxWidth - right.length - 2);
    if (left.length > leftBudget) {
      left = `${left.slice(0, Math.max(0, leftBudget - 1))}…`;
    }
  }

  const gap = Math.max(0, maxWidth - 1 - left.length - right.length);
  const visible = ` ${left}${" ".repeat(gap)}${right}`.slice(0, maxWidth);

  return `${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}${ANSI.BOLD}${visible}${ANSI.RESET}`;
}

/**
 * Render a watch mode frame with scroll anchoring and status bars.
 * @param {string} content - Content to display.
 * @param {{scrollOffset: number}} state - Scroll state.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 */
export function renderWatchFrame(content, state, commitMessage, summary = null) {
  const dims = getTerminalDimensions();
  const lines = content.split("\n");
  const totalLines = lines.length;
  // Reserve 1 row for top status bar, 1 row for bottom status bar
  const visibleRows = dims.rows - STATUS_BAR_ROWS;

  // Clamp scroll offset to valid range
  const maxOffset = Math.max(0, totalLines - visibleRows);
  const startLine = Math.min(Math.max(0, state.scrollOffset), maxOffset);

  // Build visible frame
  const visibleLines = lines.slice(startLine, startLine + visibleRows);

  // Top status bar (full width, with optional diff summary)
  const topStatusBar = formatTopStatusBar(commitMessage, summary, dims.cols);

  // Bottom status bar
  const atBottom = startLine >= maxOffset;
  const bottomStatusBar = !atBottom
    ? `${ANSI.BOLD}${ANSI.UNDERLINE}New changes available — press r to refresh${ANSI.RESET}`
    : `${ANSI.DIM}Watching... (q to quit)${ANSI.RESET}`;

  // Set scroll region to content area (rows 2 to dims.rows-1)
  process.stdout.write(`\x1b[2;${dims.rows - 1}r`);

  // Clear screen and render top status bar
  process.stdout.write(TERMINAL.CLEAR_SCREEN);
  process.stdout.write(topStatusBar);

  // Move cursor to content area (row 2)
  process.stdout.write("\x1b[2;1H");
  process.stdout.write(visibleLines.join("\n"));

  // Position cursor at bottom status bar (last line)
  process.stdout.write(`\x1b[${dims.rows};1H`);
  process.stdout.write(bottomStatusBar);

  // Reset scroll region to full screen
  process.stdout.write("\x1b[r");
}

/**
 * Setup raw terminal input mode with proper fallback.
 * Uses process.stdin.setRawMode when stdin is a TTY.
 * @returns {() => void} Cleanup function to restore terminal.
 */
export function setupRawInput() {
  let rawModeEnabled = false;

  if (process.stdin.isTTY) {
    try {
      process.stdin.setRawMode(true);
      rawModeEnabled = true;
    } catch {
      rawModeEnabled = false;
    }
  }

  process.stdin.resume();

  return () => {
    if (rawModeEnabled) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // Ignore restore errors
      }
    }
    process.stdin.pause();
  };
}
