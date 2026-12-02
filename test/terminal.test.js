import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { getTerminalDimensions, formatTopStatusBar, truncateLineToWidth, maxHorizontalOffset } from "../src/terminal.js";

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
    const bar = formatTopStatusBar("fix: resolve terminal size bug", null, null, "myrepo");
    assert(bar.includes("myrepo: fix: resolve terminal size bug"), "Should include commit message");
    assert(bar.includes("\x1b[48;5;250m"), "Should have light gray background");
    assert(bar.includes("\x1b[30m"), "Should have black foreground");
    assert(bar.includes("\x1b[1m"), "Should be bold");
  });

  test("formats without commit message", () => {
    const bar = formatTopStatusBar("", null, null, "myrepo");
    assert(bar.includes("myrepo: no commits"), "Should show 'no commits' when empty");
  });

  test("formats with null commit message", () => {
    const bar = formatTopStatusBar(null, null, null, "myrepo");
    assert(bar.includes("myrepo: no commits"), "Should show 'no commits' when null");
  });

  test("sanitizes the folder name", () => {
    const bar = formatTopStatusBar("fix: bug", null, null, "\x1b[32mmyrepo\x1b[0m\x07\x1b[1m");
    assert(bar.includes("myrepo: fix: bug"), "Should strip ANSI and control characters from the folder name");
    assert(!bar.includes("\x1b[32m"), "Bar should not carry folder-name SGR");
    assert(!bar.includes("\x07"), "Bar should not carry folder-name control characters");
  });

  describe("formatTopStatusBar with summary", () => {
    test("includes the summary inline when maxWidth is not given", () => {
      const bar = formatTopStatusBar("fix: terminal size", "2 files changed, +3 -2", null, "myrepo");
      assert(bar.includes("myrepo: fix: terminal size · 2 files changed, +3 -2"), "Bar should show message and summary");
    });

    test("strips ANSI codes from the summary", () => {
      const bar = formatTopStatusBar("msg", "\x1b[1m2 files changed\x1b[0m, \x1b[32m+3\x1b[0m \x1b[31m-2\x1b[0m", null, "myrepo");
      // The summary's own green/red sequences must not leak into the bar
      assert(!bar.includes("\x1b[32m"), "Bar should not carry summary green SGR");
      assert(!bar.includes("\x1b[31m"), "Bar should not carry summary red SGR");
      assert(bar.includes("2 files changed, +3 -2"), "Plain summary text should remain");
    });

    test("omits separator when summary is empty", () => {
      const bar = formatTopStatusBar("fix: bug", "", null, "myrepo");
      assert(!bar.includes("·"), "Should not show the separator without a summary");
      assert(bar.includes("myrepo: fix: bug"));
    });

    test("right-aligns the summary when maxWidth is provided", () => {
      const bar = formatTopStatusBar("fix: terminal size", "2 files changed, +3 -2", 60, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.startsWith(" myrepo: fix: terminal size"), "Message should start the bar");
      assert(plain.endsWith("2 files changed, +3 -2"), "Summary should be right-aligned to the end");
      assert(!plain.includes("·"), "Right-aligned bar should not use the inline separator");
      assert.strictEqual(plain.length, 60, "Bar should fill the width");
    });

    test("truncates the commit message, not the summary, when both compete for width", () => {
      const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 40, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.endsWith("9 files changed, +100 -40"), "Summary must stay intact");
      assert(plain.includes("…"), "Message must be truncated with an ellipsis");
      assert(plain.length <= 40, "Bar must stay within the width");
    });

    test("leaves room for the summary when truncating the message", () => {
      const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 30, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.endsWith("9 files changed, +100 -40"), "Summary must stay intact");
      assert(plain.length <= 30, "Bar must stay within the width");
    });

    test("truncates the summary itself when it is too wide for the terminal", () => {
      const bar = formatTopStatusBar("fix: bug", "9 files changed, +100 -40", 15, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.length <= 15, "Bar must stay within the width");
      assert(plain.includes("…"), "Summary must be truncated with an ellipsis");
    });

    test("pads to full width when maxWidth is provided and there is no summary", () => {
      const bar = formatTopStatusBar("msg", null, 60, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert.strictEqual(plain.length, 60, "Bar should fill the terminal width");
      assert(plain.startsWith(" myrepo: msg"));
    });

    test("pads to full width when maxWidth is provided", () => {
      const bar = formatTopStatusBar("msg", "1 file changed, +1 -0", 60, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert.strictEqual(plain.length, 60, "Bar should fill the terminal width");
    });
  });
});

describe("truncateLineToWidth", () => {
  test("returns lines that fit without change", () => {
    assert.strictEqual(truncateLineToWidth("hello", 10), "hello");
  });

  test("truncates long lines to the given width", () => {
    assert.strictEqual(truncateLineToWidth("0123456789", 5), "01234\x1b[0m");
  });

  test("leaves short lines with ANSI codes untouched", () => {
    const line = "\x1b[32mgreen text\x1b[0m";
    assert.strictEqual(truncateLineToWidth(line, 50), line);
  });

  test("carries ANSI sequences verbatim and does not count them toward the width", () => {
    // 4 visible chars in a 10-wide line: no truncation
    assert.strictEqual(
      truncateLineToWidth("\x1b[1m\x1b[32mab\x1b[0mcdef", 10),
      "\x1b[1m\x1b[32mab\x1b[0mcdef",
    );
  });

  test("closes any open SGR state when truncating", () => {
    // Line is "aaaa" in bold green, width 2: cut after "aa", must reset
    const out = truncateLineToWidth("\x1b[1m\x1b[32maaaa\x1b[0m", 2);
    assert.strictEqual(out, "\x1b[1m\x1b[32maa\x1b[0m");
  });

  test("handles empty and null lines", () => {
    assert.strictEqual(truncateLineToWidth("", 10), "");
    assert.strictEqual(truncateLineToWidth(null, 10), null);
  });

  test("does not reset a line that exactly fills the width", () => {
    const line = "12345";
    assert.strictEqual(truncateLineToWidth(line, 5), line);
  });
});

describe("truncateLineToWidth with a start offset", () => {
  test("drops the left part of the line", () => {
    assert.strictEqual(truncateLineToWidth("hello world", 5, 6), "world\x1b[0m");
  });

  test("truncates the right edge of the remaining visible window", () => {
    assert.strictEqual(truncateLineToWidth("0123456789", 3, 4), "456\x1b[0m");
  });

  test("returns just a reset when the line is fully cut off the left", () => {
    assert.strictEqual(truncateLineToWidth("hello", 5, 10), "\x1b[0m");
  });

  test("carries ANSI sequences verbatim and closes them when cut", () => {
    // Cut at column 6 (keeps "world"), width 3 (keeps "wor"): the green
    // SGR is carried before the visible text and the cut appends a reset.
    const out = truncateLineToWidth("\x1b[32mhello world\x1b[0m", 3, 6);
    assert.strictEqual(out, "\x1b[32mwor\x1b[0m");
  });

  test("keeps a line that fits in the window, resetting state like any cut line", () => {
    // The left cut drops "hel"; the remaining text fits, but the line was
    // still windowed so the open state is closed for the next line.
    assert.strictEqual(truncateLineToWidth("hello world", 20, 3), "lo world\x1b[0m");
  });
});

describe("maxHorizontalOffset", () => {
  test("returns zero when every line fits", () => {
    assert.strictEqual(maxHorizontalOffset(["a", "bb", "ccc"], 10), 0);
  });

  test("returns the widest line's overflow past the terminal width", () => {
    assert.strictEqual(maxHorizontalOffset(["short", "x".repeat(15), "also short"], 10), 5);
  });

  test("ignores ANSI sequences when measuring width", () => {
    const line = "\x1b[1m\x1b[32maaaa\x1b[0m";
    assert.strictEqual(maxHorizontalOffset([line], 3), 1);
  });

  test("returns zero for empty content", () => {
    assert.strictEqual(maxHorizontalOffset([], 80), 0);
  });
});
