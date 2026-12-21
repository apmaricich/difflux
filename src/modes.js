/**
 * Pure mode state machine for the interactive watch/ui sessions.
 *
 * Three modes are defined:
 * - nav (default): the full watch key surface. The bottom bar prepends a
 *   `[NAV]` mode tag.
 * - select: v enters it; j/k/arrows/PageUp/PageDown/g/G extend the
 *   selection, y copies it to the clipboard (task #182). The bottom bar
 *   prepends a `[SEL]` mode tag.
 * - app: the app-mode placeholder (i enters it; task #183 fills in the
 *   actions — nothing does anything yet).
 *
 * All functions are defensive and never throw. No I/O, no ANSI, no terminal
 * access lives here — the sessions own the terminal and rendering.
 */

import { sanitizeForTerminal } from "./format.js";

export const MODES = { NAV: "nav", SELECT: "select", APP: "app" };

/**
 * Coerce a raw value to a finite integer line index, or null when the value
 * is not a usable number.
 * @param {unknown} value - Raw value (usually a line index).
 * @returns {number|null} Finite, floored integer, or null.
 */
function toLineIndex(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.floor(n);
}

/**
 * Map a raw key against the current mode and return the next mode plus a
 * semantic action. No I/O, timers, or git calls happen here.
 *
 * Rules:
 * - "v": nav/app -> select ("enter-select"); select -> nav ("exit-to-nav").
 * - "i": nav/select -> app ("enter-app"); app -> nav ("exit-to-nav").
 * - "\x1b" (Esc): nav -> "none" (falls through to the existing clear-search
 *   behavior); select/app -> nav ("exit-to-nav").
 * - Anything else: the mode is unchanged and the action is "none".
 *
 * The caller treats "enter-select" and "exit-to-nav" with the same
 * selection-clearing path (selection = null except on enter-select, which
 * the caller sets from the cursor).
 * Never throws.
 * @param {string} mode - Current mode ("nav" | "select" | "app").
 * @param {string} key - Raw key string.
 * @returns {{mode: string, action: "none"|"enter-select"|"exit-to-nav"|"enter-app"}}
 */
export function applyModeKey(mode, key) {
  try {
    const current = typeof mode === "string" ? mode : MODES.NAV;
    if (typeof key !== "string") {
      return { mode: current, action: "none" };
    }

    if (key === "v") {
      if (current === MODES.SELECT) {
        return { mode: MODES.NAV, action: "exit-to-nav" };
      }
      return { mode: MODES.SELECT, action: "enter-select" };
    }

    if (key === "i") {
      if (current === MODES.APP) {
        return { mode: MODES.NAV, action: "exit-to-nav" };
      }
      return { mode: MODES.APP, action: "enter-app" };
    }

    if (key === "\x1b") {
      if (current === MODES.NAV) {
        return { mode: MODES.NAV, action: "none" };
      }
      return { mode: MODES.NAV, action: "exit-to-nav" };
    }

    return { mode: current, action: "none" };
  } catch {
    return { mode: MODES.NAV, action: "none" };
  }
}

/**
 * Normalize a selection into a sorted inclusive { start, end } range.
 * Returns null when the selection is missing or invalid.
 * Never throws.
 * @param {{anchor?: number, head?: number}|null|undefined} selection - Raw selection.
 * @returns {{start: number, end: number}|null} Sorted inclusive range, or null.
 */
export function selectionRange(selection) {
  try {
    if (!selection || typeof selection !== "object") return null;
    const anchor = toLineIndex(selection.anchor);
    const head = toLineIndex(selection.head);
    if (anchor === null || head === null) return null;
    return {
      start: Math.min(anchor, head),
      end: Math.max(anchor, head),
    };
  } catch {
    return null;
  }
}

/**
 * Clamp a selection into [0, lineCount - 1]. Returns null when lineCount < 1
 * or the selection is missing/invalid. Clamping keeps both the anchor and
 * the head valid: an out-of-range anchor/head is pinned to the bound rather
 * than dropped.
 * Never throws.
 * @param {{anchor?: number, head?: number}|null|undefined} selection - Raw selection.
 * @param {number} lineCount - Total content lines.
 * @returns {{anchor: number, head: number}|null} Clamped selection, or null.
 */
export function clampSelection(selection, lineCount) {
  try {
    const count = Math.floor(Number(lineCount));
    if (!Number.isFinite(count) || count < 1) return null;
    if (!selection || typeof selection !== "object") return null;
    const anchor = toLineIndex(selection.anchor);
    const head = toLineIndex(selection.head);
    if (anchor === null || head === null) return null;
    const max = count - 1;
    return {
      anchor: Math.min(Math.max(0, anchor), max),
      head: Math.min(Math.max(0, head), max),
    };
  } catch {
    return null;
  }
}

/**
 * Render the selected lines as a single-line-per-line plain-text block,
 * joined with "\n". Each line is sanitized first (ANSI escapes and control
 * characters stripped) and the remaining whitespace-newlines are collapsed
 * to a single space. Returns "" for an empty or invalid range.
 * Never throws.
 * @param {string[]} lines - Content lines (may contain ANSI escapes).
 * @param {{start?: number, end?: number}|null|undefined} range - Inclusive range (as returned by selectionRange).
 * @returns {string} Newline-joined sanitized text, or "" for an empty range.
 */
export function selectionText(lines, range) {
  try {
    if (!Array.isArray(lines)) return "";
    if (!range || typeof range !== "object") return "";
    const start = toLineIndex(range.start);
    const end = toLineIndex(range.end);
    if (start === null || end === null) return "";
    if (start > end) return "";
    const parts = [];
    for (let i = start; i <= end; i++) {
      const raw = lines[i];
      const text = typeof raw === "string" ? raw : "";
      // Strip ANSI escapes and control characters, then collapse the remaining
      // whitespace-newlines to a single space so each line stays single-line.
      const cleaned = sanitizeForTerminal(text).replace(/\s+/g, " ").trim();
      parts.push(cleaned);
    }
    return parts.join("\n");
  } catch {
    return "";
  }
}
