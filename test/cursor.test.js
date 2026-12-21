import { describe, test } from "node:test";
import assert from "node:assert";
import {
  moveCursor,
  ensureCursorVisible,
  nextFileHeaderIndex,
  prevFileHeaderIndex,
  pinHeaderToTop,
  normalizeScrollState,
  isBlankLine,
  isSkipLine,
  findNonBlankIndex,
} from "../src/session-helpers.js";

const DIMS = { rows: 10, cols: 80 }; // visible rows = 8 (2 status bar rows)
const CONTENT = Array(100).fill("line").join("\n"); // 100 lines

describe("moveCursor", () => {
  test("moves the cursor down and clamps at the bottom", () => {
    assert.strictEqual(moveCursor(0, 1, 10), 1, "plain move down");
    assert.strictEqual(moveCursor(5, 100, 10), 9, "clamps at last line");
    assert.strictEqual(moveCursor(9, 1, 10), 9, "stays at last line");
  });

  test("moves the cursor up and clamps at the top", () => {
    assert.strictEqual(moveCursor(5, -10, 10), 0, "negative delta lands on 0");
    assert.strictEqual(moveCursor(0, -1, 10), 0, "stays at top");
  });

  test("returns 0 when lineCount is not positive", () => {
    assert.strictEqual(moveCursor(5, 1, 0), 0);
    assert.strictEqual(moveCursor(5, -1, 0), 0);
    assert.strictEqual(moveCursor(3, 1, -1), 0);
  });
});

describe("ensureCursorVisible", () => {
  test("returns the cursor as the offset when the cursor is above the window", () => {
    assert.strictEqual(ensureCursorVisible(2, 10, 8), 2);
  });

  test("returns cursor - visibleRows + 1 when the cursor is below the window", () => {
    assert.strictEqual(ensureCursorVisible(10, 0, 8), 3);
  });

  test("keeps the offset unchanged when the cursor is inside the window", () => {
    assert.strictEqual(ensureCursorVisible(5, 0, 8), 0);
    assert.strictEqual(ensureCursorVisible(7, 2, 8), 2);
  });

  test("keeps the offset unchanged when the cursor sits exactly at the edge", () => {
    assert.strictEqual(ensureCursorVisible(5, 5, 8), 5);
  });
});

describe("nextFileHeaderIndex", () => {
  test("returns the first header strictly greater than the cursor", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 0), 5);
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 1), 5);
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 7), 10);
  });

  test("skips the header the cursor is sitting on", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 5), 10);
  });

  test("returns undefined when no header is below the cursor", () => {
    assert.strictEqual(nextFileHeaderIndex([0, 5, 10], 10), undefined);
  });
});

describe("prevFileHeaderIndex", () => {
  test("returns the last header strictly less than the cursor", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 9), 5);
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 7), 5);
  });

  test("does not re-land on the header the cursor is sitting on", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 5), 0);
  });

  test("returns undefined when no header is above the cursor", () => {
    assert.strictEqual(prevFileHeaderIndex([0, 5, 10], 0), undefined);
  });
});

describe("normalizeScrollState", () => {
  test("fresh initial state: cursor 0, offset 0, lineCount set", () => {
    const state = { scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.lineCount, 100);
    assert.strictEqual(state.cursor, 0);
    assert.strictEqual(state.scrollOffset, 0);
    assert.strictEqual(state.maxScrollOffset, 92);
  });

  test("preserves the cursor (not at bottom) across refresh, offset derived", () => {
    const state = { cursor: 50, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.lineCount, 100);
    assert.strictEqual(state.cursor, 50, "Cursor preserved at its absolute index");
    assert.strictEqual(state.maxScrollOffset, 92);
    assert.strictEqual(state.scrollOffset, 43, "Offset derived to keep the cursor visible: 50 - 8 + 1");
  });

  test("followBottom pin with a trailing anchor line lands on the last navigable line", () => {
    const lines = ["a", "b", "c", "d", "e", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m"];
    const state = { cursor: 5, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), DIMS);
    assert.strictEqual(state.cursor, 4, "Pin lands on the last navigable line, not the trailing anchor");
  });

  test("followBottom pin with a trailing gap-marker line lands on the last navigable line", () => {
    const lines = ["a", "b", "c", "d", "e", "\x1b[2m··· 5 unchanged lines ···\x1b[0m"];
    const state = { cursor: 5, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, lines.join("\n"), DIMS);
    assert.strictEqual(state.cursor, 4, "Pin lands on the last navigable line, not the trailing gap marker");
  });

  test("followBottom pins the cursor to the last line across refresh", () => {
    const state = { cursor: 99, followBottom: true, scrollOffset: 92 };
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.cursor, 99);
    assert.strictEqual(state.scrollOffset, 92);
    assert.strictEqual(state.scrollOffset, state.maxScrollOffset);

    // Content grows — the pinned cursor follows the new last line
    const grown = Array(150).fill("line").join("\n");
    normalizeScrollState(state, grown, DIMS);
    assert.strictEqual(state.lineCount, 150);
    assert.strictEqual(state.cursor, 149, "Cursor pinned to the new last line");
    assert.strictEqual(state.maxScrollOffset, 142, "150 - 8");
    assert.strictEqual(state.scrollOffset, 142, "Offset derived from the pinned cursor: 149 - 8 + 1");
    assert.strictEqual(state.scrollOffset, state.maxScrollOffset);
  });

  test("clamps a stale cursor when content shrinks below it", () => {
    const state = { cursor: 90, scrollOffset: 80 };
    normalizeScrollState(state, Array(20).fill("line").join("\n"), DIMS);
    assert.strictEqual(state.lineCount, 20);
    assert.strictEqual(state.cursor, 19, "Cursor clamped into [0, lineCount - 1]");
    assert.strictEqual(state.maxScrollOffset, 12, "20 - 8");
    assert.strictEqual(state.scrollOffset, 12, "Offset clamped to maxOffset");
  });

  test("offset is re-derived from the cursor, staying within [0, maxOffset]", () => {
    // A stale offset above the current max is re-derived from the cursor
    // (cursor at the top) rather than clamped from the stale value.
    const state = { cursor: 0, scrollOffset: 200 };
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.maxScrollOffset, 92);
    assert(
      state.scrollOffset >= 0 && state.scrollOffset <= state.maxScrollOffset,
      "Offset within [0, maxOffset]",
    );
    assert.strictEqual(state.scrollOffset, 0, "Offset re-derived from the cursor");
  });

  test("maxOffset clamp binds when content shrinks below the derived offset", () => {
    // Content shrank: 20 lines, visible rows 8 -> maxOffset 12. Cursor is
    // clamped to 19; the inside-window offset of 12 stays inside range.
    const state = { cursor: 18, scrollOffset: 12 };
    normalizeScrollState(state, Array(20).fill("line").join("\n"), DIMS);
    assert.strictEqual(state.maxScrollOffset, 12);
    assert(state.scrollOffset >= 0 && state.scrollOffset <= 12, "Offset within [0, maxOffset]");
    assert.strictEqual(state.scrollOffset, 12, "Derived offset clamped to maxOffset");
  });

  test("clamps horizontal pan independently of the cursor", () => {
    const content = Array.from({ length: 20 }, (_, i) =>
      i === 5 ? `wide line ${"x".repeat(80)}` : `line ${i}`,
    ).join("\n");
    const state = { scrollOffset: 0, cursor: 0, hScrollOffset: 100, maxHOffset: 0 };
    normalizeScrollState(state, content, { rows: 10, cols: 50 });
    assert.strictEqual(state.maxHOffset, 40, "Widest line (90 cols) overflows 50-col terminal by 40");
    assert.strictEqual(state.hScrollOffset, 40, "Pan clamped to the widest line's overflow");
  });
});

describe("normalizeScrollState typewriterCursor", () => {
  test("mid-content: offset follows the cursor to the middle of the window", () => {
    const state = { cursor: 50, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 50, "Cursor preserved at its absolute index");
    assert.strictEqual(state.scrollOffset, 46, "Offset derived as cursor - middleRow: 50 - 4");
  });

  test("boundary: cursor 4 -> offset 0; cursor 5 -> offset 1", () => {
    const state4 = { cursor: 4, scrollOffset: 0 };
    normalizeScrollState(state4, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state4.cursor, 4);
    assert.strictEqual(state4.scrollOffset, 0, "cursor - middleRow = 0, clamped at top");

    const state5 = { cursor: 5, scrollOffset: 0 };
    normalizeScrollState(state5, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state5.cursor, 5);
    assert.strictEqual(state5.scrollOffset, 1, "cursor - middleRow = 1");
  });

  test("top edge: cursor 2 -> offset 0 (clamped), cursor stays 2", () => {
    const state = { cursor: 2, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 2);
    assert.strictEqual(state.scrollOffset, 0, "Offset clamped to 0 (cursor - middleRow < 0)");
  });

  test("bottom edge: cursor 99 -> offset 92 (min(99 - 4, maxOffset 92))", () => {
    const state = { cursor: 99, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 99);
    assert.strictEqual(state.scrollOffset, 92, "Offset clamped to maxOffset: 99 - 4 = 95 -> 92");
  });

  test("followBottom: pinned cursor keeps the offset clamped at maxOffset", () => {
    const state = { cursor: 99, followBottom: true, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 99, "Cursor pinned to the last line");
    assert.strictEqual(state.scrollOffset, 92, "Offset clamped to maxOffset");
  });

  test("blank-line snap: cursor on a blank line snaps first, then the offset derives from the snapped cursor", () => {
    // 20 lines, lines 9-10 blank; cursor lands on blank line 9.
    const content = Array.from({ length: 20 }, (_, i) => (i === 9 || i === 10 ? "" : "line"));
    const state = { cursor: 9, scrollOffset: 0 };
    normalizeScrollState(state, content.join("\n"), DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 11, "Cursor snapped past blank lines 9-10 to 11");
    assert.strictEqual(state.scrollOffset, 7, "Offset derived from the snapped cursor: 11 - 4");
  });

  test("anchor-line snap: cursor on an anchor line snaps first, then the offset derives from the snapped cursor", () => {
    // 20 lines, lines 9-10 are hunk anchors; cursor lands on anchor line 9.
    const content = Array.from({ length: 20 }, (_, i) => (i === 9 || i === 10 ? "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m" : "line"));
    const state = { cursor: 9, scrollOffset: 0 };
    normalizeScrollState(state, content.join("\n"), DIMS, { typewriterCursor: true });
    assert.strictEqual(state.cursor, 11, "Cursor snapped past anchor lines 9-10 to 11");
    assert.strictEqual(state.scrollOffset, 7, "Offset derived from the snapped cursor: 11 - 4");
  });

  test("gap-line snap: cursor on a gap marker snaps off to the next navigable line", () => {
    // 20 lines, lines 9-10 are gap markers; cursor lands on gap line 9.
    const content = Array.from({ length: 20 }, (_, i) => (i === 9 || i === 10 ? "\x1b[2m··· 5 unchanged lines ···\x1b[0m" : "line"));
    const state = { cursor: 9, scrollOffset: 0 };
    normalizeScrollState(state, content.join("\n"), DIMS);
    assert.strictEqual(state.cursor, 11, "Cursor snapped past gap lines 9-10 to 11");
  });

  test("default mode (options omitted) is unchanged", () => {
    const state = { cursor: 50, scrollOffset: 0 };
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.cursor, 50);
    assert.strictEqual(state.scrollOffset, 43, "ensureCursorVisible: 50 - 8 + 1");
  });
});

describe("blank-line helpers", () => {
  test("isBlankLine is true for ANSI-only lines", () => {
    assert.strictEqual(isBlankLine("\x1b[1m\x1b[0m"), true, "SGR-only line is blank");
  });

  test("isBlankLine is true for trimmed whitespace", () => {
    assert.strictEqual(isBlankLine("   "), true);
    assert.strictEqual(isBlankLine("\t  \t"), true);
  });

  test("isBlankLine is false for real content", () => {
    assert.strictEqual(isBlankLine("  code "), false);
  });

  test("isBlankLine is true for the empty string", () => {
    assert.strictEqual(isBlankLine(""), true);
  });

  test("isBlankLine is false for ANSI-wrapped real content", () => {
    assert.strictEqual(isBlankLine("\x1b[32mhello\x1b[0m"), false);
  });

  test("findNonBlankIndex returns the same line when already on a non-blank line", () => {
    const lines = ["a", "b", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 1, "forward");
    assert.strictEqual(findNonBlankIndex(lines, 1, -1), 1, "backward");
  });

  test("findNonBlankIndex skips blanks forward to the next line", () => {
    const lines = ["a", "", "", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 3);
  });

  test("findNonBlankIndex skips blanks backward to the previous line", () => {
    const lines = ["a", "", "", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 2, -1), 0);
  });

  test("findNonBlankIndex falls back forward when the search direction finds nothing", () => {
    // Nothing above the cursor: searching backward finds nothing, so it
    // falls back to the opposite direction (down) from one step past the start.
    const lines = ["", "", "c", "d"];
    assert.strictEqual(findNonBlankIndex(lines, 1, -1), 2);
  });

  test("findNonBlankIndex falls back backward when the search direction finds nothing", () => {
    // Nothing below the cursor: searching forward finds nothing, so it falls
    // back to the opposite direction (up) from one step past the start.
    const lines = ["a", "", ""];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 0);
  });

  test("findNonBlankIndex returns 0 for an empty lines array", () => {
    assert.strictEqual(findNonBlankIndex([], 0, 1), 0);
    assert.strictEqual(findNonBlankIndex([], 99, -1), 0);
  });

  test("findNonBlankIndex clamps the start index into the content", () => {
    const lines = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
    assert.strictEqual(findNonBlankIndex(lines, 99, 1), 9, "forward clamps to the last line");
    assert.strictEqual(findNonBlankIndex(lines, 99, -1), 9, "backward clamps to the last line");
  });

  test("findNonBlankIndex falls back to the clamped start index when every line is blank", () => {
    const lines = ["", "", ""];
    assert.strictEqual(findNonBlankIndex(lines, 2, 1), 2, "forward search direction");
    assert.strictEqual(findNonBlankIndex(lines, 2, -1), 2, "backward search direction");
    assert.strictEqual(findNonBlankIndex([""], 0, 1), 0);
  });

  test("findNonBlankIndex skips anchor and gap lines forward to the next line", () => {
    const lines = ["a", "@@ -10,4 +12,7 @@", "··· 5 unchanged lines ···", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 3, "skips anchor and gap lines forward");
  });

  test("findNonBlankIndex skips anchor and gap lines backward to the previous line", () => {
    const lines = ["a", "@@ -10,4 +12,7 @@", "··· 5 unchanged lines ···", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 2, -1), 0, "skips gap and anchor lines backward");
  });

  test("findNonBlankIndex snaps past a leading anchor line at line 0", () => {
    const lines = ["@@ -1,1 +1,1 @@", "b", "c"];
    assert.strictEqual(findNonBlankIndex(lines, 0, 1), 1, "forward lands past the anchor");
    assert.strictEqual(findNonBlankIndex(lines, 0, -1), 1, "backward falls back forward");
  });

  test("findNonBlankIndex falls back to the start index when every line is a skip line", () => {
    const lines = ["@@ -1,1 +1,1 @@", "··· 5 unchanged lines ···", ""];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 1, "forward: nothing navigable, returns the start index");
    assert.strictEqual(findNonBlankIndex(lines, 1, -1), 1, "backward: nothing navigable, returns the start index");
  });

  test("findNonBlankIndex skips ANSI-wrapped anchor and gap lines", () => {
    const lines = ["a", "\x1b[2m@@ -10,4 +12,7 @@\x1b[0m", "\x1b[2m··· 5 unchanged lines ···\x1b[0m", "b"];
    assert.strictEqual(findNonBlankIndex(lines, 1, 1), 3);
    assert.strictEqual(findNonBlankIndex(lines, 2, -1), 0);
  });
});

describe("isSkipLine", () => {
  test("is true for blank and formatting-only lines", () => {
    assert.strictEqual(isSkipLine("   "), true, "whitespace-only");
    assert.strictEqual(isSkipLine("\x1b[2m\x1b[0m"), true, "ANSI-only");
    assert.strictEqual(isSkipLine(""), true, "empty string");
    assert.strictEqual(isSkipLine(undefined), true, "undefined input");
    assert.strictEqual(isSkipLine(null), true, "null input");
  });

  test("is true for hunk anchor lines, bare and ANSI-wrapped", () => {
    assert.strictEqual(isSkipLine("@@ -10,4 +12,7 @@"), true);
    assert.strictEqual(isSkipLine("@@ -10 +12 @@"), true, "no counts");
    assert.strictEqual(isSkipLine("\x1b[2m@@ -10,4 +12,7 @@\x1b[0m"), true, "dim-wrapped");
  });

  test("is true for gap markers, bare and ANSI-wrapped", () => {
    assert.strictEqual(isSkipLine("··· 5 unchanged lines ···"), true);
    assert.strictEqual(isSkipLine("\x1b[2m··· 5 unchanged lines ···\x1b[0m"), true, "dim-wrapped");
  });

  test("is false for normal content, file headers and no-newline markers", () => {
    assert.strictEqual(isSkipLine("  1 │    7  hello"), false);
    assert.strictEqual(isSkipLine("● mod ./file.js (+1, -2)"), false, "file header");
    assert.strictEqual(isSkipLine("\\ No newline at end of file"), false, "no-newline marker");
  });
});

describe("pinHeaderToTop", () => {
  test("pins the destination to the top of the visible window", () => {
    const state = { cursor: 30, scrollOffset: 0, followBottom: false };
    pinHeaderToTop(state, 40, 99);
    assert.strictEqual(state.cursor, 40, "Cursor moved onto the header");
    assert.strictEqual(state.scrollOffset, 40, "Offset pinned to the header so it is the first visible line");
    assert.strictEqual(state.followBottom, false, "Not following the bottom (destination is not the last non-blank line)");
  });

  test("sets followBottom when the destination is the last non-blank line", () => {
    const state = { cursor: 30, scrollOffset: 0, followBottom: false };
    pinHeaderToTop(state, 99, 99);
    assert.strictEqual(state.cursor, 99);
    assert.strictEqual(state.scrollOffset, 99);
    assert.strictEqual(state.followBottom, true, "Destination is the last non-blank line");
  });

  test("pin at a header survives normalization with the header as the first visible line", () => {
    const state = { cursor: 30, scrollOffset: 0, followBottom: false };
    pinHeaderToTop(state, 40, 99);
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.cursor, 40, "Cursor stays on the header");
    assert.strictEqual(state.scrollOffset, 40, "Header is the first visible line");
    assert.strictEqual(state.maxScrollOffset, 92);
  });

  test("clamps at the end: pinning the last non-blank line keeps it visible", () => {
    const state = { cursor: 30, scrollOffset: 0, followBottom: false };
    pinHeaderToTop(state, 99, 99);
    normalizeScrollState(state, CONTENT, DIMS);
    assert.strictEqual(state.cursor, 99, "Cursor stays on the last non-blank line");
    assert.strictEqual(state.scrollOffset, 92, "Offset clamped to maxOffset (100 lines - 8 visible rows)");
  });
});
