/**
 * Adapter-injectable smoke tests for the shared session core.
 *
 * createSession() (src/session-core.js) owns the interactive session —
 * watcher, polling, half-interval throttle, session state, key routing,
 * dialog wiring and lifecycle. These tests drive it through the `view` +
 * `io` test seams with a fake view adapter and fake process bindings.
 *
 * No real git, no real chokidar, no real stdin/stdout, no real process.exit
 * and no real timers: intervalMs is large (the poll never fires during a
 * test) and the getNow counter jumps by more than intervalMs / 2 per call,
 * so the throttle wait is always skipped and every refresh lands via an
 * explicit flush. Dialogs are deliberately never opened (the commit dialog
 * shells out to git; the picker fetches sessions) — the staging (`a` / `A`
 * in nav mode) and editor (`e`) key paths are excluded for the same reason.
 * The help dialog is the one dialog opened in tests: it has no I/O and is read-only.
 */

import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession } from "../src/session-core.js";

const INTERVAL_MS = 60_000; // poll never fires during a test
// Bigger than intervalMs / 2 so (now - lastPoll) never falls below the
// throttle threshold and the throttle wait is always skipped.
const GET_NOW_STEP = 60_000;

const INITIAL_LINES = [
  "● ./src/a.js (+1, -1)",
  "line one",
  "line two",
  "line three",
  "line four",
  "● ./src/b.js (+2, -0)",
];
const INITIAL_CONTENT = INITIAL_LINES.join("\n");

// Every open session and every temp dir is tracked at module level and torn
// down in afterEach so a failing test never leaks a watcher, interval, stdin
// handler or temp dir.
const openSessions = [];
const tmpDirs = [];

afterEach(() => {
  while (openSessions.length > 0) {
    const session = openSessions.pop();
    try {
      session.close();
    } catch {
      // Teardown must never throw.
    }
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

async function sendKey(fakes, key) {
  fakes.stdin.emit("data", Buffer.from(key));
  await flush();
}

async function makeSession({ ioOverrides = {} } = {}) {
  const tmpDir = mkdtempSync(join(tmpdir(), "difflux-session-test-"));
  tmpDirs.push(tmpDir);

  // `ioOverrides` may be a plain object or a `(tmpDir) => object` factory so
  // a test can build canned payloads against the exact directory the session
  // runs in (the picker filters sessions client-side to that directory).
  const resolvedOverrides = typeof ioOverrides === "function" ? ioOverrides(tmpDir) : ioOverrides;

  const frames = [];

  // Mutable canned state — the adapter reads it on every buildContent call,
  // so a test can mutate it and triggerRefresh() to see the fresh content.
  const canned = {
    content: INITIAL_CONTENT,
    summary: "+6 -0",
    commitMessage: "feat: test",
    branchName: "main",
  };

  const fakes = {
    restores: 0,
    stdinDestroyed: false,
    stdoutWrites: 0,
    writes: [],
    exitCode: null,
    watcherClosed: false,
    stdin: new EventEmitter(),
    watcher: null,
  };
  fakes.stdin.destroy = () => { fakes.stdinDestroyed = true; };
  const watcher = new EventEmitter();
  watcher.close = () => { fakes.watcherClosed = true; };
  fakes.watcher = watcher;

  let nowCounter = 0;
  const getNow = () => {
    nowCounter += GET_NOW_STEP;
    return nowCounter;
  };

  const view = {
    isTree: false,
    mainCols: () => 80,
    buildContent: async () => ({
      content: canned.content,
      summary: canned.summary,
      commitMessage: canned.commitMessage,
      branchName: canned.branchName,
    }),
    renderFrame: (frame) => { frames.push(frame); },
  };

  const io = {
    stdin: fakes.stdin,
    stdout: {
      write: (s) => {
        fakes.stdoutWrites++;
        fakes.writes.push(String(s));
      },
    },
    // The core re-creates this per editor launch; only the initial call
    // (session start) is exercised here — it returns the restore spy.
    setupRawInput: () => () => { fakes.restores++; },
    watch: () => watcher,
    exit: (code) => { fakes.exitCode = code; },
    getNow,
    ...resolvedOverrides,
  };

  const session = await createSession({
    currentDir: tmpDir,
    relativeTarget: ".",
    intervalMs: resolvedOverrides.intervalMs ?? INTERVAL_MS,
    view,
    io,
  });
  openSessions.push(session);

  return {
    session,
    fakes,
    frames,
    canned,
    view,
    triggerRefresh: () => watcher.emit("change"),
    flush: () => flush(),
    tmpDir,
  };
}

describe("session core smoke", () => {
  test("initial refresh renders the canned content through the adapter", async () => {
    const { frames } = await makeSession();
    await flush();
    assert.ok(frames.length >= 1, "at least one frame was rendered");
    const lastFrame = frames[frames.length - 1];
    assert.strictEqual(lastFrame.content, INITIAL_CONTENT);
    assert.strictEqual(lastFrame.commitMessage, "feat: test");
    assert.strictEqual(lastFrame.summary, "+6 -0");
    assert.strictEqual(lastFrame.branchName, "main");
    assert.ok(typeof lastFrame.folderName === "string" && lastFrame.folderName.length > 0, "folderName is present");
  });

  test("cursor advances on j and recedes on k", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "j");
    assert.strictEqual(session.getScrollState().scrollState.cursor, 1);

    await sendKey(fakes, "j");
    assert.strictEqual(session.getScrollState().scrollState.cursor, 2);

    await sendKey(fakes, "k");
    assert.strictEqual(session.getScrollState().scrollState.cursor, 1);
  });

  test("G jumps to the last navigable line, g jumps back to the first", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "G");
    assert.strictEqual(session.getScrollState().scrollState.cursor, INITIAL_LINES.length - 1);

    await sendKey(fakes, "g");
    assert.strictEqual(session.getScrollState().scrollState.cursor, 0);
  });

  test("v toggles into and out of select mode", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "v");
    let state = session.getScrollState();
    assert.strictEqual(state.mode, "select");
    // Selection anchors/heads at the cursor (0) — getScrollState exposes the
    // normalized range instead: { start: 0, end: 0 }.
    assert.deepStrictEqual(state.selection, { start: 0, end: 0 });

    await sendKey(fakes, "v");
    state = session.getScrollState();
    assert.strictEqual(state.mode, "nav");
    assert.strictEqual(state.selection, null);
  });

  test("i toggles into and out of app mode", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "i");
    assert.strictEqual(session.getScrollState().mode, "app");

    await sendKey(fakes, "i");
    assert.strictEqual(session.getScrollState().mode, "nav");
  });

  test("Esc exits select mode back to nav", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "v");
    assert.strictEqual(session.getScrollState().mode, "select");

    await sendKey(fakes, "\x1b");
    assert.strictEqual(session.getScrollState().mode, "nav");
  });

  test("search opens with / and Enter confirms the query", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "/");
    assert.strictEqual(session.getScrollState().search.open, true);

    for (const key of ["t", "e", "s", "t"]) {
      await sendKey(fakes, key);
    }
    assert.strictEqual(session.getScrollState().search.query, "test");

    await sendKey(fakes, "\r");
    let state = session.getScrollState();
    assert.strictEqual(state.search.open, false);
    assert.strictEqual(state.search.confirmedQuery, "test");

    await sendKey(fakes, "\x1b");
    state = session.getScrollState();
    assert.strictEqual(state.search.open, false);
    assert.strictEqual(state.search.confirmedQuery, null);
  });

  test("q quits: restores terminal, destroys stdin, closes the watcher, calls exit(0)", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "q");

    assert.strictEqual(fakes.exitCode, 0, "exit(0) was called");
    assert.ok(fakes.restores >= 1, "restoreTerminal was called");
    assert.strictEqual(fakes.stdinDestroyed, true, "stdin was destroyed");
    assert.strictEqual(fakes.watcherClosed, true, "watcher was closed");
    assert.ok(fakes.stdoutWrites >= 1, "cursor-show write was emitted");

    // close() is idempotent — safe to run again after the quit path.
    session.close();
  });

  test("the session hides the cursor at start and shows it on quit and close", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    assert.strictEqual(fakes.writes[0], "\x1b[?25l", "the first write hides the cursor");

    await sendKey(fakes, "q");
    assert.ok(fakes.writes.includes("\x1b[?25h"), "the quit path shows the cursor");
    // q-quit calls exit(0) — the session is torn down via close().
    session.close();
  });

  test("close() shows the cursor", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    session.close();
    assert.ok(fakes.writes.includes("\x1b[?25h"), "close() shows the cursor");
  });

  test("flash timer toggles the dot on and off via a top-bar-only repaint", async () => {
    const { fakes, frames } = await makeSession({ ioOverrides: { flashIntervalMs: 10 } });
    // Let the initial refresh land and settle.
    await flush();
    await flush();

    const framesBefore = frames.length;
    const writesBefore = fakes.writes.length;
    // A few 10ms ticks — the flash fires on this cadence.
    await new Promise((r) => setTimeout(r, 45));

    // The flash never renders frames — it repaints only the top status bar.
    assert.strictEqual(frames.length, framesBefore, "no frames were added during the flash window");
    const flashWrites = fakes.writes.slice(writesBefore).filter((w) => w.startsWith("\x1b[1;1H"));
    assert.ok(flashWrites.length >= 1, "the flash writes the top status bar");
    assert.ok(flashWrites.some((w) => w.includes("●")), "at least one flash write shows the green dot");
    assert.ok(flashWrites.some((w) => !w.includes("●")), "at least one flash write shows the blank dot column");
  });

  test("close() clears the flash timer", async () => {
    const { session, fakes, frames } = await makeSession({ ioOverrides: { flashIntervalMs: 10 } });
    await flush();

    session.close();
    const frameCount = frames.length;
    const writeCount = fakes.writes.length;
    await flush();

    assert.strictEqual(frames.length, frameCount, "no frames rendered after close()");
    assert.strictEqual(fakes.writes.length, writeCount, "no writes after close()");
  });

  test("a watcher change triggers a fresh refresh with new content", async () => {
    const newContent = "● ./src/a.js (+1, -1)\nrewritten\nrewritten two";
    const { frames, canned, triggerRefresh } = await makeSession();
    await flush();

    canned.content = newContent;
    triggerRefresh();
    await flush();

    const lastFrame = frames[frames.length - 1];
    assert.strictEqual(lastFrame.content, newContent, "the last frame carries the rewritten content");
  });

  test("getScrollState exposes a snapshot matching session state", async () => {
    const { session, fakes } = await makeSession();
    await flush();

    await sendKey(fakes, "j");
    await sendKey(fakes, "j");

    const state = session.getScrollState();
    assert.strictEqual(state.mode, "nav");
    assert.ok(state.scrollState.lineCount > 0, "lineCount reflects the content");
    assert.strictEqual(state.scrollState.lineCount, INITIAL_LINES.length);
    assert.strictEqual(state.attachedTitle, null, "no session is attached");
  });
});

describe("help dialog", () => {
  /**
   * Capture overlay writes: the help dialog renders its box through
   * process.stdout.write (absolute-positioned, never the injected fake stdout).
   * Every test restores the original immediately via restore().
   */
  function captureOverlay() {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
    return {
      chunks,
      restore: () => { process.stdout.write = orig; },
    };
  }

  test("? opens the dialog — box title and the mode section are rendered", async () => {
    const { fakes, frames } = await makeSession();
    await flush();
    const framesBefore = frames.length;
    const cap = captureOverlay();
    try {
      await sendKey(fakes, "?");
      const overlay = cap.chunks.join("");
      assert.ok(overlay.includes("Keyboard shortcuts"), "the box title rendered");
      assert.ok(overlay.includes("NAV MODE"), "the nav mode section rendered");
      assert.ok(frames.length > framesBefore, "a frame was rendered for the open dialog");
    } finally {
      cap.restore();
    }
  });

  test("Esc closes the dialog — the close render writes no box", async () => {
    const { fakes } = await makeSession();
    await flush();
    const cap = captureOverlay();
    try {
      await sendKey(fakes, "?");
      assert.ok(cap.chunks.join("").includes("Keyboard shortcuts"), "the dialog opened");
      const chunkCount = cap.chunks.length;
      await sendKey(fakes, "\x1b");
      const tail = cap.chunks.slice(chunkCount).join("");
      assert.ok(!tail.includes("Keyboard shortcuts"), "no box rendered on close");
    } finally {
      cap.restore();
    }
  });

  test("a second ? closes the dialog — the box appears once, then disappears", async () => {
    const { fakes } = await makeSession();
    await flush();
    const cap = captureOverlay();
    try {
      await sendKey(fakes, "?");
      assert.ok(cap.chunks.join("").includes("Keyboard shortcuts"), "the dialog opened");
      const chunkCount = cap.chunks.length;
      await sendKey(fakes, "?");
      const tail = cap.chunks.slice(chunkCount).join("");
      assert.ok(!tail.includes("Keyboard shortcuts"), "a second ? closes the dialog");
    } finally {
      cap.restore();
    }
  });

  test("the dialog lists the active mode's section", async () => {
    const { fakes: selectFakes } = await makeSession();
    await flush();
    const capSelect = captureOverlay();
    try {
      await sendKey(selectFakes, "v");
      await sendKey(selectFakes, "?");
      assert.ok(capSelect.chunks.join("").includes("SELECT MODE"), "the select mode section rendered");
    } finally {
      capSelect.restore();
    }

    const { fakes: appFakes } = await makeSession();
    await flush();
    const capApp = captureOverlay();
    try {
      await sendKey(appFakes, "i");
      await sendKey(appFakes, "?");
      assert.ok(capApp.chunks.join("").includes("APP MODE"), "the app mode section rendered");
    } finally {
      capApp.restore();
    }
  });

  test("the dialog owns the keyboard — q while open does not quit", async () => {
    const { fakes } = await makeSession();
    await flush();
    const cap = captureOverlay();
    try {
      await sendKey(fakes, "?");
      const chunkCount = cap.chunks.length;
      await sendKey(fakes, "q");
      assert.strictEqual(fakes.exitCode, null, "q did not quit while the dialog was open");
      const tail = cap.chunks.slice(chunkCount).join("");
      assert.ok(tail.includes("Keyboard shortcuts"), "the q render re-rendered the box");
    } finally {
      cap.restore();
    }
  });

  test("after Esc closes the dialog, q quits", async () => {
    const { fakes } = await makeSession();
    await flush();
    const cap = captureOverlay();
    try {
      await sendKey(fakes, "?");
      await sendKey(fakes, "\x1b");
      await sendKey(fakes, "q");
      assert.strictEqual(fakes.exitCode, 0, "q quit after the dialog closed");
    } finally {
      cap.restore();
    }
  });
});

describe("opencode launch", () => {
  // Canned real-shape payloads — top-level sessions whose location.directory
  // is the temp dir the picker filters to (same pattern as
  // test/opencode-dialog.test.js). The running session is preselected (the
  // picker picks the running one).
  function listPayload(tmpDir) {
    return JSON.stringify({
      data: [
        { id: "ses_running", title: "Running session", projectID: "p1", time: { created: 1000, updated: 9000 }, location: { directory: tmpDir } },
        { id: "ses_idle", title: "Idle session", projectID: "p1", time: { created: 1000, updated: 1000 }, location: { directory: tmpDir } },
      ],
    });
  }
  const ACTIVE_PAYLOAD = JSON.stringify({ data: { ses_running: { type: "running" } } });
  const okExec = (tmpDir) => async (args) => (args[2] === "/api/session/active" ? ACTIVE_PAYLOAD : listPayload(tmpDir));

  // Canned create payload — a valid created-session response for the same temp dir.
  function createPayload(tmpDir) {
    return JSON.stringify({
      data: {
        id: "ses_new",
        title: "New session",
        time: { created: 1000, updated: 1000 },
        location: { directory: tmpDir, projectID: "p1" },
      },
    });
  }
  // Exec that also dispatches the create call (POST /api/session) — anything
  // else goes to the list/active path.
  const okExecWithCreate = (tmpDir) => async (args) => {
    if (args[2] === "/api/session" && args[1] === "post") return createPayload(tmpDir);
    if (args[2] === "/api/session/active") return ACTIVE_PAYLOAD;
    return listPayload(tmpDir);
  };

  // Capture overlay writes: the picker box renders through process.stdout.write
  // (never the injected fake stdout) — same pattern as the help-dialog describe.
  function captureOverlay() {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
    return {
      chunks,
      restore: () => { process.stdout.write = orig; },
    };
  }

  // Bounded poll until `pred` is true (or the budget runs out — the assertion
  // in the test is what actually fails, this just gives the async chain time).
  async function waitFor(pred, tries = 100) {
    for (let i = 0; i < tries; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  test("attached session: pressing o launches opencode with that session, then returns to nav", async () => {
    const launchCalls = [];
    const { session, fakes, tmpDir } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
        opencodeExecImpl: okExec(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"));
      await sendKey(fakes, "\r"); // Enter — attach the running session
      // Attach → returnToNav (the normal "a"-flow success).
      await waitFor(() => session.getScrollState().mode === "nav");

      await sendKey(fakes, "i"); // nav → app, session still attached
      await sendKey(fakes, "o"); // launch opencode with the attached session
      await waitFor(() => launchCalls.length === 1);
    } finally {
      cap.restore();
    }

    assert.deepStrictEqual(launchCalls, [{ dir: tmpDir, sessionId: "ses_running" }]);
    assert.strictEqual(session.getScrollState().mode, "nav");
  });

  test("o with no session attached: picker opens, attach on Enter launches the picked session, then returns to nav", async () => {
    const launchCalls = [];
    const { session, fakes, tmpDir } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
        opencodeExecImpl: okExec(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "o"); // app mode, nothing attached → the picker opens
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      assert.ok(cap.chunks.join("").includes("Opencode Sessions"), "the picker box rendered");

      await sendKey(fakes, "\r"); // Enter — attach the preselected (running) session
      await waitFor(() => launchCalls.length === 1, 100);
    } finally {
      cap.restore();
    }

    assert.deepStrictEqual(launchCalls, [{ dir: tmpDir, sessionId: "ses_running" }]);
    assert.strictEqual(session.getScrollState().mode, "nav");
    assert.strictEqual(session.getScrollState().notice, "Attached to Running session");
  });

  test("o with no session attached, Esc cancels the picker: no launch fires and the flag is cleared", async () => {
    const launchCalls = [];
    const { session, fakes } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
        opencodeExecImpl: okExec(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "o"); // no session → the picker opens
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);

      await sendKey(fakes, "\x1b"); // Esc — cancel the picker, no launch
      await waitFor(() => cap.chunks.join("").includes("Running session"));
      assert.deepStrictEqual(launchCalls, [], "no launch fired on Esc cancel");

      // Drive another attach through the normal "a" flow — the pending launch
      // flag must have been consumed by the cancel, so it does NOT launch.
      await sendKey(fakes, "a"); // app mode: open the picker again
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      await sendKey(fakes, "\r"); // Enter — attach the running session
      await waitFor(() => session.getScrollState().mode === "nav");
    } finally {
      cap.restore();
    }

    assert.deepStrictEqual(launchCalls, [], "the cleared flag must not leak into the a-flow");
    assert.strictEqual(session.getScrollState().mode, "nav", "the attach returns to nav");
  });

  test("a failed launch shows the failure notice and returns to nav", async () => {
    const { session, fakes } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async () => { throw new Error("boom"); },
        opencodeExecImpl: okExec(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "o"); // no session → the picker opens
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);

      await sendKey(fakes, "\r"); // Enter — attach → the launch fires and fails
      await waitFor(() => session.getScrollState().notice !== null, 100);
    } finally {
      cap.restore();
    }

    assert.strictEqual(session.getScrollState().mode, "nav", "the session returns to nav after the failed launch");
    const notice = session.getScrollState().notice ?? "";
    assert.ok(notice.includes("Failed to launch opencode"), `notice shows the failure: ${notice}`);
  });

  test("n creates a session and launches it via the o-flow", async () => {
    const launchCalls = [];
    const { session, fakes, tmpDir } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
        opencodeExecImpl: okExecWithCreate(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "o"); // app mode, nothing attached → the picker opens
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);

      await sendKey(fakes, "n"); // create the new session → attach + launch
      await waitFor(() => launchCalls.length === 1, 100);
    } finally {
      cap.restore();
    }

    assert.deepStrictEqual(launchCalls, [{ dir: tmpDir, sessionId: "ses_new" }], "the created session is launched");
    assert.strictEqual(session.getScrollState().mode, "nav");
    assert.strictEqual(session.getScrollState().notice, "Attached to New session");
  });

  test("n creates a session in the a-flow attaches without launching", async () => {
    const launchCalls = [];
    const { session, fakes } = await makeSession({
      ioOverrides: (dir) => ({
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
        opencodeExecImpl: okExecWithCreate(dir),
      }),
    });
    await flush();

    const cap = captureOverlay();
    try {
      await sendKey(fakes, "i"); // nav → app
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);

      await sendKey(fakes, "n"); // create the new session → attach (no launch in the a-flow)
      await waitFor(() => session.getScrollState().mode === "nav", 100);
    } finally {
      cap.restore();
    }

    assert.deepStrictEqual(launchCalls, [], "no launch in the a-flow");
    assert.strictEqual(session.getScrollState().mode, "nav");
    assert.strictEqual(session.getScrollState().notice, "Attached to New session");
  });
});

describe("attached session status poll", () => {
  // Canned real-shape list payload — the same two sessions the opencode
  // launch describe uses (top-level, filtered to the temp dir).
  function listPayload(tmpDir) {
    return JSON.stringify({
      data: [
        { id: "ses_running", title: "Running session", projectID: "p1", time: { created: 1000, updated: 9000 }, location: { directory: tmpDir } },
        { id: "ses_idle", title: "Idle session", projectID: "p1", time: { created: 1000, updated: 1000 }, location: { directory: tmpDir } },
      ],
    });
  }

  // Recording exec: the picker's list/active calls plus the status poll's
  // active/permission/form/context-usage/session-record/children calls, all
  // canned. `canned`: { activePayload, permissionPayload?, formPayload?,
  // measured, updatedMs?, updatedById?, childrenPayload?, childrenError? }.
  // The session record (`GET /api/session/<id>`) carries `updatedMs`
  // (default 5 minutes before this call) and is what the banner renders as
  // the right-hand timestamp. The children fetch (`/api/session` with a
  // parentID filter) returns `childrenPayload` when given — otherwise it
  // falls through to the list payload, whose records carry no parentID, so
  // the parsed count is 0. A truthy `childrenError` rejects the call, which
  // the status poll turns into a null subagents count.
  function statusExec(tmpDir, canned, calls) {
    return async (args) => {
      const joined = args.join(" ");
      calls.push(joined);
      if (joined.includes("/context/usage")) {
        return JSON.stringify({ data: { window: { measured: canned.measured, limit: 100000 } } });
      }
      if (joined.includes("/reply")) return JSON.stringify({ ok: true });
      if (joined.includes("/permission")) return canned.permissionPayload ?? JSON.stringify({ data: [] });
      if (joined.includes("/form")) return canned.formPayload ?? JSON.stringify({ data: [] });
      // The children fetch — keyed on the parentID=<id> filter (the picker's
      // list call carries `parentID=null` and is deliberately not matched).
      if (joined.includes("parentID=") && !joined.includes("parentID=null")) {
        if (canned.childrenError) throw new Error("children fetch failed");
        if (canned.childrenPayload !== undefined) return canned.childrenPayload;
        // Fall through — the list payload's records carry no parentID, so
        // the parsed count is 0.
      }
      if (joined.includes("/api/session/active")) return canned.activePayload;
      if (joined.includes("/api/session/")) {
        const id = joined.split("/api/session/")[1]?.trim() ?? "";
        const updatedMs = canned.updatedById?.[id] ?? canned.updatedMs ?? Date.now() - 5 * 60000;
        return JSON.stringify({ data: { id, time: { created: 1000, updated: updatedMs } } });
      }
      return listPayload(tmpDir);
    };
  }

  // Capture overlay writes: the picker box renders through process.stdout.write
  // (never the injected fake stdout) — same pattern as the launch describe.
  function captureOverlay() {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
    return {
      chunks,
      restore: () => { process.stdout.write = orig; },
    };
  }

  // Bounded poll until `pred` is true (or the budget runs out — the assertion
  // in the test is what actually fails, this just gives the async chain time).
  async function waitFor(pred, tries = 100) {
    for (let i = 0; i < tries; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  }

  // Open the picker over a fresh session and attach the running session.
  // Returns the parts the test needs; the caller owns cap.restore().
  async function attachRunningSession({ activePayload, permissionPayload, formPayload, measured, statusIntervalMs = 60000, updatedMs, updatedById, childrenPayload, childrenError, intervalMs, getNow, extraIoOverrides }) {
    const calls = [];
    const { session, fakes, frames } = await makeSession({
      ioOverrides: (dir) => ({
        statusIntervalMs,
        intervalMs,
        opencodeExecImpl: statusExec(dir, { activePayload, permissionPayload, formPayload, measured, updatedMs, updatedById, childrenPayload, childrenError }, calls),
        ...(typeof getNow === "function" ? { getNow } : {}),
        ...(typeof extraIoOverrides === "function" ? extraIoOverrides(dir) : extraIoOverrides ?? {}),
      }),
    });
    await flush();
    const cap = captureOverlay();
    await sendKey(fakes, "i"); // nav → app
    await sendKey(fakes, "a"); // app mode: open the picker
    await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
    await sendKey(fakes, "\r"); // Enter — attach the preselected session
    return { session, fakes, frames, cap, calls };
  }

  test("attach fetches the status immediately — the frame carries an active status and pct", async () => {
    const { session, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      assert.strictEqual(session.getScrollState().attachedTitle, "Running session");
      assert.strictEqual(session.getScrollState().attachedContextPct, 50);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedTitle, "Running session");
      assert.strictEqual(lastFrame.attachedStatus, "active");
      assert.strictEqual(lastFrame.attachedContextPct, 50);
      assert.ok(calls.some((c) => c.includes("/context/usage")), "the poll hit context/usage");
      assert.ok(calls.some((c) => c.includes("/permission")), "permission/form are fetched for an active session");
      assert.ok(calls.some((c) => c.includes("/form")), "form is fetched for an active session");
    } finally {
      cap.restore();
    }
  });

  test("attach fetches the status immediately — the frame carries a pending status and pct", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      permissionPayload: JSON.stringify({ data: [{ id: "req_1", action: "bash", resources: ["git status"] }] }),
      measured: 25000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "pending", 100);
      assert.strictEqual(session.getScrollState().attachedTitle, "Running session");
      assert.strictEqual(session.getScrollState().attachedContextPct, 25);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedStatus, "pending");
      assert.strictEqual(lastFrame.attachedContextPct, 25);
      // The permission requests ride the same frame, matching the canned payload.
      const requests = lastFrame.permissionRequests;
      assert.strictEqual(requests.length, 1, "the frame carries the permission requests");
      assert.strictEqual(requests[0].id, "req_1");
      assert.strictEqual(requests[0].action, "bash");
      assert.deepStrictEqual(requests[0].resources, ["git status"]);
      assert.deepStrictEqual(
        session.getScrollState().pendingRequests.map((r) => ({ id: r.id, action: r.action, resources: r.resources })),
        requests.map((r) => ({ id: r.id, action: r.action, resources: r.resources })),
        "the frame and the scroll state carry the same permission requests",
      );
    } finally {
      cap.restore();
    }
  });

  test("attach fetches the status immediately — the frame carries an inactive status and pct", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      measured: 10000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "inactive", 100);
      assert.strictEqual(session.getScrollState().attachedTitle, "Running session");
      assert.strictEqual(session.getScrollState().attachedContextPct, 10);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedStatus, "inactive");
      assert.strictEqual(lastFrame.attachedContextPct, 10);
    } finally {
      cap.restore();
    }
  });

  test("the interval re-polls the status while a session is attached", async () => {
    const { session, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      statusIntervalMs: 15,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      const usageBefore = calls.filter((c) => c.includes("/context/usage")).length;
      assert.ok(usageBefore >= 1, "the immediate fetch hit context/usage");
      // Several ticks — the interval re-fires the same fetch.
      await waitFor(() => {
        const n = calls.filter((c) => c.includes("/context/usage")).length;
        return n >= usageBefore + 2;
      }, 200);
      const usageAfter = calls.filter((c) => c.includes("/context/usage")).length;
      assert.ok(usageAfter >= usageBefore + 2, `the interval re-polled: ${usageBefore} → ${usageAfter}`);
    } finally {
      cap.restore();
    }
  });

  test("the poll re-renders only when the status or the pct changes", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      statusIntervalMs: 15,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      const framesBefore = frames.length;
      // Several ticks of an unchanged payload — no re-render may happen.
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(frames.length, framesBefore, "no re-render when the poll's result is unchanged");
    } finally {
      cap.restore();
    }
  });

  test("no status fetch fires while no session is attached", async () => {
    const calls = [];
    const { fakes, frames } = await makeSession({
      ioOverrides: (dir) => ({
        statusIntervalMs: 10,
        opencodeExecImpl: statusExec(dir, { activePayload: JSON.stringify({ data: {} }), measured: 50000 }, calls),
      }),
    });
    await flush();
    await flush();
    const framesBefore = frames.length;
    await new Promise((r) => setTimeout(r, 60));
    assert.deepStrictEqual(calls, [], "no session-scoped calls happened");
    assert.strictEqual(frames.length, framesBefore, "no frames rendered while nothing is attached");
    assert.strictEqual(fakes.stdinDestroyed, false, "the session is still alive");
  });

  test("no re-render while a dialog is open", async () => {
    const { session, fakes, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      statusIntervalMs: 15,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);

      // Open the picker over the attached session — the poll must stay inert.
      await sendKey(fakes, "i"); // nav → app
      cap.chunks.length = 0;
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      const framesBefore = frames.length;
      const usageBefore = calls.filter((c) => c.includes("/context/usage")).length;
      await new Promise((r) => setTimeout(r, 60));
      assert.strictEqual(frames.length, framesBefore, "the poll never re-rendered while the picker was open");
      assert.strictEqual(calls.filter((c) => c.includes("/context/usage")).length, usageBefore, "the poll never fetched while the picker was open");
    } finally {
      cap.restore();
    }
  });

  test("session replace resets the status and pct, then re-fetches the new session", async () => {
    const { session, fakes, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      assert.strictEqual(session.getScrollState().attachedTitle, "Running session");

      // Replace the running session with the idle one via the picker.
      await sendKey(fakes, "i"); // nav → app
      cap.chunks.length = 0;
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      await sendKey(fakes, "j"); // move the selection to the idle session
      const framesBeforeReplace = frames.length;
      await sendKey(fakes, "\r"); // attach the idle session
      await waitFor(() => session.getScrollState().attachedTitle === "Idle session", 100);

      assert.ok(
        frames.slice(framesBeforeReplace).some(
          (f) => f.attachedTitle === "Idle session" && f.attachedStatus === null && f.attachedContextPct === null,
        ),
        "the reset render carried null status/pct",
      );

      await waitFor(() => session.getScrollState().attachedStatus === "inactive", 100);
      assert.strictEqual(session.getScrollState().attachedContextPct, 50, "the new session's pct landed");
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedTitle, "Idle session");
      assert.strictEqual(lastFrame.attachedStatus, "inactive");
      assert.strictEqual(lastFrame.attachedContextPct, 50);
    } finally {
      cap.restore();
    }
  });

  test("pending requests: r opens the dialog, Enter replies, Esc dismisses", async () => {
    const { session, fakes, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      permissionPayload: JSON.stringify({ data: [{ id: "req_1", action: "bash", resources: ["git status"] }] }),
      measured: 25000,
    });
    try {
      await waitFor(() => session.getScrollState().pendingRequests.length === 1, 100);

      await sendKey(fakes, "r");
      await waitFor(() => cap.chunks.join("").includes("Permission request"), 100);

      await sendKey(fakes, "\x1b"); // Esc — dialog closes
      cap.chunks.length = 0;
      await sendKey(fakes, "j"); // nav move — renders; a still-open dialog would re-render the box
      assert(!cap.chunks.join("").includes("Permission request"), "the dialog closed on Esc");
      await sendKey(fakes, "r");
      await waitFor(() => cap.chunks.join("").includes("Permission request"), 100);

      await sendKey(fakes, "\r");
      await waitFor(() => calls.some((c) => c.includes("/reply")), 100);
      const replyCall = calls.find((c) => c.includes("/reply"));
      assert.ok(replyCall.includes("/api/session/ses_running/permission/req_1/reply"), `reply call: ${replyCall}`);

      await waitFor(() => {
        const last = frames[frames.length - 1];
        return last && typeof last.notice === "string" && last.notice.includes("Replied:");
      }, 100);
      const notice = frames[frames.length - 1].notice;
      assert.ok(notice.includes("Replied: once to bash"), `notice: ${notice}`);
    } finally {
      cap.restore();
    }
  });

  test("attach with a pending form — the frame and state carry the form requests", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      formPayload: JSON.stringify({
        data: [
          {
            id: "frm_1",
            title: "Confirm deploy",
            fields: [
              { key: "environment", title: "Environment", type: "string", required: true, options: [{ value: "staging" }, { value: "prod" }] },
              { key: "notes", title: "Notes", type: "string" },
            ],
          },
          { id: "frm_2", fields: [] },
        ],
      }),
      measured: 25000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "pending", 100);
      await waitFor(() => session.getScrollState().pendingForms.length === 2, 100);
      const forms = session.getScrollState().pendingForms;
      assert.strictEqual(forms[0].kind, "form");
      assert.strictEqual(forms[0].id, "frm_1");
      assert.strictEqual(forms[0].title, "Confirm deploy");
      assert.strictEqual(forms[0].fields.length, 2);
      assert.strictEqual(forms[1].id, "frm_2");
      assert.strictEqual(forms[1].title, "Questions", "title falls back to Questions");
      const lastFrame = frames[frames.length - 1];
      assert.deepStrictEqual(
        lastFrame.formRequests.map((f) => ({ id: f.id, title: f.title, kind: f.kind })),
        forms.map((f) => ({ id: f.id, title: f.title, kind: f.kind })),
        "the frame carries the same form requests as the scroll state",
      );
    } finally {
      cap.restore();
    }
  });

  test("session replace resets pending forms alongside the requests", async () => {
    const { session, fakes, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      formPayload: JSON.stringify({ data: [{ id: "frm_1", title: "Confirm deploy", fields: [{ key: "env", title: "Environment", type: "string", options: [{ value: "staging" }] }] }] }),
      measured: 50000,
    });
    try {
      await waitFor(() => session.getScrollState().pendingForms.length === 1, 100);

      await sendKey(fakes, "i"); // nav → app
      cap.chunks.length = 0;
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      await sendKey(fakes, "j"); // move the selection to the idle session
      const framesBeforeReplace = frames.length;
      await sendKey(fakes, "\r"); // attach the idle session
      await waitFor(() => session.getScrollState().attachedTitle === "Idle session", 100);

      assert.ok(
        frames.slice(framesBeforeReplace).some((f) => f.formRequests.length === 0),
        "the reset render carried an empty form list",
      );
    } finally {
      cap.restore();
    }
  });

  test("r opens the unified list; Enter on the form row drops into the answering sub-flow and submits via replyForm", async () => {
    const { session, fakes, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      permissionPayload: JSON.stringify({ data: [{ id: "req_1", action: "bash", resources: ["git status"] }] }),
      formPayload: JSON.stringify({
        data: [
          {
            id: "frm_1",
            title: "Confirm deploy",
            fields: [
              { key: "environment", title: "Environment", type: "string", required: true, options: [{ value: "staging" }, { value: "prod" }] },
            ],
          },
        ],
      }),
      measured: 25000,
    });
    try {
      await waitFor(() => session.getScrollState().pendingRequests.length === 1 && session.getScrollState().pendingForms.length === 1, 100);

      cap.chunks.length = 0;
      await sendKey(fakes, "r");
      await waitFor(() => cap.chunks.join("").includes("form: Confirm deploy"), 100);
      const listOutput = cap.chunks.join("");
      assert.ok(listOutput.includes("Permission request"), "the box title is shown");
      assert.ok(listOutput.includes("bash"), "the permission row rendered");
      // The permission row is first, the form row second.
      assert.ok(listOutput.indexOf("bash") < listOutput.indexOf("form: Confirm deploy"), "permission rows come first");

      await sendKey(fakes, "j"); // move to the form row
      await sendKey(fakes, "\r"); // Enter — enter the answering sub-flow
      await waitFor(() => cap.chunks.join("").includes("Environment"), 100);

      await sendKey(fakes, "j"); // move onto the first option row
      await sendKey(fakes, " "); // select "staging"
      await sendKey(fakes, "\r"); // Enter — submit the answer
      await waitFor(() => calls.some((c) => c.includes("/form/frm_1/reply")), 100);
      const replyCall = calls.find((c) => c.includes("/form/frm_1/reply"));
      assert.ok(replyCall.includes("/api/session/ses_running/form/frm_1/reply"), `reply call: ${replyCall}`);

      await waitFor(() => {
        const last = frames[frames.length - 1];
        return last && typeof last.notice === "string" && last.notice.includes("Answered:");
      }, 100);
      const notice = frames[frames.length - 1].notice;
      assert.ok(notice.includes("Answered: Confirm deploy"), `notice: ${notice}`);
    } finally {
      cap.restore();
    }
  });

  test("r with a pending form, o in the list view fires the openCode hook — silent close, launch, nav mode", async () => {
    const launchCalls = [];
    const { session, fakes, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: {} }),
      formPayload: JSON.stringify({ data: [{ id: "frm_1", title: "Confirm deploy", fields: [] }] }),
      measured: 25000,
      extraIoOverrides: {
        launchOpencode: async (dirArg, sessionId) => { launchCalls.push({ dir: dirArg, sessionId }); },
      },
    });
    try {
      await waitFor(() => session.getScrollState().pendingForms.length === 1, 100);
      await sendKey(fakes, "r");
      await waitFor(() => cap.chunks.join("").includes("form: Confirm deploy"), 100);

      await sendKey(fakes, "o");
      await waitFor(() => launchCalls.length === 1, 100);
      assert.strictEqual(launchCalls[0].sessionId, "ses_running");
      assert.strictEqual(session.getScrollState().mode, "nav");
    } finally {
      cap.restore();
    }
  });

  test("attach fetches the last-updated timestamp — the frame carries the epoch", async () => {
    const { session, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      updatedMs: 1739653800000,
    });
    try {
      await waitFor(() => session.getScrollState().attachedUpdatedAt === 1739653800000, 100);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(session.getScrollState().attachedUpdatedAt, 1739653800000);
      assert.strictEqual(lastFrame.attachedUpdatedAt, 1739653800000);
      assert(calls.some((c) => c === "api get /api/session/ses_running"), "session record call made");
    } finally {
      cap.restore();
    }
  });

  test("attach with an unusable updated payload → attachedUpdatedAt stays null", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      updatedMs: 0,
    });
    try {
      // waitFor allows the poll to land; the unusable epoch degrades to null.
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(session.getScrollState().attachedUpdatedAt, null);
      assert.strictEqual(lastFrame.attachedUpdatedAt, null);
    } finally {
      cap.restore();
    }
  });

  test("session replace resets the updated epoch, then re-fetches the new session's", async () => {
    const { session, fakes, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      updatedById: { ses_running: 1739653800000, ses_idle: 1739653800001 },
    });
    try {
      await waitFor(() => session.getScrollState().attachedUpdatedAt === 1739653800000, 100);

      // Replace the running session with the idle one via the picker.
      await sendKey(fakes, "i"); // nav → app
      cap.chunks.length = 0;
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      await sendKey(fakes, "j"); // move the selection to the idle session
      const framesBeforeReplace = frames.length;
      await sendKey(fakes, "\r"); // attach the idle session
      await waitFor(() => session.getScrollState().attachedTitle === "Idle session", 100);

      assert.ok(
        frames.slice(framesBeforeReplace).some(
          (f) => f.attachedTitle === "Idle session" && f.attachedUpdatedAt === null,
        ),
        "the reset render carried a null updated epoch",
      );

      await waitFor(() => typeof session.getScrollState().attachedUpdatedAt === "number" && session.getScrollState().attachedUpdatedAt > 0, 100);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedUpdatedAt, session.getScrollState().attachedUpdatedAt);
      assert.strictEqual(session.getScrollState().attachedUpdatedAt, 1739653800001, "the new session's record landed");
    } finally {
      cap.restore();
    }
  });

  test("the banner timestamp ticks on a minute rollover even when the session is idle", async () => {
    // Constant clock on a short interval — the refresh throttle skips the
    // 60s wait by using a small intervalMs, and the poll guard compares the
    // formatted text against the same seam the render path uses, so advancing
    // the clock re-renders.
    let now = Date.now() - 60 * 1000; // anchored one minute ago
    const epoch = now - 30 * 1000; // 30s ago → "just now"
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      statusIntervalMs: 10,
      intervalMs: 100,
      updatedMs: epoch,
      getNow: () => now,
    });
    try {
      await waitFor(() => session.getScrollState().attachedUpdatedAt === epoch, 500);
      // Nothing changed — no re-render.
      await new Promise((r) => setTimeout(r, 50));
      const framesBefore = frames.length;
      await new Promise((r) => setTimeout(r, 50));
      assert.strictEqual(frames.length, framesBefore, "no re-render while the text is unchanged");

      // Advance the clock past the minute boundary — the text changes.
      now += 30 * 1000 + 1000;
      await waitFor(() => frames[frames.length - 1]?.now === now, 500);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.now, now, "the re-render used the advanced clock");
      assert.strictEqual(lastFrame.attachedUpdatedAt, epoch, "the epoch is unchanged");
    } finally {
      cap.restore();
    }
  });

  test("attach with canned children — the frame carries the active children count", async () => {
    const { session, frames, cap, calls } = await attachRunningSession({
      activePayload: JSON.stringify({
        data: {
          ses_running: { type: "running" },
          child_active_1: { type: "running" },
          child_active_3: { type: "running" },
        },
      }),
      measured: 50000,
      childrenPayload: JSON.stringify({
        data: [
          { id: "child_active_1", parentID: "ses_running" },
          { id: "child_idle", parentID: "ses_running" },
          { id: "child_active_3", parentID: "ses_running" },
          { id: "child_other", parentID: "ses_idle" },
        ],
      }),
    });
    try {
      await waitFor(() => session.getScrollState().attachedSubagents === 2, 100);
      assert.strictEqual(session.getScrollState().attachedSubagents, 2, "the running children count landed");
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedSubagents, 2, "the last frame carries the count");
      assert.ok(calls.some((c) => c.includes("parentID=ses_running")), "the children fetch was made");
    } finally {
      cap.restore();
    }
  });

  test("session replace resets the subagent count, then the new session's count lands", async () => {
    const { session, fakes, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({
        data: {
          ses_running: { type: "running" },
          child_active_1: { type: "running" },
        },
      }),
      measured: 50000,
      childrenPayload: JSON.stringify({
        data: [
          { id: "child_active_1", parentID: "ses_running" },
          { id: "child_idle", parentID: "ses_running" },
        ],
      }),
    });
    try {
      await waitFor(() => session.getScrollState().attachedSubagents === 1, 100);
      assert.strictEqual(session.getScrollState().attachedTitle, "Running session");

      // Replace the running session with the idle one via the picker.
      await sendKey(fakes, "i"); // nav → app
      cap.chunks.length = 0;
      await sendKey(fakes, "a"); // app mode: open the picker
      await waitFor(() => cap.chunks.join("").includes("Running session"), 100);
      await sendKey(fakes, "j"); // move the selection to the idle session
      const framesBeforeReplace = frames.length;
      await sendKey(fakes, "\r"); // attach the idle session
      await waitFor(() => session.getScrollState().attachedTitle === "Idle session", 100);

      assert.ok(
        frames.slice(framesBeforeReplace).some(
          (f) => f.attachedTitle === "Idle session" && f.attachedSubagents === null,
        ),
        "the reset render carried a null subagent count",
      );

      // The new session's children call returns the same canned payload, but
      // the records carry parentID "ses_running" — no records match
      // parentID "ses_idle", so the count lands as 0.
      await waitFor(() => session.getScrollState().attachedSubagents === 0, 100);
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedTitle, "Idle session");
      assert.strictEqual(lastFrame.attachedSubagents, 0, "the new session's count landed");
    } finally {
      cap.restore();
    }
  });

  test("children fetch rejected — the subagent count stays null", async () => {
    const { session, frames, cap } = await attachRunningSession({
      activePayload: JSON.stringify({ data: { ses_running: { type: "running" } } }),
      measured: 50000,
      childrenError: true,
    });
    try {
      await waitFor(() => session.getScrollState().attachedStatus === "active", 100);
      assert.strictEqual(session.getScrollState().attachedSubagents, null, "no count without a fulfilled children fetch");
      const lastFrame = frames[frames.length - 1];
      assert.strictEqual(lastFrame.attachedSubagents, null, "the last frame carries no count");
    } finally {
      cap.restore();
    }
  });
});
