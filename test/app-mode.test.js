import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { renderWatchFrame, renderUiFrame } from "../src/terminal.js";

// renderWatchFrame/renderUiFrame instrument process.stdout.write, so we
// capture the output and assert on the visible text of the banner row (above
// the footer) and the bottom bar.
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

// The banner row is written at rows - 1, directly above the footer bar —
// find the write of that absolute-position cursor and return the next write.
// Returns null when the banner is not written (no attached title).
function bannerFrom(writes, rows) {
  const idx = writes.findIndex((w) => w === `\x1b[${rows - 1};1H`);
  if (idx === -1) return null;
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
  test("shows the [APP] tag, the line/range segments in the footer and the attached segment in the banner row", () => {
    const content = "line1\nline2\nline3\nline4";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 2 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        selection: { start: 1, end: 2 },
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const bannerPlain = stripAnsi(banner);
    assert(plain.includes("[APP]"), "the [APP] mode tag is shown");
    assert(plain.includes("main"), "the branch is shown");
    assert(plain.includes("line 3/4"), "the line segment is shown");
    assert(plain.includes("2–3 (2 lines)"), "the selection range segment is shown");
    assert(!plain.includes("attached:"), "the attached segment is out of the footer");
    assert(bannerPlain.includes("attached: My Session"), "the attached segment is shown in the banner row");
    const lineIdx = plain.indexOf("line 3/4");
    const rangeIdx = plain.indexOf("2–3 (2 lines)");
    assert(lineIdx !== -1 && rangeIdx !== -1, "all segments present");
    assert(rangeIdx > lineIdx, "the range segment follows the line segment");
  });

  test("the footer left segment is exactly '[APP] · branch · line N/M' without a selection", () => {
    const content = "line1\nline2";
    const writes = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP] · main · line 1/2"), `exact footer left segment: ${plain}`);
    assert(!plain.includes("attached:"), "no attached segment in the footer");
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: My Session"), `attached segment in the banner: ${bannerPlain}`);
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
      assert(bannerFrom(writes, 10) === null, `no banner row for ${JSON.stringify(attachedTitle)}`);
    }
  });

  test("not shown in the search-prompt left segment — the banner keeps it", () => {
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
    assert(!plain.includes("attached:"), "the attached segment is dropped from the footer while the prompt is active");
    assert(!plain.includes("[APP]"), "the mode tag is dropped while the prompt is active");
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: My Session"), "the attached segment stays in the banner row while the prompt is active");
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
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: Ew red title with a newline"), `sanitized title: ${bannerPlain}`);
    assert(!bannerPlain.includes("\x1b") && !bannerPlain.includes("\x07"), "escapes and control chars are stripped");
    // A title that sanitizes to nothing is omitted entirely.
    const writes2 = captureWrites(() => {
      renderWatchFrame(content, { scrollOffset: 0, cursor: 0 }, "fix: bug", null, "myrepo", "main", null, null, {
        mode: "app",
        attachedTitle: "\x1b[31m\n",
      });
    });
    assert(bannerFrom(writes2, 10) === null, "blank-after-sanitize title is omitted");
    const plain2 = stripAnsi(bottomBarFrom(writes2, 10));
    assert(!plain2.includes("attached:"), "blank-after-sanitize title is omitted from the footer");
  });
});

describe("renderUiFrame attachedTitle", () => {
  test("shows the [APP] tag, the line/range segments in the footer and the attached segment in the banner row", () => {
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
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is shown");
    const bannerPlain = stripAnsi(banner);
    assert(plain.includes("[APP]"), "the [APP] mode tag is shown");
    assert(plain.includes("main"), "the branch is shown");
    assert(plain.includes("line 3/4"), "the line segment is shown");
    assert(plain.includes("2–3 (2 lines)"), "the selection range segment is shown");
    assert(!plain.includes("attached:"), "the attached segment is out of the footer");
    assert(bannerPlain.includes("attached: My Session"), "the attached segment is shown in the banner row");
    const lineIdx = plain.indexOf("line 3/4");
    const rangeIdx = plain.indexOf("2–3 (2 lines)");
    assert(lineIdx !== -1 && rangeIdx !== -1, "all segments present");
    assert(rangeIdx > lineIdx, "the range segment follows the line segment");
  });

  test("the footer left segment is exactly '[APP] · branch · line N/M' without a selection", () => {
    const content = "line1\nline2";
    const state = { scrollOffset: 0, cursor: 0, lineCount: 2 };
    const writes = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "My Session",
      });
    });
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(plain.includes("[APP] · main · line 1/2"), `exact footer left segment: ${plain}`);
    assert(!plain.includes("attached:"), "no attached segment in the footer");
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: My Session"), `attached segment in the banner: ${bannerPlain}`);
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
      assert(bannerFrom(writes, 10) === null, `no banner row for ${JSON.stringify(attachedTitle)}`);
    }
  });

  test("not shown in the search-prompt left segment — the banner keeps it", () => {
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
    assert(!plain.includes("attached:"), "the attached segment is dropped from the footer while the prompt is active");
    assert(!plain.includes("[APP]"), "the mode tag is dropped while the prompt is active");
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: My Session"), "the attached segment stays in the banner row while the prompt is active");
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
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: Ew red title with a newline"), `sanitized title: ${bannerPlain}`);
    assert(!bannerPlain.includes("\x1b") && !bannerPlain.includes("\x07"), "escapes and control chars are stripped");
    const writes2 = captureWrites(() => {
      renderUiFrame(content, [], state, "fix: bug", null, "myrepo", "main", {
        mode: "app",
        attachedTitle: "\x1b[31m\n",
      });
    });
    assert(bannerFrom(writes2, 10) === null, "blank-after-sanitize title is omitted");
    const plain2 = stripAnsi(bottomBarFrom(writes2, 10));
    assert(!plain2.includes("attached:"), "blank-after-sanitize title is omitted from the footer");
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
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(!plain.includes("attached:"), "the attached segment is out of the footer");
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: ▶ My Session"), `active icon and title: ${bannerPlain}`);
    assert.strictEqual(
      banner.includes(`${DIM}attached: ${GREEN_DEEP}▶${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `green ▶ icon with dim title: ${banner}`,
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
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(!plain.includes("attached:"), "the attached segment is out of the footer");
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: ⏸ My Session"), `pending icon and title: ${bannerPlain}`);
    assert.strictEqual(
      banner.includes(`${DIM}attached: ${AMBER}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `amber ⏸ icon with dim title: ${banner}`,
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
    const plain = stripAnsi(bottomBarFrom(writes, 10));
    assert(!plain.includes("attached:"), "the attached segment is out of the footer");
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: ⏸ My Session"), `inactive icon and title: ${bannerPlain}`);
    assert.strictEqual(
      banner.includes(`${DIM}attached: ${DIM}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `dim ⏸ icon with dim title: ${banner}`,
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
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: My Session"), `title-only segment: ${bannerPlain}`);
    assert(!bannerPlain.includes("▶") && !bannerPlain.includes("⏸"), "no icon glyph in the plain text");
    assert(!banner.includes(GREEN_DEEP), "no green icon ANSI");
    assert(!banner.includes(AMBER), "no amber icon ANSI");
    assert.strictEqual(
      banner.includes(`${DIM}attached: My Session${ANSI_RESET}`),
      true,
      `title-only segment carries no icon ANSI: ${banner}`,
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
      const banner = bannerFrom(writes, 10);
      const bannerPlain = stripAnsi(banner);
      assert(bannerPlain.includes("attached: My Session"), `unknown status ${JSON.stringify(status)}: ${bannerPlain}`);
      assert(!bannerPlain.includes("▶") && !bannerPlain.includes("⏸"), `no icon for ${JSON.stringify(status)}`);
      assert(!banner.includes(GREEN_DEEP) && !banner.includes(AMBER), `no icon ANSI for ${JSON.stringify(status)}`);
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
      const banner = bannerFrom(writes, 10);
      const bannerPlain = stripAnsi(banner);
      if (status === "active") {
        assert(bannerPlain.includes("attached: ▶ My Session · 51%"), `icon + pct: ${bannerPlain}`);
        assert.strictEqual(
          banner.includes(`${DIM} My Session · 51%${ANSI_RESET}`),
          true,
          `pct tail stays dim: ${banner}`,
        );
      } else {
        assert(bannerPlain.includes("attached: My Session · 51%"), `pct tail: ${bannerPlain}`);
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
      const banner = bannerFrom(writes, 10);
      const bannerPlain = stripAnsi(banner);
      assert(bannerPlain.includes("attached: ▶ My Session"), `icon still rendered for ${JSON.stringify(pct)}: ${bannerPlain}`);
      assert(!bannerPlain.includes("%"), `no pct tail for ${JSON.stringify(pct)}: ${bannerPlain}`);
      assert(!banner.includes("%"), `no pct tail in the raw banner for ${JSON.stringify(pct)}`);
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
    assert(plain.includes("[APP] · main · line 1/2"), `legacy footer segment: ${plain}`);
    assert(!plain.includes("attached:"), "no attached segment in the footer");
    const bannerPlain = stripAnsi(bannerFrom(explicit, 10));
    assert(bannerPlain.includes("attached: My Session"), "the attached segment is in the banner");
    assert(!bannerPlain.includes("▶") && !bannerPlain.includes("⏸"), "no icon glyph");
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
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: ▶ My Session"), `active icon and title: ${bannerPlain}`);
    assert.strictEqual(
      banner.includes(`${DIM}attached: ${GREEN_DEEP}▶${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
      true,
      `green ▶ icon with dim title: ${banner}`,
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
      const banner = bannerFrom(writes, 10);
      const bannerPlain = stripAnsi(banner);
      assert(bannerPlain.includes("attached: ⏸ My Session"), `${status}: ${bannerPlain}`);
      assert.strictEqual(
        banner.includes(`${DIM}attached: ${iconEscape}⏸${ANSI_RESET}${BG_DEEP}${DIM} My Session${ANSI_RESET}${BG_DEEP}`),
        true,
        `${status} icon ANSI: ${banner}`,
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
    const banner = bannerFrom(writes, 10);
    const bannerPlain = stripAnsi(banner);
    assert(bannerPlain.includes("attached: ▶ My Session · 51%"), `icon + pct: ${bannerPlain}`);
    assert.strictEqual(
      banner.includes(`${DIM} My Session · 51%${ANSI_RESET}`),
      true,
      `pct tail stays dim: ${banner}`,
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
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("attached: ▶ My Session"), `icon still rendered: ${bannerPlain}`);
    assert(!bannerPlain.includes("%"), `no pct tail: ${bannerPlain}`);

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
