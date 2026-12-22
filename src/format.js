/**
 * Output formatting for Difflux.
 * Converts raw git diff output into readable, colorized terminal output.
 */

import { ANSI } from "./constants.js";
import { detectLanguage, highlightLine } from "./highlight.js";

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
 * Count additions and deletions in a raw per-file diff block.
 * @param {string} file - Raw diff content for one file.
 * @returns {{additions: number, deletions: number}}
 */
function countChanges(file) {
  const lines = file.split(/\r?\n/);
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.startsWith("+") && !line.startsWith("+++")) additions++;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

/**
 * Extract the raw path from a parsed per-file diff block.
 * Uses the b/ path for renames; falls back to the raw header text when the
 * header line does not parse as a git header.
 * @param {string} file - Raw per-file diff block.
 * @returns {string} Raw path (or raw header text).
 */
function pathFromDiffBlock(file) {
  const lines = file.split(/\r?\n/);
  const rawHeader = lines[0].replace(/^diff --git /, "");
  const headerMatch = rawHeader.match(/^a\/([^ ]+) b\/([^ ]+)/);
  // eslint-disable-next-line no-magic-numbers
  return headerMatch ? headerMatch[2] : rawHeader;
}

/**
 * Render a collapsed one-line staged-file summary. The marker carries the
 * trailing space, mirroring formatFile's header marker ("M ", "A ", "D ",
 * or "" when the file's status is unknown or the file is untracked). Paths
 * are sanitized before display.
 * @param {{marker?: string, rawPath: string, additions: number, deletions: number}} options
 * @returns {string} Rendered collapsed line.
 */
function renderStagedLine({ marker = "", rawPath, additions, deletions }) {
  const safeMarker = sanitizeForTerminal(marker ?? "");
  const safePath = sanitizeForTerminal(rawPath);
  return `${ANSI.BOLD}● ${safeMarker}./${safePath}${ANSI.RESET} ${formatLineCounts(additions, deletions)} ${ANSI.DIM}(staged)${ANSI.RESET}`;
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
 * @param {Map<string, string>} [statusMap] - Optional path -> status letter map.
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode; when false, output is identical to the pre-highlighting grouped rendering.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG" colors the gutter numbers red/green per side; "gutterBG" fills the whole gutter region with a solid red/green background; "lineBG" (the default) fills the whole line (gutter + code) with a subtle dark red/green background. Ignored when syntaxHighlight is false.
 * @param {string} [diffMode="grouped"] - Line ordering within a block: "grouped" (the default) renders all deletions in old-line order, then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines. Trailing metadata lines render after the block in both modes.
 * @returns {string} Formatted file diff.
 */
function formatFile(file, statusMap, syntaxHighlight = true, highlight = "lineBG", diffMode = "grouped") {
  const lines = file.split(/\r?\n/);

  // Extract display path (use b/ path for renames)
  const rawPath = pathFromDiffBlock(file);
  const displayPath = `./${rawPath}`;
  const lang = syntaxHighlight ? detectLanguage(rawPath) : null;

  // Status marker for the header (e.g. "M", "A", "D", "R")
  const status = statusMap?.get(rawPath);
  const marker = status ? `${status} ` : "";

  const { additions, deletions } = countChanges(file);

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

  // Format header: ● status path +stats
  const header = `${ANSI.BOLD}● ${marker}${displayPath}${ANSI.RESET} ${formatLineCounts(additions, deletions)}`;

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

    // Build typed records in diff order: context / deletion / addition / metadata.
    const records = [];
    for (const line of hunk.lines) {
      if (line.startsWith("\\")) {
        records.push({ type: "metadata", text: line });
      } else if (line.startsWith("+")) {
        records.push({ type: "addition", text: line.slice(1), newLine: newLine++ });
      } else if (line.startsWith("-")) {
        records.push({ type: "deletion", text: line.slice(1), oldLine: oldLine++ });
      } else {
        // Context line: strip the leading diff marker space.
        const text = line.startsWith(" ") ? line.slice(1) : line;
        records.push({ type: "context", text, oldLine: oldLine++, newLine: newLine++ });
      }
    }

    // Gutter: <old> │ <new>  <content>, columns padded to padWidth. A missing
    // number is an em dash, left-padded to padWidth.
    const gutter = (oldCol, newCol) => `${oldCol} \u2502 ${newCol}  `;
    const pad = (value) => String(value).padStart(padWidth);
    const missing = () => "\u2014".padStart(padWidth);

    const renderContext = (rec) => {
      const code = syntaxHighlight ? highlightLine(rec.text, lang) : rec.text;
      return `${gutter(pad(rec.oldLine), pad(rec.newLine))}${code}`;
    };
    // Re-assert the subtle line fill after every inner reset (highlightLine's
    // class colors end with a RESET), so the fill survives across the whole
    // gutter + code region. The trailing RESET emitted after the code is left
    // untouched, so the fill ends at the end of the line.
    const wrapLineInFill = (line, fill) => `${fill}${line}${ANSI.RESET}`;
    // Paired and unpaired deletions/additions render identically: the paired
    // case is two of these lines (deletion first, then addition).
    const renderDeletion = (deletion) => {
      const code = syntaxHighlight ? highlightLine(deletion.text, lang) : deletion.text;
      if (!syntaxHighlight) {
        return `${gutter(pad(deletion.oldLine), missing())}${ANSI.RED}${code}${ANSI.RESET}`;
      }
      if (highlight === "lineNumberFG") {
        return `${gutter(ANSI.RED + pad(deletion.oldLine) + ANSI.RESET, missing())}${code}`;
      }
      if (highlight === "gutterBG") {
        const gutterRegion = gutter(pad(deletion.oldLine), missing());
        return `${ANSI.BG_RED}${ANSI.FG_BLACK}${gutterRegion}${ANSI.RESET}${code}`;
      }
      const filled = `${gutter(pad(deletion.oldLine), missing())}${code.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.BG_RED_SUBTLE}`)}`;
      return wrapLineInFill(filled, ANSI.BG_RED_SUBTLE);
    };
    const renderAddition = (addition) => {
      const code = syntaxHighlight ? highlightLine(addition.text, lang) : addition.text;
      if (!syntaxHighlight) {
        return `${gutter(missing(), pad(addition.newLine))}${ANSI.GREEN}${code}${ANSI.RESET}`;
      }
      if (highlight === "lineNumberFG") {
        return `${gutter(missing(), ANSI.GREEN + pad(addition.newLine) + ANSI.RESET)}${code}`;
      }
      if (highlight === "gutterBG") {
        const gutterRegion = gutter(missing(), pad(addition.newLine));
        return `${ANSI.BG_GREEN}${ANSI.FG_BLACK}${gutterRegion}${ANSI.RESET}${code}`;
      }
      const filled = `${gutter(missing(), pad(addition.newLine))}${code.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.BG_GREEN_SUBTLE}`)}`;
      return wrapLineInFill(filled, ANSI.BG_GREEN_SUBTLE);
    };
    const renderPair = (deletion, addition) => [renderDeletion(deletion), renderAddition(addition)];
    const renderMetadata = (meta) => `${ANSI.DIM}${meta.text}${ANSI.RESET}`;

    const formattedLines = [];
    let current = null;

    const flushBlock = () => {
      if (!current) return;
      if (diffMode === "grouped") {
        for (const deletion of current.deletions) {
          formattedLines.push(renderDeletion(deletion));
        }
        for (const addition of current.additions) {
          formattedLines.push(renderAddition(addition));
        }
      } else {
        const pairs = Math.min(current.deletions.length, current.additions.length);
        for (let k = 0; k < pairs; k++) {
          formattedLines.push(...renderPair(current.deletions[k], current.additions[k]));
        }
        for (let k = pairs; k < current.deletions.length; k++) {
          formattedLines.push(renderDeletion(current.deletions[k]));
        }
        for (let k = pairs; k < current.additions.length; k++) {
          formattedLines.push(renderAddition(current.additions[k]));
        }
      }
      for (const meta of current.trailing) {
        formattedLines.push(renderMetadata(meta));
      }
      current = null;
    };

    for (const rec of records) {
      if (rec.type === "context") {
        flushBlock();
        formattedLines.push(renderContext(rec));
        continue;
      }
      if (rec.type === "metadata") {
        if (current) {
          current.trailing.push(rec);
        } else {
          formattedLines.push(renderMetadata(rec));
        }
        continue;
      }
      if (rec.type === "deletion") {
        if (current && current.additions.length === 0) {
          current.deletions.push(rec);
        } else {
          flushBlock();
          current = { deletions: [rec], additions: [], trailing: [] };
        }
        continue;
      }
      // Addition: extends an active block (deletion run or pure addition run).
      if (current) {
        current.additions.push(rec);
      } else {
        current = { deletions: [], additions: [rec], trailing: [] };
      }
    }
    flushBlock();

    hunkBlocks.push([...blockLines, anchor, ...formattedLines].join("\n"));
  });

  return [header, ...hunkBlocks].join("\n\n");
}

/**
 * Split raw git diff output into per-file raw diff blocks.
 * @param {string} diff - Raw git diff output.
 * @returns {string[]} Raw per-file diff blocks.
 */
function parseDiffFiles(diff) {
  // Sanitize raw git output before parsing or displaying
  const sanitized = sanitizeForTerminal(diff);
  return sanitized
    .split(/^diff --git /m)
    .slice(1)
    .map((file) => file.replace(/^\r?\n/, "").replace(/\r?\n+$/, ""));
}

/**
 * Build the summary line for parsed per-file blocks.
 * @param {string[]} files - Parsed per-file diff blocks.
 * @returns {string} "N files changed, +X -Y" with color.
 */
function buildSummary(files) {
  let totalAdd = 0;
  let totalDel = 0;
  for (const file of files) {
    const counts = countChanges(file);
    totalAdd += counts.additions;
    totalDel += counts.deletions;
  }
  return `${ANSI.BOLD}${files.length} file${files.length === 1 ? "" : "s"} changed${ANSI.RESET}, ${ANSI.GREEN}+${totalAdd}${ANSI.RESET} ${ANSI.RED}-${totalDel}${ANSI.RESET}`;
}

/**
 * Render the formatted diff body (no summary line) for parsed blocks.
 * @param {string[]} files - Parsed per-file diff blocks.
 * @param {Map<string, string>} [statusMap] - Optional path -> status letter map.
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG", "gutterBG", or "lineBG" (default). Ignored when syntaxHighlight is false.
 * @param {string} [diffMode="grouped"] - Line ordering within a block, forwarded to formatFile: "grouped" renders all deletions then all additions; "stacked" renders paired deletion/addition interleaved, then unpaired lines.
 * @returns {string} Formatted body.
 */
function renderDiffBody(files, statusMap, syntaxHighlight = true, highlight = "lineBG", diffMode = "grouped") {
  return files.map((file) => formatFile(file, statusMap, syntaxHighlight, highlight, diffMode)).join("\n\n\n");
}

/**
 * Join the tracked diff and untracked synthetic blocks into one parseable string.
 * Empty inputs are treated as empty strings; blocks are appended after the diff
 * only when both are present.
 * @param {string} diff - Raw tracked diff output (may be empty).
 * @param {{files?: Array<{path: string, additions: number, kind: string}>, blocks?: string}} [untracked] - Optional untracked-files bundle.
 * @returns {string} Combined diff string, or an empty string when both are empty.
 */
function combineDiffAndBlocks(diff, untracked) {
  const blocks = untracked?.blocks ?? "";
  if (!diff && !blocks) return "";
  if (!diff) return blocks;
  if (!blocks) return diff;
  return `${diff}\n\n${blocks}`;
}

/**
 * Build the plain-text untracked segment for the summary line.
 * @param {{files?: Array<{additions?: number}>}} [untracked] - Optional untracked-files bundle.
 * @returns {string} "N untracked (+K)", or an empty string when there are no files.
 */
function untrackedSummarySegment(untracked) {
  const files = untracked?.files ?? [];
  if (!files.length) return "";
  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  return `${files.length} untracked (+${additions})`;
}

/**
 * Build the summary for the tracked diff plus a separate untracked segment.
 * Tracked counts come from the tracked diff only; untracked counts come from
 * the untracked bundle's file list (plain text, uncolored).
 * @param {string} diff - Raw tracked diff output.
 * @param {{files?: Array<{path: string, additions: number, kind: string}>, blocks?: string}} [untracked] - Optional untracked-files bundle.
 * @returns {string} Summary line, or an empty string when there is nothing to show.
 */
function buildCombinedSummary(diff, untracked) {
  const trackedFiles = diff ? parseDiffFiles(diff) : [];
  const segment = untrackedSummarySegment(untracked);
  if (!trackedFiles.length) return segment;
  const tracked = buildSummary(trackedFiles);
  return segment ? `${tracked} · ${segment}` : tracked;
}

/**
 * Format complete git diff output with color and structure.
 * @param {string} diff - Raw git diff output.
 * @param {Map<string, string>} [statusMap] - Optional path -> status letter map.
 * @param {{files?: Array<{path: string, additions: number, kind: string}>, blocks?: string}} [untracked] - Optional untracked-files bundle; its blocks are parsed and rendered after the tracked files.
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG", "gutterBG", or "lineBG" (default). Ignored when syntaxHighlight is false.
 * @param {string} [diffMode="grouped"] - Line ordering within a block: "grouped" renders all deletions in old-line order then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines.
 * @returns {string} Formatted, colorized diff.
 */
export function formatDiffOutput(diff, statusMap = null, untracked = null, syntaxHighlight = true, highlight = "lineBG", diffMode = "grouped") {
  const combined = combineDiffAndBlocks(diff, untracked);
  if (!combined) {
    return diff;
  }

  const files = parseDiffFiles(combined);
  if (!files.length) {
    return "";
  }

  const summary = buildCombinedSummary(diff, untracked);
  const body = renderDiffBody(files, statusMap, syntaxHighlight, highlight, diffMode);

  return `${summary}\n\n${body}\n`;
}

/**
 * Format the diff body without the summary line.
 * When `stagedSet` is provided (a Set of repo-relative staged paths), staged
 * files render collapsed — a single one-line summary each — grouped at the top
 * of the output under a plain `Staged:` header, followed by one blank line and
 * the unstaged files rendered as usual. The collapsed line is
 * `● <marker> ./<path> (+A, -D) (staged)`; the marker comes from `statusMap`
 * (empty when the status is unknown or the file is untracked) and the counts
 * come from countChanges on the raw block. When `stagedSet` is null/empty (or
 * matches no parsed file), output is identical to the staged-free path.
 * @param {string} diff - Raw git diff output.
 * @param {Map<string, string>} [statusMap] - Optional path -> status letter map.
 * @param {{files?: Array<{path: string, additions: number, kind: string}>, blocks?: string}} [untracked] - Optional untracked-files bundle; its blocks are parsed and rendered after the tracked files.
 * @param {Set<string>} [stagedSet] - Optional set of repo-relative paths of files currently staged in the index.
 * @param {boolean} [syntaxHighlight=true] - When true, code lines are syntax-highlighted (when the language is detected) and the line-identity rendering follows the `highlight` mode.
 * @param {string} [highlight="lineBG"] - Line-identity highlighting mode: "lineNumberFG", "gutterBG", or "lineBG" (default). Ignored when syntaxHighlight is false.
 * @param {string} [diffMode="grouped"] - Line ordering within a block: "grouped" renders all deletions in old-line order then all additions in new-line order; "stacked" renders each paired deletion/addition as a deletion-then-addition pair, then the unpaired lines.
 * @returns {string} Formatted body.
 */
export function formatDiffBody(diff, statusMap = null, untracked = null, stagedSet = null, syntaxHighlight = true, highlight = "lineBG", diffMode = "grouped") {
  const combined = combineDiffAndBlocks(diff, untracked);
  if (!combined) {
    return diff;
  }

  const files = parseDiffFiles(combined);
  if (!files.length) {
    return "";
  }

  if (!stagedSet || !stagedSet.size) {
    return renderDiffBody(files, statusMap, syntaxHighlight, highlight, diffMode);
  }

  // Files from the untracked bundle carry no git status, so their collapsed
  // line leaves the marker empty regardless of what the statusMap says.
  const untrackedPaths = new Set((untracked?.files ?? []).map((file) => file.path));

  const stagedBlocks = [];
  const unstagedBlocks = [];
  for (const file of files) {
    const rawPath = pathFromDiffBlock(file);
    if (stagedSet.has(rawPath)) {
      stagedBlocks.push({ file, rawPath });
    } else {
      unstagedBlocks.push(file);
    }
  }

  if (!stagedBlocks.length) {
    return renderDiffBody(files, statusMap, syntaxHighlight, highlight, diffMode);
  }

  const stagedLines = stagedBlocks.map(({ file, rawPath }) => {
    const { additions, deletions } = countChanges(file);
    // Untracked files carry no git status: leave their marker empty.
    const status = untrackedPaths.has(rawPath) ? undefined : statusMap?.get(rawPath);
    const marker = status ? `${status} ` : "";
    return renderStagedLine({ marker, rawPath, additions, deletions });
  });

  const parts = [`Staged:\n${stagedLines.join("\n")}`];
  if (unstagedBlocks.length) {
    parts.push(renderDiffBody(unstagedBlocks, statusMap, syntaxHighlight, highlight, diffMode));
    return parts.join("\n\n");
  }
  return parts.join("\n");
}

/**
 * Build the summary line for a raw git diff (no body).
 * @param {string} diff - Raw git diff output.
 * @param {{files?: Array<{path: string, additions: number, kind: string}>, blocks?: string}} [untracked] - Optional untracked-files bundle; its file count and addition total are appended as a plain-text segment.
 * @returns {string} Colorized "N files changed, +X -Y" summary, or empty string.
 */
export function formatDiffSummary(diff, untracked = null) {
  return buildCombinedSummary(diff, untracked);
}

/**
 * Build the summary line for the tree view (same shape as the diff summary,
 * plus the untracked file count when present).
 * @param {Array<{path: string, additions: number, deletions: number}>} changedFiles
 * @param {Array<{path: string}>} [untrackedFiles] - Optional untracked files.
 * @returns {string} "N files changed, +X -Y [· M untracked]", or empty string.
 */
export function formatTreeSummary(changedFiles, untrackedFiles) {
  const files = changedFiles ?? [];
  const untrackedCount = (untrackedFiles ?? []).length;
  if (!files.length && !untrackedCount) {
    return "";
  }

  let totalAdd = 0;
  let totalDel = 0;
  for (const file of files) {
    totalAdd += file.additions ?? 0;
    totalDel += file.deletions ?? 0;
  }

  const parts = [
    `${files.length} file${files.length === 1 ? "" : "s"} changed, +${totalAdd} -${totalDel}`,
  ];
  if (untrackedCount > 0) {
    parts.push(`${untrackedCount} untracked`);
  }

  return parts.join(" · ");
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

/** Default tree indent (characters inserted after the angle/vertical glyph). */
const DEFAULT_INDENT = 3;

/**
 * Render a directory tree structure as formatted text.
 * @param {Map} directory - Nested directory structure.
 * @param {string} prefix - Current indentation prefix.
 * @param {number} [indent=3] - Number of characters inserted after the angle/vertical glyph.
 * @returns {string[]} Formatted lines.
 */
function renderDirectory(directory, prefix, indent = DEFAULT_INDENT) {
  return [...directory.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, children], index, entries) => {
      const last = index === entries.length - 1;
      const connector = indent <= 0
        ? (last ? "└" : "├")
        : `${last ? "└" : "├"}${"─".repeat(indent - 1)} `;
      const childPrefix = prefix + (last ? " ".repeat(indent + 1) : `│${" ".repeat(indent)}`);

      if (!(children instanceof Map)) {
        return `${prefix}${connector}${name} ${formatLineCounts(children.additions, children.deletions)}`;
      }

      return [
        `${prefix}${connector}${name}/`,
        ...renderDirectory(children, childPrefix, indent),
      ];
    })
    .flat();
}

/**
 * Format changed files as a directory tree with addition/deletion counts.
 * When `stagedSet` is provided (a Set of repo-relative staged paths), staged
 * files render collapsed — a single one-line summary each, without a status
 * marker — grouped at the top of the output under a plain `Staged:` header,
 * followed by one blank line and the remaining unstaged tree and untracked
 * section rendered as usual. When there are no unstaged files left, no stray
 * `Modified:` header is emitted. When `stagedSet` is null/empty (or matches
 * no changed file), output is identical to the staged-free path.
 * @param {Array<{path: string, additions: number, deletions: number}>} changedFiles
 * @param {Array<{path: string}>} [untrackedFiles] - Optional list of untracked files.
 * @param {number} [indent=3] - Number of characters inserted after the angle/vertical glyph.
 * @param {Set<string>} [stagedSet] - Optional set of repo-relative paths of files currently staged in the index.
 * @returns {string} Formatted tree output.
 */
export function formatTreeOutput(changedFiles, untrackedFiles, indent = DEFAULT_INDENT, stagedSet = null) {
  const untracked = untrackedFiles ?? [];

  const stagedFiles = [];
  let unstagedFiles = changedFiles;
  if (stagedSet && stagedSet.size) {
    unstagedFiles = [];
    for (const file of changedFiles) {
      if (stagedSet.has(file.path)) {
        stagedFiles.push(file);
      } else {
        unstagedFiles.push(file);
      }
    }
  }

  if (!stagedFiles.length) {
    // Staged-free path: identical to the pre-staged output.
    if (!changedFiles.length) {
      if (untracked.length) {
        const untrackedRoot = buildTree(
          untracked.map((f) => ({ ...f, additions: 0, deletions: 0 })),
        );
        return [
          "Untracked:",
          ".",
          ...renderUntracked(untrackedRoot, "", indent),
        ].join("\n");
      }
      return "Working tree clean.";
    }

    const changedRoot = buildTree(changedFiles);
    let output = [".", ...renderDirectory(changedRoot, "", indent)].join("\n");

    if (untracked.length) {
      const untrackedRoot = buildTree(
        untracked.map((f) => ({ ...f, additions: 0, deletions: 0 })),
      );
      output = [
        "Modified:",
        output,
        "",
        "Untracked:",
        ".",
        ...renderUntracked(untrackedRoot, "", indent),
      ].join("\n");
    }

    return output;
  }

  const sections = [];

  sections.push([
    "Staged:",
    ...stagedFiles.map((file) => renderStagedLine({
      rawPath: file.path,
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
    })),
  ].join("\n"));

  if (unstagedFiles.length) {
    const changedRoot = buildTree(unstagedFiles);
    sections.push([
      "Modified:",
      [".", ...renderDirectory(changedRoot, "", indent)].join("\n"),
    ].join("\n"));
  }

  if (untracked.length) {
    const untrackedRoot = buildTree(
      untracked.map((f) => ({ ...f, additions: 0, deletions: 0 })),
    );
    sections.push([
      "Untracked:",
      ".",
      ...renderUntracked(untrackedRoot, "", indent),
    ].join("\n"));
  }

  return sections.join("\n\n");
}

/**
 * Render untracked files in tree format with (New) labels.
 * @param {Map} directory - Nested directory structure.
 * @param {string} prefix - Current indentation prefix.
 * @param {number} [indent=3] - Number of characters inserted after the angle/vertical glyph.
 * @returns {string[]} Formatted lines.
 */
function renderUntracked(directory, prefix, indent = DEFAULT_INDENT) {
  return [...directory.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, children], index, entries) => {
      const last = index === entries.length - 1;
      const connector = indent <= 0
        ? (last ? "└" : "├")
        : `${last ? "└" : "├"}${"─".repeat(indent - 1)} `;
      const childPrefix = prefix + (last ? " ".repeat(indent + 1) : `│${" ".repeat(indent)}`);

      if (!(children instanceof Map)) {
        return `${prefix}${connector}${name} (New)`;
      }

      return [
        `${prefix}${connector}${name}/`,
        ...renderUntracked(children, childPrefix, indent),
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
  difflux ui [path]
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
  --no-syntax    Disable syntax highlighting (forces syntaxHighlight off)
  --stacked      Force the stacked (paired) hunk rendering — overrides the config's diffMode

Arguments:
  path  Optional path within the current directory to inspect

Config file:
  Difflux reads settings from ~/.config/difflux/config.json. Available settings:
    { "context": 3 }  // default context lines (0-100)
    { "hScrollStep": 2 }  // horizontal pan step in watch mode (default: 1, positive integer)
    { "treeIndent": 1 }  // tree view connector/indent width in chars (0-10, default: 3)
    { "syntaxHighlight": false }  // syntax highlighting: false disables (default: true, no CLI flag to enable; --no-syntax forces it off)
    { "highlight": "lineBG" }  // line-identity highlight: "lineNumberFG" (numbers colored red/green), "gutterBG" (numbers on a full red/green background), "lineBG" (subtle full-line background — default)
    { "diffMode": "grouped" }  // hunk line ordering: "grouped" (all deletions, then all additions — default) or "stacked" (paired deletion/addition interleaved)
    { "typewriterCursor": true }  // cursor stays centered in the window (default: false, no CLI flag)
    { "sidebarWidth": 30 }  // sidebar width in columns (16-60, default: 30, no CLI flag)
  CLI flags override config file values.

Keyboard shortcuts (watch mode):
  q / Ctrl+C           Quit (any mode)
  v / i                Toggle select / app mode (exits back to nav from select/app)
  Esc                  Exit select/app to nav (in nav: clears an active search)
  ?                    Open the keyboard-shortcuts dialog (Esc / ? / Enter closes)
  /                    Search (nav + select) — n / p step between matches; Esc clears
  j / k / ↑ / ↓        Move the cursor
  g / G                Jump to the first / last navigable line
  Shift+J / Shift+K    Next / previous file header (diff view)
  h / l                Pan left / right (← / → too); Shift+H / Shift+L jump to the edges
  a / A                Stage file under cursor / stage all (nav); app mode: a opens the attach picker
  e                    Open the file under the cursor in the editor
  c                    Open the commit dialog (all modes)
  m                    Send prompt (nav: text flow; select: steer flow)
  y                    Copy the selection (select mode)

  Note: pan keys are inert in word-wrap mode.

Examples:
  difflux
  difflux ui
  difflux ui src
  difflux src
  difflux --context=3 src
  difflux --watch
  difflux --watch src
  difflux tree
  difflux tree --watch
  difflux tree --watch src
`;
}
