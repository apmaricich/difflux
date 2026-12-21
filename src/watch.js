/**
 * Watch mode for Difflux.
 * Monitors a directory for changes and refreshes the diff view live.
 */

import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, getLatestCommitMessage, getCurrentBranch, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, stagePath, stageAll, listStagedFiles } from "./git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";

// Re-export so existing consumers importing these from watch.js keep working.
export { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";
import { formatDiffBody, formatDiffSummary, formatTreeOutput, formatTreeSummary, sanitizeForTerminal } from "./format.js";
import { renderWatchFrame, setupRawInput, getTerminalDimensions, maxHorizontalOffset, lineVisibleWidth } from "./terminal.js";
import { createCommitDialog } from "./dialog.js";
import { createOpencodePicker, createSendDialog } from "./opencode-dialog.js";
import { openEditor } from "./editor.js";
import { searchArgumentFor, applySearchKey, nextMatchLine, prevMatchLine, searchScrollOffset } from "./search.js";
import { applyModeKey, selectionRange, clampSelection, selectionText } from "./modes.js";
import { copyText } from "./clipboard.js";
import { STATUS_BAR_ROWS } from "./constants.js";
import { buildRowModel, cursorRowFor } from "./wordwrap.js";

/**
 * Move the cursor by delta lines, clamped to [0, lineCount - 1].
 * Returns 0 when lineCount <= 0. The destination is nominal — the caller is
 * responsible for snapping it off blank/skip lines (see findNonBlankIndex), since
 * the cursor must never rest on a blank or skip line.
 * @param {number} cursor - Current cursor line index.
 * @param {number} delta - Line delta (negative = up, positive = down).
 * @param {number} lineCount - Total content lines.
 * @returns {number} New cursor line index.
 */
export function moveCursor(cursor, delta, lineCount) {
  if (lineCount <= 0) return 0;
  return Math.min(Math.max(0, cursor + delta), lineCount - 1);
}

/**
 * Minimal scroll offset that keeps the cursor inside the visible window
 * [offset, offset + visibleRows - 1].
 * @param {number} cursor - Cursor line index.
 * @param {number} offset - Current scroll offset (top-line).
 * @param {number} visibleRows - Visible content rows (rows - STATUS_BAR_ROWS).
 * @returns {number} New scroll offset; the caller clamps it to [0, maxOffset].
 */
export function ensureCursorVisible(cursor, offset, visibleRows) {
  if (cursor < offset) return cursor;
  if (cursor >= offset + visibleRows) return cursor - visibleRows + 1;
  return offset;
}

/**
 * Whether a content line counts as blank: its ANSI escapes and control
 * characters are stripped (via sanitizeForTerminal) and what remains trims to
 * empty. Whitespace-only lines and formatting-only lines both count as blank.
 * @param {string} line - Raw content line.
 * @returns {boolean} True when the line is blank.
 */
export function isBlankLine(line) {
  return sanitizeForTerminal(line ?? "").trim() === "";
}

/**
 * Whether a content line is a skip line: it stays displayed but is treated as
 * non-navigable — blank/formatting-only lines (the same sanitize-then-trim
 * rule as isBlankLine), hunk anchor lines (`@@ -oldStart,oldCount +newStart,newCount @@`)
 * and gap markers (`··· N unchanged lines ···`). Never throws.
 * @param {string} line - Raw content line.
 * @returns {boolean} True when the line is a blank or skip line.
 */
export function isSkipLine(line) {
  try {
    const trimmed = sanitizeForTerminal(line ?? "").trim();
    if (trimmed === "") return true;
    if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(trimmed)) return true;
    if (/^···\s*\d+\s*unchanged lines\s*···$/.test(trimmed)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Index of the nearest navigable line, starting AT `index` (clamped to
 * [0, lines.length - 1]) and moving `direction` steps toward the target
 * (-1 = up/backward, +1 = down/forward). The search scans every line in the
 * direction of travel, skipping blank lines and hunk anchor/gap-marker lines
 * (see isSkipLine), then falls back to the opposite direction starting one
 * step past the start line (index minus the search step) so the region already
 * scanned is not re-checked. Returns the clamped start index when no
 * navigable line exists anywhere. Returns 0 for an empty lines array.
 * Pure function: no state, no I/O.
 * @param {string[]} lines - Content lines.
 * @param {number} index - Starting line index.
 * @param {number} [direction=1] - Step direction: -1 (up/backward) or +1 (down/forward).
 * @returns {number} Index of a navigable (non-blank, non-skip) line.
 */
export function findNonBlankIndex(lines, index, direction = 1) {
  if (!Array.isArray(lines) || lines.length === 0) return 0;

  const start = Math.min(Math.max(0, index), lines.length - 1);
  const step = direction < 0 ? -1 : 1;

  for (let i = start; i >= 0 && i < lines.length; i += step) {
    if (!isSkipLine(lines[i])) return i;
  }

  // Nothing in the search direction: search the opposite direction, starting
  // just outside the region already scanned.
  for (let i = start - step; i >= 0 && i < lines.length; i -= step) {
    if (!isSkipLine(lines[i])) return i;
  }

  return start;
}

/**
 * Resolve the cursor-navigation target for the search n/p keys. Looks up the
 * nearest match line in the given direction ("next" = the match strictly
 * below the cursor, "prev" = strictly above, both wrapping) and snaps it off
 * blank/skip lines (findNonBlankIndex). The target is the raw matched line —
 * the caller needs it for the horizontal pan, which must center the original
 * line's span — while the cursor is the snapped navigable line, snapped in
 * the direction the target moves the cursor (down when the target is below
 * the cursor, up when above, including the wrap-around cases).
 * @param {string[]} lines - Content lines.
 * @param {Array<{lineIndex: number, spans: Array<{start: number, end: number}>}>} matches - Matches from findMatches / searchArgumentFor.
 * @param {number} cursor - Current cursor line index (clamped defensively).
 * @param {"next"|"prev"} direction - "next" (down, n) or "prev" (up, p).
 * @returns {{target: number, cursor: number}|undefined} The raw match line plus the snapped cursor line, or undefined when there is no match.
 */
export function resolveSearchNavTarget(lines, matches, cursor, direction) {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return undefined;
    const cursorClamped = Number.isFinite(Number(cursor)) ? Math.max(0, Math.floor(Number(cursor))) : 0;
    const target = direction === "prev"
      ? prevMatchLine(matches, cursorClamped)
      : nextMatchLine(matches, cursorClamped);
    if (target === undefined) return undefined;
    const snapDirection = target > cursorClamped ? 1 : -1;
    return { target, cursor: findNonBlankIndex(lines, target, snapDirection) };
  } catch {
    return undefined;
  }
}

/**
 * Find content-line indices whose ANSI-stripped, trimmed content starts with
 * "● " (a per-file header line in the diff view).
 * @param {string[]} lines - Content lines.
 * @returns {number[]} Indices of file header lines.
 */
export function findFileHeaderOffsets(lines) {
  const offsets = [];
  for (let i = 0; i < lines.length; i++) {
    if (sanitizeForTerminal(lines[i]).trim().startsWith("● ")) {
      offsets.push(i);
    }
  }
  return offsets;
}

/**
 * Index of the next file header relative to the cursor. Returns the first
 * header index strictly greater than the cursor; the caller places the
 * cursor directly on that header line. The strict comparison skips the
 * header the cursor is already sitting at, so consecutive J presses advance
 * to the following header instead of re-landing on the same one.
 * @param {number[]} headerOffsets - Sorted header indices.
 * @param {number} cursor - Current cursor line index.
 * @returns {number|undefined}
 */
export function nextFileHeaderIndex(headerOffsets, cursor) {
  for (const index of headerOffsets) {
    if (index > cursor) return index;
  }
  return undefined;
}

/**
 * Index of the previous file header relative to the cursor. Returns the
 * last header index strictly less than the cursor; the caller places the
 * cursor directly on that header line. Returns undefined (caller maps it
 * to 0) when there is no such header.
 * @param {number[]} headerOffsets - Sorted header indices.
 * @param {number} cursor - Current cursor line index.
 * @returns {number|undefined}
 */
export function prevFileHeaderIndex(headerOffsets, cursor) {
  let best;
  for (const index of headerOffsets) {
    if (index < cursor) best = index;
  }
  return best;
}

/**
 * Pin a Shift+J/Shift+K jump target to the top of the visible window.
 * Mutates `state` in place (same pattern as normalizeScrollState): sets
 * the cursor to `destination`, sets followBottom when the destination is
 * the last navigable line (not a blank/skip line), and sets scrollOffset so the jumped-to header is
 * the first visible line — the file can then be reviewed below it, not
 * stranded at the bottom edge of the window.
 * normalizeScrollState keeps an in-window offset unchanged via
 * ensureCursorVisible and clamps the offset to [0, maxOffset] afterwards,
 * so the pin survives the render-time re-normalization. Never throws.
 *
 * In wrap mode (`rows` is given) scrollOffset is row-based: it is set to the
 * first physical row of the destination's logical line — not the logical
 * index — so the wrapped content stays aligned under the header. When no
 * row owns the destination (or rows is malformed) the fallback offset is 0.
 * Without `rows` (the non-wrap default) the behavior is unchanged: the
 * offset is set to `destination` itself.
 *
 * Note: when the typewriter cursor is enabled (see runWatch's typewriterCursor
 * parameter), the render-time re-normalization re-centers the cursor in the
 * visible window instead of keeping the pinned offset, so the pin-to-top is
 * overridden — the jumped-to header lands in the middle of the window rather
 * than at the top edge. The function itself is unchanged; only the behavior
 * at render time differs.
 * @param {{cursor: number, followBottom?: boolean, scrollOffset: number}} state - Mutable scroll state to update in place.
 * @param {number} destination - Target line index (the file header line).
 * @param {number} lastNonBlank - Index of the last navigable line (not a blank/skip line).
 * @param {Array<{lineIndex: number}>} [rows] - Row model for the content (wrap mode). When provided, scrollOffset is set to the first row of `destination`; otherwise it is set to `destination`.
 */
export function pinHeaderToTop(state, destination, lastNonBlank, rows) {
  state.cursor = destination;
  state.followBottom = destination === lastNonBlank;
  if (rows !== undefined) {
    const row = cursorRowFor(rows, destination);
    state.scrollOffset = row === -1 ? 0 : row;
    return;
  }
  state.scrollOffset = destination;
}

/**
 * Logical line index owning a row in the wrapped row model. The `rows`
 * array is clamped to the row index range [0, rows.length - 1] and the
 * owning row's lineIndex is returned (0 when the row is unusable or the
 * lineIndex is missing/invalid). Defensive: non-array rows, or an empty
 * rows array, settle at 0. Never throws.
 * @param {Array<{lineIndex: number}>} rows - Rows from buildRowModel.
 * @param {number} rowIndex - Row index (clamped into range).
 * @returns {number} Logical line index owning the row.
 */
export function logicalLineForRow(rows, rowIndex) {
  try {
    if (!Array.isArray(rows) || rows.length === 0) return 0;
    const index = Number(rowIndex);
    if (!Number.isFinite(index)) return 0;
    const clamped = Math.min(Math.max(0, Math.floor(index)), rows.length - 1);
    const row = rows[clamped];
    const lineIndex = row && typeof row === "object" ? row.lineIndex : 0;
    return Number.isInteger(lineIndex) && lineIndex >= 0 ? lineIndex : 0;
  } catch {
    return 0;
  }
}

/** Default tree indent width (characters per connector/prefix). */
const DEFAULT_TREE_INDENT = 3;

/**
 * Parse a diff-view file header line into the file's path.
 * Expected shape: `<BOLD>● [<status> ]<path>(+N, -M)[ (staged)]` — all ANSI
 * escapes and control characters are stripped first, then the line is matched
 * against `/^● (?:[A-Z] )?(.+?) \((\+\d+, -\d+)\)(?: \(staged\))?$/`. On
 * match the returned path has any leading `./` stripped; otherwise undefined
 * is returned. A trailing dim " (staged)" suffix (from a collapsed staged
 * line) is accepted but ignored.
 * The lazy path group is anchored at end-of-line, so paths containing " ("
 * still parse correctly.
 * Never throws.
 * @param {string} line - Raw content line.
 * @returns {string|undefined} Repo-relative path, or undefined when the line is not a file header.
 */
export function parseDiffHeaderPath(line) {
  try {
    const trimmed = sanitizeForTerminal(line ?? "").trim();
    const match = trimmed.match(/^● (?:[A-Z] )?(.+?) \((\+\d+, -\d+)\)(?: \(staged\))?$/);
    if (!match) return undefined;
    let path = match[1];
    if (path.startsWith("./")) path = path.slice("./".length);
    return path;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the file under the cursor in the diff view: the last file-header
 * line at-or-above the cursor. Returns undefined when there is no usable
 * header (never throws).
 * @param {string[]} lines - Content lines.
 * @param {number} cursor - Cursor line index.
 * @returns {string|undefined} Repo-relative path of the file, or undefined.
 */
export function resolveDiffViewFilePath(lines, cursor) {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return undefined;
    const headerOffsets = findFileHeaderOffsets(lines);
    let best;
    for (const index of headerOffsets) {
      if (index <= cursor) best = index;
    }
    if (best === undefined) return undefined;
    return parseDiffHeaderPath(lines[best]);
  } catch {
    return undefined;
  }
}

/**
 * Resolve the file under the cursor in the tree view. Walks the content lines
 * in order, maintaining a stack of directory names by depth; blank lines are
 * skipped, and "Modified:"/"Untracked:"/"Staged:"/"." lines reset the stack
 * (section headers and the root line both start a new tree). Collapsed staged
 * lines ("● <marker> ./<path> (+N, -M) (staged)", collapsed from the staged
 * section) are parsed via parseDiffHeaderPath — on a successful parse and
 * when the line is at the cursor they return { path, isNew: false }; other
 * staged lines are skipped. For any other line the prefix (everything up to
 * the first "├" or "└") gives the depth as
 * `Math.floor(prefixLen / (indent + 1))`. Directory lines (remainder ends
 * with "/") push their name onto the stack; file lines strip a trailing
 * " (New)" or " (+N, -M)" suffix and build the path from the stack plus the
 * remainder. The cursor line is inspected and, when it is a file line,
 * returns { path, isNew }; anything else returns undefined.
 * Never throws.
 * @param {string[]} lines - Content lines.
 * @param {number} cursor - Cursor line index.
 * @param {number} [indent=3] - Tree connector/indent width (characters).
 * @returns {{path: string, isNew: boolean}|undefined}
 */
export function treeFilePathAt(lines, cursor, indent = DEFAULT_TREE_INDENT) {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return undefined;
    const cursorIndex = Math.min(Math.max(0, cursor ?? 0), lines.length - 1);
    const stack = []; // directory names by depth, 0-based
    for (let i = 0; i < lines.length; i++) {
      const line = sanitizeForTerminal(lines[i] ?? "");
      const trimmed = line.trim();
      // Blank lines are skipped.
      if (trimmed === "") continue;
      // Section headers and the root line start a fresh tree.
      if (trimmed === "Modified:" || trimmed === "Untracked:" || trimmed === "Staged:" || trimmed === ".") {
        stack.length = 0;
        if (i === cursorIndex) return undefined;
        continue;
      }
      // Collapsed staged line ("● ./<path> (+N, -M) (staged)"): parse the
      // path, skip non-cursor lines, and return { path, isNew: false } when
      // the cursor rests on it.
      if (trimmed.startsWith("● ")) {
        const stagedPath = parseDiffHeaderPath(line);
        if (stagedPath !== undefined && i === cursorIndex) {
          return { path: stagedPath, isNew: false };
        }
        continue;
      }
      const glyphA = line.indexOf("├");
      const glyphB = line.indexOf("└");
      const glyphIndex = glyphA === -1 ? glyphB : glyphB === -1 ? glyphA : Math.min(glyphA, glyphB);
      // No connector glyph — not a tree line.
      if (glyphIndex === -1) {
        if (i === cursorIndex) return undefined;
        continue;
      }
      const prefixLen = glyphIndex;
      const depth = Math.floor(prefixLen / (indent + 1));
      const stripped = line.slice(glyphIndex).replace(/^[├└][─ ]*/, "");
      if (stripped.endsWith("/")) {
        // Directory line: push the name onto the stack, not a file.
        stack[depth] = stripped.slice(0, -1);
        if (i === cursorIndex) return undefined;
        continue;
      }
      const newSuffix = stripped.match(/ \(New\)$/);
      const countSuffix = stripped.match(/ \(\+\d+, -\d+\)$/);
      let isNew = false;
      let name;
      if (newSuffix) {
        isNew = true;
        name = stripped.slice(0, newSuffix.index);
      } else if (countSuffix) {
        name = stripped.slice(0, countSuffix.index);
      } else {
        name = stripped;
      }
      if (i === cursorIndex) {
        stack.length = depth;
        const parts = [...stack.slice(0, depth), name];
        return { path: parts.join("/"), isNew };
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}


/**
 * Parse one gutter-side token as a line number. A run of digits yields the
 * integer; a run of em dashes (U+2014) marks a missing side and yields null;
 * anything else (mixed digits and em dashes, or other characters) yields
 * undefined, meaning the line is not a usable gutter line.
 * Never throws.
 * @param {string} token - Raw gutter-side token (digits, em dashes, or mixed).
 * @returns {number|null|undefined} Line number, null for a missing side, undefined when unparseable.
 */
function gutterToken(token) {
  if (typeof token !== "string") return undefined;
  if (/^[0-9]+$/.test(token)) return Number(token);
  if (/^\u2014+$/.test(token)) return null;
  return undefined;
}

/**
 * Parse a gutter line of the form `<old> │ <new>  <content>` into the
 * old/new side line numbers. U+2014 (em dash) marks a missing side. Both
 * sides are padStart-padded, so a missing side renders as spaces followed by
 * the em dash. An old- or new-side token that mixes digits and em dashes (or
 * is anything else) makes the line not a gutter line. Never throws.
 * @param {string} line - Raw content line (ideally already sanitized).
 * @returns {{old: number|null, new: number|null}|undefined} Parsed gutter numbers, or undefined when the line is not a gutter line.
 */
function parseGutterLine(line) {
  try {
    const match = line.match(/^\s*([0-9\u2014]+)\s*\u2502\s*([0-9\u2014]+)\s{2}/);
    if (!match) return undefined;
    const [, oldToken, newToken] = match;
    const oldSide = gutterToken(oldToken);
    const newSide = gutterToken(newToken);
    if (oldSide === undefined || newSide === undefined) return undefined;
    return { old: oldSide, new: newSide };
  } catch {
    return undefined;
  }
}

/**
 * Find the new-side start number of the nearest hunk anchor line above the
 * cursor (inclusive): a line whose sanitized, trimmed content matches
 * `@@ -<old>(,<count>)? +<new>(,<count>)? @@`. The search stops at the first
 * file header line (`● ...`) at-or-above the cursor, so unrelated anchors in
 * earlier files are never picked up. Returns undefined when no anchor is
 * found before the header (or the file boundary). Never throws.
 * @param {string[]} lines - Content lines.
 * @param {number} cursor - Cursor line index.
 * @returns {number|undefined} New-side start number of the anchor, or undefined.
 */
function hunkAnchorNewStart(lines, cursor) {
  try {
    for (let i = cursor; i >= 0; i--) {
      const line = sanitizeForTerminal(lines[i] ?? "").trim();
      if (line === "") continue;
      if (line.startsWith("\u25cf ")) return undefined;
      const match = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (match) return Number(match[1]);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve the file (and optional hunk line number) under the cursor for
 * opening in an editor. Pure function: no state, no I/O, never throws.
 *
 * Diff view (default): a file-header line — including a collapsed staged
 * line, which is also a header (parsed via parseDiffHeaderPath) — yields
 * { path } with no line number. Otherwise the gutter line is parsed as
 * `<old> │ <new>  <content>`:
 * - a numeric new-side number → { path, line: newNumber };
 * - a numeric old-side number with a missing new side (the deletion-only
 *   shape in stacked mode) → the new-side start of the nearest @@ anchor at-or-above the cursor; when no anchor is found before the file header, the target falls back to the file-only target;
 * - anything else (metadata lines like "\ No newline at end of file", gap lines like "··· N unchanged lines ···", bare @@ anchor lines, or other non-header text) → { path } file-only via the header at-or-above the cursor.
 * The file path always comes from the header at-or-above the cursor; a header line parses itself. When no header is resolvable at-or-above the cursor, the result is undefined.
 *
 * Tree view (isTree): resolves via treeFilePathAt — file lines and collapsed staged lines yield { path }; directory, section and root lines yield undefined (tree lines carry no file line number, so no line is ever added).
 *
 * Returns undefined for empty/undefined lines, non-integer or out-of-range cursors, blank cursor lines, and unresolvable targets. Input lines are never mutated.
 * @param {string[]} lines - Raw content lines exactly as the view renders them (may contain ANSI escapes).
 * @param {number} cursor - 0-based cursor line index.
 * @param {{isTree?: boolean, indent?: number}} [options] - isTree selects tree-mode resolution; indent is the tree connector width (default: 3).
 * @returns {{path: string, line?: number}|undefined} Resolved target, or undefined.
 */
export function resolveEditorTarget(lines, cursor, { isTree = false, indent = DEFAULT_TREE_INDENT } = {}) {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return undefined;
    if (!Number.isInteger(cursor)) return undefined;
    if (cursor < 0 || cursor >= lines.length) return undefined;
    const clamped = Math.min(Math.max(0, cursor), lines.length - 1);
    const sanitized = sanitizeForTerminal(lines[clamped] ?? "");
    if (sanitized.trim() === "") return undefined;

    if (isTree) {
      const result = treeFilePathAt(lines, clamped, indent);
      if (!result || typeof result.path !== "string" || result.path === "") return undefined;
      return { path: result.path };
    }

    // File-name selection case: a header line parses itself — parse the header first so a
    // collapsed staged line never reaches the gutter path.
    const headerPath = parseDiffHeaderPath(sanitized);
    if (headerPath) return { path: headerPath };

    const gutter = parseGutterLine(sanitized);
    if (gutter) {
      const filePath = resolveDiffViewFilePath(lines, clamped);
      if (filePath === undefined) return undefined;
      if (gutter.new !== null) return { path: filePath, line: gutter.new };
      if (gutter.old !== null) {
        const anchor = hunkAnchorNewStart(lines, clamped);
        if (anchor !== undefined) return { path: filePath, line: anchor };
        return { path: filePath };
      }
      // Both sides missing: not a usable gutter line — file-only fallback.
      return { path: filePath };
    }

    const filePath = resolveDiffViewFilePath(lines, clamped);
    if (filePath === undefined) return undefined;
    return { path: filePath };
  } catch {
    return undefined;
  }
}


/**
 * Recompute the scroll state for the given content and terminal dimensions.
 * Stores the new line count and maxScrollOffset on the passed-in state.
 *
 * The cursor-based model: when the state is following the bottom
 * (followBottom), the cursor is pinned to the last line so it follows newly
 * appended content across refreshes; otherwise the cursor is clamped into
 * [0, lineCount - 1]. The cursor is then snapped off any blank/skip line
 * (findNonBlankIndex), so a refreshed/shrunken content never strands it on
 * one — the followBottom pin therefore lands the cursor on the last
 * navigable line, not the last raw line. The scroll offset is then derived
 * from the snapped cursor, clamped to [0, maxOffset].
 *
 * In the default (non-typewriter) mode the offset rule is edge-only:
 * ensureCursorVisible keeps the offset unchanged while the cursor is inside
 * the visible window and only moves it when the cursor reaches the top or
 * bottom edge. With typewriterCursor enabled the rule follows the cursor
 * instead: the offset is `cursor - middleRow`, clamped to [0, maxOffset],
 * where middleRow = Math.max(0, Math.floor(visibleRows / 2)) — the cursor
 * stays anchored near the middle of the visible window most of the time,
 * and only moves within the window toward the top/bottom edge when scrolling
 * is not possible (at the content's top/bottom). This follows the cursor
 * rather than the edge-only rule because a full-width reverse-video cursor
 * reads best when it sits near the middle of the view, and keeps it equally
 * easy to jump back to the top edge with g/G or Shift+J/Shift+K.
 *
 * Horizontal pan (if present) is clamped to the widest line in the visible
 * window and stored as maxHOffset.
 * @param {{scrollOffset: number, maxScrollOffset: number, cursor: number, followBottom: boolean, lineCount: number, cursorRow?: number, rowCount?: number, hScrollOffset?: number, maxHOffset?: number}} state - Mutable scroll state to update in place. Row-based scrolling (wrap mode) additionally stores state.rowCount and state.cursorRow.
 * @param {string} content - Content to size the scroll range against.
 * @param {{rows: number, cols: number}} [dims] - Terminal dimensions (defaults to current terminal).
 * @param {{typewriterCursor?: boolean, wrap?: boolean}} [options] - Optional flags; typewriterCursor re-centers the cursor in the visible window instead of edge-only scrolling (default: false), and wrap switches to the row-based model (physical rows instead of logical lines, scroll offset and pan in row/column units).
 */
export function normalizeScrollState(state, content, dims = getTerminalDimensions(), options = {}) {
  const { typewriterCursor = false, wrap = false } = options;
  const lines = content.split("\n");
  const lineCount = lines.length;
  const visibleRows = dims.rows - STATUS_BAR_ROWS;

  if (state.followBottom === true) {
    state.cursor = lineCount - 1;
  } else {
    state.cursor = Math.min(Math.max(0, state.cursor ?? 0), Math.max(0, lineCount - 1));
  }

  // Snap the cursor off any blank/skip line so refreshed/shrunken content
  // never strands it on one. The followBottom pin above lands on the last
  // line, and this snap pulls it back onto the last navigable line.
  state.cursor = findNonBlankIndex(lines, state.cursor, 1);

  if (wrap) {
    // Wrap-aware model: the scroll offset is row-based and the cursor stays a
    // logical line index (state.rowCount and state.cursorRow carry the row
    // model for the cursor keys and the renderer).
    const rows = buildRowModel(lines, dims.cols);
    state.lineCount = lineCount;
    state.rowCount = rows.length;
    const cursorRow = cursorRowFor(rows, state.cursor);
    state.cursorRow = cursorRow === -1 ? 0 : cursorRow;

    const maxRowOffset = Math.max(0, rows.length - visibleRows);
    state.maxScrollOffset = maxRowOffset;

    if (typewriterCursor) {
      const middleRow = Math.max(0, Math.floor(visibleRows / 2)); // eslint-disable-line no-magic-numbers
      state.scrollOffset = Math.min(Math.max(0, state.cursorRow - middleRow), maxRowOffset);
    } else {
      state.scrollOffset = ensureCursorVisible(state.cursorRow, state.scrollOffset ?? 0, visibleRows);
      state.scrollOffset = Math.min(Math.max(0, state.scrollOffset), maxRowOffset);
    }

    // Horizontal pan is meaningless in wrap mode — the pan keys are inert.
    state.maxHOffset = 0;
    state.hScrollOffset = 0;
    return;
  }

  const maxOffset = Math.max(0, lineCount - visibleRows);
  state.lineCount = lineCount;

  if (typewriterCursor) {
    const middleRow = Math.max(0, Math.floor(visibleRows / 2)); // eslint-disable-line no-magic-numbers
    state.scrollOffset = Math.min(Math.max(0, state.cursor - middleRow), maxOffset);
  } else {
    state.scrollOffset = ensureCursorVisible(state.cursor, state.scrollOffset ?? 0, visibleRows);
    state.scrollOffset = Math.min(Math.max(0, state.scrollOffset), maxOffset);
  }

  state.maxScrollOffset = maxOffset;

  // Clamp horizontal pan to the widest line in the visible window: short
  // regions stay fully visible, and each row of the view always shows its line
  const startLine = Math.min(state.scrollOffset, maxOffset);
  const visibleLines = lines.slice(startLine, startLine + visibleRows);
  const maxHOffset = maxHorizontalOffset(visibleLines, dims.cols);
  state.hScrollOffset = Math.min(Math.max(0, state.hScrollOffset ?? 0), maxHOffset);
  state.maxHOffset = maxHOffset;
}

/**
 * Create and manage a watch mode session.
 * @param {string} currentDir - Working directory.
 * @param {string} relativeTarget - Target path to watch.
 * @param {string} command - Command type ("tree" or undefined).
 * @param {number} intervalMs - Polling interval.
 * @param {number} [contextLines] - Number of context lines (default: 0).
 * @param {number} [hScrollStep] - Horizontal pan step in characters (default: 1).
 * @param {number} [treeIndent] - Number of characters inserted after the angle/vertical glyph in the tree connector/prefix
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG" (gutter numbers colored red/green), "gutterBG" (solid red/green background over the whole gutter region), "lineBG" (default - a subtle dark red/green background over the whole line). Ignored when syntaxHighlight is false.
 * @param {boolean} [typewriterCursor=false] - When true, the cursor is anchored to the middle of the visible window and the view scrolls to follow it (scroll offset = cursor - middleRow, clamped); when false (default), the cursor only scrolls the view when it reaches the top/bottom edge.
 * @param {boolean} [wordWrap=false] - When true, watch mode renders lines wrapped to the terminal width instead of the pan-based view: the horizontal H x/y indicator is dropped, the pan keys (h/l/Shift+H/Shift+L and the left/right arrows) are inert, search spans are clipped to wrapped rows, and the scroll offset is row-based. The cursor stays a logical line index. When false (default), the view is unchanged.
 */
export async function runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep = 1, treeIndent = DEFAULT_TREE_INDENT, syntaxHighlight = true, highlight = "lineBG", typewriterCursor = false, wordWrap = false) {
  const folderName = path.basename(currentDir) || ".";
  const customPatterns = readIgnorePatterns(currentDir);
  const ignoreFn = createIgnoreFunction(currentDir, customPatterns);

  const isMacOS = process.platform === "darwin";
  const watchOptions = {
    cwd: currentDir,
    ignoreInitial: true,
    ignored: ignoreFn,
  };

  // Use native OS watchers for better performance
  if (isMacOS) {
    watchOptions.backend = "native";
  }

  const watcher = chokidar.watch(relativeTarget || ".", watchOptions);

  let refreshTimer = null;
  let lastPoll = Date.now();
  let content = null;
  let prevContent = null;
  let prevSummary = "";
  let prevCommitMessage = "";
  let prevBranchName = "";
  let refreshTriggered = false;
  let commitMessage = "";
  let branchName = "";
  let summary = "";

  // Search state: the prompt is open while typing, then confirmed (highlight
  // kept, stale draft discarded) or cleared by Escape. It is intentionally
  // not reset on content refresh — matches recompute from the current content
  // on every render — and not reset on quit.
  let search = { open: false, query: "", confirmedQuery: null, error: null };

  // Mode state: the session is in nav mode (the full watch key surface) by
  // default. Select mode renders and extends a selection (task #182); app
  // mode carries the opencode attach picker and staging (task #183).
  let mode = "nav";
  let selection = null;

  // Attached opencode session (in-memory only — never persisted), seeded once
  // per session by the picker's setAttached hook. Shown in the bottom bar.
  let attachedSession = null;

  // Apply a mode transition. Entering select mode anchors the selection at
  // the current cursor; entering nav/app mode (or setting nav/app) clears
  // the selection. Returns the current selection.
  function setMode(nextMode, anchorCursor) {
    if (nextMode === "select") {
      mode = "select";
      selection = { anchor: anchorCursor, head: anchorCursor };
    } else {
      mode = nextMode;
      selection = null;
    }
    return selection;
  }

  // Return to nav mode: in select/app modes, switch back to nav (which
  // clears the selection) and render; a no-op in nav mode.
  function returnToNav() {
    if (mode === "nav") return;
    setMode("nav", null);
    render();
  }

  // Transient bottom-bar notice shown after a staging action (`a` / `A`) or
  // an editor launch failure. Cleared by the timer below; never cleared by
  // content refreshes.
  let notice = null;
  let noticeTimer = null;

  // While the editor is open the difflux process yields the terminal: render
  // paths and SIGINT are no-ops, and stdin is paused by restoreTerminal. The
  // flag is set synchronously when the editor is launched and cleared in the
  // finally block of the launch helper.
  let editorRunning = false;

  const scrollState = {
    scrollOffset: 0,
    maxScrollOffset: 0,
    hScrollOffset: 0,
    maxHOffset: 0,
    cursor: 0,
    followBottom: false,
    lineCount: 0,
  };

  // Thin wrapper preserving the local name/shape used below.
  function normalizeScroll(content) {
    normalizeScrollState(scrollState, content, getTerminalDimensions(), { typewriterCursor, wrap: wordWrap });
  }

  // Build the search argument for the current content, or null when the search is not active.
  function currentSearchArg(content) {
    const lines = content ? content.split("\n") : [];
    return searchArgumentFor(lines, scrollState.cursor, search);
  }

  // Clamp the selection to the content lines after a refresh and keep its
  // head pinned to the cursor (normalizeScroll may move the cursor — e.g. the
  // followBottom pin or the blank/skip snap — so the head follows it). An
  // invalid or empty selection is cleared. Anchor stays clamped in range.
  function reconcileSelection(content) {
    if (selection === null) return;
    const lineCount = content.split("\n").length;
    selection = clampSelection(selection, lineCount);
    if (selection === null) {
      selection = null;
      return;
    }
    selection.head = scrollState.cursor;
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    // The editor owns the terminal while it is open — nothing may render.
    if (editorRunning) return;
    if (prevContent === null) {
      dialog.overlayRender();
      picker.overlayRender();
      sendDialog.overlayRender();
      return;
    }
    normalizeScroll(prevContent);
    reconcileSelection(prevContent);
    renderWatchFrame(prevContent, scrollState, commitMessage, summary, folderName, branchName, notice, currentSearchArg(prevContent), { wrap: wordWrap, mode, selection: selectionRange(selection), attachedTitle: attachedSession?.title ?? null });
    dialog.overlayRender();
    picker.overlayRender();
    sendDialog.overlayRender();
  }

  // Show a transient bottom-bar notice (~2s), replacing the right-aligned status text.
  function showNotice(text) {
    clearTimeout(noticeTimer);
    notice = text;
    render();
    noticeTimer = setTimeout(() => {
      notice = null;
      render();
    }, 2000); // eslint-disable-line no-magic-numbers
  }

  // Shared staging helpers (used by nav and app modes).

  // Stage the file under the cursor — diff view: the file whose header is
  // nearest at-or-above the cursor; tree view: the file line under the cursor.
  // Shows "No file under cursor" when nothing resolves; on success shows
  // `Staged ./<path>` + schedules a refresh; failures render `Failed: <msg>`.
  async function pickAndStageFile() {
    const lines = prevContent ? prevContent.split("\n") : [];
    const isTree = command === "tree";
    const resolved = isTree
      ? treeFilePathAt(lines, scrollState.cursor, treeIndent)?.path
      : resolveDiffViewFilePath(lines, scrollState.cursor);
    if (!resolved) {
      showNotice("No file under cursor");
      return false;
    }
    try {
      await stagePath(currentDir, resolved);
      showNotice(`Staged ./${resolved}`);
      scheduleRefresh();
      return true;
    } catch (err) {
      showNotice(`Failed: ${err.message}`);
      return false;
    }
  }

  // Stage all tracked changes + untracked files. Shows "Staged all changes"
  // + schedules a refresh; failures render `Failed: <msg>`.
  async function stageAllTrackedChanges() {
    try {
      await stageAll(currentDir);
      showNotice("Staged all changes");
      scheduleRefresh();
      return true;
    } catch (err) {
      showNotice(`Failed: ${err.message}`);
      return false;
    }
  }

  // Select mode: j/k/arrows/Page Up/Page Down/g/G move the cursor and extend
  // the selection (the cursor stays pinned to the head), "y" copies the
  // selection to the clipboard, and every other key is inert (Shift+J/K is
  // deliberately not implemented here, nor m/s — task #184). Movement mirrors
  // the nav chain exactly — same destinations, same skip-line rules, same
  // followBottom logic — with the Shift+J/K header jump and pan keys dropped.
  async function handleSelectModeKey(key) {
    const lines = prevContent ? prevContent.split("\n") : [];
    if (lines.length === 0) return;

    if (key === "y") {
      const range = selectionRange(selection);
      if (!range || range.end < range.start) {
        showNotice("No selection");
        return;
      }
      const text = selectionText(lines, range);
      if (!text || text.trim() === "") {
        showNotice("No selection");
        return;
      }
      const result = await copyText(text);
      if (result && result.ok === true) {
        const count = range.end - range.start + 1;
        showNotice(`Copied ${count} line${count === 1 ? "" : "s"}`);
        returnToNav();
      } else {
        const message = (result && typeof result.error === "string" && result.error) || "unknown error";
        showNotice(`Copy failed: ${message}`);
      }
      return;
    }

    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Shared destination-and-render helper: snap the destination off any
    // blank/skip line, extend the selection to it, mirror the nav
    // followBottom logic, and render.
    const moveTo = (rawDest, direction, followBottomOverride) => {
      const dest = findNonBlankIndex(lines, rawDest, direction);
      scrollState.cursor = dest;
      if (selection) selection.head = dest;
      scrollState.followBottom = followBottomOverride !== undefined ? followBottomOverride : dest === lastNonBlank;
      render();
    };

    if (key === "\x1b[5~") {
      // Page Up: same row-based/plain destination as the nav chain.
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      if (wordWrap) {
        const rows = buildRowModel(lines, dims.cols);
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow - pageRows), rows.length - 1);
          moveTo(logicalLineForRow(rows, destRow), -1);
        }
      } else {
        moveTo(moveCursor(scrollState.cursor, -pageRows, scrollState.lineCount), -1);
      }
      return;
    }

    if (key === "\x1b[6~") {
      // Page Down.
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      if (wordWrap) {
        const rows = buildRowModel(lines, dims.cols);
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow + pageRows), rows.length - 1);
          moveTo(logicalLineForRow(rows, destRow), 1);
        }
      } else {
        moveTo(moveCursor(scrollState.cursor, pageRows, scrollState.lineCount), 1);
      }
      return;
    }

    if (key === "k" || key === "\x1b[A") {
      moveTo(moveCursor(scrollState.cursor, -1, scrollState.lineCount), -1);
      return;
    }

    if (key === "j" || key === "\x1b[B") {
      moveTo(moveCursor(scrollState.cursor, 1, scrollState.lineCount), 1);
      return;
    }

    if (key === "g") {
      moveTo(0, 1);
      return;
    }

    if (key === "G") {
      moveTo(lines.length - 1, -1, true);
      return;
    }
    // Everything else is inert in select mode (Shift+J/K, m/s, pan keys, ...).
  }

  // App mode: "a" stages the file under the cursor and "A" stages all
  // tracked changes + untracked files. Everything else is inert — i/v
  // (mode switch), q (quit), o (the picker) and c (the commit dialog) are
  // handled outside this handler.
  async function handleAppModeKey(key) {
    if (key === "a") {
      const staged = await pickAndStageFile();
      if (staged) returnToNav();
      return;
    }
    if (key === "A") {
      const staged = await stageAllTrackedChanges();
      if (staged) returnToNav();
      return;
    }
  }

  // Open the file under the cursor in the editor. Suspends watch mode: the
  // terminal is restored to cooked mode so the editor can take over the
  // screen, the editor runs in the foreground, then raw mode is re-entered
  // and the view refreshes. Never throws: editor launch failures become a
  // transient notice, and the function always settles.
  async function openEditorInWatch(target) {
    let editorError = null;
    try {
      try {
        // Hand the terminal back so the editor gets a cooked tty.
        restoreTerminal();
      } catch (err) {
        editorError = (err && err.message) || "spawn failed";
      }
      if (editorError === null) {
        try {
          await openEditor(currentDir, target);
        } catch (err) {
          editorError = (err && err.message) || "spawn failed";
        }
      }
    } finally {
      // Re-enter raw mode and clear the guard regardless of the outcome.
      restoreTerminal = setupRawInput();
      editorRunning = false;
    }
    // On success there is no notice — silent resume with a refresh + redraw.
    if (editorError !== null) {
      showNotice(`Failed to launch editor: ${editorError}`);
    }
    scheduleRefresh();
    render();
  }

  function scheduleRefresh() {
    if (refreshTriggered) return;
    refreshTriggered = true;

    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      try {
        const now = Date.now();
        // Throttle: wait until at least half the interval has elapsed
        // eslint-disable-next-line no-magic-numbers
        if (now - lastPoll < intervalMs / 2) {
          // Throttle: wait until interval has elapsed
          await new Promise((r) =>
            setTimeout(r, intervalMs - (now - lastPoll)),
          );
        }
        lastPoll = Date.now();

        // Fetch latest commit message and branch name on each refresh
        commitMessage = await getLatestCommitMessage(currentDir);
        branchName = await getCurrentBranch(currentDir);
        summary = "";

        if (command === "tree") {
          const [output, untracked, stagedSet] = await Promise.all([
            runGit(buildNumstatArgs(relativeTarget), currentDir),
            listUntrackedFiles(relativeTarget, currentDir),
            listStagedFiles(relativeTarget, currentDir),
          ]);
          const changedFiles = parseNumstatOutput(output);
          content = formatTreeOutput(changedFiles, untracked, treeIndent, stagedSet);
          summary = formatTreeSummary(changedFiles, untracked);
        } else {
          const [output, statusMap, stagedSet] = await Promise.all([
            runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
            listFileStatus(relativeTarget, currentDir),
            listStagedFiles(relativeTarget, currentDir),
          ]);
          const ignoreFn = createIgnoreFunction(currentDir, readIgnorePatterns(currentDir));
          const untracked = await buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn);
          for (const f of untracked.files) statusMap.set(f.path, "A");
          content = formatDiffBody(output, statusMap, untracked, stagedSet, syntaxHighlight, highlight);
          summary = formatDiffSummary(output, untracked);
        }

        // Detect changes
        if (content !== prevContent || summary !== prevSummary || commitMessage !== prevCommitMessage || branchName !== prevBranchName) {
          // The editor owns the terminal while it is open — skip the redraw;
          // the after-editor refresh picks up the change.
          if (editorRunning) return;
          normalizeScroll(content);
          reconcileSelection(content);
          renderWatchFrame(content, scrollState, commitMessage, summary, folderName, branchName, notice, currentSearchArg(content), { wrap: wordWrap, mode, selection: selectionRange(selection), attachedTitle: attachedSession?.title ?? null });
          dialog.overlayRender();
          picker.overlayRender();
          sendDialog.overlayRender();
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
          prevBranchName = branchName;
        }

        // Keep the dialog's staged hint fresh while the dialog is open.
        dialog.refreshStagedHint();
      } catch {
        // Ignore transient errors during watch
      } finally {
        refreshTriggered = false;
      }
    }, 0);
  }

  // The commit dialog owns its state and rendering; the caller's full
  // render (frame + overlay) is passed in — the factory never calls
  // renderCommitDialog directly for full-screen redraws.
  const dialog = createCommitDialog({
    currentDir,
    render: () => render(),
    scheduleRefresh: () => scheduleRefresh(),
    onSuccess: () => returnToNav(),
  });

  // The opencode session picker owns the "o" key in app mode and re-fetches
  // on every open. It is disabled (isEnabled false) outside app mode, where
  // "o" is inert.
  const picker = createOpencodePicker({
    currentDir,
    render: () => render(),
    isEnabled: () => mode === "app",
    getAttached: () => attachedSession,
    setAttached: (session) => { attachedSession = session; },
    showNotice,
    onSuccess: () => returnToNav(),
  });

  // The send dialog owns the "m" key (text flow in nav mode — opens without
  // a selection; steer flow in select mode — reads and copies the selection
  // first, same as the "y" flow). The "s" key is retired. It never opens
  // while the commit dialog or the picker is open. Inert in app mode.
  function selectionTextForSend() {
    const range = selectionRange(selection);
    if (!range || range.end < range.start) return null;
    const lines = prevContent ? prevContent.split("\n") : [];
    const text = selectionText(lines, range);
    if (!text || text.trim() === "") return null;
    return { text, lineCount: range.end - range.start + 1 };
  }
  const sendDialog = createSendDialog({
    currentDir,
    render: () => render(),
    isEnabled: () => mode !== "app" && !dialog.state?.open && !picker.state?.open,
    isSelectMode: () => mode === "select" && !dialog.state?.open && !picker.state?.open,
    getAttached: () => attachedSession,
    getSelectionText: () => selectionTextForSend(),
    showNotice,
    onSuccess: () => returnToNav(),
  });

  watcher.on("change", scheduleRefresh);
  watcher.on("add", scheduleRefresh);
  watcher.on("unlink", scheduleRefresh);

  // Initial render
  scheduleRefresh();

  // Polling loop for index-only changes
  const pollTimer = setInterval(scheduleRefresh, intervalMs);

  // Keyboard handling. Reassignable: each editor invocation re-creates this
  // closure via setupRawInput() after the editor exits, so every quit /
  // SIGINT path always calls the current cleanup.
  let restoreTerminal = setupRawInput();

  process.stdin.on("data", async (data) => {
    // While the editor is open nothing is processed — the editor owns the
    // terminal, and a queued event must never reach the quit/commit/staging
    // handlers even if the pause misses it.
    if (editorRunning) return;
    const key = data.toString();

    // Search: while the prompt is open it owns every key — route before the
    // commit-dialog and normal key handlers so typing never opens the
    // dialog, stages, opens the editor, quits, or moves the cursor. Closed,
    // "/" opens the prompt, Escape variants clear the search, and n/p
    // navigate between matches.
    if (search.open) {
      const { searchState } = applySearchKey(search, key);
      search = searchState;
      render();
      return;
    }

    // Send dialog owns all keys while it is open — route before the commit
    // dialog and the picker so a key typed while it is open is never
    // swallowed by them (the commit dialog would otherwise open on "c" and
    // eat the key the user meant for the send dialog).
    if (await sendDialog.handleKey(key)) return;

    // Commit dialog owns all keys while open — route before the normal
    // key handlers so scroll keys are never swallowed or misinterpreted.
    if (await dialog.handleKey(key)) return;

    // Opencode session picker owns all keys while it is open — route before
    // the search/quit/mode-switch/per-mode routing so no key is swallowed.
    if (await picker.handleKey(key)) return;

    // Search (closed): "/" opens the prompt (inert in app mode) and Escape
    // variants clear the search (and render so the highlight drops
    // immediately). Everything else falls through to the normal handlers
    // unchanged.
    if (mode !== "app" && key === "/") {
      const { searchState } = applySearchKey(search, key);
      search = searchState;
      render();
      return;
    }

    // Escape variants clear the search — nav mode only. In select/app modes
    // the mode switch below owns the Escape key.
    if (mode === "nav" && (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u")) {
      const { searchState, action: searchAction } = applySearchKey(search, key);
      if (searchAction === "cancel") {
        search = searchState;
        render();
        return;
      }
      // Not a cancel (search not active) — fall through to the normal handlers.
    }

    // q/Q: quit — mode-independent. Same behavior as the nav chain had:
    // restore the terminal, destroy stdin, close the watcher, clear timers.
    // Runs after the prompt/dialog routing above and before the mode switch.
    if (key === "q" || key === "Q") {
      // Never leave the terminal with the cursor hidden (idempotent).
      process.stdout.write("\x1b[?25h");
      restoreTerminal();
      process.stdin.destroy();
      watcher.close();
      clearInterval(pollTimer);
      clearTimeout(refreshTimer);
      process.exit(0);
    }

    // Mode switch: v enters/exits select, i enters/exits app, Escape exits
    // select/app back to nav. Everything else falls through unchanged.
    const modeResult = applyModeKey(mode, key);
    if (modeResult.action !== "none") {
      if (modeResult.action === "enter-select") {
        setMode("select", scrollState.cursor);
      } else {
        setMode(modeResult.mode, null);
      }
      render();
      return;
    }

    // Per-mode dispatch: select mode runs its own key handler (movement +
    // copy); app mode runs the staging handlers; nav mode runs the full
    // key chain below.
    if (mode === "select") {
      await handleSelectModeKey(key);
      return;
    }
    if (mode === "app") {
      await handleAppModeKey(key);
      return;
    }
    if (mode !== "nav") return;

    if (key === "n" || key === "p") {
      const lines = prevContent ? prevContent.split("\n") : [];
      if (lines.length === 0) return;

      // No confirmed search: the key is inert — fall through silently (no
      // other n/p handler exists).
      if ((search.confirmedQuery ?? "") === "") return;

      const active = searchArgumentFor(lines, scrollState.cursor, search);
      if (active === null) return;
      if (active.matches.length > 0) {
        const nav = resolveSearchNavTarget(lines, active.matches, scrollState.cursor, key === "n" ? "next" : "prev");
        if (nav) {
          const target = nav.target;
          const targetMatch = active.matches.find((m) => m.lineIndex === target);
          const targetSpan = targetMatch && Array.isArray(targetMatch.spans) ? targetMatch.spans[0] : null;
          scrollState.cursor = nav.cursor;
          scrollState.followBottom = scrollState.cursor === findNonBlankIndex(lines, lines.length - 1, -1);
          // Pan horizontally so the full matched term on the destination line
          // is visible (preferably centered); keep H=0 when the term fits there.
          // In wrap mode the wrapped match is visible without panning, so the
          // horizontal-pan block is skipped entirely. The pan centers the
          // ORIGINAL matched line's term, not the snapped cursor line's.
          if (!wordWrap && targetSpan) {
            const dims = getTerminalDimensions();
            const line = lines[target] ?? "";
            const maxOffset = Math.max(0, lineVisibleWidth(line) - dims.cols);
            scrollState.hScrollOffset = searchScrollOffset(targetSpan, dims.cols, maxOffset);
          }
        }
        render();
        return;
      }
      // Search is active but there is nothing to navigate: re-render and stop.
      render();
      return;
    }

    // a: stage the file under the cursor (diff view: last file header at-or-above
    // the cursor; tree view: the file line under the cursor).
    if (key === "a") {
      await pickAndStageFile();
      return;
    }

    // A: stage all tracked changes + untracked files.
    if (key === "A") {
      await stageAllTrackedChanges();
      return;
    }

    // e: open the file under the cursor in the editor. editorRunning is set
    // synchronously (before any await) so this branch can never re-enter.
    if (key === "e") {
      if (editorRunning) return;
      editorRunning = true;
      const lines = prevContent ? prevContent.split("\n") : [];
      const target = resolveEditorTarget(lines, scrollState.cursor, { isTree: command === "tree", indent: treeIndent });
      if (!target) {
        editorRunning = false;
        showNotice("No file under cursor");
        return;
      }
      await openEditorInWatch(target);
      return;
    }

    // No content yet (before the first render lands): skip the cursor keys.
    const lines = prevContent ? prevContent.split("\n") : [];
    if (lines.length === 0) return;

    // Shared last navigable line for the cursor keys below.
    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Page Up: move the cursor one full page up, skipping blank/skip lines
    if (key === "\x1b[5~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      if (wordWrap) {
        // Row-based page: a page is `pageRows` physical rows, and the cursor
        // lands on the logical line owning the destination row.
        const rows = buildRowModel(lines, dims.cols);
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow - pageRows), rows.length - 1);
          const dest = logicalLineForRow(rows, destRow);
          scrollState.cursor = findNonBlankIndex(lines, dest, -1);
          scrollState.followBottom = scrollState.cursor === lastNonBlank;
          render();
        }
      } else {
        const dest = moveCursor(scrollState.cursor, -pageRows, scrollState.lineCount);
        scrollState.cursor = findNonBlankIndex(lines, dest, -1);
        scrollState.followBottom = scrollState.cursor === lastNonBlank;
        render();
      }
    }

    // Page Down: move the cursor one full page down, skipping blank/skip lines
    if (key === "\x1b[6~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      if (wordWrap) {
        // Row-based page (see Page Up).
        const rows = buildRowModel(lines, dims.cols);
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow + pageRows), rows.length - 1);
          const dest = logicalLineForRow(rows, destRow);
          scrollState.cursor = findNonBlankIndex(lines, dest, 1);
          scrollState.followBottom = scrollState.cursor === lastNonBlank;
          render();
        }
      } else {
        const dest = moveCursor(scrollState.cursor, pageRows, scrollState.lineCount);
        scrollState.cursor = findNonBlankIndex(lines, dest, 1);
        scrollState.followBottom = scrollState.cursor === lastNonBlank;
        render();
      }
    }

    // Up arrow / k: move the cursor one line up, skipping blank/skip lines
    if (key === "k" || key === "\x1b[A") {
      const dest = moveCursor(scrollState.cursor, -1, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, -1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Down arrow / j: move the cursor one line down, skipping blank/skip lines
    if (key === "j" || key === "\x1b[B") {
      const dest = moveCursor(scrollState.cursor, 1, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Shift+J: move the cursor to the next file header (diff view)
    if (key === "J" || key === "\x1b[74;2u") {
      const headers = findFileHeaderOffsets(lines);
      const next = nextFileHeaderIndex(headers, scrollState.cursor);
      if (next !== undefined) {
        if (wordWrap) {
          const rows = buildRowModel(lines, getTerminalDimensions().cols);
          pinHeaderToTop(scrollState, next, lastNonBlank, rows);
        } else {
          pinHeaderToTop(scrollState, next, lastNonBlank);
        }
        render();
      }
    }

    // Shift+K: move the cursor to the previous file header (diff view)
    if (key === "K" || key === "\x1b[75;2u") {
      const headers = findFileHeaderOffsets(lines);
      const prev = prevFileHeaderIndex(headers, scrollState.cursor);
      const dest = prev ?? 0;
      if (wordWrap) {
        const rows = buildRowModel(lines, getTerminalDimensions().cols);
        pinHeaderToTop(scrollState, dest, lastNonBlank, rows);
      } else {
        pinHeaderToTop(scrollState, dest, lastNonBlank);
      }
      render();
    }

    // g: jump the cursor to the first navigable line
    if (key === "g") {
      scrollState.cursor = findNonBlankIndex(lines, 0, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // G: jump the cursor to the last navigable line
    if (key === "G") {
      scrollState.cursor = findNonBlankIndex(lines, lines.length - 1, -1);
      scrollState.followBottom = true;
      render();
    }

    // Left arrow / h: show earlier columns (pan toward the far left)
    // In wrap mode the pan is inert — the rows are already wrapped to the width.
    if (!wordWrap && (key === "\x1b[D" || key === "h")) {
      scrollState.hScrollOffset = Math.max(0, scrollState.hScrollOffset - hScrollStep);
      render();
    }

    // Right arrow / l: show later columns (pan toward the far right)
    if (!wordWrap && (key === "\x1b[C" || key === "l")) {
      scrollState.hScrollOffset = Math.min(
        scrollState.hScrollOffset + hScrollStep,
        scrollState.maxHOffset,
      );
      render();
    }

    // Shift+H: jump to the far left of the content (horizontal offset 0)
    if (!wordWrap && (key === "H" || key === "\x1b[72;2u")) {
      scrollState.hScrollOffset = 0;
      render();
    }

    // Shift+L: jump to the far right of the content (max horizontal offset)
    if (!wordWrap && (key === "L" || key === "\x1b[76;2u")) {
      scrollState.hScrollOffset = scrollState.maxHOffset;
      render();
    }
  });

  process.on("SIGINT", () => {
    // The editor owns the signal while it is open (e.g. Ctrl+C aborts the
    // edit) — difflux must not kill itself out from under the editor.
    if (editorRunning) return;
    restoreTerminal();
    watcher.close();
    clearInterval(pollTimer);
    clearTimeout(refreshTimer);
    process.exit(0);
  });

  // Terminal resize: re-render at new dimensions
  process.on("SIGWINCH", () => {
    render();
  });
}
