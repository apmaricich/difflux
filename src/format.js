/**
 * Output formatting for Difflux.
 * Converts raw git diff output into readable, colorized terminal output.
 */

import { ANSI } from "./constants.js";

/**
 * Sanitize text for terminal display by removing ANSI codes and control chars.
 * @param {string} text - Raw text.
 * @returns {string} Sanitized text.
 */
export function sanitizeForTerminal(text) {
  if (!text) return text;
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

/**
 * Format line counts with color.
 * @param {number} additions - Number of added lines.
 * @param {number} deletions - Number of deleted lines.
 * @returns {string} Formatted line count string.
 */
export function formatLineCounts(additions, deletions) {
  return `(${ANSI.GREEN}+${additions}${ANSI.RESET}, ${ANSI.RED}-${deletions}${ANSI.RESET})`;
}

/**
 * Parse git diff hunks from raw lines.
 * @param {string[]} lines - Raw diff lines.
 * @returns {Array<{oldStart: number, oldCount: number, newStart: number, newCount: number, lines: string[]}>}
 */
function parseHunks(lines) {
  const hunks = [];
  let currentHunk = null;

  for (const line of lines) {
    // Detect hunk header: @@ -old_start,old_count +new_start,new_count @@
    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    if (hunkMatch) {
      if (currentHunk) {
        hunks.push(currentHunk);
      }
      // Hunk header: @@ -oldStart,oldCount +newStart,newCount @@
      currentHunk = {
        oldStart: Number.parseInt(hunkMatch[1], 10),
        // eslint-disable-next-line no-magic-numbers
        oldCount: hunkMatch[2] ? Number.parseInt(hunkMatch[2], 10) : 1,
        // eslint-disable-next-line no-magic-numbers
        newStart: Number.parseInt(hunkMatch[3], 10),
        // eslint-disable-next-line no-magic-numbers
        newCount: hunkMatch[4] ? Number.parseInt(hunkMatch[4], 10) : 1,
        lines: [],
      };
    } else if (currentHunk) {
      currentHunk.lines.push(line);
    }
  }

  if (currentHunk) {
    hunks.push(currentHunk);
  }

  return hunks;
}

/**
 * Format a single diff file with color, line numbers, and hunk elision.
 * @param {string} file - Raw diff content for one file.
 * @returns {string} Formatted file diff.
 */
function formatFile(file) {
  const lines = file.split(/\r?\n/);
  const rawHeader = lines[0].replace(/^diff --git /, "");

  // Extract display path (use b/ path for renames)
  const headerMatch = rawHeader.match(/^a\/([^ ]+) b\/([^ ]+)/);
  // eslint-disable-next-line no-magic-numbers
  const displayPath = headerMatch ? `./${headerMatch[2]}` : `./${rawHeader}`;

  // Count additions and deletions
  const additions = lines.filter(
    (line) => line.startsWith("+") && !line.startsWith("+++"),
  ).length;
  const deletions = lines.filter(
    (line) => line.startsWith("-") && !line.startsWith("---"),
  ).length;

  // Filter to just hunk lines (remove git metadata)
  const hunkLines = lines
    .slice(1)
    .filter(
      (line) =>
        !line.startsWith("index ") &&
        !line.startsWith("--- ") &&
        !line.startsWith("+++ "),
    );

  // Parse hunks: split on @@ headers
  const hunks = parseHunks(hunkLines);

  // Format header: ● path +stats
  const header = `${ANSI.BOLD}● ${displayPath}${ANSI.RESET} ${formatLineCounts(additions, deletions)}`;

  // Format each hunk with an anchor header, line numbers, and a gap
  // marker between distant hunks.
  const hunkBlocks = [];
  hunks.forEach((hunk, hunkIndex) => {
    // Show a gap marker in the unchanged region before this hunk when the
    // hunks are separated by 3+ unchanged lines.
    const blockLines = [];
    if (hunkIndex > 0) {
      const prevHunk = hunks[hunkIndex - 1];
      const gap = hunk.oldStart - (prevHunk.oldStart + prevHunk.oldCount);
      // Show the marker when hunks are separated by 3+ unchanged lines
      // eslint-disable-next-line no-magic-numbers
      if (gap > 2) {
        blockLines.push(
          `${ANSI.DIM}\u00b7\u00b7\u00b7 ${gap} unchanged lines \u00b7\u00b7\u00b7${ANSI.RESET}`,
        );
      }
    }

    // Anchor line: dim @@ -oldStart,oldCount +newStart,newCount @@
    const anchor = `${ANSI.DIM}@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@${ANSI.RESET}`;

    // Determine max line number for padding
    const maxLine = Math.max(
      hunk.oldStart + hunk.oldCount,
      hunk.newStart + hunk.newCount,
    );
    const padWidth = String(maxLine).length;

    let oldLine = hunk.oldStart;
    let newLine = hunk.newStart;
    const formattedLines = hunk.lines.map((line) => {
      // "\\ No newline at end of file" is metadata, not a content line
      if (line.startsWith("\\ No newline")) {
        return `${ANSI.DIM}${line}${ANSI.RESET}`;
      }
      if (line.startsWith("+")) {
        const lineNum = String(newLine).padStart(padWidth);
        newLine++;
        return `${lineNum}  ${ANSI.GREEN}+${line.slice(1)}${ANSI.RESET}`;
      }
      if (line.startsWith("-")) {
        const lineNum = String(oldLine).padStart(padWidth);
        oldLine++;
        return `${lineNum}  ${ANSI.RED}-${line.slice(1)}${ANSI.RESET}`;
      }
      // Context line: show new line number
      const lineNum = String(newLine).padStart(padWidth);
      oldLine++;
      newLine++;
      return `${lineNum}  ${line}`;
    });

    hunkBlocks.push([...blockLines, anchor, ...formattedLines].join("\n"));
  });

  return [header, ...hunkBlocks].join("\n\n");
}

/**
 * Format complete git diff output with color and structure.
 * @param {string} diff - Raw git diff output.
 * @returns {string} Formatted, colorized diff.
 */
export function formatDiffOutput(diff) {
  if (!diff) {
    return diff;
  }

  // Sanitize raw git output before parsing or displaying
  const sanitized = sanitizeForTerminal(diff);

  const files = sanitized
    .split(/^diff --git /m)
    .slice(1)
    .map((file) => file.replace(/^\r?\n/, "").replace(/\r?\n+$/, ""));

  return files
    .map(formatFile)
    .join("\n\n\n") + (files.length ? "\n" : "");
}

/**
 * Build a directory tree structure from changed files.
 * @param {Array<{path: string, additions: number, deletions: number}>} changedFiles
 * @returns {Map} Nested directory structure.
 */
function buildTree(changedFiles) {
  const root = new Map();

  for (const file of changedFiles) {
    // Sanitize repo-controlled paths before display
    const segments = sanitizeForTerminal(file.path).split("/");
    const name = segments.pop();
    let directory = root;

    for (const segment of segments) {
      if (!directory.has(segment)) {
        directory.set(segment, new Map());
      }
      directory = directory.get(segment);
    }

    directory.set(name, file);
  }

  return root;
}

/**
 * Render a directory tree structure as formatted text.
 * @param {Map} directory - Nested directory structure.
 * @param {string} prefix - Current indentation prefix.
 * @returns {string[]} Formatted lines.
 */
function renderDirectory(directory, prefix) {
  return [...directory.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, children], index, entries) => {
      const last = index === entries.length - 1;
      const connector = last ? "└── " : "├── ";
      const childPrefix = prefix + (last ? "    " : "│   ");

      if (!(children instanceof Map)) {
        return `${prefix}${connector}${name} ${formatLineCounts(children.additions, children.deletions)}`;
      }

      return [
        `${prefix}${connector}${name}/`,
        ...renderDirectory(children, childPrefix),
      ];
    })
    .flat();
}

/**
 * Format changed files as a directory tree with addition/deletion counts.
 * @param {Array<{path: string, additions: number, deletions: number}>} changedFiles
 * @param {Array<{path: string}>} [untrackedFiles] - Optional list of untracked files.
 * @returns {string} Formatted tree output.
 */
export function formatTreeOutput(changedFiles, untrackedFiles) {
  if (!changedFiles.length) {
    if (untrackedFiles && untrackedFiles.length) {
      const untrackedRoot = buildTree(
        untrackedFiles.map((f) => ({ ...f, additions: 0, deletions: 0 })),
      );
      return [
        "Untracked:",
        ".",
        ...renderUntracked(untrackedRoot, ""),
      ].join("\n");
    }
    return "Working tree clean.";
  }

  const changedRoot = buildTree(changedFiles);
  let output = [".", ...renderDirectory(changedRoot, "")].join("\n");

  if (untrackedFiles && untrackedFiles.length) {
    const untrackedRoot = buildTree(
      untrackedFiles.map((f) => ({ ...f, additions: 0, deletions: 0 })),
    );
    output = [
      "Modified:",
      output,
      "",
      "Untracked:",
      ".",
      ...renderUntracked(untrackedRoot, ""),
    ].join("\n");
  }

  return output;
}

/**
 * Render untracked files in tree format with (New) labels.
 * @param {Map} directory - Nested directory structure.
 * @param {string} prefix - Current indentation prefix.
 * @returns {string[]} Formatted lines.
 */
function renderUntracked(directory, prefix) {
  return [...directory.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, children], index, entries) => {
      const last = index === entries.length - 1;
      const connector = last ? "└── " : "├── ";
      const childPrefix = prefix + (last ? "    " : "│   ");

      if (!(children instanceof Map)) {
        return `${prefix}${connector}${name} (New)`;
      }

      return [
        `${prefix}${connector}${name}/`,
        ...renderUntracked(children, childPrefix),
      ];
    })
    .flat();
}

/**
 * Generate help text for the CLI.
 * @returns {string} Help text.
 */
export function formatHelp() {
  return `Usage:
  difflux [path]
  difflux tree [path]
  difflux --watch [path]
  difflux tree --watch [path]
  difflux --help

Commands:
  tree  Show changed files in a tree with additions and deletions

Options:
  --watch        Watch for changes and refresh live
  --interval=N   Poll interval in milliseconds (default: 1000, max: 60000)
  --context=N    Number of context lines in diff (default: 0, max: 100)
  --config=PATH  Path to config file (default: ~/.config/difflux/config.json)

Arguments:
  path  Optional path within the current directory to inspect

Config file:
  Difflux reads settings from ~/.config/difflux/config.json. Available settings:
    { "context": 3 }  // default context lines (0-100)
  CLI flags override config file values.

Keyboard shortcuts (watch mode):
  q         Quit
  r         Refresh (keep scroll position)
  k         Scroll up
  j         Scroll down
  g         Jump to top
  G         Jump to bottom
  Page Up   Scroll up one page
  Page Down Scroll down one page

Examples:
  difflux
  difflux src
  difflux --context=3 src
  difflux --watch
  difflux --watch src
  difflux tree
  difflux tree --watch
  difflux tree --watch src
`;
}
