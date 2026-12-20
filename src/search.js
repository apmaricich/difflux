/**
 * Pure search helpers for watch mode.
 * Regex matching and search-prompt state transitions, with no I/O.
 * Imports nothing but sanitizeForTerminal; no terminal, watch, git, or
 * editor integration lives here. Every exported function is defensive and
 * never throws.
 */

import { sanitizeForTerminal } from "./format.js";

const CONTROL_CHAR_LIMIT = 0x20; // control characters are code < 0x20
const DELETE_CHAR_CODE = 0x7f;

/**
 * Check whether a key string consists only of printable characters.
 * Escape sequences (starting with ESC) are not printable; control characters
 * (code < 0x20 or 0x7f) are not printable either.
 * @param {string} key - Raw key string.
 * @returns {boolean}
 */
function isPrintableKey(key) {
  if (!key || key.startsWith("\x1b")) return false;
  for (const ch of key) {
    const code = ch.codePointAt(0);
    if (code < CONTROL_CHAR_LIMIT || code === DELETE_CHAR_CODE) return false;
  }
  return true;
}

/**
 * Normalize a cursor line index for match navigation: coerces to a finite
 * number, floors it, and clamps the result at zero. The caller passes an
 * already-valid cursor; this is a defensive fallback for bad input only.
 * @param {number} cursorLine - Raw cursor line index.
 * @returns {number} Finite, non-negative line index.
 */
function normalizeCursor(cursorLine) {
  const n = Number(cursorLine);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.floor(n));
}

/**
 * Compute the flags for a user-typed search query.
 *
 * An all-lowercase query (or one with no uppercase letters at all — including
 * a non-string, empty, or digit/punctuation-only query, which trivially has
 * no letters) is treated as case-insensitive: flags are "gi". The moment any
 * uppercase letter appears in the raw query string — including one inside a
 * character class (e.g. [A-Z]) — the search becomes
 * case-sensitive: flags are "g". Never throws.
 * @param {string} query - Raw typed search query.
 * @returns {"gi"|"g"} Regex flags for the query.
 */
export function searchFlagsFor(query) {
  try {
    if (typeof query !== "string" || query.length === 0) return "gi";
    return /[\p{Lu}]/u.test(query) ? "g" : "gi";
  } catch {
    return "gi";
  }
}

/**
 * Search content lines for a regex and collect non-zero-length span matches.
 * Each line is sanitized first (ANSI escapes and control characters stripped)
 * and skipped when it sanitizes to empty; spans carry sanitized-visible
 * coordinates in the sanitized string (UTF-16 code units). Matches appear in
 * lineIndex order, spans in scan order. Lines with no non-zero-length match
 * do not appear at all.
 *
 * Zero-length matches are skipped entirely: no span is recorded and lastIndex
 * is left alone — zero-length matches carry no highlightable text and would
 * otherwise loop the exec scan forever. The scan stops at the first such
 * match (a zero-length match can never be highlighted, so nothing usable
 * follows it).
 * Never throws.
 * @param {string[]} lines - Raw content lines (may contain ANSI escapes).
 * @param {string} query - Typed regex source.
 * @returns {{ok: true, matches: Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} | {ok: false, error: string}}
 */
export function findMatches(lines, query) {
  try {
    if (typeof query !== "string" || query.length === 0 || !Array.isArray(lines)) {
      return { ok: true, matches: [] };
    }
    let regex;
    try {
      regex = new RegExp(query, searchFlagsFor(query));
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (typeof line !== "string") continue;
      const text = sanitizeForTerminal(line);
      if (!text) continue;
      regex.lastIndex = 0;
      const spans = [];
      let match;
      while ((match = regex.exec(text)) !== null) {
        // Zero-length matches: skip entirely and stop the scan — they are not
        // highlightable and exec would keep returning the same match forever.
        if (match[0].length === 0) break;
        spans.push({ start: match.index, end: match.index + match[0].length });
      }
      if (spans.length > 0) {
        matches.push({ lineIndex: i, spans });
      }
    }
    return { ok: true, matches };
  } catch {
    return { ok: true, matches: [] };
  }
}

/**
 * Pure search-prompt key handler. Maps a raw key (the result of
 * `data.toString()`) against the search state and returns the next state plus
 * a semantic action. No I/O, timers, or git calls happen here.
 *
 * While the prompt is open, the prompt owns every key — "n"/"p" and arrows
 * are typed into the query, never treated as navigation (those are the
 * caller's job in the closed/confirmed state).
 *
 * Never throws.
 * @param {{open: boolean, query: string, confirmedQuery: string|null, error: string|null}} searchState - Current search state.
 * @param {string} key - Raw key string.
 * @returns {{searchState: {open: boolean, query: string, confirmedQuery: string|null, error: string|null}, action: "none"|"open"|"cancel"|"confirm"}}
 */
export function applySearchKey(searchState, key) {
  const emptyState = { open: false, query: "", confirmedQuery: null, error: null };
  try {
    const state = (searchState && typeof searchState === "object") ? searchState : emptyState;
    if (typeof key !== "string") {
      return { searchState: { ...state }, action: "none" };
    }
    const query = typeof state.query === "string" ? state.query : "";
    const confirmedQuery = typeof state.confirmedQuery === "string" ? state.confirmedQuery : null;

    // Prompt closed: only "/" opens it (pre-filled with the confirmed query);
    // Escape clears the search; everything else is ignored.
    if (!state.open) {
      if (key === "/") {
        return {
          searchState: { open: true, query: confirmedQuery ?? "", confirmedQuery: null, error: null },
          action: "open",
        };
      }
      if (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u") {
        return { searchState: { ...emptyState }, action: "cancel" };
      }
      return { searchState: { ...state }, action: "none" };
    }

    // Prompt open: the prompt owns every key.
    if (key === "\r" || key === "\n") {
      if (query.length === 0) {
        return { searchState: { ...emptyState }, action: "cancel" };
      }
      try {
        new RegExp(query, searchFlagsFor(query));
        return {
          searchState: { open: false, query, confirmedQuery: query, error: null },
          action: "confirm",
        };
      } catch (err) {
        return {
          searchState: { open: true, query, confirmedQuery: null, error: err && err.message ? err.message : String(err) },
          action: "none",
        };
      }
    }

    if (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u") {
      return { searchState: { ...emptyState }, action: "cancel" };
    }

    if (key === "\x7f" || key === "\b") {
      return { searchState: { ...state, query: query.slice(0, -1) }, action: "none" };
    }

    if (isPrintableKey(key)) {
      return { searchState: { ...state, query: query + key }, action: "none" };
    }

    return { searchState: { ...state }, action: "none" };
  } catch {
    return { searchState: { ...emptyState }, action: "none" };
  }
}

/**
 * 1-based position of the nearest match at-or-above the cursor. A cursor on a
 * match line lands on that match; a cursor elsewhere lands on the at-or-above
 * match (highest lineIndex <= cursorLine); a cursor above every match lands on
 * position 1 (the first match). Empty matches return 0.
 * Never throws.
 * @param {Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} matches - Matches as returned by findMatches.
 * @param {number} cursorLine - Cursor line index (clamped defensively).
 * @returns {number} 1-based position of the nearest match, or 0 for no matches.
 */
export function nearestMatchIndex(matches, cursorLine) {
  try {
    if (!Array.isArray(matches) || matches.length === 0) return 0;
    const cursor = normalizeCursor(cursorLine);
    let bestIndex = -1;
    let bestLine = -Infinity;
    for (let i = 0; i < matches.length; i++) {
      const lineIndex = matches[i]?.lineIndex;
      if (!Number.isFinite(lineIndex)) continue;
      if (lineIndex <= cursor && lineIndex > bestLine) {
        bestLine = lineIndex;
        bestIndex = i;
      }
    }
    if (bestIndex === -1) return 1; // no match at-or-above: the first match
    return bestIndex + 1;
  } catch {
    return 0;
  }
}

/**
 * Format the "k/N" search counter for the bottom bar. k is the 1-based
 * position of the nearest match at-or-above the cursor (nearestMatchIndex),
 * N is the total match count. Empty matches render as "0/0".
 * Never throws.
 * @param {Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} matches - Matches as returned by findMatches.
 * @param {number} cursorLine - Cursor line index.
 * @returns {string} "k/N".
 */
export function matchCounter(matches, cursorLine) {
  try {
    if (!Array.isArray(matches) || matches.length === 0) return "0/0";
    return `${nearestMatchIndex(matches, cursorLine)}/${matches.length}`;
  } catch {
    return "0/0";
  }
}

/**
 * Find the line index of the match strictly below the cursor. When no match
 * is below, wraps to the first match. Empty matches return undefined.
 * Never throws.
 * @param {Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} matches - Matches as returned by findMatches.
 * @param {number} cursorLine - Cursor line index (clamped defensively).
 * @returns {number|undefined} Line index of the next match (wrapped), or undefined for no matches.
 */
export function nextMatchLine(matches, cursorLine) {
  try {
    if (!Array.isArray(matches) || matches.length === 0) return undefined;
    const cursor = normalizeCursor(cursorLine);
    let best = null;
    let first = null;
    for (const match of matches) {
      const lineIndex = match?.lineIndex;
      if (!Number.isFinite(lineIndex)) continue;
      if (first === null || lineIndex < first) first = lineIndex;
      if (lineIndex > cursor && (best === null || lineIndex < best)) best = lineIndex;
    }
    if (best !== null) return best;
    return first ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Find the line index of the match strictly above the cursor. When no match
 * is above, wraps to the last match. Empty matches return undefined.
 * Never throws.
 * @param {Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} matches - Matches as returned by findMatches.
 * @param {number} cursorLine - Cursor line index (clamped defensively).
 * @returns {number|undefined} Line index of the previous match (wrapped), or undefined for no matches.
 */
export function prevMatchLine(matches, cursorLine) {
  try {
    if (!Array.isArray(matches) || matches.length === 0) return undefined;
    const cursor = normalizeCursor(cursorLine);
    let best = null;
    let last = null;
    for (const match of matches) {
      const lineIndex = match?.lineIndex;
      if (!Number.isFinite(lineIndex)) continue;
      if (last === null || lineIndex > last) last = lineIndex;
      if (lineIndex < cursor && (best === null || lineIndex > best)) best = lineIndex;
    }
    if (best !== null) return best;
    return last ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build the search argument for renderWatchFrame from the current search state.
 *
 * Returns null when the search is not active — the prompt is closed (open is
 * falsy) and there is no confirmed query (confirmedQuery is not a non-empty
 * string). Otherwise returns { query, open, error, matches, counter }:
 *
 * - query is the active query: the typed query while the prompt is open,
 *   otherwise the confirmed query.
 * - open is the raw prompt state (a boolean).
 * - error is passed through from the state verbatim (default null).
 * - matches come from findMatches on the active query (empty when the regex
 *   is invalid — findMatches reports ok:false for that and the caller must
 *   never highlight anything in between).
 * - counter is the "k/N" position of the nearest match at-or-above the cursor
 *   (matchCounter), "0/0" when there are no matches.
 *
 * Defensive fallbacks like the neighboring helpers: a non-string query or
 * non-string lines are skipped/treated as empty, and any exception settles to
 * null. Never throws.
 * @param {string[]} lines - Content lines (may contain ANSI escapes).
 * @param {number} cursorLine - Cursor line index (clamped defensively).
 * @param {{open?: boolean, query?: string, confirmedQuery?: string|null, error?: string|null}} [searchState] - Current search state (any partial shape).
 * @returns {{query: string, open: boolean, error: string|null, matches: Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>, counter: string}|null} Search argument, or null when the search is not active.
 */
export function searchArgumentFor(lines, cursorLine, searchState) {
  try {
    const state = (searchState && typeof searchState === "object") ? searchState : {};
    const open = Boolean(state.open);
    const typedQuery = typeof state.query === "string" ? state.query : "";
    const confirmedQuery = (typeof state.confirmedQuery === "string" && state.confirmedQuery.length > 0)
      ? state.confirmedQuery
      : null;

    if (!open && confirmedQuery === null) return null;

    const activeQuery = open ? typedQuery : confirmedQuery;
    const error = typeof state.error === "string" ? state.error : null;

    const result = findMatches(lines, activeQuery);
    const matches = (result && result.ok === true && Array.isArray(result.matches)) ? result.matches : [];
    const counter = matchCounter(matches, cursorLine);

    return { query: activeQuery, open, error, matches, counter };
  } catch {
    return null;
  }
}

/**
 * Compute the horizontal pan offset that keeps the full matched term visible
 * on the destination line of a search navigation.
 *
 * Rules:
 * - Term fits at H=0 (span.end <= cols) → return 0. This is required to
 *   preserve the gutter: a short match must never pan the view.
 * - Otherwise the term is centered in the window:
 *   clamp(span.start - Math.floor((cols - (span.end - span.start)) / 2), 0, maxOffset).
 *   When the term is wider than the window this still centers the span — the
 *   centered window slides across the span.
 * - Invalid input (non-object span, non-finite or invalid start/end, cols
 *   <= 0, non-finite cols) → 0. maxOffset is clamped to a finite value >= 0.
 *   Never throws.
 * @param {{start: number, end: number}} span - Match span in visible-character coordinates (UTF-16 code units).
 * @param {number} cols - Terminal width in columns (number).
 * @param {number} maxOffset - Maximum horizontal offset the destination line permits (max(0, lineVisibleWidth - cols)).
 * @returns {number} Horizontal offset to place at H (0 when the term fits at H=0).
 */
export function searchScrollOffset(span, cols, maxOffset) {
  try {
    if (!span || typeof span !== "object") return 0;
    const start = Number(span.start);
    const end = Number(span.end);
    const width = Number(cols);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
    if (!Number.isFinite(width) || width <= 0) return 0;
    const max = Number(maxOffset);
    const clampedMax = Number.isFinite(max) ? Math.max(0, max) : 0;
    if (end <= width) return 0;
    const desired = start - Math.floor((width - (end - start)) / 2); // eslint-disable-line no-magic-numbers
    return Math.min(Math.max(0, desired), clampedMax);
  } catch {
    return 0;
  }
}
