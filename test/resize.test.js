import { describe, test } from "node:test";
import assert from "node:assert";
import { getTerminalDimensions } from "../src/terminal.js";
import { normalizeScrollState, pageUpOffset, pageDownOffset } from "../src/watch.js";

describe("terminal resize behavior", () => {
  test("detects smaller terminal after SIGWINCH", () => {
    process.env.LINES = "40";
    process.env.COLUMNS = "120";
    const before = getTerminalDimensions();
    assert.strictEqual(before.rows, 40);

    process.env.LINES = "20";
    process.env.COLUMNS = "80";
    const after = getTerminalDimensions();
    assert.strictEqual(after.rows, 20, "Should detect smaller height after resize");
    assert.strictEqual(after.cols, 80, "Should detect smaller width after resize");
  });

  test("detects larger terminal after SIGWINCH", () => {
    process.env.LINES = "20";
    process.env.COLUMNS = "80";
    const before = getTerminalDimensions();
    assert.strictEqual(before.rows, 20);

    process.env.LINES = "50";
    process.env.COLUMNS = "150";
    const after = getTerminalDimensions();
    assert.strictEqual(after.rows, 50, "Should detect larger height after resize");
    assert.strictEqual(after.cols, 150, "Should detect larger width after resize");
  });

  test("scroll offset clamped when terminal shrinks", () => {
    // 100 lines of content, terminal shrinks so visible rows = 8, maxOffset = 92
    const content = Array(100).fill("line").join("\n");
    const dims = { rows: 10, cols: 80 };

    // User was scrolled to old bottom (at the bottom of a taller layout):
    // follows to the new bottom.
    const followState = { scrollOffset: 99, maxScrollOffset: 98 };
    normalizeScrollState(followState, content, dims);
    assert.strictEqual(followState.maxScrollOffset, 92, "Max offset computed from shrink");
    assert.strictEqual(followState.scrollOffset, 92, "User at bottom follows new bottom");

    // User scrolled up (not at old bottom): position preserved, still within bounds.
    const preserveState = { scrollOffset: 10, maxScrollOffset: 50 };
    normalizeScrollState(preserveState, content, dims);
    assert.strictEqual(preserveState.maxScrollOffset, 92);
    assert.strictEqual(preserveState.scrollOffset, 10, "User scrolled up keeps position");
  });

  test("scroll offset preserved when terminal grows", () => {
    const content = Array(100).fill("line").join("\n");
    // Terminal grows to 100 rows: visible = 98, maxOffset = 2
    const dims = { rows: 100, cols: 80 };

    // User was at the bottom of the old (smaller) layout: follows new bottom.
    const followState = { scrollOffset: 50, maxScrollOffset: 50 };
    normalizeScrollState(followState, content, dims);
    assert.strictEqual(followState.maxScrollOffset, 2);
    assert.strictEqual(followState.scrollOffset, 2, "User at old bottom follows new bottom");

    // User scrolled up: preserved (clamped to 2).
    const preserveState = { scrollOffset: 50, maxScrollOffset: 50 };
    preserveState.scrollOffset = 1;
    preserveState.maxScrollOffset = 2; // not at bottom anymore
    normalizeScrollState(preserveState, content, dims);
    assert.strictEqual(preserveState.scrollOffset, 1, "User scrolled up keeps position");
    assert.strictEqual(preserveState.maxScrollOffset, 2);
  });

  test("initial state starts at the top, not at the bottom", () => {
    const content = Array(100).fill("line").join("\n");
    const dims = { rows: 10, cols: 80 }; // maxOffset = 92

    // Fresh watch session: both offsets are 0. This must NOT be treated
    // as "at the bottom" — the view starts at the first line.
    const state = { scrollOffset: 0, maxScrollOffset: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.scrollOffset, 0, "Initial view starts at the top");
    assert.strictEqual(state.maxScrollOffset, 92, "Max offset computed from content size");
  });

  test("max offset zero when content fits entirely", () => {
    const content = Array(10).fill("line").join("\n");
    const dims = { rows: 50, cols: 80 }; // visible rows = 48, maxOffset = 0

    const state = { scrollOffset: 5, maxScrollOffset: 10 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.maxScrollOffset, 0, "No scrolling when content fits");
    assert.strictEqual(state.scrollOffset, 0, "Offset clamped to zero");
  });
});

describe("page up/down scrolling", () => {
  test("pageUpOffset jumps one page up and clamps at 0", () => {
    assert.strictEqual(pageUpOffset(100, 20), 80, "jumps one page up");
    assert.strictEqual(pageUpOffset(10, 20), 0, "clamps at top");
    assert.strictEqual(pageUpOffset(0, 20), 0, "stays at top");
  });

  test("pageDownOffset jumps one page down and clamps at maxScrollOffset", () => {
    assert.strictEqual(pageDownOffset(0, 200, 20), 20, "jumps one page down");
    assert.strictEqual(pageDownOffset(190, 200, 20), 200, "clamps at max");
    assert.strictEqual(pageDownOffset(200, 200, 20), 200, "stays at max");
  });

  test("page jump preserves semantics after normalizeScrollState", () => {
    const content = Array(100).fill("line").join("\n");
    const dims = { rows: 10, cols: 80 }; // visible rows = 8, maxOffset = 92
    const state = { scrollOffset: 0, maxScrollOffset: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.maxScrollOffset, 92);

    state.scrollOffset = pageDownOffset(state.scrollOffset, state.maxScrollOffset, 8);
    assert.strictEqual(state.scrollOffset, 8, "page down moves one visible page");
    state.scrollOffset = pageDownOffset(state.scrollOffset, state.maxScrollOffset, 8);
    assert.strictEqual(state.scrollOffset, 16);
    state.scrollOffset = pageUpOffset(state.scrollOffset, 8);
    assert.strictEqual(state.scrollOffset, 8, "page up moves one visible page");

    // Jump to bottom via repeated page-downs; must not exceed max.
    for (let i = 0; i < 20; i++) {
      state.scrollOffset = pageDownOffset(state.scrollOffset, state.maxScrollOffset, 8);
    }
    assert.strictEqual(state.scrollOffset, 92, "clamps at maxScrollOffset");

    // Jump to top via repeated page-ups; must not go below 0.
    for (let i = 0; i < 20; i++) {
      state.scrollOffset = pageUpOffset(state.scrollOffset, 8);
    }
    assert.strictEqual(state.scrollOffset, 0, "clamps at top");
  });

  test("page jump on small content area (content fits) stays at 0", () => {
    const content = Array(10).fill("line").join("\n");
    const dims = { rows: 50, cols: 80 }; // visible rows = 48, maxOffset = 0
    const state = { scrollOffset: 0, maxScrollOffset: 0 };
    normalizeScrollState(state, content, dims);
    assert.strictEqual(state.maxScrollOffset, 0);
    state.scrollOffset = pageDownOffset(state.scrollOffset, state.maxScrollOffset, 48);
    assert.strictEqual(state.scrollOffset, 0, "content fits: no scrolling");
    state.scrollOffset = pageUpOffset(state.scrollOffset, 48);
    assert.strictEqual(state.scrollOffset, 0);
  });
});
