import { describe, test } from "node:test";
import assert from "node:assert";
import {
  MODES,
  applyModeKey,
  selectionRange,
  clampSelection,
  selectionText,
} from "../src/modes.js";

describe("applyModeKey", () => {
  test("v from nav enters select", () => {
    const { mode, action } = applyModeKey(MODES.NAV, "v");
    assert.strictEqual(mode, MODES.SELECT);
    assert.strictEqual(action, "enter-select");
  });

  test("v in select exits back to nav", () => {
    const { mode, action } = applyModeKey(MODES.SELECT, "v");
    assert.strictEqual(mode, MODES.NAV);
    assert.strictEqual(action, "exit-to-nav");
  });

  test("v in app enters select", () => {
    const { mode, action } = applyModeKey(MODES.APP, "v");
    assert.strictEqual(mode, MODES.SELECT);
    assert.strictEqual(action, "enter-select");
  });

  test("i from nav enters app", () => {
    const { mode, action } = applyModeKey(MODES.NAV, "i");
    assert.strictEqual(mode, MODES.APP);
    assert.strictEqual(action, "enter-app");
  });

  test("i from select enters app", () => {
    const { mode, action } = applyModeKey(MODES.SELECT, "i");
    assert.strictEqual(mode, MODES.APP);
    assert.strictEqual(action, "enter-app");
  });

  test("i in app exits back to nav", () => {
    const { mode, action } = applyModeKey(MODES.APP, "i");
    assert.strictEqual(mode, MODES.NAV);
    assert.strictEqual(action, "exit-to-nav");
  });

  test("Esc in nav is inert", () => {
    const { mode, action } = applyModeKey(MODES.NAV, "\x1b");
    assert.strictEqual(mode, MODES.NAV);
    assert.strictEqual(action, "none");
  });

  test("Esc in select exits back to nav", () => {
    const { mode, action } = applyModeKey(MODES.SELECT, "\x1b");
    assert.strictEqual(mode, MODES.NAV);
    assert.strictEqual(action, "exit-to-nav");
  });

  test("Esc in app exits back to nav", () => {
    const { mode, action } = applyModeKey(MODES.APP, "\x1b");
    assert.strictEqual(mode, MODES.NAV);
    assert.strictEqual(action, "exit-to-nav");
  });

  test("other keys are inert in every mode", () => {
    for (const mode of [MODES.NAV, MODES.SELECT, MODES.APP]) {
      for (const key of ["j", "/", "q", "\x1b[A", "", 42]) {
        const result = applyModeKey(mode, key);
        assert.strictEqual(result.mode, mode, `mode preserved for ${JSON.stringify(key)} in ${mode}`);
        assert.strictEqual(result.action, "none", `action none for ${JSON.stringify(key)} in ${mode}`);
      }
    }
  });

  test("enters select from an unknown mode, exits select, exits app back to nav", () => {
    assert.deepStrictEqual(applyModeKey("bogus", "v"), { mode: MODES.SELECT, action: "enter-select" });
    assert.deepStrictEqual(applyModeKey("bogus", "i"), { mode: MODES.APP, action: "enter-app" });
    assert.deepStrictEqual(applyModeKey("bogus", "\x1b"), { mode: MODES.NAV, action: "exit-to-nav" });
  });

  test("returns a safe default for junk input", () => {
    assert.deepStrictEqual(applyModeKey(null, null), { mode: MODES.NAV, action: "none" });
    assert.deepStrictEqual(applyModeKey(undefined, undefined), { mode: MODES.NAV, action: "none" });
  });
});

describe("selectionRange", () => {
  test("returns null for a null/missing selection", () => {
    assert.strictEqual(selectionRange(null), null);
    assert.strictEqual(selectionRange(undefined), null);
    assert.strictEqual(selectionRange("nope"), null);
    assert.strictEqual(selectionRange(42), null);
  });

  test("returns null for an invalid selection", () => {
    assert.strictEqual(selectionRange({}), null);
    assert.strictEqual(selectionRange({ anchor: NaN, head: 1 }), null);
    assert.strictEqual(selectionRange({ anchor: 1, head: "banana" }), null);
  });

  test("single equal anchor/head stays in place", () => {
    assert.deepStrictEqual(selectionRange({ anchor: 3, head: 3 }), { start: 3, end: 3 });
  });

  test("mixed anchor/head is sorted ascending", () => {
    assert.deepStrictEqual(selectionRange({ anchor: 5, head: 2 }), { start: 2, end: 5 });
    assert.deepStrictEqual(selectionRange({ anchor: 2, head: 5 }), { start: 2, end: 5 });
  });
});

describe("clampSelection", () => {
  test("clamps both endpoints into [0, lineCount - 1]", () => {
    assert.deepStrictEqual(clampSelection({ anchor: -5, head: 99 }, 10), { anchor: 0, head: 9 });
    assert.deepStrictEqual(clampSelection({ anchor: 0, head: 10 }, 10), { anchor: 0, head: 9 });
    assert.deepStrictEqual(clampSelection({ anchor: 3, head: 4 }, 10), { anchor: 3, head: 4 });
  });

  test("returns null for a null/missing selection", () => {
    assert.strictEqual(clampSelection(null, 10), null);
    assert.strictEqual(clampSelection(undefined, 10), null);
    assert.strictEqual(clampSelection("nope", 10), null);
  });

  test("returns null for a degenerate lineCount", () => {
    assert.strictEqual(clampSelection({ anchor: 0, head: 1 }, 0), null);
    assert.strictEqual(clampSelection({ anchor: 0, head: 1 }, -1), null);
    assert.strictEqual(clampSelection({ anchor: 0, head: 1 }, NaN), null);
    assert.strictEqual(clampSelection({ anchor: 0, head: 1 }, "nope"), null);
  });

  test("returns null for an invalid selection", () => {
    assert.strictEqual(clampSelection({}, 10), null);
    assert.strictEqual(clampSelection({ anchor: NaN, head: 1 }, 10), null);
    assert.strictEqual(clampSelection({ anchor: 1, head: "banana" }, 10), null);
  });
});

describe("selectionText", () => {
  test("returns empty output for null/invalid range", () => {
    assert.strictEqual(selectionText(["a"], null), "");
    assert.strictEqual(selectionText(["a"], undefined), "");
    assert.strictEqual(selectionText(["a"], "nope"), "");
    assert.strictEqual(selectionText(["a"], {}), "");
    assert.strictEqual(selectionText(["a"], { start: NaN, end: 0 }), "");
  });

  test("returns empty output for an empty range", () => {
    assert.strictEqual(selectionText(["a", "b"], { start: 2, end: 0 }), "");
  });

  test("treats missing lines as empty", () => {
    assert.strictEqual(selectionText(["a", "b"], { start: 0, end: 2 }), "a\nb\n");
  });

  test("strips ANSI escapes from each line", () => {
    assert.strictEqual(selectionText(["\x1b[32mhello\x1b[0m"], { start: 0, end: 0 }), "hello");
  });

  test("strips control characters from each line", () => {
    assert.strictEqual(selectionText(["foo\x07bar\x1b[1m"], { start: 0, end: 0 }), "foobar");
  });

  test("collapses newlines within a line to a single space", () => {
    assert.strictEqual(selectionText(["a\nb\rc"], { start: 0, end: 0 }), "a b c");
  });

  test("collapses whitespace runs and trims", () => {
    assert.strictEqual(selectionText(["  a   b  "], { start: 0, end: 0 }), "a b");
  });

  test("returns empty output for empty lines", () => {
    assert.strictEqual(selectionText([""], { start: 0, end: 0 }), "");
    assert.strictEqual(selectionText(["   ", ""], { start: 0, end: 1 }), "\n");
  });

  test("joins a multi-line range with newlines", () => {
    assert.strictEqual(selectionText(["alpha", "beta", "gamma"], { start: 0, end: 2 }), "alpha\nbeta\ngamma");
    assert.strictEqual(selectionText(["alpha", "beta", "gamma"], { start: 1, end: 2 }), "beta\ngamma");
  });
});
