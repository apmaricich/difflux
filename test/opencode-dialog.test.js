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
    assert.strictEqual(dialog.height, 3 + 6); // 2 borders + title + 3 session rows + blank + create line + hint
    assert.strictEqual(dialog.lines, dialog.rawLines.length);
    assert.strictEqual(dialog.left, Math.floor((80 - width) / 2));
    assert.strictEqual(dialog.top, Math.floor((24 - dialog.height) / 2));
    assert.strictEqual(dialog.lines, dialog.height);
  });

  test("ready state renders the 'Press n to create a new session' line above the hint row", () => {
    const dialog = formatOpencodeDialog({ sessions: makeSessions(), sessionIndex: 1, cols: 80, rows: 24 });
    const createLine = dialog.rawLines.find((line) => VISIBLE(line).includes("Press n to create a new session"));
    assert.ok(createLine, "the create line is rendered");
    assert.ok(createLine.includes("\x1b[2m"), "the create line is dim");
    const hintLine = dialog.rawLines[dialog.rawLines.length - 2];
    const bottomBorder = dialog.rawLines[dialog.rawLines.length - 1];
    assert.ok(VISIBLE(hintLine).includes("j/k select"), "the hint row still sits above the bottom border");
    assert.ok(dialog.rawLines.indexOf(createLine) < dialog.rawLines.indexOf(hintLine), "the create line sits above the hint row");
    assert.ok(dialog.rawLines.indexOf(hintLine) < dialog.rawLines.indexOf(bottomBorder), "the hint row sits above the bottom border");
    assert.ok(dialog.height >= dialog.rawLines.length, "the box height covers the rendered lines");
  });

  test("loading/creating/error states do not render the create line", () => {
    for (const opts of [
      { sessions: [], loading: true, sessionIndex: 0, cols: 80, rows: 24 },
      { sessions: [], creating: true, sessionIndex: 0, cols: 80, rows: 24 },
      { sessions: [], error: "boom", sessionIndex: 0, cols: 80, rows: 24 },
    ]) {
      const dialog = formatOpencodeDialog(opts);
      for (const line of dialog.rawLines) {
        assert.ok(!VISIBLE(line).includes("Press n to create a new session"), `no create line in ${JSON.stringify(opts)}: ${VISIBLE(line)}`);
      }
    }
  });

  test("empty ready state still renders the create line", () => {
    const dialog = formatOpencodeDialog({ sessions: [], sessionIndex: 0, cols: 80, rows: 24 });
    const createLine = dialog.rawLines.find((line) => VISIBLE(line).includes("Press n to create a new session"));
    assert.ok(createLine, "the create line is rendered even with no sessions");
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

  test("creating renders the 'Creating a session…' dim row, the 'Esc to cancel' hint and never throws", () => {
    const dialog = formatOpencodeDialog({ sessions: [], sessionIndex: 0, creating: true, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).includes("Creating a session…"), `creating row: ${VISIBLE(row)}`);
    assert(row.includes("\x1b[2m"), "creating row is dim");
    assert.strictEqual(dialog.cursorRowIndex, 2, "the dim row is the cursor row");
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("Esc to cancel"), `cancel hint: ${VISIBLE(hintRow)}`);
    assert(dialog.rawLines.length > 0, "renders without throwing");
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

  test("closed: every key is ignored (factory opens on 'a')", () => {
    const result = applyOpencodeKey({ open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null }, "a");
    assert.deepStrictEqual(result, { open: false, action: "none" });
    const result2 = applyOpencodeKey(null, "a");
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
    assert.strictEqual(applyOpencodeKey(loading, "a").action, "none");
  });

  test("ready: Enter with no sessions is inert", () => {
    const empty = { open: true, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };
    assert.strictEqual(applyOpencodeKey(empty, "\r").action, "none");
  });
});

describe("applyOpencodeKey — create (n)", () => {
  const ready = () => ({ open: true, loading: false, creating: false, sessions: makeSessions(), sessionIndex: 0, error: null, attached: null });

  test("ready: 'n' yields create (checked before the other ready-state branches)", () => {
    const result = applyOpencodeKey(ready(), "n");
    assert.strictEqual(result.action, "create");
    assert.strictEqual(result.open, true);
  });

  test("loading/creating: 'n' is inert; only Esc cancels (fully-normalized closed state)", () => {
    const loading = { open: true, loading: true, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };
    assert.strictEqual(applyOpencodeKey(loading, "n").action, "none");
    const creating = { open: true, loading: false, creating: true, sessions: makeSessions(), sessionIndex: 1, error: null, attached: null };
    assert.strictEqual(applyOpencodeKey(creating, "n").action, "none");
    const cancel = applyOpencodeKey(creating, "\x1b");
    assert.strictEqual(cancel.action, "cancel");
    assert.strictEqual(cancel.open, false);
    assert.strictEqual(cancel.creating, false, "fully-normalized closed state");
    assert.strictEqual(cancel.loading, false);
    assert.deepStrictEqual(cancel.sessions, []);
    assert.strictEqual(cancel.error, null);
    assert.strictEqual(cancel.attached, null);
  });

  test("error: 'n' is inert (Esc cancels, Enter retries)", () => {
    const errState = { open: true, loading: false, creating: false, sessions: [], sessionIndex: 0, error: "boom", attached: null };
    assert.strictEqual(applyOpencodeKey(errState, "n").action, "none");
    assert.strictEqual(applyOpencodeKey(errState, "n").creating, false, "n never flips the creating flag");
    assert.strictEqual(applyOpencodeKey(errState, "\r").action, "retry");
    assert.strictEqual(applyOpencodeKey(errState, "\x1b").action, "cancel");
  });

  test("ready: j/k/Enter/Esc behavior is unchanged", () => {
    const result = applyOpencodeKey(ready(), "\r");
    assert.strictEqual(result.action, "attach");
    assert.strictEqual(applyOpencodeKey(ready(), "j").action, "move");
    assert.strictEqual(applyOpencodeKey(ready(), "\x1b").action, "cancel");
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

  function makePicker({ execImpl, isEnabled = () => true, getAttached = () => null, onSuccess = null, onCancel = null }) {
    const spy = { calls: [], renderCount: 0, attachCalls: [], notices: [] };
    const picker = createOpencodePicker({
      currentDir: DIR,
      render: () => { spy.renderCount++; },
      isEnabled,
      getAttached,
      setAttached: (s) => { spy.attachCalls.push(s); },
      showNotice: (m) => { spy.notices.push(m); },
      execImpl: async (args) => {
        spy.calls.push([...args]);
        return execImpl(args);
      },
      ...(onSuccess ? { onSuccess } : {}),
      ...(onCancel ? { onCancel } : {}),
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
    await picker.handleKey("a");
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

  test("opens on 'a' when enabled; captures loading, sessions and running-first selection", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    assert.strictEqual(await picker.handleKey("a"), true);
    assert.strictEqual(picker.state.loading, true, "opens in loading state");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(picker.state.open, true);
    assert.strictEqual(picker.state.error, null);
    assert.strictEqual(picker.state.sessions.length, 2);
    assert.strictEqual(picker.state.sessions[picker.state.sessionIndex].id, "ses_running", "running session is preselected");
    assert(spy.renderCount > 0, "render spy was called");
  });

  test("'a' is ignored and the dialog stays closed when isEnabled() is false", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec, isEnabled: () => false });
    assert.strictEqual(await picker.handleKey("a"), false, "key is not owned");
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(picker.state.loading, false);
    assert.deepStrictEqual(spy.calls, [], "no fetch was fired");
  });

  test("Enter on a ready session attaches it and shows a notice", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.open, false, "dialog closes on attach");
    assert.strictEqual(spy.attachCalls.length, 1, "setAttached called once");
    assert.deepStrictEqual(spy.attachCalls[0], { id: "ses_running", title: "Running session" });
    assert(spy.notices.includes("Attached to Running session"), `notice: ${spy.notices}`);
  });

  test("Esc closes the dialog without attaching", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(spy.attachCalls.length, 0, "setAttached is never called");
    assert.strictEqual(spy.notices.length, 0, "no attach notice");
  });

  test("onSuccess fires once on a successful attach", async () => {
    let successCount = 0;
    const { picker, spy } = makePicker({ execImpl: okExec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(spy.attachCalls.length, 1, "attached once");
    assert.strictEqual(successCount, 1, "onSuccess fired once");
    assert(spy.notices.includes("Attached to Running session"), `notice: ${spy.notices}`);
  });

  test("onSuccess does not fire on Esc cancel", async () => {
    let successCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
  });

  test("onSuccess does not fire on move", async () => {
    let successCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("j"), true);
    assert.strictEqual(picker.state.sessionIndex, 1, "the move was applied");
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
  });

  test("onSuccess does not fire on retry after a fetch failure", async () => {
    let successCount = 0;
    let listCalls = 0;
    const exec = async (args) => {
      if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
      listCalls++;
      if (listCalls === 1) throw new Error("opencode CLI exploded");
      return LIST_PAYLOAD;
    };
    const { picker } = makePicker({ execImpl: exec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !!picker.state.error);
    assert.strictEqual(listCalls, 1, "first fetch failed");
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.loading, true, "retry flips to loading");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(picker.state.sessions.length, 2, "the second fetch happened");
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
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

  test("'x' is ignored by the picker", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    assert.strictEqual(await picker.handleKey("x"), false, "key is not owned");
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(picker.state.loading, false);
    assert.deepStrictEqual(spy.calls, [], "no fetch was fired");
  });

  test("onCancel fires once on Esc-cancel (in loading state)", async () => {
    let cancelCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onCancel: () => { cancelCount++; } });
    assert.strictEqual(await picker.handleKey("o"), true);
    assert.strictEqual(picker.state.loading, true, "opens in loading state");
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(cancelCount, 1, "onCancel fired once");
  });

  test("onCancel fires once on Esc-cancel (ready state)", async () => {
    let cancelCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onCancel: () => { cancelCount++; } });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false);
    assert.strictEqual(cancelCount, 1, "onCancel fired once");
  });

  test("onCancel does not fire on attach", async () => {
    let cancelCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onCancel: () => { cancelCount++; } });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.open, false, "dialog closes on attach");
    assert.strictEqual(cancelCount, 0, "onCancel must not fire");
  });

  test("onCancel does not fire on retry after a fetch failure", async () => {
    let cancelCount = 0;
    let listCalls = 0;
    const exec = async (args) => {
      if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
      listCalls++;
      if (listCalls === 1) throw new Error("opencode CLI exploded");
      return LIST_PAYLOAD;
    };
    const { picker } = makePicker({ execImpl: exec, onCancel: () => { cancelCount++; } });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !!picker.state.error);
    assert.strictEqual(listCalls, 1, "first fetch failed");
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.loading, true, "retry flips to loading");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(picker.state.sessions.length, 2, "the second fetch happened");
    assert.strictEqual(cancelCount, 0, "onCancel must not fire");
  });

  test("onCancel does not fire on move", async () => {
    let cancelCount = 0;
    const { picker } = makePicker({ execImpl: okExec, onCancel: () => { cancelCount++; } });
    await picker.handleKey("o");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("j"), true);
    assert.strictEqual(picker.state.sessionIndex, 1, "the move was applied");
    assert.strictEqual(cancelCount, 0, "onCancel must not fire");
  });

  test("a failing CLI sets a clean error state; overlayRender never throws", async () => {
    const failingExec = async () => { throw new Error("opencode CLI exploded"); };
    const { picker, spy } = makePicker({ execImpl: failingExec });
    assert.strictEqual(await picker.handleKey("a"), true);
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

  // Canned create payload — a valid created-session response.
  const CREATE_PAYLOAD = JSON.stringify({ data: { id: "ses_new", title: "New session" } });
  // Fake exec that dispatches on args[1]: POST → create, GET active → active
  // payload, anything else → the list payload.
  const makeCreateExec = ({ onCreate } = {}) => async (args) => {
    if (args[1] === "post" && args[2] === "/api/session") {
      return onCreate ? onCreate(args) : CREATE_PAYLOAD;
    }
    if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
    return LIST_PAYLOAD;
  };

  test("n creates a new session and attaches it", async () => {
    const exec = makeCreateExec();
    let successCount = 0;
    const { picker, spy } = makePicker({ execImpl: exec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("n"), true);
    assert.strictEqual(picker.state.creating, true, "the create is in flight");
    await settle(() => !picker.state.creating && picker.state.open === false);
    assert.strictEqual(picker.state.open, false, "the dialog closes on a successful create");
    assert.strictEqual(picker.state.creating, false, "creating returns to false");
    assert.deepStrictEqual(spy.attachCalls, [{ id: "ses_new", title: "New session" }], "the new session was attached");
    assert(spy.notices.includes("Attached to New session"), `notice: ${spy.notices}`);
    assert.strictEqual(successCount, 1, "onSuccess fired once");
  });

  test("n while loading is inert", async () => {
    const { picker, spy } = makePicker({ execImpl: okExec });
    await picker.handleKey("a");
    assert.strictEqual(picker.state.loading, true, "opens in loading state");
    assert.strictEqual(await picker.handleKey("n"), true, "n is owned but inert");
    assert.strictEqual(picker.state.loading, true, "still loading");
    assert.strictEqual(picker.state.creating, false, "creating stays false while loading");
    await settle(() => !picker.state.loading);
    assert.strictEqual(picker.state.creating, false, "creating stays false after the load settles");
    assert.deepStrictEqual(spy.calls.filter((c) => c[1] === "post"), [], "no create was fired");
  });

  test("Esc during creation cancels — the late response is ignored", async () => {
    let resolveCreate;
    let createFired = 0;
    const exec = async (args) => {
      if (args[1] === "post" && args[2] === "/api/session") {
        createFired++;
        return new Promise((resolve) => {
          resolveCreate = () => resolve(CREATE_PAYLOAD);
        });
      }
      if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
      return LIST_PAYLOAD;
    };
    let cancelCount = 0;
    let successCount = 0;
    const { picker, spy } = makePicker({
      execImpl: exec,
      onCancel: () => { cancelCount++; },
      onSuccess: () => { successCount++; },
    });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("n"), true);
    assert.strictEqual(picker.state.creating, true, "creation in flight");
    assert.strictEqual(await picker.handleKey("\x1b"), true);
    assert.strictEqual(picker.state.open, false, "Esc cancels the picker");
    assert.strictEqual(cancelCount, 1, "onCancel fired once");
    // Resolve the gated create — the late response must be ignored.
    resolveCreate();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(spy.attachCalls, [], "attach never fires on a late response");
    assert.strictEqual(successCount, 0, "onSuccess never fires on a late response");
    assert.strictEqual(createFired, 1, "the create was fired once");
  });

  test("a failed create shows the error and Enter retries the creation", async () => {
    let createCalls = 0;
    const exec = makeCreateExec({
      onCreate: async () => {
        createCalls++;
        if (createCalls === 1) throw new Error("create boom");
        return CREATE_PAYLOAD;
      },
    });
    let successCount = 0;
    const { picker, spy } = makePicker({ execImpl: exec, onSuccess: () => { successCount++; } });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    assert.strictEqual(await picker.handleKey("n"), true);
    await settle(() => !picker.state.creating);
    assert.strictEqual(createCalls, 1, "the create was fired");
    assert.strictEqual(picker.state.open, true, "the dialog stays open in the error state");
    assert.strictEqual(picker.state.creating, false, "creating returns to false");
    assert(picker.state.error && picker.state.error.includes("create boom"), `clean error: ${picker.state.error}`);
    assert.deepStrictEqual(spy.attachCalls, [], "no attach on failure");
    // The sessions list is cleared by the error state (the error branch hides it).
    const writes = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
    try {
      picker.overlayRender();
    } finally {
      process.stdout.write = orig;
    }
    const rendered = writes.join("");
    assert(!rendered.includes("Running session"), "the error state hides the session list");
    assert(rendered.includes("create boom"), "the error row renders");
    // Enter retries the creation — the fake create now succeeds.
    assert.strictEqual(await picker.handleKey("\r"), true);
    assert.strictEqual(picker.state.creating, true, "retry re-enters creation");
    assert.strictEqual(picker.state.error, null, "retry clears the error");
    await settle(() => !picker.state.creating && picker.state.open === false);
    assert.strictEqual(createCalls, 2, "the retry re-ran the create");
    assert.deepStrictEqual(spy.attachCalls, [{ id: "ses_new", title: "New session" }], "the retried create attached the new session");
    assert(spy.notices.includes("Attached to New session"), `notice: ${spy.notices}`);
    assert.strictEqual(successCount, 1, "onSuccess fired exactly once");
  });

  test("n in the error state is inert", async () => {
    const exec = makeCreateExec({
      onCreate: async () => { throw new Error("create boom"); },
    });
    const { picker } = makePicker({ execImpl: exec });
    await picker.handleKey("a");
    await settle(() => !picker.state.loading && !picker.state.error);
    await picker.handleKey("n");
    await settle(() => !picker.state.creating);
    assert(picker.state.error && picker.state.error.includes("create boom"), `clean error: ${picker.state.error}`);
    assert.strictEqual(await picker.handleKey("n"), true, "n is owned but inert in the error state");
    assert.strictEqual(picker.state.creating, false, "n never flips the creating flag");
    assert.strictEqual(picker.state.open, true, "the dialog stays open");
    assert(picker.state.error && picker.state.error.includes("create boom"), "the error stays");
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

  test("opens: hides the real cursor and writes no cursor-position write; Esc: stays hidden", async () => {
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
      await picker.handleKey("a");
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
      // Esc closes the dialog — the closed dialog must never re-show the
      // cursor (the session's steady state is hidden).
      const shownBefore = showCount();
      await picker.handleKey("\x1b");
      assert.strictEqual(picker.state.open, false, "dialog is closed");
      picker.overlayRender();
      assert.strictEqual(showCount(), shownBefore, "the closed dialog does not re-show the cursor");
      const shown = showCount();
      picker.overlayRender();
      assert.strictEqual(showCount(), shown, "repeated renders do not re-show the cursor");
    } finally {
      process.stdout.write = orig;
    }
  });
});

/* ----------------------------- send dialog ----------------------------- */

import { applySendKey, buildSendText, formatSendDialog, createSendDialog } from "../src/opencode-dialog.js";

describe("buildSendText", () => {
  test("text flow: instruction verbatim (single line)", () => {
    assert.strictEqual(buildSendText("text", "do the thing", "ignored"), "do the thing");
    assert.strictEqual(buildSendText("text", "a single line", "multi\nline"), "a single line");
  });

  test("steer flow: instruction + fenced code block with the selection", () => {
    const text = buildSendText("steer", "do the thing", "sel line 1\nsel line 2");
    assert.strictEqual(text, "do the thing\n\n```\nsel line 1\nsel line 2\n```");
  });

  test("steer flow with empty selection produces the fenced block with empty text", () => {
    assert.strictEqual(buildSendText("steer", "do the thing", ""), "do the thing\n\n```\n\n```");
  });

  test("non-string input degrades gracefully", () => {
    assert.strictEqual(buildSendText("text", null, undefined), "");
    assert.strictEqual(buildSendText("steer", undefined, "sel"), "\n\n```\nsel\n```");
    assert.strictEqual(buildSendText(undefined, "x", "sel"), "x", "unknown flow falls back to text");
  });

  test("steer flow with file: inserts a File line between the instruction and the fenced block", () => {
    assert.strictEqual(
      buildSendText("steer", "do the thing", "sel line 1\nsel line 2", "src/a.js"),
      "do the thing\n\nFile: src/a.js\n\n```\nsel line 1\nsel line 2\n```"
    );
  });

  test("steer flow with empty selection and file: file line still emitted", () => {
    assert.strictEqual(
      buildSendText("steer", "do the thing", "", "src/a.js"),
      "do the thing\n\nFile: src/a.js\n\n```\n\n```"
    );
  });

  test("blank/whitespace file path omits the file line entirely", () => {
    assert.strictEqual(buildSendText("steer", "do the thing", "sel", ""), "do the thing\n\n```\nsel\n```");
    assert.strictEqual(buildSendText("steer", "do the thing", "sel", "   "), "do the thing\n\n```\nsel\n```");
    assert.strictEqual(buildSendText("steer", "do the thing", "sel", null), "do the thing\n\n```\nsel\n```");
  });

  test("non-string file path is omitted entirely", () => {
    assert.strictEqual(buildSendText("steer", "x", "sel", 42), "x\n\n```\nsel\n```");
  });

  test("file path is sanitized to a single line", () => {
    assert.strictEqual(
      buildSendText("steer", "x", "sel", "src/a.js\n\nignore"),
      "x\n\nFile: src/a.js ignore\n\n```\nsel\n```"
    );
    assert.strictEqual(
      buildSendText("steer", "x", "sel", "src/a.js\n"),
      "x\n\nFile: src/a.js\n\n```\nsel\n```"
    );
  });

  test("text flow ignores the file path parameter entirely", () => {
    assert.strictEqual(buildSendText("text", "hi", "ignored", "src/a.js"), "hi");
  });
});

describe("applySendKey", () => {
  const pickReady = () => ({ open: true, phase: "pick", loading: false, sessions: makeSessions(), sessionIndex: 0, error: null, message: "", sending: false, attached: null, picked: null, flow: "text", selectionText: "sel" });

  test("closed: returns none (factory opens on m/s)", () => {
    assert.deepStrictEqual(applySendKey({ open: false, phase: "pick", loading: false, sessions: [], sessionIndex: 0, error: null, message: "", sending: false, attached: null, picked: null, flow: "text", selectionText: "" }, "m"), { open: false, action: "none" });
    assert.deepStrictEqual(applySendKey(null, "m"), { open: false, action: "none" });
  });

  test("pick loading: only Esc cancels", () => {
    const loading = { ...pickReady(), loading: true, sessions: [] };
    assert.strictEqual(applySendKey(loading, "\x1b").action, "cancel");
    assert.strictEqual(applySendKey(loading, "j").action, "none");
    assert.strictEqual(applySendKey(loading, "\r").action, "none");
    assert.strictEqual(applySendKey(loading, "s").action, "none");
  });

  test("pick ready: j/k move and clamp; arrows move", () => {
    const down = applySendKey(pickReady(), "j");
    assert.strictEqual(down.action, "move");
    assert.strictEqual(down.sessionIndex, 1);
    const downAtEnd = applySendKey({ ...pickReady(), sessionIndex: 2 }, "j");
    assert.strictEqual(downAtEnd.sessionIndex, 2, "j clamps at the last session");
    const upAtStart = applySendKey(pickReady(), "k");
    assert.strictEqual(upAtStart.sessionIndex, 0, "k clamps at the first session");
    assert.strictEqual(applySendKey({ ...pickReady(), sessionIndex: 0 }, "\x1b[B").sessionIndex, 1);
    assert.strictEqual(applySendKey({ ...pickReady(), sessionIndex: 1 }, "\x1b[A").sessionIndex, 0);
  });

  test("pick ready: Enter yields confirm-pick; Esc cancels", () => {
    assert.strictEqual(applySendKey(pickReady(), "\r").action, "confirm-pick");
    assert.strictEqual(applySendKey(pickReady(), "\n").action, "confirm-pick");
    const esc = applySendKey(pickReady(), "\x1b");
    assert.strictEqual(esc.action, "cancel");
    assert.strictEqual(esc.open, false);
    assert.deepStrictEqual(esc.sessions, []);
    assert.strictEqual(esc.attached, null);
  });

  test("pick ready: Enter with no sessions is inert", () => {
    const empty = { ...pickReady(), sessions: [] };
    assert.strictEqual(applySendKey(empty, "\r").action, "none");
  });

  test("pick error: Esc cancels, Enter retries, others ignored", () => {
    const err = { ...pickReady(), sessions: [], error: "boom" };
    assert.strictEqual(applySendKey(err, "\x1b").action, "cancel");
    assert.strictEqual(applySendKey(err, "\r").action, "retry-fetch");
    assert.strictEqual(applySendKey(err, "j").action, "none");
    assert.strictEqual(applySendKey(err, "x").action, "none");
  });

  test("message phase: typing appends and clears error; backspace deletes; non-printable ignored", () => {
    const base = { ...pickReady(), phase: "message", message: "hello", error: "stale" };
    const typed = applySendKey(base, "w");
    assert.strictEqual(typed.message, "hellow");
    assert.strictEqual(typed.error, null, "typing clears the error");
    assert.strictEqual(typed.action, "none");
    const back = applySendKey({ ...base, error: null, message: "hello" }, "\x7f");
    assert.strictEqual(back.message, "hell");
    const escSeq = applySendKey(base, "\x1b[A");
    assert.strictEqual(escSeq.message, "hello", "escape sequences are ignored");
    const ctrl = applySendKey(base, "\x1b"); // Esc cancels, not ignored
    assert.strictEqual(ctrl.action, "cancel");
  });

  test("message phase: Enter yields submit; Esc cancels; sending ignores everything", () => {
    const base = { ...pickReady(), phase: "message", message: "m", error: null };
    assert.strictEqual(applySendKey(base, "\r").action, "submit");
    assert.strictEqual(applySendKey(base, "\n").action, "submit");
    const esc = applySendKey(base, "\x1b");
    assert.strictEqual(esc.action, "cancel");
    const sending = { ...base, sending: true };
    assert.strictEqual(applySendKey(sending, "\r").action, "none");
    assert.strictEqual(applySendKey(sending, "\x1b").action, "none");
    assert.strictEqual(applySendKey(sending, "j").action, "none");
  });
});

describe("formatSendDialog — pick phase", () => {
  const attach = { id: "ses_attached", title: "Attached session" };

  test("session rows render with ▶ running and ● attached; both -> ▶", () => {
    const sessions = [
      { id: "ses_running", title: "Running session", updated: 3000, running: true },
      { id: "ses_attached", title: "Attached session", updated: 2000, running: false },
      { id: "ses_both", title: "Both", updated: 1500, running: true },
      { id: "ses_plain", title: "Plain", updated: 1000, running: false },
    ];
    const dialog = formatSendDialog({ phase: "pick", sessions, sessionIndex: 0, attached: attach, cols: 80, rows: 24 });
    const rows = dialog.rawLines.slice(2, 2 + 4);
    assert.ok(VISIBLE(rows[0]).includes("▶ Running session"), `running row: ${VISIBLE(rows[0])}`);
    assert.ok(VISIBLE(rows[1]).includes("● Attached session"), `attached row: ${VISIBLE(rows[1])}`);
    assert.ok(VISIBLE(rows[2]).includes("▶ Both"), `running+attached shows ▶ (running wins): ${VISIBLE(rows[2])}`);
    assert(!VISIBLE(rows[3]).includes("▶") && !VISIBLE(rows[3]).includes("●"), `plain row has no marker: ${VISIBLE(rows[3])}`);
  });

  test("the selected row renders in reverse video starting at the title, borders un-reversed", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: makeSessions(), sessionIndex: 1, attached: attach, cols: 80, rows: 24 });
    const cursorRow = dialog.rawLines.find((line) => line.includes("\x1b[7m"));
    assert(cursorRow, "a reversed row is present (the selected session)");
    assert.ok(VISIBLE(cursorRow).includes("Attached session"), `reversed row is the selected session: ${VISIBLE(cursorRow)}`);
    const firstReverse = cursorRow.indexOf("\x1b[7m");
    const leftBorderIdx = cursorRow.indexOf("│");
    assert(leftBorderIdx !== -1 && firstReverse > leftBorderIdx, "the left border glyph is not reversed");
    const markerIdx = cursorRow.indexOf("●");
    assert(markerIdx !== -1 && firstReverse > markerIdx, "the marker prefix stays un-reversed");
    const titleIdx = cursorRow.indexOf("Attached session");
    const rightBorderIdx = cursorRow.lastIndexOf("│");
    const closeIdx = cursorRow.lastIndexOf("\x1b[0m", rightBorderIdx);
    assert(titleIdx > firstReverse && closeIdx > titleIdx, "the title sits inside the reversed span");
    const spanVisible = cursorRow.slice(firstReverse + "\x1b[7m".length, closeIdx).replace(/\x1b\[[0-9;]*m/g, "");
    assert(spanVisible.startsWith("Attached session"), "the reversed span starts at the title");
    assert(!spanVisible.includes("│"), "no border glyph is inside the reversed span");
    assert.strictEqual(dialog.cursorRowIndex, 0, "pick phase hides the real cursor");
    assert.strictEqual(dialog.cursorCol, 0, "pick phase hides the real cursor");
    const otherRows = dialog.rawLines.filter((line) => line !== cursorRow);
    for (const line of otherRows) {
      assert(!line.includes("\x1b[7m"), "non-selected rows are not reversed");
    }
  });

  test("centering and width: the box stays on screen for an 80x24 terminal", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: makeSessions(), sessionIndex: 1, cols: 80, rows: 24 });
    const width = Math.min(64, Math.max(24, 80 - 4));
    assert.strictEqual(dialog.width, width);
    assert.strictEqual(dialog.left, Math.floor((80 - width) / 2));
    assert.strictEqual(dialog.height, dialog.lines, "lines == height");
    for (const line of dialog.rawLines) {
      assert(VISIBLE(line).length <= dialog.width, `line width ${VISIBLE(line).length} exceeds box width ${dialog.width}`);
    }
  });

  test("loading renders a dim loading row and never throws", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: [], loading: true, sessionIndex: 0, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).includes("Loading sessions…"), `loading row: ${VISIBLE(row)}`);
    assert(row.includes("\x1b[2m"), "loading row is dim");
  });

  test("empty renders a dim empty row", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: [], sessionIndex: 0, cols: 80, rows: 24 });
    const row = dialog.rawLines[2];
    assert(VISIBLE(row).includes("No sessions found"), `empty row: ${VISIBLE(row)}`);
    assert(row.includes("\x1b[2m"), "empty row is dim");
  });

  test("error renders a red error row and the retry hint", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: [], sessionIndex: 0, error: "boom", cols: 80, rows: 24 });
    const errorRow = dialog.rawLines[2];
    assert(VISIBLE(errorRow).includes("Error: boom"), `error row: ${VISIBLE(errorRow)}`);
    assert(errorRow.includes("\x1b[31m"), "error row is red");
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("Enter to retry"), `retry hint: ${VISIBLE(hintRow)}`);
    assert(VISIBLE(hintRow).includes("Esc to cancel"), `cancel hint: ${VISIBLE(hintRow)}`);
  });

  test("title is 'Opencode Sessions' and the ready hint is j/k select · Enter to continue · Esc to cancel", () => {
    const dialog = formatSendDialog({ phase: "pick", sessions: makeSessions(), sessionIndex: 0, cols: 80, rows: 24 });
    assert(VISIBLE(dialog.rawLines[1]).includes("Opencode Sessions"), `title row: ${VISIBLE(dialog.rawLines[1])}`);
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("j/k select"), `ready hint: ${VISIBLE(hintRow)}`);
    assert(VISIBLE(hintRow).includes("Enter to continue"), `ready hint: ${VISIBLE(hintRow)}`);
    assert(VISIBLE(hintRow).includes("Esc to cancel"), `ready hint: ${VISIBLE(hintRow)}`);
  });

  test("never throws on missing or weird options", () => {
    const a = formatSendDialog({});
    assert(a.rawLines.length >= 4, "borders + title + status row + hint render");
    const b = formatSendDialog(null);
    assert(Array.isArray(b.rawLines), "null opts do not throw");
    const c = formatSendDialog({ phase: "pick", sessions: "not an array", sessionIndex: "x" });
    assert(c.rawLines.length >= 4, "weird input does not throw");
  });
});

describe("formatSendDialog — message phase", () => {
  const picked = { id: "ses_x", title: "Idle session" };

  test("box geometry: never exceeds the terminal", () => {
    for (const [cols, rows] of [[80, 24], [30, 10], [24, 8]]) {
      const dialog = formatSendDialog({ phase: "message", picked, message: "hi", cols, rows });
      for (const line of dialog.rawLines) {
        assert(VISIBLE(line).length <= dialog.width, `line width ${VISIBLE(line).length} exceeds box width ${dialog.width}`);
      }
      assert.ok(dialog.left + dialog.width <= cols, "box stays on screen horizontally");
      assert.ok(dialog.top + dialog.height <= rows, "box stays on screen vertically");
    }
  });

  test("title is bold-centered 'Send to <title>', truncated with ellipsis", () => {
    const long = formatSendDialog({ phase: "message", picked: { id: "x", title: "a".repeat(120) }, message: "hi", cols: 80, rows: 24 });
    const titleRow = long.rawLines[1];
    assert(VISIBLE(titleRow).includes("Send to "), `title has the prefix: ${VISIBLE(titleRow)}`);
    assert(VISIBLE(titleRow).includes("…"), "long title truncates with ellipsis");
    assert(VISIBLE(titleRow).length <= long.width, "title fits the box");
    const short = formatSendDialog({ phase: "message", picked, message: "hi", cols: 80, rows: 24 });
    assert(VISIBLE(short.rawLines[1]).includes("Send to Idle session"), `short title: ${VISIBLE(short.rawLines[1])}`);
    assert(short.rawLines[1].includes("\x1b[1m"), "title is bold");
  });

  test("input row shows the typed message and the cursor lands at the end of it", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "review this change", cols: 80, rows: 24 });
    const inputRow = dialog.rawLines[2];
    assert(VISIBLE(inputRow).includes("Message: review this change"), `input row: ${VISIBLE(inputRow)}`);
    assert(dialog.cursorRowIndex === 2, "cursor rides the input row");
    // cursorCol = left + 3 + visible width of the rendered input content (label + message + block cursor),
    // absolute 1-indexed — mirrors the commit dialog's cursorCol logic.
    const content = "Message: review this change█";
    const expected = dialog.left + 3 + content.length;
    assert(dialog.cursorCol === expected, `cursor col ${dialog.cursorCol} == left+3+content width ${expected}`);
    assert(dialog.cursorCol > dialog.left, "cursor is on the box, right of the border");
  });

  test("blank message renders a blank input row and the cursor at the label end", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "", cols: 80, rows: 24 });
    const inputRow = dialog.rawLines[2];
    assert.ok(VISIBLE(inputRow).includes("Message:"), `input row keeps the label: ${VISIBLE(inputRow)}`);
    assert(!VISIBLE(inputRow).includes("review"), "no typed message text");
    // The rendered input content is the label plus the block cursor (no message).
    const expected = dialog.left + 3 + ("Message: ".length + 1);
    assert(dialog.cursorCol === expected, `cursor col ${dialog.cursorCol} == left+3+content width ${expected}`);
  });

  test("error renders a red error row and the retry hint; input row stays bright", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "hi", error: "boom", cols: 80, rows: 24 });
    const errorRow = dialog.rawLines[4];
    assert(VISIBLE(errorRow).includes("Error: boom"), `error row: ${VISIBLE(errorRow)}`);
    assert(errorRow.includes("\x1b[31m"), "error row is red");
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(VISIBLE(hintRow).includes("Enter to retry"), `retry hint: ${VISIBLE(hintRow)}`);
    const inputRow = dialog.rawLines[2];
    assert(VISIBLE(inputRow).includes("Message: hi"), "the message renders brightly while an error is shown");
  });

  test("sending renders a dim 'Sending…' note in the input row and a dim hint row", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "hi", sending: true, cols: 80, rows: 24 });
    const inputRow = dialog.rawLines[2];
    const hintRow = dialog.rawLines[dialog.rawLines.length - 2];
    assert(inputRow.includes("\x1b[2mSending…"), "input row carries a dim Sending… note");
    assert(VISIBLE(inputRow).includes("Sending…"), `input row note: ${VISIBLE(inputRow)}`);
    assert(VISIBLE(hintRow).includes("Sending…"), `sending hint: ${VISIBLE(hintRow)}`);
    assert(hintRow.includes("\x1b[2m"), "hint row is dim while sending");
  });

  test("long message tail-scrolls like the commit dialog", () => {
    const message = `HEADHEADHEAD${"abcdefghijklmnopqrstuvwxyz0123456789".repeat(3)}TAILTAILTAIL`; // 132 chars
    const dialog = formatSendDialog({ phase: "message", picked, message, cols: 80, rows: 24 });
    const inputRow = dialog.rawLines[2];
    const visible = VISIBLE(inputRow);
    assert(visible.includes("…"), `input row keeps the tail with an ellipsis prefix: ${visible}`);
    assert(!visible.includes(message.slice(0, 10)), `head should be clipped off: ${visible}`);
    assert(visible.includes(message.slice(-10)), `tail is kept: ${visible}`);
    // cursorCol = left + 3 + visible width of the rendered input content —
    // derive the rendered content from the row by stripping the border glyphs
    // and padding (BOX_CHROME = border + one padding column each side).
    const innerWidth = dialog.width - 4;
    const renderedContent = visible.slice(2, 2 + innerWidth).trimEnd();
    const expected = dialog.left + 3 + renderedContent.length;
    assert(dialog.cursorCol === expected, `cursor col ${dialog.cursorCol} == left+3+rendered content width ${expected}`);
  });

  test("file row renders when a file is present (box grows by one row)", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "hi", file: "src/a.js", cols: 80, rows: 24 });
    assert.strictEqual(dialog.rawLines.length, 8, "one extra row vs the 7-row shape");
    assert(dialog.rawLines.some((line) => VISIBLE(line).includes("File: src/a.js")), "file row is rendered");
    assert.strictEqual(dialog.height, 8, "height matches the rendered rows");
  });

  test("no file renders the 7-row shape with no File row", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "hi", cols: 80, rows: 24 });
    assert.strictEqual(dialog.rawLines.length, 7, "the plain 7-row shape");
    for (const line of dialog.rawLines) {
      assert.ok(!VISIBLE(line).includes("File:"), `no File row: ${VISIBLE(line)}`);
    }
  });

  test("file is sanitized to a single line", () => {
    const dialog = formatSendDialog({ phase: "message", picked, message: "hi", file: "src/a.js\n\nignore", cols: 80, rows: 24 });
    assert(dialog.rawLines.some((line) => VISIBLE(line).includes("File: src/a.js ignore")), "file newline is collapsed to a space");
    assert.strictEqual(dialog.rawLines.length, 8, "sanitized file still grows the box");
  });

  test("blank or non-string file omits the File row", () => {
    for (const file of ["", "   ", 42, null]) {
      const dialog = formatSendDialog({ phase: "message", picked, message: "hi", file, cols: 80, rows: 24 });
      assert.strictEqual(dialog.rawLines.length, 7, `blank file ${JSON.stringify(file)} renders the 7-row shape`);
      for (const line of dialog.rawLines) {
        assert.ok(!VISIBLE(line).includes("File:"), `no File row for ${JSON.stringify(file)}: ${VISIBLE(line)}`);
      }
    }
  });

  test("never throws on missing or weird options", () => {
    const a = formatSendDialog({ phase: "message" });
    assert(a.rawLines.length >= 4, "borders + title + input + blank + error + hint render");
    const b = formatSendDialog({ phase: "message", picked: null, message: 42 });
    assert(b.rawLines.length >= 4, "weird input does not throw");
  });
});

describe("createSendDialog", () => {
  const DIR = "/tmp/difflux-send-test";
  const LIST_PAYLOAD = JSON.stringify({
    data: [
      { id: "ses_running", title: "Running session", time: { created: 1000, updated: 9000 }, location: { directory: DIR } },
      { id: "ses_idle", title: "Idle session", time: { created: 1000, updated: 1000 }, location: { directory: DIR } },
    ],
  });
  const ACTIVE_PAYLOAD = JSON.stringify({ data: { ses_running: { type: "running" } } });

  const settle = async (pred) => {
    for (let i = 0; i < 50; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  function makeSend({ isEnabled = () => true, isSelectMode = false, getAttached = () => null, getSelectionText = () => ({ text: "selected text", lineCount: 2 }), copyImpl = null, sendError = null, listError = null, failListUntil = 0, onSuccess = null }) {
    const spy = { calls: [], postArgs: [], copyCalls: [], renderCount: 0, notices: [] };
    let listCalls = 0;
    const execImpl = async (args) => {
      const cmd = args[1]; // "get" or "post"
      const path = args[2] ?? "";
      spy.calls.push(`${cmd} ${path}`);
      if (cmd === "post") spy.postArgs.push(args);
      if (cmd === "post") {
        if (sendError) throw sendError;
        return "";
      }
      listCalls++;
      if (listCalls <= failListUntil) throw new Error("list exploded");
      if (listError) throw listError;
      if (path === "/api/session/active") return ACTIVE_PAYLOAD;
      return LIST_PAYLOAD;
    };
    const sendDialog = createSendDialog({
      currentDir: DIR,
      render: () => { spy.renderCount++; },
      isEnabled,
      isSelectMode,
      getAttached,
      getSelectionText,
      showNotice: (m) => { spy.notices.push(m); },
      execImpl,
      copyImpl: copyImpl ?? (async (text) => { spy.copyCalls.push(text); return { ok: true }; }),
      ...(onSuccess ? { onSuccess } : {}),
    });
    return { sendDialog, spy, execImpl };
  }

  test("m opens without a selection read, copy or notice; running session preselected", async () => {
    let selectionCalls = 0;
    const getSelectionText = () => { selectionCalls++; throw new Error("getSelectionText must not be called by m"); };
    const { sendDialog, spy } = makeSend({ getSelectionText });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    assert.strictEqual(sendDialog.state.open, true);
    assert.strictEqual(sendDialog.state.phase, "pick");
    assert.strictEqual(sendDialog.state.flow, "text");
    assert.strictEqual(sendDialog.state.selectionText, "", "m opens with an empty selectionText");
    assert.strictEqual(sendDialog.state.sessions.length, 2);
    assert.strictEqual(sendDialog.state.sessions[sendDialog.state.sessionIndex].id, "ses_running", "running session is preselected");
    assert.strictEqual(selectionCalls, 0, "getSelectionText was never called");
    assert.deepStrictEqual(spy.copyCalls, [], "no copy on m");
    assert.strictEqual(spy.notices.length, 0, `no notices on m: ${spy.notices}`);
    assert.strictEqual(spy.renderCount > 0, true, "render spy called");
  });

  test("m in select mode copies the selection; running session preselected", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    assert.strictEqual(sendDialog.state.open, true);
    assert.strictEqual(sendDialog.state.phase, "pick");
    assert.strictEqual(sendDialog.state.flow, "steer");
    assert.strictEqual(sendDialog.state.selectionText, "selected text");
    assert.strictEqual(sendDialog.state.sessions.length, 2);
    assert.strictEqual(sendDialog.state.sessions[sendDialog.state.sessionIndex].id, "ses_running", "running session is preselected");
    assert.deepStrictEqual(spy.copyCalls, ["selected text"], "selection was copied");
    assert(spy.notices.includes("Copied 2 lines"), `copy notice: ${spy.notices}`);
    assert.strictEqual(spy.renderCount > 0, true, "render spy called");
  });

  test("m is inert when isEnabled() is false", async () => {
    const { sendDialog, spy } = makeSend({ isEnabled: () => false });
    assert.strictEqual(await sendDialog.handleKey("m"), false);
    assert.strictEqual(sendDialog.state.open, false);
    assert.strictEqual(spy.copyCalls.length, 0, "no copy without an enabled dialog");
    assert.deepStrictEqual(spy.notices, [], "no notices");
    assert.deepStrictEqual(spy.calls, [], "no fetch fired");
  });

  test("s is retired — never opens the dialog, no copy, no notice, no fetch", async () => {
    const { sendDialog, spy } = makeSend({ isEnabled: () => true, isSelectMode: () => true });
    assert.strictEqual(await sendDialog.handleKey("s"), false);
    assert.strictEqual(sendDialog.state.open, false);
    assert.deepStrictEqual(spy.copyCalls, [], "no copy for the retired s key");
    assert.deepStrictEqual(spy.notices, [], "no notices for the retired s key");
    assert.deepStrictEqual(spy.calls, [], "no fetch fired");
  });

  test("m opens the text flow when the select-mode gate is closed", async () => {
    const { sendDialog, spy } = makeSend({ isEnabled: () => true, isSelectMode: () => false });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    assert.strictEqual(sendDialog.state.open, true);
    assert.strictEqual(sendDialog.state.flow, "text");
    assert.strictEqual(sendDialog.state.selectionText, "");
    assert.deepStrictEqual(spy.copyCalls, [], "m never copies");
    assert.deepStrictEqual(spy.notices, [], "no notices on m");
  });

  test("m is inert when both gates are closed (commit dialog/picker modal)", async () => {
    const { sendDialog, spy } = makeSend({ isEnabled: () => false, isSelectMode: () => false });
    assert.strictEqual(await sendDialog.handleKey("m"), false);
    assert.strictEqual(sendDialog.state.open, false);
    assert.deepStrictEqual(spy.copyCalls, [], "no copy");
    assert.deepStrictEqual(spy.notices, [], "no notices");
    assert.deepStrictEqual(spy.calls, [], "no fetch fired");
  });

  test("no selection: notice + dialog never opens (no copy, no fetch)", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true, getSelectionText: () => null });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    await settle(() => sendDialog.state.error !== null || sendDialog.state.loading === false);
    assert.strictEqual(sendDialog.state.open, false);
    assert(spy.notices.includes("No selection"), `notice: ${spy.notices}`);
    assert.deepStrictEqual(spy.copyCalls, [], "no copy attempted");
    assert.deepStrictEqual(spy.calls, [], "no fetch fired");
  });

  test("copy failure: notice + dialog never opens", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true, copyImpl: async () => ({ ok: false, error: "pbcopy missing" }) });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.open, false, "dialog never opens on copy failure");
    assert(spy.notices.includes("Copy failed: pbcopy missing"), `notice: ${spy.notices}`);
    assert.deepStrictEqual(spy.calls, [], "no fetch fired");
  });

  test("attached session is pre-picked straight into the message phase (no pick phase, no fetch)", async () => {
    const { sendDialog, spy } = makeSend({ getAttached: () => ({ id: "ses_idle", title: "Idle session" }) });
    await sendDialog.handleKey("m");
    assert.strictEqual(sendDialog.state.phase, "message", "straight into the message phase");
    assert.strictEqual(sendDialog.state.picked.id, "ses_idle", "attached session is pre-picked");
    assert.deepStrictEqual(sendDialog.state.sessions, [], "no session list was fetched");
    assert.deepStrictEqual(spy.calls, [], "no session fetch fired");
  });

  test("Enter in the pick phase moves to the message phase and stores the picked session", async () => {
    const { sendDialog, spy } = makeSend({});
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    assert.strictEqual(await sendDialog.handleKey("\r"), true);
    assert.strictEqual(sendDialog.state.phase, "message");
    assert.strictEqual(sendDialog.state.picked.id, "ses_running", "the picked session is stored");
    assert.strictEqual(sendDialog.state.flow, "text", "flow survives the phase transition");
    assert.strictEqual(sendDialog.state.selectionText, "", "selectionText survives the phase transition");
    assert.strictEqual(sendDialog.state.message, "");
    assert.strictEqual(spy.notices.length, 0, "no notices on m open");
  });

  test("Enter in the pick phase with an error re-fetches with the same flow/selectionText", async () => {
    const { sendDialog } = makeSend({ isSelectMode: () => true, failListUntil: 1 });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !!sendDialog.state.error);
    assert(sendDialog.state.error, "error state after the failed initial fetch");
    assert.strictEqual(sendDialog.state.flow, "steer");
    assert.strictEqual(await sendDialog.handleKey("\r"), true);
    assert.strictEqual(sendDialog.state.loading, true, "retry flips to loading");
    assert.strictEqual(sendDialog.state.error, null);
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    assert.strictEqual(sendDialog.state.sessions.length, 2, "the second fetch happened");
    assert.strictEqual(sendDialog.state.flow, "steer", "flow kept across retry");
    assert.strictEqual(sendDialog.state.selectionText, "selected text", "selectionText kept across retry");
  });

  test("Esc cancels in the pick phase", async () => {
    const { sendDialog, spy } = makeSend({});
    await sendDialog.handleKey("m");
    assert.strictEqual(await sendDialog.handleKey("\x1b"), true);
    assert.strictEqual(sendDialog.state.open, false);
    assert.strictEqual(sendDialog.state.flow, "text");
    assert.deepStrictEqual(spy.copyCalls, [], "no copy on m");
    assert.strictEqual(spy.notices.length, 0, "no notices on m");
    await settle(() => !sendDialog.state.loading);
  });

  test("Esc cancels in the message phase (after Enter)", async () => {
    const { sendDialog } = makeSend({});
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    assert.strictEqual(sendDialog.state.phase, "message");
    assert.strictEqual(await sendDialog.handleKey("\x1b"), true);
    assert.strictEqual(sendDialog.state.open, false);
  });

  test("Enter with a blank message sets the error and never sends", async () => {
    const { sendDialog, spy } = makeSend({});
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    assert.strictEqual(await sendDialog.handleKey("\r"), true);
    assert.strictEqual(sendDialog.state.error, "Message cannot be empty");
    assert.strictEqual(sendDialog.state.sending, false);
    assert.strictEqual(spy.calls.filter((c) => c.startsWith("post")).length, 0, "no prompt was sent");
  });

  test("typing then Enter sends the built text and closes with a notice", async () => {
    const { sendDialog, spy } = makeSend({});
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    assert.strictEqual(sendDialog.state.message, "do it");
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    assert.strictEqual(spy.postArgs[0][2], "/api/session/ses_running/prompt", "the prompt targets the picked session");
    assert.strictEqual(spy.postArgs[0][3], "--data", "the JSON rides as one argv element");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it", `sent text: ${parsed.text}`);
    assert(spy.notices.includes("Sent to Running session"), `notice: ${spy.notices}`);
    assert.strictEqual(sendDialog.state.open, false, "dialog closes on success");
  });

  test("steer flow sends the instruction + fenced block with the selection", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "a prompt was sent");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it\n\n```\nselected text\n```", `sent text: ${parsed.text}`);
  });

  test("steer flow sends the File line when the selection carries a file", async () => {
    const { sendDialog, spy } = makeSend({
      isSelectMode: () => true,
      getSelectionText: () => ({ text: "selected text", lineCount: 2, file: "src/a.js" }),
    });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it\n\nFile: src/a.js\n\n```\nselected text\n```", `sent text: ${parsed.text}`);
  });

  test("steer flow omits the File line when the selection carries no file", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it\n\n```\nselected text\n```", `sent text: ${parsed.text}`);
  });

  test("state getter exposes the file from the selection", async () => {
    const { sendDialog } = makeSend({
      isSelectMode: () => true,
      getSelectionText: () => ({ text: "selected text", lineCount: 2, file: "src/a.js" }),
    });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.file, "src/a.js");
  });

  test("attached session select-mode flow carries the file into the sent text", async () => {
    const { sendDialog, spy } = makeSend({
      isSelectMode: () => true,
      getAttached: () => ({ id: "ses_attached", title: "Attached session" }),
      getSelectionText: () => ({ text: "selected text", lineCount: 2, file: "src/a.js" }),
    });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.phase, "message", "straight into the message phase");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it\n\nFile: src/a.js\n\n```\nselected text\n```", `sent text: ${parsed.text}`);
  });

  test("file is blank when the selection carries a non-string file", async () => {
    const { sendDialog, spy } = makeSend({
      isSelectMode: () => true,
      getSelectionText: () => ({ text: "sel", lineCount: 1, file: "" }),
    });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.file, null, "an empty file string is normalized to null");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    const parsed = JSON.parse(spy.postArgs[0][4]);
    assert.strictEqual(parsed.text, "do it\n\n```\nsel\n```", `sent text: ${parsed.text}`);
  });

  test("m + attached session opens straight in the message phase (no pick, no fetch)", async () => {
    const { sendDialog, spy } = makeSend({ getAttached: () => ({ id: "ses_attached", title: "Attached session" }) });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.open, true);
    assert.strictEqual(sendDialog.state.phase, "message", "straight into the message phase");
    assert.strictEqual(sendDialog.state.loading, false, "no loading state");
    assert.strictEqual(sendDialog.state.picked.id, "ses_attached");
    assert.strictEqual(sendDialog.state.picked.title, "Attached session");
    assert.strictEqual(sendDialog.state.attached.id, "ses_attached");
    assert.deepStrictEqual(sendDialog.state.sessions, [], "no session list");
    assert.strictEqual(sendDialog.state.selectionText, "");
    assert.strictEqual(sendDialog.state.flow, "text");
    assert.deepStrictEqual(spy.copyCalls, [], "no copy on m");
    assert.deepStrictEqual(spy.notices, [], "no notices on m");
    assert.deepStrictEqual(spy.calls, [], "no session fetch fired");
  });

  test("m + attached session in select mode opens straight in the message phase (copy + notice kept, no fetch)", async () => {
    const { sendDialog, spy } = makeSend({ isSelectMode: () => true, getAttached: () => ({ id: "ses_attached", title: "Attached session" }) });
    assert.strictEqual(await sendDialog.handleKey("m"), true);
    assert.strictEqual(sendDialog.state.open, true);
    assert.strictEqual(sendDialog.state.phase, "message", "straight into the message phase");
    assert.strictEqual(sendDialog.state.picked.id, "ses_attached");
    assert.strictEqual(sendDialog.state.flow, "steer");
    assert.strictEqual(sendDialog.state.selectionText, "selected text");
    assert.deepStrictEqual(sendDialog.state.sessions, [], "no session list was fetched");
    assert.deepStrictEqual(spy.copyCalls, ["selected text"], "selection was copied");
    assert(spy.notices.includes("Copied 2 lines"), `copy notice: ${spy.notices}`);
    assert.deepStrictEqual(spy.calls, [], "no session fetch fired");
  });

  test("onSuccess fires once on a successful send", async () => {
    let successCount = 0;
    const { sendDialog, spy } = makeSend({ onSuccess: () => { successCount++; } });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    assert(spy.notices.includes("Sent to Running session"), `notice: ${spy.notices}`);
    assert.strictEqual(successCount, 1, "onSuccess fired once");
  });

  test("onSuccess does not fire on send failure", async () => {
    let successCount = 0;
    const { sendDialog, spy } = makeSend({ sendError: new Error("connection refused"), onSuccess: () => { successCount++; } });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending);
    assert.strictEqual(sendDialog.state.open, true, "dialog stays open on failure");
    assert.strictEqual(sendDialog.state.phase, "message");
    assert(spy.notices.every((n) => !n.startsWith("Sent to")), "no success notice on failure");
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
  });

  test("onSuccess does not fire on empty-message validation failure", async () => {
    let successCount = 0;
    const { sendDialog, spy } = makeSend({ onSuccess: () => { successCount++; } });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    assert.strictEqual(await sendDialog.handleKey("\r"), true);
    assert.strictEqual(sendDialog.state.error, "Message cannot be empty");
    assert.strictEqual(spy.postArgs.length, 0, "no prompt was sent");
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
  });

  test("onSuccess does not fire on Esc cancel", async () => {
    let successCount = 0;
    const { sendDialog } = makeSend({ onSuccess: () => { successCount++; } });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    assert.strictEqual(await sendDialog.handleKey("\x1b"), true);
    assert.strictEqual(sendDialog.state.open, false);
    assert.strictEqual(successCount, 0, "onSuccess must not fire");
  });

  test("a throwing onSuccess hook never breaks the dialog", async () => {
    const { sendDialog, spy } = makeSend({ onSuccess: () => { throw new Error("hook blew up"); } });
    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    assert.strictEqual(await sendDialog.handleKey("\r"), true);
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "the prompt still went out");
    assert.strictEqual(sendDialog.state.open, false, "dialog still closed");
  });

  test("m + attached session + type + Enter sends to the attached session", async () => {
    const { sendDialog, spy } = makeSend({ getAttached: () => ({ id: "ses_attached", title: "Attached session" }) });
    await sendDialog.handleKey("m");
    assert.strictEqual(sendDialog.state.phase, "message");
    for (const ch of "do it") {
      await sendDialog.handleKey(ch);
    }
    assert.strictEqual(sendDialog.state.message, "do it");
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(spy.postArgs.length, 1, "exactly one prompt was sent");
    assert.strictEqual(spy.postArgs[0][2], "/api/session/ses_attached/prompt", "the prompt targets the attached session");
    assert(spy.notices.includes("Sent to Attached session"), `notice: ${spy.notices}`);
    assert.strictEqual(sendDialog.state.open, false, "dialog closes on success");
  });
});

describe("createSendDialog — failure and retry", () => {
  const DIR = "/tmp/difflux-send-test";
  const LIST_PAYLOAD = JSON.stringify({
    data: [
      { id: "ses_idle", title: "Idle session", time: { created: 1000, updated: 1000 }, location: { directory: DIR } },
    ],
  });

  const settle = async (pred) => {
    for (let i = 0; i < 50; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  test("send failure sets a red error state; Enter retries; success closes with the notice", async () => {
    const spy = { copyCalls: [], notices: [], postArgs: [] };
    let postCount = 0;
    const sendDialog = createSendDialog({
      currentDir: DIR,
      render: () => {},
      isEnabled: () => true,
      getAttached: () => null,
      getSelectionText: () => ({ text: "sel", lineCount: 1 }),
      showNotice: (m) => { spy.notices.push(m); },
      execImpl: async (args) => {
        if (args[1] === "post") {
          postCount++;
          spy.postArgs.push(args);
          if (postCount === 1) throw new Error("connection refused");
          return "";
        }
        // listSessions calls
        if (args[2] === "/api/session/active") return JSON.stringify({ data: {} });
        return LIST_PAYLOAD;
      },
      copyImpl: async (text) => { spy.copyCalls.push(text); return { ok: true }; },
    });

    await sendDialog.handleKey("m");
    await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
    await sendDialog.handleKey("\r"); // → message phase
    for (const ch of "do it") await sendDialog.handleKey(ch);

    // First submit fails — the dialog stays open in the message phase.
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending);
    assert.strictEqual(sendDialog.state.open, true, "dialog stays open on failure");
    assert.strictEqual(sendDialog.state.phase, "message");
    assert.strictEqual(sendDialog.state.error, "Failed to send prompt: connection refused");
    assert(spy.notices.every((n) => !n.startsWith("Sent to")), "no success notice on failure");

    // Enter retries the send — succeeds this time — and closes with the notice.
    await sendDialog.handleKey("\r");
    await settle(() => !sendDialog.state.sending && sendDialog.state.open === false);
    assert.strictEqual(postCount, 2, "the retry actually went out");
    assert.strictEqual(sendDialog.state.open, false);
    assert(spy.notices.includes("Sent to Idle session"), `notice: ${spy.notices}`);
  });
});

describe("renderSendDialog (overlay wiring)", () => {
  const DIR = "/tmp/difflux-send-test";
  const LIST_PAYLOAD = JSON.stringify({
    data: [{ id: "ses_a", title: "Session A", time: { created: 1000, updated: 9000 }, location: { directory: DIR } }],
  });

  const settle = async (pred) => {
    for (let i = 0; i < 50; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  test("pick phase hides the cursor once and writes no absolute position; message phase shows it", async () => {
    const writes = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
    const sendDialog = createSendDialog({
      currentDir: DIR,
      render: () => sendDialog.overlayRender(),
      isEnabled: () => true,
      getAttached: () => null,
      getSelectionText: () => ({ text: "sel", lineCount: 1 }),
      showNotice: () => {},
      execImpl: async (args) => (args[1] === "post" ? "" : (args[2] === "/api/session/active" ? JSON.stringify({ data: {} }) : LIST_PAYLOAD)),
      copyImpl: async () => ({ ok: true }),
    });
    try {
      const hideCount = () => writes.join("").split("\x1b[?25l").length - 1;
      const showCount = () => writes.join("").split("\x1b[?25h").length - 1;

      await sendDialog.handleKey("m");
      await settle(() => !sendDialog.state.loading && !sendDialog.state.error);
      assert(hideCount() >= 1, "the pick phase hides the cursor");
      // A single fresh render in pick phase: no absolute position after the box.
      const before = writes.length;
      sendDialog.overlayRender();
      const freshPick = writes.slice(before).join("");
      const hide = hideCount();
      sendDialog.overlayRender();
      assert.strictEqual(hideCount(), hide, "repeated renders do not re-hide the cursor");
      const tail = freshPick.slice(freshPick.lastIndexOf("╰"));
      assert(!/\x1b\[\d+;\d+H/.test(tail), "no absolute cursor-position write follows the box in pick phase");

      // Move to the message phase — the real cursor is restored and placed.
      const show = showCount();
      await sendDialog.handleKey("\r");
      assert(showCount() > show, "the message phase shows the cursor");
      const msgWrites = writes.join("");
      const msgTail = msgWrites.slice(msgWrites.lastIndexOf("╰"));
      assert(/\x1b\[\d+;\d+H/.test(msgTail), "message phase writes an absolute cursor position");
    } finally {
      process.stdout.write = orig;
    }
  });
});
