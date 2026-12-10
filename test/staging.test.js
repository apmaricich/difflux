import { describe, test } from "node:test";
import assert from "node:assert";
import {
  parseDiffHeaderPath,
  resolveDiffViewFilePath,
  treeFilePathAt,
} from "../src/watch.js";

describe("parseDiffHeaderPath", () => {
  test("parses a plain path", () => {
    assert.strictEqual(parseDiffHeaderPath("● ./src/foo.js (+3, -1)"), "src/foo.js");
  });

  test("parses paths with a status marker", () => {
    assert.strictEqual(parseDiffHeaderPath("● M ./a/b.js (+2, -1)"), "a/b.js");
    assert.strictEqual(parseDiffHeaderPath("● A ./new.txt (+5, -0)"), "new.txt");
  });

  test("parses paths with spaces", () => {
    assert.strictEqual(parseDiffHeaderPath("● ./my dir/file.js (+1, -1)"), "my dir/file.js");
  });

  test("parses paths ending in digits", () => {
    assert.strictEqual(parseDiffHeaderPath("● ./file2.js (+1, -0)"), "file2.js");
  });

  test("returns undefined for non-header lines", () => {
    assert.strictEqual(parseDiffHeaderPath("not a header"), undefined);
    assert.strictEqual(parseDiffHeaderPath(""), undefined);
    assert.strictEqual(parseDiffHeaderPath("● ./foo.js (+1, -1) extra"), undefined);
  });
});

describe("resolveDiffViewFilePath", () => {
  const lines = [
    "● ./a.js (+1, -1)",
    "  content line one",
    "",
    "● ./b.js (+1, -0)",
    "  content two",
  ];

  test("resolves a header line to its file", () => {
    assert.strictEqual(resolveDiffViewFilePath(lines, 0), "a.js");
    assert.strictEqual(resolveDiffViewFilePath(lines, 3), "b.js");
  });

  test("resolves a content line to the header at-or-above it", () => {
    assert.strictEqual(resolveDiffViewFilePath(lines, 1), "a.js");
    assert.strictEqual(resolveDiffViewFilePath(lines, 4), "b.js");
  });

  test("returns undefined when there is no header at-or-above the cursor", () => {
    const fabricated = [
      "not a header",
      "",
      "● ./a.js (+1, -1)",
      "  content line one",
    ];
    assert.strictEqual(resolveDiffViewFilePath(fabricated, 0), undefined);
    assert.strictEqual(resolveDiffViewFilePath(fabricated, 1), undefined);
  });

  test("returns undefined for empty content and never throws", () => {
    assert.strictEqual(resolveDiffViewFilePath([], 0), undefined);
    assert.strictEqual(resolveDiffViewFilePath(undefined, 0), undefined);
  });
});

describe("treeFilePathAt", () => {
  test("resolves a file in a nested tree", () => {
    const lines = [
      ".",
      "├── src/",
      "│   ├── a.js (+1, -1)",
      "│   └── b.js (+2, -0)",
      "└── README.md (+1, -1)",
    ];
    assert.deepStrictEqual(treeFilePathAt(lines, 2, 3), { path: "src/a.js", isNew: false });
    assert.deepStrictEqual(treeFilePathAt(lines, 3, 3), { path: "src/b.js", isNew: false });
    assert.deepStrictEqual(treeFilePathAt(lines, 4, 3), { path: "README.md", isNew: false });
  });

  test("returns undefined for the root line and a directory line", () => {
    const lines = [
      ".",
      "├── src/",
      "│   ├── a.js (+1, -1)",
      "│   └── b.js (+2, -0)",
      "└── README.md (+1, -1)",
    ];
    assert.strictEqual(treeFilePathAt(lines, 0, 3), undefined);
    assert.strictEqual(treeFilePathAt(lines, 1, 3), undefined);
  });

  test("resolves the untracked section and tracks the New suffix", () => {
    const lines = [
      "Modified:",
      ".",
      "└── a.js (+1, -1)",
      "",
      "Untracked:",
      ".",
      "└── new.txt (New)",
    ];
    assert.deepStrictEqual(treeFilePathAt(lines, 6, 3), { path: "new.txt", isNew: true });
    assert.deepStrictEqual(treeFilePathAt(lines, 2, 3), { path: "a.js", isNew: false });
    assert.strictEqual(treeFilePathAt(lines, 0, 3), undefined);
    assert.strictEqual(treeFilePathAt(lines, 1, 3), undefined);
    assert.strictEqual(treeFilePathAt(lines, 4, 3), undefined);
  });

  test("tracks directory names containing spaces", () => {
    const lines = [
      ".",
      "├── my dir/",
      "│   └── inner.js (+1, -1)",
    ];
    assert.deepStrictEqual(treeFilePathAt(lines, 2, 3), { path: "my dir/inner.js", isNew: false });
  });

  test("returns undefined for empty content and never throws", () => {
    assert.strictEqual(treeFilePathAt([], 0, 3), undefined);
    assert.strictEqual(treeFilePathAt(undefined, 0, 3), undefined);
  });
});
