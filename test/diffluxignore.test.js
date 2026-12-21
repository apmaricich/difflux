import { describe, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert";
import { readIgnorePatterns, createIgnoreFunction } from "../src/ignore.js";

function setupTempDir() {
  const dir = mkdtempSync(resolve(tmpdir(), "difflux-ignore-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true }),
  };
}

describe(".diffluxignore", () => {
  test("readIgnorePatterns returns empty array when no file exists", () => {
    const { dir, cleanup } = setupTempDir();
    try {
      const patterns = readIgnorePatterns(dir);
      assert(Array.isArray(patterns), "Should return array");
      assert(patterns.length === 0, "Should be empty");
    } finally {
      cleanup();
    }
  });

  test("readIgnorePatterns reads patterns from file", () => {
    const { dir, cleanup } = setupTempDir();
    try {
      writeFileSync(resolve(dir, ".diffluxignore"), "custom-dir\n*.tmp\n");
      const patterns = readIgnorePatterns(dir);
      assert(patterns.length === 2, "Should read two patterns");
      assert(patterns[0] === "custom-dir", "First pattern should be custom-dir");
      assert(patterns[1] === "*.tmp", "Second pattern should be *.tmp");
    } finally {
      cleanup();
    }
  });

  test("readIgnorePatterns skips comments", () => {
    const { dir, cleanup } = setupTempDir();
    try {
      writeFileSync(
        resolve(dir, ".diffluxignore"),
        "# This is a comment\nimportant-dir\n",
      );
      const patterns = readIgnorePatterns(dir);
      assert(patterns.length === 1, "Should skip comments");
      assert(patterns[0] === "important-dir");
    } finally {
      cleanup();
    }
  });

  test("createIgnoreFunction ignores node_modules by default", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", []);
    assert(
      ignoreFn("project/node_modules/pkg/index.js"),
      "Should ignore node_modules",
    );
    assert(
      !ignoreFn("project/src/main.js"),
      "Should not ignore regular files",
    );
  });

  test("createIgnoreFunction ignores .git by default", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", []);
    assert(
      ignoreFn("project/.git/objects/abc"),
      "Should ignore .git",
    );
  });

  test("createIgnoreFunction ignores dist by default", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", []);
    assert(
      ignoreFn("project/dist/bundle.js"),
      "Should ignore dist",
    );
  });

  test("createIgnoreFunction respects custom patterns", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", ["custom-build"]);
    assert(
      ignoreFn("project/custom-build/output.js"),
      "Should ignore custom pattern",
    );
    assert(
      !ignoreFn("project/src/main.js"),
      "Should not ignore other files",
    );
  });

  test("createIgnoreFunction ignores binary and log files", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", []);
    assert(ignoreFn("project/app.log"), "Should ignore .log");
    assert(ignoreFn("project/script.pyc"), "Should ignore .pyc");
    assert(ignoreFn("project/.DS_Store"), "Should ignore .DS_Store");
  });

  test("default patterns are path-boundary aware", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", []);
    // Segment-anchored: "node_modules" segment matches, "mynode_modules" does not
    assert(ignoreFn("project/node_modules/pkg/index.js"));
    assert(!ignoreFn("project/mynode_modules/pkg/index.js"));
    assert(!ignoreFn("project/mynode_modules"));
    // "/tmp/" segment match, not "notmp"
    assert(ignoreFn("project/tmp/x"));
    assert(!ignoreFn("project/notmp/x"));
    assert(ignoreFn("/tmp/x"));
    // "dist" segment match, not "dist-other"
    assert(ignoreFn("project/dist/bundle.js"));
    assert(!ignoreFn("project/dist-other/bundle.js"));
    // ".log" suffix match, not ".log.txt"
    assert(ignoreFn("project/app.log"));
    assert(!ignoreFn("project/app.log.txt"));
    assert(ignoreFn("project/app.pyc"));
    assert(!ignoreFn("project/app.pyc.bak"));
    // ".git" segment
    assert(ignoreFn("project/.git/objects/abc"));
    assert(!ignoreFn("project/.gitignore/readme"));
  });

  test("custom segment-anchored patterns", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", ["/custom-dir/"]);
    assert(ignoreFn("project/custom-dir/output.js"));
    assert(!ignoreFn("project/mycustom-dir/output.js"));
    assert(!ignoreFn("project/custom-dir2/output.js"));
  });

  test("custom extension-style patterns match file-name suffix", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", [".bak"]);
    assert(ignoreFn("project/file.bak"));
    assert(!ignoreFn("project/file.bak.txt"));
    assert(!ignoreFn("project/bak/file"));
  });

  test("custom wildcard-extension patterns match file-name suffix", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", ["*.bak"]);
    assert(ignoreFn("project/file.bak"));
    assert(!ignoreFn("project/file.bak.txt"));
  });

  test("custom simple-name patterns match exact segments", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", ["cache"]);
    assert(ignoreFn("project/cache/x"));
    assert(!ignoreFn("project/cache-dir/x"));
    assert(ignoreFn("project/x/cache/y.txt"));
  });

  test("custom simple-name pattern matches nested segment", () => {
    const ignoreFn = createIgnoreFunction("/tmp/test", ["vendor"]);
    assert(ignoreFn("a/b/vendor/pkg/index.js"));
    assert(!ignoreFn("a/b/vendor-lib/pkg/index.js"));
  });
});
