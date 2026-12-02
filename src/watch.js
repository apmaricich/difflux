/**
 * Watch mode for Difflux.
 * Monitors a directory for changes and refreshes the diff view live.
 */

import fs from "fs";
import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, getLatestCommitMessage, getCurrentBranch, listUntrackedFiles, listFileStatus, commitChanges } from "./git.js";
import { formatDiffBody, formatDiffSummary, formatTreeOutput, formatTreeSummary, sanitizeForTerminal } from "./format.js";
import { renderWatchFrame, renderCommitDialog, setupRawInput, getTerminalDimensions, maxHorizontalOffset } from "./terminal.js";
import { STATUS_BAR_ROWS } from "./constants.js";

/**
 * Read and parse .diffluxignore file, returning ignore patterns.
 * Supports gitignore-style patterns.
 * @param {string} cwd - Working directory
 * @returns {string[]} Array of ignore patterns
 */
export function readIgnorePatterns(cwd) {
  // Read .diffluxignore file if it exists
  const ignoreFile = path.join(cwd, ".diffluxignore");
  const customPatterns = [];
  try {
    if (fs.existsSync(ignoreFile)) {
      const content = fs.readFileSync(ignoreFile, "utf-8");
      const lines = content.split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          customPatterns.push(trimmed);
        }
      }
    }
  } catch {
    // Ignore errors reading .diffluxignore
  }

  return customPatterns;
}

/**
 * Check whether a single pattern matches a normalized (forward-slash) path.
 *
 * Boundary-aware matching rules:
 * - Leading "/" (or interior-slash patterns): match path segments.
 *   e.g. "/node_modules/" matches any path containing a "node_modules" segment.
 * - Extension-like patterns (start with "." and contain no slash, or start with
 *   "*."): match file names ending with the suffix.
 *   e.g. ".log" matches "foo.log" but not "foo.log.txt".
 * - Simple name patterns (no leading slash): match any segment whose name
 *   equals the pattern.
 *   e.g. "dist" matches any "dist" segment.
 * @param {string} normalizedPath - Path with forward slashes.
 * @param {string} pattern - Single ignore pattern.
 * @returns {boolean}
 */
function matchesIgnorePattern(normalizedPath, pattern) {
  const trimmed = pattern.trim();
  if (!trimmed) return false;

  const segments = normalizedPath.split("/").filter(Boolean);
  if (segments.length === 0) return false;

  // Extension-like pattern: no slash and starts with "." (or "*.").
  if (!trimmed.includes("/") && (trimmed.startsWith(".") || trimmed.startsWith("*."))) {
    const suffix = trimmed.startsWith("*") ? trimmed.slice(1) : trimmed;
    const basename = segments[segments.length - 1];
    return basename.endsWith(suffix);
  }

  // Segment-aware matching: strip leading/trailing slashes and look for a
  // consecutive sequence of matching segments.
  const patSegments = trimmed.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (patSegments.length === 0) return false;

  for (let i = 0; i <= segments.length - patSegments.length; i++) {
    let match = true;
    for (let j = 0; j < patSegments.length; j++) {
      if (segments[i + j] !== patSegments[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

/**
 * Create an ignore function based on patterns.
 * Uses a function instead of glob patterns for better control.
 * @param {string} cwd - Working directory
 * @param {string[]} customPatterns - Custom ignore patterns from .diffluxignore
 * @returns {function} A function that takes a file path and returns true if it should be ignored
 */
export function createIgnoreFunction(cwd, customPatterns) {
  // Normalize path to forward slashes
  return (filePath) => {
    const normalizedPath = filePath.replace(/\\/g, "/");

    // Check custom patterns from .diffluxignore
    for (const pattern of customPatterns) {
      if (matchesIgnorePattern(normalizedPath, pattern)) {
        return true;
      }
    }

    // Default ignore patterns
    const defaultIgnores = [
      "/node_modules/",
      "/.git/",
      "/dist/",
      "/build/",
      "/tmp/",
      "/coverage/",
      "/.cache/",
      "/.next/",
      "/.nuxt/",
      "/.vite/",
      "/__pycache__/",
      ".pyc",
      ".log",
      "/.DS_Store",
    ];

    for (const pattern of defaultIgnores) {
      if (matchesIgnorePattern(normalizedPath, pattern)) {
        return true;
      }
    }

    return false;
  };
}

/**
 * Pure page-jump helpers for watch mode.
 * Page Up moves one visible page up (toward the top); Page Down moves one
 * visible page down, clamped to maxScrollOffset.
 * @param {number} offset - Current scroll offset.
 * @param {number} pageRows - Visible rows per page (rows - STATUS_BAR_ROWS).
 * @returns {number} New scroll offset.
 */
export function pageUpOffset(offset, pageRows) {
  return Math.max(0, offset - pageRows);
}

/**
 * @param {number} offset - Current scroll offset.
 * @param {number} maxScrollOffset - Maximum valid offset.
 * @param {number} pageRows - Visible rows per page (rows - STATUS_BAR_ROWS).
 * @returns {number} New scroll offset, clamped to [0, maxScrollOffset].
 */
export function pageDownOffset(offset, maxScrollOffset, pageRows) {
  return Math.min(maxScrollOffset, offset + pageRows);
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
 * Offset to scroll to for the next file header. Returns the line one above
 * the smallest header strictly greater than currentOffset + 1, so the header
 * renders below the static status bar instead of flush against it
 * (clamped to 0); undefined when there is no such header. The extra +1
 * skips the header the cursor is already positioned just above (offset
 * = header - 1), so consecutive J presses advance to the following header
 * instead of re-landing on the same one.
 * @param {number[]} headerOffsets - Sorted header offsets.
 * @param {number} currentOffset - Current top-line offset.
 * @returns {number|undefined}
 */
export function nextFileOffset(headerOffsets, currentOffset) {
  for (const offset of headerOffsets) {
    if (offset > currentOffset + 1) {
      return Math.max(0, offset - 1);
    }
  }
  return undefined;
}

/**
 * Offset to scroll to for the previous file header. Returns the line one
 * above the largest header strictly less than currentOffset (clamped to 0);
 * undefined (caller maps it to 0) when there is no such header.
 * @param {number[]} headerOffsets - Sorted header offsets.
 * @param {number} currentOffset - Current top-line offset.
 * @returns {number|undefined}
 */
export function prevFileOffset(headerOffsets, currentOffset) {
  let best;
  for (const offset of headerOffsets) {
    if (offset < currentOffset) best = offset;
  }
  if (best === undefined) return undefined;
  return Math.max(0, best - 1);
}

/**
 * Recompute the scroll state for the given content and terminal dimensions.
 * Follows to the new bottom if the user was at the bottom (scrollOffset >= old
 * maxScrollOffset), otherwise preserves position, clamped to [0, maxOffset].
 * Stores the new maxScrollOffset on the passed-in state. Horizontal pan (if
 * present) is clamped to the widest line in the visible window and stored as
 * maxHOffset.
 *
 * An initial state (no previous layout — e.g. both offsets are 0) is NOT
 * treated as "at the bottom": it stays at the top so the view starts at the
 * first line.
 * @param {{scrollOffset: number, maxScrollOffset: number, hScrollOffset?: number, maxHOffset?: number}} state - Mutable scroll state to update in place.
 * @param {string} content - Content to size the scroll range against.
 * @param {{rows: number, cols: number}} [dims] - Terminal dimensions (defaults to current terminal).
 */
export function normalizeScrollState(state, content, dims = getTerminalDimensions()) {
  const lines = content.split("\n");
  const lineCount = lines.length;
  const visibleRows = dims.rows - STATUS_BAR_ROWS;
  const maxOffset = Math.max(0, lineCount - visibleRows);

  const wasAtBottom = state.maxScrollOffset > 0 && state.scrollOffset >= state.maxScrollOffset;
  if (wasAtBottom) {
    state.scrollOffset = maxOffset;
  }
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
 * @param {{open: boolean, message: string, error: string|null, committing: boolean}} dialogState - Current dialog state.
 * @param {string} key - Raw key string.
 * @returns {{dialogState: {open: boolean, message: string, error: string|null, committing: boolean}, action: "none"|"open"|"cancel"|"submit"}}
 */
export function applyDialogKey(dialogState, key) {
  const state = dialogState ?? { open: false, message: "", error: null, committing: false };

  // Dialog closed: only "c"/"C" opens it; everything else is ignored.
  if (!state.open) {
    if (key === "c" || key === "C") {
      return { dialogState: { open: true, message: "", error: null, committing: false }, action: "open" };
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
    return { dialogState: { open: false, message: "", error: null, committing: false }, action: "cancel" };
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
 */
export async function runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep = 1, treeIndent = DEFAULT_TREE_INDENT) {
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

  let dialog = { open: false, message: "", error: null, committing: false };

  const scrollState = {
    scrollOffset: 0,
    maxScrollOffset: 0,
    hScrollOffset: 0,
    maxHOffset: 0,
  };

  // Thin wrapper preserving the local name/shape used below.
  function normalizeScroll(content) {
    normalizeScrollState(scrollState, content, getTerminalDimensions());
  }

  // Draw the commit dialog on top of the watch frame, if it is open.
  function renderDialog() {
    if (!dialog.open) return;
    const dims = getTerminalDimensions();
    renderCommitDialog({ message: dialog.message, error: dialog.error, committing: dialog.committing, cols: dims.cols, rows: dims.rows });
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
      dialog = { open: false, message: "", error: null, committing: false };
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
            listUntrackedFiles(currentDir),
          ]);
          const changedFiles = parseNumstatOutput(output);
          content = formatTreeOutput(changedFiles, untracked, treeIndent);
          summary = formatTreeSummary(changedFiles, untracked);
        } else {
          const [output, statusMap] = await Promise.all([
            runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
            listFileStatus(relativeTarget, currentDir),
          ]);
          content = formatDiffBody(output, statusMap);
          summary = formatDiffSummary(output);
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

    // Page Up: scroll up one full page
    if (key === "\x1b[5~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      scrollState.scrollOffset = pageUpOffset(scrollState.scrollOffset, pageRows);
      render();
    }

    // Page Down: scroll down one full page
    if (key === "\x1b[6~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      scrollState.scrollOffset = pageDownOffset(scrollState.scrollOffset, scrollState.maxScrollOffset, pageRows);
      render();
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

    // Up arrow: scroll up (show earlier content)
    if (key === "k") {
      if (scrollState.scrollOffset > 0) {
        scrollState.scrollOffset--;
      }
      render();
    }

    // Down arrow: scroll down (show later content)
    if (key === "j") {
      if (scrollState.scrollOffset < scrollState.maxScrollOffset) {
        scrollState.scrollOffset++;
      }
      render();
    }

    // Shift+J: jump to next file header (diff view)
    if (key === "J" || key === "\x1b[74;2u") {
      const lines = prevContent ? prevContent.split("\n") : [];
      const offsets = findFileHeaderOffsets(lines);
      const next = nextFileOffset(offsets, scrollState.scrollOffset);
      if (next !== undefined) {
        scrollState.scrollOffset = next;
        render();
      }
    }

    // Shift+K: jump to previous file header (diff view)
    if (key === "K" || key === "\x1b[75;2u") {
      const lines = prevContent ? prevContent.split("\n") : [];
      const offsets = findFileHeaderOffsets(lines);
      const prev = prevFileOffset(offsets, scrollState.scrollOffset);
      scrollState.scrollOffset = prev ?? 0;
      render();
    }

    // g: jump to top
    if (key === "g") {
      scrollState.scrollOffset = 0;
      render();
    }

    // G: jump to bottom
    if (key === "G") {
      scrollState.scrollOffset = scrollState.maxScrollOffset;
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
