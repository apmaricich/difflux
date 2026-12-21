import { describe, test } from "node:test";
import assert from "node:assert";
import { getTerminalDimensions } from "../src/terminal.js";
import {
  normalizeScrollState,
  moveCursor,
  nextFileHeaderIndex,
  prevFileHeaderIndex,
  findFileHeaderOffsets,
} from "../src/session-helpers.js";

describe("terminal resize behavior", () => {
  test("detects smaller terminal after SIGWINCH", () => {
    process.env.LINES = "40";
    process.env.COLUMNS = "120";
    const before = getTerminalDimensions();
    assert.strictEqual(before.rows, 40);

    process.env.LINES = "20";
    process.env.COLUMNS = "80";
    const after = getTerminalDimensions();
    assert.strictEqual(after.rows, 20, "Should detect smaller height after resize");
    assert.strictEqual(after.cols, 80, "Should detect smaller width after resize");
  });

  test("detects larger terminal after SIGWINCH", () => {
    process.env.LINES = "20";
    process.env.COLUMNS = "80";
    const before = getTerminalDimensions();
    assert.strictEqual(before.rows, 20);

    process.env.LINES = "50";
    process.env.COLUMNS = "150";
    const after = getTerminalDimensions();
    assert.strictEqual(after.rows, 50, "Should detect larger height after resize");
    assert.strictEqual(after.cols, 150, "Should detect larger width after resize");
  });

  test("scroll offset clamped when terminal shrinks", () => {
    // 100 lines of content, terminal shrinks so visible rows = 8, maxOffset = 92
    const content = Array(100).fill("line").join("\n");
    const dims = { rows: 10, cols: 80 };

    // User was scrolled to the bottom (followBottom): the cursor follows the new bottom.
    const followState = { scrollOffset: 99, maxScrollOffset: 98, cursor: 99, followBottom: true };
    normalizeScrollState(followState, content, dims);
    assert.strictEqual(followState.maxScrollOffset, 92, "Max offset computed from shrink");
    assert.strictEqual(followState.cursor, 99, "Cursor pinned to the last line");
    assert.strictEqual(followState.scrollOffset, 92, "User at bottom follows new bottom");

    // User scrolled up (not at the bottom): cursor position preserved, clamped into range.
    const preserveState = { scrollOffset: 10, maxScrollOffset: 50, cursor: 10, followBottom: false };
    normalizeScrollState(preserveState, content, dims);
    assert.strictEqual(preserveState.maxScrollOffset, 92);
    assert.strictEqual(preserveState.cursor, 10, "Cursor preserved in middle");
    assert.strictEqual(preserveState.scrollOffset, 10, "User scrolled up keeps position");
  });

  test("scroll offset preserved when terminal grows", () => {
    const content = Array(100).fill("line").join("\n");
    // Terminal grows to 100 rows: visible = 98, maxOffset = 2
    const dims = { rows: 100, cols: 80 };

    // User was at the bottom of the old (smaller) layout: follows new bottom.
    const followState = { scrollOffset: 50, maxScrollOffset: 50, cursor: 99, followBottom: true };
    normalizeScrollState(followState, content, dims);
    assert.strictEqual(followState.maxScrollOffset, 2);
    assert.strictEqual(followState.scrollOffset, 2, "User at old bottom follows new bottom");

    // User scrolled up: preserved, clamped to the new max offset.
    const preserveState = { scrollOffset: 1, maxScrollOffset: 50, cursor: 1, followBottom: false };
    normalizeScrollState(preserveState, content, dims);
    assert.strictEqual(preserveState.maxScrollOffset, 2);
    assert.strictEqual(preserveState.scrollOffset, 1, "User scrolled up keeps position");
    assert.strictEqual(preserveState.cursor, 1, "Cursor preserved in middle");
  });

  test("initial state starts at the top, not at the bottom", () => {
    const content = Array(100).fill("line").join("\n");
    const dims = { rows: 10, cols: 80 }; // maxOffset = 92

    // Fresh watch session: cursor and offset are 0. This must NOT be treated
    // as "at the bottom" — the view starts at the first line.
    const state = { scrollOffset: 0, maxScrollOffset: 0, cursor: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.cursor, 0, "Initial cursor starts at the top");
    assert.strictEqual(state.scrollOffset, 0, "Initial view starts at the top");
    assert.strictEqual(state.maxScrollOffset, 92, "Max offset computed from content size");
  });

  test("max offset zero when content fits entirely", () => {
    const content = Array(10).fill("line").join("\n");
    const dims = { rows: 50, cols: 80 }; // visible rows = 48, maxOffset = 0

    const state = { scrollOffset: 5, maxScrollOffset: 10, cursor: 5 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.maxScrollOffset, 0, "No scrolling when content fits");
    assert.strictEqual(state.scrollOffset, 0, "Offset clamped to zero");
    assert.strictEqual(state.cursor, 5, "Cursor clamped into range");
  });
});

describe("page up/down scrolling", () => {
  const content = Array(100).fill("line").join("\n");
  const dims = { rows: 10, cols: 80 }; // visible rows = 8, maxOffset = 92

  test("page down moves the cursor one page and the offset derives from it", () => {
    const state = { scrollOffset: 0, maxScrollOffset: 0, cursor: 0 };
    normalizeScrollState(state, content, dims);
    state.cursor = moveCursor(state.cursor, 8, state.lineCount);
    assert.strictEqual(state.cursor, 8, "Cursor moved one page");
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.scrollOffset, 1, "Offset derived from the cursor");
    assert.strictEqual(state.scrollOffset, 1, "Offset stays within range");
  });

  test("cursor at the last line derives offset === maxOffset", () => {
    const state = { scrollOffset: 0, maxScrollOffset: 0, cursor: 99 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.cursor, 99);
    assert.strictEqual(state.scrollOffset, 92);
    assert.strictEqual(state.scrollOffset, state.maxScrollOffset);
  });

  test("cursor at the top derives offset 0", () => {
    const state = { scrollOffset: 50, maxScrollOffset: 92, cursor: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.cursor, 0);
    assert.strictEqual(state.scrollOffset, 0, "Offset stays at the top");
  });

  test("page up clamps the cursor at the top", () => {
    const state = { scrollOffset: 0, maxScrollOffset: 0, cursor: 3 };
    normalizeScrollState(state, content, dims);
    state.cursor = moveCursor(state.cursor, -8, state.lineCount);
    assert.strictEqual(state.cursor, 0, "Cursor clamped at top");
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.scrollOffset, 0);
  });
});

describe("file header offsets", () => {
  const BOLD = "\x1b[1m";
  const RESET = "\x1b[0m";

  function headerLine(path, counts) {
    return `${BOLD}● ${path}${RESET} ${counts}`;
  }

  test("findFileHeaderOffsets detects ANSI-embedded headers", () => {
    const lines = [
      headerLine("./a.js", "(+1, -0)"),
      "line one",
      "line two",
      headerLine("./b.js", "(+2, -1)"),
      "line three",
    ];
    assert.deepStrictEqual(findFileHeaderOffsets(lines), [0, 3]);
  });

  test("findFileHeaderOffsets ignores lines that merely mention ●", () => {
    const lines = ["prefix ● not a header", "● real header but no ANSI"];
    // trimmed content must start with "● "
    assert.deepStrictEqual(findFileHeaderOffsets(lines), [1]);
  });

  test("nextFileHeaderIndex lands on the first header strictly below the cursor", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 0), 5, "first header below cursor 0");
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 1), 5, "next header below cursor 1");
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 7), 10, "next header below cursor 7");
  });

  test("nextFileHeaderIndex skips the header the cursor is sitting on", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 5), 10, "cursor on the header at 5 skips it");
  });

  test("nextFileHeaderIndex returns undefined when no header is below", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 10), undefined);
  });

  test("prevFileHeaderIndex lands on the last header strictly above the cursor", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 9), 5);
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 7), 5);
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 10), 5, "cursor on the last header still picks the previous one");
  });

  test("prevFileHeaderIndex skips the header the cursor is sitting on", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 5), 0, "cursor on header 5 does not re-land on it");
  });

  test("prevFileHeaderIndex returns undefined when no header is above", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 0), undefined);
  });

  test("next/prev land directly ON the header, not one line above it", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 0), 5, "next header is the header line itself");
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 10), 5, "previous header is the header line itself");
  });
});

describe("horizontal pan state", () => {
  const content = Array.from({ length: 20 }, (_, i) =>
    i === 5 ? `wide line ${"x".repeat(80)}` : `line ${i}`,
  ).join("\n");

  test("normalizes hScrollOffset to the widest line's overflow", () => {
    const dims = { rows: 10, cols: 50 };
    const state = { scrollOffset: 0, maxScrollOffset: 0, hScrollOffset: 100, maxHOffset: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.maxHOffset, 40, "widest line (90 cols) overflows 50-col terminal by 40");
    assert.strictEqual(state.hScrollOffset, 40, "offset clamped to the widest line's overflow");
  });

  test("keeps a valid horizontal offset across normalization", () => {
    const dims = { rows: 10, cols: 50 };
    const state = { scrollOffset: 0, maxScrollOffset: 0, hScrollOffset: 10, maxHOffset: 40 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.hScrollOffset, 10, "offset within range is preserved");
    assert.strictEqual(state.maxHOffset, 40);
  });

  test("hScrollOffset stays at 0 when content fits", () => {
    const dims = { rows: 10, cols: 50 };
    const shortContent = "a\nb\nc";
    const state = { scrollOffset: 0, maxScrollOffset: 0, hScrollOffset: 5, maxHOffset: 5 };
    normalizeScrollState(state, shortContent, dims);
    assert.strictEqual(state.maxHOffset, 0);
    assert.strictEqual(state.hScrollOffset, 0);
  });
});

describe("normalizeScrollState blank-skipping", () => {
  const blankDims = { rows: 10, cols: 80 }; // visible rows = 8

  test("snaps a stale cursor off a blank line", () => {
    // Cursor is stale: line 2 of the new content is blank.
    const lines = ["a", "b", "", "d", "e"];
    const state = { cursor: 2, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), blankDims);
    assert.strictEqual(state.cursor, 3, "Cursor snapped to the next non-blank line");
  });

  test("snaps a stale cursor off an anchor line", () => {
    // Cursor is stale: line 2 of the new content is a hunk anchor.
    const lines = ["a", "b", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m", "d", "e"];
    const state = { cursor: 2, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), blankDims);
    assert.strictEqual(state.cursor, 3, "Cursor snapped to the next navigable line past the anchor");
  });

  test("snaps a stale cursor off a gap-marker line", () => {
    // Cursor is stale: line 2 of the new content is a gap marker.
    const lines = ["a", "b", "\x1b[2m··· 5 unchanged lines ···\x1b[0m", "d", "e"];
    const state = { cursor: 2, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), blankDims);
    assert.strictEqual(state.cursor, 3, "Cursor snapped to the next navigable line past the gap marker");
  });

  test("followBottom pin with a blank last line lands on the last non-blank line", () => {
    const lines = ["a", "b", "c", "d", "e", ""];
    const state = { cursor: 5, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), blankDims);
    assert.strictEqual(state.cursor, 4, "Pin lands on the last non-blank line, not the blank tail");
  });

  test("followBottom pin with normal content is unchanged", () => {
    const lines = ["a", "b", "c", "d", "e"];
    const state = { cursor: 4, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), blankDims);
    assert.strictEqual(state.cursor, 4, "Pin on a non-blank last line stays put");
  });
});
