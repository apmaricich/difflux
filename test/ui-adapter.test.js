import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import { createUiAdapter } from "../src/ui.js";

// renderFrame instrument process.stdout.write — capturing the writes lets
// the tests assert on the banner row (written at rows - 1, directly above
// the footer) and on the bottom bar written at the last row. This mirrors
// the stdout-capture helpers in test/app-mode.test.js.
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

function bannerFrom(writes, rows) {
  const idx = writes.findIndex((w) => w === `\x1b[${rows - 1};1H`);
  if (idx === -1) return null;
  return writes[idx + 1];
}

const FIXED_NOW = 1_800_000_000_000;

const CONTENT = "● ./src/whatever.js (+1, -1)\nsome diff line one\nsome diff line two";

function baseFrame(overrides = {}) {
  return {
    content: CONTENT,
    scrollState: { scrollOffset: 0, hScrollOffset: 0, cursor: 0, sidebarOffset: 0 },
    commitMessage: "feat: test commit",
    summary: "+2 -1",
    folderName: "myrepo",
    branchName: "main",
    mode: "app",
    notice: null,
    searchArg: null,
    selection: null,
    attachedTitle: "Running session",
    attachedStatus: "pending",
    attachedContextPct: 25,
    attachedUpdatedAt: FIXED_NOW - 30_000,
    permissionRequests: [{ id: "req_1", action: "bash", resources: ["git status"] }],
    now: FIXED_NOW,
    ...overrides,
  };
}

function makeAdapter() {
  return createUiAdapter({
    currentDir: "/tmp/ui-adapter-test",
    relativeTarget: ".",
    contextLines: 0,
    hScrollStep: 1,
    treeIndent: 3,
    syntaxHighlight: true,
    highlight: "lineBG",
    typewriterCursor: false,
    wordWrap: false,
    sidebarWidth: 30,
    diffMode: "grouped",
  });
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

describe("createUiAdapter renderFrame — attached banner + permission requests", () => {
  test("renders the affordance, the attached segment and the timestamp on the banner row", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame());
    });
    // (iii) the real adapter path ran — the banner write is the write
    // immediately after the banner cursor-position write.
    const idx = writes.findIndex((w) => w === "\x1b[9;1H");
    assert(idx !== -1, "the banner row cursor position is written");
    const banner = bannerFrom(writes, 10);
    assert(banner !== null, "the banner row is written");
    const bannerPlain = stripAnsi(banner);
    // (i) affordance: "Permission request" + action + resources
    assert(bannerPlain.includes("Permission request"), `affordance text: ${bannerPlain}`);
    assert(bannerPlain.includes("bash"), `affordance action: ${bannerPlain}`);
    assert(bannerPlain.includes("git status"), `affordance resources: ${bannerPlain}`);
    // (ii) attached segment: title + pct (and the timestamp)
    assert(bannerPlain.includes("Running session"), `attached title: ${bannerPlain}`);
    assert(bannerPlain.includes("25%"), `attached pct: ${bannerPlain}`);
    assert(bannerPlain.includes("just now"), `timestamp: ${bannerPlain}`);
  });

  test("renders the ui frame through the sidebar path (divider present)", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame());
    });
    // The ui render path pads every middle row with the sidebar column plus a
    // 1-column divider; the watch frame never writes the divider.
    assert(writes.join("").includes("│"), "the sidebar column and divider are rendered");
  });

  test("a frame with attachedTitle but no requests renders the attached segment left-aligned with no affordance", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame({ permissionRequests: [] }));
    });
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("Running session"), `attached title: ${bannerPlain}`);
    assert(bannerPlain.includes("25%"), `attached pct: ${bannerPlain}`);
    assert(!bannerPlain.includes("Permission request"), `no affordance when no requests: ${bannerPlain}`);
    // The attached segment keeps the left part of the row (the timestamp is
    // pushed right), so the title precedes the timestamp.
    assert(bannerPlain.indexOf("Running session") < bannerPlain.indexOf("just now"), `attached segment is left-aligned: ${bannerPlain}`);
  });

  test("a frame with formRequests renders the questions affordance through the real ui adapter path", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame({
        permissionRequests: [],
        formRequests: [{ id: "frm_1", title: "Confirm deploy", fields: [] }],
      }));
    });
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("⏸ Questions"), `affordance prefix: ${bannerPlain}`);
    assert(bannerPlain.includes("Confirm deploy"), `form title: ${bannerPlain}`);
    assert(!bannerPlain.includes("Permission request"), `no permission affordance: ${bannerPlain}`);
    assert(bannerPlain.includes("Running session"), `attached segment kept right: ${bannerPlain}`);
  });

  test("a frame with both requests keeps the permission affordance (permission wins)", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame({
        formRequests: [{ id: "frm_1", title: "Confirm deploy", fields: [] }],
      }));
    });
    const bannerPlain = stripAnsi(bannerFrom(writes, 10));
    assert(bannerPlain.includes("Permission request"), `permission affordance wins: ${bannerPlain}`);
    assert(!bannerPlain.includes("Questions"), `no questions affordance: ${bannerPlain}`);
  });

  test("a frame with no attachedTitle writes no banner row", () => {
    const adapter = makeAdapter();
    const writes = captureWrites(() => {
      adapter.renderFrame(baseFrame({ attachedTitle: null }));
    });
    assert(bannerFrom(writes, 10) === null, "no banner row when nothing is attached");
    assert(!writes.join("").includes("Permission request"), "no affordance when nothing is attached");
  });
});
