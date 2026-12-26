/**
 * Pure watch/session helper library — extracted from watch.js.
 *
 * Contains the scroll/cursor/selection/target-resolution helpers used by the
 * watch and ui sessions. Everything exported here is a pure function or a
 * named constant; nothing in this module touches the terminal, the filesystem,
 * or the network.
 */

import { sanitizeForTerminal } from "./format.js";
import { getTerminalDimensions, maxHorizontalOffset } from "./terminal.js";
import { buildRowModel, cursorRowFor } from "./wordwrap.js";
import { STATUS_BAR_ROWS } from "./constants.js";
import { nextMatchLine, prevMatchLine } from "./search.js";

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
export const DEFAULT_TREE_INDENT = 3;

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
 * Resolve the file a selection came from: the file whose content the
 * selection's START line (the line the selection began on) falls under.
 * Diff view (isTree falsy): resolveDiffViewFilePath(lines, startIdx) — the
 * file whose `● <path> (+N, -M)` header sits at-or-above the start line.
 * Tree view (isTree truthy): treeFilePathAt(lines, startIdx, indent)?.path
 * — the file line (or collapsed staged line) at the start line; non-file
 * lines yield undefined naturally. A stale or malformed range yields
 * undefined. Both start/end are floored to integers and clamped into
 * [0, lines.length - 1] before the validity check; if the clamped start is
 * still greater than the clamped end, undefined is returned. Never throws.
 * @param {string[]} lines - Content lines (never mutated).
 * @param {{start: number, end: number}} range - The selection range; values are coerced via Number() and floored/clamped.
 * @param {boolean} [isTree=false] - When true, resolve the tree-view shape; otherwise the diff-view shape.
 * @param {number} [indent=3] - Tree connector/indent width (characters).
 * @returns {string|undefined} Repo-relative path, or undefined when unresolvable.
 */
export function resolveSelectionFile(lines, range, isTree = false, indent = DEFAULT_TREE_INDENT) {
  try {
    if (!Array.isArray(lines) || lines.length === 0) return undefined;
    if (range === null || typeof range !== "object") return undefined;
    const rawStart = Number(range.start);
    const rawEnd = Number(range.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return undefined;
    const start = Math.min(Math.max(0, Math.floor(rawStart)), lines.length - 1);
    const end = Math.min(Math.max(0, Math.floor(rawEnd)), lines.length - 1);
    if (start > end) return undefined;
    if (isTree) {
      return treeFilePathAt(lines, start, indent)?.path;
    }
    return resolveDiffViewFilePath(lines, start);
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
 * @param {{typewriterCursor?: boolean, wrap?: boolean, bannerRows?: number}} [options] - Optional flags; typewriterCursor re-centers the cursor in the visible window instead of edge-only scrolling (default: false), wrap switches to the row-based model (physical rows instead of logical lines, scroll offset and pan in row/column units), and bannerRows reserves extra rows for the banner row above the footer bar (default: 0 — pass 1 when a banner is shown).
 */
export function normalizeScrollState(state, content, dims = getTerminalDimensions(), options = {}) {
  const { typewriterCursor = false, wrap = false } = options;
  const lines = content.split("\n");
  const lineCount = lines.length;
  const visibleRows = dims.rows - STATUS_BAR_ROWS - Math.max(0, Math.floor(Number(options.bannerRows) || 0));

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
