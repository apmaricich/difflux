/**
 * Pure sidebar model builder for the `difflux ui` two-pane view.
 *
 * No I/O and no ANSI escapes — the frame renderer adds all colors/bold in
 * phase 2. The model mirrors the current watch tree/diff view section order:
 * Staged (flat) → Modified (nested tree) → Untracked (nested tree).
 */

import { sanitizeForTerminal } from "./format.js";

/** Default tree indent (characters inserted after the angle/vertical glyph). */
const DEFAULT_INDENT = 3;

/**
 * Format line counts as plain text, mirroring format.js's colorized
 * formatLineCounts (which is not exported with its ANSI codes) so the model
 * stays ANSI-free.
 * @param {number} additions - Number of added lines.
 * @param {number} deletions - Number of deleted lines.
 * @returns {string} "(+A, -D)".
 */
function formatLineCounts(additions, deletions) {
  return `(+${additions}, -${deletions})`;
}

/**
 * Normalize one changed/untracked file entry into the internal tree record.
 * @param {{path: string, additions?: number, deletions?: number, untracked?: boolean}} file
 * @param {boolean} [untracked=false] - Mark the file as untracked.
 * @returns {{path: string, additions: number, deletions: number, untracked: boolean}}
 */
function toFileRecord(file, untracked = false) {
  return {
    path: sanitizeForTerminal(file.path),
    additions: file.additions ?? 0,
    deletions: file.deletions ?? 0,
    untracked: untracked || Boolean(file.untracked),
  };
}

/**
 * Build a nested directory structure from file records.
 * @param {Array<{path: string, additions: number, deletions: number, untracked?: boolean}>} files
 * @returns {Map<string, Map<string, object>|object>} Nested directory structure.
 */
function buildTree(files) {
  const root = new Map();

  for (const file of files) {
    const segments = file.path.split("/");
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
 * Append the sidebar model lines for one nested directory tree.
 * @param {Map<string, Map<string, object>|object>} directory - Nested directory structure.
 * @param {string} prefix - Current indentation prefix.
 * @param {number} indent - Number of characters inserted after the angle/vertical glyph.
 * @param {string} dirPath - Repo-relative path of this directory ("" at the root).
 * @param {Array<object>} out - Lines array to append to.
 */
function renderDirectoryLines(directory, prefix, indent, dirPath, out) {
  const entries = [...directory.entries()].sort(([left], [right]) => left.localeCompare(right));

  for (let index = 0; index < entries.length; index++) {
    const [name, children] = entries[index];
    const last = index === entries.length - 1;
    const connector = indent <= 0
      ? (last ? "└" : "├")
      : `${last ? "└" : "├"}${"─".repeat(indent - 1)} `;
    const childPrefix = prefix + (last ? " ".repeat(indent + 1) : `│${" ".repeat(indent)}`);

    if (!(children instanceof Map)) {
      if (children.untracked) {
        out.push({
          kind: "file",
          path: children.path,
          text: `${prefix}${connector}${name} (New)`,
          untracked: true,
        });
      } else {
        out.push({
          kind: "file",
          path: children.path,
          text: `${prefix}${connector}${name} ${formatLineCounts(children.additions, children.deletions)}`,
          additions: children.additions,
          deletions: children.deletions,
        });
      }
      continue;
    }

    const childDirPath = dirPath ? `${dirPath}/${name}` : name;
    out.push({
      kind: "dir",
      path: childDirPath,
      text: `${prefix}${connector}${name}/`,
    });
    renderDirectoryLines(children, childPrefix, indent, childDirPath, out);
  }
}

/**
 * Build the flat sidebar model for the `difflux ui` view.
 *
 * Pure function: returns an array of tagged lines (no ANSI, no I/O).
 * Section order mirrors the watch tree/diff view: Staged (flat, one line per
 * staged file, in `changedFiles` order) → Modified (nested tree of unstaged
 * files) → Untracked (nested tree). When nothing is changed or untracked,
 * returns a single `{ kind: "empty", text: "Working tree clean." }` line.
 *
 * @param {Array<{path: string, additions: number, deletions: number}>} [changedFiles] - Repo-relative changed files.
 * @param {Array<{path: string}>} [untrackedFiles] - Optional untracked files.
 * @param {Set<string>} [stagedSet] - Optional set of repo-relative paths currently staged in the index.
 * @param {{indent?: number}} [opts] - Model options (`indent` = tree indent, default 3).
 * @returns {Array<{kind: string, path?: string, text: string, additions?: number, deletions?: number, staged?: boolean, untracked?: boolean}>} Flat model lines.
 */
export function buildSidebarModel(changedFiles, untrackedFiles, stagedSet, opts = {}) {
  const { indent = DEFAULT_INDENT } = opts ?? {};
  const files = changedFiles ?? [];
  const untracked = untrackedFiles ?? [];

  const staged = [];
  const unstaged = [];
  if (stagedSet && stagedSet.size) {
    for (const file of files) {
      if (stagedSet.has(file.path)) {
        staged.push(file);
      } else {
        unstaged.push(file);
      }
    }
  } else {
    unstaged.push(...files);
  }

  const lines = [];

  if (staged.length) {
    lines.push({ kind: "header", text: "Staged:" });
    for (const file of staged) {
      const safePath = sanitizeForTerminal(file.path);
      const additions = file.additions ?? 0;
      const deletions = file.deletions ?? 0;
      lines.push({
        kind: "file",
        path: safePath,
        text: `${safePath} ${formatLineCounts(additions, deletions)}`,
        additions,
        deletions,
        staged: true,
      });
    }
  }

  if (unstaged.length) {
    lines.push({ kind: "header", text: "Modified:" });
    renderDirectoryLines(buildTree(unstaged.map((file) => toFileRecord(file))), "", indent, "", lines);
  }

  if (untracked.length) {
    lines.push({ kind: "header", text: "Untracked:" });
    renderDirectoryLines(buildTree(untracked.map((file) => toFileRecord(file, true))), "", indent, "", lines);
  }

  if (!lines.length) {
    return [{ kind: "empty", text: "Working tree clean." }];
  }

  return lines;
}

/**
 * Find the index of the file line for a repo-relative path. Only matches
 * `kind === "file"` lines (not dir/header/empty lines); returns -1 when no
 * file line matches. The query is sanitized the same way the model paths are.
 * @param {Array<object>} model - Model lines from buildSidebarModel.
 * @param {string} path - Repo-relative path to find.
 * @returns {number} Line index, or -1.
 */
export function findFileLineIndex(model, path) {
  if (!Array.isArray(model) || !path) return -1;
  const target = sanitizeForTerminal(path);
  for (let index = 0; index < model.length; index++) {
    const line = model[index];
    if (line.kind === "file" && line.path === target) return index;
  }
  return -1;
}

/**
 * Compute the sidebar's scroll offset that keeps the highlighted line visible
 * within the visible window, clamped to [0, max(0, model.length - visibleRows)].
 * When highlightedIndex is -1 (nothing highlighted) the offset is clamped to
 * the same range without panicking — the caller keeps the current offset
 * until the next highlight moves it. Pure function: no state, no I/O.
 * Never throws.
 * @param {Array<object>|null|undefined} model - Model lines from buildSidebarModel.
 * @param {number} highlightedIndex - Index of the highlighted line (or -1 when nothing is highlighted).
 * @param {number} visibleRows - Number of visible sidebar rows.
 * @param {number} offset - Current sidebar scroll offset.
 * @returns {number} New sidebar scroll offset, clamped to the valid range.
 */
export function sidebarOffsetFor(model, highlightedIndex, visibleRows, offset) {
  const length = Array.isArray(model) ? model.length : 0;
  const rows = Number.isFinite(Number(visibleRows)) && Number(visibleRows) >= 1
    ? Math.floor(Number(visibleRows))
    : 1;
  const maxOffset = Math.max(0, length - rows);
  const parsed = Number(offset);
  const base = Number.isFinite(parsed) ? Math.min(Math.max(0, Math.floor(parsed)), maxOffset) : 0;
  if (length === 0 || !Number.isInteger(highlightedIndex) || highlightedIndex < 0) {
    return base;
  }
  const index = Math.min(highlightedIndex, length - 1);
  let next;
  if (index < base) {
    next = index;
  } else if (index >= base + rows) {
    next = index - rows + 1;
  } else {
    next = base;
  }
  return Math.min(Math.max(0, next), maxOffset);
}
