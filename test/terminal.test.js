import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { getTerminalDimensions, formatTopStatusBar } from "../src/terminal.js";

describe("getTerminalDimensions", () => {
  let originalLines;
  let originalColumns;
  let originalStdoutColumns;
  let originalStdoutRows;

  beforeEach(() => {
    originalLines = process.env.LINES;
    originalColumns = process.env.COLUMNS;
    originalStdoutColumns = process.stdout.columns;
    originalStdoutRows = process.stdout.rows;
  });

  afterEach(() => {
    // Restore environment variables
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
    // Restore stdout dimensions
    if (originalStdoutColumns === undefined) {
      delete process.stdout.columns;
    } else {
      process.stdout.columns = originalStdoutColumns;
    }
    if (originalStdoutRows === undefined) {
      delete process.stdout.rows;
    } else {
      process.stdout.rows = originalStdoutRows;
    }
  });

  test("uses environment variables when set", () => {
    process.env.LINES = "40";
    process.env.COLUMNS = "120";
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 40, "Should use LINES env var for rows");
    assert.strictEqual(dims.cols, 120, "Should use COLUMNS env var for cols");
  });

  test("falls back to process.stdout dimensions when env vars not set", () => {
    delete process.env.LINES;
    delete process.env.COLUMNS;
    process.stdout.columns = 100;
    process.stdout.rows = 30;
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 30, "Should use stdout.rows when env vars not set");
    assert.strictEqual(dims.cols, 100, "Should use stdout.columns when env vars not set");
  });

  test("falls back to defaults when neither env vars nor stdout dimensions available", () => {
    delete process.env.LINES;
    delete process.env.COLUMNS;
    delete process.stdout.columns;
    delete process.stdout.rows;
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 24, "Should use default rows when nothing else available");
    assert.strictEqual(dims.cols, 80, "Should use default cols when nothing else available");
  });

  test("ignores invalid environment variable values", () => {
    process.env.LINES = "abc";
    process.env.COLUMNS = "xyz";
    process.stdout.columns = 90;
    process.stdout.rows = 25;
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 25, "Should ignore invalid LINES and use stdout.rows");
    assert.strictEqual(dims.cols, 90, "Should ignore invalid COLUMNS and use stdout.columns");
  });

  test("ignores zero environment variable values", () => {
    process.env.LINES = "0";
    process.env.COLUMNS = "0";
    process.stdout.columns = 85;
    process.stdout.rows = 28;
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 28, "Should ignore zero LINES and use stdout.rows");
    assert.strictEqual(dims.cols, 85, "Should ignore zero COLUMNS and use stdout.columns");
  });

  test("handles negative environment variable values", () => {
    process.env.LINES = "-10";
    process.env.COLUMNS = "-20";
    process.stdout.columns = 95;
    process.stdout.rows = 35;
    const dims = getTerminalDimensions();
    assert.strictEqual(dims.rows, 35, "Should ignore negative LINES and use stdout.rows");
    assert.strictEqual(dims.cols, 95, "Should ignore negative COLUMNS and use stdout.columns");
  });
});

describe("formatTopStatusBar", () => {
  test("formats with commit message", () => {
    const bar = formatTopStatusBar("fix: resolve terminal size bug");
    assert(bar.includes("difflux: fix: resolve terminal size bug"), "Should include commit message");
    assert(bar.includes("\x1b[48;5;250m"), "Should have light gray background");
    assert(bar.includes("\x1b[30m"), "Should have black foreground");
    assert(bar.includes("\x1b[1m"), "Should be bold");
  });

  test("formats without commit message", () => {
    const bar = formatTopStatusBar("");
    assert(bar.includes("difflux: no commits"), "Should show 'no commits' when empty");
  });

  test("formats with null commit message", () => {
    const bar = formatTopStatusBar(null);
    assert(bar.includes("difflux: no commits"), "Should show 'no commits' when null");
  });

  describe("formatTopStatusBar with summary", () => {
    test("includes the summary inline when maxWidth is not given", () => {
      const bar = formatTopStatusBar("fix: terminal size", "2 files changed, +3 -2");
      assert(bar.includes("difflux: fix: terminal size · 2 files changed, +3 -2"), "Bar should show message and summary");
    });

    test("strips ANSI codes from the summary", () => {
      const bar = formatTopStatusBar("msg", "\x1b[1m2 files changed\x1b[0m, \x1b[32m+3\x1b[0m \x1b[31m-2\x1b[0m");
      // The summary's own green/red sequences must not leak into the bar
      assert(!bar.includes("\x1b[32m"), "Bar should not carry summary green SGR");
      assert(!bar.includes("\x1b[31m"), "Bar should not carry summary red SGR");
      assert(bar.includes("2 files changed, +3 -2"), "Plain summary text should remain");
    });

    test("omits separator when summary is empty", () => {
      const bar = formatTopStatusBar("fix: bug", "");
      assert(!bar.includes("·"), "Should not show the separator without a summary");
      assert(bar.includes("difflux: fix: bug"));
    });

    test("right-aligns the summary when maxWidth is provided", () => {
      const bar = formatTopStatusBar("fix: terminal size", "2 files changed, +3 -2", 60);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.startsWith(" difflux: fix: terminal size"), "Message should start the bar");
      assert(plain.endsWith("2 files changed, +3 -2"), "Summary should be right-aligned to the end");
      assert(!plain.includes("·"), "Right-aligned bar should not use the inline separator");
      assert.strictEqual(plain.length, 60, "Bar should fill the width");
    });

    test("truncates the commit message, not the summary, when both compete for width", () => {
      const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 40);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.endsWith("9 files changed, +100 -40"), "Summary must stay intact");
      assert(plain.includes("…"), "Message must be truncated with an ellipsis");
      assert(plain.length <= 40, "Bar must stay within the width");
    });

    test("leaves room for the summary when truncating the message", () => {
      const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 30);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.endsWith("9 files changed, +100 -40"), "Summary must stay intact");
      assert(plain.length <= 30, "Bar must stay within the width");
    });

    test("truncates the summary itself when it is too wide for the terminal", () => {
      const bar = formatTopStatusBar("fix: bug", "9 files changed, +100 -40", 15);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.length <= 15, "Bar must stay within the width");
      assert(plain.includes("…"), "Summary must be truncated with an ellipsis");
    });

    test("pads to full width when maxWidth is provided and there is no summary", () => {
      const bar = formatTopStatusBar("msg", null, 60);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert.strictEqual(plain.length, 60, "Bar should fill the terminal width");
      assert(plain.startsWith(" difflux: msg"));
    });

    test("pads to full width when maxWidth is provided", () => {
      const bar = formatTopStatusBar("msg", "1 file changed, +1 -0", 60);
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert.strictEqual(plain.length, 60, "Bar should fill the terminal width");
    });
  });
});