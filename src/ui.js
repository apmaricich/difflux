/**
 * Interactive two-pane `difflux ui` view — sidebar (changed-files tree) +
 * main diff pane. Mirrors runWatch's lifecycle (chokidar watcher, polling
 * loop with half-interval throttle, SIGINT/q cleanup, SIGWINCH re-render)
 * but renders a composite frame via renderUiFrame. Phase 2: navigation keys
 * only (j/k, page up/down, g/G, Shift+J/Shift+K, q, SIGINT, SIGWINCH); no
 * search/staging/editor/dialog/notices yet (phase 3).
 */

import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, listStagedFiles, getLatestCommitMessage, getCurrentBranch } from "./git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";
import { formatDiffBody, formatDiffSummary } from "./format.js";
import { renderUiFrame, getTerminalDimensions, effectiveSidebarWidth, setupRawInput } from "./terminal.js";
import { buildSidebarModel, findFileLineIndex, sidebarOffsetFor } from "./sidebar.js";
import { normalizeScrollState, findNonBlankIndex, findFileHeaderOffsets, nextFileHeaderIndex, prevFileHeaderIndex, pinHeaderToTop, moveCursor, resolveDiffViewFilePath, logicalLineForRow } from "./watch.js";
import { buildRowModel, cursorRowFor } from "./wordwrap.js";
import { STATUS_BAR_ROWS } from "./constants.js";

/**
 * Create and manage a two-pane watch session.
 * @param {string} currentDir - Working directory.
 * @param {string} relativeTarget - Target path to watch.
 * @param {number} intervalMs - Polling interval.
 * @param {number} [contextLines] - Number of context lines (default: 0).
 * @param {number} [hScrollStep] - Horizontal pan step (reserved; unused in phase 2).
 * @param {number} [treeIndent] - Number of characters inserted after the connector/prefix in the tree view.
 * @param {string} [hunkDisplay="stacked"] - Hunk rendering mode: "stacked" (default) or "inline".
 * @param {boolean} [typewriterCursor=false] - When true, the cursor is anchored to the middle of the visible window.
 * @param {boolean} [wordWrap=false] - When true, the main pane wraps to the terminal width instead of panning.
 * @param {number} [sidebarWidth=30] - Requested sidebar width in columns (clamped by renderUiFrame).
 */
export async function runUi(currentDir, relativeTarget, intervalMs, contextLines, hScrollStep, treeIndent, hunkDisplay, typewriterCursor, wordWrap, sidebarWidth) {
  const folderName = path.basename(currentDir) || ".";
  const ignoreFn = createIgnoreFunction(currentDir, readIgnorePatterns(currentDir));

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
  let prevContent = null;
  let prevSummary = "";
  let prevCommitMessage = "";
  let prevBranchName = "";
  let prevSidebarText = null;
  let refreshTriggered = false;
  let commitMessage = "";
  let branchName = "";
  let summary = "";
  let model = []; // sidebar model lines for the current content

  const scrollState = {
    scrollOffset: 0,
    maxScrollOffset: 0,
    hScrollOffset: 0,
    maxHOffset: 0,
    cursor: 0,
    followBottom: false,
    lineCount: 0,
    sidebarOffset: 0,
  };

  /**
   * Main-pane columns derived from the current terminal dims and the
   * requested sidebar width (hidden when the sidebar is hidden).
   * @returns {number} Main pane column budget.
   */
  function mainCols() {
    const dims = getTerminalDimensions();
    const effSidebar = effectiveSidebarWidth(dims.cols, sidebarWidth);
    return effSidebar > 0 ? dims.cols - effSidebar - 1 : dims.cols;
  }

  /**
   * Recompute the scroll state for the given content, mirroring runWatch's
   * normalizeScroll but against the main-pane budget, and keep the sidebar
   * offset clamped to the highlighted line.
   * @param {string} content - Content to size the scroll range against.
   */
  function normalizeScroll(content) {
    const dims = getTerminalDimensions();
    normalizeScrollState(scrollState, content, { rows: dims.rows, cols: mainCols() }, { typewriterCursor, wrap: wordWrap });
    const lines = content.split("\n");
    const filePath = resolveDiffViewFilePath(lines, scrollState.cursor);
    const highlightedIndex = filePath ? findFileLineIndex(model, filePath) : -1;
    const visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS);
    scrollState.sidebarOffset = sidebarOffsetFor(model, highlightedIndex, visibleRows, scrollState.sidebarOffset ?? 0);
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    if (prevContent === null) return;
    normalizeScroll(prevContent);
    const lines = prevContent.split("\n");
    const filePath = resolveDiffViewFilePath(lines, scrollState.cursor);
    const highlightedIndex = filePath ? findFileLineIndex(model, filePath) : -1;
    renderUiFrame(
      prevContent,
      { lines: model, highlightedIndex, scrollOffset: scrollState.sidebarOffset ?? 0 },
      scrollState,
      commitMessage,
      summary,
      folderName,
      branchName,
      { wrap: wordWrap, sidebarWidth },
    );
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

        // One stagedSet shared by the diff body and the sidebar model.
        const [diffOutput, numstatOutput, statusMap, stagedSet, untracked, untrackedFiles, nextCommitMessage, nextBranchName] = await Promise.all([
          runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
          runGit(buildNumstatArgs(relativeTarget), currentDir),
          listFileStatus(relativeTarget, currentDir),
          listStagedFiles(relativeTarget, currentDir),
          buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn),
          listUntrackedFiles(relativeTarget, currentDir),
          getLatestCommitMessage(currentDir),
          getCurrentBranch(currentDir),
        ]);

        for (const f of untracked.files) statusMap.set(f.path, "A");
        const content = formatDiffBody(diffOutput, statusMap, untracked, hunkDisplay, stagedSet);
        const newSummary = formatDiffSummary(diffOutput, untracked);
        const changedFiles = parseNumstatOutput(numstatOutput);
        const newModel = buildSidebarModel(changedFiles, untrackedFiles, stagedSet, { indent: treeIndent });
        const sidebarText = JSON.stringify(newModel);

        commitMessage = nextCommitMessage;
        branchName = nextBranchName;
        summary = newSummary;
        model = newModel;

        // Detect changes
        if (content !== prevContent || summary !== prevSummary || commitMessage !== prevCommitMessage || branchName !== prevBranchName || sidebarText !== prevSidebarText) {
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
          prevBranchName = branchName;
          prevSidebarText = sidebarText;
          render();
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

  // Keyboard handling. Plain setup/restore pair — phase 2 has no editor.
  const restoreTerminal = setupRawInput();

  process.stdin.on("data", async (data) => {
    const key = data.toString();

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

    // Shared last navigable line for the cursor keys below.
    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Page Up: move the cursor one full page up, skipping blank/skip lines
    if (key === "\x1b[5~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS;
      if (wordWrap) {
        // Row-based page: a page is `pageRows` physical rows, and the cursor
        // lands on the logical line owning the destination row.
        const rows = buildRowModel(lines, mainCols());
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
        const rows = buildRowModel(lines, mainCols());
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
          const rows = buildRowModel(lines, mainCols());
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
        const rows = buildRowModel(lines, mainCols());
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
