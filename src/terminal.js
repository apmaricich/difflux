/**
 * Terminal utilities for Difflux.
 * Handles terminal dimensions, rendering, and key input.
 */

import { ANSI, TERMINAL, STATUS_BAR_ROWS } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { buildRowModel, clipSpansToRow, cursorRowFor } from "./wordwrap.js";

/**
 * The shared segment close used by the top and bottom status bars: it
 * resets the current SGR state and immediately re-asserts the deep
 * background (#161a24). A bare ANSI.RESET would wipe the background that the
 * bars wrap themselves in, so every inner reset across the two bars must go
 * through this — the bars otherwise fall back to the terminal's default
 * background from the first segment onward.
 */
const BAR_SEG_CLOSE = `${ANSI.RESET}${ANSI.BG_DEEP}`;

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
 * The bar shows the site wordmark on the left — a leading space, the dot
 * column, the bold "difflux" wordmark, then ` · <folder name>: <commit message>`
 * — and the diff summary (file/total counts) right-aligned, so the two never
 * bleed together. The whole bar sits on the site's deep background (#161a24)
 * and is padded to maxWidth; every segment re-asserts the deep background
 * after its SGR close so no part of the bar falls back to the terminal's
 * default background. Left-edge-priority truncation keeps the dot
 * prefix and truncates the commit message first — the summary wins.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary (e.g. "3 files changed, +86 -101").
 * @param {number} [maxWidth] - Optional max visible width; text is truncated with an ellipsis.
 * @param {string} folderName - Name of the folder the command was run within (sanitized before display).
 * @param {boolean} [dot=true] - When false, the dot column renders blank; anything else keeps the dot on.
 * @returns {string} Formatted top status bar.
 */
export function formatTopStatusBar(commitMessage, summary = null, maxWidth = null, folderName, dot = true) {
  const message = commitMessage ? sanitizeForTerminal(commitMessage) : "no commits";
  const summaryText = summary ? sanitizeForTerminal(summary) : "";
  const folderText = folderName ? sanitizeForTerminal(folderName) : "";
  // Explicit false turns the dot off; a missing or non-boolean value keeps it on.
  const dotOn = dot !== false;
  const dotCol = dotOn ? `${ANSI.FG_GREEN_DEEP}${ANSI.BOLD}●${BAR_SEG_CLOSE}` : " ";
  const leftBase = ` ${dotCol} ${ANSI.FG_TEXT}${ANSI.BOLD}difflux${BAR_SEG_CLOSE}${ANSI.FG_DIM} · ${folderText}: ${message}${BAR_SEG_CLOSE}`;

  if (!maxWidth) {
    const content = summaryText
      ? `${leftBase}${ANSI.FG_DIM} · ${summaryText}${BAR_SEG_CLOSE}`
      : leftBase;
    return `${ANSI.BG_DEEP}${content}${ANSI.RESET}`;
  }

  const max = Math.floor(maxWidth);
  let left = leftBase;
  let right = summaryText;

  if (right.length > max - 1) {
    // Summary alone is too wide: give it the whole bar and truncate it.
    // Leave one column for the trailing ellipsis.
    // eslint-disable-next-line no-magic-numbers
    right = `${right.slice(0, Math.max(0, max - 2))}…`;
    left = "";
  } else {
    // Truncate the left segment (dot + wordmark + folder:message) to leave
    // room for the summary, keeping at least one gap column between the two.
    const leftBudget = Math.max(0, max - right.length - 1);
    if (lineVisibleWidth(left) > leftBudget) {
      left = truncateRightWithEllipsis(left, leftBudget, ANSI.BG_DEEP);
    }
  }

  const rightStyled = `${ANSI.FG_DIM}${right}${BAR_SEG_CLOSE}`;
  const visible = `${left}${" ".repeat(Math.max(0, max - lineVisibleWidth(left) - lineVisibleWidth(rightStyled)))}${rightStyled}`;
  const visibleWidth = lineVisibleWidth(visible);
  const padded = visibleWidth < max ? `${visible}${" ".repeat(max - visibleWidth)}` : visible;

  return `${ANSI.BG_DEEP}${padded}${ANSI.RESET}`;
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
 * Pad an (ANSI-carrying) line out to a fixed visible width with spaces.
 * Only pads; never shrinks.
 * @param {string} line - Line that may contain ANSI SGR sequences.
 * @param {number} width - Target visible width.
 * @returns {string} Padded line.
 */
export function padLineToWidth(line, width) {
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
 * Pad a line that carries a fill background (the subtle line-identity fill
 * from lineBG mode, or the selection fill from a wrapped selection line) out
 * to a full terminal width, filling the trailing columns with the same
 * background the line carries so the marked line spans the whole row rather
 * than just up to the last character. Lines without the fill are returned
 * unchanged. Never throws.
 * @param {string} line - Line (may contain ANSI SGR sequences).
 * @param {number} width - Target visible width in columns.
 * @returns {string} Line padded to at most `width` columns.
 */
const FILL_PREFIX_RE = new RegExp(`\\x1b\\[48;2;(?:10;79;10|79;10;10)m|${ANSI.BG_SELECTION.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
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
 * Strip any line-identity subtle fill (lineBG mode) from a line, then wrap
 * it in the selection fill. The subtle fill appears both as the leading
 * prefix and re-asserted after every inner reset (the code inside the line
 * is syntax-highlighted with resets between tokens), so every occurrence is
 * removed and the selection fill is prepended and re-asserted after every
 * inner reset — the same pattern format.js uses for the subtle fill. Search-
 * span closes (`\x1b[22m\x1b[49m`) re-assert the selection fill as well,
 * mirroring reassertLineBgFill's pattern. The line is terminated with a
 * reset so downstream rows are unaffected. A line without a subtle fill is
 * wrapped the same way (selection fill + reset). Never throws.
 * @param {string} line - Line (may contain ANSI SGR sequences).
 * @returns {string} Line wrapped in the selection fill.
 */
const SUBTLE_FILL_RE = /\x1b\[48;2;(?:10;79;10|79;10;10)m/g;
function wrapSelectionFill(line) {
  if (typeof line !== "string" || !line) return line;
  let stripped = line.replace(SUBTLE_FILL_RE, "");
  stripped = stripped.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.BG_SELECTION}`);
  stripped = stripped.replace(/\x1b\[22m\x1b\[49m/g, `\x1b[22m\x1b[49m${ANSI.BG_SELECTION}`);
  return `${ANSI.BG_SELECTION}${stripped}${ANSI.RESET}`;
}

/**
 * Normalize a selection option into a sorted inclusive { start, end } range,
 * or null when it is missing or unusable (non-finite/non-integer bounds,
 * start > end, or negative bounds). Selection indices are absolute line
 * indices into the full content. Never throws.
 * @param {unknown} raw - Raw selection value from options.selection.
 * @returns {{start: number, end: number}|null} Sorted range, or null.
 */
function normalizeSelectionOption(raw) {
  try {
    if (!raw || typeof raw !== "object") return null;
    const start = Number(raw.start);
    const end = Number(raw.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    const s = Math.floor(start);
    const e = Math.floor(end);
    if (s < 0 || e < 0) return null;
    if (s > e) return null;
    return { start: s, end: e };
  } catch {
    return null;
  }
}

/**
 * Truncate an ANSI-carrying line to a maximum visible width, keeping the
 * left edge and appending an ellipsis. Escape sequences are carried verbatim;
 * when truncation cuts the line, any open SGR state is closed with a reset
 * and the surrounding DIM and the deep background are re-asserted so the
 * ellipsis and what follows (gap, right-aligned text) do not inherit the
 * truncated text's styling or background.
 * Used for the search prompt segment, which may carry ANSI escapes (block
 * cursor, red error) — the plain-text/left-truncation path in
 * renderFrame keeps its existing exact behavior.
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
  // re-assert the deep background and the surrounding DIM so the ellipsis and
  // the right-aligned text do not inherit the truncated segment's styling or
  // background, then append the ellipsis.
  parts.push(ANSI.RESET, ANSI.BG_DEEP, ANSI.DIM, "…");
  return parts.join("");
}

/**
 * Bottom-bar mode tag for a mode string. Known modes render their tag
 * verbatim; anything else falls back to the nav tag (nav is the default
 * mode and the tag stays present so the bar never loses the mode context).
 * @param {string} mode - Mode string ("nav" | "select" | "app").
 * @returns {string} Tag text, e.g. "[NAV]".
 */
function modeTagFor(mode) {
  if (mode === "select") return "[SEL]";
  if (mode === "app") return "[APP]";
  return "[NAV]";
}

/**
 * Sanitize an attached-session title for the bottom bar. Session titles are
 * untrusted (they come from the opencode API), so escape sequences, control
 * characters and newlines are stripped before display. Returns "" for
 * missing/whitespace input so the caller omits the segment entirely.
 * Never throws.
 * @param {unknown} value - Raw attached title.
 * @returns {string} Sanitized title, or "" when it is missing or blank.
 */
function sanitizeAttachedTitle(value) {
  if (typeof value !== "string") return "";
  return sanitizeForTerminal(value).replace(/[\r\n]+/g, " ").trim();
}

/**
 * Sanitize the attached-session status for the bottom bar. Only the known
 * states are kept; anything else (missing, non-string, unknown) returns null
 * so the segment renders without an icon. Never throws.
 * @param {unknown} value - Raw attached status.
 * @returns {"active"|"pending"|"inactive"|null} Known status, or null.
 */
function sanitizeAttachedStatus(value) {
  if (value === "active" || value === "pending" || value === "inactive") return value;
  return null;
}

/**
 * Sanitize the attached-session context percentage for the bottom bar.
 * Must be a finite integer in 0..100; anything else (missing, non-number,
 * non-finite, non-integer, out of range) returns null so the tail is omitted.
 * Never throws.
 * @param {unknown} value - Raw context percentage.
 * @returns {number|null} Integer 0..100, or null.
 */
function sanitizeAttachedContextPct(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (!Number.isInteger(value)) return null;
  // eslint-disable-next-line no-magic-numbers
  if (value < 0 || value > 100) return null;
  return value;
}

/**
 * Sanitize the attached-session subagent count for the banner row. Must be
 * an integer >= 1 — anything else (missing, non-number, non-finite,
 * non-integer, zero or negative) returns null so the tail is omitted. Never
 * throws.
 * @param {unknown} value - Raw attached subagent count.
 * @returns {number|null} Integer >= 1, or null.
 */
export function sanitizeAttachedSubagentCount(value) {
  if (typeof value !== "number") return null;
  if (!Number.isInteger(value)) return null;
  if (value < 1) return null;
  return value;
}

/**
 * Build the icon prefix for an attached-session segment. The glyph is
 * wrapped in the state's color and closed with BAR_SEG_CLOSE (reset + re-assert
 * the deep background), then the segment's surrounding dim is re-asserted so
 * the title and pct tail render dim on the deep background.
 * Returns "" for null/unknown status so the segment renders without an icon.
 * Never throws.
 * @param {"active"|"pending"|"inactive"|null} status - Sanitized attached status.
 * @returns {string} ANSI-carrying icon prefix (no trailing space), or "".
 */
function attachedIconFor(status) {
  if (status === "active") return `${ANSI.FG_GREEN_DEEP}▶${BAR_SEG_CLOSE}${ANSI.FG_DIM}`;
  if (status === "pending") return `${ANSI.YELLOW}⏸${BAR_SEG_CLOSE}${ANSI.FG_DIM}`;
  if (status === "inactive") return `${ANSI.FG_DIM}⏸${BAR_SEG_CLOSE}${ANSI.FG_DIM}`;
  return "";
}

/**
 * Build the attached-session segment text (sans the surrounding dim wrap,
 * which is added by the caller like every other left segment):
 * `<icon> <title>` with an optional ` · <pct>%` tail appended after
 * the title and an optional ` · N subagent(s)` tail appended after the pct.
 * The icon (when present) renders before the title;
 * the pct is appended only when a valid integer 0..100 is present, and the
 * subagent tail only when a valid integer >= 1 is present. The
 * caller omits the segment entirely when the title is blank, so neither icon
 * nor pct ever appears without a title. Never throws.
 * @param {string} title - Sanitized attached title (non-empty).
 * @param {"active"|"pending"|"inactive"|null} status - Sanitized attached status.
 * @param {number|null} pct - Sanitized context percentage (0..100) or null.
 * @param {number|null} [subagentCount=null] - Sanitized subagent count (integer >= 1) or null.
 * @returns {string} Segment text.
 */
function buildAttachedSegment(title, status, pct, subagentCount = null) {
  const icon = attachedIconFor(status);
  const iconPrefix = icon ? `${icon} ` : "";
  const pctPart = pct !== null ? ` · ${pct}%` : "";
  const subagentPart = subagentCount !== null ? ` · ${subagentCount} ${subagentCount === 1 ? "subagent" : "subagents"}` : "";
  return `${iconPrefix}${title}${pctPart}${subagentPart}`;
}

/**
 * Normalize a raw permission-request snapshot for the banner row: entries must
 * carry a usable id (a string, trimmed non-empty); the action normalizes to a
 * trimmed string (or "unknown" when missing/blank); resources normalize to an
 * array of trimmed non-empty strings; a missing or blank message is dropped
 * entirely. Malformed entries are dropped. Never throws.
 * @param {unknown} raw - Raw requests value from the banner options.
 * @returns {Array<{id: string, action: string, resources: string[], message?: string}>}
 */
function sanitizeBannerRequests(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    const action = typeof entry.action === "string" && entry.action.trim()
      ? sanitizeForTerminal(entry.action).replace(/[\r\n]+/g, " ").trim()
      : "";
    const resources = Array.isArray(entry.resources)
      ? entry.resources
        .filter((x) => typeof x === "string" && x.trim())
        .map((x) => sanitizeForTerminal(x).replace(/[\r\n]+/g, " ").trim())
        .filter((x) => x.length > 0)
      : [];
    const message = typeof entry.message === "string" && entry.message.trim()
      ? sanitizeForTerminal(entry.message).replace(/[\r\n]+/g, " ").trim()
      : undefined;
    const record = { id, action: action || "unknown", resources };
    if (message) record.message = message;
    out.push(record);
  }
  return out;
}

/**
 * Normalize a raw form snapshot for the banner row: entries must carry a
 * usable id (a string, trimmed non-empty); the title normalizes to a trimmed,
 * sanitized string — a missing, blank or unusable title defaults to
 * "Questions" (never dropped). Malformed entries are dropped. Never throws.
 * @param {unknown} raw - Raw forms value from the banner options.
 * @returns {Array<{id: string, title: string}>}
 */
function sanitizeBannerForms(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    const title = typeof entry.title === "string" && entry.title.trim()
      ? sanitizeForTerminal(entry.title).replace(/[\r\n]+/g, " ").trim()
      : "";
    out.push({ id, title: title || "Questions" });
  }
  return out;
}

/**
 * Sanitize a raw attached-updated value (epoch milliseconds) for the banner
 * row. Must be a finite number greater than zero — anything else (missing,
 * non-number, non-finite, non-positive) returns null so no timestamp segment
 * is rendered. Never throws.
 * @param {unknown} value - Raw attached-updated value.
 * @returns {number|null} Integer epoch ms (> 0), or null.
 */
export function sanitizeAttachedUpdatedAt(value) {
  const num = typeof value === "number" ? value : NaN;
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

/** Format an hour as "h:MM AM/PM" (12-hour clock, minutes zero-padded). */
function formatClockTime(date) {
  const h = date.getHours();
  const hour = h % 12 === 0 ? 12 : h % 12; // eslint-disable-line no-magic-numbers
  const minutes = String(date.getMinutes()).padStart(2, "0"); // eslint-disable-line no-magic-numbers
  const meridian = h < 12 ? "AM" : "PM"; // eslint-disable-line no-magic-numbers
  return `${hour}:${minutes} ${meridian}`;
}

/** Format a date as "M/D/YY" (year abbreviated to two digits). */
function formatShortDate(date) {
  const year = String(date.getFullYear()).slice(-2); // eslint-disable-line no-magic-numbers
  return `${date.getMonth() + 1}/${date.getDate()}/${year}`;
}

/**
 * Format an attached-session last-updated epoch timestamp for the banner row.
 *
 * - Clamps future/skewed values to "just now".
 * - Under one minute: "just now".
 * - Under one hour: "N minutes ago" (singular "1 minute ago").
 * - At or beyond one hour: the exact clock time ("h:MM AM/PM") for the same
 *   local calendar day, plus a ` · M/D/YY` date after the time otherwise.
 *
 * Anything unusable (missing, non-finite, non-positive) returns null so the
 * caller omits the segment entirely. Never throws.
 *
 * @param {unknown} epochMs - Raw epoch milliseconds (the session's time.updated).
 * @param {number} [now] - "Now" in epoch milliseconds (defaults to Date.now());
 *   injectable for deterministic tests.
 * @returns {string|null} The formatted timestamp, or null.
 */
export function formatAttachedUpdated(epochMs, now) {
  const updated = sanitizeAttachedUpdatedAt(epochMs);
  if (updated === null) return null;
  const nowMs = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
  const durationMs = Math.max(0, nowMs - updated);
  if (durationMs < 60000) return "just now";
  const minutes = Math.floor(durationMs / 60000);
  if (minutes < 60) return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`; // eslint-disable-line no-magic-numbers
  const date = new Date(updated);
  const nowDate = new Date(nowMs);
  const sameDay = date.getFullYear() === nowDate.getFullYear()
    && date.getMonth() === nowDate.getMonth()
    && date.getDate() === nowDate.getDate();
  const time = formatClockTime(date);
  return sameDay ? time : `${time} · ${formatShortDate(date)}`;
}

/**
 * Build the main-window banner row (the full-width row directly above the
 * footer bar): the attached-session segment (`<icon> <title>` with an optional
 * ` · <pct>%` tail and an optional ` · N subagent(s)` tail), plus — when a
 * usable pending permission request exists — a "⏸ Permission request · <action>" affordance on the
 * left and the attached segment (dim, no bullet/separator) on the right —
 * or, when only pending form/question records remain, a "⏸ Questions · <title>"
 * affordance on the left instead. A permission request takes priority over a
 * form/question request (permissions first, questions second), so both
 * present renders the permission affordance.
 * On the right-hand side of the row there is also the attached session's
 * last-updated timestamp (dim), formatted relative to "now" by
 * formatAttachedUpdated: relative text ("N minutes ago") under one hour,
 * the exact clock time ("h:MM AM/PM") at or beyond one hour, with a
 * ` · M/D/YY` date after the time when the update is not from the same day.
 *
 * Sanitizes the inputs (title / status / pct / subagents / requests / forms / updated), takes the first
 * usable permission request (preferred) or form/question record, measures the right part's width and hands the remaining
 * width to the left part (the left part always keeps the full column budget
 * minus one gap column — the right part is dropped entirely when that leaves
 * the left nothing). Both parts keep their head and are truncated with a
 * trailing ellipsis. Under crowding the attached segment is dropped first
 * so the timestamp (the feature) survives; the timestamp is truncated only
 * when it cannot fit at all. The assembly is padded (or truncated) to
 * exactly `cols` visible columns, wrapped in the deep background and
 * terminated with a reset — the same treatment the footer bar gets.
 *
 * No attached title → null (the banner is not rendered). No usable pending
 * request or form/question record → the attached segment left-aligned and the timestamp right-aligned.
 * Never throws.
 * @param {object|null} [rawOpts] - Banner options.
 * @param {unknown} [opts.attachedTitle] - Raw attached-session title.
 * @param {unknown} [opts.attachedStatus] - Raw attached-session status.
 * @param {unknown} [opts.attachedContextPct] - Raw attached-session context percentage.
 * @param {unknown} [opts.attachedSubagents] - Raw attached-session subagent count (integer >= 1, or null/missing → omitted; callers pass whatever raw value and the sanitizer decides).
 * @param {unknown} [opts.attachedUpdatedAt] - Raw attached-session last-updated epoch milliseconds.
 * @param {unknown} [opts.requests] - Raw permission-request snapshot.
 * @param {unknown} [opts.forms] - Raw form/question snapshot (array of {id: string, title?: string, fields?: ...}; tolerant — non-array input → []; only id + title are used).
 * @param {number} [opts.cols=80] - Visible width budget in columns.
 * @param {number} [opts.now] - "Now" epoch milliseconds (injectable for deterministic tests; defaults to Date.now()).
 * @returns {string|null} The full ANSI line (padded to cols, BG_DEEP-wrapped, reset-terminated), or null when there is no attached title.
 */
export function buildBannerRow(rawOpts = {}) {
  try {
    const opts = rawOpts && typeof rawOpts === "object" ? rawOpts : {};
    const attachedTitle = sanitizeAttachedTitle(opts.attachedTitle);
    if (!attachedTitle) return null;
    const attachedStatus = sanitizeAttachedStatus(opts.attachedStatus);
    const attachedContextPct = sanitizeAttachedContextPct(opts.attachedContextPct);
    const attachedSubagents = sanitizeAttachedSubagentCount(opts.attachedSubagents);
    const attachedUpdatedAt = sanitizeAttachedUpdatedAt(opts.attachedUpdatedAt);
    const cols = Number.isFinite(Number(opts.cols)) ? Math.max(1, Math.floor(Number(opts.cols))) : 80; // eslint-disable-line no-magic-numbers
    const requests = sanitizeBannerRequests(opts.requests);
    const forms = sanitizeBannerForms(opts.forms);

    const attachSegment = buildAttachedSegment(attachedTitle, attachedStatus, attachedContextPct, attachedSubagents);
    const attachedStyled = `${ANSI.FG_DIM}${attachSegment}${BAR_SEG_CLOSE}`;

    // The timestamp on the right-hand side. Omitted entirely when there is
    // no usable epoch — the rest of the row behaves exactly as before.
    const timestampText = attachedUpdatedAt === null
      ? null
      : formatAttachedUpdated(attachedUpdatedAt, opts.now);
    const timestampStyled = timestampText ? `${ANSI.FG_DIM}${timestampText}${BAR_SEG_CLOSE}` : "";

    const assemble = (left, right) => {
      const gap = Math.max(0, cols - lineVisibleWidth(left) - lineVisibleWidth(right));
      const assembled = `${left}${" ".repeat(gap)}${right}`;
      const padded = lineVisibleWidth(assembled) < cols
        ? `${assembled}${" ".repeat(cols - lineVisibleWidth(assembled))}`
        : assembled;
      return truncateLineToWidth(`${ANSI.BG_DEEP}${padded}${ANSI.RESET}`, cols);
    };

    // The left-part affordance: a pending permission request takes priority;
    // a pending form/question renders as the questions affordance only when no
    // usable permission request remains. Unusable (missing/malformed) inputs
    // leave leftPart null — the no-affordance path below.
    let leftPart = null;
    if (requests.length > 0) {
      const first = requests[0];
      leftPart = `${ANSI.YELLOW}${ANSI.BOLD}⏸ Permission request${BAR_SEG_CLOSE}${ANSI.FG_DIM} · ${first.action}${first.resources.length > 0 ? ` · resources: [${first.resources.join(", ")}]` : ""}${BAR_SEG_CLOSE}`;
    } else if (forms.length > 0) {
      leftPart = `${ANSI.YELLOW}${ANSI.BOLD}⏸ Questions${BAR_SEG_CLOSE}${ANSI.FG_DIM} · ${forms[0].title}${BAR_SEG_CLOSE}`;
    }

    // No usable pending request or form/question record: the attached segment
    // left-aligned, the timestamp right-aligned (the attached is truncated
    // to leave room).
    if (leftPart === null) {
      if (!timestampStyled) {
        const left = truncateRightWithEllipsis(attachedStyled, cols, ANSI.BG_DEEP);
        return assemble(left, "");
      }
      const timestampWidth = lineVisibleWidth(timestampStyled);
      const leftBudget = cols - timestampWidth - 1;
      if (leftBudget < 1) {
        // The timestamp alone gets the row (pathological narrow case).
        return assemble("", truncateRightWithEllipsis(timestampStyled, cols, ANSI.BG_DEEP));
      }
      const left = lineVisibleWidth(attachedStyled) > leftBudget
        ? truncateRightWithEllipsis(attachedStyled, leftBudget, ANSI.BG_DEEP)
        : attachedStyled;
      return assemble(left, timestampStyled);
    }

    if (timestampStyled) {
      // The affordance keeps priority on the left; the right side carries
      // the attached segment and the timestamp together. Under crowding the
      // attached segment is dropped first — the timestamp is the feature
      // — and the timestamp is truncated only when it cannot fit at all.
      const timestampWidth = lineVisibleWidth(timestampStyled);
      const composedRight = `${ANSI.FG_DIM}${attachSegment} · ${timestampText}${BAR_SEG_CLOSE}`;
      const composedWidth = lineVisibleWidth(composedRight);
      const affordWidth = lineVisibleWidth(leftPart);

      if (affordWidth + 1 + composedWidth <= cols) {
        // Everything fits: affordance left, attached + timestamp right.
        return assemble(leftPart, composedRight);
      }
      if (affordWidth + 1 + timestampWidth <= cols) {
        // The affordance and the timestamp fit without the attached
        // segment — drop the segment, keep the timestamp.
        return assemble(leftPart, timestampStyled);
      }
      // Truncate the affordance to leave room for the timestamp; the
      // timestamp is truncated only when even that is too wide.
      const leftBudget = cols - timestampWidth - 1;
      if (leftBudget < 1) {
        // The timestamp alone gets the row.
        return assemble("", truncateRightWithEllipsis(timestampStyled, cols, ANSI.BG_DEEP));
      }
      const left = truncateRightWithEllipsis(leftPart, leftBudget, ANSI.BG_DEEP);
      const remaining = cols - lineVisibleWidth(left) - 1;
      if (remaining < 1) {
        return assemble(left, "");
      }
      return assemble(left, truncateRightWithEllipsis(timestampStyled, remaining, ANSI.BG_DEEP));
    }

    // The left part keeps priority: it is truncated to the budget left by
    // the attached (right) part, and the right part is dropped entirely when
    // that budget is below one column.
    const rightWidth = lineVisibleWidth(attachedStyled);
    const leftBudget = cols - rightWidth - 1;
    if (leftBudget < 1) {
      const left = truncateRightWithEllipsis(leftPart, cols, ANSI.BG_DEEP);
      return assemble(left, "");
    }
    let left = leftPart;
    if (lineVisibleWidth(leftPart) > leftBudget) {
      left = truncateRightWithEllipsis(leftPart, leftBudget, ANSI.BG_DEEP);
    }
    let right = attachedStyled;
    const remaining = cols - lineVisibleWidth(left) - 1;
    if (remaining < 1) {
      // The left filled the whole line — drop the attached part.
      right = "";
      left = truncateRightWithEllipsis(leftPart, cols, ANSI.BG_DEEP);
    } else if (lineVisibleWidth(attachedStyled) > remaining) {
      right = truncateRightWithEllipsis(attachedStyled, remaining, ANSI.BG_DEEP);
    }
    return assemble(left, right);
  } catch {
    return null;
  }
}

/**
 * Normalize the optional sidebar payload into { lines, highlightedIndex, scrollOffset }.
 * A plain array is treated as `{ lines: sidebar }` (highlightedIndex -1, no
 * scroll offset). A missing/non-object/empty payload returns null, which the
 * caller renders as the watch frame (full-width main pane, no file segment).
 * Never throws.
 * @param {unknown} raw - Raw sidebar value from options.sidebar.
 * @returns {{lines: Array<object>, highlightedIndex: number, scrollOffset: number}|null} Sidebar payload, or null when absent or unusable.
 */
function normalizeSidebarPayload(raw) {
  try {
    if (Array.isArray(raw)) {
      return { lines: raw, highlightedIndex: -1, scrollOffset: 0 };
    }
    if (!raw || typeof raw !== "object") return null;
    const lines = Array.isArray(raw.lines) ? raw.lines : [];
    const highlightedIndex = Number.isInteger(raw.highlightedIndex) ? raw.highlightedIndex : -1;
    const scrollOffset = Number.isFinite(Number(raw.scrollOffset)) ? Math.floor(Number(raw.scrollOffset)) : 0;
    return { lines, highlightedIndex, scrollOffset };
  } catch {
    return null;
  }
}

/**
 * Render one full frame (top status bar, middle content area, bottom status
 * bar) — the single implementation behind both the watch frame (no sidebar)
 * and the two-pane ui frame (sidebar column + 1-column divider + main pane).
 *
 * Behavior is driven entirely by `options`:
 * - `wrap` (default false): wrapped-rows view (buildRowModel rows, scrolling by
 *   physical rows, horizontal pan forced to zero, pan indicator dropped) vs the
 *   pan-based view (logical lines, truncation with hScrollOffset).
 * - `mode` (default "nav"): "nav" | "select" | "app" — its tag (`[NAV]` / `[SEL]` /
 *   `[APP]`) is prepended to the non-search bottom-bar left segment.
 * - `selection`: an inclusive { start, end } line-index range (absolute line
 *   indices into the full content); visible main-pane lines whose absolute index
 *   falls inside the range are wrapped in the selection fill (replacing the subtle
 *   lineBG fill, if any, with the slate selection fill) unless they are the cursor
 *   line, which keeps the full-width reverse video; the bottom bar gains a
 *   `start–end (N lines)` segment after the line segment.
 * - `attachedTitle`: an optional attached-session title (sanitized before display)
 *   shown as an `<icon> <title> · <pct>%` segment in the banner row directly above the footer
 *   bar (omitted — and the banner row not rendered at all — when null or blank).
 * - `attachedStatus`: an optional attached-session status ("active" | "pending" |
 *   "inactive" | null); an icon renders before the title (▶ in FG_GREEN_DEEP for
 *   active, ⏸ in YELLOW for pending, ⏸ in FG_DIM for inactive). Unknown, missing or
 *   malformed values render no icon. Never shown without a title.
 * - `attachedContextPct`: an optional attached-session context percentage (integer
 *   0..100, or null/undefined); when a valid integer is present a ` · <pct>%` tail is
 *   appended after the title inside the same segment. Out-of-range, non-integer or
 *   non-finite values are dropped (no tail). Never shown without a title.
 * - `attachedSubagents`: an optional attached-session subagent count (integer >= 1,
 *   or null/undefined); when a valid integer is present a ` · N subagent(s)` tail is
 *   appended after the title (and the pct, when present) inside the same segment —
 *   singular "subagent" for exactly 1, plural "subagents" otherwise. Missing, zero,
 *   negative, non-integer or non-finite values are dropped (no tail). Never shown
 *   without a title.
 * - `attachedUpdatedAt`: an optional attached-session last-updated epoch
 *   milliseconds (integer, > 0, or null/undefined); when a valid value is present
 *   a dim timestamp renders right-aligned in the banner row (the relative
 *   "N minutes ago" under one hour — "just now" under one minute — the exact
 *   "h:MM AM/PM" at or beyond one hour, with a ` · M/D/YY` date after the time
 *   when the update is not from the same day). Missing, non-finite or non-positive
 *   values are dropped (no timestamp). Never shown without a title.
 * - `permissionRequests`: an optional array of pending permission-request records
 *   (`{ id: string, action?: string, resources?: string[], message?: string }`). When
 *   at least one usable record remains after sanitization, the banner row's left part
 *   renders the first record (`⏸ Permission request · <action>` with a ` · resources:
 *   [<r1, r2>]` tail when resources are present) and the attached segment moves to
 *   the banner's right part (dim, no bullet/separator). Malformed entries are dropped.
 * - `notice`: an optional transient notice shown right-aligned in the bottom status
 *   bar in place of the "(q to quit)" hint (sanitized before display).
 * - `search`: an optional search argument ({ query, open, error, matches, counter },
 *   as built by searchArgumentFor); when provided, visible main-pane lines with spans
 *   from `search.matches` are highlighted via applyMatchSpans — the cursor line keeps
 *   its full-width reverse video, with the orange spans on top of it — and the bottom
 *   status bar's left segment renders the `/query` prompt (bold block cursor while the
 *   prompt is open, the pre-computed counter, the line position, and the red
 *   `Invalid regex: <error>` message replacing the counter/line part when the open
 *   prompt has a broken regex) instead of the branch/[file]/pan segment. The counter
 *   string is computed by the caller and used verbatim; never import search.js here.
 * - `sidebar`: `null`/absent → watch behavior (full-width main pane, no file segment);
 *   a plain array is treated as `{ lines: sidebar }`; an object carries `lines` (model
 *   lines from buildSidebarModel, plain and already sanitized), `highlightedIndex` (the
 *   file line to bold + background; -1 = none) and `scrollOffset` (the sidebar's row
 *   offset, clamped defensively). When a sidebar payload is present, the bottom bar
 *   gains a file segment after the selection range segment ("(sidebar hidden)" when the
 *   sidebar is hidden by width, or `./<path>` when the highlighted line is a file with a
 *   path) before the pan indicator.
 * - `sidebarWidth` (default 30): the requested sidebar width in columns, clamped via
 *   effectiveSidebarWidth (the sidebar is hidden below 100 columns and clamped so the
 *   main pane always keeps at least 40 columns).
 *
 * Both bars sit on the deep background (#161a24): every inner segment close
 * re-asserts it (via BAR_SEG_CLOSE), so no part of the bar — the mode tag,
 * the dim segments, the gap, the right-aligned hint or the padding — falls
 * back to the terminal's default background.
 *
 * Unified semantics (ui-style guards everywhere): `visibleRows = Math.max(1, dims.rows -
 * STATUS_BAR_ROWS - (bannerShown ? 1 : 0))`; the cursor is clamped defensively (missing/non-finite → 0, then
 * clamped to the last line; never a NaN line segment); state mutations
 * (scrollOffset/hScrollOffset/maxHOffset) are guarded by finite/floor checks and never
 * throw on weird state objects; non-wrap mode writes `state.scrollOffset` back (wrap
 * mode writes it too — it is row-based); wrap mode highlights every physical row that
 * belongs to the cursor's logical line, each highlight gated by cursorRowFor (a line
 * with no anchored row is never highlighted); the middle rows for no-sidebar render
 * are written exactly as the watch path did (joined, no empty-string padding), while a
 * sidebar payload pads the middle rows to exactly `visibleRows` lines
 * (`?? ""` for missing rows).
 *
 * @param {string} content - Content to display (diff body).
 * @param {{scrollOffset?: number, hScrollOffset?: number, cursor?: number}} state - Main-pane scroll state; the optional absolute `cursor` line (may be undefined or non-finite) is highlighted. The state object is mutated in place (scrollOffset/hScrollOffset/maxHOffset are written back when it is a non-null object).
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 * @param {{wrap?: boolean, mode?: string, selection?: {start: number, end: number}|null, attachedTitle?: string|null, attachedStatus?: string|null, attachedContextPct?: number|null, attachedSubagents?: number|null, attachedUpdatedAt?: number|null, permissionRequests?: Array<{id: string, action?: string, resources?: string[], message?: string}>, formRequests?: Array<{id: string, title?: string, fields?: Array<object>}>, now?: number|null, notice?: string|null, search?: object|null, sidebar?: Array<object>|{lines?: Array<object>, highlightedIndex?: number, scrollOffset?: number}|null, sidebarWidth?: number, dot?: boolean}} [options] - Options driving the render; see above. `dot` (default true) toggles the green dot in the top status bar; explicit false disables it.
 */
export function renderFrame(content, state, commitMessage, summary = null, folderName, branchName, options = {}) {
  const wrap = Boolean(options && options.wrap);
  // Dot on by default; only an explicit false disables it (missing or
  // non-boolean values are treated as on).
  const dot = !(options && options.dot === false);
  const mode = typeof (options && options.mode) === "string" ? options.mode : "nav";
  const selection = normalizeSelectionOption(options && options.selection);
  const attachedTitle = sanitizeAttachedTitle(options && options.attachedTitle);
  const attachedStatus = sanitizeAttachedStatus(options && options.attachedStatus);
  const attachedContextPct = sanitizeAttachedContextPct(options && options.attachedContextPct);
  const attachedSubagents = sanitizeAttachedSubagentCount(options && options.attachedSubagents);
  const attachedUpdatedAt = sanitizeAttachedUpdatedAt(options && options.attachedUpdatedAt);
  const notice = options && options.notice !== undefined && options.notice !== null ? options.notice : null;
  const search = options && options.search !== undefined && options.search !== null ? options.search : null;
  const sidebarPayload = normalizeSidebarPayload(options && options.sidebar);
  const hasSidebar = sidebarPayload !== null;
  const sidebarLines = hasSidebar ? sidebarPayload.lines : [];
  const highlightedIndex = hasSidebar ? sidebarPayload.highlightedIndex : -1;
  const sidebarOffsetRequested = hasSidebar ? sidebarPayload.scrollOffset : 0;
  const sidebarWidthRequested = Number.isFinite(Number(options && options.sidebarWidth)) ? Math.floor(Number(options.sidebarWidth)) : DEFAULT_SIDEBAR_WIDTH;

  const dims = getTerminalDimensions();
  const lines = typeof content === "string" ? content.split("\n") : [];
  const totalLines = lines.length;
  // Clamp the cursor defensively: it may be missing, non-finite or out of range.
  const cursor = totalLines > 0
    ? Math.min(Math.max(0, state && Number.isFinite(Number(state.cursor)) ? Math.floor(Number(state.cursor)) : 0), totalLines - 1)
    : null;
  // The banner row sits directly above the footer bar and is rendered only
  // while an attached session is shown — it costs one content row when present.
  const bannerRow = buildBannerRow({
    attachedTitle,
    attachedStatus,
    attachedContextPct,
    attachedSubagents,
    attachedUpdatedAt,
    requests: options && options.permissionRequests,
    forms: options && options.formRequests,
    cols: dims.cols,
    now: options && options.now,
  });
  const bannerShown = bannerRow !== null;
  // Reserve 1 row for the top status bar, 1 row for the bottom status bar
  // (plus the banner row when shown).
  const visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS - (bannerShown ? 1 : 0));

  // Resolve the sidebar block; a hidden or absent sidebar means a full-width main pane.
  const effSidebarWidth = hasSidebar ? effectiveSidebarWidth(dims.cols, sidebarWidthRequested) : 0;
  const sidebarHidden = !hasSidebar || effSidebarWidth <= 0;
  const mainCols = sidebarHidden ? dims.cols : dims.cols - effSidebarWidth - DIVIDER_COLS;
  const sidebarMaxOffset = Math.max(0, sidebarLines.length - visibleRows);
  const sidebarOffset = Math.min(Math.max(0, sidebarOffsetRequested), sidebarMaxOffset);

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
  let maxHOffset;
  let hScrollOffset;
  if (wrap) {
    // Wrap-aware path: build the physical row model, then scroll by rows.
    // Search spans are keyed on absolute logical line indices and clipped to
    // each row's visible range; the horizontal pan is forced to zero.
    const rows = buildRowModel(lines, mainCols);
    const maxRowOffset = Math.max(0, rows.length - visibleRows);
    const rowOffset = Math.min(Math.max(0, state && Number.isFinite(Number(state.scrollOffset)) ? Math.floor(Number(state.scrollOffset)) : 0), maxRowOffset);
    if (state && typeof state === "object") {
      state.scrollOffset = rowOffset; // row-based scroll offset
      state.maxHOffset = 0;
      state.hScrollOffset = 0;
    }
    // Defensive highlight anchor: the first row of the cursor's logical line
    // (rows are built by buildRowModel, so this only fails when there is no
    // highlighted line to anchor to — treat it as no-highlight).
    const cursorRow = cursor !== null ? cursorRowFor(rows, cursor) : -1;
    const noHighlight = cursorRow === -1;
    for (const row of rows.slice(rowOffset, rowOffset + visibleRows)) {
      const logicalIndex = row && typeof row === "object" ? row.lineIndex : -1;
      const spans = logicalIndex >= 0 ? spansByLine.get(logicalIndex) : undefined;
      const clipped = clipSpansToRow(spans, row ? row.start : 0, row ? row.width : 0);
      const line = reassertLineBgFill(clipped.length > 0 && row && typeof row.text === "string"
        ? applyMatchSpans(row.text, clipped)
        : (row && typeof row.text === "string" ? row.text : ""));
      if (cursor !== null && !noHighlight && logicalIndex === cursor) {
        renderedMainRows.push(highlightLine(line, mainCols, 0));
        continue;
      }
      const selected = selection !== null && logicalIndex >= selection.start && logicalIndex <= selection.end;
      const finalLine = selected ? wrapSelectionFill(line) : line;
      renderedMainRows.push(padFilledLineToWidth(finalLine, mainCols));
    }
    maxHOffset = 0;
    hScrollOffset = 0;
  } else {
    // Clamp vertical scroll offset to valid range.
    const maxOffset = Math.max(0, totalLines - visibleRows);
    const startLine = Math.min(Math.max(0, state && Number.isFinite(Number(state.scrollOffset)) ? Math.floor(Number(state.scrollOffset)) : 0), maxOffset);
    if (state && typeof state === "object") {
      state.scrollOffset = startLine;
    }
    const visibleLines = lines.slice(startLine, startLine + visibleRows);

    // Clamp horizontal scroll offset to the widest line in the visible window
    maxHOffset = maxHorizontalOffset(visibleLines, mainCols);
    hScrollOffset = Math.min(Math.max(0, state && Number.isFinite(Number(state.hScrollOffset)) ? Math.floor(Number(state.hScrollOffset)) : 0), maxHOffset);
    if (state && typeof state === "object") {
      state.hScrollOffset = hScrollOffset;
      state.maxHOffset = maxHOffset;
    }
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
      const selected = selection !== null && absoluteIndex >= selection.start && absoluteIndex <= selection.end;
      const finalLine = selected ? wrapSelectionFill(line) : line;
      renderedMainRows.push(padFilledLineToWidth(truncateLineToWidth(finalLine, mainCols, hScrollOffset), mainCols));
    }
  }

  // Top status bar (full width, with optional diff summary)
  const topStatusBar = formatTopStatusBar(commitMessage, summary, dims.cols, folderName, dot);

  // Bottom status bar: branch name, cursor line position and the horizontal
  // pan indicator (left), with the "(q to quit)" hint right-aligned. The
  // hint keeps right priority — the left segment is truncated with an
  // ellipsis first, keeping the same right-priority truncation style as
  // formatTopStatusBar. An optional transient notice (e.g. a staging result)
  // replaces the hint; it is sanitized like the other right-aligned text
  // before display.
  const rightText = notice === null || notice === undefined
    ? "(q to quit)"
    : sanitizeForTerminal(notice).replace(/[\r\n]+/g, " ").trim();

  // When a search is active, the left segment renders the `/query` prompt
  // instead of the branch/[file]/pan segment: the prompt text (sanitized), the
  // pre-computed counter and the line position — shown whenever a search is
  // active (open or closed), with the bold block cursor added only while the
  // prompt is open. The line segment is kept only when a valid cursor exists;
  // the branch and file/pan segments are dropped entirely. When the prompt
  // is open and the regex is broken, the counter/line part is replaced by the
  // red `Invalid regex: <error>` message instead.
  let leftText;
  if (search) {
    const safeQuery = sanitizeForTerminal(search.query ?? "").replace(/[\r\n]+/g, " ").trim();
    // The search prompt is the active control — it renders in bright text,
    // keeping the bold block cursor and the red error as today. The counter
    // and line position are the supporting segments and stay dim.
    leftText = `${ANSI.FG_TEXT}/${safeQuery}${BAR_SEG_CLOSE}`;
    if (search.open && search.error) {
      const safeError = sanitizeForTerminal(search.error).replace(/[\r\n]+/g, " ").trim();
      leftText += `${ANSI.BOLD}█${BAR_SEG_CLOSE}  `;
      leftText += `${ANSI.RED}Invalid regex: ${safeError}${BAR_SEG_CLOSE}`;
    } else {
      if (search.open) {
        leftText += `${ANSI.BOLD}█${BAR_SEG_CLOSE}`;
      }
      const safeCounter = sanitizeForTerminal(String(search.counter ?? "0/0")).replace(/[\r\n]+/g, " ").trim();
      leftText += `${ANSI.FG_DIM}  ${safeCounter}${BAR_SEG_CLOSE}`;
      if (cursor !== null) {
        leftText += `${ANSI.FG_DIM} · line ${cursor + 1}/${totalLines}${BAR_SEG_CLOSE}`;
      }
    }
  } else {
    const branch = branchName ? sanitizeForTerminal(branchName) : "";
    const lineSegment = cursor !== null ? `line ${cursor + 1}/${totalLines}` : "";
    const rangeSegment = selection !== null
      ? `${selection.start + 1}–${selection.end + 1} (${selection.end - selection.start + 1} ${selection.end - selection.start + 1 === 1 ? "line" : "lines"})`
      : "";
    let fileSegment = "";
    if (hasSidebar) {
      if (sidebarHidden) {
        fileSegment = "(sidebar hidden)";
      } else if (highlightedIndex >= 0 && highlightedIndex < sidebarLines.length) {
        const highlightedLine = sidebarLines[highlightedIndex];
        if (highlightedLine && highlightedLine.kind === "file" && typeof highlightedLine.path === "string" && highlightedLine.path !== "") {
          fileSegment = `./${sanitizeForTerminal(highlightedLine.path)}`;
        }
      }
    }
    const panIndicator = !wrap && maxHOffset > 0 ? `H ${hScrollOffset}/${maxHOffset}` : "";
    // The mode tag is the active control (bold bright text); every other
    // left-side segment stays dim.
    leftText = `${ANSI.BOLD}${ANSI.FG_TEXT}${modeTagFor(mode)}${BAR_SEG_CLOSE}`;
    for (const segment of [branch, lineSegment, rangeSegment, fileSegment, panIndicator]) {
      if (!segment) continue;
      leftText += `${ANSI.FG_DIM} · ${segment}${BAR_SEG_CLOSE}`;
    }
  }

  const maxWidth = dims.cols;
  let right = rightText;
  let left = leftText;
  if (right.length > maxWidth - 1) {
    // Right-aligned text alone is too wide: give it the whole bar and truncate it.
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
    } else if (lineVisibleWidth(left) > leftBudget) {
      left = truncateRightWithEllipsis(left, leftBudget, ANSI.BG_DEEP);
    }
  }

  // Bottom bar assembly. Both left segments carry ANSI escapes, so the gap
  // is measured by visible width. The right-aligned text stays dim and the
  // bar is wrapped in the deep background, padded out to the full width
  // inside the wrap.
  const rightStyled = `${ANSI.FG_DIM}${right}${BAR_SEG_CLOSE}`;
  const gap = Math.max(0, maxWidth - lineVisibleWidth(left) - lineVisibleWidth(rightStyled));
  const assembled = `${left}${" ".repeat(gap)}${rightStyled}`;
  const padded = lineVisibleWidth(assembled) < maxWidth
    ? `${assembled}${" ".repeat(maxWidth - lineVisibleWidth(assembled))}`
    : assembled;
  const bottomStatusBar = truncateLineToWidth(
    `${ANSI.BG_DEEP}${padded}${ANSI.RESET}`,
    dims.cols,
  );

  // Assemble the middle rows. Without a sidebar, the rows are written exactly
  // as the watch path did (joined directly, no empty-row padding). With a
  // sidebar payload, every row is padded to `visibleRows` lines (`?? ""` for
  // missing rows) and carries the sidebar column + 1-column divider on the left.
  let middleRowsText;
  if (!hasSidebar) {
    middleRowsText = renderedMainRows.join("\n");
  } else {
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
    middleRowsText = middleRows.join("\n");
  }

  // Set the scroll region to the content area (rows 2 to dims.rows-1, or
  // rows 2 to dims.rows-2 when the banner row is shown)
  // eslint-disable-next-line no-magic-numbers
  const scrollRegionEnd = bannerShown ? Math.max(2, dims.rows - 2) : dims.rows - 1;
  process.stdout.write(`\x1b[2;${scrollRegionEnd}r`);
  process.stdout.write(TERMINAL.CLEAR_SCREEN);
  process.stdout.write(topStatusBar);
  // Move cursor to the content area (row 2)
  process.stdout.write("\x1b[2;1H");
  process.stdout.write(middleRowsText);
  // The banner row sits directly above the footer bar — write it before the
  // bottom bar is positioned.
  if (bannerShown) {
    process.stdout.write(`\x1b[${dims.rows - 1};1H`);
    process.stdout.write(bannerRow);
  }
  // Position the cursor at the bottom status bar (last line)
  process.stdout.write(`\x1b[${dims.rows};1H`);
  process.stdout.write(bottomStatusBar);
  // Reset the scroll region to the full screen
  process.stdout.write("\x1b[r");
}

/**
 * Render a watch mode frame — full-width main pane, no sidebar (no file segment).
 * Thin wrapper over renderFrame; see renderFrame for the full contract.
 * @param {string} content - Content to display.
 * @param {{scrollOffset: number, cursor?: number}} state - Scroll state; the optional absolute `cursor` line (may be undefined) is highlighted.
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 * @param {string} [notice] - Optional transient notice shown right-aligned in the bottom status bar in place of the "(q to quit)" hint. Sanitized before display.
 * @param {object|null} [search] - Optional search argument ({ query, open, error, matches, counter }, as built by searchArgumentFor).
 * @param {{wrap?: boolean, mode?: string, selection?: {start: number, end: number}|null, attachedTitle?: string|null, attachedStatus?: string|null, attachedContextPct?: number|null, attachedSubagents?: number|null, attachedUpdatedAt?: number|null, permissionRequests?: Array<{id: string, action?: string, resources?: string[], message?: string}>, formRequests?: Array<{id: string, title?: string, fields?: Array<object>}>, now?: number|null, dot?: boolean}} [options] - Optional flags forwarded to renderFrame (wrap, mode, selection, attachedTitle, attachedStatus, attachedContextPct, attachedSubagents, attachedUpdatedAt, permissionRequests, formRequests, dot).
 */
export function renderWatchFrame(content, state, commitMessage, summary = null, folderName, branchName, notice = null, search = null, options = {}) {
  return renderFrame(content, state, commitMessage, summary, folderName, branchName, {
    wrap: options.wrap,
    mode: options.mode,
    selection: options.selection,
    attachedTitle: options.attachedTitle,
    attachedStatus: options.attachedStatus,
    attachedContextPct: options.attachedContextPct,
    attachedSubagents: options.attachedSubagents,
    attachedUpdatedAt: options.attachedUpdatedAt,
    permissionRequests: options.permissionRequests,
    formRequests: options.formRequests,
    notice,
    search,
    dot: options.dot,
  });
}

/**
 * Render the two-pane `difflux ui` frame — sidebar column + 1-column divider +
 * main pane. Thin wrapper over renderFrame; see renderFrame for the full contract.
 * @param {string} content - Content to display (diff body).
 * @param {{lines?: Array<object>, highlightedIndex?: number, scrollOffset?: number}|Array<object>} [sidebar] - Sidebar payload: an object { lines, highlightedIndex, scrollOffset } (lines from buildSidebarModel, plain and already sanitized; highlightedIndex -1 = none) or a plain array treated as `{ lines: sidebar }`.
 * @param {{scrollOffset: number, maxScrollOffset: number, hScrollOffset: number, maxHOffset: number, cursor?: number, lineCount?: number}} state - Main-pane scroll state (same shape as renderWatchFrame's state).
 * @param {string} commitMessage - The most recent commit message.
 * @param {string} [summary] - Optional diff summary shown in the top status bar.
 * @param {string} folderName - Name of the folder the command was run within.
 * @param {string} [branchName] - Optional git branch name shown left-aligned in the bottom status bar.
 * @param {{wrap?: boolean, sidebarWidth?: number, notice?: string|null, search?: object|null, mode?: string, selection?: {start: number, end: number}|null, attachedTitle?: string|null, attachedStatus?: string|null, attachedContextPct?: number|null, attachedSubagents?: number|null, attachedUpdatedAt?: number|null, permissionRequests?: Array<{id: string, action?: string, resources?: string[], message?: string}>, formRequests?: Array<{id: string, title?: string, fields?: Array<object>}>, now?: number|null, dot?: boolean}} [options] - Options forwarded to renderFrame (wrap, sidebarWidth, notice, search, mode, selection, attachedTitle, attachedStatus, attachedContextPct, attachedSubagents, attachedUpdatedAt, permissionRequests, formRequests, dot).
 */
export function renderUiFrame(content, sidebar, state, commitMessage, summary = null, folderName, branchName, options = {}) {
  return renderFrame(content, state, commitMessage, summary, folderName, branchName, { ...options, sidebar, dot: options.dot });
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
 * and the ellipsis is appended after an optional fill re-assert (`reassert`),
 * so the ellipsis renders on the same background the rest of the line carries.
 * @param {string} line - Line to truncate (may contain ANSI SGR sequences).
 * @param {number} cols - Maximum visible width in columns (including the ellipsis).
 * @param {string} [reassert=""] - SGR sequences re-asserted before the ellipsis.
 * @returns {string} Truncated line.
 */
function truncateRightWithEllipsis(line, cols, reassert = "") {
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
  parts.push(ANSI.RESET, reassert, "…");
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
    // The wrapper's closing reset is emitted after the re-assert, never
    // itself re-asserted, so the row always ends with the background closed
    // before the frame appends the divider column.
    const reasserted = styled.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.BOLD}${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}`);
    styled = `${ANSI.BOLD}${ANSI.BG_LIGHT_GRAY}${ANSI.FG_BLACK}${reasserted}${ANSI.RESET}`;
  }
  return styled;
}
