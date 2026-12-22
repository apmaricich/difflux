#!/usr/bin/env node
/**
 * Difflux — A clear, live view of changes made in a Git repository.
 *
 * Shows a colored diff between HEAD and the working tree, with optional
 * live watch mode and directory tree view of changed files.
 */

import { parseArgs } from "./src/cli.js";
import { runGit, buildDiffArgs, buildNumstatArgs, parseNumstatOutput, listUntrackedFiles, listFileStatus, buildUntrackedDiffBlocks } from "./src/git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./src/ignore.js";
import { formatDiffOutput, formatTreeOutput, formatHelp } from "./src/format.js";
import { runWatch } from "./src/watch.js";
import { runUi } from "./src/ui.js";
import { renderWrappedOutput } from "./src/wordwrap.js";
import { getTerminalDimensions, padFilledLinesToWidth } from "./src/terminal.js";

async function main() {
  try {
    const {
      currentDir,
      command,
      relativeTarget,
      isHelpRequested,
      isWatchMode,
      intervalMs,
      contextLines,
      hScrollStep,
      treeIndent,
      syntaxHighlight,
      highlight,
      diffMode,
      typewriterCursor,
      sidebarWidth,
      wordWrap,
    } = parseArgs(process.argv);

    if (isHelpRequested) {
      process.stdout.write(`${formatHelp()}`);
      return;
    }

    if (command === "ui") {
      await runUi(currentDir, relativeTarget, intervalMs, contextLines, hScrollStep, treeIndent, syntaxHighlight, highlight, typewriterCursor, wordWrap, sidebarWidth, diffMode);
      return;
    }

    if (isWatchMode) {
      await runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep, treeIndent, syntaxHighlight, highlight, typewriterCursor, wordWrap, diffMode);
      return;
    }

    if (command === "tree") {
      const [output, untracked] = await Promise.all([
        runGit(buildNumstatArgs(relativeTarget), currentDir),
        listUntrackedFiles(relativeTarget, currentDir),
      ]);
      const changedFiles = parseNumstatOutput(output);
      const treeOutput = formatTreeOutput(changedFiles, untracked, treeIndent);
      // One-shot output wraps to the terminal width only when stdout is a TTY;
      // piped output stays raw.
      const wrappedTree = wordWrap && process.stdout.isTTY
        ? renderWrappedOutput(treeOutput, getTerminalDimensions().cols)
        : treeOutput;
      process.stdout.write(`${wrappedTree}\n`);
      return;
    }

    const [diff, statusMap] = await Promise.all([
      runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
      listFileStatus(relativeTarget, currentDir),
    ]);
    const ignoreFn = createIgnoreFunction(currentDir, readIgnorePatterns(currentDir));
    const untracked = await buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn);
    for (const f of untracked.files) statusMap.set(f.path, "A");
    const diffOutput = formatDiffOutput(diff, statusMap, untracked, syntaxHighlight, highlight, diffMode);
    // One-shot output wraps and fills to the terminal width only when stdout
    // is a TTY; piped output stays raw.
    if (process.stdout.isTTY) {
      const cols = getTerminalDimensions().cols;
      const rendered = wordWrap ? renderWrappedOutput(diffOutput, cols) : diffOutput;
      process.stdout.write(padFilledLinesToWidth(rendered, cols));
    } else {
      process.stdout.write(diffOutput);
    }
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}

main();
