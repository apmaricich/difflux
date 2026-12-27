/**
 * Interactive two-pane `difflux ui` view — sidebar (changed-files tree) +
 * main diff pane. Delegates the interactive session to the shared core
 * (src/session-core.js) — the view adapter carries the two-pane sidebar
 * plumbing and the main-pane column budget.
 */

import { createSession } from "./session-core.js";
import { getTerminalDimensions, renderUiFrame, effectiveSidebarWidth } from "./terminal.js";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, listStagedFiles, getLatestCommitMessage, getCurrentBranch } from "./git.js";
import { formatDiffBody, formatDiffSummary } from "./format.js";
import { buildSidebarModel, findFileLineIndex, sidebarOffsetFor } from "./sidebar.js";
import { resolveDiffViewFilePath } from "./session-helpers.js";
import { STATUS_BAR_ROWS } from "./constants.js";

/**
 * Create the per-view adapter for the two-pane `difflux ui` view.
 *
 * The adapter carries the two-pane sidebar plumbing and the main-pane column
 * budget; the shared session core (src/session-core.js) drives it. The model
 * is owned here (module state of the session) and rebuilt by `buildContent`
 * on every refresh; `afterNormalize` resolves the file under the cursor,
 * finds its line in the model and computes the sidebar scroll offset.
 * @param {object} options - Adapter configuration.
 * @param {string} options.currentDir - Working directory.
 * @param {string} options.relativeTarget - Target path to watch.
 * @param {number} [options.contextLines] - Number of context lines (default: 0).
 * @param {number} [options.hScrollStep=1] - Horizontal pan step in characters.
 * @param {number} [options.treeIndent] - Number of characters inserted after the connector/prefix in the tree view.
 * @param {boolean} [options.syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [options.highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG" (gutter numbers colored red/green), "gutterBG" (solid red/green background over the whole gutter region), "lineBG" (default - a subtle dark red/green background over the whole line). Ignored when syntaxHighlight is false.
 * @param {boolean} [options.typewriterCursor=false] - When true, the cursor is anchored to the middle of the visible window.
 * @param {boolean} [options.wordWrap=false] - When true, the main pane wraps to the terminal width instead of panning.
 * @param {number} [options.sidebarWidth=30] - Requested sidebar width in columns (clamped by renderUiFrame).
 * @param {string} [options.diffMode="grouped"] - Hunk line ordering within a block: "grouped" (the default) renders all deletions in old-line order, then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines. Trailing metadata lines render after the block in both modes.
 * @returns {{isTree: boolean, mainCols: () => number, afterNormalize: (content: string, dims: {rows: number, cols: number}, scrollState: object, bannerRows?: number) => void, buildContent: (ctx: {ignoreFn: Function}) => Promise<{content: string, summary: string, commitMessage: string, branchName: string, sidebarText: string}>, renderFrame: (frame: object) => void}} The view adapter passed to createSession.
 */
export function createUiAdapter({ currentDir, relativeTarget, contextLines, hScrollStep, treeIndent, syntaxHighlight = true, highlight = "lineBG", typewriterCursor, wordWrap, sidebarWidth, diffMode = "grouped" }) {
  let model = [];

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

  const adapter = {
    isTree: false,
    mainCols,
    afterNormalize: (content, dims, scrollState, bannerRows) => {
      const lines = content.split("\n");
      const filePath = resolveDiffViewFilePath(lines, scrollState.cursor);
      const highlightedIndex = filePath ? findFileLineIndex(model, filePath) : -1;
      const bannerRowsReserved = Math.floor(Number(bannerRows)) || 0;
      const visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS - Math.max(0, bannerRowsReserved));
      scrollState.sidebarOffset = sidebarOffsetFor(model, highlightedIndex, visibleRows, scrollState.sidebarOffset ?? 0);
    },
    buildContent: async ({ ignoreFn }) => {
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
      const content = formatDiffBody(diffOutput, statusMap, untracked, stagedSet, syntaxHighlight, highlight, diffMode);
      const summary = formatDiffSummary(diffOutput, untracked);
      const changedFiles = parseNumstatOutput(numstatOutput);
      model = buildSidebarModel(changedFiles, untrackedFiles, stagedSet, { indent: treeIndent });
      const sidebarText = JSON.stringify(model);
      return { content, summary, commitMessage: nextCommitMessage, branchName: nextBranchName, sidebarText };
    },
    renderFrame: (frame) => {
      const lines = frame.content.split("\n");
      const filePath = resolveDiffViewFilePath(lines, frame.scrollState.cursor);
      const highlightedIndex = filePath ? findFileLineIndex(model, filePath) : -1;
      renderUiFrame(frame.content, { lines: model, highlightedIndex, scrollOffset: frame.scrollState.sidebarOffset ?? 0 }, frame.scrollState, frame.commitMessage, frame.summary, frame.folderName, frame.branchName, { wrap: wordWrap, sidebarWidth, search: frame.searchArg, notice: frame.notice, mode: frame.mode, selection: frame.selection, attachedTitle: frame.attachedTitle, attachedStatus: frame.attachedStatus, attachedContextPct: frame.attachedContextPct, attachedSubagents: frame.attachedSubagents, attachedUpdatedAt: frame.attachedUpdatedAt, permissionRequests: frame.permissionRequests, formRequests: frame.formRequests, now: frame.now, dot: frame.dot });
    },
  };

  return adapter;
}

/**
 * Create and manage a two-pane watch session. Delegates the interactive session
 * to the shared core (src/session-core.js) — the view adapter carries the
 * two-pane sidebar plumbing and the main-pane column budget.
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
 * @param {string} [diffMode="grouped"] - Hunk line ordering within a block: "grouped" (the default) renders all deletions in old-line order, then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines. Trailing metadata lines render after the block in both modes.
 */
export async function runUi(currentDir, relativeTarget, intervalMs, contextLines, hScrollStep = 1, treeIndent, syntaxHighlight = true, highlight = "lineBG", typewriterCursor, wordWrap, sidebarWidth, diffMode = "grouped") {
  return createSession({
    currentDir,
    relativeTarget,
    intervalMs,
    hScrollStep,
    treeIndent,
    typewriterCursor,
    wordWrap,
    view: createUiAdapter({ currentDir, relativeTarget, contextLines, hScrollStep, treeIndent, syntaxHighlight, highlight, typewriterCursor, wordWrap, sidebarWidth, diffMode }),
  });
}
