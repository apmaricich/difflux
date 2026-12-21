import { describe, test } from "node:test";
import assert from "node:assert";
import { formatCommitDialog } from "../src/dialog.js";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

function visible(line) {
  return line.replace(ANSI_PATTERN, "");
}

describe("formatCommitDialog", () => {
  test("centers the box for an 80x24 terminal", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    const width = Math.min(64, Math.max(20, 80 - 4));
    assert.strictEqual(dialog.width, width);
    assert.strictEqual(dialog.height, 7);
    assert.strictEqual(dialog.lines, 7);
    assert.strictEqual(dialog.left, Math.floor((80 - width) / 2));
    assert.strictEqual(dialog.top, Math.floor((24 - 7) / 2));
    assert.strictEqual(dialog.rawLines.length, 7);
  });

  test("every rendered line fits the terminal width (80x24 and 30x10)", () => {
    for (const [cols, rows] of [[80, 24], [30, 10]]) {
      const dialog = formatCommitDialog({ message: "a relatively long commit message that may need to truncate", cols, rows });
      for (const line of dialog.rawLines) {
        assert.ok(visible(line).length <= dialog.width, `line width ${visible(line).length} exceeds box width ${dialog.width}`);
        assert.ok(visible(line).length <= cols, `line width ${visible(line).length} exceeds terminal width ${cols}`);
      }
    }
  });

  test("sanitizes the message: ANSI escapes and control characters are stripped", () => {
    const dialog = formatCommitDialog({ message: "hello\x1b[31mworld\x07", cols: 80, rows: 24 });
    const joined = dialog.rawLines.join("\n");
    assert.ok(joined.includes("hello"), "message prefix survives");
    assert.ok(joined.includes("world"), "message tail survives");
    assert.ok(!joined.includes("\x1b[31m"), "message's red escape is stripped (no error row rendered)");
    assert.ok(!joined.includes("\x07"), "control characters are stripped");
  });

  test("a long message is truncated with an ellipsis", () => {
    const dialog = formatCommitDialog({ message: "a".repeat(200), cols: 80, rows: 24 });
    const inputRow = visible(dialog.rawLines[2]);
    assert.ok(inputRow.includes("…"), "input row contains an ellipsis");
    assert.ok(inputRow.length <= 64, `input row within box width: ${inputRow.length}`);
  });

  test("error row renders a red error line when provided, blank otherwise", () => {
    const withError = formatCommitDialog({ message: "x", error: "boom", cols: 80, rows: 24 });
    const errorLine = visible(withError.rawLines[4]);
    assert.ok(withError.rawLines.join("\n").includes("\x1b[31m"), "ANSI.RED present");
    assert.ok(errorLine.includes("Error: boom"), `error line contains the message: ${errorLine}`);

    const withoutError = formatCommitDialog({ message: "x", cols: 80, rows: 24 });
    assert.ok(!withoutError.rawLines.join("\n").includes("\x1b[31m"), "no red escapes without an error");
    assert.strictEqual(visible(withoutError.rawLines[4]).replace(/[│ ]/g, ""), "", "error row is blank without an error");
  });

  test("committing state shows a committing hint and no block cursor", () => {
    const dialog = formatCommitDialog({ message: "wip", committing: true, cols: 80, rows: 24 });
    const hintLine = visible(dialog.rawLines[5]);
    assert.ok(hintLine.includes("Committing"), `hint line contains Committing: ${hintLine}`);
    assert.ok(!dialog.rawLines.join("\n").includes("█"), "no active block cursor while committing");
  });

  test("message with newlines is collapsed to a single line", () => {
    const dialog = formatCommitDialog({ message: "line1\nline2\r\nline3", cols: 80, rows: 24 });
    for (const line of dialog.rawLines) {
      assert.ok(!line.includes("\n"), "no raw newline in any rendered line");
      assert.ok(!line.includes("\r"), "no raw carriage return in any rendered line");
    }
    const joined = visible(dialog.rawLines.join("\n"));
    assert.ok(joined.includes("line1 line2 line3"), `collapsed message: ${joined}`);
  });

  test("input row shows a block cursor when not committing", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    assert.ok(dialog.rawLines[2].includes("█"), "block cursor at end of input row");
  });

  test("tiny terminal (20x8): box stays fully on screen", () => {
    const dialog = formatCommitDialog({ message: "tiny", cols: 20, rows: 8 });
    assert.ok(dialog.top >= 1, `top >= 1: ${dialog.top}`);
    assert.ok(dialog.top + dialog.height <= 8, `top + height <= rows: ${dialog.top} + ${dialog.height}`);
    assert.ok(dialog.left >= 0, `left >= 0: ${dialog.left}`);
    assert.ok(dialog.left + dialog.width <= 20, `left + width <= cols: ${dialog.left} + ${dialog.width}`);
  });

  test("staged hint: null and undefined render the neutral hint", () => {
    for (const staged of [null, undefined]) {
      const dialog = formatCommitDialog({ message: "x", staged, cols: 80, rows: 24 });
      const hint = visible(dialog.rawLines[5]);
      assert.ok(hint.includes("Enter to commit · Esc to cancel"), `neutral hint: ${hint}`);
      assert.ok(!hint.includes("stage everything"), "neutral hint does not mention stage everything");
      assert.ok(!hint.includes("staged files"), "neutral hint does not mention staged files");
    }
  });

  test("staged hint: false renders the stage-everything hint", () => {
    const dialog = formatCommitDialog({ message: "x", staged: false, cols: 80, rows: 24 });
    const hint = visible(dialog.rawLines[5]);
    assert.ok(hint.includes("stage everything"), `hint includes stage everything: ${hint}`);
    assert.ok(!hint.includes("staged files"), "hint does not mention staged files");
  });

  test("staged hint: true renders the commit-staged-files hint", () => {
    const dialog = formatCommitDialog({ message: "x", staged: true, cols: 80, rows: 24 });
    const hint = visible(dialog.rawLines[5]);
    assert.ok(hint.includes("staged files"), `hint includes staged files: ${hint}`);
    assert.ok(!hint.includes("stage everything"), "hint does not mention stage everything");
  });

  test("committing state wins over a staged hint", () => {
    const dialog = formatCommitDialog({ message: "x", staged: true, committing: true, cols: 80, rows: 24 });
    const hint = visible(dialog.rawLines[5]);
    assert.ok(hint.includes("Committing"), `committing hint wins: ${hint}`);
    assert.ok(!hint.includes("staged files"), "committing hint does not mention staged files");
  });

  test("box geometry: width is capped at 64 and at least 10, lines count matches height", () => {
    const dialog = formatCommitDialog({ message: "x", cols: 80, rows: 24 });
    assert.ok(dialog.width <= 64, "width capped at 64");
    assert.ok(dialog.width >= 10, "width at least 10");
    assert.strictEqual(dialog.lines, dialog.height);
  });
});
describe("rounded dim borders", () => {
  test("top and bottom borders use rounded corner glyphs, dim-wrapped, no + or -", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    const top = dialog.rawLines[0];
    const bottom = dialog.rawLines[dialog.rawLines.length - 1];
    assert.ok(top.includes("╭") && top.includes("╮"), "top border uses rounded corners");
    assert.ok(bottom.includes("╰") && bottom.includes("╯"), "bottom border uses rounded corners");
    assert.ok(!/[+-]/.test(visible(top)), "top border has no + or - glyphs");
    assert.ok(!/[+-]/.test(visible(bottom)), "bottom border has no + or - glyphs");
    assert.ok(top.includes("\x1b[2m"), "top border carries the DIM escape");
    assert.ok(bottom.includes("\x1b[2m"), "bottom border carries the DIM escape");
    assert.ok(visible(top).length <= dialog.width, `top border width ${visible(top).length} within box width ${dialog.width}`);
    assert.ok(visible(bottom).length <= dialog.width, `bottom border width ${visible(bottom).length} within box width ${dialog.width}`);
    assert.strictEqual(visible(top).length, dialog.width, "top border renders at exactly the box width");
    assert.strictEqual(visible(bottom).length, dialog.width, "bottom border renders at exactly the box width");
  });

  test("interior rows begin and end with a dim-wrapped │ border", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    for (let i = 1; i < dialog.rawLines.length - 1; i++) {
      const line = dialog.rawLines[i];
      const lineVisible = visible(line);
      assert.ok(lineVisible.startsWith("│"), `row ${i} begins with │ (visible: ${JSON.stringify(lineVisible.slice(0, 8))})`);
      assert.ok(lineVisible.endsWith("│"), `row ${i} ends with │ (visible tail: ${JSON.stringify(lineVisible.slice(-8))})`);
      assert.ok(line.startsWith("\x1b[2m│"), `row ${i} opens with the dim-wrapped left border`);
      assert.ok(line.endsWith("\x1b[2m│\x1b[0m"), `row ${i} closes with the dim-wrapped right border`);
    }
  });

  test("every raw line stays within the box width and the terminal", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    for (const line of dialog.rawLines) {
      assert.ok(visible(line).length <= dialog.width, `line width ${visible(line).length} exceeds box width ${dialog.width}`);
      assert.ok(visible(line).length <= 80, `line width ${visible(line).length} exceeds terminal width`);
    }
  });

  test("geometry stays centered and clamped for an 80x24 terminal", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    assert.strictEqual(dialog.width, 64);
    assert.strictEqual(dialog.height, 7);
    assert.strictEqual(dialog.lines, 7);
    assert.strictEqual(dialog.left, Math.floor((80 - 64) / 2));
    assert.strictEqual(dialog.top, Math.floor((24 - 7) / 2));
    assert.strictEqual(dialog.rawLines.length, 7);
  });

  test("cursorCol is the absolute 1-indexed column just past the input content", () => {
    const dialog = formatCommitDialog({ message: "hello", cols: 80, rows: 24 });
    const inputRowVisible = visible(dialog.rawLines[2]);
    const blockCursorIndex = inputRowVisible.indexOf("█");
    assert.ok(blockCursorIndex > 0, "block cursor present in the input row");
    // visible[0] (the │) sits in the box's left edge column, dialog.left + 1.
    const blockCursorScreenCol = dialog.left + 1 + blockCursorIndex;
    assert.strictEqual(dialog.cursorCol, blockCursorScreenCol + 1, "cursor lands just past the block cursor");
    assert.ok(dialog.cursorCol <= 80, `cursor column ${dialog.cursorCol} within the terminal`);
  });
});
