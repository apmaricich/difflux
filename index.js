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
      hunkDisplay,
      typewriterCursor,
    } = parseArgs(process.argv);

    if (isHelpRequested) {
      process.stdout.write(`${formatHelp()}`);
      return;
    }

    if (isWatchMode) {
      await runWatch(currentDir, relativeTarget, command, intervalMs, contextLines, hScrollStep, treeIndent, hunkDisplay, typewriterCursor);
      return;
    }

    if (command === "tree") {
      const [output, untracked] = await Promise.all([
        runGit(buildNumstatArgs(relativeTarget), currentDir),
        listUntrackedFiles(relativeTarget, currentDir),
      ]);
      const changedFiles = parseNumstatOutput(output);
      process.stdout.write(`${formatTreeOutput(changedFiles, untracked, treeIndent)}\n`);
      return;
    }

    const [diff, statusMap] = await Promise.all([
      runGit(buildDiffArgs(relativeTarget, contextLines), currentDir),
      listFileStatus(relativeTarget, currentDir),
    ]);
    const ignoreFn = createIgnoreFunction(currentDir, readIgnorePatterns(currentDir));
    const untracked = await buildUntrackedDiffBlocks(relativeTarget, currentDir, ignoreFn);
    for (const f of untracked.files) statusMap.set(f.path, "A");
    process.stdout.write(formatDiffOutput(diff, statusMap, untracked, hunkDisplay));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}

main();
