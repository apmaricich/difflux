import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { resolveEditorCommand } from "../src/editor.js";
import { resolveEditorTarget } from "../src/session-helpers.js";

describe("resolveEditorCommand", () => {
  test("$EDITOR wins over $VISUAL", () => {
    assert.deepStrictEqual(
      resolveEditorCommand({ EDITOR: "nano", VISUAL: "vim" }),
      { cmd: "nano", args: [] },
    );
  });

  test("$VISUAL is used when $EDITOR is missing, empty, or whitespace-only", () => {
    assert.deepStrictEqual(resolveEditorCommand({ VISUAL: "nano" }), { cmd: "nano", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: "", VISUAL: "nano" }), { cmd: "nano", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: "   ", VISUAL: "nano" }), { cmd: "nano", args: [] });
  });

  test("$VISUAL is used when $EDITOR is not a string", () => {
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: 42, VISUAL: "nano" }), { cmd: "nano", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: ["code"], VISUAL: "nano" }), { cmd: "nano", args: [] });
  });

  test("falls back to vim when both are missing, empty, or unusable", () => {
    assert.deepStrictEqual(resolveEditorCommand({}), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: "", VISUAL: "" }), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: "   ", VISUAL: "\t\n" }), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand({ EDITOR: 123, VISUAL: true }), { cmd: "vim", args: [] });
  });

  test("splits the value on whitespace naively into cmd and args", () => {
    assert.deepStrictEqual(
      resolveEditorCommand({ EDITOR: "code --wait" }),
      { cmd: "code", args: ["--wait"] },
    );
    assert.deepStrictEqual(
      resolveEditorCommand({ EDITOR: "  code   --wait  --foo  " }),
      { cmd: "code", args: ["--wait", "--foo"] },
    );
    assert.deepStrictEqual(
      resolveEditorCommand({ VISUAL: "emacs -nw" }),
      { cmd: "emacs", args: ["-nw"] },
    );
  });

  test("never throws and returns a valid shape with weird env inputs", () => {
    assert.deepStrictEqual(resolveEditorCommand(null), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand(42), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand("just a string"), { cmd: "vim", args: [] });
    assert.deepStrictEqual(resolveEditorCommand([]), { cmd: "vim", args: [] });
    const res = resolveEditorCommand();
    assert.equal(typeof res.cmd, "string");
    assert.ok(res.cmd !== "");
    assert.ok(Array.isArray(res.args));
  });
});

describe("resolveEditorTarget (diff view)", () => {
  const LINES = [
    "● ./a.js (+3, -2)",           // 0 header
    "@@ -10,5 +12,7 @@",            // 1 anchor
    "  3 │    7  context content",  // 2 context
    "  — │    9  added content",    // 3 unpaired addition
    "   5 │    —  deleted content", // 4 deletion-only
    "··· 5 unchanged lines ···",   // 5 gap
    "\\ No newline at end of file", // 6 metadata
    "just some text",               // 7 plain text
    "● ./b.js (+1, -1)",           // 8 header (second file)
    "@@ -40,2 +50,2 @@",            // 9 bare anchor (second file)
    "  3 │   9  context content for b", // 10 context in second file
    "   5 │    —  deleted line for b", // 11 deletion-only in second file
  ];

  test("header line yields { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 0), { path: "a.js" });
    assert.deepStrictEqual(resolveEditorTarget(LINES, 8), { path: "b.js" });
  });

  test("collapsed staged line yields { path } with no line", () => {
    const lines = ["Staged:", "● ./a.js (+1, -1) (staged)"];
    assert.deepStrictEqual(resolveEditorTarget(lines, 1), { path: "a.js" });
  });

  test("context line yields the new-side number", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 2), { path: "a.js", line: 7 });
    assert.deepStrictEqual(resolveEditorTarget(LINES, 10), { path: "b.js", line: 9 });
  });

  test("unpaired addition line yields the new-side number", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 3), { path: "a.js", line: 9 });
  });

  test("deletion-only line yields the new-side start of the anchor above it", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 4), { path: "a.js", line: 12 });
    assert.deepStrictEqual(resolveEditorTarget(LINES, 11), { path: "b.js", line: 50 });
  });

  test("deletion-only line with no anchor above the cursor falls back to file-only", () => {
    const lines = [
      "● ./a.js (+1, -1)",
      "   5 │    —  deleted content",
    ];
    assert.deepStrictEqual(resolveEditorTarget(lines, 1), { path: "a.js" });
  });

  test("bare anchor line yields { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 1), { path: "a.js" });
    assert.deepStrictEqual(resolveEditorTarget(LINES, 9), { path: "b.js" });
  });

  test("gap line yields { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 5), { path: "a.js" });
  });

  test("metadata line yields { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 6), { path: "a.js" });
  });

  test("non-gutter text yields { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(LINES, 7), { path: "a.js" });
  });

  test("no header at-or-above the cursor returns undefined", () => {
    const lines = ["just some text", "another line", "  3 │    7  content"];
    assert.strictEqual(resolveEditorTarget(lines, 0), undefined);
    assert.strictEqual(resolveEditorTarget(lines, 1), undefined);
    assert.strictEqual(resolveEditorTarget(lines, 2), undefined);
  });

  test("returns undefined for empty/undefined lines and weird cursors", () => {
    assert.strictEqual(resolveEditorTarget([], 0), undefined);
    assert.strictEqual(resolveEditorTarget(undefined, 0), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], 5), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], -1), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], 1.5), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], "1"), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], NaN), undefined);
    assert.strictEqual(resolveEditorTarget(["● ./a.js (+1, -1)"], null), undefined);
    assert.strictEqual(resolveEditorTarget([""], 0), undefined);
    assert.strictEqual(resolveEditorTarget(["   "], 0), undefined);
  });

  test("same results with ANSI escapes applied", () => {
    for (const open of ["\x1b[2m", "\x1b[1m", "\x1b[31m"]) {
      const lines = LINES.map((line) => (line ? `${open}${line}\x1b[0m` : line));
      assert.deepStrictEqual(resolveEditorTarget(lines, 0), { path: "a.js" });
      assert.deepStrictEqual(resolveEditorTarget(lines, 2), { path: "a.js", line: 7 });
      assert.deepStrictEqual(resolveEditorTarget(lines, 3), { path: "a.js", line: 9 });
      assert.deepStrictEqual(resolveEditorTarget(lines, 4), { path: "a.js", line: 12 });
      assert.deepStrictEqual(resolveEditorTarget(lines, 5), { path: "a.js" });
      assert.deepStrictEqual(resolveEditorTarget(lines, 6), { path: "a.js" });
      assert.deepStrictEqual(resolveEditorTarget(lines, 7), { path: "a.js" });
      assert.deepStrictEqual(resolveEditorTarget(lines, 8), { path: "b.js" });
      assert.deepStrictEqual(resolveEditorTarget(lines, 10), { path: "b.js", line: 9 });
      assert.deepStrictEqual(resolveEditorTarget(lines, 11), { path: "b.js", line: 50 });
    }
  });

  test("does not mutate the input lines array", () => {
    const lines = [...LINES];
    const snapshot = [...LINES];
    resolveEditorTarget(lines, 2);
    resolveEditorTarget(lines, 4);
    resolveEditorTarget(lines, 11);
    assert.deepStrictEqual(lines, snapshot);
  });
});

describe("resolveEditorTarget (tree view)", () => {
  const TREE_LINES = [
    "Modified:",                  // 0 section header
    ".",                          // 1 root line
    "├── src/",                    // 2 directory
    "│   ├── a.js (+1, -1)",       // 3 file
    "│   └── b.js (+2, -0)",       // 4 file
    "└── README.md (+1, -1)",      // 5 file
  ];

  test("file lines resolve to { path } with no line", () => {
    assert.deepStrictEqual(resolveEditorTarget(TREE_LINES, 3, { isTree: true }), { path: "src/a.js" });
    assert.deepStrictEqual(resolveEditorTarget(TREE_LINES, 4, { isTree: true }), { path: "src/b.js" });
    assert.deepStrictEqual(resolveEditorTarget(TREE_LINES, 5, { isTree: true }), { path: "README.md" });
  });

  test("collapsed staged line resolves to { path } with no line", () => {
    const lines = ["Staged:", "● ./src/a.js (+3, -1) (staged)"];
    assert.deepStrictEqual(resolveEditorTarget(lines, 1, { isTree: true }), { path: "src/a.js" });
  });

  test("directory / section header / root lines return undefined", () => {
    assert.strictEqual(resolveEditorTarget(TREE_LINES, 0, { isTree: true }), undefined);
    assert.strictEqual(resolveEditorTarget(TREE_LINES, 1, { isTree: true }), undefined);
    assert.strictEqual(resolveEditorTarget(TREE_LINES, 2, { isTree: true }), undefined);
  });

  test("blank line returns undefined", () => {
    const lines = ["Modified:", "", ".", "└── a.js (+1, -1)"];
    assert.strictEqual(resolveEditorTarget(lines, 1, { isTree: true }), undefined);
  });

  test("does not mutate the input lines array", () => {
    const lines = [...TREE_LINES];
    const snapshot = [...TREE_LINES];
    resolveEditorTarget(lines, 3, { isTree: true });
    assert.deepStrictEqual(lines, snapshot);
  });
});
