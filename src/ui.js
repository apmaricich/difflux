/**
 * Interactive two-pane `difflux ui` view — sidebar (changed-files tree) +
 * main diff pane. Mirrors runWatch's lifecycle (chokidar watcher, polling
 * loop with half-interval throttle, SIGINT/q cleanup, SIGWINCH re-render)
 * but renders a composite frame via renderUiFrame. Phase 3: full watch-mode
 * key surface through the composite frame (search/staging/editor/dialog/
 * notices/pan keys), matching runWatch's diff-view behavior exactly.
 */

import path from "path";
import chokidar from "chokidar";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, listStagedFiles, hasStagedChanges, commitChanges, stagePath, stageAll, getLatestCommitMessage, getCurrentBranch } from "./git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";
import { formatDiffBody, formatDiffSummary, sanitizeForTerminal } from "./format.js";
import { renderUiFrame, renderCommitDialog, getTerminalDimensions, effectiveSidebarWidth, setupRawInput, lineVisibleWidth } from "./terminal.js";
import { openEditor } from "./editor.js";
import { searchArgumentFor, applySearchKey, searchScrollOffset } from "./search.js";
import { buildSidebarModel, findFileLineIndex, sidebarOffsetFor } from "./sidebar.js";
import { normalizeScrollState, findNonBlankIndex, findFileHeaderOffsets, nextFileHeaderIndex, prevFileHeaderIndex, pinHeaderToTop, moveCursor, resolveDiffViewFilePath, resolveEditorTarget, resolveSearchNavTarget, applyDialogKey, logicalLineForRow } from "./watch.js";
import { buildRowModel, cursorRowFor } from "./wordwrap.js";
import { STATUS_BAR_ROWS } from "./constants.js";

/**
 * Create and manage a two-pane watch session.
 * @param {string} currentDir - Working directory.
 * @param {string} relativeTarget - Target path to watch.
 * @param {number} intervalMs - Polling interval.
 * @param {number} [contextLines] - Number of context lines (default: 0).
 * @param {number} [hScrollStep] - Horizontal pan step in characters (default: 1).
 * @param {number} [treeIndent] - Number of characters inserted after the connector/prefix in the tree view.
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG" (gutter numbers colored red/green), "gutterBG" (solid red/green background over the whole gutter region), "lineBG" (default - a subtle dark red/green background over the whole line). Ignored when syntaxHighlight is false.
 * @param {boolean} [typewriterCursor=false] - When true, the cursor is anchored to the middle of the visible window.
 * @param {boolean} [wordWrap=false] - When true, the main pane wraps to the terminal width instead of panning.
 * @param {number} [sidebarWidth=30] - Requested sidebar width in columns (clamped by renderUiFrame).
 */
export async function runUi(currentDir, relativeTarget, intervalMs, contextLines, hScrollStep = 1, treeIndent, syntaxHighlight = true, highlight = "lineBG", typewriterCursor, wordWrap, sidebarWidth) {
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

  // Commit dialog state: the prompt is open while typing, then closes on
  // cancel/success. It is intentionally not reset on content refresh.
  let dialog = { open: false, message: "", error: null, committing: false, staged: null };

  // Search state: the prompt is open while typing, then confirmed (highlight
  // kept, stale draft discarded) or cleared by Escape. It is intentionally
  // not reset on content refresh — matches recompute from the current content
  // on every render — and not reset on quit.
  let search = { open: false, query: "", confirmedQuery: null, error: null };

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

  // Draw the commit dialog on top of the composite frame, if it is open.
  function renderDialog() {
    if (!dialog.open) return;
    const dims = getTerminalDimensions();
    renderCommitDialog({ message: dialog.message, error: dialog.error, committing: dialog.committing, staged: dialog.staged, cols: dims.cols, rows: dims.rows });
  }

  // Build the search argument for the current content, or null when the search is not active.
  function currentSearchArg(content) {
    const lines = content ? content.split("\n") : [];
    return searchArgumentFor(lines, scrollState.cursor, search);
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    // The editor owns the terminal while it is open — nothing may render.
    if (editorRunning) return;
    if (prevContent === null) {
      renderDialog();
      return;
    }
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
      { wrap: wordWrap, sidebarWidth, search: currentSearchArg(prevContent), notice },
    );
    renderDialog();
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

  // Reassignable: each editor invocation re-creates this closure via
  // setupRawInput() after the editor exits, so every quit / SIGINT path
  // always calls the current cleanup.
  let restoreTerminal;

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
        const content = formatDiffBody(diffOutput, statusMap, untracked, stagedSet, syntaxHighlight, highlight);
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
          // The editor owns the terminal while it is open — skip the redraw;
          // the after-editor refresh picks up the change.
          if (editorRunning) return;
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
          prevBranchName = branchName;
          prevSidebarText = sidebarText;
          render();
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

  // Keyboard handling. Reassignable: each editor invocation re-creates this
  // closure via setupRawInput() after the editor exits, so every quit /
  // SIGINT path always calls the current cleanup.
  restoreTerminal = setupRawInput();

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

    // Search (closed): "/" opens the prompt, Escape variants clear the search
    // (and render so the highlight drops immediately), and n/p navigate
    // between matches. Everything else falls through to the normal handlers
    // unchanged.
    if (key === "/") {
      const { searchState } = applySearchKey(search, key);
      search = searchState;
      render();
      return;
    }

    if (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u") {
      const { searchState, action: searchAction } = applySearchKey(search, key);
      if (searchAction === "cancel") {
        search = searchState;
        render();
        return;
      }
      // Not a cancel (search not active) — fall through to the normal handlers.
    }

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
            const mainWidth = mainCols();
            const line = lines[target] ?? "";
            const maxOffset = Math.max(0, lineVisibleWidth(line) - mainWidth);
            scrollState.hScrollOffset = searchScrollOffset(targetSpan, mainWidth, maxOffset);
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
    // the cursor).
    if (key === "a") {
      const lines = prevContent ? prevContent.split("\n") : [];
      const resolved = resolveDiffViewFilePath(lines, scrollState.cursor);
      if (!resolved) {
        showNotice("No file under cursor");
        return;
      }
      try {
        await stagePath(currentDir, resolved);
        showNotice(`Staged ./${resolved}`);
        scheduleRefresh();
      } catch (err) {
        showNotice(`Failed: ${err.message}`);
      }
      return;
    }

    // A: stage all tracked changes + untracked files.
    if (key === "A") {
      try {
        await stageAll(currentDir);
        showNotice("Staged all changes");
        scheduleRefresh();
      } catch (err) {
        showNotice(`Failed: ${err.message}`);
      }
      return;
    }

    // e: open the file under the cursor in the editor. editorRunning is set
    // synchronously (before any await) so this branch can never re-enter.
    if (key === "e") {
      if (editorRunning) return;
      editorRunning = true;
      const lines = prevContent ? prevContent.split("\n") : [];
      const target = resolveEditorTarget(lines, scrollState.cursor, { isTree: false, indent: treeIndent });
      if (!target) {
        editorRunning = false;
        showNotice("No file under cursor");
        return;
      }
      await openEditorInWatch(target);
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

    // Left arrow / h: pan toward the far left of the content.
    // In wrap mode the pan is inert — the rows are already wrapped to the width.
    if (!wordWrap && (key === "\x1b[D" || key === "h")) {
      scrollState.hScrollOffset = Math.max(0, scrollState.hScrollOffset - hScrollStep);
      render();
    }

    // Right arrow / l: pan toward the far right of the content.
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
