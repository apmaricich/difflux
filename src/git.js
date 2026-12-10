/**
 * Git operations for Difflux.
 * Executes git commands and parses their output.
 */

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
 * List untracked files in the working tree, filtered to the target path.
 * @param {string} target - Repo-relative POSIX path ("" for the repo root).
 * @param {string} cwd - Working directory.
 * @returns {Promise<Array<{path: string}>>} Array of untracked file entries.
 *   Returns an empty array if none or on error.
 */
export async function listUntrackedFiles(target, cwd) {
  const args = ["ls-files", "-o", "--exclude-standard", "-z"];
  try {
    const output = await runGit(args, cwd);
    const files = output
      .split("\0")
      .filter(Boolean)
      .map((path) => ({ path }));
    if (!target) return files;
    return files.filter(
      ({ path }) => path === target || path.startsWith(`${target}/`),
    );
  } catch {
    return [];
  }
}

/**
 * Build synthetic diff blocks for untracked files.
 * @param {string} target - Repo-relative POSIX path ("" for the repo root).
 * @param {string} cwd - Working directory.
 * @param {function} [ignoreFn] - Optional predicate; return true to skip a file.
 * @returns {Promise<{files: Array<{path: string, additions: number, kind: "text"|"binary"|"empty"}>, blocks: string}>}
 */
export async function buildUntrackedDiffBlocks(target, cwd, ignoreFn = () => false) {
  const untracked = await listUntrackedFiles(target, cwd);
  const files = [];
  const chunks = [];

  for (const { path } of untracked) {
    if (ignoreFn(path)) continue;
    let content;
    try {
      content = await readFile(join(cwd, path));
    } catch {
      continue; // file disappeared or is unreadable — skip silently
    }

    const isBinary = content.includes("\0");
    const text = content.toString("utf-8");
    let kind;
    let lineCount;
    if (isBinary) {
      kind = "binary";
      lineCount = 0;
    } else {
      const lines = text.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      lineCount = lines.length;
      kind = lineCount === 0 ? "empty" : "text";
    }

    files.push({ path, additions: kind === "text" ? lineCount : 0, kind });

    if (kind === "text") {
      const lines = text.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      const body = lines.map((l) => `+${l}`).join("\n");
      chunks.push([
        `diff --git a/${path} b/${path}`,
        "--- /dev/null",
        `+++ b/${path}`,
        `@@ -0,0 +1,${lineCount} @@`,
        body,
      ].join("\n"));
    } else if (kind === "binary") {
      chunks.push([
        `diff --git a/${path} b/${path}`,
        "--- /dev/null",
        `+++ b/${path}`,
        "@@ -0,0 +1,0 @@",
        `\\ Binary file (${content.length} bytes)`,
      ].join("\n"));
    } else {
      chunks.push([
        `diff --git a/${path} b/${path}`,
        "--- /dev/null",
        `+++ b/${path}`,
        "@@ -0,0 +1,0 @@",
        "\\ (empty file)",
      ].join("\n"));
    }
  }

  return { files, blocks: chunks.join("\n\n") };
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
 * Check whether any changes are staged in the index.
 * Uses `git status --porcelain --untracked-files=no`: lines whose first
 * character is non-space have at least one staged component (`M `, `A `,
 * `R `, ...); unstaged worktree-only changes start with a space (` M`) and
 * are excluded; untracked files are hidden by the flag.
 * @param {string} cwd - Working directory.
 * @returns {Promise<boolean>} True when at least one staged change exists.
 * @throws {Error} When the git command fails (e.g. cwd is not a git repo).
 */
export async function hasStagedChanges(cwd) {
  const output = await runGit(["status", "--porcelain", "--untracked-files=no"], cwd);
  for (const line of output.split("\n")) {
    if (line.trim() !== "" && line.charAt(0) !== " ") {
      return true;
    }
  }
  return false;
}

/**
 * Commit changes with the given message. When nothing is staged, all changes
 * (modified, added, deleted, untracked) are staged via `git add --all` before
 * committing; when something is already staged, only the staged changes are
 * committed — unstaged and untracked files are left untouched.
 * @param {string} cwd - Working directory.
 * @param {string} message - Commit message.
 * @returns {Promise<string>} stdout from the commit.
 */
export async function commitChanges(cwd, message) {
  if (!(await hasStagedChanges(cwd))) {
    await runGit(["add", "--all"], cwd);
  }
  return runGit(["commit", "-m", message], cwd);
}

/**
 * Stage a single file into the index (adds/modifies/deletes, including untracked files).
 * Does not commit.
 * @param {string} cwd - Working directory.
 * @param {string} path - Repo-relative path (relative to cwd).
 * @returns {Promise<string>} stdout from the add.
 */
export async function stagePath(cwd, path) {
  return runGit(["add", "--", path], cwd);
}

/**
 * Stage all tracked changes (including deletions) and untracked files.
 * Does not commit.
 * @param {string} cwd - Working directory.
 * @returns {Promise<string>} stdout from the add.
 */
export async function stageAll(cwd) {
  return runGit(["add", "--all"], cwd);
}

/**
 * List the paths of files currently staged in the index.
 * Uses `git diff --cached --name-only -z`, which lists every staged path
 * (staged additions, modifications, deletions, renames) relative to the
 * repository root-relative paths from the watcher's cwd.
 * Returns a Set of repo-relative paths. Failures degrade to an empty Set
 * (never throws) so the watch refresh path can ignore transient git errors.
 * @param {string} target - Target path filter ("" for no filter).
 * @param {string} cwd - Working directory.
 * @returns {Promise<Set<string>>} Repo-relative paths of staged files.
 */
export async function listStagedFiles(target, cwd) {
  try {
    const args = ["diff", "--cached", "--name-only", "-z", "--", target || "."];
    const output = await runGit(args, cwd);
    return new Set(output.split("\0").filter(Boolean));
  } catch {
    return new Set();
  }
}
