import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { renderWatchFrame, renderUiFrame } from "../src/terminal.js";

// renderWatchFrame/renderUiFrame instrument process.stdout.write, so we
// capture the output and assert on the visible text of the bottom bar.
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

beforeEach(() => {
  originalLines = process.env.LINES;
  originalColumns = process.env.COLUMNS;
  originalStdoutWrite = process.stdout.write;
  setDims(10, 120); // wide enough that the left segment never truncates
});

afterEach(() => {
  if (originalLines === undefined) delete process.env.LINES;
  else process.env.LINES = originalLines;
  if (originalColumns === undefined) delete process.env.COLUMNS;
  else process.env.COLUMNS = originalColumns;
  process.stdout.write = originalStdoutWrite;
});

describe("renderWatchFrame attachedTitle", () => {
  test("shows the [APP] tag, the attached segment, and its position between line and range", () => {
    const content = "line1\nline2\nline3\nline4";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 2 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        selection: { start: 1, end: 2 },
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP]"), "the [APP] mode tag is shown");
    assert(plain.includes("main"), "the branch is shown");
    assert(plain.includes("line 3/4"), "the line segment is shown");
    assert(plain.includes("attached: My Session"), "the attached segment is shown");
    assert(plain.includes("2–3 (2 lines)"), "the selection range segment is shown");
    const lineIdx = plain.indexOf("line 3/4");
    const attachedIdx = plain.indexOf("attached: My Session");
    const rangeIdx = plain.indexOf("2–3 (2 lines)");
    assert(lineIdx !== -1 && attachedIdx !== -1 && rangeIdx !== -1, "all segments present");
    assert(attachedIdx > lineIdx, "attached segment follows the line segment");
    assert(rangeIdx > attachedIdx, "attached segment precedes the range segment");
  });

  test("the left segment is exactly '[APP] · branch · line N/M · attached: <title>' without a selection", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP] · main · line 1/2 · attached: My Session"), `exact left segment: ${plain}`);
  });

  test("omitted when attachedTitle is null, absent, or blank", () => {
    for (const attachedTitle of [null, undefined, "", "   "]) {
      const content = "line1\nline2";
      const options = { mode: "app" };
      if (attachedTitle !== undefined) options.attachedTitle = attachedTitle;
      const writes = captureWrites(() => {
        renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, options);
      });
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(!plain.includes("attached:"), `no attached segment for ${JSON.stringify(attachedTitle)}: ${plain}`);
    }
  });

  test("not shown in the search-prompt left segment", () => {
    const search = {
      query: "foo",
      open: false,
      error: null,
      matches: [],
      counter: "0/0",
    };
    const content = "line one\nfoo bar\nlast line";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, search, {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("/foo"), "the search prompt is shown");
    assert(!plain.includes("attached:"), "the attached segment is dropped while the prompt is active");
    assert(!plain.includes("[APP]"), "the mode tag is dropped while the prompt is active");
  });

  test("attachedTitle is sanitized and blank input is omitted", () => {
    const dirty = "Ew\x1b[31m red title\nwith a newline\x07";
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: dirty,
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("attached: Ew red title with a newline"), `sanitized title: ${plain}`);
    assert(!plain.includes("\x1b") && !plain.includes("\x07"), "escapes and control chars are stripped");
    // A title that sanitizes to nothing is omitted entirely.
    const writes2 = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "\x1b[31m\n",
      });
    });
    const plain2 = stripAnsi(bottomBarFrom(writes2, 10));
    assert(!plain2.includes("attached:"), "blank-after-sanitize title is omitted");
  });
});

describe("renderUiFrame attachedTitle", () => {
  test("shows the [APP] tag, the attached segment, and its position between line and range", () => {
    const content = "line1\nline2\nline3\nline4";
    const state = { scrollOffset: 0, cursor: 2, lineCount: 4 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        selection: { start: 1, end: 2 },
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP]"), "the [APP] mode tag is shown");
    assert(plain.includes("main"), "the branch is shown");
    assert(plain.includes("line 3/4"), "the line segment is shown");
    assert(plain.includes("attached: My Session"), "the attached segment is shown");
    assert(plain.includes("2–3 (2 lines)"), "the selection range segment is shown");
    const lineIdx = plain.indexOf("line 3/4");
    const attachedIdx = plain.indexOf("attached: My Session");
    const rangeIdx = plain.indexOf("2–3 (2 lines)");
    assert(lineIdx !== -1 && attachedIdx !== -1 && rangeIdx !== -1, "all segments present");
    assert(attachedIdx > lineIdx, "attached segment follows the line segment");
    assert(rangeIdx > attachedIdx, "attached segment precedes the range segment");
  });

  test("the left segment is exactly '[APP] · branch · line N/M · attached: <title>' without a selection", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP] · main · line 1/2 · attached: My Session"), `exact left segment: ${plain}`);
  });

  test("omitted when attachedTitle is null, absent, or blank", () => {
    for (const attachedTitle of [null, undefined, "", "   "]) {
      const content = "line1\nline2";
      const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
      const options = { mode: "app" };
      if (attachedTitle !== undefined) options.attachedTitle = attachedTitle;
      const writes = captureWrites(() => {
        renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", options);
      });
      const plain = stripAnsi(bottomBarFrom(writes, 10));
      assert(!plain.includes("attached:"), `no attached segment for ${JSON.stringify(attachedTitle)}: ${plain}`);
    }
  });

  test("not shown in the search-prompt left segment", () => {
    const search = {
      query: "foo",
      open: false,
      error: null,
      matches: [],
      counter: "0/0",
    };
    const content = "line one\nfoo bar\nlast line";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 3 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        search,
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("/foo"), "the search prompt is shown");
    assert(!plain.includes("attached:"), "the attached segment is dropped while the prompt is active");
    assert(!plain.includes("[APP]"), "the mode tag is dropped while the prompt is active");
  });

  test("attachedTitle is sanitized and blank input is omitted", () => {
    const dirty = "Ew\x1b[31m red title\nwith a newline\x07";
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: dirty,
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("attached: Ew red title with a newline"), `sanitized title: ${plain}`);
    assert(!plain.includes("\x1b") && !plain.includes("\x07"), "escapes and control chars are stripped");
    const writes2 = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "\x1b[31m\n",
      });
    });
    const plain2 = stripAnsi(bottomBarFrom(writes2, 10));
    assert(!plain2.includes("attached:"), "blank-after-sanitize title is omitted");
  });
});
