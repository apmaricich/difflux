/**
 * Watch mode for Difflux.
 * Monitors a directory for changes and refreshes the diff view live.
 */

import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, getLatestCommitMessage, getCurrentBranch, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, commitChanges, hasStagedChanges } from "./git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";

// Re-export so existing consumers importing these from watch.js keep working.
export { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";
import { formatDiffBody, formatDiffSummary, formatTreeOutput, formatTreeSummary, sanitizeForTerminal } from "./format.js";
import { renderWatchFrame, renderCommitDialog, setupRawInput, getTerminalDimensions, maxHorizontalOffset } from "./terminal.js";
import { STATUS_BAR_ROWS } from "./constants.js";

/**
 * Move the cursor by delta lines, clamped to [0, lineCount - 1].
 * Returns 0 when lineCount <= 0. The destination is nominal — the caller is
 * responsible for snapping it off blank lines (see findNonBlankIndex), since
 * the cursor must never rest on a blank line.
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
 * Index of the nearest non-blank line, starting AT `index` (clamped to
 * [0, lines.length - 1]) and moving `direction` steps toward the target
 * (-1 = up/backward, +1 = down/forward). The search scans every line in the
 * direction of travel, then falls back to the opposite direction starting one
 * step past the start line (index minus the search step) so the region already
 * scanned is not re-checked. Returns the clamped start index when no non-blank
 * line exists anywhere. Returns 0 for an empty lines array.
 * Pure function: no state, no I/O.
 * @param {string[]} lines - Content lines.
 * @param {number} index - Starting line index.
 * @param {number} [direction=1] - Step direction: -1 (up/backward) or +1 (down/forward).
 * @returns {number} Index of a non-blank line.
 */
export function findNonBlankIndex(lines, index, direction = 1) {
  if (!Array.isArray(lines) || lines.length === 0) return 0;

  const start = Math.min(Math.max(0, index), lines.length - 1);
  const step = direction < 0 ? -1 : 1;

  for (let i = start; i >= 0 && i < lines.length; i += step) {
    if (!isBlankLine(lines[i])) return i;
  }

  // Nothing in the search direction: search the opposite direction, starting
  // just outside the region already scanned.
  for (let i = start - step; i >= 0 && i < lines.length; i -= step) {
    if (!isBlankLine(lines[i])) return i;
  }

  return start;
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
 * Recompute the scroll state for the given content and terminal dimensions.
 * Stores the new line count and maxScrollOffset on the passed-in state.
 *
 * The cursor-based model: when the state is following the bottom
 * (followBottom), the cursor is pinned to the last line so it follows newly
 * appended content across refreshes; otherwise the cursor is clamped into
 * [0, lineCount - 1]. The cursor is then snapped off any blank line
 * (findNonBlankIndex), so a refreshed/shrunken content never strands it on a
 * blank line — the followBottom pin therefore lands the cursor on the last
 * non-blank line, not the last raw line. The scroll offset is then derived
 * from the snapped cursor (the minimal offset that keeps the cursor inside
 * the visible window), clamped to [0, maxOffset].
 *
 * Horizontal pan (if present) is clamped to the widest line in the visible
 * window and stored as maxHOffset.
 * @param {{scrollOffset: number, maxScrollOffset: number, cursor: number, followBottom: boolean, lineCount: number, hScrollOffset?: number, maxHOffset?: number}} state - Mutable scroll state to update in place.
 * @param {string} content - Content to size the scroll range against.
 * @param {{rows: number, cols: number}} [dims] - Terminal dimensions (defaults to current terminal).
 */
export function normalizeScrollState(state, content, dims = getTerminalDimensions()) {
  const lines = content.split("\n");
  const lineCount = lines.length;
  const visibleRows = dims.rows - STATUS_BAR_ROWS;
  const maxOffset = Math.max(0, lineCount - visibleRows);
  state.lineCount = lineCount;

  if (state.followBottom === true) {
    state.cursor = lineCount - 1;
  } else {
    state.cursor = Math.min(Math.max(0, state.cursor ?? 0), Math.max(0, lineCount - 1));
  }

  // Snap the cursor off any blank line so refreshed/shrunken content never
  // strands it on a blank line. The followBottom pin above lands on the last
  // line, and this snap pulls it back onto the last non-blank line.
  state.cursor = findNonBlankIndex(lines, state.cursor, 1);

  state.scrollOffset = ensureCursorVisible(state.cursor, state.scrollOffset ?? 0, visibleRows);
  state.scrollOffset = Math.min(Math.max(0, state.scrollOffset), maxOffset);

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
 * Check whether a key string consists only of printable characters.
 * Escape sequences (starting with ESC) are not printable; control characters
 * (code < 0x20 or 0x7f) are not printable either.
 * @param {string} key - Raw key string.
 * @returns {boolean}
 */
const CONTROL_CHAR_LIMIT = 0x20; // control characters are code < 0x20
const DELETE_CHAR_CODE = 0x7f;

function isPrintableKey(key) {
  if (!key || key.startsWith("\x1b")) return false;
  for (const ch of key) {
    const code = ch.codePointAt(0);
    if (code < CONTROL_CHAR_LIMIT || code === DELETE_CHAR_CODE) return false;
  }
  return true;
}

/**
 * Pure commit-dialog key handler. Maps a raw key (the result of
 * `data.toString()`) against the dialog state and returns the next state plus
 * a semantic action. No I/O, timers, or git calls happen here.
 * @param {{open: boolean, message: string, error: string|null, committing: boolean, staged: boolean|null}} dialogState - Current dialog state.
 * @param {string} key - Raw key string.
 * @returns {{dialogState: {open: boolean, message: string, error: string|null, committing: boolean, staged: boolean|null}, action: "none"|"open"|"cancel"|"submit"}}
 */
export function applyDialogKey(dialogState, key) {
  const state = dialogState ?? { open: false, message: "", error: null, committing: false, staged: null };

  // Dialog closed: only "c"/"C" opens it; everything else is ignored.
  if (!state.open) {
    if (key === "c" || key === "C") {
      return { dialogState: { open: true, message: "", error: null, committing: false, staged: null }, action: "open" };
    }
    return { dialogState: { ...state }, action: "none" };
  }

  // While committing, ignore every key.
  if (state.committing) {
    return { dialogState: { ...state }, action: "none" };
  }

  // Enter: submit request (caller validates the message).
  if (key === "\r" || key === "\n") {
    return { dialogState: { ...state }, action: "submit" };
  }

  // Esc and its common alternate forms: cancel, clearing the message.
  if (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u") {
    return { dialogState: { open: false, message: "", error: null, committing: false, staged: null }, action: "cancel" };
  }

  // Backspace: drop the last character (no-op when empty).
  if (key === "\x7f" || key === "\b") {
    return { dialogState: { ...state, message: state.message.slice(0, -1) }, action: "none" };
  }

  // Anything else printable is typed into the message (even "q" — the dialog
  // owns all keys while open). Escape sequences and control chars are ignored.
  if (isPrintableKey(key)) {
    return { dialogState: { ...state, message: state.message + key }, action: "none" };
  }

  return { dialogState: { ...state }, action: "none" };
}

/** Default tree indent width (characters per connector/prefix). */
const DEFAULT_TREE_INDENT = 3;

/**
 * Create and manage a watch mode session.
 * @param {string} currentDir - Working directory.
 * @param {string} relativeTarget - Target path to watch.
 * @param {string} command - Command type ("tree" or undefined).
 * @param {number} intervalMs - Polling interval.
 * @param {number} [contextLines] - Number of context lines (default: 0).
 * @param {number} [hScrollStep] - Horizontal pan step in characters (default: 1).
 * @param {number} [treeIndent] - Number of characters inserted after the angle/vertical glyph in the tree connector/prefix
 * @param {string} [hunkDisplay="stacked"] - Hunk rendering mode: "stacked" (default) or "inline".
 */
export async function runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep = 1, treeIndent = DEFAULT_TREE_INDENT, hunkDisplay = "stacked") {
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

  let dialog = { open: false, message: "", error: null, committing: false, staged: null };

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
    normalizeScrollState(scrollState, content, getTerminalDimensions());
  }

  // Draw the commit dialog on top of the watch frame, if it is open.
  function renderDialog() {
    if (!dialog.open) return;
    const dims = getTerminalDimensions();
    renderCommitDialog({ message: dialog.message, error: dialog.error, committing: dialog.committing, staged: dialog.staged, cols: dims.cols, rows: dims.rows });
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    if (prevContent === null) {
      renderDialog();
      return;
    }
    normalizeScroll(prevContent);
    renderWatchFrame(prevContent, scrollState, commitMessage, summary, folderName, branchName);
    renderDialog();
  }

  // Advisory staged-state check for the dialog hint. Fired when the dialog
  // opens and again on each refresh cycle while it is open. Loads nothing away:
  // the git status call only reads the index. Failures (e.g. the repo is gone)
  // degrade the hint to the neutral text rather than crashing the watcher.
  async function refreshStagedHint() {
    if (!dialog.open || dialog.committing) return;
    let staged;
    try {
      staged = await hasStagedChanges(currentDir);
    } catch {
      staged = null;
    }
    if (!dialog.open || dialog.committing) return;
    if (staged === dialog.staged) return;
    dialog = { ...dialog, staged };
    render();
  }

  // Commit the staged changes with the typed message. Renders the dialog
  // once when submitting and once when the result lands; never throws.
  async function handleCommitSubmit() {
    const trimmed = sanitizeForTerminal(dialog.message).replace(/[\r\n]+/g, " ").trim();
    if (!trimmed) {
      dialog = { ...dialog, error: "Commit message cannot be empty" };
      render();
      return;
    }
    dialog = { ...dialog, committing: true, error: null };
    render();
    try {
      await commitChanges(currentDir, dialog.message);
      dialog = { open: false, message: "", error: null, committing: false, staged: null };
      scheduleRefresh();
    } catch (err) {
      dialog = { ...dialog, error: err.message, committing: false };
      render();
    }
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
          const [output, untracked] = await Promise.all([
            runGit(buildNumstatArgs(relativeTarget), currentDir),
            listUntrackedFiles(relativeTarget, currentDir),
          ]);
          const changedFiles = parseNumstatOutput(output);
          content = formatTreeOutput(changedFiles, untracked, treeIndent);
          summary = formatTreeSummary(changedFiles, untracked);
        } else {
          const [output, statusMap] = await Promise.all([
            runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
            listFileStatus(relativeTarget, currentDir),
          ]);
          const ignoreFn = createIgnoreFunction(currentDir, readIgnorePatterns(currentDir));
          const untracked = await buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn);
          for (const f of untracked.files) statusMap.set(f.path, "A");
          content = formatDiffBody(output, statusMap, untracked, hunkDisplay);
          summary = formatDiffSummary(output, untracked);
        }

        // Detect changes
        if (content !== prevContent || summary !== prevSummary || commitMessage !== prevCommitMessage || branchName !== prevBranchName) {
          normalizeScroll(content);
          renderWatchFrame(content, scrollState, commitMessage, summary, folderName, branchName);
          renderDialog();
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
          prevBranchName = branchName;
        }

        // Keep the dialog's staged hint fresh while the dialog is open.
        if (dialog.open && !dialog.committing) {
          refreshStagedHint();
        }
      } catch {
        // Ignore transient errors during watch
      } finally {
        refreshTriggered = false;
      }
    }, 0);
  }

  watcher.on("change", scheduleRefresh);
  watcher.on("add", scheduleRefresh);
  watcher.on("unlink", scheduleRefresh);

  // Initial render
  scheduleRefresh();

  // Polling loop for index-only changes
  const pollTimer = setInterval(scheduleRefresh, intervalMs);

  // Keyboard handling
  const restoreTerminal = setupRawInput();

  process.stdin.on("data", async (data) => {
    const key = data.toString();

    // Commit dialog owns all keys while open — route before the normal
    // key handlers so scroll keys are never swallowed or misinterpreted.
    const { dialogState: newDialog, action } = applyDialogKey(dialog, key);
    dialog = newDialog;
    if (action === "cancel") {
      render();
      return;
    }
    if (action === "open") {
      render();
      refreshStagedHint();
      return;
    }
    if (action === "submit") {
      await handleCommitSubmit();
      return;
    }
    if (dialog.open) {
      render();
      return;
    }

    // q to quit
    if (key === "q" || key === "Q") {
      restoreTerminal();
      process.stdin.destroy();
      watcher.close();
      clearInterval(pollTimer);
      clearTimeout(refreshTimer);
      process.exit(0);
    }

    // No content yet (before the first render lands): skip the cursor keys.
    const lines = prevContent ? prevContent.split("\n") : [];
    if (lines.length === 0) return;

    // Shared last-non-blank line for the cursor keys below.
    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Page Up: move the cursor one full page up, skipping blank lines
    if (key === "\x1b[5~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      const dest = moveCursor(scrollState.cursor, -pageRows, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, -1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Page Down: move the cursor one full page down, skipping blank lines
    if (key === "\x1b[6~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      const dest = moveCursor(scrollState.cursor, pageRows, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Up arrow / k: move the cursor one line up, skipping blank lines
    if (key === "k" || key === "\x1b[A") {
      const dest = moveCursor(scrollState.cursor, -1, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, -1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Down arrow / j: move the cursor one line down, skipping blank lines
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
        scrollState.cursor = next;
        scrollState.followBottom = next === lastNonBlank;
        render();
      }
    }

    // Shift+K: move the cursor to the previous file header (diff view)
    if (key === "K" || key === "\x1b[75;2u") {
      const headers = findFileHeaderOffsets(lines);
      const prev = prevFileHeaderIndex(headers, scrollState.cursor);
      scrollState.cursor = prev ?? 0;
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // g: jump the cursor to the first non-blank line
    if (key === "g") {
      scrollState.cursor = findNonBlankIndex(lines, 0, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // G: jump the cursor to the last non-blank line
    if (key === "G") {
      scrollState.cursor = findNonBlankIndex(lines, lines.length - 1, -1);
      scrollState.followBottom = true;
      render();
    }

    // Left arrow / h: show earlier columns (pan toward the far left)
    if (key === "\x1b[D" || key === "h") {
      scrollState.hScrollOffset = Math.max(0, scrollState.hScrollOffset - hScrollStep);
      render();
    }

    // Right arrow / l: show later columns (pan toward the far right)
    if (key === "\x1b[C" || key === "l") {
      scrollState.hScrollOffset = Math.min(
        scrollState.hScrollOffset + hScrollStep,
        scrollState.maxHOffset,
      );
      render();
    }

    // Shift+H: jump to the far left of the content (horizontal offset 0)
    if (key === "H" || key === "\x1b[72;2u") {
      scrollState.hScrollOffset = 0;
      render();
    }

    // Shift+L: jump to the far right of the content (max horizontal offset)
    if (key === "L" || key === "\x1b[76;2u") {
      scrollState.hScrollOffset = scrollState.maxHOffset;
      render();
    }
  });

  process.on("SIGINT", () => {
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
