/**
 * Pure, defensive word-wrapping for ANSI-carrying lines.
 *
 * Splits a line into physical rows that each fit a column budget, tracking
 * the active SGR state as the line is walked so each continuation row can
 * re-assert the state that was active at the cut. Imports nothing but the
 * shared constants and the width helper; no terminal, watch, or git
 * integration lives here. Every exported function is defensive and never
 * throws.
 */

import { ANSI } from "./constants.js";
import { lineVisibleWidth } from "./terminal.js";

// SGR parameter codes (ECMA-48): 0 = reset (bare `m`), 1 = bold, 2 = dim,
// 4 = underline, 7 = reverse, 22 = bold+dim off, 24 = underline off,
// 27 = reverse off, 39 = foreground default, 49 = background default.
const SGR_RESET = 0;
const SGR_BOLD = 1;
const SGR_DIM = 2;
const SGR_UNDERLINE = 4;
const SGR_REVERSE = 7;
const SGR_BOLD_DIM_OFF = 22;
const SGR_UNDERLINE_OFF = 24;
const SGR_REVERSE_OFF = 27;
const SGR_FG_DEFAULT = 39;
const SGR_BG_DEFAULT = 49;
// 256-color foreground/background sequences: 38;5;<n> and 48;5;<n>.
const SGR_FG_256 = 38;
const SGR_BG_256 = 48;
const SGR_256_MODE = 5;
// A 256-color unit is three parameters: the color-space code (38 or 48),
// the mode marker (5), and the color index. The color-index segment is
// offset two parameters past the start of the unit.
const SGR_UNIT_PARAMETER_COUNT = 3;
const SGR_UNIT_INDEX_OFFSET = 2;
// True-color foreground/background sequences: 38;2;<r>;<g>;<b> and
// 48;2;<r>;<g>;<b>. A true-color unit is five parameters: the color-space
// code (38 or 48), the mode marker (2), and the three RGB components.
const SGR_TRUE_COLOR_MODE = 2;
const SGR_TRUE_COLOR_UNIT_PARAMETER_COUNT = 5;
const SGR_TRUE_COLOR_MAX_COMPONENT = 255;
// Position of each RGB component within the unit, past the mode marker.
const SGR_TRUE_COLOR_RED_OFFSET = 2;
const SGR_TRUE_COLOR_GREEN_OFFSET = 3;
const SGR_TRUE_COLOR_BLUE_OFFSET = 4;
// Bytes stripped from the front of a raw SGR sequence ("\x1b[").
const SGR_PREFIX_LENGTH = 2;
// Named foreground/background color ranges: 30-37 and 90-97 foreground,
// 40-47 and 100-107 background.
const FG_RANGE_MIN = 30;
const FG_RANGE_MAX = 37;
const FG_BRIGHT_RANGE_MIN = 90;
const FG_BRIGHT_RANGE_MAX = 97;
const BG_RANGE_MIN = 40;
const BG_RANGE_MAX = 47;
const BG_BRIGHT_RANGE_MIN = 100;
const BG_BRIGHT_RANGE_MAX = 107;

// The same regex src/terminal.js uses to recognize an SGR escape sequence:
// ESC [ <digits/semicolons> m. Anything else is carried as printable text.
const SGR_SEQUENCE_RE = /^\x1b\[[0-9;]*m/;

/**
 * Fresh, fully-default SGR state.
 * @returns {{bold: boolean, dim: boolean, underline: boolean, reverse: boolean, fg: {type: "color"|"256"|"true", value: number|number[]}|null, bg: {type: "color"|"256"|"true", value: number|number[]}|null, unknowns: string[]}} New state.
 */
function freshState() {
  return {
    bold: false,
    dim: false,
    underline: false,
    reverse: false,
    fg: null,
    bg: null,
    unknowns: [],
  };
}

/**
 * Reset the state to fully default — including any unknown sequences carried
 * verbatim for re-assertion.
 * @param {object} state - State to reset (mutated).
 */
function resetState(state) {
  state.bold = false;
  state.dim = false;
  state.underline = false;
  state.reverse = false;
  state.fg = null;
  state.bg = null;
  state.unknowns.length = 0;
}

/**
 * Apply one SGR sequence's parameters to the state, in order.
 *
 * Known attributes are tracked (bold, dim, underline, reverse, fg/bg colors
 * and their 256-color equivalents, and the 22/24/27/39/49 resets). The
 * 38;5;<n> and 48;5;<n> units are consumed as a single three-parameter
 * unit, so 38/48/5/etc. are never mis-parsed as standalone numbers. Any
 * parameter we do not know is recorded as a verbatim escape sequence
 * (`\x1b[<n>m`) in the state's unknowns list, to be re-asserted verbatim on
 * continuation rows until a reset clears it. Bare `m` (empty parameters) and
 * an explicit 0 both reset everything. Never throws.
 * @param {object} state - Current SGR state (mutated).
 * @param {string} raw - Full escape sequence, e.g. "\x1b[1;32m".
 */
function applySgr(state, raw) {
  const params = raw.slice(SGR_PREFIX_LENGTH, -1); // strip "\x1b[" and "m"
  const segments = params.split(";");
  const numbers = segments.map((segment) => (segment === "" ? SGR_RESET : Number(segment)));
  let i = 0;
  while (i < numbers.length) {
    const n = numbers[i];
    if (n === SGR_RESET) {
      resetState(state);
      i += 1;
      continue;
    }
    if (n === SGR_BOLD) {
      state.bold = true;
      i += 1;
      continue;
    }
    if (n === SGR_DIM) {
      state.dim = true;
      i += 1;
      continue;
    }
    if (n === SGR_UNDERLINE) {
      state.underline = true;
      i += 1;
      continue;
    }
    if (n === SGR_REVERSE) {
      state.reverse = true;
      i += 1;
      continue;
    }
    if (n === SGR_BOLD_DIM_OFF) {
      state.bold = false;
      state.dim = false;
      i += 1;
      continue;
    }
    if (n === SGR_UNDERLINE_OFF) {
      state.underline = false;
      i += 1;
      continue;
    }
    if (n === SGR_REVERSE_OFF) {
      state.reverse = false;
      i += 1;
      continue;
    }
    if (n >= FG_RANGE_MIN && n <= FG_RANGE_MAX) {
      state.fg = { type: "color", value: n };
      i += 1;
      continue;
    }
    if (n === SGR_FG_DEFAULT) {
      state.fg = null;
      i += 1;
      continue;
    }
    if (n >= FG_BRIGHT_RANGE_MIN && n <= FG_BRIGHT_RANGE_MAX) {
      state.fg = { type: "color", value: n };
      i += 1;
      continue;
    }
    if (n >= BG_RANGE_MIN && n <= BG_RANGE_MAX) {
      state.bg = { type: "color", value: n };
      i += 1;
      continue;
    }
    if (n === SGR_BG_DEFAULT) {
      state.bg = null;
      i += 1;
      continue;
    }
    if (n >= BG_BRIGHT_RANGE_MIN && n <= BG_BRIGHT_RANGE_MAX) {
      state.bg = { type: "color", value: n };
      i += 1;
      continue;
    }
    if (
      n === SGR_BG_256
      && i + SGR_TRUE_COLOR_UNIT_PARAMETER_COUNT <= numbers.length
      && numbers[i + 1] === SGR_TRUE_COLOR_MODE
    ) {
      const r = numbers[i + SGR_TRUE_COLOR_RED_OFFSET];
      const g = numbers[i + SGR_TRUE_COLOR_GREEN_OFFSET];
      const b = numbers[i + SGR_TRUE_COLOR_BLUE_OFFSET];
      if (
        Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)
        && r >= 0 && r <= SGR_TRUE_COLOR_MAX_COMPONENT
        && g >= 0 && g <= SGR_TRUE_COLOR_MAX_COMPONENT
        && b >= 0 && b <= SGR_TRUE_COLOR_MAX_COMPONENT
      ) {
        state.bg = { type: "true", value: [r, g, b] };
        i += SGR_TRUE_COLOR_UNIT_PARAMETER_COUNT;
        continue;
      }
    }
    if (
      (n === SGR_FG_256 || n === SGR_BG_256)
      && i + SGR_UNIT_PARAMETER_COUNT <= numbers.length
      && numbers[i + 1] === SGR_256_MODE
    ) {
      const value = numbers[i + SGR_UNIT_INDEX_OFFSET];
      if (Number.isFinite(value)) {
        if (n === SGR_FG_256) {
          state.fg = { type: "256", value };
        } else {
          state.bg = { type: "256", value };
        }
        i += SGR_UNIT_PARAMETER_COUNT;
        continue;
      }
    }
    // Unknown parameter: record a verbatim escape sequence to re-assert on
    // continuation rows. Until a reset clears it, it stays in the state.
    const unknown = `\x1b[${n}m`;
    if (!state.unknowns.includes(unknown)) {
      state.unknowns.push(unknown);
    }
    i += 1;
  }
}

/**
 * Build the leading prefix for a continuation row: the state active at the
 * cut, re-asserted in a stable order (bold, dim, underline, reverse, fg,
 * bg, then any unknown carried sequences in insertion order).
 * @param {object} state - State at the cut moment.
 * @returns {string} Re-asserted SGR prefix (possibly empty).
 */
function prefixFor(state) {
  const parts = [];
  if (state.bold) parts.push(ANSI.BOLD);
  if (state.dim) parts.push(ANSI.DIM);
  if (state.underline) parts.push(ANSI.UNDERLINE);
  if (state.reverse) parts.push(ANSI.REVERSE);
  if (state.fg) {
    parts.push(state.fg.type === "256"
      ? `\x1b[${SGR_FG_256};${SGR_256_MODE};${state.fg.value}m`
      : `\x1b[${state.fg.value}m`);
  }
  if (state.bg) {
    parts.push(state.bg.type === "256"
      ? `\x1b[${SGR_BG_256};${SGR_256_MODE};${state.bg.value}m`
      : state.bg.type === "true"
        ? `\x1b[${SGR_BG_256};${SGR_TRUE_COLOR_MODE};${state.bg.value[0]};${state.bg.value[1]};${state.bg.value[2]}m`  // eslint-disable-line no-magic-numbers
        : `\x1b[${state.bg.value}m`);
  }
  for (const unknown of state.unknowns) {
    parts.push(unknown);
  }
  return parts.join("");
}

/**
 * Walk the line and produce the physical rows (text + start offset + visible
 * width). Cut rows are flush-left (no gutter) and are terminated with
 * ANSI.RESET — only when a cut happened on that row — while continuation rows
 * begin with the re-asserted SGR prefix. Every row except the last may be
 * followed by a cut; only cut rows carry the trailing reset.
 * @param {string} line - Line that may contain ANSI SGR sequences.
 * @param {number} w - Validated positive integer column budget.
 * @returns {Array<{text: string, start: number, width: number}>} Physical rows.
 */
function splitRowsInternal(line, w) {
  const state = freshState();
  const rows = [];
  let currentParts = [];
  let visible = 0;
  let start = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const seq = line.slice(i).match(SGR_SEQUENCE_RE);
    if (ch === "\x1b" && seq) {
      applySgr(state, seq[0]);
      currentParts.push(seq[0]);
      i += seq[0].length;
      continue;
    }
    if (visible >= w) {
      // Cut before this printable character: terminate the row with a reset
      // and re-assert the state that was active at the cut.
      rows.push({ text: currentParts.join("") + ANSI.RESET, start, width: visible });
      currentParts = [prefixFor(state)];
      start += visible;
      visible = 0;
      continue;
    }
    currentParts.push(ch);
    visible += 1;
    i += 1;
  }
  rows.push({ text: currentParts.join(""), start, width: visible });
  return rows;
}

/**
 * Split an ANSI-carrying line into physical rows, each of at most `cols`
 * visible columns. Escape sequences are carried verbatim and never counted.
 * At each cut, the current SGR state is re-asserted as the leading prefix of
 * the continuation row. A cut row is terminated with ANSI.RESET; a line that
 * fits within `cols` returns a single row byte-identical to the input (no
 * reset appended). Never throws.
 * @param {string} line - Line to split (may contain ANSI SGR sequences).
 * @param {number} cols - Maximum visible columns per row (a positive finite integer).
 * @returns {string[]} Physical rows, in order.
 */
export function splitLineRows(line, cols) {
  try {
    if (typeof line !== "string") return [];
    const rawCols = Number(cols);
    if (!Number.isFinite(rawCols) || rawCols < 1) {
      // Caller-side bug: the budget is unusable, so the line is returned as a
      // single row byte-identical to the input (no crash).
      return [line ?? ""];
    }
    return splitRowsInternal(line, Math.floor(rawCols)).map((row) => row.text);
  } catch {
    return [];
  }
}

/**
 * Concatenate splitLineRows over all lines, in order. `lineIndex` is the
 * index into `lines`, `rowInLogical` is the row's 0-based index within that
 * logical line, `start` is the visible-character offset of the row's content
 * within its logical line, and `width` is the visible width of the row.
 * Non-string entries are treated as empty lines. Non-array `lines` returns [].
 * Never throws.
 * @param {string[]} lines - Content lines (may contain ANSI escapes).
 * @param {number} cols - Maximum visible columns per row.
 * @returns {Array<{text: string, lineIndex: number, rowInLogical: number, start: number, width: number}>} Row model, in order.
 */
export function buildRowModel(lines, cols) {
  try {
    if (!Array.isArray(lines)) return [];
    const rows = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const text = typeof line === "string" ? line : "";
      const rawCols = Number(cols);
      if (!Number.isFinite(rawCols) || rawCols < 1) {
        rows.push({ text, lineIndex: i, rowInLogical: 0, start: 0, width: lineVisibleWidth(text) });
        continue;
      }
      const lineRows = splitRowsInternal(text, Math.floor(rawCols));
      for (let r = 0; r < lineRows.length; r++) {
        rows.push({
          text: lineRows[r].text,
          lineIndex: i,
          rowInLogical: r,
          start: lineRows[r].start,
          width: lineRows[r].width,
        });
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * Clip span coordinates (logical-line visible space, from search.js) to a
 * row's visible range [rowStart, rowStart+rowWidth), expressed relative to
 * the row (0..rowWidth). Validation mirrors applyMatchSpans in
 * src/terminal.js: non-object spans, non-integer/non-finite start/end,
 * negative start, and start >= end are dropped. After clipping, spans that
 * become empty (start >= end) are dropped. Returns sorted-by-start. Never
 * throws.
 * @param {Array<{start: number, end: number}>} spans - Spans in logical-line visible space.
 * @param {number} rowStart - Visible-character offset of the row within its logical line.
 * @param {number} rowWidth - Visible width of the row.
 * @returns {Array<{start: number, end: number}>} Row-relative spans (sorted by start).
 */
export function clipSpansToRow(spans, rowStart, rowWidth) {
  try {
    if (!Array.isArray(spans)) return [];
    const rawStart = Number(rowStart);
    const rawWidth = Number(rowWidth);
    if (!Number.isFinite(rawWidth) || rawWidth < 1) return [];
    const start = Number.isFinite(rawStart) ? Math.max(0, Math.floor(rawStart)) : 0;
    const end = start + Math.floor(rawWidth);
    const out = [];
    for (const span of spans) {
      if (!span || typeof span !== "object") continue;
      const { start: spanStart, end: spanEnd } = span;
      if (typeof spanStart !== "number" || typeof spanEnd !== "number") continue;
      if (!Number.isFinite(spanStart) || !Number.isFinite(spanEnd)) continue;
      if (!Number.isInteger(spanStart) || !Number.isInteger(spanEnd)) continue;
      if (spanStart < 0 || spanStart >= spanEnd) continue;
      const lo = Math.max(spanStart, start);
      const hi = Math.min(spanEnd, end);
      if (hi <= lo) continue;
      out.push({ start: lo - start, end: hi - start });
    }
    out.sort((a, b) => a.start - b.start || a.end - b.end);
    return out;
  } catch {
    return [];
  }
}

/**
 * Return the index of the first row whose lineIndex equals lineIndex, or -1
 * when no row matches. `rows` is defensive: a non-array input (or a target
 * index that is not a finite, non-negative number) returns -1. Never throws.
 * @param {Array<{lineIndex: number}>} rows - Rows from buildRowModel.
 * @param {number} lineIndex - Logical line index to find.
 * @returns {number} Index of the first matching row, or -1.
 */
export function cursorRowFor(rows, lineIndex) {
  try {
    if (!Array.isArray(rows)) return -1;
    const target = Number(lineIndex);
    if (!Number.isFinite(target) || target < 0) return -1;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row && typeof row === "object" && row.lineIndex === target) return i;
    }
    return -1;
  } catch {
    return -1;
  }
}

/**
 * Render a block of content wrapped to a column budget, as a single string.
 *
 * Splits the content on newlines, runs each line through buildRowModel, and
 * joins the resulting rows back together with newlines. Rows never carry a
 * newline (they are built from single lines), so a round trip splits exactly
 * as often as the row model yields rows. Non-string `content` returns "".
 * `cols` is handled by buildRowModel (defensive, unusable values fall back
 * to one row per line). Never throws.
 * @param {string} content - Content to wrap (any string, possibly ANSI-carrying).
 * @param {number} cols - Maximum visible columns per row.
 * @returns {string} Wrapped content, one row per line.
 */
export function renderWrappedOutput(content, cols) {
  try {
    if (typeof content !== "string") return "";
    const lines = content.split("\n");
    const rows = buildRowModel(lines, cols);
    return rows.map((row) => row.text).join("\n");
  } catch {
    return "";
  }
}
