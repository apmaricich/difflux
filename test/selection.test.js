import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { renderWatchFrame, renderUiFrame } from "../src/terminal.js";
import { ANSI } from "../src/constants.js";

// renderWatchFrame/renderUiFrame instrument process.stdout.write, so we
// capture the output and assert on the visible text and the selection fill.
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

function bottomBarFrom(writes, rows) {
  const idx = writes.findIndex((w) => w === `\x1b[${rows};1H`);
  assert(idx !== -1, "Should write a cursor position for the bottom bar");
  return writes[idx + 1];
}

function contentRows(writes, marker) {
  const contentWrite = writes.find((w) => w.includes(marker));
  assert(contentWrite, "Should render the content rows");
  return contentWrite.split("\n");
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

describe("renderWatchFrame selection", () => {
  test("selected lines carry the selection fill; the cursor line keeps reverse video and no fill", () => {
    const content = "line1\nline2\nline3\nline4\nline5\nline6";
    const selection = { start: 1, end: 3 };
    const state = { scrollOffset: 0, cursor: 2 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection,
      });
    });
    const rows = contentRows(writes, "line1");
    assert.strictEqual(rows.length, 6);
    // Line 1 (0-indexed 1): selected, not the cursor — filled, no reverse.
    assert(rows[1].includes(ANSI.BG_SELECTION), "selected line 2 carries the selection fill");
    assert(!rows[1].includes("\x1b[7m"), "selected line 2 is not reversed");
    // Line 2 (cursor): reverse video, NOT the selection fill.
    assert(rows[2].includes("\x1b[7m"), "cursor line keeps reverse video");
    assert(!rows[2].includes(ANSI.BG_SELECTION), "cursor line carries no selection fill");
    // Line 3 (0-indexed 3): selected and filled.
    assert(rows[3].includes(ANSI.BG_SELECTION), "selected line 4 carries the selection fill");
    // Unselected lines: no fill, no reverse.
    assert(!rows[0].includes(ANSI.BG_SELECTION), "line 1 is not filled");
    assert(!rows[4].includes(ANSI.BG_SELECTION), "line 5 is not filled");
    assert(!rows[5].includes(ANSI.BG_SELECTION), "line 6 is not filled");
    assert(!rows[0].includes("\x1b[7m"), "line 1 is not reversed");
    assert(!rows[5].includes("\x1b[7m"), "line 6 is not reversed");
  });

  test("unselected rows are byte-identical to the no-selection render", () => {
    const content = "line1\nline2\nline3\nline4\nline5";
    const selection = { start: 1, end: 2 };
    const withSelection = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 4 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection,
      });
    });
    const withoutSelection = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 4 }, "fix: bug", null, "myrepo", "main");
    });
    const rowsWith = contentRows(withSelection, "line1");
    const rowsWithout = contentRows(withoutSelection, "line1");
    assert.strictEqual(rowsWith.length, rowsWithout.length);
    // Lines 0, 3 and 4 (0-indexed) are unselected: identical bytes.
    assert.strictEqual(rowsWith[0], rowsWithout[0], "unselected line 1 is byte-identical");
    assert.strictEqual(rowsWith[3], rowsWithout[3], "unselected line 4 is byte-identical");
    assert.strictEqual(rowsWith[4], rowsWithout[4], "unselected line 5 is byte-identical");
  });

  test("bottom bar shows the tag, branch, line segment and the selection range segment", () => {
    const content = "line1\nline2\nline3\nline4\nline5\nline6\nline7";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 2 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection: { start: 1, end: 3 },
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[SEL]"), "the [SEL] mode tag is shown");
    assert(plain.includes("main"), "the branch is shown");
    assert(plain.includes("line 3/7"), "the line segment is shown");
    assert(plain.includes("2–4 (3 lines)"), "the selection range segment is shown");
    // The range segment sits after the line segment (before the pan indicator).
    const lineIdx = plain.indexOf("line 3/7");
    const rangeIdx = plain.indexOf("2–4 (3 lines)");
    assert(lineIdx !== -1 && rangeIdx !== -1, "both segments are present");
    assert(rangeIdx > lineIdx, "range segment follows the line segment");
  });

  test("single-line selection renders a 1-line range segment", () => {
    const content = "line1\nline2\nline3";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 1 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection: { start: 1, end: 1 },
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("2–2 (1 line)"), "single-line range renders with singular line word");
  });

  test("no selection means no fill and no range segment", () => {
    const content = "line1\nline2\nline3";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection: null,
      });
    });
    const rows = contentRows(writes, "line1");
    assert(!rows.some((r) => r.includes(ANSI.BG_SELECTION)), "no line is filled");
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(!plain.includes(" lines)") && !plain.includes(") "), "no range segment");
    assert(plain.includes("[SEL]"), "the tag is still shown");
  });

  test("invalid selections are ignored entirely", () => {
    const content = "line1\nline2\nline3";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 1 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "select",
        selection: { start: 5, end: 2 },
      });
    });
    const rows = contentRows(writes, "line1");
    assert(!rows.some((r) => r.includes(ANSI.BG_SELECTION)), "no line is filled");
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(!plain.includes("–"), "no range segment");
  });

  test("wrap mode: rows of a selected line are filled; the cursor row reverses", () => {
    setDims(10, 40);
    // Line 1 is long enough to wrap at 40 columns.
    const content = "short\nthis line is much longer than forty columns wide so it wraps\nother";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        wrap: true,
        mode: "select",
        selection: { start: 1, end: 1 },
      });
    });
    const rows = contentRows(writes, "short");
    assert(rows[0].includes("\x1b[7m"), "cursor row keeps reverse video");
    assert(!rows[0].includes(ANSI.BG_SELECTION), "cursor row carries no selection fill");
    // The selected physical rows (line 1 wrapped at 40 columns) are all filled.
    assert(rows[1].includes(ANSI.BG_SELECTION), "first row of the selected line is filled");
    assert(rows[2].includes(ANSI.BG_SELECTION), "second row of the selected line is filled");
    assert(!rows[3].includes(ANSI.BG_SELECTION), "unselected trailing row is plain");
  });

  test("search spans still render on top of the selection fill", () => {
    const content = "line one\nfoo bar\nlast line";
    const search = {
      query: "foo",
      open: false,
      error: null,
      matches: [{ lineIndex: 1, spans: [{ start: 0, end: 3 }] }],
      counter: "1/1",
    };
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, search, {
        mode: "select",
        selection: { start: 0, end: 1 },
      });
    });
    const rows = contentRows(writes, "line one");
    // The selected line (index 1) carries both the selection fill and the orange span.
    assert(rows[1].includes(ANSI.BG_SELECTION), "selected line carries the selection fill");
    assert(rows[1].includes("\x1b[48;5;208m"), "orange search span still renders");
    // The search prompt is active: the tag and the range segment are replaced.
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("/foo"), "the search prompt left segment is shown");
    assert(!plain.includes("[SEL]"), "the mode tag is dropped while the prompt is active");
    assert(!plain.includes("2"), "the range segment is dropped while the prompt is active");
  });
});

describe("renderUiFrame selection", () => {
  test("main-pane lines inside the range carry the selection fill", () => {
    setDims(10, 90); // sidebar hidden: main pane is full width
    const content = "line1\nline2\nline3\nline4\nline5";
    const state = { scrollOffset: 0, cursor: 2, lineCount: 5 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "select",
        selection: { start: 1, end: 3 },
      });
    });
    const rows = contentRows(writes, "line1");
    assert(rows[1].includes(ANSI.BG_SELECTION), "selected line 2 carries the selection fill");
    assert(rows[3].includes(ANSI.BG_SELECTION), "selected line 4 carries the selection fill");
    assert(!rows[2].includes(ANSI.BG_SELECTION), "cursor line carries no selection fill");
    assert(rows[2].includes("\x1b[7m"), "cursor line keeps reverse video");
    assert(!rows[0].includes(ANSI.BG_SELECTION), "line 1 is not filled");
    assert(!rows[4].includes(ANSI.BG_SELECTION), "line 5 is not filled");
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[SEL]"), "the tag is shown");
    assert(plain.includes("2–4 (3 lines)"), "the range segment is shown");
  });

  test("wrap mode: rows of a selected line are filled; the cursor row reverses", () => {
    setDims(10, 40);
    const content = "short\nthis line is much longer than forty columns wide so it wraps\nother";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        wrap: true,
        mode: "select",
        selection: { start: 1, end: 1 },
      });
    });
    const rows = contentRows(writes, "short");
    assert(rows[0].includes("\x1b[7m"), "cursor row keeps reverse video");
    assert(!rows[0].includes(ANSI.BG_SELECTION), "cursor row carries no selection fill");
    assert(rows[1].includes(ANSI.BG_SELECTION), "first row of the selected line is filled");
    assert(rows[2].includes(ANSI.BG_SELECTION), "second row of the selected line is filled");
    assert(!rows[3].includes(ANSI.BG_SELECTION), "unselected trailing row is plain");
  });
});
