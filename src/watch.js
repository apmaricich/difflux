/**
 * Watch mode for Difflux.
 * Monitors a directory for changes and refreshes the diff view live.
 */

import fs from "fs";
import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, getLatestCommitMessage, listUntrackedFiles, listFileStatus } from "./git.js";
import { formatDiffBody, formatDiffSummary, formatTreeOutput, formatTreeSummary } from "./format.js";
import { renderWatchFrame, setupRawInput, getTerminalDimensions } from "./terminal.js";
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
 * Recompute the scroll state for the given content and terminal dimensions.
 * Follows to the new bottom if the user was at the bottom (scrollOffset >= old
 * maxScrollOffset), otherwise preserves position, clamped to [0, maxOffset].
 * Stores the new maxScrollOffset on the passed-in state.
 *
 * An initial state (no previous layout — e.g. both offsets are 0) is NOT
 * treated as "at the bottom": it stays at the top so the view starts at the
 * first line.
 * @param {{scrollOffset: number, maxScrollOffset: number}} state - Mutable scroll state to update in place.
 * @param {string} content - Content to size the scroll range against.
 * @param {{rows: number, cols: number}} [dims] - Terminal dimensions (defaults to current terminal).
 */
export function normalizeScrollState(state, content, dims = getTerminalDimensions()) {
  const lineCount = content.split("\n").length;
  const visibleRows = dims.rows - STATUS_BAR_ROWS;
  const maxOffset = Math.max(0, lineCount - visibleRows);

  const wasAtBottom = state.maxScrollOffset > 0 && state.scrollOffset >= state.maxScrollOffset;
  if (wasAtBottom) {
    state.scrollOffset = maxOffset;
  }
  state.scrollOffset = Math.min(Math.max(0, state.scrollOffset), maxOffset);
  state.maxScrollOffset = maxOffset;
}

/**
 * Create and manage a watch mode session.
 * @param {string} currentDir - Working directory.
 * @param {string} relativeTarget - Target path to watch.
 * @param {string} command - Command type ("tree" or undefined).
 * @param {number} intervalMs - Polling interval.
 * @param {number} [contextLines] - Number of context lines (default: 0).
 */
export async function runWatch(currentDir, relativeTarget, command, intervalMs, contextLines) {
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
  let refreshTriggered = false;
  let commitMessage = "";
  let summary = "";

  const scrollState = {
    scrollOffset: 0,
    maxScrollOffset: 0,
  };

  // Thin wrapper preserving the local name/shape used below.
  function normalizeScroll(content) {
    normalizeScrollState(scrollState, content, getTerminalDimensions());
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    if (prevContent === null) return;
    normalizeScroll(prevContent);
    renderWatchFrame(prevContent, scrollState, commitMessage, summary);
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

        // Fetch latest commit message and summary on each refresh
        commitMessage = await getLatestCommitMessage(currentDir);
        summary = "";

        if (command === "tree") {
          const [output, untracked] = await Promise.all([
            runGit(buildNumstatArgs(relativeTarget), currentDir),
            listUntrackedFiles(currentDir),
          ]);
          const changedFiles = parseNumstatOutput(output);
          content = formatTreeOutput(changedFiles, untracked);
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
        if (content !== prevContent || summary !== prevSummary || commitMessage !== prevCommitMessage) {
          normalizeScroll(content);
          renderWatchFrame(content, scrollState, commitMessage, summary);
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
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

  process.stdin.on("data", (data) => {
    const key = data.toString();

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

    // r to refresh
    if (key === "r" || key === "R") {
      scrollState.scrollOffset = scrollState.maxScrollOffset;
      prevContent = null;
      prevSummary = "";
      prevCommitMessage = "";
      scheduleRefresh();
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
