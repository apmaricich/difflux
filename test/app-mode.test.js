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

// Literal escape sequences for the exact-ANSI assertions below. These are
// the same sequences constants.js exports as ANSI.FG_GREEN_DEEP / ANSI.YELLOW
// / ANSI.FG_DIM / ANSI.RESET / ANSI.BOLD / ANSI.FG_TEXT / ANSI.BG_DEEP.
const GREEN_DEEP = "\x1b[38;2;63;185;80m";
const AMBER = "\x1b[33m";
const DIM = "\x1b[38;2;139;148;158m";
const BG_DEEP = "\x1b[48;2;22;26;36m";
const ANSI_RESET = "\x1b[0m";

describe("renderWatchFrame attachedStatus/attachedContextPct", () => {
  test("active status renders ▶ in green before the title, title stays dim", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: ▶ My Session"), `active icon and title: ${plain}`);
    assert.strictEqual(
      bar.includes(`${DIM} · attached: ${GREEN_DEEP}▶${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `green ▶ icon with dim title: ${bar}`,
    );
  });

  test("pending status renders ⏸ in amber before the title", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "pending",
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: ⏸ My Session"), `pending icon and title: ${plain}`);
    assert.strictEqual(
      bar.includes(`${DIM} · attached: ${AMBER}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `amber ⏸ icon with dim title: ${bar}`,
    );
  });

  test("inactive status renders ⏸ in FG_DIM before the title", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "inactive",
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: ⏸ My Session"), `inactive icon and title: ${plain}`);
    assert.strictEqual(
      bar.includes(`${DIM} · attached: ${DIM}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `dim ⏸ icon with dim title: ${bar}`,
    );
  });

  test("null status renders the title only — no icon, no icon ANSI", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: null,
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: My Session"), `title-only segment: ${plain}`);
    assert(!plain.includes("▶") && !plain.includes("⏸"), "no icon glyph in the plain text");
    assert(!bar.includes(GREEN_DEEP), "no green icon ANSI");
    assert(!bar.includes(AMBER), "no amber icon ANSI");
    assert.strictEqual(
      bar.includes(`${DIM} · attached: My Session${ANSI_RESET}`),
      true,
      `title-only segment carries no icon ANSI: ${bar}`,
    );
  });

  test("out-of-range or unknown status falls back to title-only rendering", () => {
    for (const status of ["bogus", "", 42, {}, []]) {
      const content = "line1\nline2";
      const writes = captureWrites(() => {
        renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
          mode: "app",
          attachedTitle: "My Session",
          attachedStatus: status,
        });
      });
      const bar = bottomBarFrom(writes, 10);
      const plain = stripAnsi(bar);
      assert(plain.includes("attached: My Session"), `unknown status ${JSON.stringify(status)}: ${plain}`);
      assert(!plain.includes("▶") && !plain.includes("⏸"), `no icon for ${JSON.stringify(status)}`);
      assert(!bar.includes(GREEN_DEEP) && !bar.includes(AMBER), `no icon ANSI for ${JSON.stringify(status)}`);
    }
  });

  test("pct is appended after the title as ' · 51%' (with and without an icon)", () => {
    for (const status of ["active", null]) {
      const content = "line1\nline2";
      const writes = captureWrites(() => {
        renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
          mode: "app",
          attachedTitle: "My Session",
          attachedStatus: status,
          attachedContextPct: 51,
        });
      });
      const bar = bottomBarFrom(writes, 10);
      const plain = stripAnsi(bar);
      if (status === "active") {
        assert(plain.includes("attached: ▶ My Session · 51%"), `icon + pct: ${plain}`);
        assert.strictEqual(
          bar.includes(`${DIM} My Session · 51%${ANSI_RESET}`),
          true,
          `pct tail stays dim: ${bar}`,
        );
      } else {
        assert(plain.includes("attached: My Session · 51%"), `pct tail: ${plain}`);
      }
    }
  });

  test("pct is omitted for malformed values (null, out of range, non-integer, non-finite, non-number)", () => {
    for (const pct of [null, undefined, -1, 101, 51.5, NaN, Infinity, "51", {}, "51%"]) {
      const content = "line1\nline2";
      const writes = captureWrites(() => {
        renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
          mode: "app",
          attachedTitle: "My Session",
          attachedStatus: "active",
          attachedContextPct: pct,
        });
      });
      const bar = bottomBarFrom(writes, 10);
      const plain = stripAnsi(bar);
      assert(plain.includes("attached: ▶ My Session"), `icon still rendered for ${JSON.stringify(pct)}: ${plain}`);
      assert(!plain.includes("%"), `no pct tail for ${JSON.stringify(pct)}: ${plain}`);
      assert(!bar.includes("%"), `no pct tail in the raw bar for ${JSON.stringify(pct)}`);
    }
  });

  test("legacy options (attachedTitle only) are byte-identical to explicit nulls", () => {
    const content = "line1\nline2";
    const legacy = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const explicit = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: null,
        attachedContextPct: null,
      });
    });
    assert.deepStrictEqual(explicit, legacy, "explicitly-null new options render byte-identically to legacy options");
    const plain = stripAnsi(bottomBarFrom(explicit, 10));
    assert(plain.includes("[APP] · main · line 1/2 · attached: My Session"), `legacy left segment: ${plain}`);
    assert(!plain.includes("▶") && !plain.includes("⏸"), "no icon glyph");
  });
});

describe("renderUiFrame attachedStatus/attachedContextPct", () => {
  test("active status renders ▶ in green before the title, title stays dim", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: ▶ My Session"), `active icon and title: ${plain}`);
    assert.strictEqual(
      bar.includes(`${DIM} · attached: ${GREEN_DEEP}▶${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `green ▶ icon with dim title: ${bar}`,
    );
  });

  test("pending and inactive statuses render ⏸ in amber and dim respectively", () => {
    for (const [status, iconEscape] of [["pending", AMBER], ["inactive", DIM]]) {
      const content = "line1\nline2";
      const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
      const writes = captureWrites(() => {
        renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
          mode: "app",
          attachedTitle: "My Session",
          attachedStatus: status,
        });
      });
      const bar = bottomBarFrom(writes, 10);
      const plain = stripAnsi(bar);
      assert(plain.includes("attached: ⏸ My Session"), `${status}: ${plain}`);
      assert.strictEqual(
        bar.includes(`attached: ${iconEscape}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
        true,
        `${status} icon ANSI: ${bar}`,
      );
    }
  });

  test("pct is appended after the title as ' · 51%' (with the active icon)", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
        attachedContextPct: 51,
      });
    });
    const bar = bottomBarFrom(writes, 10);
    const plain = stripAnsi(bar);
    assert(plain.includes("attached: ▶ My Session · 51%"), `icon + pct: ${plain}`);
    assert.strictEqual(
      bar.includes(`${DIM} My Session · 51%${ANSI_RESET}`),
      true,
      `pct tail stays dim: ${bar}`,
    );
  });

  test("malformed pct is omitted; legacy options are byte-identical to explicit nulls", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: "active",
        attachedContextPct: 51.5,
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("attached: ▶ My Session"), `icon still rendered: ${plain}`);
    assert(!plain.includes("%"), `no pct tail: ${plain}`);

    const legacy = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const explicit = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
        attachedStatus: null,
        attachedContextPct: null,
      });
    });
    assert.deepStrictEqual(explicit, legacy, "explicitly-null new options render byte-identically to legacy options");
  });
});
