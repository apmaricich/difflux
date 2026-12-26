import { describe, test } from "node:test";
import assert from "node:assert";
import {
  applyHelpKey,
  contentRowCount,
  createHelpDialog,
  formatHelpDialog,
  renderHelpDialog,
} from "../src/help-dialog.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

function visible(line) {
  return line.replace(ANSI_PATTERN, "");
}

describe("applyHelpKey", () => {
  test("closed + '?' opens the dialog at offset 0", () => {
    const { state, action } = applyHelpKey({ open: false, scrollOffset: 0 }, "?");
    assert.strictEqual(action, "open");
    assert.strictEqual(state.open, true);
    assert.strictEqual(state.scrollOffset, 0);
  });

  test("closed + any other key is inert", () => {
    for (const key of ["x", "q", "j", "/", "\r"]) {
      const { state, action } = applyHelpKey({ open: false, scrollOffset: 0 }, key);
      assert.strictEqual(action, "none", `key ${JSON.stringify(key)} should be inert`);
      assert.strictEqual(state.open, false);
    }
  });

  test("open + Esc variants close the dialog", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const { state, action } = applyHelpKey({ open: true, scrollOffset: 3 }, key);
      assert.strictEqual(action, "close");
      assert.strictEqual(state.open, false);
      assert.strictEqual(state.scrollOffset, 0, "closing resets the scroll offset");
    }
  });

  test("open + '?' closes the dialog", () => {
    const { state, action } = applyHelpKey({ open: true, scrollOffset: 1 }, "?");
    assert.strictEqual(action, "close");
    assert.strictEqual(state.open, false);
    assert.strictEqual(state.scrollOffset, 0);
  });

  test("open + Enter (\\r and \\n) closes the dialog", () => {
    for (const key of ["\r", "\n"]) {
      const { state, action } = applyHelpKey({ open: true, scrollOffset: 2 }, key);
      assert.strictEqual(action, "close");
      assert.strictEqual(state.open, false);
    }
  });

  test("open + j/Down scrolls down one row", () => {
    for (const key of ["j", "\x1b[B"]) {
      const { state, action } = applyHelpKey({ open: true, scrollOffset: 2 }, key, { maxScroll: 9 });
      assert.strictEqual(action, "scroll");
      assert.strictEqual(state.open, true);
      assert.strictEqual(state.scrollOffset, 3);
    }
  });

  test("open + k/Up scrolls up one row", () => {
    for (const key of ["k", "\x1b[A"]) {
      const { state, action } = applyHelpKey({ open: true, scrollOffset: 2 }, key, { maxScroll: 9 });
      assert.strictEqual(action, "scroll");
      assert.strictEqual(state.open, true);
      assert.strictEqual(state.scrollOffset, 1);
    }
  });

  test("open + g jumps to the top", () => {
    const { state, action } = applyHelpKey({ open: true, scrollOffset: 5 }, "g", { maxScroll: 9 });
    assert.strictEqual(action, "scroll");
    assert.strictEqual(state.scrollOffset, 0);
  });

  test("open + G jumps to maxScroll", () => {
    const { state, action } = applyHelpKey({ open: true, scrollOffset: 2 }, "G", { maxScroll: 9 });
    assert.strictEqual(action, "scroll");
    assert.strictEqual(state.scrollOffset, 9);
  });

  test("scroll is clamped to [0, maxScroll]", () => {
    const atBottom = applyHelpKey({ open: true, scrollOffset: 9 }, "j", { maxScroll: 9 });
    assert.strictEqual(atBottom.action, "scroll");
    assert.strictEqual(atBottom.state.scrollOffset, 9);
    const atTop = applyHelpKey({ open: true, scrollOffset: 0 }, "k", { maxScroll: 9 });
    assert.strictEqual(atTop.action, "scroll");
    assert.strictEqual(atTop.state.scrollOffset, 0);
  });

  test("open + inert key stays open with the offset unchanged", () => {
    for (const key of ["x", "q", "/", "a"]) {
      const { state, action } = applyHelpKey({ open: true, scrollOffset: 2 }, key, { maxScroll: 9 });
      assert.strictEqual(action, "none", `key ${JSON.stringify(key)} should be inert`);
      assert.strictEqual(state.open, true);
      assert.strictEqual(state.scrollOffset, 2);
    }
  });

  test("default maxScroll is 0: G clamps to 0", () => {
    const { state, action } = applyHelpKey({ open: true, scrollOffset: 3 }, "G");
    assert.strictEqual(action, "scroll");
    assert.strictEqual(state.scrollOffset, 0);
  });
});

describe("contentRowCount", () => {
  test("counts the rows of each mode (headers + blank separator included)", () => {
    assert.strictEqual(contentRowCount("nav"), 18); // shared header+7 rows + blank + mode header + 8 entries
    assert.strictEqual(contentRowCount("select"), 14); // shared header+7 rows + blank + mode header + 4 entries
    assert.strictEqual(contentRowCount("app"), 12); // shared header+7 rows + blank + mode header + 2 entries
  });

  test("unknown modes fall back to nav", () => {
    assert.strictEqual(contentRowCount("bogus"), contentRowCount("nav"));
  });
});

describe("formatHelpDialog", () => {
  test("geometry stays within the terminal bounds", () => {
    for (const [cols, rows] of [[80, 24], [60, 20], [30, 10], [24, 8]]) {
      const dialog = formatHelpDialog({ mode: "nav", cols, rows });
      assert.ok(Number.isFinite(dialog.top) && dialog.top >= 0, `top finite and >= 0: ${dialog.top}`);
      assert.ok(Number.isFinite(dialog.left) && dialog.left >= 0, `left finite and >= 0: ${dialog.left}`);
      assert.ok(dialog.top + dialog.height <= rows, `top + height <= rows: ${dialog.top} + ${dialog.height}`);
      assert.ok(dialog.left + dialog.width <= cols, `left + width <= cols: ${dialog.left} + ${dialog.width}`);
      assert.ok(dialog.rawLines.every((line) => visible(line).length <= dialog.width), "every raw line fits the box");
      assert.strictEqual(dialog.lines, dialog.rawLines.length);
      assert.strictEqual(dialog.height, dialog.rawLines.length);
    }
  });

  test("box width is capped at 64 and never below 24 on normal terminals", () => {
    const wide = formatHelpDialog({ mode: "nav", cols: 80, rows: 24 });
    assert.strictEqual(wide.width, 64);
    const narrow = formatHelpDialog({ mode: "nav", cols: 60, rows: 24 });
    assert.ok(narrow.width >= 24 && narrow.width <= 64, `width ${narrow.width} within [24, 64]`);
  });

  test("nav content lists SHARED, the '?' row and NAV MODE", () => {
    const dialog = formatHelpDialog({ mode: "nav", cols: 80, rows: 24 });
    const joined = visible(dialog.rawLines.join("\n"));
    assert.ok(joined.includes("SHARED"), "SHARED section header present");
    assert.ok(joined.includes("NAV MODE"), "NAV MODE header present");
    assert.ok(joined.includes("Toggle this dialog"), "'?' row present");
    assert.ok(joined.includes("Respond to a pending permission request"), "'r' row present");
    assert.ok(joined.includes("Keyboard shortcuts"), "title present");
    assert.ok(!joined.includes("Page Down") && !joined.includes("Page Up"), "no Page Up/Down row");
  });

  test("select content lists SELECT MODE and copy (y)", () => {
    const dialog = formatHelpDialog({ mode: "select", cols: 80, rows: 24 });
    const joined = visible(dialog.rawLines.join("\n"));
    assert.ok(joined.includes("SELECT MODE"), "SELECT MODE header present");
    assert.ok(joined.toLowerCase().includes("copy"), "copy row present");
    assert.ok(joined.includes("j/k/↑/↓"), "movement row present");
    assert.ok(!joined.includes("NAV MODE"), "nav section is not listed in select mode");
  });

  test("app content lists APP MODE and attach", () => {
    const dialog = formatHelpDialog({ mode: "app", cols: 80, rows: 24 });
    const joined = visible(dialog.rawLines.join("\n"));
    assert.ok(joined.includes("APP MODE"), "APP MODE header present");
    assert.ok(joined.includes("attach"), "attach row present");
    assert.ok(joined.includes("Launch opencode"), "launch-opencode row present");
    assert.ok(joined.includes("Open the attach picker (j/k move"), "the updated attach row is present (truncated to the box width)");
    assert.ok(!joined.includes("NAV MODE") && !joined.includes("SELECT MODE"), "other sections are not listed");
  });

  test("the hint row shows the scroll hint when content overflows", () => {
    const dialog = formatHelpDialog({ mode: "nav", cols: 80, rows: 12 });
    assert.ok(dialog.lines <= 12, `total height within rows: ${dialog.lines}`);
    const hint = visible(dialog.rawLines[dialog.rawLines.length - 2]);
    assert.ok(hint.includes("j/k scroll"), `scroll hint present: ${hint}`);
    assert.ok(hint.includes("Esc / ? to close"), `close hint present: ${hint}`);
  });

  test("the hint row shows only Esc / ? when everything fits", () => {
    const dialog = formatHelpDialog({ mode: "nav", cols: 80, rows: 24 });
    const hint = visible(dialog.rawLines[dialog.rawLines.length - 2]);
    assert.ok(hint.includes("Esc / ? to close"), `close hint present: ${hint}`);
    assert.ok(!hint.includes("j/k scroll"), `no scroll hint when content fits: ${hint}`);
  });

  test("scrollOffset beyond the max is clamped defensively", () => {
    const dialog = formatHelpDialog({ mode: "nav", cols: 80, rows: 12, scrollOffset: 999 });
    assert.strictEqual(dialog.rawLines.length, Math.min(12, 21));
    assert.ok(visible(dialog.rawLines.join("\n")).length > 0, "content rendered");
  });

  test("unknown mode falls back to the nav section", () => {
    const dialog = formatHelpDialog({ mode: "bogus", cols: 80, rows: 24 });
    const joined = visible(dialog.rawLines.join("\n"));
    assert.ok(joined.includes("NAV MODE"), "falls back to nav");
    assert.ok(!joined.includes("SELECT MODE") && !joined.includes("APP MODE"), "no other mode section");
  });

  test("inner content lines stay within the inner width at narrow cols", () => {
    const dialog = formatHelpDialog({ mode: "nav", cols: 60, rows: 24 });
    const inner = dialog.width - 4;
    assert.ok(inner > 0, "inner width is positive");
    for (const line of dialog.rawLines.slice(1, -1)) {
      const vis = visible(line);
      assert.ok(vis.length <= dialog.width, `line width ${vis.length} exceeds box width ${dialog.width}`);
      const innerContent = vis.slice(2, vis.length - 2);
      assert.ok(innerContent.length <= inner, `inner content width ${innerContent.length} exceeds inner width ${inner}`);
    }
  });
});

describe("renderHelpDialog", () => {
  test("writes absolute-positioned box lines to stdout", () => {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
    try {
      renderHelpDialog({ mode: "app", cols: 80, rows: 24 });
    } finally {
      process.stdout.write = orig;
    }
    const out = chunks.join("");
    assert.ok(out.includes("Keyboard shortcuts"), "box rendered");
    assert.ok(/\x1b\[\d+;\d+H/.test(out), "absolute cursor positioning used");
  });
});

describe("createHelpDialog", () => {
  function setupFactory({ mode = "nav" } = {}) {
    let renderCount = 0;
    const dialog = createHelpDialog({
      render: () => { renderCount += 1; },
      getMode: () => mode,
    });
    return { dialog, getRenderCount: () => renderCount };
  }

  test("closed + '?' opens the dialog and renders", async () => {
    const { dialog, getRenderCount } = setupFactory();
    const handled = await dialog.handleKey("?");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.open, true);
    assert.ok(getRenderCount() >= 1, "the caller's render ran");
  });

  test("closed + any other key is not consumed", async () => {
    for (const key of ["x", "a"]) {
      const { dialog, getRenderCount } = setupFactory();
      const handled = await dialog.handleKey(key);
      assert.strictEqual(handled, false, `closed + ${JSON.stringify(key)} is not consumed`);
      assert.strictEqual(dialog.state.open, false);
      assert.strictEqual(getRenderCount(), 0, "render was not called");
    }
  });

  test("open + '?' / Esc / Enter closes the dialog", async () => {
    for (const key of ["?", "\x1b", "\r"]) {
      const { dialog, getRenderCount } = setupFactory();
      await dialog.handleKey("?");
      const before = getRenderCount();
      const handled = await dialog.handleKey(key);
      assert.strictEqual(handled, true);
      assert.strictEqual(dialog.state.open, false);
      assert.strictEqual(dialog.state.scrollOffset, 0);
      assert.strictEqual(getRenderCount(), before + 1, "the caller's render ran");
    }
  });

  test("open + inert key is consumed: the modal owns the whole keyboard", async () => {
    const { dialog, getRenderCount } = setupFactory();
    await dialog.handleKey("?");
    const before = getRenderCount();
    const handled = await dialog.handleKey("q");
    assert.strictEqual(handled, true, "the open dialog consumes the key");
    assert.strictEqual(dialog.state.open, true, "the dialog stays open");
    assert.strictEqual(getRenderCount(), before + 1, "the caller's render ran");
  });

  test("open + inert keys other than 'q' are consumed too", async () => {
    for (const key of ["x", "a", "/"]) {
      const { dialog } = setupFactory();
      await dialog.handleKey("?");
      const handled = await dialog.handleKey(key);
      assert.strictEqual(handled, true, `open + ${JSON.stringify(key)} is consumed`);
      assert.strictEqual(dialog.state.open, true);
    }
  });

  test("overlayRender writes the box when open and nothing when closed", async () => {
    const chunks = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { chunks.push(String(chunk)); return true; };
    try {
      const { dialog } = setupFactory();
      dialog.overlayRender();
      assert.strictEqual(chunks.join(""), "", "no output while closed");
      await dialog.handleKey("?");
      dialog.overlayRender();
      assert.ok(chunks.join("").includes("Keyboard shortcuts"), "box rendered while open");
    } finally {
      process.stdout.write = orig;
    }
  });

  test("a throwing getMode degrades to nav and never crashes", async () => {
    const dialog = createHelpDialog({
      render: () => {},
      getMode: () => { throw new Error("boom"); },
    });
    const handled = await dialog.handleKey("?");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.open, true);
    // overlayRender must not throw either:
    dialog.overlayRender();
  });

  test("j/G scroll and clamp through the factory's own geometry", async () => {
    const origLines = process.env.LINES;
    const origColumns = process.env.COLUMNS;
    process.env.LINES = "8";
    process.env.COLUMNS = "80";
    try {
      const dialog = createHelpDialog({ render: () => {}, getMode: () => "nav" });
      await dialog.handleKey("?"); // open
      const jHandled = await dialog.handleKey("j"); // 1
      assert.strictEqual(jHandled, true, "open + j is consumed");
      assert.strictEqual(dialog.state.scrollOffset, 1);
      await dialog.handleKey("G"); // maxScroll = 18 - 4 = 14
      assert.strictEqual(dialog.state.scrollOffset, 14);
      await dialog.handleKey("j"); // clamped at 14
      assert.strictEqual(dialog.state.scrollOffset, 14);
      await dialog.handleKey("g"); // back to the top
      assert.strictEqual(dialog.state.scrollOffset, 0);
    } finally {
      if (origLines === undefined) delete process.env.LINES;
      else process.env.LINES = origLines;
      if (origColumns === undefined) delete process.env.COLUMNS;
      else process.env.COLUMNS = origColumns;
    }
  });

  test("state is exposed as a defensive copy", async () => {
    const { dialog } = setupFactory();
    await dialog.handleKey("?");
    const snapshot = dialog.state;
    snapshot.open = false;
    assert.strictEqual(dialog.state.open, true, "the factory's state is not mutated by the snapshot");
  });
});
