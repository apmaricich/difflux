/**
 * Watch mode for Difflux.
 * Monitors a directory for changes and refreshes the diff view live.
 */

import { DEFAULT_TREE_INDENT } from "./session-helpers.js";
import { createSession } from "./session-core.js";
import { getTerminalDimensions, renderWatchFrame } from "./terminal.js";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, getLatestCommitMessage, getCurrentBranch, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks, listStagedFiles } from "./git.js";
import { formatDiffBody, formatDiffSummary, formatTreeOutput, formatTreeSummary } from "./format.js";

/**
 * Create and manage a watch mode session. Delegates the interactive session
 * to the shared core (src/session-core.js) — the view adapter carries the
 * watch-specific diff/tree fetch and rendering.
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
 * @param {string} [diffMode="grouped"] - Hunk line ordering within a block: "grouped" (the default) renders all deletions in old-line order, then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines. Trailing metadata lines render after the block in both modes. Ignored in tree view.
 */
export async function runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep = 1, treeIndent = DEFAULT_TREE_INDENT, syntaxHighlight = true, highlight = "lineBG", typewriterCursor = false, wordWrap = false, diffMode = "grouped") {
  const adapter = {
    isTree: command === "tree",
    mainCols: () => getTerminalDimensions().cols,
    buildContent: async ({ ignoreFn }) => {
      const [commitMessage, branchName] = await Promise.all([getLatestCommitMessage(currentDir), getCurrentBranch(currentDir)]);
      if (command === "tree") {
        const [output, untracked, stagedSet] = await Promise.all([
          runGit(buildNumstatArgs(relativeTarget), currentDir),
          listUntrackedFiles(relativeTarget, currentDir),
          listStagedFiles(relativeTarget, currentDir),
        ]);
        const changedFiles = parseNumstatOutput(output);
        return { content: formatTreeOutput(changedFiles, untracked, treeIndent, stagedSet), summary: formatTreeSummary(changedFiles, untracked), commitMessage, branchName };
      }
      const [output, statusMap, stagedSet] = await Promise.all([
        runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
        listFileStatus(relativeTarget, currentDir),
        listStagedFiles(relativeTarget, currentDir),
      ]);
      const untracked = await buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn);
      for (const f of untracked.files) statusMap.set(f.path, "A");
      return { content: formatDiffBody(output, statusMap, untracked, stagedSet, syntaxHighlight, highlight, diffMode), summary: formatDiffSummary(output, untracked), commitMessage, branchName };
    },
    renderFrame: (frame) => {
      renderWatchFrame(frame.content, frame.scrollState, frame.commitMessage, frame.summary, frame.folderName, frame.branchName, frame.notice, frame.searchArg, { wrap: wordWrap, mode: frame.mode, selection: frame.selection, attachedTitle: frame.attachedTitle, attachedStatus: frame.attachedStatus, attachedContextPct: frame.attachedContextPct, attachedSubagents: frame.attachedSubagents, attachedUpdatedAt: frame.attachedUpdatedAt, permissionRequests: frame.permissionRequests, formRequests: frame.formRequests, now: frame.now, dot: frame.dot });
    },
  };

  return createSession({
    currentDir,
    relativeTarget,
    intervalMs,
    hScrollStep,
    treeIndent,
    typewriterCursor,
    wordWrap,
    view: adapter,
  });
}
