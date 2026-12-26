import { describe, test } from "node:test";
import assert from "node:assert";
import { buildSidebarModel, findFileLineIndex } from "../src/sidebar.js";

const CHANGED = [
  { path: "src/a.js", additions: 3, deletions: 1 },
  { path: "src/lib/b.js", additions: 2, deletions: 0 },
  { path: "c.js", additions: 1, deletions: 0 },
];

describe("buildSidebarModel", () => {
  test("staged-free nested tree output (exact lines, connectors, sorting)", () => {
    const model = buildSidebarModel(CHANGED, [], null);
    assert.deepStrictEqual(model, [
      { kind: "header", text: "Modified:" },
      { kind: "file", path: "c.js", text: "├── c.js (+1, -0)", additions: 1, deletions: 0 },
      { kind: "dir", path: "src", text: "└── src/" },
      { kind: "file", path: "src/a.js", text: "    ├── a.js (+3, -1)", additions: 3, deletions: 1 },
      { kind: "dir", path: "src/lib", text: "    └── lib/" },
      { kind: "file", path: "src/lib/b.js", text: "        └── b.js (+2, -0)", additions: 2, deletions: 0 },
    ]);
  });

  test("nested dirs sort by localeCompare by name", () => {
    const model = buildSidebarModel(
      [
        { path: "b.js", additions: 1, deletions: 0 },
        { path: "a.js", additions: 2, deletions: 0 },
        { path: "src/z.js", additions: 1, deletions: 0 },
        { path: "src/a.js", additions: 1, deletions: 0 },
      ],
      [],
      null,
    );
    // "a.js" < "b.js" < "src" (localeCompare); within src, "a.js" < "z.js".
    assert.deepStrictEqual(model.map((line) => line.path), [
      undefined,
      "a.js",
      "b.js",
      "src",
      "src/a.js",
      "src/z.js",
    ]);
  });

  test("staged files render as a flat section, excluded from the Modified tree", () => {
    const changedFiles = [
      { path: "src/a.js", additions: 3, deletions: 1 },
      { path: "src/b.js", additions: 2, deletions: 0 },
      { path: "c.js", additions: 1, deletions: 0 },
    ];
    const model = buildSidebarModel(changedFiles, [], new Set(["src/a.js", "c.js"]));
    assert.deepStrictEqual(model, [
      { kind: "header", text: "Staged:" },
      { kind: "file", path: "src/a.js", text: "src/a.js (+3, -1)", additions: 3, deletions: 1, staged: true },
      { kind: "file", path: "c.js", text: "c.js (+1, -0)", additions: 1, deletions: 0, staged: true },
      { kind: "header", text: "Modified:" },
      { kind: "dir", path: "src", text: "└── src/" },
      { kind: "file", path: "src/b.js", text: "    └── b.js (+2, -0)", additions: 2, deletions: 0 },
    ]);
    // Staged file appears exactly once, in the flat section.
    assert.strictEqual(model.filter((line) => line.path === "src/a.js").length, 1);
    assert.strictEqual(model.filter((line) => line.path === "c.js").length, 1);
  });

  test("staged files keep changedFiles order (not re-sorted)", () => {
    const changedFiles = [
      { path: "zeta.js", additions: 1, deletions: 0 },
      { path: "alpha.js", additions: 2, deletions: 1 },
      { path: "mid.js", additions: 3, deletions: 0 },
    ];
    const model = buildSidebarModel(changedFiles, [], new Set(["zeta.js", "alpha.js", "mid.js"]));
    assert.deepStrictEqual(model.filter((line) => line.kind === "file").map((line) => line.path), [
      "zeta.js",
      "alpha.js",
      "mid.js",
    ]);
    assert.strictEqual(model.filter((line) => line.kind === "header").length, 1);
    assert.strictEqual(model[0].text, "Staged:");
  });

  test("mixed staged + unstaged + untracked", () => {
    const changedFiles = [
      { path: "src/a.js", additions: 3, deletions: 1 },
      { path: "src/b.js", additions: 2, deletions: 0 },
      { path: "c.js", additions: 1, deletions: 0 },
    ];
    const untrackedFiles = [{ path: "new/d.js" }, { path: "f.js" }];
    const model = buildSidebarModel(changedFiles, untrackedFiles, new Set(["src/a.js", "c.js"]));
    assert.deepStrictEqual(model, [
      { kind: "header", text: "Staged:" },
      { kind: "file", path: "src/a.js", text: "src/a.js (+3, -1)", additions: 3, deletions: 1, staged: true },
      { kind: "file", path: "c.js", text: "c.js (+1, -0)", additions: 1, deletions: 0, staged: true },
      { kind: "header", text: "Modified:" },
      { kind: "dir", path: "src", text: "└── src/" },
      { kind: "file", path: "src/b.js", text: "    └── b.js (+2, -0)", additions: 2, deletions: 0 },
      { kind: "header", text: "Untracked:" },
      { kind: "file", path: "f.js", text: "├── f.js (New)", untracked: true },
      { kind: "dir", path: "new", text: "└── new/" },
      { kind: "file", path: "new/d.js", text: "    └── d.js (New)", untracked: true },
    ]);
  });

  test("empty everything returns the clean line", () => {
    assert.deepStrictEqual(buildSidebarModel([], [], null), [
      { kind: "empty", text: "Working tree clean." },
    ]);
    assert.deepStrictEqual(buildSidebarModel([], [], new Set()), [
      { kind: "empty", text: "Working tree clean." },
    ]);
    // A stagedSet that matches nothing is the staged-free path, not an empty one.
    assert.deepStrictEqual(buildSidebarModel([], [], new Set(["nope.js"])), [
      { kind: "empty", text: "Working tree clean." },
    ]);
  });

  test("untracked files render (New) labels, no counts", () => {
    const model = buildSidebarModel([], [{ path: "new/d.js" }, { path: "f.js" }], null);
    assert.deepStrictEqual(model, [
      { kind: "header", text: "Untracked:" },
      { kind: "file", path: "f.js", text: "├── f.js (New)", untracked: true },
      { kind: "dir", path: "new", text: "└── new/" },
      { kind: "file", path: "new/d.js", text: "    └── d.js (New)", untracked: true },
    ]);
    for (const line of model) {
      if (line.kind === "file") {
        assert.strictEqual(line.additions, undefined);
        assert.strictEqual(line.deletions, undefined);
      }
    }
  });

  test("indent 0 drops dashes and uses spaces for the child prefix", () => {
    const changedFiles = [
      { path: "src/a.js", additions: 3, deletions: 1 },
      { path: "src/lib/b.js", additions: 2, deletions: 0 },
      { path: "c.js", additions: 1, deletions: 0 },
    ];
    const model = buildSidebarModel(changedFiles, [], null, { indent: 0 });
    assert.deepStrictEqual(model, [
      { kind: "header", text: "Modified:" },
      { kind: "file", path: "c.js", text: "├c.js (+1, -0)", additions: 1, deletions: 0 },
      { kind: "dir", path: "src", text: "└src/" },
      { kind: "file", path: "src/a.js", text: " ├a.js (+3, -1)", additions: 3, deletions: 1 },
      { kind: "dir", path: "src/lib", text: " └lib/" },
      { kind: "file", path: "src/lib/b.js", text: "  └b.js (+2, -0)", additions: 2, deletions: 0 },
    ]);
  });

  test("indent 3 default is 3 and dash-heavy", () => {
    const model = buildSidebarModel(CHANGED, [], null);
    const file = model.find((line) => line.path === "c.js");
    assert.strictEqual(file.text, "├── c.js (+1, -0)");
  });

  test("renames and ANSI/control characters are sanitized", () => {
    const model = buildSidebarModel([
      { path: "src/\x1b[31mbad\x07.js", additions: 1, deletions: 0 },
    ], [], null);
    assert.strictEqual(model[2].kind, "file");
    assert.strictEqual(model[2].path, "src/bad.js");
    assert.strictEqual(model[2].text, "    └── bad.js (+1, -0)");
  });

  test("stagedSet null/empty behaves like the staged-free path", () => {
    const modelNull = buildSidebarModel(CHANGED, [], null);
    const modelEmpty = buildSidebarModel(CHANGED, [], new Set());
    assert.deepStrictEqual(modelNull, modelEmpty);
  });
});

describe("findFileLineIndex", () => {
  test("hits staged, unstaged and untracked file lines", () => {
    const changedFiles = [
      { path: "src/a.js", additions: 3, deletions: 1 },
      { path: "src/b.js", additions: 2, deletions: 0 },
      { path: "c.js", additions: 1, deletions: 0 },
    ];
    const untrackedFiles = [{ path: "new/d.js" }, { path: "f.js" }];
    const model = buildSidebarModel(changedFiles, untrackedFiles, new Set(["src/a.js", "c.js"]));

    assert.strictEqual(model[findFileLineIndex(model, "src/a.js")], model.find((line) => line.path === "src/a.js" && line.staged));
    assert.strictEqual(model[findFileLineIndex(model, "src/b.js")].path, "src/b.js");
    assert.strictEqual(model[findFileLineIndex(model, "f.js")].path, "f.js");
    assert.strictEqual(model[findFileLineIndex(model, "new/d.js")].path, "new/d.js");
    assert.strictEqual(model[findFileLineIndex(model, "src/a.js")].staged, true);
    assert.strictEqual(model[findFileLineIndex(model, "f.js")].untracked, true);
  });

  test("returns -1 on a miss", () => {
    const model = buildSidebarModel(CHANGED, [{ path: "f.js" }], new Set(["c.js"]));
    assert.strictEqual(findFileLineIndex(model, "does-not-exist.js"), -1);
    assert.strictEqual(findFileLineIndex(model, ""), -1);
  });

  test("ignores dir, header and empty lines", () => {
    const model = buildSidebarModel(CHANGED, [], null);
    assert.strictEqual(findFileLineIndex(model, "src"), -1);
    assert.strictEqual(findFileLineIndex(model, "src/lib"), -1);
    assert.strictEqual(findFileLineIndex(model, "Modified:"), -1);
    assert.strictEqual(findFileLineIndex(model, "Staged:"), -1);
    assert.strictEqual(findFileLineIndex(model, "Untracked:"), -1);
    assert.strictEqual(findFileLineIndex([{ kind: "empty", text: "Working tree clean." }], "src/a.js"), -1);
    assert.strictEqual(findFileLineIndex([], "src/a.js"), -1);
    assert.strictEqual(findFileLineIndex(null, "src/a.js"), -1);
  });
});

import { sidebarOffsetFor } from "../src/sidebar.js";

describe("sidebarOffsetFor", () => {
  const model = buildSidebarModel(CHANGED, [], null);

  test("keeps the highlighted line visible: offset grows when the highlight is below the window", () => {
    // 6-line model, 3 visible rows: offset 0 shows lines 0-2; highlight at 4.
    const offset = sidebarOffsetFor(model, 4, 3, 0);
    assert.strictEqual(offset, 2);
    assert(4 >= offset && 4 < offset + 3, "highlighted line stays in the visible window");
  });

  test("keeps the highlighted line visible: offset shrinks when the highlight is above the window", () => {
    const offset = sidebarOffsetFor(model, 0, 3, 3);
    assert.strictEqual(offset, 0);
    assert(0 >= offset && 0 < offset + 3);
  });

  test("leaves the offset unchanged when the highlight is already visible", () => {
    const offset = sidebarOffsetFor(model, 2, 3, 0);
    assert.strictEqual(offset, 0);
  });

  test("clamps to the maximum offset so the tail is reachable", () => {
    // 6-line model, 3 visible rows: maxOffset = 3.
    const offset = sidebarOffsetFor(model, 5, 3, 3);
    assert.strictEqual(offset, 3);
  });

  test("clamps the incoming offset even with no highlight (-1)", () => {
    assert.strictEqual(sidebarOffsetFor(model, -1, 3, 99), 3);
    assert.strictEqual(sidebarOffsetFor(model, -1, 3, -5), 0);
    assert.strictEqual(sidebarOffsetFor(model, -1, 3, 2), 2);
  });

  test("clamps the incoming offset for a missing model", () => {
    assert.strictEqual(sidebarOffsetFor(null, -1, 3, 99), 0);
    assert.strictEqual(sidebarOffsetFor(undefined, -1, 3, 2), 0);
    assert.strictEqual(sidebarOffsetFor([], -1, 3, 2), 0);
  });

  test("empty model: any offset settles at 0", () => {
    assert.strictEqual(sidebarOffsetFor([], 0, 3, 5), 0);
    assert.strictEqual(sidebarOffsetFor([], 5, 3, 5), 0);
  });

  test("out-of-range highlight index is clamped to the model tail", () => {
    // 6-line model with 3 visible rows: highlight at 99 behaves like the last line.
    assert.strictEqual(sidebarOffsetFor(model, 99, 3, 0), 3);
  });

  test("visibleRows below one is treated as a single row", () => {
    assert.strictEqual(sidebarOffsetFor(model, 4, 0, 0), 4);
  });
});

// ---- createUiAdapter afterNormalize — banner-row-aware sidebar offset ----

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUiAdapter } from "../src/ui.js";
import { STATUS_BAR_ROWS } from "../src/constants.js";

function gitSync(args, cwd) {
  execFileSync("git", args, { cwd, encoding: "utf-8" });
}

// Temp repo whose 20 tracked files are all modified (unstaged) — the sidebar
// model is built from exactly these ("Modified:" + one line per file).
function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "difflux-ui-adapter-test-"));
  gitSync(["init", "-q"], dir);
  gitSync(["config", "user.email", "test@example.com"], dir);
  gitSync(["config", "user.name", "Test"], dir);
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(dir, `f${String(i).padStart(2, "0")}.js`), `file ${i}\n`);
  }
  gitSync(["add", "."], dir);
  gitSync(["commit", "-q", "-m", "Initial commit"], dir);
  for (let i = 0; i < 20; i++) {
    writeFileSync(join(dir, `f${String(i).padStart(2, "0")}.js`), `file ${i}\nmore\n`);
  }
  return dir;
}

describe("createUiAdapter afterNormalize", () => {
  test("reserves the banner row — the computed offset uses the reduced window", async () => {
    const dir = makeTempRepo();
    try {
      const adapter = createUiAdapter({
        currentDir: dir,
        relativeTarget: ".",
        contextLines: 0,
        hScrollStep: 1,
        treeIndent: 3,
        syntaxHighlight: false,
        highlight: "lineBG",
        typewriterCursor: false,
        wordWrap: false,
        sidebarWidth: 30,
        diffMode: "grouped",
      });
      const result = await adapter.buildContent({ ignoreFn: () => false });
      const model = JSON.parse(result.sidebarText);
      const lastFile = model[model.length - 1];
      assert.strictEqual(lastFile.kind, "file", "the model tail is a file line");

      // Fabricated diff-view content whose header line is for the LAST model file —
      // the file under the cursor (the plain path, cursor at the header line).
      const content = `● ./${lastFile.path} (+1, -1)\nsome diff line`;
      const dims = { rows: 20, cols: 120 };
      const mkState = () => ({ cursor: 0, scrollOffset: 0, hScrollOffset: 0, sidebarOffset: 0 });

      // Banner row NOT reserved: visibleRows = 20 - STATUS_BAR_ROWS (18).
      const noBanner = mkState();
      adapter.afterNormalize(content, dims, noBanner, 0);
      assert.strictEqual(noBanner.sidebarOffset, model.length - 18, "offset with no banner row reserved");

      // Banner row RESERVED: visibleRows = 20 - STATUS_BAR_ROWS - 1 (17).
      const banner = mkState();
      adapter.afterNormalize(content, dims, banner, 1);
      assert.strictEqual(banner.sidebarOffset, model.length - 17, "offset with the banner row reserved");
      assert.strictEqual(banner.sidebarOffset, noBanner.sidebarOffset + 1, "reserving the banner grows the tail-pinned offset by exactly one row");

      // Both values are pure functions of the reduced window, never beyond it.
      const maxOffsetNoBanner = Math.max(0, model.length - (dims.rows - STATUS_BAR_ROWS));
      const maxOffsetBanner = Math.max(0, model.length - (dims.rows - STATUS_BAR_ROWS - 1));
      assert.strictEqual(noBanner.sidebarOffset, maxOffsetNoBanner);
      assert.strictEqual(banner.sidebarOffset, maxOffsetBanner);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
