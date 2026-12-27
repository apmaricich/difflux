import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import {
  effectiveSidebarWidth,
  renderSidebarRow,
  renderUiFrame,
} from "../src/terminal.js";
import { sidebarOffsetFor as sidebarOffsetForHelper } from "../src/sidebar.js";

// renderSidebarRow/renderUiFrame instrument process.stdout.write, so we
// capture the output and strip ANSI escapes before asserting on visible text.
let originalLines;
let originalColumns;
let originalStdoutWrite;

function setDims(rows, cols) {
  process.env.LINES = String(rows);
  process.env.COLUMNS = String(cols);
}

function captureWrites(fn) {
  const writes = [];
  process.stdout.write = (chunk) => {
    writes.push(String(chunk));
    return true;
  };
  try {
    fn();
  } finally {
    process.stdout.write = originalStdoutWrite;
  }
  return writes;
}

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleLength(s) {
  return stripAnsi(s).length;
}

function bottomBarFrom(writes, rows) {
  const idx = writes.findIndex((w) => w === `\x1b[${rows};1H`);
  assert(idx !== -1, "Should write a cursor position for the bottom bar");
  return writes[idx + 1];
}

// The banner row is written at rows - 1, directly above the footer bar —
// find the write of that absolute-position cursor and return the next write.
// Returns null when the banner is not written (no attached title).
function bannerFrom(writes, rows) {
  const idx = writes.findIndex((w) => w === `\x1b[${rows - 1};1H`);
  if (idx === -1) return null;
  return writes[idx + 1];
}

beforeEach(() => {
  originalLines = process.env.LINES;
  originalColumns = process.env.COLUMNS;
  originalStdoutWrite = process.stdout.write;
  setDims(10, 80);
});

afterEach(() => {
  if (originalLines === undefined) delete process.env.LINES;
  else process.env.LINES = originalLines;
  if (originalColumns === undefined) delete process.env.COLUMNS;
  else process.env.COLUMNS = originalColumns;
  process.stdout.write = originalStdoutWrite;
});

describe("effectiveSidebarWidth", () => {
  test("is hidden below 100 columns", () => {
    assert.strictEqual(effectiveSidebarWidth(90, 30), 0);
    assert.strictEqual(effectiveSidebarWidth(99, 30), 0);
  });

  test("clamps to cols - 41 so the main pane keeps at least 40 columns", () => {
    assert.strictEqual(effectiveSidebarWidth(100, 60), 59);
    assert.strictEqual(effectiveSidebarWidth(120, 60), 60);
    assert.strictEqual(effectiveSidebarWidth(120, 30), 30);
  });
});

describe("renderSidebarRow", () => {
  test("renders a header line bold + dim, padded to the width", () => {
    const row = renderSidebarRow({ kind: "header", text: "Staged:" }, 0, 20, -1);
    assert(row.includes("\x1b[1m"), "header is bold");
    assert(row.includes("\x1b[2m"), "header is dim");
    assert.strictEqual(visibleLength(row), 20);
    assert(stripAnsi(row).trimEnd().length <= 20);
  });

  test("renders a dir line dim", () => {
    const row = renderSidebarRow({ kind: "dir", path: "src", text: "└── src/" }, 0, 20, -1);
    assert(row.includes("\x1b[2m"), "dir is dim");
    assert(row.includes("src/"), "dir text kept");
  });

  test("renders an empty state line dim", () => {
    const row = renderSidebarRow({ kind: "empty", text: "Working tree clean." }, 0, 30, -1);
    assert(row.includes("\x1b[2m"), "empty is dim");
    assert(row.includes("Working tree clean."));
  });

  test("renders a staged file line with a dim (staged) suffix", () => {
    const row = renderSidebarRow({ kind: "file", path: "src/a.js", text: "src/a.js (+3, -1)", staged: true }, 0, 40, -1);
    assert(row.includes("(staged)"), "staged suffix rendered");
    assert(row.includes("\x1b[2m"), "suffix is dim");
    assert(!row.includes("\x1b[1m"), "file line is not bold");
  });

  test("truncates long file lines with a trailing ellipsis", () => {
    const line = { kind: "file", path: "src/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r.js", text: "src/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r.js (+3, -1)" };
    const row = renderSidebarRow(line, 0, 30, -1);
    assert(row.endsWith("…"), "truncated with ellipsis");
    assert.strictEqual(visibleLength(row), 30);
  });

  test("pads a short highlighted line across the full width with the background", () => {
    const row = renderSidebarRow({ kind: "file", path: "c.js", text: "├── c.js (+1, -0)" }, 2, 30, 2);
    assert(row.includes("\x1b[1m"), "highlighted row is bold");
    assert(row.includes("\x1b[48;5;250m"), "highlighted row has the background");
    // The background is padded across the full width (spaces after the text).
    const plain = stripAnsi(row);
    assert.strictEqual(plain.length, 30, "row pads to exactly the width");
    assert(plain.endsWith(" ".repeat(10)), "padding sits inside the highlight");
  });

  test("highlighted rows close the background before the next column", () => {
    // Regression for task #191: the row must end with a plain reset, with no
    // light-gray background still open, or the frame's divider column renders
    // with the highlight painted behind it.
    const row = renderSidebarRow({ kind: "file", path: "c.js", text: "├── c.js (+1, -0)", additions: 1, deletions: 0 }, 2, 30, 2);
    assert(row.endsWith("\x1b[0m"), "row ends with a reset");
    const tail = row.slice(row.lastIndexOf("\x1b[0m") + 4);
    assert(!tail.includes("48;5;250"), "no light-gray background after the final reset");
    assert.strictEqual(tail, "", "row ends immediately after the final reset");
  });

  test("highlighted dir rows also close the background before the next column", () => {
    const row = renderSidebarRow({ kind: "dir", path: "src", text: "└── src/" }, 0, 30, 0);
    assert(row.endsWith("\x1b[0m"), "row ends with a reset");
  });

  test("does not highlight non-matching rows", () => {
    const row = renderSidebarRow({ kind: "file", path: "c.js", text: "├── c.js (+1, -0)" }, 2, 30, 3);
    assert(!row.includes("\x1b[1m"), "not bold");
    assert(!row.includes("\x1b[48;5;250m"), "not highlighted");
  });

  test("highlighted rows render dark (FG_BLACK) bold text on the light-gray background", () => {
    const row = renderSidebarRow({ kind: "file", path: "c.js", text: "├── c.js (+1, -0)", additions: 1, deletions: 0 }, 2, 30, 2);
    assert(row.includes("\x1b[30m"), "highlighted row is dark text");
    assert(row.includes("\x1b[48;5;250m"), "highlighted row has the light-gray background");
    assert(row.includes("\x1b[1m"), "highlighted row is bold");
  });

  test("file rows colorize the counts green/red", () => {
    const row = renderSidebarRow({ kind: "file", path: "a.js", text: "    ├── a.js (+3, -1)", additions: 3, deletions: 1 }, 0, 40, -1);
    assert(row.includes("\x1b[32m+3"), "additions are green");
    assert(row.includes("\x1b[31m-1"), "deletions are red");
    assert(!row.includes("\x1b[42m"), "no green background in non-highlighted rows");
    assert(!row.includes("\x1b[41m"), "no red background in non-highlighted rows");
  });

  test("highlighted file rows render the counts on green/red backgrounds with dark text", () => {
    const row = renderSidebarRow({ kind: "file", path: "a.js", text: "    ├── a.js (+3, -1)", additions: 3, deletions: 1 }, 0, 40, 0);
    assert(row.includes("\x1b[30m"), "highlighted row is dark text");
    assert(row.includes("\x1b[42m\x1b[30m+3"), "additions sit on a green background with dark text");
    assert(row.includes("\x1b[41m\x1b[30m-1"), "deletions sit on a red background with dark text");
  });

  test("untracked file rows carry no counts escapes", () => {
    const row = renderSidebarRow({ kind: "file", path: "new.js", text: "    ├── new.js (New)", untracked: true }, 0, 40, -1);
    assert(!row.includes("\x1b[32m"), "no green text escapes");
    assert(!row.includes("\x1b[31m"), "no red text escapes");
    assert(!row.includes("\x1b[42m"), "no green background escapes");
    assert(!row.includes("\x1b[41m"), "no red background escapes");
  });
});

describe("renderUiFrame", () => {
  function sidebarFor(lines, highlightedIndex, scrollOffset = 0) {
    return { lines, highlightedIndex, scrollOffset };
  }

  function modelLines() {
    return [
      { kind: "header", text: "Modified:" },
      { kind: "dir", path: "src", text: "└── src/" },
      { kind: "file", path: "src/a.js", text: "    ├── a.js (+3, -1)", additions: 3, deletions: 1 },
      { kind: "file", path: "src/lib/b.js", text: "    └── b.js (+2, -0)", additions: 2, deletions: 0 },
    ];
  }

  test("renders the full-width top bar, middle rows (sidebar + divider + main) and bottom bar", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 2), state, "fix: bug", "2 files changed, +5 -1", "myrepo", "main", { sidebarWidth: 30 });
    });
    const written = writes.join("");
    assert(written.includes("myrepo: fix: bug"), "top bar carries the commit message");
    assert(written.includes("2 files changed"), "top bar carries the summary");
    // Middle rows: sidebar column + divider + main pane
    const middleWrite = writes.find((w) => w.includes("line1"));
    assert(middleWrite, "middle rows rendered");
    const rows = middleWrite.split("\n");
    assert(rows[0].includes("Modified:"), "sidebar header row rendered");
    assert(rows[0].includes("│"), "divider column rendered");
    assert(rows[0].includes("line1"), "main pane row rendered");
    // Bottom bar
    const bottom = stripAnsi(bottomBarFrom(writes, 10));
    assert(bottom.includes("main"), "bottom bar shows the branch");
    assert(bottom.includes("line 2/3"), "bottom bar shows the cursor position");
    assert(bottom.includes("./src/a.js"), "bottom bar shows the highlighted file");
  });

  test("highlights the sidebar file line matching the highlight index", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 2), state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const rows = writes.find((w) => w.includes("line1")).split("\n");
    const highlighted = rows.filter((r) => r.includes("\x1b[48;5;250m"));
    assert.strictEqual(highlighted.length, 1, "exactly one sidebar row is highlighted");
    assert(stripAnsi(highlighted[0]).includes("a.js"), "the highlighted row is the a.js file line");
  });

  test("sidebar highlight does not bleed onto the divider column", () => {
    // Task #191: the highlighted sidebar row must close its background before
    // the frame appends the divider, so the divider renders dim-only.
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 2), state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const rows = writes.find((w) => w.includes("line1")).split("\n");
    const highlighted = rows.filter((r) => r.includes("\x1b[48;5;250m"));
    assert.strictEqual(highlighted.length, 1, "one highlighted sidebar row");
    const row = highlighted[0];
    const dividerIndex = row.indexOf("│");
    assert(dividerIndex !== -1, "divider present");
    // The segment between the last reset and the divider is only the divider's
    // own dim escape — no light-gray background is still open.
    const segment = row.slice(row.lastIndexOf("\x1b[0m", dividerIndex) + 4, dividerIndex);
    assert(!segment.includes("48;5;250"), "no light-gray background before the divider");
  });

  test("hides the sidebar below 100 columns and shows the hidden marker in the bottom bar", () => {
    setDims(10, 90);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 2), state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const middleWrite = writes.find((w) => w.includes("line1"));
    const rows = middleWrite.split("\n");
    assert(!rows.some((r) => r.includes("│")), "no divider in narrow mode");
    const plain = middleWrite.replace(/\x1b\[[0-9;]*m/g, "");
    assert(!plain.includes("Modified:"), "no sidebar content");
    const bottom = stripAnsi(bottomBarFrom(writes, 10));
    assert(bottom.includes("(sidebar hidden)"), "bottom bar shows the hidden marker");
    assert(!bottom.includes("a.js"), "no file segment");
  });

  test("clamps the sidebar to cols - 41 and keeps the main pane at 40 columns", () => {
    setDims(10, 100);
    const content = "a".repeat(50);
    const state = { scrollOffset: 0, cursor: 0, lineCount: 1 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 60 });
    });
    const middleWrite = writes.find((w) => w.includes("a".repeat(10)));
    assert(middleWrite, "middle rows rendered");
    // Effective sidebar = 100 - 41 = 59, divider = 1, main pane = 40.
    const firstRow = stripAnsi(middleWrite).split("\n")[0];
    assert.strictEqual(firstRow.slice(59, 60), "│", "divider at column 60");
    assert.strictEqual(firstRow.slice(60).length, 40, "main pane is exactly 40 columns");
    assert(firstRow.slice(60).startsWith("aaaa"), "main pane content starts right after the divider");
  });

  test("truncates a too-long sidebar file line to the effective width", () => {
    setDims(10, 100);
    const longText = "src/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r.js (+3, -1)";
    const sidebar = sidebarFor([{ kind: "file", path: "src/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r.js", text: longText }], 0);
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebar, state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const middleWrite = writes.find((w) => w.includes("line1"));
    const rows = middleWrite.split("\n");
    const sidebarRow = rows[0];
    const plainSidebar = stripAnsi(sidebarRow).slice(0, 30);
    assert(plainSidebar.endsWith("…"), "sidebar row truncated with an ellipsis");
    assert.strictEqual(plainSidebar.length, 30);
  });

  test("highlights the cursor line in the main pane with reverse video", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 2), state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const rows = writes.find((w) => w.includes("line1")).split("\n");
    const highlighted = rows.filter((r) => r.includes("\x1b[7m"));
    assert.strictEqual(highlighted.length, 1, "exactly one main row is highlighted");
    assert(highlighted[0].includes("line2"), "the cursor row (line2) is highlighted");
  });

  test("wrap mode: main pane wraps and clips rows; sidebar stays single-line", () => {
    setDims(12, 100);
    // 100 cols - 30 sidebar - 1 divider = 69 main columns.
    const longLine = "a".repeat(200);
    const content = `${longLine}\nline2`;
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: true, sidebarWidth: 30 });
    });
    const middleWrite = writes.find((w) => w.includes("a".repeat(10)));
    assert(middleWrite, "middle rows rendered");
    const rows = stripAnsi(middleWrite).split("\n");
    assert(rows[0].includes("a".repeat(69)), "first wrapped row reaches the full main width (69)");
    assert(rows[1].includes("a".repeat(69)), "second wrapped row reaches the full main width");
    assert(rows.some((r) => stripAnsi(r).endsWith("line2")), "line2 renders in the main pane");
    // Every middle row is sidebar (30) + divider (1) + main (<= 69) = <= 100.
    for (const row of rows) {
      assert(row.length <= 100, "row stays within the terminal width");
    }
    // Wrapped main rows are never longer than the main pane (no horizontal pan).
    const firstRowMain = rows[0].slice(31);
    assert(firstRowMain.length <= 69, "main pane wraps to 69 columns");
  });

  test("bottom bar shows line position, branch, pan indicator and dot-slash file segment", () => {
    setDims(12, 100);
    // A 100-char line forces horizontal overflow in the 69-col main pane.
    const content = "a".repeat(100);
    const sidebar = sidebarFor([{ kind: "file", path: "src/a.js", text: "├── a.js (+3, -1)" }], 0);
    const state = { scrollOffset: 0, cursor: 0, lineCount: 1, hScrollOffset: 0, maxHOffset: 31 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebar, state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const bottom = stripAnsi(bottomBarFrom(writes, 12));
    assert(bottom.includes("main"), "branch present");
    assert(bottom.includes("line 1/1"), "line position present");
    assert(bottom.includes("./src/a.js"), "dot-slash file segment present");
    assert(bottom.includes("H 0/31"), "pan indicator present when overflowing");
  });

  test("bottom bar omits the pan indicator when nothing overflows", () => {
    setDims(12, 100);
    const content = "short";
    const sidebar = sidebarFor(modelLines(), -1);
    const state = { scrollOffset: 0, cursor: 0, lineCount: 1, hScrollOffset: 0, maxHOffset: 0 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebar, state, "fix: bug", null, "myrepo", "main", { sidebarWidth: 30 });
    });
    const bottom = stripAnsi(bottomBarFrom(writes, 12));
    assert(!bottom.includes("H "), "no pan indicator when maxHOffset is 0");
    assert(!bottom.includes("./"), "no file segment when nothing is highlighted");
  });
});

describe("sidebarOffsetFor (frame-level)", () => {
  const model = [
    { kind: "header", text: "Modified:" },
    { kind: "file", path: "a.js", text: "├── a.js (+1, -0)" },
    { kind: "file", path: "b.js", text: "└── b.js (+2, -0)" },
    { kind: "file", path: "c.js", text: "├── c.js (+1, -0)" },
    { kind: "file", path: "d.js", text: "└── d.js (+1, -0)" },
    { kind: "file", path: "e.js", text: "├── e.js (+1, -0)" },
  ];

  test("keeps the highlighted line visible (offset grows)", () => {
    expectSidebarOffset(4, 2, 3);
  });

  test("clamps the offset to the maximum", () => {
    assert.strictEqual(sidebarOffsetForHelper(model, 5, 3, 5), 3);
  });

  test("empty model settles at 0", () => {
    assert.strictEqual(sidebarOffsetForHelper([], -1, 3, 5), 0);
  });

  test("-1 highlight keeps the clamped current offset", () => {
    assert.strictEqual(sidebarOffsetForHelper(model, -1, 3, 2), 2);
  });

  function expectSidebarOffset(highlight, offset, visibleRows) {
    const next = sidebarOffsetForHelper(model, highlight, visibleRows, offset);
    assert(highlight >= next && highlight < next + visibleRows, "highlighted line stays in the visible window");
  }
});

describe("renderUiFrame with search and notice", () => {
  const ORANGE_BG = "\x1b[48;5;208m";

  function sidebarFor(lines, highlightedIndex, scrollOffset = 0) {
    return { lines, highlightedIndex, scrollOffset };
  }

  function modelLines() {
    return [
      { kind: "header", text: "Modified:" },
      { kind: "file", path: "src/a.js", text: "    ├── a.js (+3, -1)", additions: 3, deletions: 1 },
    ];
  }

  test("search active bottom bar: /query prompt, counter and line position; branch segment dropped", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { query: "abc", open: false, error: null, matches: [{ lineIndex: 0, spans: [{ start: 0, end: 5 }] }], counter: "1/2" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("/abc"), "prompt renders");
    assert(plain.includes("1/2"), "counter renders");
    assert(plain.includes("line 1/3"), "line position renders");
    assert(!plain.includes("main"), "branch segment is dropped while searching");
    assert(!plain.includes("./src/a.js"), "file segment is dropped while searching");
  });

  test("open prompt shows the block cursor", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { query: "x", open: true, error: null, matches: [], counter: "0/0" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("█"), "block cursor renders while the prompt is open");
    assert(plain.includes("/x"), "prompt text renders");
  });

  test("open prompt with a broken regex renders the red Invalid regex error", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { open: true, error: "Invalid regular expression", matches: [], counter: "0/0" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const bottom = bottomBarFrom(writes, 10);
    assert(bottom.includes("\x1b[31mInvalid regex: Invalid regular expression"), "error renders in ANSI.RED");
    const plain = stripAnsi(bottom);
    assert(plain.includes("Invalid regex: Invalid regular expression"), "error text renders");
    assert(!plain.includes("0/0"), "counter is replaced by the error");
  });

  test("notice shows on the right side", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), 1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, notice: "Staged ./a.js" });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("Staged ./a.js"), "notice renders right-aligned");
    assert(plain.endsWith("Staged ./a.js"), "notice stays right-aligned");
  });

  test("non-wrap: match line carries the orange span", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { query: "line", open: false, error: null, matches: [{ lineIndex: 1, spans: [{ start: 0, end: 5 }] }], counter: "1/1" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const rows = writes.find((w) => w.includes("line1")).split("\n");
    assert(rows[1].includes(ORANGE_BG), "match line carries the orange-bg escape");
    assert(!rows[2].includes(ORANGE_BG), "unmatched line stays plain");
  });

  test("non-wrap: cursor line keeps reverse video with spans applied first", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { query: "line", open: false, error: null, matches: [{ lineIndex: 0, spans: [{ start: 0, end: 5 }] }], counter: "1/1" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const rows = writes.find((w) => w.includes("line1")).split("\n");
    const cursorRow = rows[0];
    assert(cursorRow.includes("\x1b[7m"), "cursor line keeps the reverse video");
    assert(cursorRow.includes(ORANGE_BG), "cursor line carries the orange-bg escape");
  });

  test("wrap: search spans are clipped per row and the cursor row keeps reverse video with spans", () => {
    setDims(12, 100);
    // Main pane = 100 - 30 - 1 = 69 columns. Line 0 wraps into two rows.
    const longLine = `${"a".repeat(69)}b${"c".repeat(9)}`;
    const content = `${longLine}\nline2`;
    const state = { scrollOffset: 0, cursor: 1, lineCount: 2 };
    const search = { query: "b", open: false, error: null, matches: [{ lineIndex: 0, spans: [{ start: 69, end: 70 }] }], counter: "1/1" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: true, sidebarWidth: 30, search });
    });
    const middleWrite = writes.find((w) => w.includes("a".repeat(10)));
    assert(middleWrite, "middle rows rendered");
    const rows = stripAnsi(middleWrite).split("\n");
    assert(rows[0].slice(31).length === 69, "first wrapped row is clipped to the main pane width");
    assert(!stripAnsi(rows[0]).includes("b"), "match row content is not duplicated on the first row");
    const row1 = stripAnsi(rows[1]);
    assert(row1.includes("b"), "second wrapped row holds the match text");
    // The orange span survives the row clip and renders on the expected row.
    const rawRow1 = middleWrite.split("\n")[1];
    assert(rawRow1.includes(ORANGE_BG), "orange-bg escape is present on the match row");
  });

  test("bottom bar: a very long search prompt is truncated with an ellipsis", () => {
    setDims(10, 100);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const search = { query: "x".repeat(100), open: false, error: null, matches: [], counter: "0/0" };
    const writes = captureWrites(() => {
      renderUiFrame(content, sidebarFor(modelLines(), -1), state, "fix: bug", null, "myrepo", "main", { wrap: false, sidebarWidth: 30, search });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("…"), "prompt is truncated with an ellipsis");
    assert(plain.includes("(q to quit)"), "(q to quit) hint keeps the right side");
  });
});

// Literal escape sequences for the exact-ANSI assertions below. These are
// the same sequences constants.js exports as ANSI.YELLOW / ANSI.BOLD /
// ANSI.FG_DIM / ANSI.BG_DEEP / ANSI.RESET.
const YELLOW = "\x1b[33m";
const BOLD = "\x1b[1m";
const DIM = "\x1b[38;2;139;148;158m";
const BG_DEEP = "\x1b[48;2;22;26;36m";
const ANSI_RESET = "\x1b[0m";

describe("renderUiFrame banner row", () => {
  const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();

  test("renders the pending affordance with the action and resources tail", () => {
    setDims(10, 100); // wide enough that the left segment never truncates
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "pending",
        permissionRequests: [{ id: "req_1", action: "bash", resources: ["git status", "npm test"] }],
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("⏸ Permission request"), `affordance prefix: ${plain}`);
    assert(plain.includes("bash"), "action shown");
    assert(plain.includes("resources: [git status, npm test]"), "resources tail shown");
    assert(plain.includes("My Session"), "attached segment kept right of the affordance");
    assert(banner.includes(`${YELLOW}${BOLD}⏸ Permission request`), "prefix is yellow + bold");
  });

  test("renders the attached segment with the pct tail and the timestamp segment", () => {
    setDims(10, 100);
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
        attachedContextPct: 25,
        attachedUpdatedAt: NOW - 5 * 60000,
        now: NOW,
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("▶ My Session · 25%"), `icon + title + pct: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp segment: ${plain}`);
    assert(plain.indexOf("5 minutes ago") > plain.indexOf("My Session"), "timestamp is right of the attached segment");
    assert.strictEqual(
      banner.includes(`${DIM} My Session · 25%${ANSI_RESET}`),
      true,
      `pct tail stays dim: ${banner}`,
    );
  });

  test("writes no banner row when there is no attachedTitle", () => {
    for (const attachedTitle of [null, undefined, "", "   "]) {
      const content = "line1\nline2";
      const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
      const options = { mode: "app" };
      if (attachedTitle !== undefined) options.attachedTitle = attachedTitle;
      const writes = captureWrites(() => {
        renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", options);
      });
      assert(bannerFrom(writes, 10) === null, `no banner row for ${JSON.stringify(attachedTitle)}`);
      assert(writes.findIndex((w) => w === "\x1b[9;1H") === -1, `no banner write for ${JSON.stringify(attachedTitle)}`);
    }
  });

  test("no affordance when permissionRequests is empty — the attached segment renders left-aligned", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
        attachedContextPct: 25,
        permissionRequests: [],
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is still shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("▶ My Session · 25%"), `icon + title + pct: ${plain}`);
    assert(!plain.includes("Permission request"), "no pending affordance");
    assert(!plain.includes("⏸"), "no pending icon");
    assert(plain.startsWith("▶"), "attached segment renders left-aligned");
    assert.strictEqual(plain.length, 80, "padded exactly to cols");
  });

  test("formRequests reach the banner — the questions affordance renders left of the attached segment", () => {
    setDims(10, 100);
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "pending",
        formRequests: [{ id: "frm_1", title: "Confirm deploy", fields: [] }],
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("⏸ Questions"), `affordance prefix: ${plain}`);
    assert(plain.includes("Confirm deploy"), "the form title renders");
    assert(plain.includes("My Session"), "attached segment kept right of the affordance");
    assert(!plain.includes("Permission request"), "no permission affordance");
    assert(banner.includes(`${YELLOW}${BOLD}⏸ Questions`), "prefix is yellow + bold");
  });

  test("permissionRequests keep priority over formRequests in the banner", () => {
    setDims(10, 100);
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "pending",
        permissionRequests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
        formRequests: [{ id: "frm_1", title: "Confirm deploy", fields: [] }],
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("Permission request"), `permission affordance wins: ${plain}`);
    assert(plain.includes("bash"), "the permission action renders");
    assert(!plain.includes("Questions"), "no questions affordance");
  });

  test("crowded row keeps the affordance prefix and never exceeds the column budget", () => {
    setDims(10, 60);
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
        permissionRequests: [{ id: "req_1", action: "super-long-action", resources: ["git status", "git diff HEAD~1", "npm test"] }],
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is still shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("Permission request"), `affordance prefix survives: ${plain}`);
    assert(plain.length <= 60, `row stays within the 60-column budget: ${plain.length}`);
  });

  test("pending status renders the attached segment ⏸ icon in yellow", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "pending",
      });
    });
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const plain = stripAnsi(banner);
    assert(plain.includes("⏸ My Session"), `pending icon and title: ${plain}`);
    assert(banner.includes(`${YELLOW}⏸`), "yellow ⏸ icon before the title");
    assert.strictEqual(
      banner.includes(`${DIM}${YELLOW}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `amber ⏸ icon with dim title: ${banner}`,
    );
  });
});
