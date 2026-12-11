import { describe, test } from "node:test";
import assert from "node:assert";
import {
  splitLineRows,
  buildRowModel,
  clipSpansToRow,
  cursorRowFor,
  renderWrappedOutput,
} from "../src/wordwrap.js";
import { lineVisibleWidth } from "../src/terminal.js";
import { ANSI } from "../src/constants.js";

describe("splitLineRows", () => {
  test("returns [] for non-string lines", () => {
    for (const line of [null, undefined, 42, {}, []]) {
      assert.deepStrictEqual(splitLineRows(line, 10), [], `input ${JSON.stringify(line)}`);
    }
  });

  test("returns a single row byte-identical to the input when cols is unusable", () => {
    for (const cols of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, "abc"]) {
      assert.deepStrictEqual(
        splitLineRows("hello world", cols),
        ["hello world"],
        `cols ${cols}`,
      );
    }
  });

  test("returns a single row byte-identical to the input for a short line", () => {
    assert.deepStrictEqual(splitLineRows("hello", 10), ["hello"]);
  });

  test("returns a single row byte-identical to the input when the line is exactly cols wide", () => {
    assert.deepStrictEqual(splitLineRows("hello", 5), ["hello"]);
  });

  test("returns a single byte-identical row for a short line with open SGR state", () => {
    assert.deepStrictEqual(splitLineRows("\x1b[1mhello", 100), ["\x1b[1mhello"]);
  });

  test("returns a single empty row for an empty line", () => {
    assert.deepStrictEqual(splitLineRows("", 10), [""]);
  });

  test("splits a long line into rows within the budget", () => {
    const line = "a".repeat(13);
    const rows = splitLineRows(line, 5);
    assert.strictEqual(rows.length, 3);
    for (const row of rows) {
      assert.ok(lineVisibleWidth(row) <= 5, `row too wide: ${JSON.stringify(row)}`);
    }
  });

  test("total visible chars across rows equals the original visible char count", () => {
    const line = "abcdefghijklm";
    const rows = splitLineRows(line, 5);
    const total = rows.reduce((n, row) => n + lineVisibleWidth(row), 0);
    assert.strictEqual(total, lineVisibleWidth(line));
  });

  test("every cut row ends with an ANSI.RESET; the last row does not", () => {
    const rows = splitLineRows("a".repeat(13), 5);
    for (const row of rows.slice(0, -1)) {
      assert.ok(row.endsWith(ANSI.RESET), `row ${JSON.stringify(row)} must end with RESET`);
    }
    assert.ok(!rows[rows.length - 1].endsWith(ANSI.RESET));
  });

  test("every row of a multi-cut line fits the budget", () => {
    const line = "abcdefghijklmnopqrst"; // 19 chars
    const rows = splitLineRows(line, 5);
    assert.strictEqual(rows.length, 4); // 5 + 5 + 5 + 4
    for (const row of rows) {
      assert.ok(lineVisibleWidth(row) <= 5, `row too wide: ${JSON.stringify(row)}`);
    }
    const total = rows.reduce((n, row) => n + lineVisibleWidth(row), 0);
    assert.strictEqual(total, lineVisibleWidth(line));
    for (const row of rows.slice(0, -1)) {
      assert.ok(row.endsWith(ANSI.RESET));
    }
  });

  test("continuation row re-asserts the state active at the cut (bold-green run)", () => {
    const rows = splitLineRows("\x1b[1m\x1b[32mABCDEFGHIJKLMNOPQRSTUVWXYZ", 10);
    assert.strictEqual(rows.length, 3); // 10 + 10 + 6
    for (const row of rows.slice(1)) {
      assert.ok(row.startsWith("\x1b[1m\x1b[32m"), `row starts with reasserted state: ${JSON.stringify(row)}`);
    }
    assert.ok(rows[0].endsWith(ANSI.RESET));
    assert.ok(rows[1].endsWith(ANSI.RESET));
    assert.ok(!rows[2].endsWith(ANSI.RESET));
  });

  test("continuation row re-asserts a 256-color run (48;5;<n> prefix)", () => {
    const rows = splitLineRows("\x1b[48;5;250mABCDEFGHIJKLMNOPQRSTUVWXYZ", 10);
    for (const row of rows.slice(1)) {
      assert.ok(row.startsWith("\x1b[48;5;250m"), `row starts with 256-color prefix: ${JSON.stringify(row)}`);
    }
  });

  test("escape sequences are carried verbatim through the cut", () => {
    const rows = splitLineRows("hello\x1b[32mworld", 6);
    assert.deepStrictEqual(rows, [`hello\x1b[32mw${ANSI.RESET}`, "\x1b[32morld"]);
  });
});

describe("SGR state machine", () => {
  test("bold and dim are cleared by 22", () => {
    const rows = splitLineRows("\x1b[1m\x1b[2mABC\x1b[22mDE", 4);
    assert.deepStrictEqual(rows, [`\x1b[1m\x1b[2mABC\x1b[22mD${ANSI.RESET}`, "E"]);
  });

  test("24 clears underline", () => {
    const rows = splitLineRows("\x1b[4mABCD\x1b[24mEF", 4);
    assert.deepStrictEqual(rows, [`\x1b[4mABCD\x1b[24m${ANSI.RESET}`, "EF"]);
  });

  test("27 clears reverse", () => {
    const rows = splitLineRows("\x1b[7mABCD\x1b[27mEF", 4);
    assert.deepStrictEqual(rows, [`\x1b[7mABCD\x1b[27m${ANSI.RESET}`, "EF"]);
  });

  test("reset clears everything, including an unknown sequence", () => {
    const rows = splitLineRows("\x1b[1m\x1b[3mAB\x1b[0mCD", 3);
    assert.deepStrictEqual(rows, [`\x1b[1m\x1b[3mAB\x1b[0mC${ANSI.RESET}`, "D"]);
  });

  test("unknown sequences are carried verbatim and re-asserted after a cut", () => {
    const rows = splitLineRows("\x1b[21mABCDEFGH", 4);
    assert.deepStrictEqual(rows, [`\x1b[21mABCD${ANSI.RESET}`, "\x1b[21mEFGH"]);
  });

  test("unknown sequences re-assert alongside known attributes", () => {
    const rows = splitLineRows("\x1b[1m\x1b[3mABCDEFGH", 4);
    assert.deepStrictEqual(rows, [`\x1b[1m\x1b[3mABCD${ANSI.RESET}`, "\x1b[1m\x1b[3mEFGH"]);
  });

  test("fg 256-colors are re-asserted after a cut", () => {
    const rows = splitLineRows("\x1b[38;5;123mABCDEF", 4);
    assert.deepStrictEqual(rows, [`\x1b[38;5;123mABCD${ANSI.RESET}`, "\x1b[38;5;123mEF"]);
  });

  test("multi-number sequences apply each number in order", () => {
    const rows = splitLineRows("\x1b[1;32mABCDEFGH", 4);
    assert.deepStrictEqual(rows, [`\x1b[1;32mABCD${ANSI.RESET}`, "\x1b[1m\x1b[32mEFGH"]);
  });

  test("bold toggles: an uncut bold run with no clear is re-asserted", () => {
    const rows = splitLineRows("\x1b[1mABCDEFGH", 4);
    assert.deepStrictEqual(rows, [`\x1b[1mABCD${ANSI.RESET}`, "\x1b[1mEFGH"]);
  });

  test("reset inside a multi-number sequence clears earlier attributes in the same line", () => {
    // 0 resets everything, then bold re-applies.
    const rows = splitLineRows("\x1b[1m\x1b[0;1mABCDEFGH", 4);
    assert.deepStrictEqual(rows, [`\x1b[1m\x1b[0;1mABCD${ANSI.RESET}`, "\x1b[1mEFGH"]);
  });
});

describe("buildRowModel", () => {
  test("returns [] for non-array input", () => {
    for (const lines of [null, undefined, "hello", 42, {}]) {
      assert.deepStrictEqual(buildRowModel(lines, 10), [], `input ${JSON.stringify(lines)}`);
    }
  });

  test("concatenates rows in line order with consistent indices, starts and widths", () => {
    const lines = ["hello", "a".repeat(25), ""];
    const rows = buildRowModel(lines, 10);
    assert.strictEqual(rows.length, 1 + 3 + 1);
    assert.deepStrictEqual(rows[0], { text: "hello", lineIndex: 0, rowInLogical: 0, start: 0, width: 5 });
    assert.strictEqual(rows[1].lineIndex, 1);
    assert.strictEqual(rows[1].rowInLogical, 0);
    assert.strictEqual(rows[2].lineIndex, 1);
    assert.strictEqual(rows[2].rowInLogical, 1);
    assert.strictEqual(rows[2].start, rows[1].width); // cut row start == first row's visible width
    assert.strictEqual(rows[3].lineIndex, 1);
    assert.strictEqual(rows[3].start, rows[1].width + rows[2].width);
    assert.strictEqual(rows[4].lineIndex, 2);
    assert.strictEqual(rows[4].rowInLogical, 0);
    assert.strictEqual(rows[4].width, 0);

    const widthsByLine = new Map();
    for (const row of rows) {
      widthsByLine.set(row.lineIndex, (widthsByLine.get(row.lineIndex) ?? 0) + row.width);
    }
    assert.strictEqual(widthsByLine.get(0), lineVisibleWidth(lines[0]));
    assert.strictEqual(widthsByLine.get(1), lineVisibleWidth(lines[1]));
    assert.strictEqual(widthsByLine.get(2), 0);
  });

  test("every row of a multi-row line has a start consistent with its preceding rows", () => {
    const rows = buildRowModel(["a".repeat(12)], 5);
    assert.strictEqual(rows.length, 3); // 5 + 5 + 2
    assert.strictEqual(rows[0].start, 0);
    assert.strictEqual(rows[1].start, rows[0].width);
    assert.strictEqual(rows[2].start, rows[0].width + rows[1].width);
    assert.strictEqual(rows[2].width, 2);
    assert.strictEqual(rows[2].rowInLogical, 2);
  });

  test("non-string entries are treated as empty lines", () => {
    const rows = buildRowModel([42, "x"], 10);
    assert.strictEqual(rows.length, 2);
    assert.deepStrictEqual(rows[0], { text: "", lineIndex: 0, rowInLogical: 0, start: 0, width: 0 });
    assert.strictEqual(rows[1].lineIndex, 1);
    assert.strictEqual(rows[1].text, "x");
    assert.strictEqual(rows[1].width, 1);
  });

  test("sum of per-line widths equals the line's visible width (SGR-carrying line)", () => {
    const line = "\x1b[1mABCDEFGHIJKLMNOPQRSTUVWXYZ"; // bold run, 26 visible chars
    const rows = buildRowModel([line], 10);
    assert.strictEqual(rows.length, 3); // 10 + 10 + 6
    assert.strictEqual(rows.reduce((n, row) => n + row.width, 0), 26);
    assert.deepStrictEqual(
      rows.map((row) => row.rowInLogical),
      [0, 1, 2],
    );
  });
});

describe("clipSpansToRow", () => {
  test("returns [] for non-array input", () => {
    assert.deepStrictEqual(clipSpansToRow(null, 0, 10), []);
    assert.deepStrictEqual(clipSpansToRow("nope", 0, 10), []);
    assert.deepStrictEqual(clipSpansToRow(42, 0, 10), []);
  });

  test("keeps a span fully inside the range", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 2, end: 5 }], 0, 10), [{ start: 2, end: 5 }]);
  });

  test("clips a span crossing the left edge", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 8 }], 3, 10), [{ start: 0, end: 5 }]);
  });

  test("clips a span crossing the right edge", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 5, end: 12 }], 0, 10), [{ start: 5, end: 10 }]);
  });

  test("clips a span fully covering the row", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 100 }], 2, 5), [{ start: 0, end: 5 }]);
  });

  test("drops spans fully outside the range", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 2 }], 10, 10), []);
    assert.deepStrictEqual(clipSpansToRow([{ start: 15, end: 20 }], 0, 10), []);
  });

  test("drops span clips that become empty", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 3 }], 5, 10), []);
  });

  test("drops empty and invalid spans", () => {
    const invalid = [
      "not-an-object",
      { start: 2, end: 2 }, // empty
      { start: 5, end: 2 }, // inverted
      { start: -1, end: 4 }, // negative start
      { start: 1.5, end: 4 }, // non-integer start
      { start: 1, end: 4.5 }, // non-integer end
      { start: "1", end: 4 }, // non-number start
      { start: 1, end: Number.NaN }, // non-finite end
      { start: 1, end: Number.POSITIVE_INFINITY }, // non-finite end
      { start: 1 }, // missing end
      { end: 4 }, // missing start
      null,
    ];
    assert.deepStrictEqual(clipSpansToRow(invalid, 0, 10), []);
  });

  test("returns spans sorted by start", () => {
    const spans = [{ start: 8, end: 9 }, { start: 2, end: 3 }, { start: 5, end: 6 }];
    assert.deepStrictEqual(clipSpansToRow(spans, 0, 10), [
      { start: 2, end: 3 },
      { start: 5, end: 6 },
      { start: 8, end: 9 },
    ]);
  });

  test("returns [] when the row width is unusable", () => {
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 5 }], 0, 0), []);
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 5 }], 0, -1), []);
    assert.deepStrictEqual(clipSpansToRow([{ start: 0, end: 5 }], 0, Number.NaN), []);
  });
});

describe("cursorRowFor", () => {
  test("returns the index of the first row whose lineIndex matches", () => {
    const rows = buildRowModel(["hello", "a".repeat(12), "bye"], 5);
    assert.strictEqual(cursorRowFor(rows, 0), 0);
    assert.strictEqual(cursorRowFor(rows, 1), 1);
    assert.strictEqual(cursorRowFor(rows, 2), 4);
  });

  test("returns -1 when no row matches", () => {
    const rows = buildRowModel(["hello"], 5);
    assert.strictEqual(cursorRowFor(rows, 99), -1);
  });

  test("returns -1 for non-array rows", () => {
    for (const rows of [null, undefined, "nope", 42]) {
      assert.strictEqual(cursorRowFor(rows, 0), -1);
    }
  });

  test("returns -1 for an invalid lineIndex", () => {
    const rows = buildRowModel(["hello"], 5);
    assert.strictEqual(cursorRowFor(rows, Number.NaN), -1);
    assert.strictEqual(cursorRowFor(rows, -1), -1);
  });

  test("skips non-object entries", () => {
    const rows = [null, { lineIndex: 0 }];
    assert.strictEqual(cursorRowFor(rows, 0), 1);
  });
});

describe("renderWrappedOutput", () => {
  test("returns \"\" for empty content", () => {
    assert.strictEqual(renderWrappedOutput("", 40), "");
  });

  test("returns \"\" for non-string content", () => {
    for (const content of [null, undefined, 42, {}, []]) {
      assert.strictEqual(renderWrappedOutput(content, 40), "", `input ${JSON.stringify(content)}`);
    }
  });

  test("returns a short plain line byte-identical to the input", () => {
    assert.strictEqual(renderWrappedOutput("hello world", 40), "hello world");
  });

  test("wraps a long line so each joined row fits the column budget", () => {
    const line = "a".repeat(120);
    const rows = renderWrappedOutput(line, 40).split("\n");
    assert.strictEqual(rows.length, 3); // 40 + 40 + 40
    for (const row of rows) {
      assert.ok(lineVisibleWidth(row) <= 40, `row too wide: ${JSON.stringify(row)}`);
    }
    const total = rows.reduce((n, row) => n + lineVisibleWidth(row), 0);
    assert.strictEqual(total, 120);
  });

  test("leaves a short line with ANSI byte-identical", () => {
    const line = "\x1b[1mhello\x1b[0m world";
    assert.strictEqual(renderWrappedOutput(line, 40), line);
  });

  test("multi-line content: rows joined with \"\\n\", row indices preserved", () => {
    const lines = ["short line", "a".repeat(60), "bye"];
    const cols = 20;
    const output = renderWrappedOutput(lines.join("\n"), cols);
    const outputLines = output.split("\n");
    const expectedRows = lines.reduce((n, line) => n + splitLineRows(line, cols).length, 0);
    assert.strictEqual(outputLines.length, expectedRows);

    // Row blocks per logical line match splitLineRows exactly, in order.
    let pos = 0;
    for (const line of lines) {
      const rowCount = splitLineRows(line, cols).length;
      assert.deepStrictEqual(outputLines.slice(pos, pos + rowCount), splitLineRows(line, cols));
      pos += rowCount;
    }
    assert.strictEqual(pos, outputLines.length);
  });

  test("is consistent with buildRowModel text, newline-joined", () => {
    const lines = ["hello", "a".repeat(25), "", "\x1b[1mbold short\x1b[0m"];
    const cols = 10;
    const output = renderWrappedOutput(lines.join("\n"), cols);
    assert.strictEqual(
      output,
      buildRowModel(lines, cols).map((row) => row.text).join("\n"),
    );
  });
});
