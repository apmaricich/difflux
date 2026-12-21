import { describe, test } from "node:test";
import assert from "node:assert";
import { applyOpencodeKey, formatOpencodeDialog, createOpencodePicker } from "../src/opencode-dialog.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const VISIBLE = (line) => line.replace(ANSI_PATTERN, "");

function makeSessions() {
  return [
    { id: "ses_running", title: "Running session", updated: 3000, running: true },
    { id: "ses_attached", title: "Attached session", updated: 2000, running: false },
    { id: "ses_idle", title: "Idle session", updated: 1000, running: false },
  ];
}

describe("formatOpencodeDialog", () => {
  test("centers the box for an 80x24 terminal", () => {
    const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 1, cols: 80, rows: 24 });
    const width = Math.min(64, Math.max(24, 80 - 4));
    assert.strictEqual(dialog.width, width);
    assert.strictEqual(dialog.height, 3 + 5); // 2 borders + title + 3 session rows + blank + hint
    assert.strictEqual(dialog.lines, dialog.rawLines.length);
    assert.strictEqual(dialog.left, Math.floor((80 - width) / 2));
    assert.strictEqual(dialog.top, Math.floor((24 - dialog.height) / 2));
    assert.strictEqual(dialog.lines, dialog.height);
  });

  test("every rendered line fits the terminal width (80x24 and 30x10)", () => {
    for (const [cols, rows] of [[80, 24], [30, 10]]) {
      const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 2, cols, rows });
      for (const line of dialog.rawLines) {
        assert.ok(VISIBLE(line).length <= dialog.width, `line width ${VISIBLE(line).length} exceeds box width ${dialog.width}`);
        assert.ok(VISIBLE(line).length <= cols, `line width ${VISIBLE(line).length} exceeds terminal width ${cols}`);
      }
      assert.ok(dialog.left + dialog.width <= cols, "box stays on screen horizontally");
      assert.ok(dialog.top + dialog.height <= rows, "box stays on screen vertically");
    }
  });

  test("session rows render with ▶ for running and ● for attached; both -> ▶", () => {
    const sessions = [
      { id: "ses_running", title: "Running session", updated: 3000, running: true },
      { id: "ses_attached", title: "Attached session", updated: 2000, running: false },
      { id: "ses_both", title: "Both", updated: 1500, running: true },
      { id: "ses_plain", title: "Plain", updated: 1000, running: false },
    ];
    const dialog = formatOpencodeDialog({ sessions, sessionIndex: 0, attached: { id: "ses_attached", title: "Attached session" }, cols: 80, rows: 24 });
    const rows = dialog.rawLines.slice(2, 2 + 4);
    assert.ok(VISIBLE(rows[0]).includes("▶ Running session"), `running row: ${VISIBLE(rows[0])}`);
    assert.ok(VISIBLE(rows[1]).includes("● Attached session"), `attached row: ${VISIBLE(rows[1])}`);
    assert.ok(VISIBLE(rows[2]).includes("▶ Both"), `running+attached shows ▶ (running wins): ${VISIBLE(rows[2])}`);
    assert.ok(!VISIBLE(rows[3]).includes("▶") && !VISIBLE(rows[3]).includes("●"), `plain row has no marker: ${VISIBLE(rows[3])}`);
  });

  test("the sessionIndex row renders in reverse video", () => {
    const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 1, attached: { id: "ses_attached", title: "Attached session" }, cols: 80, rows: 24 });
    const cursorRow = dialog.rawLines[dialog.cursorRowIndex];
    assert.ok(cursorRow.includes("\x1b[7m"), "cursor row contains the reverse-video sequence");
    assert.ok(VISIBLE(cursorRow).includes("Attached session"), "cursor row is the selected session");
    const firstReverse = cursorRow.indexOf("\x1b[7m");
    const leftBorderIdx = cursorRow.indexOf("│");
    assert(leftBorderIdx !== -1 && firstReverse > leftBorderIdx, "the left border glyph is not reversed — reverse starts after it");
    const markerIdx = cursorRow.indexOf("●");
    assert(markerIdx !== -1 && firstReverse > markerIdx, "the marker prefix stays un-reversed");
    const titleIdx = cursorRow.indexOf("Attached session");
    const rightBorderIdx = cursorRow.lastIndexOf("│");
    const closeIdx = cursorRow.lastIndexOf("\x1b[0m", rightBorderIdx);
    assert(titleIdx > firstReverse, "the title sits inside the reversed span");
    assert(closeIdx > titleIdx, "a reset closes the reversed span after the title");
    const spanVisible = cursorRow.slice(firstReverse + "\x1b[7m".length, closeIdx).replace(/\x1b\[[0-9;]*m/g, "");
    assert(spanVisible.startsWith("Attached session"), "the reversed span starts at the title");
    assert(!spanVisible.includes("│"), "no border glyph is inside the reversed span");
    const otherRows = dialog.rawLines.filter((_, i) => i !== dialog.cursorRowIndex);
    for (const line of otherRows) {
      assert(!line.includes("\x1b[7m"), "non-cursor rows are not reversed");
    }
  });

  test("the reversed span covers the full padded content area", () => {
    const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 1, cols: 80, rows: 24 });
    const cursorRow = dialog.rawLines[dialog.cursorRowIndex];
    const firstReverse = cursorRow.indexOf("\x1b[7m");
    const rightBorderIdx = cursorRow.lastIndexOf("│");
    const titleIdx = cursorRow.indexOf("Attached session");
    const closeIdx = cursorRow.lastIndexOf("\x1b[0m", rightBorderIdx);
    assert(firstReverse !== -1, "cursor row contains the reverse-video sequence");
    assert(titleIdx > firstReverse, "the title sits inside the reversed span");
    assert(closeIdx !== -1 && closeIdx < rightBorderIdx, "the reversed span is closed before the right border glyph");
    const spanVisible = cursorRow.slice(firstReverse + "\x1b[7m".length, closeIdx).replace(/\x1b\[[0-9;]*m/g, "");
    assert(spanVisible.startsWith("Attached session"), "the reversed span starts at the title");
    assert(spanVisible.length > "Attached session".length, "the reversed span is wider than the title (padding included)");
    assert(spanVisible.endsWith(" "), "the reversed span extends through the end of the padded content area");
    assert(!spanVisible.includes("│"), "no border glyph sits inside the reversed span");
  });

  test("dim loading/empty rows reverse the padded text region, borders un-reversed", () => {
    for (const [opts, text] of [
      [{ sessions: [], loading: true, sessionIndex: 0, cols: 80, rows: 24 }, "Loading sessions…"],
      [{ sessions: [], sessionIndex: 0, cols: 80, rows: 24 }, "No sessions found"],
    ]) {
      const dialog = formatOpencodeDialog(opts);
      assert.strictEqual(dialog.cursorRowIndex, 2, "the dim row is the cursor row");
      const cursorRow = dialog.rawLines[dialog.cursorRowIndex];
      const firstReverse = cursorRow.indexOf("\x1b[7m");
      const leftBorderIdx = cursorRow.indexOf("│");
      const textIdx = cursorRow.indexOf(text);
      const rightBorderIdx = cursorRow.lastIndexOf("│");
      const closeIdx = cursorRow.lastIndexOf("\x1b[0m", rightBorderIdx);
      assert(firstReverse !== -1, "loading/empty cursor row is reversed");
      assert(firstReverse > leftBorderIdx, "reverse starts after the left border glyph");
      assert(textIdx > firstReverse, "the dim text is inside the reversed span");
      assert(closeIdx > textIdx && closeIdx < rightBorderIdx, "a reset closes the reversed span before the right border");
      const spanVisible = cursorRow.slice(firstReverse + "\x1b[7m".length, closeIdx).replace(/\x1b\[[0-9;]*m/g, "");
      assert(spanVisible.startsWith(text), "the reversed span starts at the dim text");
      assert(spanVisible.length > text.length, "the reversed span includes trailing padding");
      assert(spanVisible.endsWith(" "), "the reversed span extends to the end of the padded content area");
      assert(!spanVisible.includes("│"), "no border glyph sits inside the reversed span");
      const otherRows = dialog.rawLines.filter((_, i) => i !== dialog.cursorRowIndex);
      for (const line of otherRows) {
        assert(!line.includes("\x1b[7m"), "non-cursor rows are not reversed");
      }
    }
  });

  test("loading renders a dim loading row and never throws", () => {
    const dialog = formatOpencodeDialog({ sessions: [], sessionIndex: 0, loading: true, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).includes("Loading sessions…"), `loading row: ${VISIBLE(row)}`);
    assert(row.includes("\x1b[2m"), "loading row is dim");
  });

  test("empty sessions render a dim empty row", () => {
    const dialog = formatOpencodeDialog({ sessions: [], sessionIndex: 0, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).includes("No sessions found"), `empty row: ${VISIBLE(row)}`);
    assert(row.includes("\x1b[2m"), "empty row is dim");
  });

  test("error renders a red error row and the retry hint", () => {
    const dialog = formatOpencodeDialog({ sessions: [], sessionIndex: 0, error: "boom", cols: 80, rows: 24 });
    // Error row sits in the blank/error slot (index 2 — no session rows).
    const errorRow = dialog.rawLines[2];
    assert(VISIBLE(errorRow).includes("Error: boom"), `error row: ${VISIBLE(errorRow)}`);
    assert(errorRow.includes("\x1b[31m"), "error row is red");
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("Enter to retry"), `retry hint: ${VISIBLE(hintRow)}`);
    assert(VISIBLE(hintRow).includes("Esc to cancel"), `cancel hint: ${VISIBLE(hintRow)}`);
  });

  test("the ready hint renders the j/k select hint", () => {
    const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 0, cols: 80, rows: 24 });
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("j/k select"), `ready hint: ${VISIBLE(hintRow)}`);
    assert(VISIBLE(hintRow).includes("Enter to attach"), `ready hint: ${VISIBLE(hintRow)}`);
  });

  test("long session titles are truncated and sanitized", () => {
    const sessions = [{ id: "ses_long", title: "a".repeat(300), updated: 100, running: false }];
    const dialog = formatOpencodeDialog({ sessions, sessionIndex: 0, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).length <= dialog.width, `row fits the box width: ${VISIBLE(row).length}`);
    assert(VISIBLE(row).includes("…"), "long title is truncated with ellipsis");

    const dirty = formatOpencodeDialog({ sessions: [{ id: "ses_x", title: "hello\x1b[31mworld\x07", updated: 100, running: false }], sessionIndex: 0, cols: 80, rows: 24 });
    assert(!VISIBLE(dirty.rawLines.join("\n")).includes("\x1b[31m"), "message's red escapes are stripped");
  });

  test("never throws on missing or weird options", () => {
    const a = formatOpencodeDialog({});
    assert(a.rawLines.length >= 4, "borders + title + status row + hint render");
    const b = formatOpencodeDialog(null);
    assert(Array.isArray(b.rawLines), "null opts do not throw");
    const c = formatOpencodeDialog({ sessions: "not an array", sessionIndex: "x" });
    assert(c.rawLines.length >= 4, "weird input does not throw");
  });
});

describe("applyOpencodeKey", () => {
  const ready = () => ({ open: true, loading: false, sessions: makeSessions(), sessionIndex: 0, error: null, attached: null });

  test("closed: every key is ignored (factory opens on 'o')", () => {
    const result = applyOpencodeKey({ open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null }, "o");
    assert.deepStrictEqual(result, { open: false, action: "none" });
    const result2 = applyOpencodeKey(null, "o");
    assert.deepStrictEqual(result2, { open: false, action: "none" });
  });

  test("ready: Enter yields attach", () => {
    assert.strictEqual(applyOpencodeKey(ready(), "\r").action, "attach");
    assert.strictEqual(applyOpencodeKey(ready(), "\n").action, "attach");
  });

  test("ready: j/k clamp sessionIndex to the list", () => {
    const down = applyOpencodeKey(ready(), "j");
    assert.strictEqual(down.action, "move");
    assert.strictEqual(down.sessionIndex, 1);
    const downAtEnd = applyOpencodeKey({ ...ready(), sessionIndex: 2 }, "j");
    assert.strictEqual(downAtEnd.sessionIndex, 2, "j clamps at the last session");
    const upAtStart = applyOpencodeKey(ready(), "k");
    assert.strictEqual(upAtStart.sessionIndex, 0, "k clamps at the first session");
    const arrow = applyOpencodeKey({ ...ready(), sessionIndex: 0 }, "\x1b[B");
    assert.strictEqual(arrow.sessionIndex, 1, "down arrow moves down");
    const arrowUp = applyOpencodeKey({ ...ready(), sessionIndex: 1 }, "\x1b[A");
    assert.strictEqual(arrowUp.sessionIndex, 0, "up arrow moves up");
  });

  test("ready: Esc cancels and clears the state", () => {
    const result = applyOpencodeKey(ready(), "\x1b");
    assert.strictEqual(result.action, "cancel");
    assert.strictEqual(result.open, false);
    assert.deepStrictEqual(result.sessions, []);
  });

  test("error: Enter yields retry, Esc yields cancel, others ignored", () => {
    const errState = { open: true, loading: false, sessions: [], sessionIndex: 0, error: "boom", attached: null };
    assert.strictEqual(applyOpencodeKey(errState, "\r").action, "retry");
    assert.strictEqual(applyOpencodeKey(errState, "\x1b").action, "cancel");
    assert.strictEqual(applyOpencodeKey(errState, "j").action, "none");
    assert.strictEqual(applyOpencodeKey(errState, "x").action, "none");
  });

  test("loading: only Esc cancels; all other keys are inert", () => {
    const loading = { open: true, loading: true, sessions: [], sessionIndex: 0, error: null, attached: null };
    assert.strictEqual(applyOpencodeKey(loading, "\x1b").action, "cancel");
    assert.strictEqual(applyOpencodeKey(loading, "j").action, "none");
    assert.strictEqual(applyOpencodeKey(loading, "\r").action, "none");
    assert.strictEqual(applyOpencodeKey(loading, "o").action, "none");
  });

  test("ready: Enter with no sessions is inert", () => {
    const empty = { open: true, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };
    assert.strictEqual(applyOpencodeKey(empty, "\r").action, "none");
  });
});

describe("createOpencodePicker", () => {
  const DIR = "/tmp/difflux-picker-test";

  // A canned real-shape payload: top-level sessions with location.directory.
  const LIST_PAYLOAD = JSON.stringify({
    data: [
      { id: "ses_running", title: "Running session", projectID: "p1", time: { created: 1000, updated: 9000 }, location: { directory: DIR } },
      { id: "ses_idle", title: "Idle session", projectID: "p1", time: { created: 1000, updated: 1000 }, location: { directory: DIR } },
    ],
  });
  const ACTIVE_PAYLOAD = JSON.stringify({ data: { ses_running: { type: "running" } } });
  const okExec = async (args) => (args[2] === "/api/session/active" ? ACTIVE_PAYLOAD : LIST_PAYLOAD);

  // Let the fire-and-forget fetch settle (bounded poll).
  const settle = async (pred) => {
    for (let i = 0; i < 50; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  function makePicker({ execImpl, isEnabled = () => true, getAttached = () => null }) {
    const spy = { calls: [], renderCount: 0, attachCalls: [], notices: [] };
    const picker = createOpencodePicker({
      currentDir: DIR,
      render: () => { spy.renderCount++; },
      isEnabled,
      getAttached,
      setAttached: (s) => { spy.attachCalls.push(s); },
      showNotice: (m) => { spy.notices.push(m); },
      execImpl: async (args) => {
        spy.calls.push(args[2]);
        return execImpl(args);
      },
    });
    return { picker, spy };
  }

  test("Enter after a failure re-fetches", async () => {
    let listCalls = 0;
    const exec = async (args) => {
      if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
      listCalls++;
      if (listCalls === 1) throw new Error("opencode CLI exploded");
      return LIST_PAYLOAD;
    };
    const { picker } = makePicker({ execImpl: exec });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !!picker.state.error);
    assert.strictEqual(listCalls, 1, "first fetch failed");
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.loading, true, "retry flips to loading");
    assert.strictEqual(picker.state.error, null, "retry clears the error");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(listCalls, 2, "the second fetch happened");
    assert.strictEqual(picker.state.sessions.length, 2);
    assert.strictEqual(picker.state.error, null);
  });

  test("opens on 'o' when enabled; captures loading, sessions and running-first selection", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    assert.strictEqual(await picker.handleKey("o"), true);
    assert.strictEqual(picker.state.loading, true, "opens in loading state");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(picker.state.open, true);
    assert.strictEqual(picker.state.error, null);
    assert.strictEqual(picker.state.sessions.length, 2);
    assert.strictEqual(picker.state.sessions[picker.state.sessionIndex].id, "ses_running", "running session is preselected");
    assert(spy.renderCount > 0, "render spy was called");
  });

  test("'o' is ignored and the dialog stays closed when isEnabled() is false", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec, isEnabled: () => false });
    assert.strictEqual(await picker.handleKey("o"), false, "key is not owned");
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(picker.state.loading, false);
    assert.deepStrictEqual(spy.calls, [], "no fetch was fired");
  });

  test("Enter on a ready session attaches it and shows a notice", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.open, false, "dialog closes on attach");
    assert.strictEqual(spy.attachCalls.length, 1, "setAttached called once");
    assert.deepStrictEqual(spy.attachCalls[0], { id: "ses_running", title: "Running session" });
    assert(spy.notices.includes("Attached to Running session"), `notice: ${spy.notices}`);
  });

  test("Esc closes the dialog without attaching", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(spy.attachCalls.length, 0, "setAttached is never called");
    assert.strictEqual(spy.notices.length, 0, "no attach notice");
  });

  test("a failing CLI sets a clean error state; overlayRender never throws", async () => {
    const failingExec = async () => { throw new Error("opencode CLI exploded"); };
    const { picker, spy } = makePicker({ execImpl: failingExec });
    assert.strictEqual(await picker.handleKey("o"), true);
    await settle(() => !picker.state.loading && !!picker.state.error);
    assert.strictEqual(picker.state.open, true, "dialog stays open in the error state");
    assert.strictEqual(picker.state.loading, false);
    assert(picker.state.error && picker.state.error.includes("opencode CLI exploded"), `clean error: ${picker.state.error}`);
    assert.deepStrictEqual(picker.state.sessions, []);
    const orig = process.stdout.write;
    process.stdout.write = () => true;
    try {
      assert.doesNotThrow(() => picker.overlayRender());
    } finally {
      process.stdout.write = orig;
    }
    assert.strictEqual(spy.attachCalls.length, 0, "no attach on failure");
  });

});

describe("hide/show cursor (overlayRender)", () => {
  const DIR = "/tmp/difflux-picker-test";
  const LIST_PAYLOAD = JSON.stringify({
    data: [
      { id: "ses_running", title: "Running session", projectID: "p1", time: { created: 1000, updated: 9000 }, location: { directory: DIR } },
    ],
  });
  const ACTIVE_PAYLOAD = JSON.stringify({ data: { ses_running: { type: "running" } } });
  const okExec = async (args) => (args[2] === "/api/session/active" ? ACTIVE_PAYLOAD : LIST_PAYLOAD);

  const settle = async (pred) => {
    for (let i = 0; i < 50; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  test("opens: hides the real cursor and writes no cursor-position write; Esc: restores it", async () => {
    const writes = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
    const picker = createOpencodePicker({
      currentDir: DIR,
      render: () => {},
      isEnabled: () => true,
      getAttached: () => null,
      setAttached: () => {},
      showNotice: () => {},
      execImpl: okExec,
    });
    const hideCount = () => writes.join("").split("\x1b[?25l").length - 1;
    const showCount = () => writes.join("").split("\x1b[?25h").length - 1;
    try {
      // Open, let the fetch settle, then overlay-render the dialog.
      await picker.handleKey("o");
      await settle(() => picker.state.open && !picker.state.loading && !picker.state.error);
      picker.overlayRender();
      const combined = writes.join("");
      assert(combined.includes("\x1b[?25l"), "the hide-cursor sequence is written");
      const bottomBorderIdx = combined.indexOf("╰");
      assert(bottomBorderIdx !== -1, "the box is drawn");
      assert(!/\x1b\[\d+;\d+H/.test(combined.slice(bottomBorderIdx)), "no absolute cursor-position write follows the last line");
      // Repeated renders while open write nothing extra.
      const hide = hideCount();
      picker.overlayRender();
      assert.strictEqual(hideCount(), hide, "repeated renders do not re-hide the cursor");
      // Esc closes the dialog — the real cursor is restored, exactly once.
      await picker.handleKey("\x1b");
      assert.strictEqual(picker.state.open, false, "dialog is closed");
      picker.overlayRender();
      assert(showCount() >= 1, "the show-cursor sequence is written after Esc");
      const shown = showCount();
      picker.overlayRender();
      assert.strictEqual(showCount(), shown, "repeated renders do not re-show the cursor");
    } finally {
      process.stdout.write = orig;
    }
  });
});
