/**
 * Git operations for Difflux.
 * Executes git commands and parses their output.
 */

import { execFile } from "node:child_process";
import {
  GIT_NO_COLOR,
  GIT_NO_EXT_DIFF,
  GIT_NO_RENAMES,
  GIT_NUMSTAT,
  GIT_SEPARATOR,
} from "./constants.js";

/**
 * Execute a git command asynchronously.
 * @param {string[]} args - Git command arguments.
 * @param {string} cwd - Working directory.
 * @returns {Promise<string>} stdout from the command.
 */
export function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd }, (err, stdout, stderr) => {
      const isDiff = args[0] === "diff";
      // Exit code 1 from git diff means "no changes" — treat as success.
      // Any other git command treats a non-zero exit as an error.
      if (err && !(isDiff && err.code === 1)) {
        reject(new Error(stderr.trim() || err.message));
      } else {
        resolve(stdout);
      }
    });
  });
}

/**
 * Build git diff arguments for the unified diff view.
 * @param {string} target - Target path (relative to cwd).
 * @param {number} [contextLines] - Number of context lines (default: 0).
 * @returns {string[]} Git command arguments.
 */
export function buildDiffArgs(target, contextLines) {
  return [
    "diff",
    `--unified=${contextLines ?? 0}`,
    GIT_NO_COLOR,
    GIT_NO_EXT_DIFF,
    "HEAD",
    "--",
    target || ".",
  ];
}

/**
 * Build git diff arguments for the numstat (changed files) view.
 * @param {string} target - Target path (relative to cwd).
 * @returns {string[]} Git command arguments.
 */
export function buildNumstatArgs(target) {
  return [
    "diff",
    GIT_NUMSTAT,
    GIT_NO_COLOR,
    GIT_NO_RENAMES,
    GIT_NO_EXT_DIFF,
    GIT_SEPARATOR,
    "HEAD",
    "--",
    target || ".",
  ];
}

/**
 * Parse git numstat output into structured file change records.
 * @param {string} output - Raw numstat output.
 * @returns {Array<{additions: number, deletions: number, path: string}>}
 */
export function parseNumstatOutput(output) {
  return output
    .split("\0")
    .filter(Boolean)
    .map((record) => {
      const [additions, deletions, ...pathParts] = record.split("\t");
      const addCount = additions === "-" ? 0 : Number.parseInt(additions, 10);
      const delCount = deletions === "-" ? 0 : Number.parseInt(deletions, 10);
      // Exclude binary files (which show "-" for additions/deletions) from the output
      if (additions === "-" || deletions === "-") {
        return null;
      }
      return {
        additions: addCount,
        deletions: delCount,
        path: pathParts.join("\t"),
      };
    })
    .filter((f) => f !== null);
}


/**
 * List per-file status for the working tree vs HEAD.
 * @param {string} target - Target path (relative to cwd).
 * @param {string} cwd - Working directory.
 * @returns {Promise<Map<string, string>>} Map of path -> first-letter status
 *   (M/A/D/R/C/T/...). For renames/copies, the key is the new (b/) path.
 *   Returns an empty Map on error.
 */
export async function listFileStatus(target, cwd) {
  try {
    const output = await runGit(
      ["diff", "--name-status", "-z", "HEAD", "--", target || "."],
      cwd,
    );
    const tokens = output.split("\0").filter(Boolean);
    const status = new Map();
    let i = 0;
    while (i < tokens.length) {
      const code = tokens[i++];
      const letter = code.charAt(0);
      if (letter === "R" || letter === "C") {
        i++; // old path (unused)
        const newPath = tokens[i++];
        if (newPath) status.set(newPath, letter);
      } else {
        const path = tokens[i++];
        if (path) status.set(path, letter);
      }
    }
    return status;
  } catch {
    return new Map();
  }
}

/**
 * Get the most recent commit message.
 * @param {string} cwd - Working directory.
 * @returns {Promise<string>} The commit message, or empty string if no commits.
 */
export async function getLatestCommitMessage(cwd) {
  try {
    const output = await runGit(["log", "-1", "--format=%s"], cwd);
    return output.trim();
  } catch {
    return "";
  }
}

/**
 * List untracked files in the working tree.
 * @param {string} cwd - Working directory.
 * @returns {Promise<string[]>} Array of untracked file paths, or empty array if none.
 */
export async function listUntrackedFiles(cwd) {
  const args = ["ls-files", "-o", "--exclude-standard", "-z"];
  try {
    const output = await runGit(args, cwd);
    return output
      .split("\0")
      .filter(Boolean)
      .map((path) => ({ path }));
  } catch {
    return [];
  }
}

/**
 * Get the current branch name.
 * @param {string} cwd - Working directory.
 * @returns {Promise<string>} The trimmed branch name. Returns "(detached)" when the
 *   HEAD is detached or has no commits, and "(unknown)" on any command failure.
 */
export async function getCurrentBranch(cwd) {
  try {
    const output = await runGit(["branch", "--show-current"], cwd);
    const branch = output.trim();
    return branch === "" ? "(detached)" : branch;
  } catch {
    return "(unknown)";
  }
}

/**
 * Stage all changes (including untracked files) and commit with the given message.
 * @param {string} cwd - Working directory.
 * @param {string} message - Commit message.
 * @returns {Promise<string>} stdout from the commit.
 */
export async function commitChanges(cwd, message) {
  await runGit(["add", "--all"], cwd);
  return runGit(["commit", "-m", message], cwd);
}
