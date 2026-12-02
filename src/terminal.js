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
 * The bar shows `<folder name>: <commit message>` on the left and the diff
 * summary (file/total counts) right-aligned, so the two never bleed
 * together. Plain text keeps the bar compact and lets it be truncated
 * to maxWidth — the commit message truncates first, the summary wins.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary (e.g. "3 files changed, +86 -101").
 * @param {number} [maxWidth] - Optional max visible width; text is truncated with an ellipsis.
 * @param {string} folderName - Name of the folder the command was run within (sanitized before display).
 * @returns {string} Formatted top status bar.
 */
export function formatTopStatusBar(commitMessage, summary = null, maxWidth = null, folderName) {
  const message = commitMessage ? sanitizeForTerminal(commitMessage) : "no commits";
  const summaryText = summary ? sanitizeForTerminal(summary) : "";
  const leftBase = `${sanitizeForTerminal(folderName)}: ${message}`;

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
 * Visible width of a line, ignoring ANSI escape sequences. Counts one column
 * per character (matching how the rest of the codebase measures width).
 * @param {string} line - Line that may contain ANSI SGR sequences.
 * @returns {number} Visible width in columns.
 */
function lineVisibleWidth(line) {
  if (!line) return 0;
  let width = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const seq = line.slice(i).match(/^\x1b\[[0-9;]*m/);
    if (ch === "\x1b" && seq) {
      i += seq[0].length;
      continue;
    }
    width += 1;
    i += 1;
  }
  return width;
}

/**
 * Maximum horizontal offset for a set of content lines: the widest line's
 * overflow past the terminal width (0 when every line fits). Used to clamp
 * the horizontal pan so the view can always reach the tail of the widest
 * line in the content.
 * @param {string[]} lines - Content lines.
 * @param {number} cols - Terminal width in columns.
 * @returns {number} Maximum valid horizontal offset (columns).
 */
export function maxHorizontalOffset(lines, cols) {
  let max = 0;
  for (const line of lines) {
    const width = lineVisibleWidth(line);
    if (width > cols) {
      max = Math.max(max, width - cols);
    }
  }
  return max;
}

/**
 * Truncate a line to a maximum visible width, carrying ANSI escape sequences
 * verbatim. Content lines are written to the terminal as-is, so an overlong
 * line would wrap onto extra rows and overflow the content region (pushing
 * the first lines of content off-screen). When startOffset is given, the
 * line is also cut off the left edge: the first startOffset visible
 * characters are dropped, and escape sequences seen before the cut are
 * carried verbatim so the terminal reconstructs the right SGR state for
 * the visible portion. Any open SGR state is closed with a reset so the
 * next line does not inherit it.
 * @param {string} line - Line to truncate (may contain ANSI SGR sequences).
 * @param {number} cols - Maximum visible width in columns.
 * @param {number} [startOffset] - Visible columns to skip from the left.
 * @returns {string} Truncated line.
 */
export function truncateLineToWidth(line, cols, startOffset = 0) {
  if (!line) return line;
  const parts = [];
  let width = 0;
  let col = 0;
  let truncated = false;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    // Carry ANSI SGR escape sequences verbatim; track them without counting
    const seq = line.slice(i).match(/^\x1b\[[0-9;]*m/);
    if (ch === "\x1b" && seq) {
      parts.push(seq[0]);
      i += seq[0].length;
      continue;
    }
    if (col < startOffset) {
      truncated = true;
      col += 1;
      i += 1;
      continue;
    }
    if (width >= cols) {
      truncated = true;
      break;
    }
    parts.push(ch);
    width += 1;
    col += 1;
    i += 1;
  }
  if (truncated) {
    parts.push(ANSI.RESET);
  }
  return parts.join("");
}

/**
 * Render a watch mode frame with scroll anchoring and status bars.
 * @param {string} content - Content to display.
 * @param {{scrollOffset: number}} state - Scroll state.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 */
export function renderWatchFrame(content, state, commitMessage, summary = null, folderName, branchName) {
  const dims = getTerminalDimensions();
  const lines = content.split("\n");
  const totalLines = lines.length;
  // Reserve 1 row for top status bar, 1 row for bottom status bar
  const visibleRows = dims.rows - STATUS_BAR_ROWS;

  // Clamp vertical scroll offset to valid range
  const maxOffset = Math.max(0, totalLines - visibleRows);
  const startLine = Math.min(Math.max(0, state.scrollOffset), maxOffset);

  // Build visible frame
  const visibleLines = lines.slice(startLine, startLine + visibleRows);

  // Clamp horizontal scroll offset to the widest line in the visible window
  const maxHOffset = maxHorizontalOffset(visibleLines, dims.cols);
  const hScrollOffset = Math.min(Math.max(0, state.hScrollOffset ?? 0), maxHOffset);
  state.hScrollOffset = hScrollOffset;
  state.maxHOffset = maxHOffset;

  // Top status bar (full width, with optional diff summary)
  const topStatusBar = formatTopStatusBar(commitMessage, summary, dims.cols, folderName);

  // Bottom status bar: branch name (left) and the horizontal pan indicator
  // (left), with the watching/quit text right-aligned. The watching text keeps
  // right priority — the left segment is truncated with an ellipsis on narrow
  // terminals, similar to formatTopStatusBar's left-truncation-first logic.
  const rightText = "Watching... (q to quit)";
  const branch = branchName ? sanitizeForTerminal(branchName) : "";
  const panIndicator = maxHOffset > 0 ? `H ${hScrollOffset}/${maxHOffset} · ` : "";
  let leftText;
  if (branch && panIndicator) leftText = `${branch} · ${panIndicator}`;
  else if (branch) leftText = branch;
  else leftText = panIndicator;

  const maxWidth = dims.cols;
  let right = rightText;
  let left = leftText;
  if (right.length > maxWidth - 1) {
    // Watching text alone is too wide: give it the whole bar and truncate it.
    // eslint-disable-next-line no-magic-numbers
    right = `${right.slice(0, Math.max(0, maxWidth - 2))}…`;
    left = "";
  } else {
    // Truncate the left segment to leave room for the right-aligned text.
    const leftBudget = Math.max(0, maxWidth - right.length - 1);
    if (left.length > leftBudget) {
      left = `${left.slice(0, Math.max(0, leftBudget - 1))}…`;
    }
  }

  const gap = Math.max(0, maxWidth - left.length - right.length);
  const bottomVisible = `${left}${" ".repeat(gap)}${right}`.slice(0, maxWidth);
  const bottomStatusBar = truncateLineToWidth(
    `${ANSI.DIM}${bottomVisible}${ANSI.RESET}`,
    dims.cols,
  );

  // Set scroll region to content area (rows 2 to dims.rows-1)
  process.stdout.write(`\x1b[2;${dims.rows - 1}r`);

  // Clear screen and render top status bar
  process.stdout.write(TERMINAL.CLEAR_SCREEN);
  process.stdout.write(topStatusBar);

  // Move cursor to content area (row 2)
  process.stdout.write("\x1b[2;1H");
  process.stdout.write(visibleLines.map((line) => truncateLineToWidth(line, dims.cols, hScrollOffset)).join("\n"));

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
