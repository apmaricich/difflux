import { describe, test } from "node:test";
import assert from "node:assert";
import { applyDialogKey } from "../src/dialog.js";

const CLOSED = { open: false, message: "", error: null, committing: false, staged: null };

function openState(overrides = {}) {
  return { open: true, message: "", error: null, committing: false, staged: null, ...overrides };
}

describe("applyDialogKey", () => {
  test("closed + 'c' opens the dialog with an empty message", () => {
    const { dialogState, action } = applyDialogKey(CLOSED, "c");
    assert.strictEqual(action, "open");
    assert.deepStrictEqual(dialogState, { open: true, message: "", error: null, committing: false, staged: null });
  });

  test("closed + 'C' opens the dialog", () => {
    const { dialogState, action } = applyDialogKey(CLOSED, "C");
    assert.strictEqual(action, "open");
    assert.strictEqual(dialogState.open, true);
    assert.strictEqual(dialogState.staged, null);
  });

  test("closed + other keys do not open the dialog", () => {
    for (const key of ["j", "q", "Q", "G", "k", "h", "l", " ", "\x1b[A"]) {
      const { dialogState, action } = applyDialogKey(CLOSED, key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.strictEqual(dialogState.open, false, `still closed for ${JSON.stringify(key)}`);
    }
  });

  test("open + printable char appends to the message", () => {
    const { dialogState, action } = applyDialogKey(openState(), "a");
    assert.strictEqual(action, "none");
    assert.strictEqual(dialogState.message, "a");
    assert.strictEqual(dialogState.open, true);
  });

  test("open + backspace removes the last character (both backspace forms)", () => {
    for (const key of ["\x7f", "\b"]) {
      const { dialogState, action } = applyDialogKey(openState({ message: "ab" }), key);
      assert.strictEqual(action, "none");
      assert.strictEqual(dialogState.message, "a");
    }
  });

  test("open + backspace on an empty message is a no-op", () => {
    const { dialogState, action } = applyDialogKey(openState({ message: "" }), "\x7f");
    assert.strictEqual(action, "none");
    assert.strictEqual(dialogState.message, "");
  });

  test("open + Enter submits ('\\r' and '\\n'), message unchanged", () => {
    for (const key of ["\r", "\n"]) {
      const { dialogState, action } = applyDialogKey(openState({ message: "hi" }), key);
      assert.strictEqual(action, "submit");
      assert.strictEqual(dialogState.message, "hi");
      assert.strictEqual(dialogState.open, true);
    }
  });

  test("open + Enter on an empty message still submits (caller validates)", () => {
    const { dialogState, action } = applyDialogKey(openState({ message: "" }), "\r");
    assert.strictEqual(action, "submit");
    assert.strictEqual(dialogState.message, "");
  });

  test("open + ESC cancels and clears the dialog", () => {
    for (const key of ["\x1b", "\x1b[3~", "\x1b[27;2u"]) {
      const { dialogState, action } = applyDialogKey(
        openState({ message: "hi", error: "boom" }),
        key,
      );
      assert.strictEqual(action, "cancel", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(dialogState, { open: false, message: "", error: null, committing: false, staged: null });
    }
  });

  test("open + 'j' types the character, not a scroll", () => {
    const { dialogState, action } = applyDialogKey(openState({ message: "" }), "j");
    assert.strictEqual(action, "none");
    assert.strictEqual(dialogState.message, "j");
  });

  test("open + 'c' types the character, not a re-open", () => {
    const { dialogState, action } = applyDialogKey(openState({ message: "" }), "c");
    assert.strictEqual(action, "none");
    assert.strictEqual(dialogState.message, "c");
    assert.strictEqual(dialogState.open, true);
  });

  test("open + 'q' types the character, not a quit", () => {
    const { dialogState, action } = applyDialogKey(openState({ message: "" }), "q");
    assert.strictEqual(action, "none");
    assert.strictEqual(dialogState.message, "q");
  });

  test("open + committing ignores every key and preserves state", () => {
    const state = openState({ message: "keep", committing: true, error: null });
    for (const key of ["a", "\x7f", "\r", "\x1b", "j", " "]) {
      const { dialogState, action } = applyDialogKey(state, key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.deepStrictEqual(dialogState, state);
    }
  });

  test("open + escape sequences other than cancel forms are ignored", () => {
    for (const key of ["\x1b[A", "\x1b[B", "\x1b[D", "\x1b[C"]) {
      const { dialogState, action } = applyDialogKey(openState({ message: "x" }), key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.strictEqual(dialogState.message, "x");
    }
  });

  test("open + control characters are ignored", () => {
    for (const key of ["\x03", "\t", "\x00"]) {
      const { dialogState, action } = applyDialogKey(openState({ message: "x" }), key);
      assert.strictEqual(action, "none", `action for ${JSON.stringify(key)}`);
      assert.strictEqual(dialogState.message, "x");
    }
  });

  test("input state object is not mutated (immutability)", () => {
    const state = openState({ message: "ab" });
    const before = { ...state };
    applyDialogKey(state, "c");
    applyDialogKey(state, "\x7f");
    assert.deepStrictEqual(state, before);
  });
});
