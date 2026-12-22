import { describe, test } from "node:test";
import assert from "node:assert";
import { createCommitDialog } from "../src/dialog.js";

const CURRENT_DIR = "/tmp/difflux-session-test";

function setup({ staged = true, commitError = null, onSuccess = null } = {}) {
  const calls = { hasStagedChanges: 0, commitChanges: [] };
  const renders = [];
  let refreshCount = 0;
  const git = {
    hasStagedChanges: async () => {
      calls.hasStagedChanges += 1;
      return staged;
    },
    commitChanges: async (dir, message) => {
      calls.commitChanges.push({ dir, message });
      if (commitError) throw commitError;
    },
  };
  const dialog = createCommitDialog({
    currentDir: CURRENT_DIR,
    render: () => renders.push(1),
    scheduleRefresh: () => { refreshCount += 1; },
    git,
    ...(onSuccess ? { onSuccess } : {}),
  });
  return {
    dialog,
    calls,
    renders,
    getRefreshCount: () => refreshCount,
  };
}

describe("createCommitDialog", () => {
  test("the commit dialog shows the cursor on render and hides it on close", async () => {
    const { dialog } = setup();
    const writes = [];
    const orig = process.stdout.write;
    process.stdout.write = (chunk) => { writes.push(String(chunk)); return true; };
    try {
      await dialog.handleKey("c");
      dialog.overlayRender();
      assert(writes.join("").includes("\x1b[?25h"), "the commit dialog shows the cursor on render");
      await dialog.handleKey("\x1b");
      dialog.overlayRender();
      assert(writes.join("").includes("\x1b[?25l"), "the commit dialog hides the cursor on close");
    } finally {
      process.stdout.write = orig;
    }
  });

  test("closed + 'c' opens the dialog, renders, and fires the staged-hint check", async () => {
    const { dialog, calls, renders } = setup({ staged: true });
    const handled = await dialog.handleKey("c");
    assert.strictEqual(handled, true, "key is owned by the dialog");
    assert.strictEqual(dialog.state.open, true);
    assert.ok(renders.length >= 1, "render was called");
    // The staged-hint refresh is fire-and-forget — let it settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(calls.hasStagedChanges >= 1, "hasStagedChanges was called");
    assert.strictEqual(dialog.state.staged, true);
  });

  test("open + printable key appends to the message and renders", async () => {
    const { dialog, renders } = setup();
    await dialog.handleKey("c");
    const handled = await dialog.handleKey("a");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.message, "a");
    assert.ok(renders.length >= 1, "render was called");
  });

  test("open + backspace shortens the message", async () => {
    const { dialog } = setup();
    await dialog.handleKey("c");
    await dialog.handleKey("a");
    await dialog.handleKey("b");
    const handled = await dialog.handleKey("\x7f");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.message, "a");
    assert.strictEqual(dialog.state.open, true);
  });

  test("open + Esc closes the dialog and clears the message", async () => {
    const { dialog } = setup();
    await dialog.handleKey("c");
    await dialog.handleKey("a");
    await dialog.handleKey("b");
    const handled = await dialog.handleKey("\x1b");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(dialog.state.message, "");
    assert.strictEqual(dialog.state.error, null);
  });

  test("open + Enter with an empty message sets the error and stays open", async () => {
    const { dialog, calls } = setup();
    await dialog.handleKey("c");
    const handled = await dialog.handleKey("\r");
    assert.strictEqual(handled, true);
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(dialog.state.error, "Commit message cannot be empty");
    assert.strictEqual(calls.commitChanges.length, 0, "commitChanges was not called");
  });

  test("open + Enter with a message commits and closes the dialog", async () => {
    const { dialog, calls, getRefreshCount } = setup();
    await dialog.handleKey("c");
    await dialog.handleKey("h");
    await dialog.handleKey("i");
    const handled = await dialog.handleKey("\r");
    assert.strictEqual(handled, true);
    assert.strictEqual(calls.commitChanges.length, 1, "commitChanges called once");
    assert.deepStrictEqual(calls.commitChanges[0], { dir: CURRENT_DIR, message: "hi" });
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(dialog.state.message, "");
    assert.strictEqual(getRefreshCount(), 1, "scheduleRefresh was called");
  });

  test("a failed commit keeps the dialog open with the error message", async () => {
    const { dialog, calls } = setup({ commitError: new Error("commit failed") });
    await dialog.handleKey("c");
    await dialog.handleKey("h");
    const handled = await dialog.handleKey("\r");
    assert.strictEqual(handled, true);
    assert.strictEqual(calls.commitChanges.length, 1);
    assert.strictEqual(dialog.state.open, true);
    assert.strictEqual(dialog.state.committing, false);
    assert.strictEqual(dialog.state.error, "commit failed");
  });

  test("the staged hint resolves to true and renders", async () => {
    const { dialog, calls, renders } = setup({ staged: true });
    await dialog.handleKey("c");
    // The staged-hint refresh is fire-and-forget — let it settle.
    await dialog.refreshStagedHint();
    assert.ok(calls.hasStagedChanges >= 1, "hasStagedChanges was called");
    assert.strictEqual(dialog.state.staged, true);
    assert.ok(renders.length >= 2, `render was called again after the staged update: ${renders.length}`);
  });

  test("a closed dialog is not opened by other keys (returns false)", async () => {
    const { dialog, renders } = setup();
    const handled = await dialog.handleKey("j");
    assert.strictEqual(handled, false);
    assert.strictEqual(dialog.state.open, false);
    assert.strictEqual(renders.length, 0);
  });

  describe("onSuccess hook", () => {
    test("fires once on a successful commit, after the dialog closes and scheduleRefresh runs", async () => {
      let successCount = 0;
      const { dialog, getRefreshCount } = setup({ onSuccess: () => { successCount++; } });
      await dialog.handleKey("c");
      await dialog.handleKey("h");
      await dialog.handleKey("i");
      const handled = await dialog.handleKey("\r");
      assert.strictEqual(handled, true);
      assert.strictEqual(successCount, 1, "onSuccess fired once");
      assert.strictEqual(dialog.state.open, false, "dialog closed");
      assert.strictEqual(getRefreshCount(), 1, "scheduleRefresh ran");
    });

    test("does not fire on empty-message validation failure", async () => {
      let successCount = 0;
      const { dialog } = setup({ onSuccess: () => { successCount++; } });
      await dialog.handleKey("c");
      const handled = await dialog.handleKey("\r");
      assert.strictEqual(handled, true);
      assert.strictEqual(dialog.state.open, true);
      assert.strictEqual(dialog.state.error, "Commit message cannot be empty");
      assert.strictEqual(successCount, 0, "onSuccess must not fire");
    });

    test("does not fire on a commit error", async () => {
      let successCount = 0;
      const { dialog } = setup({ commitError: new Error("commit failed"), onSuccess: () => { successCount++; } });
      await dialog.handleKey("c");
      await dialog.handleKey("h");
      const handled = await dialog.handleKey("\r");
      assert.strictEqual(handled, true);
      assert.strictEqual(dialog.state.open, true, "dialog stays open on error");
      assert.strictEqual(dialog.state.error, "commit failed");
      assert.strictEqual(successCount, 0, "onSuccess must not fire");
    });

    test("does not fire on Esc cancel", async () => {
      let successCount = 0;
      const { dialog } = setup({ onSuccess: () => { successCount++; } });
      await dialog.handleKey("c");
      await dialog.handleKey("a");
      const handled = await dialog.handleKey("\x1b");
      assert.strictEqual(handled, true);
      assert.strictEqual(dialog.state.open, false);
      assert.strictEqual(successCount, 0, "onSuccess must not fire");
    });

    test("a throwing hook never breaks the dialog", async () => {
      const { dialog, calls } = setup({ onSuccess: () => { throw new Error("hook blew up"); } });
      await dialog.handleKey("c");
      await dialog.handleKey("h");
      const handled = await dialog.handleKey("\r");
      assert.strictEqual(handled, true);
      assert.strictEqual(calls.commitChanges.length, 1, "commit still ran");
      assert.strictEqual(dialog.state.open, false, "dialog still closed");
    });
  });
});
