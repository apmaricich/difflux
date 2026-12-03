import { describe, test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { listUntrackedFiles, buildUntrackedDiffBlocks } from "../src/git.js";
import { readIgnorePatterns, createIgnoreFunction } from "../src/ignore.js";

function setupTempRepo(prefix = "difflux-untracked-") {
  const dir = mkdtempSync(resolve(tmpdir(), prefix));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  writeFileSync(resolve(dir, "README.md"), "# Test\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("listUntrackedFiles", () => {
  test("filters by target (files under subdirectory vs outside it)", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      mkdirSync(resolve(dir, "sub"), { recursive: true });
      writeFileSync(resolve(dir, "sub", "nested.txt"), "nested\n");
      writeFileSync(resolve(dir, "outside.txt"), "outside\n");
      const files = await listUntrackedFiles("sub", dir);
      const paths = files.map((f) => f.path);
      assert(paths.includes("sub/nested.txt"), "Should include file under target");
      assert(!paths.includes("outside.txt"), "Should exclude file outside target");
    } finally {
      cleanup();
    }
  });

  test("lists everything when target is empty string", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "a.txt"), "a\n");
      writeFileSync(resolve(dir, "b.txt"), "b\n");
      const files = await listUntrackedFiles("", dir);
      const paths = files.map((f) => f.path);
      assert(paths.includes("a.txt"));
      assert(paths.includes("b.txt"));
    } finally {
      cleanup();
    }
  });

  test("returns empty array for non-repo", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-untracked-notrepo-"));
    try {
      const files = await listUntrackedFiles("", dir);
      assert.deepStrictEqual(files, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("buildUntrackedDiffBlocks", () => {
  test("text file produces synthetic block and additions count", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "new.txt"), "line one\nline two\n");
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      assert.strictEqual(files.length, 1);
      assert.strictEqual(files[0].path, "new.txt");
      assert.strictEqual(files[0].kind, "text");
      assert.strictEqual(files[0].additions, 2);
      assert(blocks.includes("diff --git a/new.txt b/new.txt"));
      assert(blocks.includes("@@ -0,0 +1,2 @@"));
      assert(blocks.includes("+line one"));
      assert(blocks.includes("+line two"));
    } finally {
      cleanup();
    }
  });

  test("binary file produces binary kind and 0 additions", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      assert.strictEqual(files[0].kind, "binary");
      assert.strictEqual(files[0].additions, 0);
      assert(blocks.includes("\\ Binary file ("));
    } finally {
      cleanup();
    }
  });

  test("empty file produces empty kind", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "empty.txt"), "");
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      assert.strictEqual(files[0].kind, "empty");
      assert.strictEqual(files[0].additions, 0);
      assert(blocks.includes("\\ (empty file)"));
    } finally {
      cleanup();
    }
  });

  test("excludes files matched by a custom .diffluxignore pattern", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, ".diffluxignore"), "*.tmp\n");
      writeFileSync(resolve(dir, "skip.tmp"), "skip me\n");
      writeFileSync(resolve(dir, "keep.txt"), "keep me\n");
      const patterns = readIgnorePatterns(dir);
      const ignoreFn = createIgnoreFunction(dir, patterns);
      const { files } = await buildUntrackedDiffBlocks("", dir, ignoreFn);
      const paths = files.map((f) => f.path);
      assert(!paths.includes("skip.tmp"), "Custom pattern should exclude skip.tmp");
      assert(paths.includes("keep.txt"), "Unmatched file should be kept");
    } finally {
      cleanup();
    }
  });

  test("excludes files matched by the default ignore list", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "skip.log"), "skip me\n");
      writeFileSync(resolve(dir, "keep.txt"), "keep me\n");
      const ignoreFn = createIgnoreFunction(dir, []);
      const { files } = await buildUntrackedDiffBlocks("", dir, ignoreFn);
      const paths = files.map((f) => f.path);
      assert(!paths.includes("skip.log"), "Default ignore should exclude skip.log");
      assert(paths.includes("keep.txt"));
    } finally {
      cleanup();
    }
  });

  test("skips broken symlinks silently", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      symlinkSync(resolve(dir, "does-not-exist.txt"), resolve(dir, "broken.txt"));
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      const paths = files.map((f) => f.path);
      assert(!paths.includes("broken.txt"), "Broken symlink should be skipped");
      assert(!blocks.includes("broken.txt"));
    } finally {
      cleanup();
    }
  });

  test("target filtering: outside-target files are not shown", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      mkdirSync(resolve(dir, "sub"), { recursive: true });
      writeFileSync(resolve(dir, "sub", "nested.txt"), "nested\n");
      writeFileSync(resolve(dir, "outside.txt"), "outside\n");
      const { files } = await buildUntrackedDiffBlocks("sub", dir);
      const paths = files.map((f) => f.path);
      assert(paths.includes("sub/nested.txt"));
      assert(!paths.includes("outside.txt"));
    } finally {
      cleanup();
    }
  });

  test("blocks are concatenated with a blank line", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      writeFileSync(resolve(dir, "a.txt"), "a\n");
      writeFileSync(resolve(dir, "b.txt"), "b\n");
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      assert.strictEqual(files.length, 2);
      const occurrences = blocks.split("diff --git ").length - 1;
      assert.strictEqual(occurrences, 2);
      assert(blocks.includes("\n\ndiff --git "), "Blocks joined with blank line");
    } finally {
      cleanup();
    }
  });

  test("returns empty blocks when no files", async () => {
    const { dir, cleanup } = setupTempRepo();
    try {
      const { files, blocks } = await buildUntrackedDiffBlocks("", dir);
      assert.strictEqual(files.length, 0);
      assert.strictEqual(blocks, "");
    } finally {
      cleanup();
    }
  });
});
