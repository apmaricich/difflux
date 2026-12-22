import { describe, test } from "node:test";
import assert from "node:assert";
import {
  sanitizeForTerminal,
  formatDiffOutput,
  formatDiffBody,
  formatDiffSummary,
  formatTreeOutput,
  formatTreeSummary,
} from "../src/format.js";

// Strip ANSI escape sequences so content assertions can match plain text.
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

describe("sanitizeForTerminal", () => {
  test("preserves plain text unchanged", () => {
    assert.strictEqual(sanitizeForTerminal("hello world"), "hello world");
  });

  test("returns falsy input unchanged", () => {
    assert.strictEqual(sanitizeForTerminal(""), "");
    assert.strictEqual(sanitizeForTerminal(undefined), undefined);
    assert.strictEqual(sanitizeForTerminal(null), null);
  });

  test("strips ANSI color/SGR sequences", () => {
    assert.strictEqual(sanitizeForTerminal("\x1b[31mred\x1b[0m"), "red");
    assert.strictEqual(sanitizeForTerminal("\x1b[1;31mbold red\x1b[0m"), "bold red");
    assert.strictEqual(sanitizeForTerminal("\x1b[48;5;250mgray bg\x1b[0m"), "gray bg");
  });

  test("strips non-SGR control characters but keeps tabs and newlines", () => {
    assert.strictEqual(sanitizeForTerminal("a\x00b\x07c\x7fd"), "abcd");
    assert.strictEqual(sanitizeForTerminal("a\x1bb\x1cc"), "abc");
    assert.strictEqual(sanitizeForTerminal("a\tb\nc\rd"), "a\tb\nc\rd");
  });

  test("strips the ESC byte from non-SGR sequences (leaves the remainder)", () => {
    // The sanitizer removes whole SGR sequences (\x1b[...m) but only strips the
    // ESC control byte from other CSI sequences, leaving the remainder.
    const raw = "src/\x1b[2Kevil.js";
    assert.strictEqual(sanitizeForTerminal(raw), "src/[2Kevil.js");
    // Inside a repo-controlled path, SGR sequences are removed entirely.
    assert.strictEqual(sanitizeForTerminal("src/\x1b[31mevil.js"), "src/evil.js");
  });
});

describe("formatDiffOutput", () => {
  test("returns empty input unchanged", () => {
    assert.strictEqual(formatDiffOutput(""), "");
    assert.strictEqual(formatDiffOutput(undefined), undefined);
    assert.strictEqual(formatDiffOutput(null), null);
  });

  test("renders a simple modified file with added/deleted lines", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    const text = stripAnsi(out);
    assert(out.includes("./file.txt"), "Should show the file path");
    assert(text.includes("new"), "Should show the added line");
    assert(text.includes("old"), "Should show the deleted line");
    assert(out.includes("+1"), "Should show addition count");
    assert(out.includes("-1"), "Should show deletion count");
  });

  test("uses the b/ path in display for renamed files", () => {
    const diff = [
      "diff --git a/old-name.txt b/new-name.txt",
      "similarity index 90%",
      "rename from old-name.txt",
      "rename to new-name.txt",
      "index 111..222 100644",
      "--- a/old-name.txt",
      "+++ b/new-name.txt",
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("./new-name.txt"), "Display path should use the b/ (new) path");
    assert(!out.includes("./old-name.txt"), "Display path should not use the a/ (old) path");
  });

  test("handles a binary file hunk without breaking", () => {
    const diff = [
      "diff --git a/img.png b/img.png",
      "index aaa..bbb 100644",
      "Binary files a/img.png and b/img.png differ",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("./img.png"), "Should show the binary file path");
    assert(!out.includes("Binary files"), "Raw 'Binary files' line should not leak into output");
    assert(!out.includes("differ"), "Raw binary hunk line should not leak into output");
  });

  test("sanitizes ANSI escapes and control characters from repo content", () => {
    const diff = [
      "diff --git a/evil\x1b[38;5;123m.txt b/evil\x1b[38;5;123m.txt",
      "index 111..222 100644",
      "--- a/evil\x1b[38;5;123m.txt",
      "+++ b/evil\x1b[38;5;123m.txt",
      "@@ -1 +1 @@",
      "-evil\x1b[38;5;123m line\x07",
      "+evil line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(!out.includes("\x1b[38;5;123m"), "Raw injected escape sequence should be stripped");
    assert(!out.includes("\x07"), "Raw control character should be stripped");
    assert(out.includes("evil.txt"), "Sanitized path should still be displayed");
  });

  test("preserves multiple files with hunks joined by blank lines", () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "index 111..222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
      "diff --git a/b.txt b/b.txt",
      "index 333..444 100644",
      "--- a/b.txt",
      "+++ b/b.txt",
      "@@ -1 +1 @@",
      "-c",
      "+d",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("./a.txt"), "Should show first file");
    assert(out.includes("./b.txt"), "Should show second file");
  });
});

describe("summary header and status markers", () => {
  test("summary line shows totals across all files", () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "index 111..222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "+b2",
      "",
      "diff --git a/b.txt b/b.txt",
      "index 333..444 100644",
      "--- a/b.txt",
      "+++ b/b.txt",
      "@@ -1 +1 @@",
      "-c",
      "+d",
      "+d2",
      "+d3",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("2 files changed"), "Should count 2 files");
    assert(out.includes("+5"), "Should sum additions across files");
    assert(out.includes("-2"), "Should sum deletions across files");
  });

  test("summary uses singular for a single file", () => {
    const diff = [
      "diff --git a/a.txt b/a.txt",
      "index 111..222 100644",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("1 file changed"), "Should use singular for one file");
    assert(!out.includes("1 files changed"), "Should not pluralize for one file");
  });

  test("per-file status marker appears in the header", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, new Map([["file.txt", "M"]]), null);
    assert(out.includes("● M ./file.txt"), "Header should show the status marker");
  });

  test("no status map leaves the header unchanged", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("● ./file.txt"), "Header should render without marker");
    assert(!out.includes("● M"), "Should not invent a marker");
  });

  test("added file shows an A marker", () => {
    const diff = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "index 000..111",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1 @@",
      "+hello",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, new Map([["new.txt", "A"]]), null);
    assert(out.includes("● A ./new.txt"), "Header should show A marker");
  });

  test("deleted file with no hunks still renders header with marker", () => {
    const diff = [
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "index aaa..000",
      "--- a/gone.txt",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, new Map([["gone.txt", "D"]]), null);
    assert(out.includes("● D ./gone.txt"), "Header should show D marker");
    assert(out.includes("1 file changed"), "Summary should count the file");
  });

  test("rename shows an R marker keyed on the new path", () => {
    const diff = [
      "diff --git a/old-name.txt b/new-name.txt",
      "similarity index 90%",
      "rename from old-name.txt",
      "rename to new-name.txt",
      "index 111..222 100644",
      "--- a/old-name.txt",
      "+++ b/new-name.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, new Map([["new-name.txt", "R"]]), null);
    assert(out.includes("● R ./new-name.txt"), "Header should show R marker keyed on new path");
    assert(!out.includes("./old-name.txt"), "Display path should not use the old path");
  });

  test("file without a status entry renders without marker and does not crash", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, new Map([["other.txt", "M"]]), null);
    assert(out.includes("● ./file.txt"), "Header should render with no marker");
  });
});


describe("watch-mode diff helpers", () => {
  const twoFileDiff = [
    "diff --git a/a.txt b/a.txt",
    "index 111..222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "",
    "diff --git a/b.txt b/b.txt",
    "index 333..444 100644",
    "--- a/b.txt",
    "+++ b/b.txt",
    "@@ -1 +1 @@",
    "-c",
    "+d",
    "+d2",
    "",
  ].join("\n");

  test("formatDiffBody omits the summary line but keeps the files", () => {
    const body = formatDiffBody(twoFileDiff, null, null);
    assert(!body.includes("files changed"), "Body must not contain the summary");
    assert(!body.includes("+3"), "Body must not contain summary totals");
    assert(body.includes("./a.txt"), "Should keep the first file");
    assert(body.includes("./b.txt"), "Should keep the second file");
  });

  test("formatDiffSummary returns only the summary line", () => {
    const summary = formatDiffSummary(twoFileDiff);
    assert(summary.includes("2 files changed"), "Should count the files");
    assert(summary.includes("+3"), "Should sum additions");
    assert(summary.includes("-2"), "Should sum deletions");
    assert(!summary.includes("./a.txt"), "Should not contain the body");
  });

  test("formatDiffSummary returns empty string for empty diff", () => {
    assert.strictEqual(formatDiffSummary(""), "");
  });

  test("formatDiffBody matches the body portion of one-shot output", () => {
    const oneShot = formatDiffOutput(twoFileDiff, null, null);
    const body = formatDiffBody(twoFileDiff, null, null);
    const summaryLine = formatDiffSummary(twoFileDiff);
    assert.strictEqual(oneShot, `${summaryLine}\n\n${body}\n`);
  });

  test("formatDiffBody with an empty diff returns empty string", () => {
    assert.strictEqual(formatDiffBody(""), "");
  });
});

describe("formatTreeOutput with custom indent", () => {
  const changedFiles = [
    { path: "b/z.js", additions: 1, deletions: 0 },
    { path: "a/b.js", additions: 2, deletions: 1 },
    { path: "a/a.js", additions: 1, deletions: 0 },
  ];

  test("indent 1: connectors have no \u2500\u2500 and nested prefix is 2 chars wide", () => {
    const out = stripAnsi(formatTreeOutput(changedFiles, undefined, 1));
    const lines = out.split("\n");
    for (const line of lines) {
      assert(!line.includes("\u2500\u2500"), `connector should not contain double \u2500: ${line}`);
    }
    assert(lines.some((l) => l.trimStart().startsWith("\u251c") || l.trimStart().startsWith("\u2514")), "should contain a connector line");
    const nested = lines.find((l) => l.includes("a.js"));
    assert(nested, "should render a.js");
    const prefix = nested.slice(0, nested.indexOf("\u251c") !== -1 ? nested.indexOf("\u251c") : nested.indexOf("\u2514"));
    assert.strictEqual(prefix.length, 2, `nested file prefix should be indent+1 = 2 chars, got: ${JSON.stringify(prefix)}`);
  });

  test("indent 0: connectors are the single glyph", () => {
    const out = stripAnsi(formatTreeOutput(changedFiles, undefined, 0));
    const lines = out.split("\n");
    for (const line of lines) {
      assert(!line.includes("\u2500"), `connector should not contain dashes: ${line}`);
      assert(!line.includes("\u251c ") && !line.includes("\u2514 "), `connector should not have a trailing space: ${line}`);
    }
    assert(lines.some((l) => l.trimStart().startsWith("\u251c") || l.trimStart().startsWith("\u2514")), "should render \u251c / \u2514");
    const connectorLines = lines.filter((l) => {
      const trimmed = l.trimStart();
      return trimmed.startsWith("\u251c") || trimmed.startsWith("\u2514");
    });
    for (const line of connectorLines) {
      const trimmed = line.trimStart();
      const connector = trimmed.slice(0, 1);
      assert(connector === "\u251c" || connector === "\u2514", `connector should be exactly the glyph: ${line}`);
      assert.notStrictEqual(trimmed[1], " ", `no space between glyph and name: ${line}`);
    }
  });

  test("untracked rendering with custom indent honors the same formula", () => {
    const out = stripAnsi(formatTreeOutput([], [{ path: "dir/new.txt" }], 1));
    const lines = out.split("\n");
    for (const line of lines) {
      assert(!line.includes("\u2500\u2500"), `connector should not contain double \u2500: ${line}`);
    }
    const nested = lines.find((l) => l.includes("new.txt (New)"));
    assert(nested, "untracked file should render with (New) label");
    const prefix = nested.slice(0, nested.indexOf("\u251c") !== -1 ? nested.indexOf("\u251c") : nested.indexOf("\u2514"));
    assert.strictEqual(prefix.length, 2, `untracked nested prefix should be 2 chars, got: ${JSON.stringify(prefix)}`);
  });

  test("default (undefined) indent equals explicit indent 3", () => {
    assert.strictEqual(formatTreeOutput(changedFiles), formatTreeOutput(changedFiles, undefined, 3));
    assert.strictEqual(formatTreeOutput([], [{ path: "a/b.txt" }]), formatTreeOutput([], [{ path: "a/b.txt" }], 3));
  });
});

describe("formatTreeOutput", () => {
  test("empty tree shows Working tree clean", () => {
    assert.strictEqual(formatTreeOutput([]), "Working tree clean.");
    assert.strictEqual(formatTreeOutput([], []), "Working tree clean.");
    assert.strictEqual(formatTreeOutput([], undefined), "Working tree clean.");
  });

  test("only untracked files shows Untracked section with no Modified header", () => {
    const out = formatTreeOutput([], [{ path: "new.txt" }]);
    assert(out.includes("Untracked:"), "Should show Untracked: section");
    assert(!out.includes("Modified:"), "Should not show Modified: section");
    assert(out.includes("new.txt (New)"), "Untracked file should appear with (New) label");
  });

  test("modified and untracked files render in separate sections", () => {
    const out = formatTreeOutput(
      [{ path: "src/main.js", additions: 3, deletions: 1 }],
      [{ path: "new.txt" }],
    );
    assert(out.includes("Modified:"), "Should show Modified: section");
    assert(out.includes("Untracked:"), "Should show Untracked: section");
    const modifiedSection = out.split("Untracked:")[0];
    const untrackedSection = out.split("Untracked:")[1];
    assert(modifiedSection.includes("main.js"), "Modified file should be in Modified section");
    assert(modifiedSection.includes("src/"), "Parent directory should be in Modified section");
    assert(!modifiedSection.includes("new.txt"), "Untracked file should not be in Modified section");
    assert(untrackedSection.includes("new.txt (New)"), "Untracked file should be in Untracked section");
  });

  test("nested directories are sorted alphabetically with ├──/└── connectors", () => {
    const changedFiles = [
      { path: "b/z.js", additions: 1, deletions: 0 },
      { path: "a/b.js", additions: 2, deletions: 1 },
      { path: "a/a.js", additions: 1, deletions: 0 },
    ];
    const out = formatTreeOutput(changedFiles);
    const lines = out.split("\n");

    const indexOf = (needle) => lines.findIndex((l) => l.includes(needle));

    const idxA = indexOf("a/");
    const idxB = indexOf("b/");
    const idxAa = indexOf("a.js");
    const idxAb = indexOf("b.js");
    const idxBz = indexOf("z.js");

    assert(idxA !== -1, "Should list directory a/");
    assert(idxB !== -1, "Should list directory b/");
    assert(idxAa !== -1, "Should list a.js");
    assert(idxAb !== -1, "Should list b.js");
    assert(idxBz !== -1, "Should list z.js");

    // Directories sorted alphabetically
    assert(idxA < idxB, "a/ should come before b/");
    // Files inside a/ sorted alphabetically
    assert(idxAa < idxAb, "a.js should come before b.js");
    // Root connectors: first entry ├──, last entry └──
    assert(lines[idxA].trim().startsWith("├──"), "First root entry should use ├── connector");
    assert(lines[idxB].trim().startsWith("└──"), "Last root entry should use └── connector");
    // z.js is nested under b/, so it is indented
    assert(lines[idxBz].includes("z.js"), "z.js should be nested under b/");
    assert(lines[idxBz].startsWith(" "), "Nested file should be indented");
  });
});

describe("hunk anchors and gap markers", () => {
  test("renders a dim @@ anchor line per hunk", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -10,4 +10,4 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("@@ -10,4 +10,4 @@"), "Should show the hunk anchor line");
  });

  test("shows an unchanged-lines gap marker between distant hunks", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1,2 +1,2 @@",
      "-a",
      "+b",
      "@@ -20,2 +20,2 @@",
      "-c",
      "+d",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(out.includes("17 unchanged lines"), "Should show the unchanged line count between hunks");
    const gapIndex = out.indexOf("17 unchanged lines");
    const secondAnchorIndex = out.indexOf("@@ -20,2 +20,2 @@");
    assert(gapIndex !== -1, "Gap marker should be present");
    assert(secondAnchorIndex !== -1, "Second hunk anchor should be present");
    assert(gapIndex < secondAnchorIndex, "Gap marker should appear before the second hunk");
  });

  test("shows no gap marker for nearby hunks", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1,2 +1,2 @@",
      "-a",
      "+b",
      "@@ -4,2 +4,2 @@",
      "-c",
      "+d",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    assert(!out.includes("unchanged lines"), "No gap marker for hunks 1-2 lines apart");
  });

  test("renders '\\ No newline at end of file' as dim metadata, not a content line", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1,2 +1,2 @@",
      "-old line",
      "\\ No newline at end of file",
      "+new line",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    const lines = out.split("\n");
    const noNewlineLine = lines.find((l) => l.includes("No newline at end of file"));
    assert(noNewlineLine, "Should show the no-newline marker");
    assert(!/^\s*\\d+\s/.test(noNewlineLine), "Marker line should not carry a line number");
  });
});

describe("formatTreeSummary", () => {
  test("totals additions, deletions, and files across changed files", () => {
    const files = [
      { path: "a/b.js", additions: 3, deletions: 1 },
      { path: "c.js", additions: 5, deletions: 2 },
    ];
    const summary = formatTreeSummary(files, []);
    assert(summary.includes("2 files changed"), "Should count files");
    assert(summary.includes("+8"), "Should sum additions");
    assert(summary.includes("-3"), "Should sum deletions");
  });

  test("singular file wording", () => {
    const summary = formatTreeSummary([{ path: "a.js", additions: 1, deletions: 0 }], []);
    assert(summary.includes("1 file changed"), "Should use singular form");
    assert(!summary.includes("1 files"), "Should not use plural for one file");
  });

  test("includes untracked file count when present", () => {
    const files = [{ path: "a.js", additions: 1, deletions: 0 }];
    const untracked = [{ path: "new1.txt" }, { path: "new2.txt" }];
    const summary = formatTreeSummary(files, untracked);
    assert(summary.includes("+1"), "Should sum additions");
    assert(summary.includes("2 untracked"), "Should count untracked files");
  });

  test("omits untracked count when nothing is untracked", () => {
    const summary = formatTreeSummary([{ path: "a.js", additions: 1, deletions: 0 }], []);
    assert(!summary.includes("untracked"), "Should not mention untracked files");
  });

  test("returns empty string when there is nothing to show", () => {
    assert.strictEqual(formatTreeSummary([], []), "");
    assert.strictEqual(formatTreeSummary([], undefined), "");
  });
});

describe("line renderer", () => {
  const diff = (inner) => [
    "diff --git a/file.txt b/file.txt",
    "index 111..222 100644",
    "--- a/file.txt",
    "+++ b/file.txt",
    ...inner,
    "",
  ].join("\n");

  const gutterLines = (out) => out.split("\n").filter((l) => l.includes("│"));

  test("context lines show both old and new numbers", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,3 +1,3 @@",
      " line 1",
      "-line 2",
      "+line two",
      " line 3",
    ]), null, null, false);
    assert(out.includes("1 │ 1"), "Context line above should show both numbers");
    assert(out.includes("3 │ 3"), "Context line below should show both numbers");
    assert(out.includes("line 1"), "Context line above should be rendered");
    assert(out.includes("line 3"), "Context line below should be rendered");
    const lines = gutterLines(out);
    assert(lines.some((l) => l.includes("2 │ —") && l.includes("line 2")), "Changed deletion should show the old number");
    assert(lines.some((l) => l.includes("— │ 2") && l.includes("line two")), "Changed addition should show the new number");
  });

  test("unpaired deletion renders with old number, em dash, and red text", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,1 @@",
      "-line 1",
      "-line 2",
      " line 3",
    ]), null, null, false);
    assert(out.includes("1 │ —  "), "Unpaired deletion should show old number with em dash new column");
    assert(out.includes("2 │ —  "), "Second unpaired deletion should show old number with em dash new column");
    assert(out.includes("\x1b[31mline 1"), "Deleted text should be rendered red");
    assert(!out.includes("\x1b[9m"), "Deleted text should not be struck-through");
    const deletedLines = gutterLines(out).filter((l) => l.includes("line 1") || l.includes("line 2"));
    assert(deletedLines.length === 2, "Both deleted lines should render");
    for (const line of deletedLines) {
      assert(line.includes("│ —"), "Deleted lines should show an em dash in the new column");
    }
  });

  test("unpaired addition renders with em dash, new number, and green text", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,1 +1,2 @@",
      " line 1",
      "+line 2",
      "+line 3",
    ]), null, null, false);
    assert(out.includes("— │ 2  "), "Unpaired addition should show em dash old column");
    assert(out.includes("— │ 3  "), "Second unpaired addition should show em dash old column");
    assert(out.includes("\x1b[32mline 2"), "Added text should be rendered with green text");
    assert(!gutterLines(out).some((l) => l.includes("line 2") && /^\s*\d+/.test(l)), "Added lines should not gain an old-column number");
  });

  test("pair with differing old/new numbers renders both", () => {
    const out = formatDiffOutput(diff([
      "@@ -47,1 +41,1 @@",
      "-old",
      "+new",
    ]), null, null, false);
    const lines = gutterLines(out);
    assert(lines.some((l) => l.includes("47") && l.includes("—") && l.includes("old")), "Deletion line should show the old number");
    assert(lines.some((l) => l.includes("41") && l.includes("—") && l.includes("new")), "Addition line should show the new number");
  });

  test("'\\\\ No newline at end of file' renders as dim no-gutter metadata", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,1 +1,1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
    ]), null, null, false);
    const lines = out.split("\n");
    const metadataLines = lines.filter((l) => l.includes("No newline at end of file"));
    assert.strictEqual(metadataLines.length, 2, "Both no-newline markers should render");
    for (const line of metadataLines) {
      assert(line.includes("\x1b[2m"), "Metadata line should render dim");
      assert(!/^\s*\d/.test(line), "Metadata line should not carry a line number");
      assert(!line.includes("\x1b[32m") && !line.includes("\x1b[9m") && !line.includes("\x1b[31m"), "Metadata line should not carry highlighting");
    }
    const contentLines = gutterLines(out);
    assert(!contentLines.some((l) => l.includes("No newline")), "Metadata lines should not count as content lines");
    assert(contentLines.length === 2, "Paired block should render as two gutter lines");
  });
});

describe("untracked metadata rendering", () => {
  test("backslash-led hunk lines render as dim metadata", () => {
    const diff = [
      "diff --git a/bin.dat b/bin.dat",
      "--- /dev/null",
      "+++ b/bin.dat",
      "@@ -0,0 +1,0 @@",
      "\\ Binary file (12 bytes)",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    const lines = out.split("\n");
    const meta = lines.find((l) => l.includes("Binary file (12 bytes)"));
    assert(meta, "Should show the binary sentinel line");
    assert(meta.includes("\x1b[2m"), "Metadata line should render dim");
    assert(!/^\s*\d+/.test(meta), "Metadata line should not carry a line number");
  });

  test("empty-file sentinel line renders as dim metadata too", () => {
    const diff = [
      "diff --git a/empty.txt b/empty.txt",
      "--- /dev/null",
      "+++ b/empty.txt",
      "@@ -0,0 +1,0 @@",
      "\\ (empty file)",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    const lines = out.split("\n");
    const meta = lines.find((l) => l.includes("empty file"));
    assert(meta, "Should show the empty-file sentinel line");
    assert(meta.includes("\x1b[2m"), "Metadata line should render dim");
  });

  test("'\\ No newline' still renders as dim metadata", () => {
    const diff = [
      "diff --git a/file.txt b/file.txt",
      "index 111..222 100644",
      "--- a/file.txt",
      "+++ b/file.txt",
      "@@ -1,2 +1,2 @@",
      "-old line",
      "\\ No newline at end of file",
      "+new line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null);
    const lines = out.split("\n");
    const meta = lines.find((l) => l.includes("No newline at end of file"));
    assert(meta, "Should show the no-newline marker");
    assert(meta.includes("\x1b[2m"), "Metadata line should render dim");
  });
});

describe("formatDiffSummary with untracked", () => {
  const trackedDiff = [
    "diff --git a/a.txt b/a.txt",
    "index 111..222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");

  test("tracked-only output is byte-identical to the legacy path", () => {
    const legacy = formatDiffSummary(trackedDiff);
    assert.strictEqual(formatDiffSummary(trackedDiff, { files: [], blocks: "" }), legacy);
    assert.strictEqual(formatDiffSummary(trackedDiff, null), legacy);
  });

  test("appends the untracked segment with N and +K", () => {
    const untracked = {
      files: [
        { path: "new1.txt", additions: 2, kind: "text" },
        { path: "new2.txt", additions: 3, kind: "text" },
      ],
      blocks: "",
    };
    const summary = formatDiffSummary(trackedDiff, untracked);
    assert(summary.includes("1 file changed"), "Tracked segment should be present");
    assert(summary.includes("2 untracked (+5)"), "Untracked segment should sum additions and files");
    assert(summary.includes(" · "), "Segments should be separator-joined");
  });

  test("no tracked files + untracked files → segment only", () => {
    const untracked = {
      files: [{ path: "new.txt", additions: 4, kind: "text" }],
      blocks: "",
    };
    const summary = formatDiffSummary("", untracked);
    assert(summary.includes("1 untracked (+4)"), "Should show the untracked segment");
    assert(!summary.includes("file changed"), "Should not show the tracked prefix");
  });

  test("neither tracked nor untracked → empty string", () => {
    assert.strictEqual(formatDiffSummary("", null), "");
    assert.strictEqual(formatDiffSummary(null, null), "");
    assert.strictEqual(formatDiffSummary("", { files: [], blocks: "" }), "");
  });
});

describe("formatDiffOutput with untracked", () => {
  const trackedDiff = [
    "diff --git a/a.txt b/a.txt",
    "index 111..222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");

  const textUntracked = {
    files: [{ path: "new.txt", additions: 2, kind: "text" }],
    blocks: [
      "diff --git a/new.txt b/new.txt",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+line one",
      "+line two",
    ].join("\n"),
  };

  test("untracked files render as file-header blocks with green additions", () => {
    const out = formatDiffOutput("", new Map([["new.txt", "A"]]), textUntracked);
    assert(out.includes("● A ./new.txt"), "Untracked header should show the A marker");
    const text = stripAnsi(out);
    assert(text.includes("line one"), "Should render the first added line");
    assert(text.includes("line two"), "Should render the second added line");
    assert(out.includes("\x1b[32m"), "Additions should render highlighted green");
  });

  test("tracked-only summary keeps byte-identical tracked formatting", () => {
    const map = new Map([["a.txt", "M"]]);
    const legacy = formatDiffOutput(trackedDiff, map, null);
    const withEmpty = formatDiffOutput(trackedDiff, map, { files: [], blocks: "" });
    assert.strictEqual(withEmpty, legacy);
  });

  test("untracked-only case shows the segment in the summary", () => {
    const out = formatDiffOutput("", new Map([["new.txt", "A"]]), textUntracked);
    const text = stripAnsi(out);
    assert(text.includes("1 untracked (+2)"), "Summary should show the untracked segment");
    assert(!text.includes("files changed"), "Should not show the files-changed prefix");
  });

  test("mixed tracked + untracked renders both and combines the summary", () => {
    const map = new Map([["a.txt", "M"], ["new.txt", "A"]]);
    const out = formatDiffOutput(trackedDiff, map, textUntracked);
    const text = stripAnsi(out);
    assert(text.includes("./a.txt"), "Should render the tracked file");
    assert(text.includes("./new.txt"), "Should render the untracked file");
    assert(text.includes("1 file changed"), "Summary should keep the tracked count");
    assert(text.includes("1 untracked (+2)"), "Summary should append the untracked segment");
    assert(text.includes(" · "), "Segments should be separator-joined");
  });

  test("legacy path is unchanged (no untracked argument)", () => {
    const map = new Map([["a.txt", "M"]]);
    assert.strictEqual(formatDiffOutput(trackedDiff, map), formatDiffOutput(trackedDiff, map, null));
  });
});

describe("formatDiffBody with untracked", () => {
  const trackedDiff = [
    "diff --git a/a.txt b/a.txt",
    "index 111..222 100644",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -1 +1 @@",
    "-old",
    "+new",
    "",
  ].join("\n");

  const textUntracked = {
    files: [{ path: "new.txt", additions: 2, kind: "text" }],
    blocks: [
      "diff --git a/new.txt b/new.txt",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+line one",
      "+line two",
    ].join("\n"),
  };

  test("renders untracked files as file-header blocks", () => {
    const out = formatDiffBody("", new Map([["new.txt", "A"]]), textUntracked);
    const text = stripAnsi(out);
    assert(text.includes("./new.txt"), "Should render the untracked file");
    assert(text.includes("line one"), "Should render the added lines");
    assert(text.includes("line two"), "Should render the second added line");
    assert(out.includes("● A ./new.txt"), "Header should show the A marker");
  });

  test("legacy path is unchanged (no untracked argument)", () => {
    const map = new Map([["a.txt", "M"]]);
    assert.strictEqual(formatDiffBody(trackedDiff, map), formatDiffBody(trackedDiff, map, null));
  });
});

describe("binary and empty synthetic blocks", () => {
  test("binary synthetic block renders a dim sentinel", () => {
    const untracked = {
      files: [{ path: "bin.dat", additions: 0, kind: "binary" }],
      blocks: [
        "diff --git a/bin.dat b/bin.dat",
        "--- /dev/null",
        "+++ b/bin.dat",
        "@@ -0,0 +1,0 @@",
        "\\ Binary file (4 bytes)",
      ].join("\n"),
    };
    const out = formatDiffBody("", new Map([["bin.dat", "A"]]), untracked);
    assert(out.includes("Binary file ("), "Should show the binary sentinel");
    const meta = out.split("\n").find((l) => l.includes("Binary file ("));
    assert(meta.includes("\x1b[2m"), "Binary sentinel should render dim");
  });

  test("empty synthetic block renders a dim sentinel", () => {
    const untracked = {
      files: [{ path: "empty.txt", additions: 0, kind: "empty" }],
      blocks: [
        "diff --git a/empty.txt b/empty.txt",
        "--- /dev/null",
        "+++ b/empty.txt",
        "@@ -0,0 +1,0 @@",
        "\\ (empty file)",
      ].join("\n"),
    };
    const out = formatDiffBody("", new Map(), untracked);
    assert(out.includes("empty file"), "Should show the empty-file sentinel");
    const meta = out.split("\n").find((l) => l.includes("empty file"));
    assert(meta.includes("\x1b[2m"), "Empty-file sentinel should render dim");
  });
});

describe("stacked hunk display", () => {
  const diff = (inner) => [
    "diff --git a/file.txt b/file.txt",
    "index 111..222 100644",
    "--- a/file.txt",
    "+++ b/file.txt",
    ...inner,
    "",
  ].join("\n");

  const gutterLines = (out) => out.split("\n").filter((l) => l.includes("│"));

  test("paired block renders one line per deletion and one per addition", () => {
    const out = formatDiffOutput(diff([
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
    ]), null, null, false, "lineBG", "stacked");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 2, "Paired block should render as two lines");
    assert(lines[0].includes("1 │ —"), "Deletion line should show old number with em dash new column");
    assert(lines[0].includes("old line"), "Deletion line should show the deleted text");
    assert(lines[1].includes("— │ 1"), "Addition line should show em dash old column with new number");
    assert(lines[1].includes("new line"), "Addition line should show the added text");
  });

  test("deletion and addition lines use full-line red and green text", () => {
    const out = formatDiffOutput(diff([
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
    ]), null, null, false, "lineBG", "stacked");
    const lines = gutterLines(out);
    assert(lines[0].includes("\x1b[31mold line"), "Deletion line should render text red");
    assert(lines[1].includes("\x1b[32mnew line"), "Addition line should render text green");
    assert(!out.includes("\x1b[9m"), "Stacked mode should never render strikethrough");
  });

  test("stacked mode does not use word-level diff", () => {
    const out = formatDiffOutput(diff([
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
    ]), null, null, false, "lineBG", "stacked");
    // A word-level diff would only highlight the changed tokens; a full-line
    // render colors the whole token run, and each line renders separately.
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 2, "Word-level diff would render one line per pair");
    assert(lines[0].indexOf("old line") !== -1, "Deletion line should contain the full deleted text");
    assert(!/\x1b\[31m(old|line)\x1b\[0m\s+\x1b\[32m/.test(lines[0]), "Deletion line should not carry mixed word-diff coloring");
  });

  test("multiple deletions and additions pair in order", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-first",
      "-second",
      "+first new",
      "+second new",
    ]), null, null, false, "lineBG", "stacked");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Two paired lines should render as four lines");
    const deleted = lines.filter((l) => (l.includes("first") || l.includes("second")) && !l.includes("new"));
    const added = lines.filter((l) => l.includes("first new") || l.includes("second new"));
    assert.strictEqual(deleted.length, 2);
    assert.strictEqual(added.length, 2);
    assert(deleted[0].includes("1 │ —"), "First deletion should show old line 1");
    assert(deleted[1].includes("2 │ —"), "Second deletion should show old line 2");
    assert(added[0].includes("— │ 1"), "First addition should show new line 1");
    assert(added[1].includes("— │ 2"), "Second addition should show new line 2");
  });

  test("unpaired lines render on their own lines in stacked mode", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,1 @@",
      "-line 1",
      "-line 2",
      " line 3",
    ]), null, null, false, "lineBG", "stacked");
    const lines = gutterLines(out);
    assert(lines.some((l) => l.includes("1 │ —") && l.includes("line 1")), "Unpaired deletion should render alone");
    assert(lines.some((l) => l.includes("2 │ —") && l.includes("line 2")), "Second unpaired deletion should render alone");
    assert(!lines.some((l) => l.includes("line 1") && /^\s*\d+ │ \d+/.test(l)), "Unpaired deletions should not render with a paired gutter");
  });

  test("formatDiffBody threads stacked mode through", () => {
    const out = formatDiffBody(diff([
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
    ]), null, null, null, false, "lineBG", "stacked");
    assert(out.includes("1 │ —"), "Deletion line should show old number");
    assert(out.includes("— │ 1"), "Addition line should show new number");
    assert(!out.includes("\x1b[9m"), "No strikethrough in stacked mode");
  });

});

describe("grouped hunk display", () => {
  const diff = (inner) => [
    "diff --git a/file.txt b/file.txt",
    "index 111..222 100644",
    "--- a/file.txt",
    "+++ b/file.txt",
    ...inner,
    "",
  ].join("\n");

  const gutterLines = (out) => out.split("\n").filter((l) => l.includes("\u2502"));

  test("2-deletion/2-addition block renders deletions first, then additions", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-first",
      "-second",
      "+first new",
      "+second new",
    ]), null, null, false);
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render one line per line");
    assert(lines[0].includes("first") && !lines[0].includes("new"), "First line should be the first deletion");
    assert(lines[1].includes("second") && !lines[1].includes("new"), "Second line should be the second deletion");
    assert(lines[2].includes("first new"), "Third line should be the first addition");
    assert(lines[3].includes("second new"), "Fourth line should be the second addition");
    assert(lines[0].includes("1 \u2502 \u2014"), "First deletion should show the old number with em dash new column");
    assert(lines[1].includes("2 \u2502 \u2014"), "Second deletion should show the old number with em dash new column");
    assert(lines[2].includes("\u2014 \u2502 1"), "First addition should show em dash old column with new number");
    assert(lines[3].includes("\u2014 \u2502 2"), "Second addition should show em dash old column with new number");
  });

  test("unpaired deletions render before unpaired additions", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,1 @@",
      "-line 1",
      "-line 2",
      "+line 3",
    ]), null, null, false);
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 3, "Three lines should render");
    assert(lines[0].includes("line 1") && lines[0].includes("1 \u2502 \u2014"), "First line should be the first unpaired deletion");
    assert(lines[1].includes("line 2") && lines[1].includes("2 \u2502 \u2014"), "Second line should be the second unpaired deletion");
    assert(lines[2].includes("line 3") && lines[2].includes("\u2014 \u2502 1"), "Third line should be the unpaired addition");
  });

  test("blocks split at a context line each render grouped", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,4 +1,4 @@",
      "-old1",
      "-old2",
      " ctx",
      "+new1",
      "+new2",
    ]), null, null, false);
    const lines = gutterLines(out);
    const ctxIdx = lines.findIndex((l) => l.includes("ctx"));
    assert(ctxIdx !== -1, "Context line should render");
    assert(lines[0].includes("old1") && lines[1].includes("old2"), "Deletions before the context line should render in old-line order");
    const after = lines.slice(ctxIdx + 1);
    assert.strictEqual(after.length, 2, "Additions after the context line should render");
    assert(after[0].includes("new1") && after[1].includes("new2"), "Additions should render in new-line order");
  });

  test("trailing metadata still renders after the block", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
      "\\ No newline at end of file",
    ]), null, null, false);
    const lines = out.split("\n");
    const metaIdx = lines.findIndex((l) => l.includes("No newline at end of file"));
    assert(metaIdx !== -1, "Metadata line should render");
    const gutterIdx = lines.map((l, i) => (l.includes("\u2502") ? i : -1)).filter((i) => i !== -1);
    assert.strictEqual(gutterIdx.length, 4, "The block should render four gutter lines");
    assert(gutterIdx[gutterIdx.length - 1] < metaIdx, "Metadata should render after the block");
    const lastAddition = gutterIdx[gutterIdx.length - 1];
    assert(lines[lastAddition].includes("new2"), "Last gutter line should be the second addition");
  });

  test("grouped rendering under lineNumberFG mode", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, true, "lineNumberFG", "grouped");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render one line per line");
    assert(lines[0].includes("\x1b[31m1\x1b[0m \u2502 \u2014"), "Deletion gutter should carry the red old number");
    assert(lines[1].includes("\x1b[31m2\x1b[0m \u2502 \u2014"), "Second deletion gutter should carry the red old number");
    assert(lines[2].includes("\u2014 \u2502 \x1b[32m1\x1b[0m"), "Addition gutter should carry the green new number");
    assert(lines[3].includes("\u2014 \u2502 \x1b[32m2\x1b[0m"), "Second addition gutter should carry the green new number");
    assert(lines[0].includes("old1") && lines[1].includes("old2"), "Deletions should render first");
    assert(lines[2].includes("new1") && lines[3].includes("new2"), "Additions should render after deletions");
  });

  test("grouped rendering under gutterBG mode", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, true, "gutterBG", "grouped");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render one line per line");
    assert(lines[0].includes("\x1b[41m\x1b[30m1 \u2502 \u2014"), "Deletion gutter should be filled solid red with dark text");
    assert(lines[1].includes("\x1b[41m\x1b[30m2 \u2502 \u2014"), "Second deletion gutter should be filled solid red");
    assert(lines[2].includes("\x1b[42m\x1b[30m\u2014 \u2502 1"), "Addition gutter should be filled solid green with dark text");
    assert(lines[3].includes("\x1b[42m\x1b[30m\u2014 \u2502 2"), "Second addition gutter should be filled solid green");
    assert(lines[0].includes("old1") && lines[1].includes("old2"), "Deletions should render first");
    assert(lines[2].includes("new1") && lines[3].includes("new2"), "Additions should render after deletions");
  });

  test("grouped rendering under lineBG mode", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, true, "lineBG", "grouped");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render one line per line");
    assert(lines[0].startsWith("\x1b[48;2;79;10;10m"), "Deletion line should start with the subtle dark red fill");
    assert(lines[1].startsWith("\x1b[48;2;79;10;10m"), "Second deletion line should start with the subtle dark red fill");
    assert(lines[2].startsWith("\x1b[48;2;10;79;10m"), "Addition line should start with the subtle dark green fill");
    assert(lines[3].startsWith("\x1b[48;2;10;79;10m"), "Second addition line should start with the subtle dark green fill");
    assert(lines[0].includes("1 \u2502 \u2014"), "Deletion gutter should render plain numbers inside the fill");
    assert(lines[2].includes("\u2014 \u2502 1"), "Addition gutter should render plain numbers inside the fill");
  });

  test("grouped rendering with syntaxHighlight off renders full-line red/green text", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, false, "lineBG", "grouped");
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render one line per line");
    assert(lines[0].includes("\x1b[31mold1"), "Deletion code should render full-line red");
    assert(lines[1].includes("\x1b[31mold2"), "Second deletion code should render full-line red");
    assert(lines[2].includes("\x1b[32mnew1"), "Addition code should render full-line green");
    assert(lines[3].includes("\x1b[32mnew2"), "Second addition code should render full-line green");
  });

  test("formatDiffBody threads the grouped mode through", () => {
    const out = formatDiffBody(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, null, false);
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render four gutter lines");
    assert(lines[0].includes("old1") && lines[1].includes("old2") && lines[2].includes("new1") && lines[3].includes("new2"), "formatDiffBody should render deletions before additions (grouped default)");
  });

  test("default render is grouped: deletions appear before additions", () => {
    const out = formatDiffOutput(diff([
      "@@ -1,2 +1,2 @@",
      "-old1",
      "-old2",
      "+new1",
      "+new2",
    ]), null, null, false);
    const lines = gutterLines(out);
    assert.strictEqual(lines.length, 4, "Block should render four gutter lines");
    assert(lines[0].includes("old1") && lines[1].includes("old2"), "Deletions should render first");
    assert(lines[2].includes("new1") && lines[3].includes("new2"), "Additions should render after deletions");
  });
});

describe("syntax highlighting", () => {
  const jsDiff = [
    "diff --git a/file.js b/file.js",
    "index 111..222 100644",
    "--- a/file.js",
    "+++ b/file.js",
    "@@ -1 +1 @@",
    "-old line",
    "+new line",
    "",
  ].join("\n");

  test("lineNumberFG mode: deletion/addition lines carry RED/GREEN-colored gutter numbers", () => {
    const out = formatDiffOutput(jsDiff, null, null, true, "lineNumberFG");
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert.strictEqual(lines.length, 2, "Paired block should render as two gutter lines");
    assert(lines[0].includes("\x1b[31m1\x1b[0m │"), "Deletion line should carry the red old number");
    assert(lines[1].includes("— │ \x1b[32m1\x1b[0m"), "Addition line should carry the green new number");
  });

  test("lineNumberFG mode: deletion line code is NOT full-line red", () => {
    const out = formatDiffOutput(jsDiff, null, null, true, "lineNumberFG");
    const deletion = out.split("\n").filter((l) => l.includes("│"))[0];
    assert(!deletion.includes("\x1b[31mold line"), "Deletion code should not be wrapped full-line in RED");
    assert(deletion.includes("old line"), "Deletion code should still render");
    assert(deletion.includes("\x1b[31m1\x1b[0m │"), "Deletion line still carries the red gutter number");
  });

  test("lineNumberFG mode: code is highlighted in a .js file: keywords and hex numbers", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1 +1 @@",
      "-const x = 0x1F;",
      "+const y = 0x1F;",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null, true, "lineNumberFG");
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert(lines[0].includes("\x1b[1;34mconst\x1b[0m"), "Deletion code should render the keyword in BOLD_BLUE");
    assert(lines[0].includes("\x1b[35m0x1F\x1b[0m"), "Deletion code should render the hex number in MAGENTA");
    assert(lines[0].includes("\x1b[31m1\x1b[0m │"), "Deletion line still carries the red gutter number");
  });

  test("lineBG (default) mode: whole line is wrapped in the subtle dark red/green fill", () => {
    const out = formatDiffOutput(jsDiff);
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert.strictEqual(lines.length, 2, "Paired block should render as two gutter lines");
    assert(lines[0].startsWith("\x1b[48;2;79;10;10m"), "Deletion line should start with the subtle dark red fill");
    assert(lines[0].includes("1 │ —"), "Deletion gutter should render plain numbers inside the fill");
    assert(lines[1].startsWith("\x1b[48;2;10;79;10m"), "Addition line should start with the subtle dark green fill");
    assert(lines[1].includes("— │ 1"), "Addition gutter should render plain numbers inside the fill");
    assert(!lines[0].includes("\x1b[31m"), "Deletion number should not be FG-colored inside the fill");
    assert(!lines[1].includes("\x1b[32m"), "Addition number should not be FG-colored inside the fill");
  });

  test("lineBG (default) mode: code is highlighted and the fill survives inner resets", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1 +1 @@",
      "-const x = 0x1F;",
      "+const y = 0x1F;",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff);
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert(lines[0].includes("\x1b[1;34mconst\x1b[0m"), "Deletion code should render the keyword in BOLD_BLUE");
    assert(lines[0].includes("\x1b[35m0x1F\x1b[0m"), "Deletion code should render the hex number in MAGENTA");
    // Every inner reset in the code is followed by the fill again (not a bare reset).
    for (const line of lines) {
      const occurrences = line.split("\x1b[0m").length - 1;
      const fillsAfter = line.split("\x1b[0m\x1b[48;2;79;10;10m").length - 1
        + line.split("\x1b[0m\x1b[48;2;10;79;10m").length - 1;
      assert(fillsAfter >= occurrences - 1, "Every inner reset should be followed by the fill re-assert");
    }
    assert(!lines[0].includes("\x1b[31mold line"), "Deletion code should not be wrapped full-line in RED");
  });

  test("gutterBG mode: the whole gutter region is filled with a solid background and dark text", () => {
    const out = formatDiffOutput(jsDiff, null, null, true, "gutterBG");
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert.strictEqual(lines.length, 2, "Paired block should render as two gutter lines");
    assert(lines[0].includes("\x1b[41m\x1b[30m1 │ —"), "Deletion gutter should be filled solid red with dark text");
    assert(lines[1].includes("\x1b[42m\x1b[30m— │ 1"), "Addition gutter should be filled solid green with dark text");
    // The code after the filled gutter must not carry the gutter's background.
    const deletion = lines[0];
    const codeStart = deletion.indexOf("old line");
    assert(codeStart > 0, "Deletion code should be present");
    assert(!deletion.slice(codeStart).includes("\x1b[41m"), "Deletion code should not carry the gutter's red background");
  });

  test("gutterBG mode: code is still highlighted", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1 +1 @@",
      "-const x = 0x1F;",
      "+const y = 0x1F;",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null, true, "gutterBG");
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert(lines[0].includes("\x1b[1;34mconst\x1b[0m"), "Deletion code should render the keyword in BOLD_BLUE");
    assert(lines[0].includes("\x1b[35m0x1F\x1b[0m"), "Deletion code should render the hex number in MAGENTA");
  });

  test("context lines keep the plain gutter but the code is highlighted", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-old line",
      "+new line",
      " const b = 2;",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff);
    const contextLine = out.split("\n").find((l) => l.includes("│") && l.includes("const"));
    assert(contextLine, "A context line should render");
    assert(contextLine.includes("1 │ 1  "), "Context line should keep the plain gutter");
    assert(contextLine.includes("\x1b[1;34mconst\x1b[0m"), "Context line code should be highlighted");
    assert(contextLine.includes("\x1b[35m1\x1b[0m"), "Context line number should be highlighted");
  });

  test("untracked synthetic blocks with a .js path render highlighted", () => {
    const untracked = {
      files: [{ path: "new.js", additions: 1, kind: "text" }],
      blocks: [
        "diff --git a/new.js b/new.js",
        "--- /dev/null",
        "+++ b/new.js",
        "@@ -0,0 +1 @@",
        "+const x = 0x1F;",
      ].join("\n"),
    };
    const out = formatDiffOutput("", null, untracked);
    const addedLine = out.split("\n").find((l) => l.includes("│"));
    assert(addedLine, "Added line should render");
    assert(addedLine.includes("\x1b[1;34mconst\x1b[0m"), "Addition code should be highlighted");
    assert(addedLine.includes("\x1b[35m0x1F\x1b[0m"), "Number should be highlighted");
  });

  test("metadata lines stay dim with no gutter regardless of highlighting", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1,2 +1,2 @@",
      "-old line",
      "\\ No newline at end of file",
      "+new line",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff);
    const metadataLines = out.split("\n").filter((l) => l.includes("No newline at end of file"));
    assert.strictEqual(metadataLines.length, 2, "Both no-newline markers should render");
    for (const line of metadataLines) {
      assert(line.includes("\x1b[2m"), "Metadata line should render dim");
      assert(!line.includes("│"), "Metadata line should carry no gutter");
    }
  });

  test("off and on paths agree on plain-text content", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1,3 +1,3 @@",
      " const a = 1;",
      "-old line",
      "+new line",
      " const b = 2;",
      "",
    ].join("\n");
    const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const on = formatDiffOutput(diff);
    const off = formatDiffOutput(diff, null, null, false);
    assert(strip(on) === strip(off), "Plain-text content should be identical on both paths");
  });

  test("--no-syntax-style off path renders full-line red/green code with plain gutters", () => {
    const diff = [
      "diff --git a/file.js b/file.js",
      "index 111..222 100644",
      "--- a/file.js",
      "+++ b/file.js",
      "@@ -1 +1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const out = formatDiffOutput(diff, null, null, false);
    const lines = out.split("\n").filter((l) => l.includes("│"));
    assert.strictEqual(lines.length, 2, "Paired block should render as two gutter lines");
    assert(lines[0].includes("\x1b[31mold line"), "Deletion code should render full-line red");
    assert(lines[1].includes("\x1b[32mnew line"), "Addition code should render full-line green");
    assert(lines[0].includes("1 │ —"), "Deletion gutter should be plain");
    assert(lines[1].includes("— │ 1"), "Addition gutter should be plain");
    assert(!lines[0].includes("\x1b[1;34m"), "Deletion code should not be syntax-highlighted");
    assert(!lines[1].includes("\x1b[1;34m"), "Addition code should not be syntax-highlighted");
  });
});

describe("staged files", () => {
  const twoFileDiff = [
    "diff --git a/src/a.js b/src/a.js",
    "index 111..222 100644",
    "--- a/src/a.js",
    "+++ b/src/a.js",
    "@@ -1 +1,3 @@",
    "-old line",
    "+line one",
    "+line two",
    "+line three",
    "",
    "diff --git a/src/b.js b/src/b.js",
    "index 333..444 100644",
    "--- a/src/b.js",
    "+++ b/src/b.js",
    "@@ -1 +1 @@",
    "-c",
    "+d",
    "",
  ].join("\n");

  describe("formatDiffBody", () => {
    test("staged files collapse to a single line under a Staged: header", () => {
      const out = formatDiffBody(twoFileDiff, null, null, new Set(["src/a.js"]), false);
      const text = stripAnsi(out);

      // The header is the very first line, plain and literal.
      assert(text.indexOf("Staged:") === 0, "Staged: header should be the first line");

      // The staged file appears exactly once, as a collapsed single line.
      const firstLine = text.split("\n")[1];
      assert(firstLine.includes("●"), "Staged line should contain the bold dot");
      assert(firstLine.includes("./src/a.js"), "Staged line should include the path");
      assert(firstLine.includes("(+3, -1)"), "Staged line should show the counts");
      assert(firstLine.includes("(staged)"), "Staged line should carry the (staged) suffix");
      assert.strictEqual((text.match(/\.\/src\/a\.js/g) ?? []).length, 1, "Staged file should appear only in the collapsed line");

      // The staged file's hunk content/anchor lines must not render.
      assert(!text.includes("line one"), "Staged hunk content should not render");
      assert(!text.includes("line three"), "Staged hunk content should not render");
      assert(!text.includes("@@ -1 +1,3 @@"), "Staged anchor should not render");

      // The unstaged file still renders its full hunk blocks.
      assert(text.includes("./src/b.js"), "Unstaged file should still render");
      assert(text.includes("● ./src/b.js"), "Unstaged file should still render its ● header");
      assert(text.includes("│"), "Unstaged file should still render hunk gutters");

      // The staged line comes before the unstaged header.
      const firstDotLine = out.split("\n").find((l) => l.includes("●"));
      assert(firstDotLine.includes("./src/a.js"), "First ● line should be the collapsed staged line");
      assert(out.indexOf("./src/a.js") < out.indexOf("./src/b.js"), "Staged line should come before the unstaged header");
    });

    test("empty stagedSet renders byte-identical to no stagedSet", () => {
      assert.strictEqual(
        formatDiffBody(twoFileDiff, null, null, new Set(), false),
        formatDiffBody(twoFileDiff, null, null, null, false),
      );
      assert.strictEqual(
        formatDiffBody(twoFileDiff, null, null, null, false),
        formatDiffBody(twoFileDiff, null, null, undefined, false),
      );
    });

    test("staged line renders the status marker from statusMap", () => {
      const out = formatDiffBody(
        twoFileDiff,
        new Map([["src/a.js", "M"]]),
        null,
        new Set(["src/a.js"]),
        false,
      );
      const text = stripAnsi(out);
      const stagedLine = text.split("\n").find((l) => l.includes("./src/a.js"));
      assert(stagedLine, "Staged line should render");
      assert(stagedLine.includes("● M ./src/a.js"), "Staged line should render the M marker");
    });

    test("untracked file in stagedSet collapses like a tracked file", () => {
      const untracked = {
        files: [{ path: "new.txt", additions: 2, kind: "text" }],
        blocks: [
          "diff --git a/new.txt b/new.txt",
          "--- /dev/null",
          "+++ b/new.txt",
          "@@ -0,0 +1,2 @@",
          "+line one",
          "+line two",
        ].join("\n"),
      };
      const out = formatDiffBody("", new Map([["new.txt", "A"]]), untracked, new Set(["new.txt"]), false);
      const text = stripAnsi(out);

      assert(text.indexOf("Staged:") === 0, "Staged: header should be the first line");
      const stagedLine = text.split("\n").find((l) => l.includes("./new.txt"));
      assert(stagedLine, "Collapsed staged line should render for the untracked file");
      assert(stagedLine.includes("●"), "Staged line should contain the bold dot");
      assert(stagedLine.includes("(+2, -0)"), "Collapsed line should show the counts");
      assert(stagedLine.includes("(staged)"), "Collapsed line should carry the (staged) suffix");
      assert(!text.includes("line one"), "Staged hunk content should not render");
      assert(!text.includes("line two"), "Staged hunk content should not render");
    });
  });

  describe("formatTreeOutput", () => {
    const changedFiles = [
      { path: "src/a.js", additions: 3, deletions: 1 },
      { path: "src/b.js", additions: 2, deletions: 0 },
    ];

    test("staged files collapse and are removed from the Modified tree", () => {
      const out = formatTreeOutput(changedFiles, undefined, 3, new Set(["src/a.js"]));
      const text = stripAnsi(out);

      assert(text.indexOf("Staged:") !== -1, "Staged: header should render");
      assert(text.indexOf("Staged:") < text.indexOf("Modified:"), "Staged: should appear before Modified:");

      const stagedLine = text.split("\n").find((l) => l.includes("./src/a.js"));
      assert(stagedLine, "Staged line should render under Staged:");
      assert(stagedLine.includes("●"), "Staged line should contain the bold dot");
      assert(stagedLine.includes("(+3, -1)"), "Staged line should show the counts");
      assert(stagedLine.includes("(staged)"), "Staged line should carry the (staged) suffix");
      assert(stagedLine.indexOf("./src/a.js") !== -1, "Staged line should carry the path");

      // The staged file must not appear inside the Modified tree section.
      const modifiedSection = text.split("Modified:")[1];
      assert(modifiedSection, "Modified: section should render");
      assert(!modifiedSection.includes("a.js"), "Staged file should not appear in the Modified section");
      assert(modifiedSection.includes("b.js"), "Unstaged file should still show in the Modified tree");
      assert(modifiedSection.includes("(+2, -0)"), "Unstaged file should keep its counts");
    });

    test("no Staged header when stagedSet is empty or null (bit-identical)", () => {
      assert.strictEqual(
        formatTreeOutput(changedFiles, undefined, 3, new Set()),
        formatTreeOutput(changedFiles, undefined, 3),
      );
      assert.strictEqual(
        formatTreeOutput(changedFiles, undefined, 3, null),
        formatTreeOutput(changedFiles, undefined, 3),
      );
    });

    test("staged file with deletions shows deletion counts", () => {
      const out = formatTreeOutput(
        [{ path: "src/a.js", additions: 0, deletions: 4 }],
        undefined,
        3,
        new Set(["src/a.js"]),
      );
      const text = stripAnsi(out);
      const stagedLine = text.split("\n").find((l) => l.includes("./src/a.js"));
      assert(stagedLine, "Staged line should render");
      assert(stagedLine.includes("(+0, -4)"), "Staged line should show deletion counts");
      assert(stagedLine.includes("(staged)"), "Staged line should carry the (staged) suffix");
      // No unstaged files remain: output ends after the Staged section.
      assert(!text.includes("Modified:"), "No Modified: header when the unstaged subset is empty");
    });

    test("untracked section still renders when a staged file exists", () => {
      const out = formatTreeOutput(
        [{ path: "src/a.js", additions: 1, deletions: 0 }],
        [{ path: "new.txt" }],
        3,
        new Set(["src/a.js"]),
      );
      const text = stripAnsi(out);
      assert(text.includes("Staged:"), "Staged: should render");
      assert(text.includes("Untracked:"), "Untracked: should render");
      assert(text.includes("new.txt (New)"), "Untracked file should still render");
      assert(!text.includes("Modified:"), "No Modified: header when the unstaged subset is empty");
    });
  });
});
