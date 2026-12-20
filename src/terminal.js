/**
 * Terminal utilities for Difflux.
 * Handles terminal dimensions, rendering, and key input.
 */

import { ANSI, TERMINAL, STATUS_BAR_ROWS } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { buildRowModel, clipSpansToRow, cursorRowFor } from "./wordwrap.js";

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
export function lineVisibleWidth(line) {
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
 * Box height of the commit dialog: top border, title, input row, blank,
 * error row, hint row, bottom border.
 */
const DIALOG_HEIGHT = 7;  

/**
 * Inner content width of the dialog box (border plus one padding column on
 * each side).
 * @param {number} width - Total box width in columns.
 * @returns {number} Visible columns of dialog content.
 */
function dialogInnerWidth(width) {
  return Math.max(0, width - 4); // eslint-disable-line no-magic-numbers
}

/**
 * Pad an (ANSI-carrying) line out to a fixed visible width with spaces.
 * Only pads; never shrinks.
 * @param {string} line - Line that may contain ANSI SGR sequences.
 * @param {number} width - Target visible width.
 * @returns {string} Padded line.
 */
function padLineToWidth(line, width) {
  const visible = lineVisibleWidth(line);
  if (visible >= width) return line;
  return line + " ".repeat(width - visible);
}

/**
 * Render a content line as a full-width reversed (highlight) row.
 * The line is sliced to the visible window with the same routine used for the
 * normal rows, wrapped in reverse video, and inner resets are re-asserted
 * after every reset so the row does not un-reverse mid-line. The row is then
 * padded with spaces (inside the reverse) out to cols visible columns and
 * terminated with a reset so downstream rows are unaffected.
 * Pure function: no state, no I/O.
 * @param {string} line - Line to highlight (may contain ANSI SGR sequences).
 * @param {number} cols - Visible width to render in columns.
 * @param {number} [hScrollOffset=0] - Visible columns to skip from the left.
 * @returns {string} Reverse-video rendered, full-width line.
 */
export function highlightLine(line, cols, hScrollOffset = 0) {
  const sliced = truncateLineToWidth(line, cols, hScrollOffset);
  const wrapped = `${ANSI.REVERSE}${sliced}`.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.REVERSE}`);
  const padded = padLineToWidth(wrapped, cols);
  return `${padded}${ANSI.RESET}`;
}

/**
 * Wrap the visible characters of each span in a line with orange-background
 * bold text, closing the SGR pair immediately after the last visible
 * character of the span (reset bold + reset background — never a full
 * reset, which would destroy the underlying line's colors and the cursor
 * machinery). The base foreground color of the line is preserved.
 *
 * Spans are addressed in visible-character space (UTF-16 code units),
 * counted across the whole line while ANSI escape sequences are carried
 * verbatim and never counted. Spans are validated defensively — non-numeric,
 * non-integer, non-finite, negative-start, and empty (start >= end) ranges
 * are dropped — then sorted by start. Overlapping or adjacent spans are
 * deliberately not merged: each span opens and closes its own SGR pair,
 * which is harmless repetition.
 *
 * Empty or falsy input, or no valid spans, returns the line unchanged.
 * Never throws.
 * @param {string} line - Line to highlight (may contain ANSI SGR sequences).
 * @param {Array<{start: number, end: number}>} [spans] - Visible-character-range spans (sorted by start not required).
 * @returns {string} Line with each span's visible characters highlighted.
 */
export function applyMatchSpans(line, spans = []) {
  if (!line || !Array.isArray(spans) || spans.length === 0) return line;

  const valid = [];
  for (const span of spans) {
    if (!span || typeof span !== "object") continue;
    const { start, end } = span;
    if (typeof start !== "number" || typeof end !== "number") continue;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (!Number.isInteger(start) || !Number.isInteger(end)) continue;
    if (start < 0 || start >= end) continue;
    valid.push({ start, end });
  }
  if (valid.length === 0) return line;
  valid.sort((a, b) => a.start - b.start || a.end - b.end);

  const parts = [];
  let visibleIndex = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const seq = line.slice(i).match(/^\x1b\[[0-9;]*m/);
    if (ch === "\x1b" && seq) {
      // ANSI escape: carry verbatim, never count as a visible character.
      parts.push(seq[0]);
      i += seq[0].length;
      continue;
    }
    for (const span of valid) {
      if (visibleIndex === span.start) {
        parts.push(`${ANSI.ORANGE_BG}${ANSI.BOLD}`);
      }
    }
    parts.push(ch);
    for (const span of valid) {
      if (visibleIndex === span.end - 1) {
        parts.push("\x1b[22m\x1b[49m");
      }
    }
    visibleIndex += 1;
    i += 1;
  }
  return parts.join("");
}

/**
 * Pad a line that carries the subtle line-identity background fill (lineBG
 * mode) out to a full terminal width, filling the trailing columns with the
 * same background the line carries so the changed line is marked across the
 * whole row rather than just up to the last character. Lines without the
 * fill are returned unchanged. Never throws.
 * @param {string} line - Line (may contain ANSI SGR sequences).
 * @param {number} width - Target visible width in columns.
 * @returns {string} Line padded to at most `width` columns.
 */
const FILL_PREFIX_RE = /\x1b\[48;2;(?:10;79;10|79;10;10)m/;
export function padFilledLineToWidth(line, width) {
  if (typeof line !== "string" || !line) return line;
  const cols = Number(width);
  if (!Number.isFinite(cols) || cols <= 0) return line;
  const target = Math.floor(cols);
  const visible = lineVisibleWidth(line);
  if (visible >= target) return line;
  const match = line.match(FILL_PREFIX_RE);
  if (!match) return line;
  const fill = match[0];
  return `${line}${fill}${" ".repeat(target - visible)}${ANSI.RESET}`;
}

/**
 * Pad every line in a multi-line output that carries the subtle fill,
 * preserving order and the terminator-free formatting of the input. Lines
 * without the fill are unchanged. Never throws.
 * @param {string} output - Multi-line output (may contain ANSI SGR sequences).
 * @param {number} width - Target visible width in columns.
 * @returns {string} Output with every filled line padded to `width`.
 */
export function padFilledLinesToWidth(output, width) {
  if (typeof output !== "string" || !output) return output;
  const lines = output.split("\n");
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const padded = padFilledLineToWidth(lines[i], width);
    if (padded !== lines[i]) changed = true;
    lines[i] = padded;
  }
  return changed ? lines.join("\n") : output;
}

/**
 * Re-assert a line's subtle line-identity background fill after the search
 * machinery's orange-span close (`\x1b[22m\x1b[49m`, which resets the
 * background to the default and would otherwise kill the fill for the rest
 * of the line). Only lines whose prefix IS a subtle fill (as emitted by
 * format.js's lineBG mode) are touched; anything else is returned unchanged.
 * Never throws.
 * @param {string} line - Line (may contain ANSI SGR sequences).
 * @returns {string} Line with the subtle fill re-asserted after each span close.
 */
const LINE_FILL_PREFIX_RE = /^(\x1b\[48;2;(?:10;79;10|79;10;10)m)/;
function reassertLineBgFill(line) {
  if (typeof line !== "string" || !line) return line;
  const match = line.match(LINE_FILL_PREFIX_RE);
  if (!match) return line;
  const fill = match[1];
  return line.replace(/\x1b\[22m\x1b\[49m/g, `\x1b[22m\x1b[49m${fill}`);
}

/**
 * Truncate an ANSI-carrying line to a maximum visible width, keeping the
 * left edge and appending an ellipsis. Escape sequences are carried verbatim;
 * when truncation cuts the line, any open SGR state is closed with a reset
 * and the surrounding DIM is re-asserted so the ellipsis and what follows
 * (gap, right-aligned text) do not inherit the truncated text's styling.
 * Used for the search prompt segment, which may carry ANSI escapes (block
 * cursor, red error) — the plain-text/left-truncation path in
 * renderWatchFrame keeps its existing exact behavior.
 * @param {string} text - Line to truncate (may contain ANSI SGR sequences).
 * @param {number} width - Maximum visible width in columns (including the ellipsis).
 * @returns {string} Truncated text.
 */
function truncateLeftWithEllipsis(text, width) {
  if (!text || width <= 0) return "";
  if (lineVisibleWidth(text) <= width) return text;
  const target = Math.max(0, width - 1); // room for the ellipsis
  const parts = [];
  let visible = 0;
  let i = 0;
  while (i < text.length && visible < target) {
    const ch = text[i];
    const seq = text.slice(i).match(/^\x1b\[[0-9;]*m/);
    if (ch === "\x1b" && seq) {
      parts.push(seq[0]);
      i += seq[0].length;
      continue;
    }
    parts.push(ch);
    visible += 1;
    i += 1;
  }
  // Close any open SGR left by the truncated text (bold/red on the prompt),
  // re-assert the surrounding DIM so the ellipsis and the right-aligned text
  // do not inherit the truncated segment's styling, then append the ellipsis.
  parts.push(ANSI.RESET, ANSI.DIM, "…");
  return parts.join("");
}

/**
 * Truncate a plain (non-ANSI) line to a visible width, keeping the tail and
 * prefixing an ellipsis.
 * @param {string} text - Visible text (no ANSI).
 * @param {number} width - Maximum visible width in columns.
 * @returns {string} Truncated text.
 */
function truncateTail(text, width) {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `…${text.slice(text.length - (width - 1))}`;
}

/**
 * Format a centered commit dialog.
 * Pure function: sanitizes the inputs, computes the box geometry (clamped so
 * the box never exceeds the terminal bounds) and renders each box line as a
 * plain string. ANSI escapes inside the returned raw lines are allowed; the
 * caller is responsible for absolute-positioning the box on screen.
 * @param {object} options - Dialog options.
 * @param {string} [options.message] - Single-line user-typed commit message.
 * @param {string} [options.error] - Optional error message to render.
 * @param {boolean} [options.committing] - Whether a commit is in flight.
 * @param {boolean|null} [options.staged] - Whether changes are staged: true selects the
 *   "commit staged files" hint, false selects the "stage everything" hint, null/undefined
 *   (or unknown) selects the neutral "Enter to commit" hint. Ignored while committing.
 * @param {number} [options.cols] - Terminal width in columns.
 * @param {number} [options.rows] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[]}} Box geometry and rendered lines.
 */
export function formatCommitDialog({ message = "", error = null, committing = false, staged = null, cols = 80, rows = 24 } = {}) { // eslint-disable-line no-magic-numbers
  // Single-line input: strip control characters and collapse newlines.
  const safeMessage = sanitizeForTerminal(message ?? "").replace(/[\r\n]+/g, " ").trim();
  const safeError = error ? sanitizeForTerminal(error).replace(/[\r\n]+/g, " ").trim() : "";

  // Box width: 64 columns by default, at least 20 columns on normal terminals,
  // shrunk for very small terminals so the box stays on screen.
  let width = Math.min(64, Math.max(20, cols - 4)); // eslint-disable-line no-magic-numbers
  if (width > cols - 2) { // eslint-disable-line no-magic-numbers
    width = Math.max(cols - 2, 10); // eslint-disable-line no-magic-numbers
  }
  width = Math.min(width, cols);

  const innerWidth = dialogInnerWidth(width);
  const height = DIALOG_HEIGHT;

  // Center the box on both axes, clamping so it never leaves the screen.
  let left = Math.floor((cols - width) / 2); // eslint-disable-line no-magic-numbers
  left = Math.max(0, Math.min(left, Math.max(0, cols - width)));
  let top = Math.floor((rows - height) / 2); // eslint-disable-line no-magic-numbers
  top = Math.max(1, Math.min(top, Math.max(1, rows - height)));

  // Title row: "Commit" centered, bold.
  const titleText = "Commit";
  const titlePad = Math.max(0, Math.floor((innerWidth - titleText.length) / 2)); // eslint-disable-line no-magic-numbers
  const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleText}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleText.length - titlePad))}`;

  // Input row: label + truncated message + block cursor (or committing note).
  const label = "Message: ";
  const cursor = "█";
  let inputContent;
  if (committing) {
    const note = `${ANSI.DIM}Committing…${ANSI.RESET}`;
    const noteVisible = "Committing…".length;  
    const budget = Math.max(0, innerWidth - label.length - 1 - noteVisible);  
    inputContent = `${label}${truncateTail(safeMessage, budget)} ${note}`;
  } else {
    const budget = Math.max(0, innerWidth - label.length - 1);  
    inputContent = `${label}${truncateTail(safeMessage, budget)}${ANSI.BOLD}${cursor}${ANSI.RESET}`;
  }

  // Error row: red "Error: <message>" line, or a blank row.
  let errorContent = "";
  if (safeError) {
    const errorPrefix = "Error: ";
    const errorBudget = Math.max(0, innerWidth - errorPrefix.length);
    errorContent = `${ANSI.RED}${errorPrefix}${truncateTail(safeError, errorBudget)}${ANSI.RESET}`;
  }

  // Hint row: dim key bindings, or the committing state.
  let hintContent;
  if (committing) {
    hintContent = `${ANSI.DIM}Committing…${ANSI.RESET}`;
  } else if (staged === true) {
    hintContent = `${ANSI.DIM}Enter to commit staged files · Esc to cancel${ANSI.RESET}`;
  } else if (staged === false) {
    hintContent = `${ANSI.DIM}Enter to stage everything & commit · Esc to cancel${ANSI.RESET}`;
  } else {
    hintContent = `${ANSI.DIM}Enter to commit · Esc to cancel${ANSI.RESET}`;
  }

  // Border lines: plain ASCII, kept within the box width.
  const topBorder = truncateLineToWidth(`+${"-".repeat(Math.max(0, width - 2))}+`, width); // eslint-disable-line no-magic-numbers
  const bottomBorder = topBorder;

  // Build every box line: border, padded content rows, bottom border.
  const rawLines = [
    padLineToWidth(topBorder, width),
    `| ${padLineToWidth(truncateLineToWidth(titleContent, innerWidth), innerWidth)} |`,
    `| ${padLineToWidth(truncateLineToWidth(inputContent, innerWidth), innerWidth)} |`,
    `| ${padLineToWidth("", innerWidth)} |`,
    `| ${padLineToWidth(truncateLineToWidth(errorContent, innerWidth), innerWidth)} |`,
    `| ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} |`,
    padLineToWidth(bottomBorder, width),
  ];

  return {
    lines: rawLines.length,
    width,
    height,
    top,
    left,
    rawLines,
  };
}

/**
 * Render a centered commit dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the watch frame) and leaves the cursor at the input row so it
 * appears in-line. The screen is not cleared.
 * @param {object} options - Dialog options (see formatCommitDialog).
 * @param {string} [options.message] - Single-line user-typed commit message.
 * @param {string} [options.error] - Optional error message to render.
 * @param {boolean} [options.committing] - Whether a commit is in flight.
 * @param {boolean|null} [options.staged] - Whether changes are staged; forwarded to
 *   formatCommitDialog (see its docs).
 * @param {number} [options.cols] - Terminal width in columns.
 * @param {number} [options.rows] - Terminal height in rows.
 * @returns {void}
 */
export function renderCommitDialog({ message = "", error = null, committing = false, staged = null, cols = 80, rows = 24 } = {}) { // eslint-disable-line no-magic-numbers
  const dialog = formatCommitDialog({ message, error, committing, staged, cols, rows });
  const out = [];
  for (let i = 0; i < dialog.rawLines.length; i++) {
    out.push(`\x1b[${dialog.top + 1 + i};${dialog.left + 1}H`);
    out.push(dialog.rawLines[i]);
  }
  // Leave the cursor at the input row (index 2), just past the input content.
  const inputRowIndex = 2;  
  const inputLine = dialog.rawLines[inputRowIndex];
  // Strip the border frame ("| " on the left, padding and " |" on the right).
  const inner = inputLine.replace(/^\| /, "").replace(/ \|$/, "");
  const innerVisible = lineVisibleWidth(inner);
  // Drop the padding spaces padded after the content (if any).
  const trailingWhitespace = inner.match(/[ \t]+$/);
  const contentEnd = Math.max(0, innerVisible - (trailingWhitespace ? trailingWhitespace[0].length : 0));
  // Left border plus one padding column, then the content ends at contentEnd.
  const cursorCol = Math.min(dialog.left + 2 + contentEnd, cols - 1) + 1; // eslint-disable-line no-magic-numbers
  out.push(`\x1b[${dialog.top + 1 + inputRowIndex};${cursorCol}H`);  
  process.stdout.write(out.join(""));
}

/**
 * Render a watch mode frame with scroll anchoring and status bars.
 * @param {string} content - Content to display.
 * @param {{scrollOffset: number, cursor?: number}} state - Scroll state; the optional absolute `cursor` line (may be undefined) is highlighted.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 * @param {string} [notice] - Optional transient notice shown right-aligned in the bottom status bar (replacing the "Watching..." text). Sanitized before display.
 * @param {object|null} [search] - Optional search state. When provided, visible lines with spans from `search.matches` are highlighted via applyMatchSpans, including on the cursor line (the cursor line keeps its full-width reverse video, with the orange span sitting on top of it). The bottom status bar's left segment renders the `/query` prompt, the pre-computed counter and the line position — shown whenever a search is active (open or closed), with the bold block cursor added only while the prompt is open and the red `Invalid regex: <error>` message replacing the counter/line part when the open prompt has a broken regex — instead of the branch/pan segment. The counter string is computed by the caller and used verbatim; never import search.js here.
 * @param {{wrap?: boolean}} [options] - Optional flags; `wrap` renders the content as wrapped rows instead of the pan-based view (default: false). Wrap mode keeps the cursor as a logical line index (highlighting every row that belongs to it), scrolls by physical rows (state.scrollOffset is row-based), clips search spans to each row's visible range, drops the H x/y pan indicator, and forces the horizontal pan to zero.
 */
export function renderWatchFrame(content, state, commitMessage, summary = null, folderName, branchName, notice = null, search = null, options = {}) {
  const wrap = Boolean(options && options.wrap);
  const dims = getTerminalDimensions();
  const lines = content.split("\n");
  const totalLines = lines.length;
  // Clamp the cursor defensively: it may be missing or out of range.
  const cursor = totalLines > 0
    ? Math.min(Math.max(0, state.cursor ?? 0), totalLines - 1)
    : null;
  // Reserve 1 row for top status bar, 1 row for bottom status bar
  const visibleRows = dims.rows - STATUS_BAR_ROWS;

  let rows = null; // wrap mode only: row model for the full content
  let visibleLines; // non-wrap: visible logical lines; wrap: visible rows
  let startLine = 0; // non-wrap only: first visible logical line
  let maxHOffset;
  let hScrollOffset;

  if (wrap) {
    // Wrap-aware path: build the physical row model, then scroll by rows.
    // Search spans are keyed on absolute logical line indices and clipped to
    // each row's visible range; the horizontal pan is forced to zero.
    rows = buildRowModel(lines, dims.cols);
    const maxRowOffset = Math.max(0, rows.length - visibleRows);
    const rowOffset = Math.min(Math.max(0, state.scrollOffset ?? 0), maxRowOffset);
    state.scrollOffset = rowOffset; // row-based scroll offset
    state.maxHOffset = 0;
    state.hScrollOffset = 0;
    visibleLines = rows.slice(rowOffset, rowOffset + visibleRows);
    maxHOffset = 0;
    hScrollOffset = 0;
  } else {
    // Clamp vertical scroll offset to valid range
    const maxOffset = Math.max(0, totalLines - visibleRows);
    startLine = Math.min(Math.max(0, state.scrollOffset), maxOffset);

    // Build visible frame
    visibleLines = lines.slice(startLine, startLine + visibleRows);

    // Clamp horizontal scroll offset to the widest line in the visible window
    maxHOffset = maxHorizontalOffset(visibleLines, dims.cols);
    hScrollOffset = Math.min(Math.max(0, state.hScrollOffset ?? 0), maxHOffset);
    state.hScrollOffset = hScrollOffset;
    state.maxHOffset = maxHOffset;
  }

  // Defensive highlight anchor: the first row of the cursor's logical line
  // (rows are built by buildRowModel, so this only fails when there is no
  // highlighted line to anchor to — treat it as no-highlight).
  const cursorRow = wrap && cursor !== null ? cursorRowFor(rows, cursor) : -1;
  const noHighlight = wrap ? cursorRow === -1 : false;

  // Top status bar (full width, with optional diff summary)
  const topStatusBar = formatTopStatusBar(commitMessage, summary, dims.cols, folderName);

  // Search-driven span map: line index → spans, keyed on the absolute line
  // index into the full content (not the visible slice). Matches whose spans
  // are missing or empty are ignored; applyMatchSpans validates defensively.
  const spansByLine = new Map();
  if (search && Array.isArray(search.matches)) {
    for (const match of search.matches) {
      if (!match || typeof match !== "object") continue;
      if (!Number.isInteger(match.lineIndex) || match.lineIndex < 0) continue;
      if (!Array.isArray(match.spans) || match.spans.length === 0) continue;
      const existing = spansByLine.get(match.lineIndex);
      if (existing) {
        existing.push(...match.spans);
      } else {
        spansByLine.set(match.lineIndex, [...match.spans]);
      }
    }
  }

  // Bottom status bar: branch name, cursor line position and the horizontal
  // pan indicator (left), with the watching/quit text right-aligned. The
  // watching text keeps right priority — the left segment is truncated with
  // an ellipsis on narrow terminals, similar to formatTopStatusBar's
  // left-truncation-first logic. An optional transient notice (e.g. a staging
  // result) replaces the watching text; it is sanitized like the other
  // right-aligned text before display.
  const rightText = notice === null || notice === undefined
    ? "Watching... (q to quit)"
    : sanitizeForTerminal(notice).replace(/[\r\n]+/g, " ").trim();

  // When a search is active, the left segment renders the `/query` prompt
  // instead of the branch/pan segment: the prompt text (sanitized), the pre-
  // computed counter and the line position — shown whenever a search is
  // active (open or closed), with the bold block cursor added only while
  // the prompt is open. The line segment is kept only when a valid cursor
  // exists; the branch and pan segments are dropped entirely. When the
  // prompt is open and the regex is broken, the counter/line part is
  // replaced by the red `Invalid regex: <error>` message instead.
  let leftText;
  if (search) {
    const safeQuery = sanitizeForTerminal(search.query ?? "").replace(/[\r\n]+/g, " ").trim();
    leftText = `/${safeQuery}`;
    if (search.open && search.error) {
      const safeError = sanitizeForTerminal(search.error).replace(/[\r\n]+/g, " ").trim();
      leftText += `${ANSI.BOLD}█${ANSI.RESET}  `;
      leftText += `${ANSI.RED}Invalid regex: ${safeError}${ANSI.RESET}`;
    } else {
      if (search.open) {
        leftText += `${ANSI.BOLD}█${ANSI.RESET}`;
      }
      const safeCounter = sanitizeForTerminal(String(search.counter ?? "0/0")).replace(/[\r\n]+/g, " ").trim();
      leftText += `  ${safeCounter}`;
      if (cursor !== null) {
        leftText += ` · line ${cursor + 1}/${totalLines}`;
      }
    }
  } else {
    const branch = branchName ? sanitizeForTerminal(branchName) : "";
    const lineSegment = cursor !== null ? `line ${cursor + 1}/${totalLines}` : "";
    const panIndicator = maxHOffset > 0 ? `H ${hScrollOffset}/${maxHOffset}` : "";
    leftText = [branch, lineSegment, panIndicator].filter(Boolean).join(" · ");
  }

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
    if (search) {
      // The search left segment may carry ANSI escapes, so truncate by
      // visible width instead of raw string length.
      left = truncateLeftWithEllipsis(left, leftBudget);
    } else if (left.length > leftBudget) {
      left = `${left.slice(0, Math.max(0, leftBudget - 1))}…`;
    }
  }

  // Bottom bar assembly. The plain-text path keeps its exact legacy
  // construction (raw-length gap, raw-slice) — the search path measures
  // visible width instead, since its left segment may carry ANSI escapes.
  let bottomVisible;
  if (search) {
    const leftVisible = lineVisibleWidth(left);
    const gap = Math.max(0, maxWidth - leftVisible - right.length);
    bottomVisible = truncateLineToWidth(`${left}${" ".repeat(gap)}${right}`, dims.cols);
  } else {
    const gap = Math.max(0, maxWidth - left.length - right.length);
    bottomVisible = `${left}${" ".repeat(gap)}${right}`.slice(0, maxWidth);
  }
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
  const renderedLines = [];
  if (wrap) {
    // Wrap-aware path: each row is already <= cols wide, so no truncation is
    // needed — only the search spans are clipped to the row's visible range
    // before the cursor row gets its full-width reverse video.
    for (const row of visibleLines) {
      const logicalIndex = row && typeof row === "object" ? row.lineIndex : -1;
      const spans = logicalIndex >= 0 ? spansByLine.get(logicalIndex) : undefined;
      const clipped = clipSpansToRow(spans, row ? row.start : 0, row ? row.width : 0);
      const line = reassertLineBgFill(clipped.length > 0 && row && typeof row.text === "string"
        ? applyMatchSpans(row.text, clipped)
        : (row && typeof row.text === "string" ? row.text : ""));
      if (cursor !== null && !noHighlight && logicalIndex === cursor) {
        renderedLines.push(highlightLine(line, dims.cols, 0));
        continue;
      }
      renderedLines.push(padFilledLineToWidth(line, dims.cols));
    }
  } else {
    for (let i = 0; i < visibleLines.length; i++) {
      const absoluteIndex = startLine + i;
      // The cursor line keeps the full-width reverse video, but like every
      // other visible line it also gets its match spans wrapped (the orange
      // span sits on top of the reverse video).
      if (cursor !== null && absoluteIndex === cursor) {
        const spans = spansByLine.get(absoluteIndex);
        const line = reassertLineBgFill(spans ? applyMatchSpans(visibleLines[i], spans) : visibleLines[i]);
        renderedLines.push(highlightLine(line, dims.cols, hScrollOffset));
        continue;
      }
      const spans = spansByLine.get(absoluteIndex);
      const line = reassertLineBgFill(spans ? applyMatchSpans(visibleLines[i], spans) : visibleLines[i]);
      renderedLines.push(padFilledLineToWidth(truncateLineToWidth(line, dims.cols, hScrollOffset), dims.cols));
    }
  }
  process.stdout.write(renderedLines.join("\n"));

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

/**
 * Minimum total terminal width at which the sidebar is shown. Below this
 * width the sidebar is hidden entirely (main pane takes full width) and the
 * bottom bar renders `(sidebar hidden)` instead of the file segment.
 */
const MIN_SIDEBAR_COLS = 100;

/** Minimum columns the main pane must always keep (divider included). */
const MAIN_PANE_MIN_COLS = 40;

/**
 * Effective sidebar width in columns for the current terminal dimensions:
 * 0 (sidebar hidden) below MIN_SIDEBAR_COLS, otherwise the requested
 * sidebarWidth clamped so the main pane never drops below 40 columns
 * (the 1-column divider comes out of the main-pane budget).
 * @param {number} cols - Total terminal width in columns.
 * @param {number} sidebarWidth - Requested sidebar width in columns.
 * @returns {number} Effective sidebar width in columns (0 = hidden).
 */
export function effectiveSidebarWidth(cols, sidebarWidth) {
  const total = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 0;
  if (total < MIN_SIDEBAR_COLS) return 0;
  const requested = Math.floor(Number(sidebarWidth));
  const narrowed = Math.max(0, total - MAIN_PANE_MIN_COLS - 1);
  const safe = Number.isFinite(requested) ? requested : 0;
  return Math.max(0, Math.min(safe, narrowed));
}

/** Width of the divider column between the sidebar and the main pane. */
const DIVIDER_COLS = 1;

/** Default requested sidebar width in columns. */
const DEFAULT_SIDEBAR_WIDTH = 30;

/**
 * Truncate an ANSI-carrying line to a maximum visible width, keeping the
 * left edge and appending an ellipsis. Escape sequences are carried verbatim;
 * when truncation cuts the line, any open SGR state is closed with a reset
 * and the ellipsis is appended as a plain character.
 * @param {string} line - Line to truncate (may contain ANSI SGR sequences).
 * @param {number} cols - Maximum visible width in columns (including the ellipsis).
 * @returns {string} Truncated line.
 */
function truncateRightWithEllipsis(line, cols) {
  if (!line || cols <= 0) return "";
  if (lineVisibleWidth(line) <= cols) return line;
  const parts = [];
  let visible = 0;
  let i = 0;
  while (i < line.length && visible < cols - 1) {
    const ch = line[i];
    const seq = line.slice(i).match(/^\x1b\[[0-9;]*m/);
    if (ch === "\x1b" && seq) {
      parts.push(seq[0]);
      i += seq[0].length;
      continue;
    }
    parts.push(ch);
    visible += 1;
    i += 1;
  }
  parts.push(ANSI.RESET, "…");
  return parts.join("");
}

/**
 * Render one sidebar model line as a single visible row of exactly `width`
 * (ANSI-free visible) columns. Styling mirrors the sidebar model's kinds:
 * headers are bold+dim, dir/empty lines are dim, file lines render plain with
 * the `(+A, -D)` counts in green/red text (the ` (New)` suffix stays plain),
 * staged file lines append a dim trailing `(staged)` suffix, and the
 * highlighted line is bold dark text on a light-gray background (dark text,
 * with the counts on green/red backgrounds + dark text) padded across the
 * full width.
 * Long text is right-truncated with a "…" suffix; every non-empty row is
 * padded to exactly `width` columns (inside the highlight when present).
 * @param {string|null} width - Target visible columns.
 * @param {number} index - Absolute model-line index of this row.
 * @param {number} highlightedIndex - Absolute index of the highlighted line (-1 = none).
 * @param {object|null} line - Model line to render (kind/text/staged).
 * @returns {string} Rendered row (ANSI-carrying, exactly `width` visible columns).
 */
export function renderSidebarRow(line, index, width, highlightedIndex) {
  if (width < 1) return "";
  const highlighted = Number.isInteger(highlightedIndex) && highlightedIndex >= 0 && index === highlightedIndex;
  if (!line || typeof line !== "object" || typeof line.text !== "string") {
    const padded = " ".repeat(width);
    if (!highlighted) return padded;
    return `${ANSI.BOLD}${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}${padded}${ANSI.RESET}`;
  }
  const kind = line.kind;
  // Colorize the (+A, -D) counts suffix for file rows (staged or not):
  // non-highlighted rows use green/red text, mirroring formatLineCounts in
  // format.js; highlighted rows put the counts on green/red backgrounds with
  // dark text (the same dark text as the rest of the selected row). Other kinds
  // carry no counts.
  const colorized = kind === "file"
    ? highlighted
      ? line.text.replace(/\(\+(\d+), -(\d+)\)/, `(${ANSI.BG_GREEN}${ANSI.FG_BLACK}+$1${ANSI.RESET}, ${ANSI.BG_RED}${ANSI.FG_BLACK}-$2${ANSI.RESET})`)
      : line.text.replace(/\(\+(\d+), -(\d+)\)/, `(${ANSI.GREEN}+$1${ANSI.RESET}, ${ANSI.RED}-$2${ANSI.RESET})`)
    : line.text;
  let styled;
  if (kind === "header") {
    styled = `${ANSI.BOLD}${ANSI.DIM}${colorized}${ANSI.RESET}`;
  } else if (kind === "dir" || kind === "empty") {
    styled = `${ANSI.DIM}${colorized}${ANSI.RESET}`;
  } else if (kind === "file" && line.staged) {
    styled = `${colorized} ${ANSI.DIM}(staged)${ANSI.RESET}`;
  } else {
    styled = colorized;
  }
  styled = truncateRightWithEllipsis(styled, width);
  const visible = lineVisibleWidth(styled);
  if (visible < width) styled = `${styled}${" ".repeat(width - visible)}`;
  if (highlighted) {
    // Wrap with bold + light-gray background + dark text across the full
    // width, re-asserting after every inner reset so the padding stays
    // dark-on-light-gray. The counts inside keep their colored backgrounds.
    const wrapped = `${ANSI.BOLD}${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}${styled}${ANSI.RESET}`;
    styled = wrapped.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.BOLD}${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}`);
  }
  return styled;
}

/**
 * Render the two-pane `difflux ui` frame: full-width top status bar, middle
 * rows (sidebar column + 1-column divider + main pane), and a full-width
 * bottom status bar with the file segment. The main pane reuses the same
 * semantics as renderWatchFrame (non-wrap: slice visible lines, truncate with
 * hScrollOffset, highlight the cursor line; wrap: buildRowModel over the main
 * pane width, scroll by physical rows, highlight every row of the cursor's
 * logical line) but is drawn only within the main-pane column budget.
 * Rendered with no scroll region past the content area; cursor/reset
 * discipline matches renderWatchFrame.
 * @param {string} content - Content to display (diff body).
 * @param {{lines?: Array<object>, highlightedIndex?: number, scrollOffset?: number}} [sidebar] - Sidebar model: `lines` are the model lines from buildSidebarModel (plain, already sanitized); `highlightedIndex` is the file line to bold + background (-1 = none); `scrollOffset` is the sidebar's row offset (clamped defensively). Array input is accepted and treated as `{ lines: sidebar }`.
 * @param {{scrollOffset: number, maxScrollOffset: number, hScrollOffset: number, maxHOffset: number, cursor?: number, lineCount?: number}} state - Main-pane scroll state (same shape as renderWatchFrame's state).
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 * @param {{wrap?: boolean, sidebarWidth?: number, notice?: string|null, search?: object|null}} [options] - `wrap` renders the main pane as wrapped rows (default: false); `sidebarWidth` is the requested sidebar width in columns (default: 30). The sidebar is hidden entirely below 100 columns. `notice` is an optional transient notice (sanitized before display) shown right-aligned in the bottom status bar, replacing the "Watching... (q to quit)" text. `search` is an optional search argument ({ query, open, error, matches, counter }, as built by searchArgumentFor); when provided, visible main-pane lines with spans from `search.matches` are highlighted via applyMatchSpans — the cursor line keeps its full-width reverse video, with the orange spans on top of it — and the bottom status bar's left segment renders the `/query` prompt (with the bold block cursor while the prompt is open, the pre-computed counter, the line position, and the red `Invalid regex: <error>` message replacing the counter/line part when the open prompt has a broken regex) instead of the branch/file/pan segment. The counter string is computed by the caller and used verbatim; never import search.js here. Pass null for both to get the phase-2 behavior byte-for-byte.
 */
export function renderUiFrame(content, sidebar, state, commitMessage, summary = null, folderName, branchName, options = {}) {
  const wrap = Boolean(options && options.wrap);
  const sidebarRequested = Number.isFinite(Number(options && options.sidebarWidth)) ? Math.floor(Number(options.sidebarWidth)) : DEFAULT_SIDEBAR_WIDTH;
  const notice = options && options.notice !== undefined && options.notice !== null ? options.notice : null;
  const search = options && options.search !== undefined && options.search !== null ? options.search : null;
  const dims = getTerminalDimensions();
  const lines = typeof content === "string" ? content.split("\n") : [];
  const totalLines = lines.length;
  // Clamp the cursor defensively: it may be missing or out of range.
  const cursor = totalLines > 0
    ? Math.min(Math.max(0, state && Number.isFinite(Number(state.cursor)) ? Math.floor(Number(state.cursor)) : 0), totalLines - 1)
    : null;
  // Reserve 1 row for the top status bar and 1 row for the bottom status bar.
  const visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS);

  // Resolve the sidebar block: a plain array is accepted and treated as the
  // `lines` payload; a missing/null sidebar hides it (full-width main pane).
  let sidebarLines = [];
  let highlightedIndex = -1;
  let sidebarOffset = 0;
  if (Array.isArray(sidebar)) {
    sidebarLines = sidebar;
  } else if (sidebar && typeof sidebar === "object") {
    if (Array.isArray(sidebar.lines)) sidebarLines = sidebar.lines;
    highlightedIndex = Number.isInteger(sidebar.highlightedIndex) ? sidebar.highlightedIndex : -1;
    if (Number.isFinite(Number(sidebar.scrollOffset))) sidebarOffset = Math.floor(Number(sidebar.scrollOffset));
  }
  const effSidebarWidth = effectiveSidebarWidth(dims.cols, sidebarRequested);
  const sidebarHidden = effSidebarWidth <= 0;
  const mainCols = sidebarHidden ? dims.cols : dims.cols - effSidebarWidth - DIVIDER_COLS;
  const sidebarMaxOffset = Math.max(0, sidebarLines.length - visibleRows);
  sidebarOffset = Math.min(Math.max(0, sidebarOffset), sidebarMaxOffset);

  // Search-driven span map: line index → spans, keyed on the absolute line
  // index into the full content (not the visible slice). Matches whose spans
  // are missing or empty are ignored; applyMatchSpans validates defensively.
  const spansByLine = new Map();
  if (search && Array.isArray(search.matches)) {
    for (const match of search.matches) {
      if (!match || typeof match !== "object") continue;
      if (!Number.isInteger(match.lineIndex) || match.lineIndex < 0) continue;
      if (!Array.isArray(match.spans) || match.spans.length === 0) continue;
      const existing = spansByLine.get(match.lineIndex);
      if (existing) {
        existing.push(...match.spans);
      } else {
        spansByLine.set(match.lineIndex, [...match.spans]);
      }
    }
  }

  // Build the visible main-pane rows. Wrap mode scrolls by physical rows and
  // keeps the cursor as a logical line index; non-wrap scrolls by logical lines.
  const renderedMainRows = [];
  let maxHOffset = 0;
  let hScrollOffset = 0;
  if (wrap) {
    const rows = buildRowModel(lines, mainCols);
    const maxRowOffset = Math.max(0, rows.length - visibleRows);
    const rowOffset = Math.min(Math.max(0, state && Number.isFinite(Number(state.scrollOffset)) ? Math.floor(Number(state.scrollOffset)) : 0), maxRowOffset);
    state.scrollOffset = rowOffset; // row-based scroll offset
    state.maxHOffset = 0;
    state.hScrollOffset = 0;
    const visibleRowsData = rows.slice(rowOffset, rowOffset + visibleRows);
    for (const row of visibleRowsData) {
      const logicalIndex = row && typeof row === "object" ? row.lineIndex : -1;
      const spans = logicalIndex >= 0 ? spansByLine.get(logicalIndex) : undefined;
      const clipped = clipSpansToRow(spans, row ? row.start : 0, row ? row.width : 0);
      const line = reassertLineBgFill(clipped.length > 0 && row && typeof row.text === "string"
        ? applyMatchSpans(row.text, clipped)
        : (row && typeof row.text === "string" ? row.text : ""));
      if (cursor !== null && logicalIndex === cursor) {
        renderedMainRows.push(highlightLine(line, mainCols, 0));
        continue;
      }
      renderedMainRows.push(padFilledLineToWidth(line, mainCols));
    }
  } else {
    const maxOffset = Math.max(0, totalLines - visibleRows);
    const startLine = Math.min(Math.max(0, state && Number.isFinite(Number(state.scrollOffset)) ? Math.floor(Number(state.scrollOffset)) : 0), maxOffset);
    state.scrollOffset = startLine;
    const visibleLines = lines.slice(startLine, startLine + visibleRows);
    maxHOffset = maxHorizontalOffset(visibleLines, mainCols);
    hScrollOffset = Math.min(Math.max(0, state && Number.isFinite(Number(state.hScrollOffset)) ? Math.floor(Number(state.hScrollOffset)) : 0), maxHOffset);
    state.hScrollOffset = hScrollOffset;
    state.maxHOffset = maxHOffset;
    for (let i = 0; i < visibleLines.length; i++) {
      const absoluteIndex = startLine + i;
      // The cursor line keeps the full-width reverse video, but like every
      // other visible line it also gets its match spans wrapped (the orange
      // span sits on top of the reverse video).
      const spans = spansByLine.get(absoluteIndex);
      const line = reassertLineBgFill(spans ? applyMatchSpans(visibleLines[i], spans) : visibleLines[i]);
      if (cursor !== null && absoluteIndex === cursor) {
        renderedMainRows.push(highlightLine(line, mainCols, hScrollOffset));
        continue;
      }
      renderedMainRows.push(padFilledLineToWidth(truncateLineToWidth(line, mainCols, hScrollOffset), mainCols));
    }
  }

  // Top status bar (full width, with optional diff summary)
  const topStatusBar = formatTopStatusBar(commitMessage, summary, dims.cols, folderName);

  // Bottom status bar: branch, line position, file segment and the horizontal
  // pan indicator (left), with the watching/quit text right-aligned. The
  // watching text keeps right priority — the left segment is truncated with
  // an ellipsis first, keeping the same right-priority truncation style as
  // renderWatchFrame. An optional transient notice (e.g. a staging result)
  // replaces the watching text; it is sanitized like the other right-aligned
  // text before display.
  const rightText = notice === null || notice === undefined
    ? "Watching... (q to quit)"
    : sanitizeForTerminal(notice).replace(/[\r\n]+/g, " ").trim();

  // When a search is active, the left segment renders the `/query` prompt
  // instead of the branch/file/pan segment: the prompt text (sanitized), the
  // pre-computed counter and the line position — shown whenever a search is
  // active (open or closed), with the bold block cursor added only while the
  // prompt is open. The line segment is kept only when a valid cursor exists;
  // the branch and file/pan segments are dropped entirely. When the prompt
  // is open and the regex is broken, the counter/line part is replaced by the
  // red `Invalid regex: <error>` message instead.
  let leftText;
  if (search) {
    const safeQuery = sanitizeForTerminal(search.query ?? "").replace(/[\r\n]+/g, " ").trim();
    leftText = `/${safeQuery}`;
    if (search.open && search.error) {
      const safeError = sanitizeForTerminal(search.error).replace(/[\r\n]+/g, " ").trim();
      leftText += `${ANSI.BOLD}█${ANSI.RESET}  `;
      leftText += `${ANSI.RED}Invalid regex: ${safeError}${ANSI.RESET}`;
    } else {
      if (search.open) {
        leftText += `${ANSI.BOLD}█${ANSI.RESET}`;
      }
      const safeCounter = sanitizeForTerminal(String(search.counter ?? "0/0")).replace(/[\r\n]+/g, " ").trim();
      leftText += `  ${safeCounter}`;
      if (cursor !== null) {
        leftText += ` · line ${cursor + 1}/${totalLines}`;
      }
    }
  } else {
    const branch = branchName ? sanitizeForTerminal(branchName) : "";
    const lineSegment = cursor !== null ? `line ${cursor + 1}/${totalLines}` : "";
    let fileSegment = "";
    if (sidebarHidden) {
      fileSegment = "(sidebar hidden)";
    } else if (highlightedIndex >= 0 && highlightedIndex < sidebarLines.length) {
      const highlightedLine = sidebarLines[highlightedIndex];
      if (highlightedLine && highlightedLine.kind === "file" && typeof highlightedLine.path === "string" && highlightedLine.path !== "") {
        fileSegment = `./${sanitizeForTerminal(highlightedLine.path)}`;
      }
    }
    const panIndicator = !wrap && maxHOffset > 0 ? `H ${hScrollOffset}/${maxHOffset}` : "";
    leftText = [branch, lineSegment, fileSegment, panIndicator].filter(Boolean).join(" · ");
  }

  const maxWidth = dims.cols;
  let right = rightText;
  let left = leftText;
  if (right.length > maxWidth - 1) {
    // Right-aligned text alone is too wide: give it the whole bar and truncate it.
    right = `${right.slice(0, Math.max(0, maxWidth - 2))}…`; // eslint-disable-line no-magic-numbers
    left = "";
  } else {
    const leftBudget = Math.max(0, maxWidth - right.length - 1);
    if (search) {
      // The search left segment may carry ANSI escapes, so truncate by
      // visible width instead of raw string length.
      left = truncateLeftWithEllipsis(left, leftBudget);
    } else if (left.length > leftBudget) {
      left = `${left.slice(0, Math.max(0, leftBudget - 1))}…`;
    }
  }
  let bottomVisible;
  if (search) {
    // The search left segment carries ANSI escapes; measure visible width.
    const leftVisible = lineVisibleWidth(left);
    const gap = Math.max(0, maxWidth - leftVisible - right.length);
    bottomVisible = truncateLineToWidth(`${left}${" ".repeat(gap)}${right}`, dims.cols);
  } else {
    const gap = Math.max(0, maxWidth - left.length - right.length);
    bottomVisible = `${left}${" ".repeat(gap)}${right}`.slice(0, maxWidth);
  }
  const bottomStatusBar = truncateLineToWidth(
    `${ANSI.DIM}${bottomVisible}${ANSI.RESET}`,
    dims.cols,
  );

  // Assemble the middle rows: sidebar column + divider + main pane.
  const middleRows = [];
  for (let i = 0; i < visibleRows; i++) {
    const mainRow = renderedMainRows[i] ?? "";
    if (!sidebarHidden) {
      const sidebarRow = renderSidebarRow(sidebarLines[sidebarOffset + i], sidebarOffset + i, effSidebarWidth, highlightedIndex);
      const divider = `${ANSI.DIM}│${ANSI.RESET}`;
      middleRows.push(`${sidebarRow}${divider}${mainRow}`);
    } else {
      middleRows.push(mainRow);
    }
  }

  // Set the scroll region to the content area (rows 2 to dims.rows-1)
  process.stdout.write(`\x1b[2;${dims.rows - 1}r`);
  process.stdout.write(TERMINAL.CLEAR_SCREEN);
  process.stdout.write(topStatusBar);
  // Move cursor to the content area (row 2)
  process.stdout.write("\x1b[2;1H");
  process.stdout.write(middleRows.join("\n"));
  // Position the cursor at the bottom status bar (last line)
  process.stdout.write(`\x1b[${dims.rows};1H`);
  process.stdout.write(bottomStatusBar);
  // Reset the scroll region to the full screen
  process.stdout.write("\x1b[r");
}
