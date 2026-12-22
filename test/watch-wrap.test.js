import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import {
  normalizeScrollState,
  logicalLineForRow,
  pinHeaderToTop,
} from "../src/session-helpers.js";
import { renderWatchFrame } from "../src/terminal.js";
import { buildRowModel } from "../src/wordwrap.js";

const DIMS = { rows: 10, cols: 40 }; // visible rows = 8 (2 status bar rows)
// Every non-blank line in `fixtures` is 41 chars: at cols=40 each line wraps
// into exactly 2 rows (40 + 1), so rowCount = 2 * lineCount + blankLineCount.
function wrappedContent(lineCount = 10, lineLength = 41) {
  return Array.from({ length: lineCount }, () => "a".repeat(lineLength)).join("\n");
}

describe("normalizeScrollState in wrap mode", () => {
  test("cursor goes below the window -> offset follows (edge-only rule)", () => {
    const state = { cursor: 9, scrollOffset: 0 };
    normalizeScrollState(state, wrappedContent(10), DIMS, { wrap: true });
    assert.strictEqual(state.lineCount, 10, "lineCount is logical");
    assert.strictEqual(state.rowCount, 20, "rowCount is the wrapped total");
    assert.strictEqual(state.cursorRow, 18, "First row of the cursor's logical line");
    assert.strictEqual(state.scrollOffset, 11, "ensureCursorVisible(18, 0, 8) = 18 - 8 + 1");
    assert.strictEqual(state.scrollOffset, state.cursorRow - 8 + 1, "Offset derived from the cursor's first row");
    assert.strictEqual(state.maxScrollOffset, 12, "maxOffset = 20 rows - 8 visible");
    assert.strictEqual(state.maxHOffset, 0);
    assert.strictEqual(state.hScrollOffset, 0);
  });

  test("cursor inside the window -> offset unchanged (edge-only rule)", () => {
    const state = { cursor: 2, scrollOffset: 3 };
    normalizeScrollState(state, wrappedContent(10), DIMS, { wrap: true });
    assert.strictEqual(state.cursorRow, 4, "First row of line 2");
    assert.strictEqual(state.scrollOffset, 3, "Offset stays put inside the window");
    assert.strictEqual(state.maxScrollOffset, 12);
  });

  test("typewriter mode: offset = cursorRow - middleRow, clamped at 0", () => {
    // 10 lines x 41 chars -> rowCount 20; cursor 9 -> row 18; middleRow = 4
    const state = { cursor: 9, scrollOffset: 0 };
    normalizeScrollState(state, wrappedContent(10), DIMS, { wrap: true, typewriterCursor: true });
    assert.strictEqual(state.cursorRow, 18);
    assert.strictEqual(state.scrollOffset, 12, "clamp(18 - 4, 0, 12) = 12");

    // Boundary: cursor 1 -> row 2 -> 2 - 4 < 0 -> 0
    const state2 = { cursor: 1, scrollOffset: 0 };
    normalizeScrollState(state2, wrappedContent(10), DIMS, { wrap: true, typewriterCursor: true });
    assert.strictEqual(state2.cursorRow, 2);
    assert.strictEqual(state2.scrollOffset, 0, "cursor - middleRow clamped at top");
  });

  test("followBottom pins to the last non-blank logical line; offset is row-based", () => {
    // Lines 0-9 non-blank (41 chars each), lines 10-11 blank (one row each)
    const lines = Array.from({ length: 12 }, (_, i) => (i < 10 ? "a".repeat(41) : ""));
    const content = lines.join("\n");
    const state = { cursor: 11, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, content, DIMS, { wrap: true });
    assert.strictEqual(state.lineCount, 12);
    assert.strictEqual(state.rowCount, 22, "10 x 2 rows + 2 blank rows");
    assert.strictEqual(state.cursor, 9, "Cursor pinned back to the last non-blank line");
    assert.strictEqual(state.cursorRow, 18, "First row of line 9");
    assert.strictEqual(state.scrollOffset, 11, "ensureCursorVisible(18, 0, 8) -> 11, clamped to maxOffset 14");
    assert.strictEqual(state.scrollOffset, state.cursorRow - 8 + 1, "Offset derived from the cursor's first row, not the logical index");
    assert.notStrictEqual(state.scrollOffset, state.cursor, "Offset is not the logical cursor index");
    assert.strictEqual(state.maxScrollOffset, 14);
  });

  test("blank-line snap still works with wrap (a blank cursor line snaps to a non-blank neighbor)", () => {
    // 10 logical lines: lines 0-9 non-blank (41 chars), line 8 blank -> wait,
    // construct explicitly: lines 0..9, with line 4 blank.
    const lines = Array.from({ length: 10 }, (_, i) => (i === 4 ? "" : "a".repeat(41)));
    const content = lines.join("\n");
    const state = { cursor: 4, scrollOffset: 0 };
    normalizeScrollState(state, content, DIMS, { wrap: true });
    assert.strictEqual(state.cursor, 5, "Cursor snapped to the next non-blank line");
    assert.strictEqual(state.cursorRow, 9, "Line 5 starts at row 9 (four non-blank lines x 2 rows, then the blank row)");
    assert.strictEqual(state.scrollOffset, 2, "ensureCursorVisible(9, 0, 8) = 9 - 8 + 1");
    assert.strictEqual(state.rowCount, 19, "9 x 2 rows + 1 blank row");
  });

  test("lineCount is logical while rowCount is the wrapped total; offset is row-bounded", () => {
    const content = wrappedContent(10);
    const state = { cursor: 5, scrollOffset: 100 }; // stale offset
    normalizeScrollState(state, content, DIMS, { wrap: true });
    assert.strictEqual(state.lineCount, 10, "lineCount is logical");
    assert.strictEqual(state.rowCount, 20, "rowCount is the wrapped total");
    const maxRowOffset = Math.max(0, state.rowCount - 8);
    assert.ok(state.scrollOffset >= 0 && state.scrollOffset <= maxRowOffset, "scrollOffset stays row-bounded");
    assert.strictEqual(state.scrollOffset, 10, "ensureCursorVisible(10, 100, 8) keeps the cursor visible");
  });

  test("non-wrap path (wrap:false) keeps logical line counts and leaves rowCount unset", () => {
    const state = { cursor: 5, scrollOffset: 0 };
    normalizeScrollState(state, wrappedContent(10), DIMS, { wrap: false });
    assert.strictEqual(state.lineCount, 10, "Non-wrap path keeps logical lineCount");
    assert.strictEqual(state.rowCount, undefined, "Non-wrap path never sets rowCount");
    assert.strictEqual(state.scrollOffset, 0, "Cursor is inside the window, offset unchanged");
  });
});

describe("logicalLineForRow", () => {
  // 2 logical lines: line 0 = "short" (1 row), line 1 = 13 chars at cols 5
  // (3 rows: 5 + 5 + 3) -> rows = [line0, line1, line1, line1]
  const lines = ["short", "a".repeat(13)];
  const rows = buildRowModel(lines, 5);

  test("returns the owning logical line at each row index", () => {
    assert.deepStrictEqual(rows.map((r) => r.lineIndex), [0, 1, 1, 1]);
    assert.strictEqual(logicalLineForRow(rows, 0), 0);
    assert.strictEqual(logicalLineForRow(rows, 1), 1);
    assert.strictEqual(logicalLineForRow(rows, 2), 1);
    assert.strictEqual(logicalLineForRow(rows, 3), 1);
  });

  test("clamps out-of-range indexes into the rows array", () => {
    assert.strictEqual(logicalLineForRow(rows, 99), 1, "High index clamps to the last row");
    assert.strictEqual(logicalLineForRow(rows, -5), 0, "Negative index clamps to the first row");
    // A single-row fixture: a clamped out-of-range index lands on row 0 -> 0
    assert.strictEqual(logicalLineForRow([{ lineIndex: 0 }], 42), 0);
  });

  test("non-array rows settle at 0", () => {
    for (const bad of [null, undefined, "nope", 42, {}, [null, 42]]) {
      assert.strictEqual(logicalLineForRow(bad, 0), 0);
    }
  });

  test("empty rows settle at 0", () => {
    assert.strictEqual(logicalLineForRow([], 0), 0);
    assert.strictEqual(logicalLineForRow([], 7), 0);
    assert.strictEqual(logicalLineForRow([], -1), 0);
  });

  test("unusable rows settle at 0", () => {
    assert.strictEqual(logicalLineForRow([42, { lineIndex: 1 }, null], 0), 0);
    assert.strictEqual(logicalLineForRow([42, { lineIndex: 1 }, null], 2), 0);
  });

  test("non-wrap-shaped input (array of {lineIndex}) works", () => {
    const shape = [{ lineIndex: 0 }, { lineIndex: 1 }, { lineIndex: 1 }];
    assert.strictEqual(logicalLineForRow(shape, 0), 0);
    assert.strictEqual(logicalLineForRow(shape, 1), 1);
    assert.strictEqual(logicalLineForRow(shape, 2), 1);
  });
});

describe("pinHeaderToTop in wrap mode", () => {
  // 3 logical lines: line 0 = 11 chars at cols 5 (3 rows), line 1 and line 2
  // = 3 chars each (1 row each) -> rows = [0,0,0,1,2]
  const lines = ["a".repeat(11), "b".repeat(3), "c".repeat(3)];
  const rows = buildRowModel(lines, 5);

  test("sets scrollOffset to the header's first row (NOT the logical index)", () => {
    const state = { cursor: 0, followBottom: false, scrollOffset: 0 };
    pinHeaderToTop(state, 1, 2, rows);
    assert.strictEqual(state.cursor, 1);
    assert.strictEqual(state.scrollOffset, 3, "First row of line 1");
    assert.notStrictEqual(state.scrollOffset, 1, "Offset is the row, not the logical index");
    assert.strictEqual(state.followBottom, false);
  });

  test("followBottom is set when the destination is the last non-blank line", () => {
    const state = { cursor: 0, followBottom: false, scrollOffset: 0 };
    pinHeaderToTop(state, 2, 2, rows);
    assert.strictEqual(state.followBottom, true);
    assert.strictEqual(state.scrollOffset, 4, "First row of line 2");
  });

  test("fallback when no row matches the destination is 0", () => {
    const state = { cursor: 0, followBottom: false, scrollOffset: 2 };
    pinHeaderToTop(state, 99, 99, rows);
    assert.strictEqual(state.cursor, 99);
    assert.strictEqual(state.scrollOffset, 0, "Defensive fallback when no row owns the destination");
    assert.strictEqual(state.followBottom, true, "followBottom is still set from the destination");
  });

  test("rows omitted (non-wrap) keeps the existing behavior", () => {
    const state = { cursor: 0, followBottom: false, scrollOffset: 0 };
    pinHeaderToTop(state, 2, 2);
    assert.strictEqual(state.cursor, 2);
    assert.strictEqual(state.scrollOffset, 2, "Non-wrap pin still uses the logical index");
    assert.strictEqual(state.followBottom, true);
  });
});

describe("renderWatchFrame in wrap mode", () => {
  const ORANGE_BG = "\x1b[48;5;208m";
  const RESET = "\x1b[0m";

  let originalLines;
  let originalColumns;
  let originalStdoutWrite;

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

  function contentWrite(writes, marker) {
    const write = writes.find((w) => w.includes(marker));
    assert(write, "Should render the content rows");
    return write;
  }

  function bottomBarFrom(writes, rows) {
    const idx = writes.findIndex((w) => w === `\x1b[${rows};1H`);
    assert(idx !== -1, "Should write a cursor position for the bottom bar");
    return writes[idx + 1];
  }

  beforeEach(() => {
    originalLines = process.env.LINES;
    originalColumns = process.env.COLUMNS;
    originalStdoutWrite = process.stdout.write;
    process.env.LINES = "10";
    process.env.COLUMNS = "40";
  });

  afterEach(() => {
    if (originalLines === undefined) {
      delete process.env.LINES;
    } else {
      process.env.LINES = originalLines;
    }
    if (originalColumns === undefined) {
      delete process.env.COLUMNS;
    } else {
      process.env.COLUMNS = originalColumns;
    }
    process.stdout.write = originalStdoutWrite;
  });

  test("long content renders every row within the column budget", () => {
    // 10 lines x 41 chars = 20 rows; cursor 9 with a stale scalar offset.
    const content = wrappedContent(10);
    const state = { scrollOffset: 12, cursor: 9 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, { wrap: true });
    });
    assert.strictEqual(state.scrollOffset, 12, "Row offset stored on state");
    assert.strictEqual(state.maxHOffset, 0, "Horizontal pan is forced to zero");
    assert.strictEqual(state.hScrollOffset, 0);
    const rendered = contentWrite(writes, "aaa").split("\n");
    assert.strictEqual(rendered.length, 8, "Visible window shows exactly visibleRows rows");
    for (const row of rendered) {
      assert.ok(stripAnsi(row).length <= 40, `Row overflows the width: ${JSON.stringify(row)}`);
    }
    const highlighted = rendered.filter((r) => r.includes("\x1b[7m"));
    assert.strictEqual(highlighted.length, 2, "The cursor logical line's rows (18, 19) are highlighted");
  });

  test("the cursor line is highlighted across ALL its rows (no truncation)", () => {
    // 80 chars at cols 40 -> 2 rows: [40 a's + RESET] and [40 a's]
    const content = "b".repeat(80);
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, { wrap: true });
    });
    const rendered = contentWrite(writes, "bbb").split("\n");
    assert.strictEqual(rendered.length, 2, "Both wrapped rows are rendered");
    for (const row of rendered) {
      assert(row.startsWith("\x1b[7m"), "Row starts with the reverse-video sequence");
      assert(row.endsWith(RESET), "Row is terminated with a reset");
      assert.strictEqual(stripAnsi(row), "b".repeat(40), "Full row content survives (no truncation)");
    }
  });

  test("the H pan indicator is dropped; the line segment uses logical counts", () => {
    // Wide enough terminal so the mode tag, branch and line segment all fit.
    process.env.COLUMNS = "80";
    const content = "c".repeat(120);
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, { wrap: true });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("main"), "Branch is shown");
    assert(plain.includes("line 1/1"), "Logical line segment (cursor + 1 / logical lines)");
    assert(!plain.includes("H "), "No H x/y pan indicator");
    assert(!plain.includes("line 1/3"), "Row counts are never shown");
    assert(plain.includes("(q to quit)"), "(q to quit) hint is shown");
    assert(plain.length <= 80, "Fits the terminal width");
  });

  test("search matches are clipped to each wrapped row", () => {
    // 43 chars at cols 40 -> rows: [40 d's + RESET] and [3 d's]
    const content = `${"d".repeat(43)}\n${"e"}`;
    const state = { scrollOffset: 0, cursor: 1 };
    const search = {
      query: "d",
      open: false,
      error: null,
      matches: [{ lineIndex: 0, spans: [{ start: 38, end: 43 }] }],
      counter: "1/1",
    };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, search, { wrap: true });
    });
    const rendered = contentWrite(writes, "ddd").split("\n");
    assert.strictEqual(rendered.length, 3, "Both continuation rows + the cursor row");
    assert(rendered[1].includes(ORANGE_BG), "The continuation row carries the orange-bg span after the cut");
    assert.strictEqual(stripAnsi(rendered[1]), "ddd", "The continuation row is not truncated");
    assert(rendered[0].includes(ORANGE_BG), "The cut row carries the orange-bg span past the 38th char");
    for (const row of rendered) {
      assert.ok(stripAnsi(row).length <= 40, `Row overflows the width: ${JSON.stringify(row)}`);
    }
    // The cursor line (separate single row) is highlighted and not spanned
    assert(rendered[2].includes("\x1b[7m"), "The cursor row is highlighted");
    assert(!rendered[2].includes(ORANGE_BG), "No span on the cursor line");
  });

  test("short content renders byte-identical to the non-wrap path", () => {
    const content = "short line";
    const state = { scrollOffset: 0, cursor: 0 };
    const wrapWrites = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, { wrap: true });
    });
    const nonWrapWrites = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null);
    });
    assert.deepStrictEqual(wrapWrites, nonWrapWrites, "Wrap mode must not change the output for short content");
    const rendered = contentWrite(wrapWrites, "short line").split("\n");
    assert.strictEqual(rendered.length, 1, "Single short line renders as one row");
    assert(rendered[0].startsWith("\x1b[7m"), "Row starts with the reverse-video sequence");
    assert(rendered[0].endsWith(RESET), "Row is terminated with a reset");
    assert.strictEqual(stripAnsi(rendered[0]).length, 40, "Full-width (padded, not truncated)");
    assert.strictEqual(stripAnsi(rendered[0]).trim(), "short line");
  });
});
