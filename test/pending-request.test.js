import { describe, test } from "node:test";
import assert from "node:assert";
import {
  formatPendingDialog,
  applyPendingKey,
  createPendingRequestDialog,
} from "../src/pending-request.js";
import { formatFormAnswerDialog } from "../src/form-answer.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const VISIBLE = (line) => line.replace(ANSI_PATTERN, "");

function makeRequests(n, extra = {}) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const extraFor = typeof extra === "function" ? extra(i) : (extra[i] ?? {});
    out.push({ id: `req_${i}`, action: `action_${i}`, resources: [`file_${i}.js`], ...extraFor });
  }
  return out;
}

describe("formatPendingDialog", () => {
  test("centers the box for an 80x24 terminal", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(3), selectedIndex: 1, cols: 80, rows: 24 });
    const width = Math.min(64, Math.max(20, 80 - 4));
    assert.strictEqual(dialog.width, width);
    // 2 borders + title + 3 request rows + detail + error + hint = 9
    assert.strictEqual(dialog.height, 9);
    assert.strictEqual(dialog.lines, dialog.rawLines.length);
    assert.strictEqual(dialog.height, dialog.lines);
    assert.strictEqual(dialog.left, Math.floor((80 - width) / 2));
    assert.strictEqual(dialog.top, Math.floor((24 - dialog.height) / 2));
  });

  test("title row is bold and centered; borders are present", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(3), selectedIndex: 1, cols: 80, rows: 24 });
    const titleLine = dialog.rawLines[1];
    const titleVisible = VISIBLE(titleLine);
    assert.ok(titleLine.includes("\x1b[1m"), "title is bold");
    const start = titleVisible.indexOf("Permission request");
    assert.ok(start > 0, "title is centered, not left-aligned");
    const before = titleVisible.slice(0, start).length;
    const after = titleVisible.slice(start + "Permission request".length).length;
    assert.ok(Math.abs(before - after) <= 1, `title is centered (before=${before} after=${after}): ${titleVisible}`);
    const firstLine = VISIBLE(dialog.rawLines[0]);
    const lastLine = VISIBLE(dialog.rawLines[dialog.rawLines.length - 1]);
    assert.ok(firstLine.includes("╭") && firstLine.includes("╮"), "top border present");
    assert.ok(lastLine.includes("╰") && lastLine.includes("╯"), "bottom border present");
  });

  test("every rendered line is exactly `width` columns", () => {
    for (const opts of [
      { requests: makeRequests(3), selectedIndex: 1, cols: 80, rows: 24 },
      { requests: makeRequests(8), selectedIndex: 7, cols: 80, rows: 24 },
      { requests: makeRequests(2), selectedIndex: 0, cols: 30, rows: 10 },
      { requests: [], selectedIndex: 0, cols: 80, rows: 24 },
    ]) {
      const dialog = formatPendingDialog(opts);
      for (const line of dialog.rawLines) {
        assert.strictEqual(VISIBLE(line).length, dialog.width, `line width ${VISIBLE(line).length} !== width ${dialog.width}: ${VISIBLE(line)}`);
      }
    }
  });

  test("clips the box within tiny screen bounds", () => {
    for (const [cols, rows] of [[80, 24], [30, 10], [24, 8]]) {
      const dialog = formatPendingDialog({ requests: makeRequests(8), selectedIndex: 7, cols, rows });
      for (const line of dialog.rawLines) {
        assert.ok(VISIBLE(line).length <= dialog.width, `line exceeds box width: ${VISIBLE(line)}`);
        assert.ok(VISIBLE(line).length <= cols, `line exceeds terminal width: ${VISIBLE(line)}`);
      }
      assert.ok(dialog.width <= cols, "box width stays on screen");
      assert.ok(dialog.lines <= rows, "box height stays on screen");
      assert.ok(dialog.left + dialog.width <= cols, "box stays on screen horizontally");
      assert.ok(dialog.top + dialog.height <= rows, "box stays on screen vertically");
    }
  });

  test("empty list renders a dim (no pending requests) row and no selection marker", () => {
    const dialog = formatPendingDialog({ requests: [], selectedIndex: 0, cols: 80, rows: 24 });
    const emptyLine = dialog.rawLines.find((l) => VISIBLE(l).includes("(no pending requests)"));
    assert.ok(emptyLine, "empty row rendered");
    assert.ok(emptyLine.includes("\x1b[2m"), "empty row is dim");
    for (const line of dialog.rawLines) {
      assert.ok(!VISIBLE(line).includes("▸"), "no selection marker in the empty state");
    }
  });

  test("selected row carries the ▸ marker; only the selected row", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(3), selectedIndex: 1, cols: 80, rows: 24 });
    const marked = dialog.rawLines.filter((l) => VISIBLE(l).includes("▸"));
    assert.strictEqual(marked.length, 1, "exactly one row is marked");
    assert.ok(VISIBLE(marked[0]).includes("action_1"), `marked row is the selected request: ${VISIBLE(marked[0])}`);
    assert.ok(marked[0].includes("\x1b[1m"), "selected row is bold");
    assert.ok(marked[0].includes("\x1b[38;2;221;227;238m"), "selected row is bright (FG_TEXT)");
    // Unselected rows do not carry the marker.
    for (const line of dialog.rawLines) {
      if (line === marked[0]) continue;
      if (/action_\d/.test(VISIBLE(line))) {
        assert.ok(!VISIBLE(line).includes("▸"), "unselected row has no marker");
      }
    }
  });

  test("window follows the selection when more than 6 requests exist", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(8), selectedIndex: 7, cols: 80, rows: 24 });
    const visibleText = dialog.rawLines.map(VISIBLE).join("\n");
    // Window start = max(0, min(7 - 3, 8 - 6)) = 2 — rows 2..7 visible.
    assert.ok(visibleText.includes("action_7"), "selected row is visible");
    assert.ok(visibleText.includes("action_2"), "early row inside the window is visible");
    assert.ok(!visibleText.includes("action_0"), "earliest row is excluded");
    assert.ok(!visibleText.includes("action_1"), "second row is excluded");
    const marked = dialog.rawLines.filter((l) => VISIBLE(l).includes("▸"));
    assert.strictEqual(marked.length, 1);
    assert.ok(VISIBLE(marked[0]).includes("action_7"), "the marked row is the selected request");
  });

  test("long content truncates to the box width with a tail ellipsis", () => {
    const dialog = formatPendingDialog({
      requests: [{ id: "req_0", action: "A".repeat(200), resources: [] }],
      selectedIndex: 0,
      cols: 80,
      rows: 24,
    });
    for (const line of dialog.rawLines) {
      assert.strictEqual(VISIBLE(line).length, dialog.width);
    }
    const row = dialog.rawLines.find((l) => VISIBLE(l).includes("…"));
    assert.ok(row, "a row truncates with an ellipsis");
    assert.ok(VISIBLE(row).includes("A"), "the tail of the action is kept");
    assert.ok(VISIBLE(row).includes("▸"), "the marker is preserved");
  });

  test("long message truncates in the detail row", () => {
    const dialog = formatPendingDialog({
      requests: [{ id: "req_0", action: "edit", resources: [], message: "M".repeat(300) }],
      selectedIndex: 0,
      cols: 80,
      rows: 24,
    });
    const detailRow = dialog.rawLines.find((l) => VISIBLE(l).includes("…") || VISIBLE(l).includes("M"));
    assert.ok(detailRow, "detail row renders");
    assert.ok(VISIBLE(detailRow).includes("…"), "message truncates with an ellipsis");
  });

  test("drops malformed records and clamps the selection", () => {
    const dialog = formatPendingDialog({
      requests: [{ id: "ok", action: "edit" }, { id: "  ", action: "dropped" }, { noId: true }, null, 42],
      selectedIndex: 5,
      cols: 80,
      rows: 24,
    });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("edit"), "valid record rendered");
    assert.ok(!text.includes("dropped"), "blank-id record dropped");
    const marked = dialog.rawLines.filter((l) => VISIBLE(l).includes("▸"));
    assert.strictEqual(marked.length, 1, "the single valid record is the selection");
    assert.ok(VISIBLE(marked[0]).includes("edit"));
  });

  test("error row renders red Error: <msg>; blank otherwise", () => {
    const withError = formatPendingDialog({ requests: makeRequests(1), error: "boom", cols: 80, rows: 24 });
    const errorLine = withError.rawLines.find((l) => VISIBLE(l).includes("Error: boom"));
    assert.ok(errorLine, "error row rendered");
    assert.ok(errorLine.includes("\x1b[31m"), "error is red");
    const withoutError = formatPendingDialog({ requests: makeRequests(1), cols: 80, rows: 24 });
    for (const line of withoutError.rawLines) {
      assert.ok(!VISIBLE(line).includes("Error:"), "no error row when not set");
    }
  });

  test("detail row shows the SELECTED request's message, not the first one", () => {
    const requests = [
      { id: "req_0", action: "edit", resources: [], message: "Message about the first request" },
      { id: "req_1", action: "write", resources: [], message: "Message about the second request" },
    ];
    const dialog = formatPendingDialog({ requests, selectedIndex: 1, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("Message about the second request"), "selected request's message shown");
    assert.ok(!text.includes("Message about the first request"), "first request's message hidden");
  });

  test("replying renders the Replying… hint and drops the key-binding hint", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(1), selectedIndex: 0, replying: true, cols: 80, rows: 24 });
    const hintLine = dialog.rawLines.find((l) => VISIBLE(l).includes("Replying…"));
    assert.ok(hintLine, "Replying… hint rendered");
    assert.ok(hintLine.includes("\x1b[2m"), "hint is dim");
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(!text.includes("Esc dismiss"), "key-binding hint not rendered while replying");
  });

  test("default key-binding hint is shown when not replying", () => {
    const dialog = formatPendingDialog({ requests: makeRequests(1), selectedIndex: 0, cols: 80, rows: 24 });
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("1/y once · 2/a always · 3/n reject · j/k move · Esc dismiss"), "hint row rendered");
  });

  test("the detail row is omitted and the rows shrink in tiny terminals", () => {
    // 6 rows: base height 2+1+3+1+1+1 = 9 > 6 — detail hides, budget shrinks.
    const dialog = formatPendingDialog({ requests: makeRequests(3), selectedIndex: 2, cols: 30, rows: 6 });
    assert.ok(dialog.height <= 6, "box fits the screen");
    assert.ok(dialog.lines <= 6);
    const text = dialog.rawLines.map(VISIBLE).join("\n");
    const marked = dialog.rawLines.filter((l) => VISIBLE(l).includes("▸"));
    assert.strictEqual(marked.length, 1, "the selected row stays visible");
    assert.ok(text.includes("1/y once"), "the hint row is still rendered");
  });

  test("never throws on non-object input", () => {
    for (const bad of [undefined, null, "nope", 42]) {
      const dialog = formatPendingDialog(bad);
      assert.ok(Array.isArray(dialog.rawLines));
      assert.strictEqual(dialog.lines, dialog.rawLines.length);
    }
  });
});

describe("applyPendingKey", () => {
  const openState = (over = {}) => ({
    open: true,
    requests: [{ id: "r1" }, { id: "r2" }, { id: "r3" }],
    selectedIndex: 1,
    error: null,
    replying: false,
    ...over,
  });

  test("Esc and its alternate forms cancel", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const result = applyPendingKey(openState(), key);
      assert.strictEqual(result.action, "cancel");
      assert.strictEqual(result.open, false);
    }
  });

  test("1/y/Enter → once", () => {
    for (const key of ["1", "y", "\r", "\n"]) {
      assert.strictEqual(applyPendingKey(openState(), key).action, "once");
    }
  });

  test("2/a → always", () => {
    for (const key of ["2", "a"]) {
      assert.strictEqual(applyPendingKey(openState(), key).action, "always");
    }
  });

  test("3/n → reject", () => {
    for (const key of ["3", "n"]) {
      assert.strictEqual(applyPendingKey(openState(), key).action, "reject");
    }
  });

  test("j moves down and clamps at the last row", () => {
    const moved = applyPendingKey(openState(), "j");
    assert.strictEqual(moved.action, "move");
    assert.strictEqual(moved.selectedIndex, 2);
    const clamped = applyPendingKey(openState({ selectedIndex: 2 }), "j");
    assert.strictEqual(clamped.action, "move");
    assert.strictEqual(clamped.selectedIndex, 2);
  });

  test("k moves up and clamps at the first row", () => {
    const moved = applyPendingKey(openState(), "k");
    assert.strictEqual(moved.action, "move");
    assert.strictEqual(moved.selectedIndex, 0);
    const clamped = applyPendingKey(openState({ selectedIndex: 0 }), "k");
    assert.strictEqual(clamped.action, "move");
    assert.strictEqual(clamped.selectedIndex, 0);
  });

  test("arrow keys move like j/k", () => {
    assert.strictEqual(applyPendingKey(openState(), "\x1b[B").selectedIndex, 2);
    assert.strictEqual(applyPendingKey(openState(), "\x1b[A").selectedIndex, 0);
  });

  test("out-of-range selectedIndex is clamped before moving", () => {
    const result = applyPendingKey(openState({ selectedIndex: 99 }), "j");
    assert.strictEqual(result.action, "move");
    assert.strictEqual(result.selectedIndex, 2);
  });

  test("unknown key → none", () => {
    for (const key of ["x", "q", "f", ""]) {
      assert.strictEqual(applyPendingKey(openState(), key).action, "none");
    }
  });

  test("replying → every key is none (still owned)", () => {
    for (const key of ["\x1b", "j", "k", "1", "2", "3", "a", "n", "y", "\r", "x"]) {
      const result = applyPendingKey(openState({ replying: true }), key);
      assert.strictEqual(result.action, "none", `key ${JSON.stringify(key)}`);
      assert.strictEqual(result.replying, true);
    }
  });

  test("error state keeps the same rules: j/k move, Esc cancels, decisions act", () => {
    const errState = openState({ error: "boom" });
    assert.strictEqual(applyPendingKey(errState, "j").action, "move");
    assert.strictEqual(applyPendingKey(errState, "k").action, "move");
    assert.strictEqual(applyPendingKey(errState, "\x1b").action, "cancel");
    assert.strictEqual(applyPendingKey(errState, "\r").action, "once");
    assert.strictEqual(applyPendingKey(errState, "1").action, "once");
    assert.strictEqual(applyPendingKey(errState, "2").action, "always");
    assert.strictEqual(applyPendingKey(errState, "a").action, "always");
    assert.strictEqual(applyPendingKey(errState, "3").action, "reject");
    assert.strictEqual(applyPendingKey(errState, "n").action, "reject");
  });

  test("closed state is inert", () => {
    for (const key of ["\x1b", "j", "1", "a", "n", "y"]) {
      const result = applyPendingKey({ open: false, requests: [], selectedIndex: 0, error: null, replying: false }, key);
      assert.strictEqual(result.action, "none");
      assert.strictEqual(result.open, false);
    }
  });

  test("never throws on malformed state or keys", () => {
    const badStates = [undefined, null, {}, { open: true }, { open: true, requests: "nope", selectedIndex: "x" }, { open: true, requests: [], selectedIndex: 9 }];
    const badKeys = [undefined, null, 42, "", "\x1b", "j", "k", "1", "a", "n", "\r"];
    for (const state of badStates) {
      for (const key of badKeys) {
        let result;
        assert.doesNotThrow(() => { result = applyPendingKey(state, key); });
        assert.ok(result && typeof result.action === "string", `expected an action for ${JSON.stringify(state)} / ${JSON.stringify(key)}`);
      }
    }
  });
});

describe("createPendingRequestDialog", () => {
  const DEFAULT_REQUESTS = [
    { id: "req_one", action: "edit", resources: ["a.js"] },
    { id: "req_two", action: "write", resources: ["b.js"] },
    { id: "req_three", action: "delete", resources: ["c.js"] },
  ];

  function makeDialog({ requests = DEFAULT_REQUESTS, reply } = {}) {
    const spy = { renderCount: 0, notices: [], successCount: 0, cancelCount: 0, replyCalls: [] };
    const dialog = createPendingRequestDialog({
      getRequests: () => requests,
      reply: async (args) => {
        spy.replyCalls.push(args);
        if (reply) return await reply(args);
      },
      render: () => { spy.renderCount++; },
      showNotice: (text) => { spy.notices.push(text); },
      onSuccess: () => { spy.successCount++; },
      onCancel: () => { spy.cancelCount++; },
    });
    return { dialog, spy };
  }

  // Let the fire-and-forget reply settle (bounded poll).
  const settle = async (pred) => {
    for (let i = 0; i < 100; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  test("opens on 'r' when the snapshot has requests", async () => {
    const { dialog, spy } = makeDialog();
    assert.strictEqual(await dialog.handleKey("r"), true);
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(dialog.state.requests.length, 3);
    assert.strictEqual(dialog.state.selectedIndex, 0);
    assert.strictEqual(dialog.state.replying, false);
    assert.ok(spy.renderCount > 0, "the caller's render was called");
  });

  test("'r' with an empty snapshot is not owned and does not open", async () => {
    const { dialog, spy } = makeDialog({ requests: [] });
    assert.strictEqual(await dialog.handleKey("r"), false);
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(spy.renderCount, 0, "no render happens");
  });

  test("malformed snapshot records are dropped", async () => {
    const { dialog } = makeDialog({ requests: [{ id: "ok", action: "edit" }, { id: "  " }, { noId: true }, null] });
    assert.strictEqual(await dialog.handleKey("r"), true);
    assert.strictEqual(dialog.state.requests.length, 1);
    assert.strictEqual(dialog.state.requests[0].id, "ok");
  });

  test("non-r key while closed is not owned", async () => {
    const { dialog } = makeDialog();
    for (const key of ["j", "k", "a", "m", "q", "\r", "\x1b", ""]) {
      assert.strictEqual(await dialog.handleKey(key), false, `key ${JSON.stringify(key)}`);
    }
    assert.strictEqual(dialog.state.open, false);
  });

  test("'r' while open is owned but inert", async () => {
    const { dialog, spy } = makeDialog();
    await dialog.handleKey("r");
    assert.strictEqual(await dialog.handleKey("r"), true);
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(spy.replyCalls.length, 0);
  });

  test("success path: Enter fires the reply, closes with a notice, and fires onSuccess", async () => {
    let resolveReply;
    const gate = new Promise((r) => { resolveReply = r; });
    const { dialog, spy } = makeDialog({ reply: () => gate });
    await dialog.handleKey("r");
    assert.strictEqual(await dialog.handleKey("\r"), true);
    assert.strictEqual(dialog.state.replying, true, "reply is in flight");
    assert.deepStrictEqual(spy.replyCalls, [{ requestId: "req_one", decision: "once" }]);
    resolveReply();
    await settle(() => spy.notices.length > 0);
    assert.match(spy.notices[0], /Replied: once to edit/);
    assert.strictEqual(dialog.state.open, false, "dialog closes on success");
    assert.strictEqual(dialog.state.replying, false);
    assert.strictEqual(spy.successCount, 1, "onSuccess fired once");
  });

  test("missing action falls back to 'the request' in the notice", async () => {
    const { dialog, spy } = makeDialog({ requests: [{ id: "req_one", resources: [] }] });
    await dialog.handleKey("r");
    await dialog.handleKey("\r");
    await settle(() => spy.notices.length > 0);
    assert.match(spy.notices[0], /Replied: once to the request/);
  });

  test("decision keys fire the reply with their decision and close", async () => {
    for (const [key, decision] of [["2", "always"], ["a", "always"], ["3", "reject"], ["n", "reject"]]) {
      const { dialog, spy } = makeDialog();
      await dialog.handleKey("r");
      await dialog.handleKey("j"); // move onto the second request
      assert.strictEqual(dialog.state.selectedIndex, 1);
      assert.strictEqual(await dialog.handleKey(key), true);
      await settle(() => spy.notices.length > 0);
      assert.deepStrictEqual(spy.replyCalls[0], { requestId: "req_two", decision });
      assert.match(spy.notices[0], new RegExp(`Replied: ${decision} to write`));
      assert.strictEqual(spy.successCount, 1);
    }
  });

  test("failure path: rejection keeps the dialog open in the error state", async () => {
    const { dialog, spy } = makeDialog({ reply: async () => { throw new Error("permission denied"); } });
    await dialog.handleKey("r");
    await dialog.handleKey("\r");
    await settle(() => dialog.state.error !== null);
    assert.match(dialog.state.error, /permission denied/);
    assert.strictEqual(dialog.state.replying, false, "replying is cleared");
    assert.strictEqual(dialog.state.open, true, "dialog stays open");
    assert.strictEqual(spy.notices.length, 0, "no success notice");
    assert.strictEqual(spy.successCount, 0);
  });

  test("failure path: a later decision key re-triggers the reply", async () => {
    let attempts = 0;
    const requests = [{ id: "req_one", action: "edit", resources: [] }];
    const { dialog, spy } = makeDialog({
      requests,
      reply: async () => {
        attempts++;
        if (attempts === 1) throw new Error("transient failure");
      },
    });
    await dialog.handleKey("r");
    await dialog.handleKey("\r");
    await settle(() => dialog.state.error !== null);
    assert.strictEqual(dialog.state.error, "transient failure");
    await dialog.handleKey("\r"); // retry — the error state keeps decision keys live
    await settle(() => spy.notices.length > 0);
    assert.strictEqual(attempts, 2);
    assert.strictEqual(spy.replyCalls.length, 2);
    assert.deepStrictEqual(spy.replyCalls[1], { requestId: "req_one", decision: "once" });
    assert.strictEqual(dialog.state.open, false);
  });

  test("Esc-cancel fires onCancel once and closes", async () => {
    const { dialog, spy } = makeDialog();
    await dialog.handleKey("r");
    assert.strictEqual(await dialog.handleKey("\x1b"), true);
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(spy.cancelCount, 1);
    assert.strictEqual(spy.successCount, 0);
    assert.strictEqual(spy.notices.length, 0);
  });

  test("Esc while replying is inert", async () => {
    let resolveReply;
    const gate = new Promise((resolve) => { resolveReply = resolve; });
    const { dialog, spy } = makeDialog({ reply: () => gate });
    await dialog.handleKey("r");
    await dialog.handleKey("\r");
    assert.strictEqual(dialog.state.replying, true);
    assert.strictEqual(await dialog.handleKey("\x1b"), true);
    assert.strictEqual(dialog.state.replying, true, "still replying");
    assert.strictEqual(dialog.state.open, true, "still open");
    assert.strictEqual(spy.cancelCount, 0);
    resolveReply();
    await settle(() => spy.notices.length > 0);
    assert.strictEqual(dialog.state.open, false, "the reply still closes the dialog");
  });

  test("re-opens with a fresh snapshot on every 'r'", async () => {
    let fetchCount = 0;
    const dialog = createPendingRequestDialog({
      getRequests: () => {
        fetchCount++;
        return [{ id: "req_one", action: "edit", resources: [] }];
      },
      reply: async () => {},
      render: () => {},
    });
    await dialog.handleKey("r");
    await dialog.handleKey("\x1b");
    await dialog.handleKey("r");
    assert.strictEqual(fetchCount, 2, "getRequests is called on every open");
    assert.strictEqual(dialog.state.open, true);
  });
});

describe("unified list (permission + form)", () => {
  const makeForm = () => ({
    kind: "form",
    id: "form_1",
    title: "Deploy?",
    fields: [
      { key: "env", type: "string", required: true, options: [{ value: "prod" }, { value: "staging" }] },
      { key: "tags", type: "multiselect", options: [{ value: "a" }, { value: "b" }] },
    ],
  });

  const DEFAULT_UNIFIED = () => [
    { id: "req_one", action: "edit", resources: ["a.js"] },
    makeForm(),
  ];

  const makeUnifiedDialog = ({ requests = DEFAULT_UNIFIED(), reply, replyForm, openCode } = {}) => {
    const spy = { notices: [], successCount: 0, cancelCount: 0, replyCalls: [], formCalls: [], openCodeCount: 0, renderCount: 0 };
    const dialog = createPendingRequestDialog({
      getRequests: () => requests,
      reply: async (args) => { spy.replyCalls.push(args); if (reply) await reply(args); return { ok: true }; },
      replyForm: async (args) => { spy.formCalls.push(args); if (replyForm) await replyForm(args); return { ok: true }; },
      openCode: async () => { spy.openCodeCount++; if (openCode) await openCode(); },
      render: () => { spy.renderCount++; },
      showNotice: (text) => spy.notices.push(text),
      onSuccess: () => spy.successCount++,
      onCancel: () => spy.cancelCount++,
    });
    return { dialog, spy };
  };

  const settle = async (pred) => {
    for (let i = 0; i < 100; i++) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 1));
    }
  };

  test("untagged rows are treated as permission rows (handler + formatter)", async () => {
    const { dialog, spy } = makeUnifiedDialog({ requests: [{ id: "r_untagged", action: "edit", resources: [] }, makeForm()] });
    await dialog.handleKey("r");
    assert.strictEqual(dialog.state.requests.length, 2);
    assert.strictEqual(dialog.state.requests[0].kind, "permission");
    assert.strictEqual(dialog.state.requests[1].kind, "form");
    // A decision key on the untagged row acts as a permission reply.
    await dialog.handleKey("\r");
    await settle(() => spy.replyCalls.length > 0);
    assert.deepStrictEqual(spy.replyCalls[0], { requestId: "r_untagged", decision: "once" });
  });

  test("opens with rows in order; the formatter lists permission and form rows", async () => {
    const { dialog } = makeUnifiedDialog();
    await dialog.handleKey("r");
    assert.deepStrictEqual(dialog.state.requests.map((r) => r.kind), ["permission", "form"]);
    assert.deepStrictEqual(dialog.state.requests.map((r) => r.id), ["req_one", "form_1"]);
    const rendered = formatPendingDialog({ requests: dialog.state.requests, selectedIndex: 0, cols: 80, rows: 24 });
    const text = rendered.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("edit"), "permission row rendered");
    assert.ok(text.includes("form: Deploy?"), "form row rendered");
  });

  test("form rows ignore decision keys (owned, inert)", async () => {
    const { dialog, spy } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j"); // move onto the form row
    assert.strictEqual(dialog.state.selectedIndex, 1);
    for (const key of ["1", "y", "2", "a", "3", "n"]) {
      assert.strictEqual(await dialog.handleKey(key), true, `key ${JSON.stringify(key)}`);
    }
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(spy.replyCalls.length, 0, "no permission reply on a form row");
    assert.strictEqual(dialog.state.selectedIndex, 1, "selection unchanged");
  });

  test("permission keys act on the permission row of a unified list", async () => {
    const { dialog, spy } = makeUnifiedDialog();
    await dialog.handleKey("r");
    assert.strictEqual(dialog.state.selectedIndex, 0); // permission row
    await dialog.handleKey("\r");
    await settle(() => spy.replyCalls.length > 0);
    assert.deepStrictEqual(spy.replyCalls[0], { requestId: "req_one", decision: "once" });
    assert.match(spy.notices[0], /Replied: once to edit/);
    assert.strictEqual(spy.successCount, 1);
    assert.strictEqual(dialog.state.open, false);
  });

  test("Enter on a form row enters the answering sub-flow", async () => {
    const { dialog } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j"); // move onto the form row
    await dialog.handleKey("\r"); // Enter on the form row
    assert.strictEqual(dialog.state.stage, "answer");
    assert.strictEqual(dialog.state.form.id, "form_1");
    assert.strictEqual(dialog.state.form.title, "Deploy?");
    assert.strictEqual(dialog.state.form.fields.length, 2);
    assert.strictEqual(dialog.state.fieldIndex, 0);
    assert.strictEqual(dialog.state.optionIndex, -1);
    assert.deepStrictEqual(dialog.state.answers, {});
    assert.strictEqual(dialog.state.open, true, "dialog stays open in the answer view");
    const rendered = formatFormAnswerDialog({
      form: dialog.state.form,
      answers: dialog.state.answers,
      fieldIndex: dialog.state.fieldIndex,
      optionIndex: dialog.state.optionIndex,
      cols: 80, rows: 24,
    });
    const text = rendered.rawLines.map(VISIBLE).join("\n");
    assert.ok(text.includes("Deploy?"), "the answer view shows the form title");
    assert.ok(text.includes("env"), "the answer view shows the first field");
  });

  test("keys route through applyFormAnswerKey in the answer view", async () => {
    const { dialog } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j");
    await dialog.handleKey("\r");
    // space on the field row is inert
    await dialog.handleKey(" ");
    assert.deepStrictEqual(dialog.state.answers, {});
    // j moves onto the first option row of the selected field
    await dialog.handleKey("j");
    assert.strictEqual(dialog.state.optionIndex, 0);
    // space toggles the option
    await dialog.handleKey(" ");
    assert.deepStrictEqual(dialog.state.answers, { env: "prod" });
  });

  test("o in the list view fires the openCode hook, awaited, and closes silently", async () => {
    let openCodeCalls = 0;
    let hookSaw = null;
    const { dialog, spy } = makeUnifiedDialog({
      openCode: async () => {
        openCodeCalls++;
        hookSaw = { open: dialog.state.open, stage: dialog.state.stage };
      },
    });
    await dialog.handleKey("r");
    const result = await dialog.handleKey("o");
    assert.strictEqual(result, true, "o is owned");
    assert.strictEqual(openCodeCalls, 1, "openCode fired exactly once");
    assert.deepStrictEqual(hookSaw, { open: true, stage: "list" }, "the hook runs while the dialog is still open");
    assert.strictEqual(dialog.state.open, false, "the dialog closes silently (stage reset)");
    assert.strictEqual(dialog.state.stage, "list");
    assert.strictEqual(spy.cancelCount, 0, "onCancel never fires for openCode");
    assert.strictEqual(spy.successCount, 0, "onSuccess never fires for openCode");
    assert.strictEqual(spy.notices.length, 0, "no success notice");
    assert.strictEqual(dialog.state.open, false);
  });

  test("o in the answer view fires the same silent hand-off", async () => {
    const { dialog, spy } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j");
    await dialog.handleKey("\r"); // enter answer view
    assert.strictEqual(dialog.state.stage, "answer");
    const result = await dialog.handleKey("o");
    assert.strictEqual(result, true);
    assert.strictEqual(spy.openCodeCount, 1);
    assert.strictEqual(spy.cancelCount, 0);
    assert.strictEqual(spy.successCount, 0);
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(dialog.state.stage, "list");
  });

  test("Esc in the answer view backs to the list view and discards the draft", async () => {
    const { dialog, spy } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j");
    await dialog.handleKey("\r"); // enter answer view
    await dialog.handleKey("j"); // move onto the first option
    await dialog.handleKey(" "); // toggle the first option
    assert.deepStrictEqual(dialog.state.answers, { env: "prod" });
    await dialog.handleKey("\x1b"); // Esc → back to list
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(dialog.state.stage, "list", "back on the list view");
    assert.deepStrictEqual(dialog.state.answers, {}, "draft answers discarded");
    assert.strictEqual(dialog.state.fieldIndex, 0);
    assert.strictEqual(dialog.state.optionIndex, -1);
    assert.strictEqual(dialog.state.selectedIndex, 1, "the form row is still selected");
    assert.strictEqual(spy.cancelCount, 0, "no onCancel — this is dismiss, not cancel");
    assert.strictEqual(spy.successCount, 0);
    // The list view still shows the form row with the same selection
    assert.ok(dialog.state.requests[1].kind === "form");
  });

  test("the form-reply lifecycle: answer → replyForm → notice → success → closed", async () => {
    const { dialog, spy } = makeUnifiedDialog();
    await dialog.handleKey("r");
    await dialog.handleKey("j");
    await dialog.handleKey("\r"); // enter the answer view
    await dialog.handleKey("j"); // move to first option row
    await dialog.handleKey(" "); // toggle 'prod'
    await dialog.handleKey("\r"); // Enter → validate + submit
    // The reply is fire-and-forget
    await settle(() => spy.formCalls.length > 0);
    assert.deepStrictEqual(spy.formCalls[0], { formId: "form_1", answer: { env: "prod" } });
    await settle(() => spy.notices.length > 0);
    assert.match(spy.notices[0], /Answered: Deploy\?/);
    assert.strictEqual(spy.successCount, 1);
    assert.strictEqual(spy.cancelCount, 0);
    assert.strictEqual(dialog.state.open, false, "dialog closes after success");
  });

  test("a failing replyForm keeps the dialog open in the error state", async () => {
    const { dialog, spy } = makeUnifiedDialog({
      replyForm: async () => { throw new Error("form submit failed"); },
    });
    await dialog.handleKey("r");
    await dialog.handleKey("j");
    await dialog.handleKey("\r");
    await dialog.handleKey("j");
    await dialog.handleKey(" ");
    await dialog.handleKey("\r");
    await settle(() => dialog.state.error !== null);
    assert.match(dialog.state.error, /form submit failed/);
    assert.strictEqual(spy.successCount, 0);
    assert.strictEqual(dialog.state.open, true, "dialog stays open");
    assert.strictEqual(dialog.state.stage, "answer");
  });

  test("empty-snapshot open: a snapshot of only malformed form rows does not open", async () => {
    const { dialog } = makeUnifiedDialog({ requests: [{ kind: "form", id: "", fields: [] }] });
    assert.strictEqual(await dialog.handleKey("r"), false);
    assert.strictEqual(dialog.state.open, false);
  });
});
