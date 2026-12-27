import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { getTerminalDimensions, formatTopStatusBar, truncateLineToWidth, highlightLine, maxHorizontalOffset, renderWatchFrame, applyMatchSpans, padFilledLineToWidth, padFilledLinesToWidth, buildBannerRow, lineVisibleWidth, formatAttachedUpdated, sanitizeAttachedUpdatedAt, sanitizeAttachedSubagentCount } from "../src/terminal.js";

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
    assert(bar.includes("difflux"), "Should show the wordmark");
    assert(bar.includes("myrepo: fix: resolve terminal size bug"), "Should include commit message");
    assert(bar.includes("\x1b[48;2;22;26;36m"), "Should have the deep background");
    assert(bar.includes("\x1b[38;2;221;227;238m"), "Should have the bright text foreground");
    assert(bar.includes("\x1b[1m"), "Wordmark should be bold");
    assert(bar.includes("\x1b[38;2;63;185;80m\x1b[1m●"), "Dot column should render a green-deep bold dot");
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
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.includes("myrepo: fix: terminal size · 2 files changed, +3 -2"), "Bar should show message and summary");
    });

    test("strips ANSI codes from the summary", () => {
      const bar = formatTopStatusBar("msg", "\x1b[1m2 files changed\x1b[0m, \x1b[32m+3\x1b[0m \x1b[31m-2\x1b[0m", null, "myrepo");
      // The summary's own green/red sequences must not leak into the bar
      assert(!bar.includes("\x1b[32m"), "Bar should not carry summary green SGR");
      assert(!bar.includes("\x1b[31m"), "Bar should not carry summary red SGR");
      assert(bar.includes("2 files changed, +3 -2"), "Plain summary text should remain");
    });

    test("omits the summary separator when summary is empty", () => {
      const bar = formatTopStatusBar("fix: bug", "", null, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert((plain.match(/·/g) || []).length === 1, "Should not show the summary separator without a summary");
      assert(plain.includes("myrepo: fix: bug"));
    });

    test("right-aligns the summary when maxWidth is provided", () => {
      const bar = formatTopStatusBar("fix: terminal size", "2 files changed, +3 -2", 60, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert(plain.startsWith(" ● difflux · myrepo: "), "Bar starts with the dot column, wordmark and folder");
      assert(plain.endsWith("2 files changed, +3 -2"), "Summary should be right-aligned to the end");
      assert(!plain.includes("· 2 files"), "Right-aligned bar should not use the inline separator");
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
      assert(plain.startsWith(" ● difflux · myrepo: msg"));
    });

    test("pads to full width when maxWidth is provided", () => {
      const bar = formatTopStatusBar("msg", "1 file changed, +1 -0", 60, "myrepo");
      const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
      assert.strictEqual(plain.length, 60, "Bar should fill the terminal width");
    });
  });

  test("renders a blank dot column when dot is explicitly false", () => {
    const bar = formatTopStatusBar("msg", null, null, "myrepo", false);
    const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
    assert(!plain.includes("●"), "No dot when the dot is off");
    assert(plain.startsWith("   difflux · myrepo: msg"), "Dot column is a reserved blank: leading space + blank dot + space");
    const barMaxWidth = formatTopStatusBar("msg", null, 60, "myrepo", false);
    const plainMaxWidth = barMaxWidth.replace(/\x1b\[[0-9;]*m/g, "");
    assert(!plainMaxWidth.includes("●"), "No dot when the dot is off (padded path)");
    assert(plainMaxWidth.startsWith("   difflux · myrepo: msg"));
  });

  test("treats missing or non-boolean dot values as on", () => {
    for (const value of [undefined, null, "yes", 0, {}]) {
      const bar = formatTopStatusBar("msg", null, null, "myrepo", value);
      assert(bar.includes("●"), `Dot should render for ${JSON.stringify(value)}`);
    }
  });

  test("keeps the dot prefix when the left segment is truncated", () => {
    const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 30, "myrepo");
    const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
    assert(plain.startsWith(" ●"), "The dot prefix survives the truncation");
  });

  describe("deep background invariant", () => {
    const BG_DEEP = "\x1b[48;2;22;26;36m";
    const RESET = "\x1b[0m";

    test("re-asserts the deep background after the dot, wordmark and message (dot on)", () => {
      const bar = formatTopStatusBar("fix: bug", null, null, "myrepo");
      assert(bar.includes(`●${RESET}${BG_DEEP}`), "Dot close must re-assert the deep background");
      assert(bar.includes(`difflux${RESET}${BG_DEEP}`), "Wordmark close must re-assert the deep background");
      assert(bar.includes(`myrepo: fix: bug${RESET}${BG_DEEP}`), "Message close must re-assert the deep background");
    });

    test("re-asserts the deep background after the wordmark and message (dot off)", () => {
      const bar = formatTopStatusBar("fix: bug", null, null, "myrepo", false);
      assert(bar.includes(`difflux${RESET}${BG_DEEP}`), "Wordmark close must re-assert the deep background");
      assert(bar.includes(`myrepo: fix: bug${RESET}${BG_DEEP}`), "Message close must re-assert the deep background");
    });

    test("re-asserts the deep background after the inline summary (no maxWidth)", () => {
      const bar = formatTopStatusBar("msg", "2 files changed, +3 -2", null, "myrepo");
      assert(bar.includes(`2 files changed, +3 -2${RESET}${BG_DEEP}`), "Summary close must re-assert the deep background");
    });

    test("re-asserts the deep background after the right-aligned summary (maxWidth)", () => {
      const bar = formatTopStatusBar("msg", "1 file changed, +1 -0", 60, "myrepo");
      assert(bar.includes(`1 file changed, +1 -0${RESET}${BG_DEEP}`), "Summary close must re-assert the deep background");
    });

    test("renders the truncation ellipsis on the deep background", () => {
      const bar = formatTopStatusBar("a very long commit message that will not fit", "9 files changed, +100 -40", 40, "myrepo");
      assert(bar.includes(`${RESET}${BG_DEEP}…`), "Ellipsis must be emitted on the deep background");
    });

    test("keeps the deep background through the gap and to the end of the bar", () => {
      for (const [summary, maxWidth] of [["1 file changed, +1 -0", 60], [null, 60]]) {
        const bar = formatTopStatusBar("msg", summary, maxWidth, "myrepo");
        assert(bar.endsWith(`${BG_DEEP}${RESET}`), "Bar must end on the deep background");
        const plain = bar.replace(/\x1b\[[0-9;]*m/g, "");
        assert(plain.length === maxWidth, "Bar is padded to the full width");
        assert(plain.startsWith(" ●"), "Bar still starts with the dot column");
        if (summary) assert(plain.endsWith(summary), "Summary still right-aligned");
      }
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

describe("renderWatchFrame footer", () => {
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
    process.env.COLUMNS = "80";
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

  function stripAnsi(s) {
    return s.replace(/\x1b\[[0-9;]*m/g, "");
  }

  test("shows branch name left-aligned", () => {
    process.env.COLUMNS = "80";
    const state = { scrollOffset: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "feature/login");
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("feature/login"), "Should include branch name");
    assert(plain.includes("(q to quit)"), "Should show the (q to quit) hint");
    assert(plain.endsWith("(q to quit)"), "(q to quit) hint should be right-aligned");
    assert(plain.length <= 80, "Should fit within 80 columns");
  });

  test("truncates a long branch name with an ellipsis", () => {
    process.env.COLUMNS = "40";
    const state = { scrollOffset: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "a-very-long-feature-branch-name-that-overflows-the-terminal");
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("…"), "Branch segment should be truncated with an ellipsis");
    assert(plain.endsWith("(q to quit)"), "(q to quit) hint should stay right-aligned");
    assert(plain.length <= 40, "Should fit within 40 columns");
  });

  test("shows the horizontal pan indicator left-aligned when maxHOffset > 0", () => {
    process.env.COLUMNS = "60";
    const content = "a".repeat(100);
    const state = { scrollOffset: 0, hScrollOffset: 5 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("H 5/40"), "Should show the horizontal pan indicator");
    assert(plain.includes("main"), "Should show the branch name");
    assert(plain.includes("(q to quit)"), "(q to quit) hint should still be present");
    assert(plain.length <= 60, "Should fit within 60 columns");
  });

  test("sanitizes the branch name (strips ANSI and control characters)", () => {
    process.env.COLUMNS = "80";
    const state = { scrollOffset: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "fe\x1b[32mature\x07\x1b[1m");
    });
    const bottom = bottomBarFrom(writes, 10);
    assert(!bottom.includes("\x07"), "Should not contain control characters");
    assert(!bottom.includes("\x1b[32m"), "Should not contain ANSI escape sequences");
    // The only bold escapes in the bar come from the mode tag itself; the
    // branch must not leak its own bold sequence.
    assert.strictEqual(bottom.split("\x1b[1m").length - 1, 1, "Bold should come only from the mode tag");
    assert(stripAnsi(bottom).includes("feature"), "Should strip ANSI and keep the text");
  });

  test("works without a branch name (backward compatible)", () => {
    process.env.COLUMNS = "80";
    const state = { scrollOffset: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo");
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[NAV]"), "Should show the nav mode tag");
    assert(plain.includes("line 1/2"), "Should include the cursor line segment");
    assert(plain.endsWith("(q to quit)"), "(q to quit) hint should stay right-aligned");
    assert(plain.length <= 80, "Should fit within 80 columns");
  });

  describe("deep background invariant", () => {
    const BG_DEEP = "\x1b[48;2;22;26;36m";
    const RESET = "\x1b[0m";

    test("re-asserts the deep background after the mode tag and every dim segment", () => {
      process.env.COLUMNS = "80";
      for (const [mode, tag] of [["nav", "[NAV]"], ["select", "[SEL]"], ["app", "[APP]"]]) {
        const state = { scrollOffset: 0, cursor: 0 };
        const writes = captureWrites(() => {
          renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "main", null, null, { mode });
        });
        const bar = bottomBarFrom(writes, 10);
        assert(bar.includes(`${tag}${RESET}${BG_DEEP}`), `${mode} tag close must re-assert the deep background`);
        assert(bar.includes(`main${RESET}${BG_DEEP}`), `${mode} branch segment close must re-assert the deep background`);
        assert(bar.includes(`line 1/2${RESET}${BG_DEEP}`), `${mode} line segment close must re-assert the deep background`);
        assert(bar.endsWith(`${BG_DEEP}${RESET}`), `${mode} bar ends on the deep background`);
      }
    });

    test("re-asserts the deep background after the search prompt segments", () => {
      process.env.COLUMNS = "80";
      const state = { scrollOffset: 0, cursor: 0 };
      const search = { query: "line", open: true, error: null, counter: "1/2", matches: [] };
      const writes = captureWrites(() => {
        renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "main", null, search, { mode: "nav" });
      });
      const bar = bottomBarFrom(writes, 10);
      assert(bar.includes(`/line${RESET}${BG_DEEP}`), "Query close must re-assert the deep background");
      assert(bar.includes("█"), "Open prompt shows the block cursor");
      assert(bar.includes(`█${RESET}${BG_DEEP}`), "Block cursor close must re-assert the deep background");
      assert(bar.includes(`1/2${RESET}${BG_DEEP}`), "Counter close must re-assert the deep background");
    });

    test("renders the red error and block cursor on the deep background", () => {
      process.env.COLUMNS = "80";
      const state = { scrollOffset: 0, cursor: 0 };
      const search = { query: "(", open: true, error: "unterminated group", counter: "0/0", matches: [] };
      const writes = captureWrites(() => {
        renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "main", null, search, { mode: "nav" });
      });
      const bar = bottomBarFrom(writes, 10);
      assert(bar.includes(`Invalid regex: unterminated group${RESET}${BG_DEEP}`), "Error segment must re-assert the deep background");
      assert(bar.includes(`█${RESET}${BG_DEEP}`), "Block cursor close must re-assert the deep background");
    });

    test("renders the truncation ellipsis on the deep background", () => {
      process.env.COLUMNS = "20";
      const state = { scrollOffset: 0, cursor: 0 };
      const writes = captureWrites(() => {
        renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "feature-branch-name", null, null, { mode: "nav" });
      });
      const bar = bottomBarFrom(writes, 10);
      assert(bar.includes(`${RESET}${BG_DEEP}…`), "Ellipsis must be emitted on the deep background");
    });

    test("search prompt truncated: ellipsis and gap render on the deep background", () => {
      process.env.COLUMNS = "30";
      const state = { scrollOffset: 0, cursor: 0 };
      const search = { query: "a-very-long-search-query", open: true, error: null, counter: "1/2", matches: [] };
      const writes = captureWrites(() => {
        renderWatchFrame("line1\nline2", state, "fix: bug", null, "myrepo", "main", null, search, { mode: "nav" });
      });
      const bar = bottomBarFrom(writes, 10);
      assert(bar.includes(`${RESET}${BG_DEEP}\x1b[2m…`), "Search ellipsis is dim on the deep background");
    });
  });
});

describe("cursor highlight", () => {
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
    process.env.COLUMNS = "80";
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

  function contentRows(writes) {
    const contentWrite = writes.find((w) => w.includes("line1"));
    assert(contentWrite, "Should render the content rows");
    return contentWrite.split("\n");
  }

  describe("highlightLine", () => {
    test("wraps with REVERSE and ends with RESET", () => {
      const out = highlightLine("hello", 10);
      assert(out.startsWith("\x1b[7m"), "Should open reverse video");
      assert(out.endsWith("\x1b[0m"), "Should close with a reset");
    });

    test("re-asserts REVERSE after inner resets", () => {
      const out = highlightLine("\x1b[32mhello\x1b[0mworld", 10);
      assert(
        out.includes("\x1b[0m\x1b[7m"),
        "Inner reset is re-asserted with REVERSE",
      );
    });

    test("pads to full width inside the reverse", () => {
      const out = highlightLine("abcd", 10);
      const plain = stripAnsi(out);
      assert.strictEqual(plain.length, 10, "Rendered width should be the full cols");
      assert.strictEqual(plain, `abcd${" ".repeat(6)}`, "Padding spaces sit inside the reverse");
      assert(out.startsWith("\x1b[7m"));
      assert(out.endsWith("\x1b[0m"));
    });

    test("slices the line like truncateLineToWidth when hScrollOffset is set", () => {
      const out = highlightLine("01234567", 4, 2);
      const plain = stripAnsi(out);
      assert.strictEqual(plain, "2345", "Line is windowed from offset 2 to width 4");
    });
  });

  describe("renderWatchFrame", () => {
    test("highlights exactly the cursor row", () => {
      const content = "line1\nline2\nline3";
      const state = { scrollOffset: 0, cursor: 1 };
      const writes = captureWrites(() => {
        renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
      });
      const rows = contentRows(writes);
      assert.strictEqual(rows.length, 3);
      const highlighted = rows.filter((r) => r.includes("\x1b[7m"));
      assert.strictEqual(highlighted.length, 1, "Exactly one row is highlighted");
      assert(highlighted[0].includes("line2"), "The cursor row (line2) is highlighted");
      assert(!rows[0].includes("\x1b[7m"), "The first row is not highlighted");
      assert(!rows[2].includes("\x1b[7m"), "The last row is not highlighted");
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(plain.includes("line 2/3"), "Bottom bar shows the cursor position");
    });

    test("defaults to line 0 when the cursor is missing", () => {
      const content = "line1\nline2\nline3";
      const state = { scrollOffset: 0 };
      const writes = captureWrites(() => {
        renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
      });
      const rows = contentRows(writes);
      const highlighted = rows.filter((r) => r.includes("\x1b[7m"));
      assert.strictEqual(highlighted.length, 1);
      assert(highlighted[0].includes("line1"), "The first row is highlighted");
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(plain.includes("line 1/3"), "Bottom bar shows line 1/3");
    });

    test("clamps the cursor when it is beyond the last line", () => {
      const content = "line1\nline2\nline3";
      const state = { scrollOffset: 0, cursor: 10 };
      const writes = captureWrites(() => {
        renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
      });
      const rows = contentRows(writes);
      const highlighted = rows.filter((r) => r.includes("\x1b[7m"));
      assert.strictEqual(highlighted.length, 1);
      assert(highlighted[0].includes("line3"), "The last row is highlighted");
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(plain.includes("line 3/3"), "Bottom bar shows line 3/3");
    });

    test("does not crash on single-line content", () => {
      const content = "line1";
      const state = { scrollOffset: 0, cursor: 0 };
      const writes = captureWrites(() => {
        renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
      });
      const rows = writes.find((w) => w.includes("line1")).split("\n");
      assert.strictEqual(rows.length, 1);
      assert(rows[0].includes("\x1b[7m"), "The single row is highlighted");
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(plain.includes("line 1/1"), "Bottom bar shows line 1/1");
    });

    test("does not crash on empty content", () => {
      const writes = captureWrites(() => {
        renderWatchFrame("", { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main");
      });
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(plain.includes("line 1/1"), "Bottom bar shows line 1/1");
    });
  });
});

describe("applyMatchSpans", () => {
  const ORANGE_BG = "\x1b[48;5;208m";
  const BOLD = "\x1b[1m";
  const CLOSE = "\x1b[22m\x1b[49m";

  function stripAnsi(s) {
    return s.replace(/\x1b\[[0-9;]*m/g, "");
  }

  test("returns the line unchanged when spans are empty or absent", () => {
    assert.strictEqual(applyMatchSpans("hello"), "hello", "Missing spans returns the line unchanged");
    assert.strictEqual(applyMatchSpans("hello", []), "hello", "Empty spans return the line unchanged");
    assert.strictEqual(applyMatchSpans("", [{ start: 0, end: 1 }]), "", "Empty line is returned as-is");
    assert.strictEqual(applyMatchSpans(null, [{ start: 0, end: 1 }]), null, "Falsy line is returned as-is");
    assert.strictEqual(applyMatchSpans("hello", [{ start: -1, end: 2 }, { start: 1, end: 1 }]), "hello", "No valid spans returns the line unchanged");
  });

  test("wraps exactly the matched visible characters", () => {
    const out = applyMatchSpans("hello world", [{ start: 0, end: 5 }]);
    assert.strictEqual(
      out,
      `${ORANGE_BG}${BOLD}hello${CLOSE} world`,
      "Span wraps only the matched characters",
    );

    const middle = applyMatchSpans("hello world", [{ start: 6, end: 11 }]);
    const closeIdx = middle.indexOf(CLOSE);
    assert.strictEqual(middle.slice(0, middle.indexOf(ORANGE_BG)), "hello ", "Text before the span is untouched");
    assert.strictEqual(stripAnsi(middle.slice(middle.indexOf(ORANGE_BG) + ORANGE_BG.length, closeIdx)), "world", "The slice between the orange-bg escape and the closing escape contains exactly the matched characters");
  });

  test("carries escape sequences verbatim and never counts them as visible characters", () => {
    const line = "\x1b[32mhello\x1b[0m world";
    const out = applyMatchSpans(line, [{ start: 0, end: 5 }]);
    assert.strictEqual(
      out,
      `\x1b[32m${ORANGE_BG}${BOLD}hello${CLOSE}\x1b[0m world`,
      "Escapes are carried verbatim, the span covers visible characters only",
    );
  });

  test("preserves the base foreground color and never emits a reset", () => {
    const out = applyMatchSpans("\x1b[31mhello world", [{ start: 0, end: 5 }]);
    assert(out.includes("\x1b[31m"), "Base foreground escape is preserved");
    assert(out.indexOf("\x1b[31m") < out.indexOf(ORANGE_BG), "Base foreground precedes the span");
    assert(!out.includes("\x1b[0m"), "No reset sequence is emitted");
  });

  test("drops invalid spans defensively", () => {
    const valid = { start: 0, end: 2 };
    const out = applyMatchSpans("abcdefg", [
      { start: 5, end: 5 },     // empty range
      { start: 4, end: 2 },     // start > end
      { start: -1, end: 2 },    // negative start
      { start: 1.5, end: 3 },   // non-integer start
      { start: 3, end: 6.7 },   // non-integer end
      { start: 3, end: Number.NaN },
      { start: 3, end: Infinity },
      { start: 2 },             // missing end
      null,
      "not-an-object",
      valid,
    ]);
    assert.strictEqual(
      out,
      `${ORANGE_BG}${BOLD}ab${CLOSE}cdefg`,
      "Only the valid span is applied",
    );
  });

  test("sorts spans by start before applying them", () => {
    const out = applyMatchSpans("abcde", [
      { start: 3, end: 5 },
      { start: 0, end: 2 },
    ]);
    assert.strictEqual(
      out,
      `${ORANGE_BG}${BOLD}ab${CLOSE}c${ORANGE_BG}${BOLD}de${CLOSE}`,
      "Unsorted spans are applied in start order",
    );
  });

  test("applies a span that crosses an escape sequence (visible indices span escaped text)", () => {
    const line = "\x1b[31mabc\x1b[0mdef";
    const out = applyMatchSpans(line, [{ start: 2, end: 5 }]);
    assert(out.includes("\x1b[31m"), "Base escape is carried verbatim");
    assert(out.includes("\x1b[0m"), "Mid-line escape is carried verbatim");
    const closeIdx = out.indexOf(CLOSE);
    const inner = out.slice(out.indexOf(ORANGE_BG) + ORANGE_BG.length, closeIdx);
    assert.strictEqual(stripAnsi(inner), "cde", "The slice between the orange-bg escape and the closing escape contains exactly the matched visible characters");
  });
});

describe("renderWatchFrame with search", () => {
  const ORANGE_BG = "\x1b[48;5;208m";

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

  function bottomBarFrom(writes, rows) {
    const idx = writes.findIndex((w) => w === `\x1b[${rows};1H`);
    assert(idx !== -1, "Should write a cursor position for the bottom bar");
    return writes[idx + 1];
  }

  function contentRows(writes) {
    const contentWrite = writes.find((w) => w.includes("line1"));
    assert(contentWrite, "Should render the content rows");
    return contentWrite.split("\n");
  }

  function stripAnsi(s) {
    return s.replace(/\x1b\[[0-9;]*m/g, "");
  }

  beforeEach(() => {
    originalLines = process.env.LINES;
    originalColumns = process.env.COLUMNS;
    originalStdoutWrite = process.stdout.write;
    process.env.LINES = "10";
    process.env.COLUMNS = "80";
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

  function searchFixture(overrides = {}) {
    return {
      query: "line",
      open: true,
      error: null,
      matches: [{ lineIndex: 1, spans: [{ start: 0, end: 5 }] }],
      counter: "1/1",
      ...overrides,
    };
  }

  test("highlights match lines and shows the prompt, counter and line position in the bottom bar", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, searchFixture());
    });
    const rows = contentRows(writes);
    assert(rows[1].includes(ORANGE_BG), "The match line contains the orange-bg escape");
    assert(!rows[0].includes(ORANGE_BG), "The cursor line contains no orange-bg escape");
    assert(rows[0].includes("\x1b[7m"), "The cursor line keeps the reverse video");
    assert(rows[2].includes(ORANGE_BG) === false, "Lines without a match stay plain");
    const bottom = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bottom);
    assert(plain.includes("/line"), "Bottom bar shows the /query prompt");
    assert(plain.includes("1/1"), "Bottom bar shows the counter");
    assert(plain.includes("line 1/3"), "Bottom bar shows the cursor position");
    assert(plain.includes("(q to quit)"), "Right side still shows the (q to quit) hint");
    assert(plain.endsWith("(q to quit)"), "(q to quit) hint stays right-aligned");
    assert(!plain.includes("main"), "The branch segment is dropped while searching");
  });

  test("marks an open + error search with the red Invalid regex message instead of the counter", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const search = searchFixture({
      query: "(",
      error: "Unterminated group",
      matches: [],
      counter: "0/0",
    });
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, search);
    });
    const bottom = bottomBarFrom(writes, 10);
    assert(bottom.includes("\x1b[31mInvalid regex: Unterminated group"), "Error message renders in ANSI.RED");
    const plain = stripAnsi(bottom);
    assert(plain.includes("/("), "Prompt text is kept");
    assert(plain.includes("█"), "Block cursor is kept");
    assert(!plain.includes("0/0"), "The counter is replaced by the error");
    assert(!plain.includes("Invalid regex: Unterminated group") === false, "Error text is shown");
  });

  test("renders the 0/0 counter when no matches exist", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, searchFixture({ matches: [], counter: "0/0" }));
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("0/0"), "Empty match set still shows the caller-provided counter");
    assert(plain.includes("line 1/3"), "Line position is kept");
  });

  test("keeps the transient notice on the right side when searching", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", "staged all files", searchFixture());
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("staged all files"), "Notice is shown right-aligned");
    assert(plain.endsWith("staged all files"), "Notice is right-aligned");
    assert(plain.includes("/line"), "Prompt is kept");
  });

  test("shows the counter and line position when search is not open", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1 };
    const search = searchFixture({ open: false, matches: [{ lineIndex: 0, spans: [{ start: 0, end: 5 }] }], counter: "1/1" });
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, search);
    });
    const rows = contentRows(writes);
    assert(rows[0].includes(ORANGE_BG), "A match line is highlighted even when the search prompt is closed");
    const bottom = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bottom);
    assert(plain.includes("/line"), "Prompt is kept");
    assert(plain.includes("1/1"), "Counter is shown when the prompt is closed");
    assert(plain.includes("line 2/3"), "Line position is shown when the prompt is closed");
    assert(!plain.includes("█"), "No block cursor when the prompt is closed");
    assert(!bottom.includes("Invalid regex:"), "No red error when the prompt is closed");
  });

  test("shows the counter (not the error) when the prompt is closed with an error set", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 1 };
    const search = searchFixture({
      open: false,
      error: "Unterminated group",
      counter: "0/1",
      matches: [{ lineIndex: 0, spans: [{ start: 0, end: 5 }] }],
    });
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, search);
    });
    const bottom = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bottom);
    assert(plain.includes("/line"), "Prompt is kept");
    assert(plain.includes("0/1"), "Counter is shown even when an error is set but the prompt is closed");
    assert(plain.includes("line 2/3"), "Line position is shown even when an error is set but the prompt is closed");
    assert(!plain.includes("█"), "No block cursor when the prompt is closed");
    assert(!plain.includes("Invalid regex:"), "Error is suppressed when the prompt is closed");
    assert(!bottom.includes("\x1b[31m"), "No red error escape when the prompt is closed");
  });

  test("truncates a long prompt on a narrow terminal with an ellipsis", () => {
    process.env.COLUMNS = "40";
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, searchFixture({ query: "x".repeat(40) }));
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.length <= 40, "Bottom bar fits the terminal width");
    assert(plain.includes("…"), "Prompt is truncated with an ellipsis");
    assert(plain.includes("(q to quit)"), "(q to quit) hint keeps right priority");
  });

  test("highlights the matched span on the cursor line (orange bg on top of reverse video)", () => {
    const content = "line1\nline2\nline3";
    const state = { scrollOffset: 0, cursor: 0 };
    const search = searchFixture({
      matches: [{ lineIndex: 0, spans: [{ start: 0, end: 5 }] }],
      counter: "1/1",
    });
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, search);
    });
    const rows = contentRows(writes);
    const cursorRow = rows[0];
    assert(cursorRow.includes("\x1b[7m"), "The cursor line keeps the reverse video");
    assert(cursorRow.includes(ORANGE_BG), "The cursor line carries the orange-bg escape");
    const orangeIdx = cursorRow.indexOf(ORANGE_BG);
    const closeIdx = cursorRow.indexOf("\x1b[22m\x1b[49m");
    assert(orangeIdx !== -1 && closeIdx !== -1 && orangeIdx < closeIdx, "A closing sequence exists after the orange span");
    const inner = cursorRow.slice(orangeIdx + ORANGE_BG.length, closeIdx);
    assert.strictEqual(stripAnsi(inner), "line1", "The slice between the orange-bg escape and the closing escape contains exactly the matched visible text");
    assert(cursorRow.startsWith("\x1b[7m"), "The cursor row still starts with the reverse-video escape");
    assert.strictEqual(stripAnsi(cursorRow).length, 80, "The padded cursor row is full-width");
  });
});

describe("padFilledLineToWidth", () => {
  const RED_FILL = "\x1b[48;2;79;10;10m";

  function stripAnsi(s) {
    return s.replace(/\x1b\[[0-9;]*m/g, "");
  }

  test("pads a filled line to the full width with the same fill and a trailing reset", () => {
    const line = `${RED_FILL}1 │ —  hello code\x1b[0m`;
    const padded = padFilledLineToWidth(line, 20);
    assert(padded.startsWith(line), "Padded line keeps the original content and escapes");
    assert(padded.endsWith("\x1b[0m"), "Padding is closed with a reset so it does not bleed into the next row");
    const tail = padded.slice(line.length);
    assert(tail.includes(RED_FILL), "The padded columns carry the same fill");
    assert.strictEqual(stripAnsi(padded).length, 20, "Visible width reaches the target");
  });

  test("pads a filled line whose fill does not start the line (wrap continuation row)", () => {
    const line = `\x1b[33m${RED_FILL}long continuation\x1b[0m`;
    const padded = padFilledLineToWidth(line, 22);
    assert(padded.startsWith(line), "Padded line keeps the original content and escapes");
    assert.strictEqual(stripAnsi(padded).length, 22, "Continuation row also reaches the target width");
  });

  test("leaves a line that is already at or over the target width unchanged", () => {
    const line = `${RED_FILL}${"x".repeat(20)}\x1b[0m`;
    assert.strictEqual(padFilledLineToWidth(line, 20), line, "Exactly-width line is unchanged");
    assert.strictEqual(padFilledLineToWidth(line, 10), line, "Over-width line is unchanged");
  });

  test("leaves lines without the fill unchanged", () => {
    assert.strictEqual(padFilledLineToWidth("plain line", 20), "plain line", "Unfilled lines are never padded");
    assert.strictEqual(padFilledLineToWidth("\x1b[31m\x1b[48;5;208mnot a subtle fill\x1b[0m", 20), "\x1b[31m\x1b[48;5;208mnot a subtle fill\x1b[0m", "A search-orange-bg line is not padded");
  });

  test("returns unusable input unchanged", () => {
    assert.strictEqual(padFilledLineToWidth(null, 80), null);
    assert.strictEqual(padFilledLineToWidth("", 80), "");
    assert.strictEqual(padFilledLineToWidth("hello", 0), "hello");
    assert.strictEqual(padFilledLineToWidth("hello", NaN), "hello");
    assert.strictEqual(padFilledLineToWidth("hello", "abc"), "hello");
  });
});

describe("padFilledLinesToWidth", () => {
  const GREEN_FILL = "\x1b[48;2;10;79;10m";

  function stripAnsi(s) {
    return s.replace(/\x1b\[[0-9;]*m/g, "");
  }

  test("pads only the filled lines in an output", () => {
    const output = `${GREEN_FILL}changed\x1b[0m\nplain line\n${GREEN_FILL}another\x1b[0m`;
    const padded = padFilledLinesToWidth(output, 20);
    const lines = padded.split("\n");
    assert.strictEqual(stripAnsi(lines[0]).length, 20, "First filled line is padded");
    assert.strictEqual(lines[1], "plain line", "Plain line is not padded");
    assert.strictEqual(stripAnsi(lines[2]).length, 20, "Third filled line is padded");
  });

  test("returns the original string when nothing changes", () => {
    const output = "line1\nline2";
    assert.strictEqual(padFilledLinesToWidth(output, 40), output);
  });

  test("returns unusable input unchanged", () => {
    assert.strictEqual(padFilledLinesToWidth(null, 80), null);
    assert.strictEqual(padFilledLinesToWidth("", 80), "");
  });
});

describe("renderWatchFrame full-width fill", () => {
  const RED_FILL = "\x1b[48;2;79;10;10m";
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

  function contentRows(writes, marker = "hello code") {
    const contentWrite = writes.find((w) => w.includes(marker));
    assert(contentWrite, "Should render the content rows");
    return contentWrite.split("\n");
  }

  beforeEach(() => {
    originalLines = process.env.LINES;
    originalColumns = process.env.COLUMNS;
    originalStdoutWrite = process.stdout.write;
    process.env.LINES = "10";
    process.env.COLUMNS = "40";
  });

  afterEach(() => {
    if (originalLines === undefined) delete process.env.LINES;
    else process.env.LINES = originalLines;
    if (originalColumns === undefined) delete process.env.COLUMNS;
    else process.env.COLUMNS = originalColumns;
    process.stdout.write = originalStdoutWrite;
  });

  test("non-wrap: pads filled lines to the full width while the cursor line stays reverse", () => {
    const content = `${RED_FILL}1 │ —  hello code\x1b[0m\nplain context line`;
    const state = { scrollOffset: 0, cursor: 1 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
    });
    const rows = contentRows(writes);
    const filled = rows.find((r) => r.includes("hello code"));
    assert(filled, "Should render the filled line");
    assert.strictEqual(stripAnsi(filled).length, 40, "Filled line is padded out to the full width");
    assert(filled.endsWith("\x1b[0m"), "Padding is closed with a reset");
    const cursorRow = rows.find((r) => r.includes("plain context line"));
    assert(cursorRow.startsWith("\x1b[7m"), "Cursor line keeps the reverse video");
    assert.strictEqual(stripAnsi(cursorRow).length, 40, "Cursor row is full-width too");
  });

  test("non-wrap: a filled line exactly at the width is left unchanged", () => {
    const filledLine = `${RED_FILL}${"x".repeat(40)}\x1b[0m`;
    const content = `${filledLine}\nplain context line`;
    const state = { scrollOffset: 0, cursor: 1 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main");
    });
    const rows = contentRows(writes, RED_FILL);
    assert.strictEqual(rows[0], filledLine, "Exactly-width filled line is not re-padded");
  });

  test("wrap: every physical row of a filled line is padded to the full width", () => {
    const content = `${RED_FILL}one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen\x1b[0m\nplain context`;
    const state = { scrollOffset: 0, cursor: 1 };
    const writes = captureWrites(() => {
      renderWatchFrame(content, state, "fix: bug", null, "myrepo", "main", null, null, { wrap: true });
    });
    const contentWrite = writes.find((w) => w.includes("eleven"));
    assert(contentWrite, "Should render the wrapped rows");
    const rows = contentWrite.split("\n");
    const filledRows = rows.filter((r) => r.includes("\x1b[48;2;"));
    assert(filledRows.length >= 2, "Filled line wraps into multiple rows");
    for (const row of filledRows) {
      assert.strictEqual(stripAnsi(row).length, 40, "Each wrapped row is padded to the full width");
    }
    const cursorRow = rows.find((r) => r.includes("plain context"));
    assert(cursorRow.startsWith("\x1b[7m"), "Cursor row keeps the reverse video");
  });
});

describe("sanitizeAttachedUpdatedAt", () => {
  test("accepts finite numbers > 0 (floored)", () => {
    assert.strictEqual(sanitizeAttachedUpdatedAt(1739653800000), 1739653800000);
    assert.strictEqual(sanitizeAttachedUpdatedAt(1739653800000.9), 1739653800000);
  });

  test("missing, non-number, non-finite or non-positive → null", () => {
    assert.strictEqual(sanitizeAttachedUpdatedAt(null), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt(undefined), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt("1739653800000"), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt(NaN), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt(Infinity), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt(0), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt(-1), null);
    assert.strictEqual(sanitizeAttachedUpdatedAt({}), null);
  });
});

describe("formatAttachedUpdated", () => {
  const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();

  test("under one minute → just now", () => {
    assert.strictEqual(formatAttachedUpdated(NOW - 30 * 1000, NOW), "just now");
    assert.strictEqual(formatAttachedUpdated(NOW - 1 * 1000, NOW), "just now");
  });

  test("exactly one minute → 1 minute ago", () => {
    assert.strictEqual(formatAttachedUpdated(NOW - 60 * 1000, NOW), "1 minute ago");
  });

  test("under one hour → N minutes ago", () => {
    assert.strictEqual(formatAttachedUpdated(NOW - 5 * 60000, NOW), "5 minutes ago");
    assert.strictEqual(formatAttachedUpdated(NOW - 59 * 60000, NOW), "59 minutes ago");
  });

  test("at or beyond one hour (same day) → exact clock time", () => {
    assert.strictEqual(formatAttachedUpdated(NOW - 60 * 60000, NOW), "11:00 AM");
    assert.strictEqual(formatAttachedUpdated(NOW - 90 * 60000, NOW), "10:30 AM");
  });

  test("different day → exact clock time, date after the time", () => {
    const yesterday = new Date(2026, 11, 25, 20, 0, 0).getTime();
    assert.strictEqual(formatAttachedUpdated(yesterday, NOW), "8:00 PM · 12/25/26");
  });

  test("future/skewed values clamp to just now", () => {
    assert.strictEqual(formatAttachedUpdated(NOW + 60 * 1000, NOW), "just now");
  });

  test("unusable input → null", () => {
    assert.strictEqual(formatAttachedUpdated(null, NOW), null);
    assert.strictEqual(formatAttachedUpdated(undefined, NOW), null);
    assert.strictEqual(formatAttachedUpdated(0, NOW), null);
    assert.strictEqual(formatAttachedUpdated("x", NOW), null);
    assert.strictEqual(formatAttachedUpdated(NaN, NOW), null);
  });

  test("defaults to Date.now() when no now is given", () => {
    const recent = Date.now() - 10 * 1000;
    assert.strictEqual(formatAttachedUpdated(recent), "just now");
  });
});

describe("buildBannerRow timestamp", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();

  test("no pending: timestamp right-aligned, attached segment left", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      attachedUpdatedAt: NOW - 5 * 60000,
      cols: 80,
      now: NOW,
    });
    const plain = stripAnsi(row);
    assert(plain.includes("▶ My Session"), `attached segment: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp: ${plain}`);
    assert(plain.indexOf("5 minutes ago") > plain.indexOf("My Session"), "timestamp is right of the attached segment");
    assert(lineVisibleWidth(row) === 80, "padded exactly to cols");
  });

  test("pending: timestamp right-aligned next to the attached segment (both present)", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "pending",
      attachedUpdatedAt: NOW - 5 * 60000,
      cols: 80,
      now: NOW,
      requests: [{ id: "req_1", action: "bash" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `affordance: ${plain}`);
    assert(plain.includes("My Session"), `attached segment: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp: ${plain}`);
    assert(plain.indexOf("5 minutes ago") > plain.indexOf("My Session"), "timestamp is right of the attached segment");
  });

  test("pending, crowded: attached segment dropped, timestamp survives", () => {
    const row = buildBannerRow({
      attachedTitle: "A very long attached session title that leaves no room for anything",
      attachedStatus: "active",
      attachedUpdatedAt: NOW - 5 * 60000,
      cols: 40,
      now: NOW,
      requests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `affordance survives: ${plain}`);
    assert(!plain.includes("very long attached session title"), `attached dropped: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp survives: ${plain}`);
    assert(lineVisibleWidth(row) <= 40, "never wider than cols");
  });

  test("no usable timestamp: row renders exactly as before (no timestamp)", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      attachedUpdatedAt: 0,
      cols: 80,
      now: NOW,
    });
    const plain = stripAnsi(row);
    assert(plain.includes("▶ My Session"), `attached segment: ${plain}`);
    assert(!plain.includes("ago"), `no timestamp text: ${plain}`);
  });

  test("exact timestamp form appears at or beyond one hour", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      attachedUpdatedAt: NOW - 90 * 60000,
      cols: 80,
      now: NOW,
    });
    const plain = stripAnsi(row);
    assert(plain.includes("10:30 AM"), `exact time: ${plain}`);
  });

  test("cross-day: date appears after the time", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      attachedUpdatedAt: new Date(2026, 11, 25, 20, 0, 0).getTime(),
      cols: 80,
      now: NOW,
    });
    const plain = stripAnsi(row);
    assert(plain.includes("8:00 PM · 12/25/26"), `cross-day timestamp: ${plain}`);
  });
});

describe("buildBannerRow", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

  test("returns null when the attached title is missing, blank, or a non-string", () => {
    assert.strictEqual(buildBannerRow({ attachedTitle: null }), null);
    assert.strictEqual(buildBannerRow({ attachedTitle: "" }), null);
    assert.strictEqual(buildBannerRow({ attachedTitle: "   " }), null);
    assert.strictEqual(buildBannerRow({ attachedTitle: 42 }), null);
    assert.strictEqual(buildBannerRow({}), null);
    assert.strictEqual(buildBannerRow(null), null);
  });

  test("renders the attached segment with icon and pct, left-aligned, no pending", () => {
    const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", attachedContextPct: 51, cols: 80 });
    const plain = stripAnsi(row);
    assert(plain.includes("▶ My Session · 51%"), `icon + title + pct: ${plain}`);
    assert(!plain.includes("Permission request"), "no pending affordance");
    assert(lineVisibleWidth(row) <= 80, "never wider than cols");
    assert(lineVisibleWidth(row) === 80, "padded exactly to cols");
  });

  test("forms without a title render the default questions affordance (fallback)", () => {
    for (const titleCase of [{}, { title: "   " }, { title: "" }]) {
      const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "pending", cols: 80, forms: [{ id: "form_1", ...titleCase }] });
      const plain = stripAnsi(row);
      assert(plain.includes("⏸ Questions · Questions"), `default title for ${JSON.stringify(titleCase)}: ${plain}`);
    }
  });
});

describe("buildBannerRow pending", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

  test("pending request: shows the affordance + action + resources and keeps the attached segment", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "pending",
      cols: 80,
      requests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `prefix: ${plain}`);
    assert(plain.includes("bash"), "action shown");
    assert(plain.includes("resources: [git status]"), "resources shown");
    assert(plain.includes("My Session"), "attached segment still present");
    assert(row.includes("\x1b[1m") && row.includes("\x1b[33m"), "prefix is bold/yellow");
  });

  test("permission wins over questions when both are present", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "pending",
      cols: 80,
      requests: [{ id: "req_1", action: "bash" }],
      forms: [{ id: "form_1", title: "Which model?" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `permission affordance kept: ${plain}`);
    assert(!plain.includes("Questions"), `questions affordance suppressed: ${plain}`);
    assert(!plain.includes("Which model?"), `form title suppressed: ${plain}`);
    assert(plain.includes("My Session"), "attached segment still present");
  });
});

describe("buildBannerRow crowded", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

  test("attached segment is dropped when the row is too crowded", () => {
    const row = buildBannerRow({
      attachedTitle: "A very very long attached session title that overflows the whole banner",
      attachedStatus: "active",
      cols: 60,
      requests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `left part survives: ${plain}`);
    assert(!plain.includes("very very long attached session title"), `attached segment dropped: ${plain}`);
    assert(lineVisibleWidth(row) <= 60, "never wider than cols");
  });

  test("never exceeds cols visible width", () => {
    for (const cols of [10, 20, 40, 80]) {
      const row = buildBannerRow({
        attachedTitle: "A".repeat(200),
        attachedStatus: "active",
        attachedContextPct: 99,
        cols,
        requests: [{ id: "req_1", action: "B".repeat(100), resources: ["c".repeat(50)] }],
      });
      assert(row === null || lineVisibleWidth(row) <= cols, `cols ${cols}: ${lineVisibleWidth(row)}`);
    }
  });
});

describe("buildBannerRow subagents", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();

  test("appends the subagent tail after the pct (singular and plural)", () => {
    const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", attachedContextPct: 51, attachedSubagents: 1, cols: 80 });
    const plain = stripAnsi(row);
    assert(plain.includes("▶ My Session · 51% · 1 subagent"), `singular tail: ${plain}`);
    assert(!plain.includes("1 subagents"), "singular, not plural");

    const row2 = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", attachedSubagents: 2, cols: 80 });
    const plain2 = stripAnsi(row2);
    assert(plain2.includes("2 subagents"), `plural tail: ${plain2}`);

    const row3 = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", attachedSubagents: 4, cols: 80 });
    const plain3 = stripAnsi(row3);
    assert(plain3.includes("4 subagents"), `three+ subagents: ${plain3}`);
  });

  test("tail omitted when the count is 0, invalid, missing or unusable", () => {
    for (const bad of [0, -1, 1.5, "3", NaN, Infinity, "nope", null, undefined, ""]) {
      const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", attachedSubagents: bad, cols: 80 });
      const plain = stripAnsi(row);
      assert(plain.includes("My Session"), `attached segment survives: ${plain}`);
      assert(!plain.includes("subagent"), `bad value ${String(bad)} omits the tail: ${plain}`);
    }
  });

  test("pending: affordance left, attached segment with the subagent tail on the right", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "pending",
      attachedSubagents: 2,
      cols: 80,
      requests: [{ id: "req_1", action: "bash" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `affordance: ${plain}`);
    assert(plain.includes("My Session · 2 subagents"), `attached segment with tail: ${plain}`);
    assert(plain.indexOf("My Session") > plain.indexOf("Permission request"), "attached segment is right of the affordance");
  });

  test("crowded: long title + pct + count + timestamp never exceeds cols (no crash)", () => {
    const row = buildBannerRow({
      attachedTitle: "A very long attached session title that leaves no room for anything",
      attachedStatus: "active",
      attachedContextPct: 99,
      attachedSubagents: 4,
      attachedUpdatedAt: NOW - 5 * 60000,
      cols: 40,
      now: NOW,
      requests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("Permission request"), `affordance survives: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp survives: ${plain}`);
    assert(lineVisibleWidth(row) <= 40, "never wider than cols");
  });

  test("crowded: never exceeds cols even at the tight end", () => {
    for (const cols of [10, 20, 40, 80]) {
      const row = buildBannerRow({
        attachedTitle: "A".repeat(200),
        attachedStatus: "active",
        attachedContextPct: 99,
        attachedSubagents: 7,
        attachedUpdatedAt: NOW - 5 * 60000,
        cols,
        now: NOW,
        requests: [{ id: "req_1", action: "B".repeat(100), resources: ["c".repeat(50)] }],
      });
      assert(row === null || lineVisibleWidth(row) <= cols, `cols ${cols}: ${lineVisibleWidth(row)}`);
    }
  });
});

describe("buildBannerRow questions", () => {
  const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const NOW = new Date(2026, 11, 26, 12, 0, 0).getTime();

  test("form-only payload renders the questions affordance on the left", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      cols: 80,
      forms: [{ id: "form_1", title: "Which model?" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("⏸ Questions"), `affordance: ${plain}`);
    assert(plain.includes(" · Which model?"), `title: ${plain}`);
    assert(plain.includes("My Session"), "attached segment still present");
    assert(row.includes("\x1b[1m") && row.includes("\x1b[33m"), "prefix is bold/yellow");
    assert(lineVisibleWidth(row) === 80, "padded exactly to cols");
    assert(plain.indexOf("My Session") > plain.indexOf("⏸ Questions"), "attached segment is right of the affordance");
  });

  test("title omitted / blank: renders the default Questions title", () => {
    for (const titleCase of [{}, { title: "   " }, { title: "" }]) {
      const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "pending", cols: 80, forms: [{ id: "form_1", ...titleCase }] });
      const plain = stripAnsi(row);
      assert(plain.includes("⏸ Questions · Questions"), `default title for ${JSON.stringify(titleCase)}: ${plain}`);
    }
  });

  test("malformed forms degrade to no affordance", () => {
    const malformed = [null, undefined, "nope", 42, [null], [{ title: "no id" }], [{ id: "  ", title: "x" }], [{ id: 42, title: "x" }], ["str"]];
    for (const bad of malformed) {
      const row = buildBannerRow({ attachedTitle: "My Session", attachedStatus: "active", cols: 80, forms: bad });
      const plain = stripAnsi(row);
      assert(plain.includes("▶ My Session"), `attached segment survives: ${plain}`);
      assert(!plain.includes("Questions"), `no questions affordance for ${JSON.stringify(bad)}: ${plain}`);
    }
  });

  test("long title truncates with an ellipsis", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      cols: 30,
      forms: [{ id: "form_1", title: "A very long question title that overflows the whole banner" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("⏸ Questions"), `affordance prefix survives: ${plain}`);
    assert(plain.includes("…"), `truncated with an ellipsis: ${plain}`);
    assert(lineVisibleWidth(row) <= 30, "never wider than cols");
  });

  test("timestamp right-side behavior is unchanged with forms present", () => {
    const row = buildBannerRow({
      attachedTitle: "My Session",
      attachedStatus: "active",
      attachedUpdatedAt: NOW - 5 * 60000,
      cols: 80,
      now: NOW,
      forms: [{ id: "form_1", title: "Which model?" }],
    });
    const plain = stripAnsi(row);
    assert(plain.includes("⏸ Questions"), `affordance: ${plain}`);
    assert(plain.includes("Which model?"), `title: ${plain}`);
    assert(plain.includes("My Session"), `attached segment: ${plain}`);
    assert(plain.includes("5 minutes ago"), `timestamp: ${plain}`);
    assert(plain.indexOf("5 minutes ago") > plain.indexOf("My Session"), "timestamp is right of the attached segment");
    assert(lineVisibleWidth(row) === 80, "padded exactly to cols");
  });
});

describe("sanitizeAttachedSubagentCount", () => {
  test("accepts integers >= 1", () => {
    assert.strictEqual(sanitizeAttachedSubagentCount(1), 1);
    assert.strictEqual(sanitizeAttachedSubagentCount(3), 3);
    assert.strictEqual(sanitizeAttachedSubagentCount(1000), 1000);
  });

  test("rejects 0, negatives, non-integers, non-numbers and the non-finite", () => {
    assert.strictEqual(sanitizeAttachedSubagentCount(0), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(-1), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(1.5), null);
    assert.strictEqual(sanitizeAttachedSubagentCount("3"), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(NaN), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(Infinity), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(-Infinity), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(null), null);
    assert.strictEqual(sanitizeAttachedSubagentCount(undefined), null);
    assert.strictEqual(sanitizeAttachedSubagentCount({}), null);
    assert.strictEqual(sanitizeAttachedSubagentCount("nope"), null);
  });
});

describe("renderWatchFrame banner layout", () => {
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

  function scrollRegionWrite(writes) {
    return writes.find((w) => /^\x1b\[2;\d+r$/.test(w));
  }

  beforeEach(() => {
    originalLines = process.env.LINES;
    originalColumns = process.env.COLUMNS;
    originalStdoutWrite = process.stdout.write;
    process.env.LINES = "10";
    process.env.COLUMNS = "80";
  });

  afterEach(() => {
    if (originalLines === undefined) delete process.env.LINES;
    else process.env.LINES = originalLines;
    if (originalColumns === undefined) delete process.env.COLUMNS;
    else process.env.COLUMNS = originalColumns;
    process.stdout.write = originalStdoutWrite;
  });

  test("scroll region ends at rows-1 and no banner is written without an attached title", () => {
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2\nline3", { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main");
    });
    assert(writes.findIndex((w) => w === "\x1b[9;1H") === -1, "no banner write when nothing is attached");
    assert(scrollRegionWrite(writes) === "\x1b[2;9r", "scroll region ends at rows-1");
  });

  test("the footer bar never carries the attached segment", () => {
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2", { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        attachedTitle: "My Session",
      });
    });
    const footerIdx = writes.findIndex((w) => w === "\x1b[10;1H");
    const footer = writes[footerIdx + 1].replace(/\x1b\[[0-9;]*m/g, "");
    assert(!footer.includes("My Session"), `footer must not carry the attached segment: ${footer}`);
  });

  test("banner is written between the middle rows and the footer; scroll region ends at rows-2", () => {
    const writes = captureWrites(() => {
      renderWatchFrame("line1\nline2\nline3", { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        attachedTitle: "My Session",
      });
    });
    const bannerIdx = writes.findIndex((w) => w === "\x1b[9;1H");
    const footerIdx = writes.findIndex((w) => w === "\x1b[10;1H");
    assert(bannerIdx !== -1, "banner write present");
    assert(bannerIdx < footerIdx, "banner is written before the footer");
    assert(scrollRegionWrite(writes) === "\x1b[2;8r", "scroll region ends at rows-2 when the banner is shown");
  });
});
