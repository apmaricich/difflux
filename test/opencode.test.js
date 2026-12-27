import { describe, test } from "node:test";
import assert from "node:assert";
import { EventEmitter } from "node:events";
import path from "node:path";
import { parseSessions, listSessions, sendPrompt, createOpencodeSession, launchOpencode, parsePermissionRequests, parseContextUsage, parseSessionUpdated, getSessionStatus, parsePermissionRequestList, parseSubagentCount, replyToPermission, parseFormList, replyToForm } from "../src/opencode.js";

// A realistic payload in the shape captured from `opencode api get /api/session`:
// { data: [ ... ] } with top-level sessions (no parentID) and child sessions.
function makePayload(overrides = {}) {
  const data = overrides.data ?? [
    // Top-level, current project, newest.
    {
      id: "ses_top_new",
      projectID: "p1",
      agent: "build",
      time: { created: 1000, updated: 5000, busy: 1000 },
      title: "Keyboard shortcut modes design",
      location: { directory: "/Users/apmaricich/Code/difflux" },
    },
    // Child session — must be filtered out of the top-level list by default.
    {
      id: "ses_child_1",
      parentID: "ses_top_new",
      projectID: "p1",
      agent: "code",
      time: { created: 2000, updated: 6000 },
      title: "Selection mode implementation",
      location: { directory: "/Users/apmaricich/Code/difflux" },
    },
    // Top-level, different project — must be filtered out by the directory.
    {
      id: "ses_other_project",
      projectID: "p2",
      agent: "build",
      time: { created: 3000, updated: 7000 },
      title: "Task 30 implementation plan",
      location: { directory: "/Users/apmaricich/Code/Pier" },
    },
    // Top-level, current project, but no title.
    {
      id: "ses_untitled",
      projectID: "p1",
      agent: "build",
      time: { created: 4000, updated: 4000 },
      title: "",
      location: { directory: "/Users/apmaricich/Code/difflux" },
    },
    // Top-level, current project, missing location — no directory filter match.
    {
      id: "ses_no_location",
      projectID: "p1",
      agent: "build",
      time: { created: 5000, updated: 8000 },
      title: "No location",
    },
  ];
  return JSON.stringify({ data });
}

const CURRENT_DIR = "/Users/apmaricich/Code/difflux";

function makePayloadWith(sessions) {
  return JSON.stringify({ data: sessions });
}

describe("parseSessions", () => {
  test("maps the real API payload shape: top-level sessions, children dropped", () => {
    const sessions = parseSessions(makePayload(), new Set(["ses_top_new"]), { directory: CURRENT_DIR });
    // Child session is dropped (not top-level); the rest are kept.
    assert.deepStrictEqual(
      sessions.map((s) => s.id),
      ["ses_top_new", "ses_untitled"],
      "only top-level sessions for the current directory survive",
    );
    // Missing location: dropped (no way to resolve the directory).
    assert(!sessions.some((s) => s.id === "ses_no_location"), "sessions without a location are dropped");
    // The different-project session is dropped.
    assert(!sessions.some((s) => s.id === "ses_other_project"), "sessions from other projects are dropped");
  });

  test("directory filter: resolves both sides (trailing slash ignored)", () => {
    const payload = makePayloadWith([
      { id: "ses_a", parentID: null, time: { updated: 100 }, title: "A", location: { directory: "/Users/apmaricich/Code/difflux/" } },
      { id: "ses_b", parentID: null, time: { updated: 100 }, title: "B", location: { directory: "/Users/apmaricich/Code/diffluxU" } },
      { id: "ses_c", parentID: null, time: { updated: 100 }, title: "C", location: { directory: "/Users/apmaricich/Code/difflux" } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: "/Users/apmaricich/Code/difflux" });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_a", "ses_c"], "trailing-slash path resolves to the same directory; partial paths do not");
  });

  test("directory option is optional: no directory keeps all top-level sessions", () => {
    const sessions = parseSessions(makePayload(), new Set());
    assert(sessions.some((s) => s.id === "ses_other_project"), "other-project sessions survive without a filter");
    assert(sessions.some((s) => s.id === "ses_untitled"), "current-project sessions survive");
  });

  test("running sessions come first regardless of recency; updated-desc within groups", () => {
    const payload = makePayloadWith([
      { id: "ses_old_running", time: { updated: 1000 }, title: "old, running", location: { directory: CURRENT_DIR } },
      { id: "ses_new_idle", time: { updated: 9999 }, title: "new, idle", location: { directory: CURRENT_DIR } },
      { id: "ses_mid_idle", time: { updated: 5000 }, title: "mid, idle", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(["ses_old_running"]), { directory: CURRENT_DIR });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_old_running", "ses_new_idle", "ses_mid_idle"], "running wins over recency; idle sessions sort newest-first");
    assert.strictEqual(sessions[0].running, true);
    assert.strictEqual(sessions[1].running, false);
  });

  test("sort is stable within groups (equal updated keeps input order)", () => {
    const payload = makePayloadWith([
      { id: "ses_a", time: { updated: 5000 }, title: "A", location: { directory: CURRENT_DIR } },
      { id: "ses_b", time: { updated: 5000 }, title: "B", location: { directory: CURRENT_DIR } },
      { id: "ses_c", time: { updated: 5000 }, title: "C", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: CURRENT_DIR });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_a", "ses_b", "ses_c"], "equal updated keeps input order");
  });

  test("missing or non-finite updated values sort as 0 (last in the idle group)", () => {
    const payload = makePayloadWith([
      { id: "ses_missing_time", title: "missing", location: { directory: CURRENT_DIR } },
      { id: "ses_zero_time", time: {}, title: "zero", location: { directory: CURRENT_DIR } },
      { id: "ses_new", time: { updated: 100 }, title: "new", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: CURRENT_DIR });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_new", "ses_missing_time", "ses_zero_time"], "existing updated values first, then the 0-valued");
  });

  test("missing title falls back to '(untitled)'", () => {
    const payload = makePayloadWith([
      { id: "ses_no_title", time: { updated: 100 }, location: { directory: CURRENT_DIR } },
      { id: "ses_empty_title", time: { updated: 100 }, title: "   ", location: { directory: CURRENT_DIR } },
      { id: "ses_good", time: { updated: 100 }, title: "Good title", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: CURRENT_DIR });
    assert.strictEqual(sessions.find((s) => s.id === "ses_no_title").title, "(untitled)");
    assert.strictEqual(sessions.find((s) => s.id === "ses_empty_title").title, "(untitled)", "whitespace-only titles fall back too");
    assert.strictEqual(sessions.find((s) => s.id === "ses_good").title, "Good title");
  });

  test("running defaults to false when activeIds is missing or empty", () => {
    const payload = makePayloadWith([
      { id: "ses_a", time: { updated: 100 }, title: "A", location: { directory: CURRENT_DIR } },
    ]);
    const fromMissing = parseSessions(payload, undefined, { directory: CURRENT_DIR });
    assert.strictEqual(fromMissing[0].running, false, "missing activeIds -> running: false");
    const fromEmpty = parseSessions(payload, new Set(), { directory: CURRENT_DIR });
    assert.strictEqual(fromEmpty[0].running, false, "empty activeIds -> running: false");
    const fromArray = parseSessions(payload, ["ses_a"], { directory: CURRENT_DIR });
    assert.strictEqual(fromArray[0].running, true, "array activeIds marks the session running");
  });

  test("malformed payloads and empty data degrade to []", () => {
    // Missing data object.
    assert.deepStrictEqual(parseSessions(JSON.stringify({ something: 1 }), []), []);
    // data is not an array.
    assert.deepStrictEqual(parseSessions(JSON.stringify({ data: "nope" }), []), []);
    // Empty data array.
    assert.deepStrictEqual(parseSessions(JSON.stringify({ data: [] }), []), []);
    // Entries missing a usable id are dropped.
    assert.deepStrictEqual(parseSessions(JSON.stringify({ data: [{ title: "no id" }, { id: "" }] }), []), []);
    // Non-object entries are dropped.
    assert.deepStrictEqual(parseSessions(JSON.stringify({ data: ["x", null, 42] }), []), []);
    // A bare top-level array is also accepted.
    const bare = parseSessions(JSON.stringify([{ id: "ses_x", time: { updated: 1 }, title: "X", location: { directory: CURRENT_DIR } }]), []);
    assert.deepStrictEqual(bare.map((s) => s.id), ["ses_x"]);
  });

  test("invalid JSON throws a clean Error; empty input degrades to []", () => {
    assert.throws(() => parseSessions("not json at all", []), (err) => {
      assert.strictEqual(err.name, "Error");
      assert.match(err.message, /Invalid JSON/);
      return true;
    });
    assert.deepStrictEqual(parseSessions("", []), [], "empty input is []");
    assert.deepStrictEqual(parseSessions(undefined, []), [], "undefined is []");
  });

  test("limit trims the sorted list to the last N entries", () => {
    const payload = makePayloadWith([
      { id: "ses_1", time: { updated: 1000 }, title: "1", location: { directory: CURRENT_DIR } },
      { id: "ses_2", time: { updated: 2000 }, title: "2", location: { directory: CURRENT_DIR } },
      { id: "ses_3", time: { updated: 3000 }, title: "3", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: CURRENT_DIR, limit: 2 });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_3", "ses_2"], "newest first, trimmed to the limit");
  });

  test("parentID option selects exactly that parent's children", () => {
    const payload = makePayloadWith([
      { id: "ses_top", time: { updated: 100 }, title: "top", location: { directory: CURRENT_DIR } },
      { id: "ses_child", parentID: "ses_top", time: { updated: 200 }, title: "child", location: { directory: CURRENT_DIR } },
      { id: "ses_child_other_parent", parentID: "ses_other", time: { updated: 300 }, title: "other child", location: { directory: CURRENT_DIR } },
    ]);
    const sessions = parseSessions(payload, new Set(), { directory: CURRENT_DIR, parentID: "ses_top" });
    assert.deepStrictEqual(sessions.map((s) => s.id), ["ses_child"], "only the matching parent's children survive");
  });
});

describe("listSessions", () => {
  function makeExec({ listOutput, activeOutput, listError, activeError, calls } = {}) {
    return async (args) => {
      calls.push(args.join(" "));
      const joined = args.join(" ");
      if (joined.includes("/api/session/active")) {
        if (activeError) throw activeError;
        return activeOutput ?? JSON.stringify({ data: {} });
      }
      if (listError) throw listError;
      return listOutput ?? makePayloadWith([
        { id: "ses_a", time: { updated: 100 }, title: "A", location: { directory: CURRENT_DIR } },
      ]);
    };
  }

  test("fetches list and active sessions in parallel and merges running flags", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      listOutput: makePayloadWith([
        { id: "ses_running", time: { updated: 100 }, title: "Running", location: { directory: CURRENT_DIR } },
        { id: "ses_idle", time: { updated: 200 }, title: "Idle", location: { directory: CURRENT_DIR } },
      ]),
      activeOutput: JSON.stringify({ data: { ses_running: { type: "running" } } }),
    });
    const sessions = await listSessions({ directory: CURRENT_DIR, execImpl });
    // Both calls were made, in parallel-ish sequence.
    assert(calls.some((c) => c.includes("/api/session") && !c.includes("/api/session/active")), "list endpoint called");
    assert(calls.some((c) => c.includes("/api/session/active")), "active endpoint called");
    assert.strictEqual(sessions.find((s) => s.id === "ses_running").running, true);
    assert.strictEqual(sessions.find((s) => s.id === "ses_idle").running, false);
  });

  test("a failing list call throws a clean Error", async () => {
    const calls = [];
    const execImpl = makeExec({ calls, listError: new Error("connection refused") });
    await assert.rejects(
      () => listSessions({ directory: CURRENT_DIR, execImpl }),
      (err) => {
        assert.strictEqual(err.name, "Error");
        assert.match(err.message, /Failed to list opencode sessions/);
        assert.match(err.message, /connection refused/);
        return true;
      },
    );
  });

  test("a failing active-sessions call degrades to running:false and still resolves", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeError: new Error("active endpoint broken"),
      listOutput: makePayloadWith([
        { id: "ses_a", time: { updated: 100 }, title: "A", location: { directory: CURRENT_DIR } },
      ]),
    });
    const sessions = await listSessions({ directory: CURRENT_DIR, execImpl });
    assert.strictEqual(sessions.length, 1);
    assert.strictEqual(sessions[0].running, false, "active failure degrades to running:false");
    assert.ok(calls.some((c) => c.includes("/api/session/active")), "active endpoint was still called");
  });

  test("an unparseable list payload throws a clean Error", async () => {
    const calls = [];
    const execImpl = makeExec({ calls, listOutput: "definitely not json" });
    await assert.rejects(
      () => listSessions({ directory: CURRENT_DIR, execImpl }),
      (err) => {
        assert.match(err.message, /Failed to list opencode sessions/);
        return true;
      },
    );
  });
});

describe("sendPrompt", () => {
  test("success path — POSTs the prompt with the JSON body as one argv element", async () => {
    const calls = [];
    const execImpl = async (args) => { calls.push(args); return ""; };
    await sendPrompt("ses_123", "hello world", { execImpl });
    assert.strictEqual(calls.length, 1);
    const args = calls[0];
    assert.deepStrictEqual([...args], ["api", "post", "/api/session/ses_123/prompt", "--data", JSON.stringify({ text: "hello world" })]);
    assert.deepStrictEqual(JSON.parse(args[4]), { text: "hello world" }, "the JSON rides as one argv element");
  });

  test("failure path — rejects with a clean 'Failed to send prompt: <detail>' Error", async () => {
    const calls = [];
    const execImpl = async (args) => { calls.push(args); throw new Error("connection refused"); };
    await assert.rejects(
      () => sendPrompt("ses_123", "hi", { execImpl }),
      (err) => {
        assert.strictEqual(err.name, "Error");
        assert.match(err.message, /Failed to send prompt: connection refused/);
        return true;
      },
    );
    assert.strictEqual(calls.length, 1, "the CLI was called once");
  });

  test("a non-Error throw from the CLI still rejects with a clean Error", async () => {
    const execImpl = async () => Promise.reject("plain string rejection");
    await assert.rejects(
      () => sendPrompt("ses_123", "hi", { execImpl }),
      (err) => {
        assert.match(err.message, /Failed to send prompt: /);
        return true;
      },
    );
  });

  test("missing/empty session id or text rejects without calling execImpl", async () => {
    let called = 0;
    const execImpl = async () => { called++; return ""; };
    await assert.rejects(() => sendPrompt("", "hi", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt("   ", "hi", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt(null, "hi", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt(undefined, "hi", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt("ses_123", "", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt("ses_123", "   ", { execImpl }), /Cannot send prompt/);
    await assert.rejects(() => sendPrompt("ses_123", null, { execImpl }), /Cannot send prompt/);
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });
});

describe("createOpencodeSession", () => {
  const DIR = "/tmp/difflux-create-test";

  test("success path — POSTs location only (no title key) and resolves { id, title }", async () => {
    const calls = [];
    const execImpl = async (args) => {
      calls.push(args);
      return JSON.stringify({ data: { id: "ses_new", title: "New session" } });
    };
    const result = await createOpencodeSession({ directory: DIR, execImpl });
    assert.deepStrictEqual(result, { id: "ses_new", title: "New session" });
    assert.strictEqual(calls.length, 1);
    const args = calls[0];
    assert.deepStrictEqual([...args], [
      "api", "post", "/api/session",
      "--data", JSON.stringify({ location: { directory: path.resolve(DIR) } }),
    ]);
    const body = JSON.parse(args[4]);
    assert.deepStrictEqual(body, { location: { directory: path.resolve(DIR) } });
    assert.ok(!("title" in body), "no title key is sent");
  });

  test("a bare (non-{data}) response is tolerated", async () => {
    const calls = [];
    const execImpl = async (args) => {
      calls.push(args);
      return JSON.stringify({ id: "ses_bare", title: "Bare" });
    };
    const result = await createOpencodeSession({ directory: DIR, execImpl });
    assert.deepStrictEqual(result, { id: "ses_bare", title: "Bare" });
    assert.strictEqual(calls.length, 1);
  });

  test("a response missing a usable id rejects", async () => {
    const execImpl = async () => JSON.stringify({ data: { title: "no id" } });
    await assert.rejects(
      () => createOpencodeSession({ directory: DIR, execImpl }),
      (err) => {
        assert.match(err.message, /response is missing a session id/);
        return true;
      },
    );
  });

  test("an invalid JSON payload rejects with /invalid payload/", async () => {
    const execImpl = async () => "definitely not json";
    await assert.rejects(
      () => createOpencodeSession({ directory: DIR, execImpl }),
      (err) => {
        assert.match(err.message, /invalid payload/);
        return true;
      },
    );
  });

  test("an exec failure rejects with /Failed to create session/", async () => {
    const execImpl = async () => { throw new Error("connection refused"); };
    await assert.rejects(
      () => createOpencodeSession({ directory: DIR, execImpl }),
      (err) => {
        assert.match(err.message, /Failed to create session: connection refused/);
        return true;
      },
    );
  });

  test("a missing/blank directory rejects without calling execImpl", async () => {
    let called = 0;
    const execImpl = async () => { called++; return "{}"; };
    await assert.rejects(() => createOpencodeSession({ directory: "", execImpl }), /directory is required/);
    await assert.rejects(() => createOpencodeSession({ directory: "   ", execImpl }), /directory is required/);
    await assert.rejects(() => createOpencodeSession({ directory: undefined, execImpl }), /directory is required/);
    await assert.rejects(() => createOpencodeSession({ directory: null, execImpl }), /directory is required/);
    await assert.rejects(() => createOpencodeSession({ directory: 42, execImpl }), /directory is required/);
    await assert.rejects(() => createOpencodeSession({ execImpl }), /directory is required/);
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });

  test("a missing title falls back to '(untitled)'", async () => {
    const execImpl = async () => JSON.stringify({ data: { id: "ses_untitled" } });
    const result = await createOpencodeSession({ directory: DIR, execImpl });
    assert.deepStrictEqual(result, { id: "ses_untitled", title: "(untitled)" });
    const execImplBlank = async () => JSON.stringify({ data: { id: "ses_blank", title: "   " } });
    const blank = await createOpencodeSession({ directory: DIR, execImpl: execImplBlank });
    assert.deepStrictEqual(blank, { id: "ses_blank", title: "(untitled)" });
  });
});

describe("launchOpencode", () => {
  test("spawns opencode with --session <id>; stdio inherit; cwd is currentDir", async () => {
    const calls = [];
    const fakeChild = new EventEmitter();
    const spawnImpl = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return fakeChild;
    };
    const promise = launchOpencode(CURRENT_DIR, "ses_abc123", { spawnImpl });
    // The spawn happens synchronously inside the promise executor.
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].cmd, "opencode");
    assert.deepStrictEqual([...calls[0].args], ["--session", "ses_abc123"]);
    assert.strictEqual(calls[0].opts.stdio, "inherit");
    assert.strictEqual(calls[0].opts.cwd, CURRENT_DIR);
    fakeChild.emit("close", 0);
    const code = await promise;
    assert.strictEqual(code, 0);
  });

  test("missing / blank / non-string session id rejects without spawning", async () => {
    let called = 0;
    const spawnImpl = () => { called++; throw new Error("should not be called"); };
    await assert.rejects(() => launchOpencode(CURRENT_DIR, undefined, { spawnImpl }), /session id is required/);
    await assert.rejects(() => launchOpencode(CURRENT_DIR, "  ", { spawnImpl }), /session id is required/);
    await assert.rejects(() => launchOpencode(CURRENT_DIR, 42, { spawnImpl }), /session id is required/);
    assert.strictEqual(called, 0, "spawnImpl is never called for validation failures");
  });

  test("an 'error' event rejects with the error as-is", async () => {
    const fakeChild = new EventEmitter();
    const spawnImpl = () => fakeChild;
    const boom = new Error("boom");
    const promise = launchOpencode(CURRENT_DIR, "ses_abc123", { spawnImpl });
    const expectation = assert.rejects(promise, (err) => {
      assert.strictEqual(err, boom, "the rejection is the child error as-is");
      assert.match(err.message, /boom/);
      return true;
    });
    fakeChild.emit("error", boom);
    await expectation;
  });

  test("a close followed by an error settles once (resolves with the close code)", async () => {
    const fakeChild = new EventEmitter();
    const spawnImpl = () => fakeChild;
    const promise = launchOpencode(CURRENT_DIR, "ses_abc123", { spawnImpl });
    fakeChild.emit("close", 0);
    fakeChild.emit("error", new Error("late error"));
    const code = await promise;
    assert.strictEqual(code, 0, "resolved with the close code; the later error was ignored");
  });

  test("a synchronous spawn throw flattens into a rejection", async () => {
    const spawnImpl = () => { throw new Error("sync boom"); };
    await assert.rejects(
      () => launchOpencode(CURRENT_DIR, "ses_abc123", { spawnImpl }),
      (err) => {
        assert.match(err.message, /sync boom/);
        return true;
      },
    );
  });

  test("a close with a null code (signal exit) resolves with null", async () => {
    const fakeChild = new EventEmitter();
    const spawnImpl = () => fakeChild;
    const promise = launchOpencode(CURRENT_DIR, "ses_abc123", { spawnImpl });
    fakeChild.emit("close", null);
    const code = await promise;
    assert.strictEqual(code, null);
  });
});

describe("parsePermissionRequests", () => {
  test("a non-empty data array → true", () => {
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ data: [{ id: "req_1" }] })), true);
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ data: ["req_1", "req_2"] })), true);
  });

  test("an empty data array → false", () => {
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ data: [] })), false);
  });

  test("malformed JSON / empty input → false", () => {
    assert.strictEqual(parsePermissionRequests("not json at all"), false);
    assert.strictEqual(parsePermissionRequests(""), false);
    assert.strictEqual(parsePermissionRequests(undefined), false);
    assert.strictEqual(parsePermissionRequests(null), false);
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ something: 1 })), false);
  });

  test("a bare-array payload → true (non-empty) / false (empty)", () => {
    assert.strictEqual(parsePermissionRequests(JSON.stringify([{ id: "req_1" }])), true);
    assert.strictEqual(parsePermissionRequests(JSON.stringify([])), false);
  });

  test("a non-array data payload → false", () => {
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ data: "nope" })), false);
    assert.strictEqual(parsePermissionRequests(JSON.stringify({ data: { id: "req_1" } })), false);
  });
});

describe("parseContextUsage", () => {
  test("computes round(measured / limit * 100) from window.measured / window.limit", () => {
    const json = JSON.stringify({
      data: { sessionID: "ses_x", estimatedTotal: 101490, window: { measured: 101490, limit: 200000 } },
    });
    assert.strictEqual(parseContextUsage(json), 51); // round(101490 / 200000 * 100) = 51
  });

  test("clamps >100 and <0", () => {
    const over = JSON.stringify({ data: { window: { measured: 300000, limit: 200000 } } });
    assert.strictEqual(parseContextUsage(over), 100);
    const under = JSON.stringify({ data: { window: { measured: -50000, limit: 200000 } } });
    assert.strictEqual(parseContextUsage(under), 0);
  });

  test("missing data / missing window → null", () => {
    assert.strictEqual(parseContextUsage(JSON.stringify({ something: 1 })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { sessionID: "ses_x" } })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: {} })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { window: "nope" } })), null);
  });

  test("window.limit <= 0, missing or non-numeric → null", () => {
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { window: { measured: 1, limit: 0 } } })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { window: { measured: 1, limit: -1 } } })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { window: { measured: 1, limit: "abc" } } })), null);
    assert.strictEqual(parseContextUsage(JSON.stringify({ data: { window: { measured: 1 } } })), null);
  });

  test("malformed JSON / empty input → null", () => {
    assert.strictEqual(parseContextUsage("definitely not json"), null);
    assert.strictEqual(parseContextUsage(""), null);
    assert.strictEqual(parseContextUsage(undefined), null);
    assert.strictEqual(parseContextUsage(null), null);
  });
});

describe("parseSessionUpdated", () => {
  test("parses time.updated from the documented { data: { time: { updated } } } shape", () => {
    const json = JSON.stringify({ data: { id: "ses_1", time: { created: 1000, updated: 1739653800000, busy: 1000 } } });
    assert.strictEqual(parseSessionUpdated(json), 1739653800000);
  });

  test("tolerates a bare session record", () => {
    const json = JSON.stringify({ id: "ses_1", time: { updated: 1739653800000 } });
    assert.strictEqual(parseSessionUpdated(json), 1739653800000);
  });

  test("floors fractional values and accepts numeric strings", () => {
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: 1739653800000.9 } } })), 1739653800000);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: "1739653800000" } } })), 1739653800000);
  });

  test("missing/malformed payloads → null", () => {
    assert.strictEqual(parseSessionUpdated("definitely not json"), null);
    assert.strictEqual(parseSessionUpdated(""), null);
    assert.strictEqual(parseSessionUpdated(undefined), null);
    assert.strictEqual(parseSessionUpdated(null), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ something: 1 })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: "nope" })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: "nope" } })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { created: 1000 } } })), null);
  });

  test("non-finite, non-positive or non-numeric updated → null", () => {
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: 0 } } })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: -1 } } })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: "abc" } } })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: null } } })), null);
    assert.strictEqual(parseSessionUpdated(JSON.stringify({ data: { time: { updated: {} } } })), null);
  });
});

describe("parsePermissionRequestList", () => {
  test("wrapped { data: [...] } payload parses, order preserved", () => {
    const list = parsePermissionRequestList(JSON.stringify({
      data: [
        { id: "req_1", action: "tool", resources: ["src/a.js", "src/b.js"] },
        { id: "req_2", action: "deploy", resources: [], message: "ship it" },
      ],
    }));
    assert.deepStrictEqual(list, [
      { id: "req_1", action: "tool", resources: ["src/a.js", "src/b.js"] },
      { id: "req_2", action: "deploy", resources: [], message: "ship it" },
    ], "both entries parsed in order with message kept on the one that has it");
  });

  test("bare-array payload parses", () => {
    const list = parsePermissionRequestList(JSON.stringify([
      { id: "req_1", action: "tool", resources: ["src/a.js"] },
    ]));
    assert.deepStrictEqual(list, [
      { id: "req_1", action: "tool", resources: ["src/a.js"] },
    ]);
  });

  test("malformed JSON / non-array data / missing data → []", () => {
    assert.deepStrictEqual(parsePermissionRequestList("definitely not json"), []);
    assert.deepStrictEqual(parsePermissionRequestList(""), []);
    assert.deepStrictEqual(parsePermissionRequestList(undefined), []);
    assert.deepStrictEqual(parsePermissionRequestList(null), []);
    assert.deepStrictEqual(parsePermissionRequestList(JSON.stringify({ data: "nope" })), []);
    assert.deepStrictEqual(parsePermissionRequestList(JSON.stringify({ data: 42 })), []);
    assert.deepStrictEqual(parsePermissionRequestList(JSON.stringify({ data: [1, 2, 3] })), [], "non-object entries are dropped");
    assert.deepStrictEqual(parsePermissionRequestList(JSON.stringify({ data: [{ id: "req_1" }], extra: true })), [
      { id: "req_1", action: "unknown", resources: [] },
    ], "extra keys are ignored");
  });

  test("entries missing an id are dropped", () => {
    const list = parsePermissionRequestList(JSON.stringify({
      data: [
        { action: "tool", resources: ["src/a.js"] },
        { id: "   ", action: "tool", resources: ["src/a.js"] },
        { id: 42, action: "tool", resources: ["src/a.js"] },
        { id: "req_2", action: "tool", resources: ["src/b.js"] },
      ],
    }));
    assert.deepStrictEqual(list, [
      { id: "req_2", action: "tool", resources: ["src/b.js"] },
    ], "only entries with a trimmed, non-empty string id survive");
  });

  test("action normalization: missing/empty/non-string → unknown", () => {
    const list = parsePermissionRequestList(JSON.stringify({
      data: [
        { id: "req_1", resources: [] },
        { id: "req_2", action: "   ", resources: [] },
        { id: "req_3", action: 42, resources: [] },
        { id: "req_4", action: "  tool  ", resources: [] },
      ],
    }));
    assert.deepStrictEqual(list, [
      { id: "req_1", action: "unknown", resources: [] },
      { id: "req_2", action: "unknown", resources: [] },
      { id: "req_3", action: "unknown", resources: [] },
      { id: "req_4", action: "tool", resources: [] },
    ], "missing/empty/non-string actions normalize to unknown; a trimmed action is kept");
  });

  test("resources filtering: non-array → [], non-string entries dropped, blanks dropped, order preserved", () => {
    const list = parsePermissionRequestList(JSON.stringify({
      data: [
        { id: "req_1", action: "tool", resources: "nope" },
        { id: "req_2", action: "tool", resources: ["a", 1, "  b  ", "", null, "c"] },
        { id: "req_3", action: "tool" },
      ],
    }));
    assert.deepStrictEqual(list, [
      { id: "req_1", action: "tool", resources: [] },
      { id: "req_2", action: "tool", resources: ["a", "b", "c"] },
      { id: "req_3", action: "tool", resources: [] },
    ], "non-string/blank entries dropped in order; missing array degrades to []");
  });

  test("message normalization: blank/non-string omitted entirely", () => {
    const list = parsePermissionRequestList(JSON.stringify({
      data: [
        { id: "req_1", action: "tool", resources: [], message: "   " },
        { id: "req_2", action: "tool", resources: [], message: 42 },
        { id: "req_3", action: "tool", resources: [], message: "  hello  " },
      ],
    }));
    assert.deepStrictEqual(list, [
      { id: "req_1", action: "tool", resources: [] },
      { id: "req_2", action: "tool", resources: [] },
      { id: "req_3", action: "tool", resources: [], message: "hello" },
    ], "blank/non-string messages are omitted; a trimmed message is kept");
    assert(!("message" in list[0]) && !("message" in list[1]), "message key omitted entirely when absent");
  });
});

describe("parseSubagentCount", () => {
  test("bare-array payload: counts only records whose parentID is the parent and whose id is active", () => {
    const count = parseSubagentCount(
      JSON.stringify([
        { id: "ses_child_1", parentID: "ses_parent" },
        { id: "ses_child_2", parentID: "ses_parent" },
        { id: "ses_child_3", parentID: "ses_parent" },
      ]),
      new Set(["ses_child_1", "ses_child_3"]),
      "ses_parent",
    );
    assert.strictEqual(count, 2, "both active children are counted");
  });

  test("data-array payload: the { data: [...] } shape parses the same way", () => {
    const count = parseSubagentCount(
      JSON.stringify({
        data: [
          { id: "ses_child_1", parentID: "ses_parent" },
          { id: "ses_child_2", parentID: "ses_parent" },
        ],
      }),
      ["ses_child_2"],
      "ses_parent",
    );
    assert.strictEqual(count, 1, "the one active child is counted");
  });

  test("parentID exact-match filter: records with a different parentID are excluded; blank parentID is excluded", () => {
    const count = parseSubagentCount(
      JSON.stringify({
        data: [
          { id: "ses_child_1", parentID: "ses_parent" },
          { id: "ses_child_2", parentID: "ses_other_parent" },
          { id: "ses_child_3", parentID: "  " },
          { id: "ses_child_4" },
        ],
      }),
      new Set(["ses_child_1", "ses_child_2", "ses_child_3", "ses_child_4"]),
      "ses_parent",
    );
    assert.strictEqual(count, 1, "only the record with the exact parentID is counted");
  });

  test("activeIds as a Set and as an array of strings", () => {
    const payload = JSON.stringify({
      data: [
        { id: "ses_child_1", parentID: "ses_parent" },
        { id: "ses_child_2", parentID: "ses_parent" },
      ],
    });
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), "ses_parent"), 1, "Set active ids");
    assert.strictEqual(parseSubagentCount(payload, ["ses_child_1"], "ses_parent"), 1, "array active ids");
    assert.strictEqual(parseSubagentCount(payload, [], "ses_parent"), 0, "empty array → 0");
  });

  test("records with a missing/blank id are never counted even in the active set", () => {
    const count = parseSubagentCount(
      JSON.stringify({
        data: [
          { id: "ses_child_1", parentID: "ses_parent" },
          { id: "   ", parentID: "ses_parent" },
          { id: 42, parentID: "ses_parent" },
          { parentID: "ses_parent" },
        ],
      }),
      new Set(["ses_child_1", "   ", "42"]),
      "ses_parent",
    );
    assert.strictEqual(count, 1, "only the record with a usable id is counted");
  });

  test("malformed JSON / non-array data / non-object entries → 0", () => {
    assert.strictEqual(parseSubagentCount("definitely not json", new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount(JSON.stringify({ data: "nope" }), new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount(JSON.stringify({ data: [1, 2, 3] }), new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount(JSON.stringify([1, 2, 3]), new Set(["ses_child_1"]), "ses_parent"), 0);
  });

  test("null/blank/unparseable input → 0", () => {
    assert.strictEqual(parseSubagentCount(undefined, new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount(null, new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount("", new Set(["ses_child_1"]), "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount("   ", new Set(["ses_child_1"]), "ses_parent"), 0);
  });

  test("blank/missing parentID → 0", () => {
    const payload = JSON.stringify({ data: [{ id: "ses_child_1", parentID: "ses_parent" }] });
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), ""), 0);
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), "   "), 0);
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), undefined), 0);
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), null), 0);
    assert.strictEqual(parseSubagentCount(payload, new Set(["ses_child_1"]), 42), 0);
  });

  test("non-string activeIds argument → treated as empty → 0", () => {
    const payload = JSON.stringify({ data: [{ id: "ses_child_1", parentID: "ses_parent" }] });
    assert.strictEqual(parseSubagentCount(payload, "ses_child_1", "ses_parent"), 0);
    assert.strictEqual(parseSubagentCount(payload, 42, "ses_parent"), 0);
  });
});

describe("getSessionStatus", () => {
  const cannedRecord = () => JSON.stringify({ data: { id: "ses_x", time: { created: 1000, updated: 1739653800000 } } });

  // The children route is keyed off the parentID param, which the server
  // ignores — the client-side filter (parentID exact match + active set) is
  // what actually counts. Records are built for the queried session so every
  // existing test exercises the new subagents field with a realistic payload.
  const defaultChildren = (parentID) => JSON.stringify({
    data: [
      { id: "ses_child_1", parentID },
      { id: "ses_child_2", parentID },
      { id: "ses_child_3", parentID: "ses_other" },
    ],
  });

  function makeExec({ activeOutput, activeError, permOutput, permError, formOutput, formError, usageOutput, usageError, recordOutput, recordError, childrenOutput, childrenError, calls = [] } = {}) {
    return async (args) => {
      calls.push(args.join(" "));
      const joined = args.join(" ");
      if (joined.includes("/api/session/active")) {
        if (activeError) throw activeError;
        return activeOutput ?? JSON.stringify({ data: {} });
      }
      if (joined.includes("/permission")) {
        if (permError) throw permError;
        return permOutput ?? JSON.stringify({ data: [] });
      }
      if (joined.includes("/form")) {
        if (formError) throw formError;
        return formOutput ?? JSON.stringify({ data: [] });
      }
      if (joined.includes("/context/usage")) {
        if (usageError) throw usageError;
        return usageOutput ?? JSON.stringify({ data: { window: { measured: 50000, limit: 100000 } } });
      }
      if (joined.includes("parentID=")) {
        if (childrenError) throw childrenError;
        if (childrenOutput) return childrenOutput;
        const parent = (joined.match(/--param parentID=([^\s]+)/) || [])[1] ?? "";
        return defaultChildren(parent);
      }
      if (joined.includes("/api/session/")) {
        if (recordError) throw recordError;
        return recordOutput ?? cannedRecord();
      }
      throw new Error(`unexpected call: ${joined}`);
    };
  }

  test("active path: id in the active set → status active; permission/form still called", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      usageOutput: JSON.stringify({ data: { window: { measured: 75000, limit: 150000 } } }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.strictEqual(result.contextPct, 50);
    assert(calls.some((c) => c.includes("/api/session/active")), "active endpoint called");
    assert(calls.some((c) => c.includes("/context/usage")), "context usage always called");
    assert(calls.some((c) => c.includes("/permission")), "permission endpoint called for an active session");
    assert(calls.some((c) => c.includes("/form")), "form endpoint called for an active session");
  });

  test("pending path: active fails and the form is non-empty → status pending", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeError: new Error("active endpoint broken"),
      formOutput: JSON.stringify({ data: [{ id: "frm_1" }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.strictEqual(result.contextPct, 50);
    assert(calls.some((c) => c.includes("/permission")), "permission endpoint called");
    assert(calls.some((c) => c.includes("/form")), "form endpoint called");
  });

  test("pending path: active absent and the permission payload is non-empty → status pending", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permOutput: JSON.stringify({ data: [{ id: "req_1" }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
  });

  test("inactive path: active absent and permission/form both empty → status inactive", async () => {
    const calls = [];
    const execImpl = makeExec({ calls });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.deepStrictEqual(result, { status: "inactive", contextPct: 50, permissionRequests: [], formRequests: [], updated: 1739653800000, subagents: 0 });
    assert(calls.some((c) => c.includes("/context/usage")), "context usage called");
  });

  test("permission/form failure → degrades to not-pending", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permError: new Error("permission endpoint broken"),
      formError: new Error("form endpoint broken"),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.contextPct, 50);
  });

  test("context failure → contextPct null (status still resolved)", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeError: new Error("active endpoint broken"),
      usageError: new Error("usage endpoint broken"),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.contextPct, null);
    assert(calls.some((c) => c.includes("/context/usage")), "context usage call still attempted");
  });

  test("a malformed context payload → contextPct null (status still resolved)", async () => {
    const execImpl = makeExec({ usageOutput: "definitely not json" });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.contextPct, null);
  });

  test("pending path: permission payload non-empty → result.permissionRequests parsed", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permOutput: JSON.stringify({
        data: [
          { id: "req_1", action: "tool", resources: ["src/a.js"] },
          { id: "req_2", action: "deploy", resources: [], message: "ship it" },
        ],
      }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, [
      { id: "req_1", action: "tool", resources: ["src/a.js"] },
      { id: "req_2", action: "deploy", resources: [], message: "ship it" },
    ], "permission requests are parsed, in order, with id/action/resources preserved");
  });

  test("active path: no pending permission/form → status active, permissionRequests []", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      permOutput: JSON.stringify({ data: [] }),
      formOutput: JSON.stringify({ data: [] }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.deepStrictEqual(result.permissionRequests, []);
  });

  test("active path: pending permission request → status pending, requests parsed", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      permOutput: JSON.stringify({
        data: [
          { id: "per_2b429cef0001BmX1B9TXXDSgES", sessionID: "ses_on", action: "shell", resources: ["git add test.md", "git status --short"], save: ["git add *", "git status *"] },
        ],
      }),
      usageOutput: JSON.stringify({ data: { window: { measured: 75000, limit: 150000 } } }),
      recordOutput: JSON.stringify({ data: { id: "ses_on", time: { created: 1000, updated: 1739653800000 } } }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, [
      { id: "per_2b429cef0001BmX1B9TXXDSgES", action: "shell", resources: ["git add test.md", "git status --short"] },
    ], "the parsed permission request is carried through on the active path");
    assert.strictEqual(result.contextPct, 50);
    assert.strictEqual(result.updated, 1739653800000);
  });

  test("active path: pending form (empty permission) → status pending, permissionRequests []", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      formOutput: JSON.stringify({ data: [{ id: "frm_1", action: "shell" }] }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, []);
  });

  test("active path: empty permission and empty form → status active", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      permOutput: JSON.stringify({ data: [] }),
      formOutput: JSON.stringify({ data: [] }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.deepStrictEqual(result.permissionRequests, []);
  });

  test("permission fetch failure → permissionRequests is [] and status follows the unchanged boolean logic", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permError: new Error("permission endpoint broken"),
      formOutput: JSON.stringify({ data: [{ id: "frm_1" }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending", "a non-empty form still drives the boolean pending path");
    assert.deepStrictEqual(result.permissionRequests, [], "a rejected permission fetch degrades to []");
  });

  test("malformed permission payload → permissionRequests is [] and status follows the unchanged boolean logic", async () => {
    const execImpl = makeExec({ permOutput: "definitely not json" });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.deepStrictEqual(result.permissionRequests, []);
  });

  test("blank/missing session id rejects with a clean error without calling execImpl", async () => {
    let called = 0;
    const execImpl = async () => { called++; return "{}"; };
    await assert.rejects(() => getSessionStatus("", { execImpl }), /Cannot get session status/);
    await assert.rejects(() => getSessionStatus("   ", { execImpl }), /Cannot get session status/);
    await assert.rejects(() => getSessionStatus(null, { execImpl }), /Cannot get session status/);
    await assert.rejects(() => getSessionStatus(undefined, { execImpl }), /Cannot get session status/);
    await assert.rejects(() => getSessionStatus(42, { execImpl }), /Cannot get session status/);
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });

  test("session record: parses time.updated into result.updated", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      recordOutput: JSON.stringify({ data: { id: "ses_idle", time: { created: 1000, updated: 1739653800000 } } }),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.updated, 1739653800000);
    assert(calls.some((c) => c === "api get /api/session/ses_idle"), "session record call made");
  });

  test("session record failure → updated null (status still resolved)", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      recordError: new Error("record endpoint broken"),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.contextPct, 50);
    assert.strictEqual(result.updated, null);
    assert(calls.some((c) => c === "api get /api/session/ses_idle"), "record call still attempted");
  });

  test("malformed session record payload → updated null", async () => {
    const execImpl = makeExec({ recordOutput: "definitely not json" });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.updated, null);
  });

  test("session record call is fired for an active session too", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.strictEqual(result.updated, 1739653800000);
    assert(calls.some((c) => c === "api get /api/session/ses_on"), "session record call made");
  });

  test("children fetch fulfilled → subagents counts only the active children", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" }, ses_child_1: { type: "running" }, ses_child_2: { type: "running" } } }),
      childrenOutput: JSON.stringify({
        data: [
          { id: "ses_child_1", parentID: "ses_on" },
          { id: "ses_child_2", parentID: "ses_on" },
          { id: "ses_child_3", parentID: "ses_on" },
          { id: "ses_child_4", parentID: "ses_other" },
        ],
      }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.strictEqual(result.subagents, 2, "only the two active children are counted (ses_child_3 inactive, ses_child_4 wrong parent)");
    assert(calls.some((c) => c.includes("/api/session") && c.includes("parentID=ses_on")), "children fetch made with parentID=<session>");
  });

  test("children fetch rejected → subagents null, status/contextPct/updated still resolved", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      childrenError: new Error("children endpoint broken"),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.contextPct, 50);
    assert.strictEqual(result.updated, 1739653800000);
    assert.strictEqual(result.subagents, null, "a rejected children fetch degrades to null");
    assert(calls.some((c) => c.includes("/api/session") && c.includes("parentID=ses_idle")), "children fetch still attempted");
  });

  test("form-only payload → status pending, formRequests parsed (permission side empty)", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      formOutput: JSON.stringify({
        data: [
          { id: "frm_1", title: "Deploy approval", fields: [
            { key: "env", type: "string", required: true, options: [{ value: "prod", label: "Production", description: "Live" }] },
            { key: "region", type: "multiselect", options: [{ value: "eu" }] },
          ] },
        ],
      }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, []);
    assert.deepStrictEqual(result.formRequests, [
      {
        id: "frm_1",
        title: "Deploy approval",
        fields: [
          { key: "env", type: "string", title: "", description: "", required: true, options: [{ value: "prod", label: "Production", description: "Live" }], minItems: null, maxItems: null, custom: false },
          { key: "region", type: "multiselect", title: "", description: "", required: false, options: [{ value: "eu", label: "eu", description: "" }], minItems: null, maxItems: null, custom: false },
        ],
      },
    ], "the parsed form record is carried through with fields and options intact");
    assert(calls.some((c) => c.includes("/form")), "form endpoint called");
  });

  test("permission-only payload → status pending, permissionRequests parsed, formRequests []", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permOutput: JSON.stringify({ data: [{ id: "req_1", action: "tool", resources: ["src/a.js"] }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, [
      { id: "req_1", action: "tool", resources: ["src/a.js"] },
    ]);
    assert.deepStrictEqual(result.formRequests, [], "the form side stays empty");
  });

  test("permission and form both non-empty → status pending, BOTH lists populated", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      permOutput: JSON.stringify({ data: [{ id: "req_1", action: "tool", resources: ["src/a.js"] }] }),
      formOutput: JSON.stringify({ data: [{ id: "frm_1", title: "Deploy approval", fields: [{ key: "env", type: "string", required: true }] }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.permissionRequests, [
      { id: "req_1", action: "tool", resources: ["src/a.js"] },
    ]);
    assert.deepStrictEqual(result.formRequests, [
      { id: "frm_1", title: "Deploy approval", fields: [
        { key: "env", type: "string", title: "", description: "", required: true, options: [], minItems: null, maxItems: null, custom: false },
      ] },
    ], "both lists are populated");
  });

  test("no pending anywhere → active (or inactive) with formRequests []", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      activeOutput: JSON.stringify({ data: { ses_on: { type: "running" } } }),
      formOutput: JSON.stringify({ data: [] }),
    });
    const result = await getSessionStatus("ses_on", { execImpl });
    assert.strictEqual(result.status, "active");
    assert.deepStrictEqual(result.permissionRequests, []);
    assert.deepStrictEqual(result.formRequests, []);
  });

  test("form fetch rejected → formRequests [] and status follows the permission side only", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      formError: new Error("form endpoint broken"),
      permOutput: JSON.stringify({ data: [{ id: "req_1", action: "tool", resources: [] }] }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending", "a non-empty permission list still drives the pending path");
    assert.deepStrictEqual(result.formRequests, [], "a rejected form fetch degrades to []");
    assert.deepStrictEqual(result.permissionRequests, [
      { id: "req_1", action: "tool", resources: [] },
    ]);
    assert(calls.some((c) => c.includes("/form")), "the form endpoint was still attempted");
  });

  test("form fetch rejected with empty permission side → status from active/inactive", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      formError: new Error("form endpoint broken"),
      permOutput: JSON.stringify({ data: [] }),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive", "an empty permission side + rejected form leaves the verdict to the active set");
    assert.deepStrictEqual(result.permissionRequests, []);
    assert.deepStrictEqual(result.formRequests, []);
  });

  test("form fetch returning malformed JSON → formRequests [] (degrade, never throw)", async () => {
    const execImpl = makeExec({ formOutput: "definitely not json" });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.deepStrictEqual(result.formRequests, []);
  });

  test("form entries without ids are dropped", async () => {
    const execImpl = makeExec({
      formOutput: JSON.stringify({
        data: [
          { title: "No id — dropped" },
          { id: "frm_ok", title: "Deploy approval", fields: [{ key: "env", type: "string" }] },
          { id: "   ", title: "Blank id — dropped" },
          { id: 42, title: "Non-string id — dropped" },
        ],
      }),
    });
    const result = await getSessionStatus("ses_pending", { execImpl });
    assert.strictEqual(result.status, "pending");
    assert.deepStrictEqual(result.formRequests, [
      { id: "frm_ok", title: "Deploy approval", fields: [
        { key: "env", type: "string", title: "", description: "", required: false, options: [], minItems: null, maxItems: null, custom: false },
      ] },
    ], "only entries with a usable id survive");
  });

  test("children payload with no matching children → subagents 0", async () => {
    const calls = [];
    const execImpl = makeExec({
      calls,
      childrenOutput: JSON.stringify({
        data: [
          { id: "ses_child_1", parentID: "ses_other" },
          { id: "ses_child_2", parentID: "  " },
          { id: "ses_child_3" },
        ],
      }),
    });
    const result = await getSessionStatus("ses_idle", { execImpl });
    assert.strictEqual(result.status, "inactive");
    assert.strictEqual(result.subagents, 0, "no children match the queried session");
  });
});

describe("replyToPermission", () => {
  test("happy path — POSTs to the reply endpoint with --data carrying { decision, message }", async () => {
    const calls = [];
    const execImpl = async (args) => { calls.push(args); return ""; };
    await replyToPermission("ses_123", "req_1", "once", { message: "ship it", execImpl });
    assert.strictEqual(calls.length, 1);
    const args = calls[0];
    assert.deepStrictEqual([...args], [
      "api", "post", "/api/session/ses_123/permission/req_1/reply",
      "--data", JSON.stringify({ decision: "once", message: "ship it" }),
    ]);
    assert.deepStrictEqual(JSON.parse(args[4]), { decision: "once", message: "ship it" });
  });

  test("message is omitted from the body when absent or blank", async () => {
    const calls = [];
    const execImpl = async (args) => { calls.push(args); return ""; };
    await replyToPermission("ses_123", "req_2", "always", { execImpl });
    await replyToPermission("ses_123", "req_2", "reject", { message: "   ", execImpl });
    await replyToPermission("ses_123", "req_2", "reject", { message: 42, execImpl });
    assert.strictEqual(calls.length, 3);
    for (const args of calls) {
      const body = JSON.parse(args[4]);
      assert(!("message" in body), "message key is omitted entirely");
    }
    assert.deepStrictEqual(JSON.parse(calls[0][4]), { decision: "always" });
    assert.deepStrictEqual(JSON.parse(calls[1][4]), { decision: "reject" });
    assert.deepStrictEqual(JSON.parse(calls[2][4]), { decision: "reject" });
  });

  test("CLI failure rejects with /Failed to reply to permission request/", async () => {
    const calls = [];
    const execImpl = async (args) => { calls.push(args); throw new Error("connection refused"); };
    await assert.rejects(
      () => replyToPermission("ses_123", "req_1", "once", { execImpl }),
      (err) => {
        assert.strictEqual(err.name, "Error");
        assert.match(err.message, /Failed to reply to permission request: connection refused/);
        return true;
      },
    );
    assert.strictEqual(calls.length, 1, "the CLI was called once");
  });

  test("a non-Error throw from the CLI still rejects with a clean Error", async () => {
    const execImpl = async () => Promise.reject("plain string rejection");
    await assert.rejects(
      () => replyToPermission("ses_123", "req_1", "once", { execImpl }),
      (err) => {
        assert.match(err.message, /Failed to reply to permission request: /);
        return true;
      },
    );
  });

  test("blank/missing session id, blank/missing request id, or bad decision reject without calling execImpl", async () => {
    let called = 0;
    const execImpl = async () => { called++; return ""; };
    await assert.rejects(
      () => replyToPermission("", "req_1", "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: session id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("   ", "req_1", "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: session id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission(null, "req_1", "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: session id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", "", "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: request id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", "   ", "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: request id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", null, "once", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: request id is required"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", "req_1", "maybe", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: decision must be once, always or reject"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", "req_1", "", { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: decision must be once, always or reject"); return true; },
    );
    await assert.rejects(
      () => replyToPermission("ses_123", "req_1", 42, { execImpl }),
      (err) => { assert.strictEqual(err.message, "Cannot reply to permission request: decision must be once, always or reject"); return true; },
    );
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });
});

describe("parseFormList", () => {
  test("documented { data: [...] } shape parses the canonical form", () => {
    const list = parseFormList(JSON.stringify({
      data: [
        {
          id: "frm_1",
          title: "Deploy approval",
          fields: [
            { key: "env", type: "string", title: "Environment", description: "Target environment", required: true, custom: true, options: [{ value: "prod", label: "Production", description: "Live" }, { value: "staging" }], minItems: 1, maxItems: 3 },
            { key: "count", type: "integer" },
            { key: "flag", type: "boolean" },
            { key: "mode", type: "multiselect", options: [{ value: "a", label: "A", description: "first" }, { value: "b" }] },
            { key: "ext", type: "external" },
          ],
        },
      ],
    }));
    assert.strictEqual(list.length, 1);
    assert.deepStrictEqual(list[0], {
      id: "frm_1",
      title: "Deploy approval",
      fields: [
        { key: "env", type: "string", title: "Environment", description: "Target environment", required: true, options: [{ value: "prod", label: "Production", description: "Live" }, { value: "staging", label: "staging", description: "" }], minItems: 1, maxItems: 3, custom: true },
        { key: "count", type: "integer", title: "", description: "", required: false, options: [], minItems: null, maxItems: null, custom: false },
        { key: "flag", type: "boolean", title: "", description: "", required: false, options: [], minItems: null, maxItems: null, custom: false },
        { key: "mode", type: "multiselect", title: "", description: "", required: false, options: [{ value: "a", label: "A", description: "first" }, { value: "b", label: "b", description: "" }], minItems: null, maxItems: null, custom: false },
        { key: "ext", type: "external", title: "", description: "", required: false, options: [], minItems: null, maxItems: null, custom: false },
      ],
    }, "the canonical form records parse with id/title/fields intact");
  });

  test("bare-array payload parses the same way", () => {
    const list = parseFormList(JSON.stringify([
      { id: "frm_1", title: "Bare", fields: [{ key: "k", type: "string" }] },
    ]));
    assert.deepStrictEqual(list.map((f) => f.id), ["frm_1"]);
    assert.deepStrictEqual(list[0].fields, [
      { key: "k", type: "string", title: "", description: "", required: false, options: [], minItems: null, maxItems: null, custom: false },
    ]);
  });

  test("malformed entry (no id) is dropped", () => {
    const list = parseFormList(JSON.stringify({
      data: [
        { title: "No id" },
        { id: "", title: "Blank id" },
        { id: "   ", title: "Whitespace id" },
        { id: 42, title: "Non-string id" },
        { id: "frm_ok", title: "Kept" },
      ],
    }));
    assert.deepStrictEqual(list.map((f) => f.id), ["frm_ok"], "only entries with a trimmed, non-empty string id survive");
  });

  test("hidden fields are dropped entirely", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1",
        title: "t",
        fields: [
          { key: "hidden_field", type: "string", hidden: true, options: [{ value: "a" }] },
          { key: "visible_field", type: "string" },
          { key: "hidden_falsy", type: "string", hidden: false },
        ],
      }],
    }));
    assert.deepStrictEqual(list[0].fields.map((f) => f.key), ["visible_field", "hidden_falsy"], "hidden === true is dropped; hidden: false is kept");
  });

  test("fields without a usable key are dropped", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { type: "string" },
          { key: "   ", type: "string" },
          { key: 42, type: "string" },
          { key: null, type: "string" },
          { key: "ok", type: "string" },
        ],
      }],
    }));
    assert.deepStrictEqual(list[0].fields.map((f) => f.key), ["ok"], "only fields with a trimmed, non-empty string key survive");
  });

  test("unrecognized and missing types normalize to 'unknown'; recognized types pass through", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "k_date", type: "date" },
          { key: "k_weird", type: "weird" },
          { key: "k_missing" },
          { key: "k_string", type: "string" },
          { key: "k_number", type: "number" },
          { key: "k_integer", type: "integer" },
          { key: "k_boolean", type: "boolean" },
          { key: "k_multiselect", type: "multiselect" },
          { key: "k_external", type: "external" },
        ],
      }],
    }));
    const byKey = Object.fromEntries(list[0].fields.map((f) => [f.key, f.type]));
    assert.strictEqual(byKey.k_date, "unknown", "unrecognized type 'date' → unknown");
    assert.strictEqual(byKey.k_weird, "unknown");
    assert.strictEqual(byKey.k_missing, "unknown", "missing type → unknown");
    assert.strictEqual(byKey.k_string, "string");
    assert.strictEqual(byKey.k_number, "number");
    assert.strictEqual(byKey.k_integer, "integer");
    assert.strictEqual(byKey.k_boolean, "boolean");
    assert.strictEqual(byKey.k_multiselect, "multiselect");
    assert.strictEqual(byKey.k_external, "external", "recognized types pass through");
  });

  test("string-with-options normalization: drop value-less options, label falls back to value, description trimmed", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [{
          key: "env", type: "string",
          options: [
            { value: "  prod  ", label: "  Production  ", description: "  Live  " },
            { value: "staging" }, // label falls back to the value
            { value: "  " }, // dropped: blank value
            { label: "no value" }, // dropped: no value
            { value: "" }, // dropped: value-less
            "not-an-object", // dropped: non-object
            null, // dropped: null
          ],
        }],
      }],
    }));
    assert.deepStrictEqual(list[0].fields[0].options, [
      { value: "prod", label: "Production", description: "Live" },
      { value: "staging", label: "staging", description: "" },
    ], "value-less options are dropped; a blank label falls back to the value; description is trimmed");
  });

  test("multiselect options normalize the same way; required stays truthy (and defaults false)", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "ws", type: "multiselect", required: true, options: [{ value: "a", label: "A", description: "first" }] },
          { key: "ws_default", type: "multiselect", options: [{ value: "x" }] },
        ],
      }],
    }));
    assert.deepStrictEqual(list[0].fields[0], {
      key: "ws", type: "multiselect", title: "", description: "", required: true,
      options: [{ value: "a", label: "A", description: "first" }],
      minItems: null, maxItems: null, custom: false,
    }, "a truthy required stays truthy");
    assert.strictEqual(list[0].fields[1].required, false, "required defaults to false");
  });

  test("string fields with no options array (or an empty one) → options []", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "plain", type: "string" },
          { key: "empty", type: "string", options: [] },
          { key: "no-usable", type: "string", options: [{ value: "" }, "junk"] },
        ],
      }],
    }));
    const byKey = Object.fromEntries(list[0].fields.map((f) => [f.key, f.options]));
    assert.deepStrictEqual(byKey.plain, [], "no options array → []");
    assert.deepStrictEqual(byKey.empty, [], "empty options array → []");
    assert.deepStrictEqual(byKey["no-usable"], [], "an options array that drops to nothing → []");
  });

  test("number/integer/boolean/external fields drop options to []", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "n", type: "number", options: [{ value: "a" }] },
          { key: "i", type: "integer", options: [{ value: "a" }] },
          { key: "b", type: "boolean", options: [{ value: "a" }] },
          { key: "e", type: "external", options: [{ value: "a" }] },
        ],
      }],
    }));
    for (const field of list[0].fields) {
      assert.deepStrictEqual(field.options, [], `${field.type} drops options`);
    }
  });

  test("minItems/maxItems: finite integer >= 0 kept; 2.5, negative, NaN and blank degrade to null", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "ok", type: "string", minItems: 0, maxItems: 3 },
          { key: "str", type: "string", minItems: "2", maxItems: "4" },
          { key: "frac", type: "string", minItems: 2.5, maxItems: 1.9 },
          { key: "neg", type: "string", minItems: -1, maxItems: -0.5 },
          { key: "nan", type: "string", minItems: "abc", maxItems: NaN },
          { key: "blank", type: "string", minItems: "", maxItems: "   " },
        ],
      }],
    }));
    const byKey = Object.fromEntries(list[0].fields.map((f) => [f.key, f]));
    assert.deepStrictEqual([byKey.ok.minItems, byKey.ok.maxItems], [0, 3], "0 and positive integers are kept");
    assert.deepStrictEqual([byKey.str.minItems, byKey.str.maxItems], [2, 4], "numeric strings are kept");
    assert.deepStrictEqual([byKey.frac.minItems, byKey.frac.maxItems], [null, null], "non-integers are dropped");
    assert.deepStrictEqual([byKey.neg.minItems, byKey.neg.maxItems], [null, null], "negatives are dropped");
    assert.deepStrictEqual([byKey.nan.minItems, byKey.nan.maxItems], [null, null], "NaN is dropped");
    assert.deepStrictEqual([byKey.blank.minItems, byKey.blank.maxItems], [null, null], "blank strings are dropped");
  });

  test("custom defaults to false; truthy custom passes through", () => {
    const list = parseFormList(JSON.stringify({
      data: [{
        id: "frm_1", title: "t",
        fields: [
          { key: "no_custom", type: "string" },
          { key: "custom_true", type: "string", custom: true },
          { key: "custom_falsy", type: "string", custom: 0 },
        ],
      }],
    }));
    const byKey = Object.fromEntries(list[0].fields.map((f) => [f.key, f.custom]));
    assert.strictEqual(byKey.no_custom, false, "custom defaults to false");
    assert.strictEqual(byKey.custom_true, true);
    assert.strictEqual(byKey.custom_falsy, false, "falsy custom coerces to false");
  });

  test("title defaults to 'Questions' when missing or blank", () => {
    const list = parseFormList(JSON.stringify({
      data: [
        { id: "frm_1" },
        { id: "frm_2", title: "   " },
        { id: "frm_3", title: "  Confirm deploy  " },
      ],
    }));
    assert.deepStrictEqual(list.map((f) => f.title), ["Questions", "Questions", "Confirm deploy"]);
  });

  test("fields that are not an array → []; non-object field entries are dropped", () => {
    const list = parseFormList(JSON.stringify({
      data: [
        { id: "frm_1", title: "t", fields: "nope" },
        { id: "frm_2", title: "t", fields: { key: "no", type: "string" } },
        { id: "frm_3", title: "t", fields: [1, "x", null, { key: "ok", type: "string" }] },
      ],
    }));
    assert.deepStrictEqual(list[0].fields, [], "non-array fields → []");
    assert.deepStrictEqual(list[1].fields, [], "object fields → []");
    assert.deepStrictEqual(list[2].fields.map((f) => f.key), ["ok"], "non-object field entries are dropped");
  });

  test("non-object entries in the data array are dropped", () => {
    const list = parseFormList(JSON.stringify({
      data: ["x", null, 42, ["nested"], { id: "frm_1", title: "Kept" }],
    }));
    assert.deepStrictEqual(list.map((f) => f.id), ["frm_1"]);
  });

  test("malformed JSON / non-string input → []", () => {
    assert.deepStrictEqual(parseFormList("not json at all"), []);
    assert.deepStrictEqual(parseFormList(""), []);
    assert.deepStrictEqual(parseFormList("   "), []);
    assert.deepStrictEqual(parseFormList(undefined), []);
    assert.deepStrictEqual(parseFormList(null), []);
    assert.deepStrictEqual(parseFormList(42), []);
    assert.deepStrictEqual(parseFormList({}), [], "non-string objects degrade to []");
    assert.deepStrictEqual(parseFormList(JSON.stringify({ something: 1 })), [], "a payload without an array degrades to []");
    assert.deepStrictEqual(parseFormList(JSON.stringify({ data: "nope" })), [], "a non-array data degrades to []");
    assert.deepStrictEqual(parseFormList(JSON.stringify({ data: { id: "frm_1" } })), [], "an object data degrades to []");
  });
});

describe("replyToForm", () => {
  test("happy path — POSTs to the form reply endpoint with --data carrying { answer }", async () => {
    const calls = [];
    const answer = { env: "prod", count: 3 };
    const execImpl = async (args) => { calls.push(args); return ""; };
    await replyToForm("ses_123", "frm_1", answer, { execImpl });
    assert.strictEqual(calls.length, 1);
    const args = calls[0];
    assert.deepStrictEqual([...args], [
      "api", "post", "/api/session/ses_123/form/frm_1/reply",
      "--data", JSON.stringify({ answer }),
    ]);
    assert.deepStrictEqual(JSON.parse(args[4]), { answer: { env: "prod", count: 3 } }, "the body is { answer: <object> }");
    assert.deepStrictEqual(answer, { env: "prod", count: 3 }, "the caller's answer object is never mutated");
  });

  test("blank/missing session id or form id rejects without calling execImpl", async () => {
    let called = 0;
    const execImpl = async () => { called++; return ""; };
    await assert.rejects(() => replyToForm("", "frm_1", {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: session id is required");
      return true;
    });
    await assert.rejects(() => replyToForm("   ", "frm_1", {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: session id is required");
      return true;
    });
    await assert.rejects(() => replyToForm(null, "frm_1", {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: session id is required");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "", {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: form id is required");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "   ", {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: form id is required");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", null, {}, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: form id is required");
      return true;
    });
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });

  test("answer must be a plain object (not an array, not a primitive, not null)", async () => {
    let called = 0;
    const execImpl = async () => { called++; return ""; };
    await assert.rejects(() => replyToForm("ses_123", "frm_1", ["array"], { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "frm_1", "a string", { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "frm_1", null, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "frm_1", undefined, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "frm_1", 42, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    await assert.rejects(() => replyToForm("ses_123", "frm_1", true, { execImpl }), (err) => {
      assert.strictEqual(err.message, "Cannot reply to form: answer must be an object");
      return true;
    });
    assert.strictEqual(called, 0, "execImpl is never called for validation failures");
  });

  test("CLI failure rejects with /Failed to reply to form: <detail> carrying the cause", async () => {
    const cause = new Error("connection refused");
    const execImpl = async () => { throw cause; };
    await assert.rejects(
      () => replyToForm("ses_123", "frm_1", { env: "prod" }, { execImpl }),
      (err) => {
        assert.strictEqual(err.name, "Error");
        assert.match(err.message, /Failed to reply to form: connection refused/);
        assert.strictEqual(err.cause, cause, "the CLI error is carried as the cause");
        return true;
      },
    );
  });

  test("a non-Error throw from the CLI still rejects with a clean Error", async () => {
    const execImpl = async () => Promise.reject("plain string rejection");
    await assert.rejects(
      () => replyToForm("ses_123", "frm_1", { env: "prod" }, { execImpl }),
      (err) => {
        assert.match(err.message, /Failed to reply to form: /);
        return true;
      },
    );
  });

  test("never throws synchronously — every failure mode returns a rejected promise", async () => {
    let promise;
    assert.doesNotThrow(() => { promise = replyToForm("", "frm_1", {}); }, "the call does not throw synchronously");
    assert(promise instanceof Promise, "the call returns a promise, not a synchronous throw");
    await assert.rejects(promise, /session id is required/);
  });
});
