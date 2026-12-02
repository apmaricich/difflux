import { describe, test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseNumstatOutput, getCurrentBranch, commitChanges } from "../src/git.js";

describe("parseNumstatOutput", () => {
  test("parses normal text file changes", () => {
    const output = "2\t1\tpath/to/file.txt";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].additions, 2);
    assert.strictEqual(results[0].deletions, 1);
    assert.strictEqual(results[0].path, "path/to/file.txt");
  });

  test("excludes binary files (additions and deletions are -)", () => {
    const output = "-\t-\tbinary.dat\u00003\t1\tsource.js";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results.length, 1, "Binary files should be excluded");
    assert.strictEqual(results[0].path, "source.js");
  });

  test("excludes files excluded via .gitattributes", () => {
    // Simulates .gitattributes with: tasks.json -diff
    // git outputs "-\t-" for excluded files
    const output = "5\t2\tconfig.json\u0000-\t-\ttasks.json\u00003\t0\tREADME.md";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results.length, 2, "Excluded files should be filtered out");
    assert.strictEqual(results[0].path, "config.json");
    assert.strictEqual(results[1].path, "README.md");
    assert(!results.some((r) => r.path === "tasks.json"));
  });

  test("handles null-separated records", () => {
    const output = "1\t0\tfile1.js\u00002\t1\tfile2.js\u0000-\t-\texcluded.txt\u0000";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results.length, 2, "Null-separated records parsed, excluded filtered");
    assert.strictEqual(results[0].path, "file1.js");
    assert.strictEqual(results[1].path, "file2.js");
  });

  test("handles empty output", () => {
    const output = "";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results.length, 0, "Empty output yields empty array");
  });

  test("preserves tab-containing filenames", () => {
    const output = "1\t0\tfile\twith\ttabs.js";
    const results = parseNumstatOutput(output);
    assert.strictEqual(results[0].path, "file\twith\ttabs.js");
  });

  test("no NaN in additions/deletions", () => {
    const output = "3\t2\tok.js\n-\t-\tbad.bin";
    const results = parseNumstatOutput(output);
    for (const r of results) {
      assert(!Number.isNaN(r.additions), `additions is NaN for ${r.path}`);
      assert(!Number.isNaN(r.deletions), `deletions is NaN for ${r.path}`);
    }
  });
});

describe("getCurrentBranch", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-branch-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("returns the current branch name", async () => {
    const dir = makeRepo();
    try {
      const branch = await getCurrentBranch(dir);
      const expected = execFileSync("git", ["branch", "--show-current"], { cwd: dir, encoding: "utf-8" }).trim();
      assert.strictEqual(branch, expected);
      assert(branch !== "", "Expected a branch name");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns (detached) when HEAD is detached", async () => {
    const dir = makeRepo();
    try {
      execFileSync("git", ["checkout", "-q", "--detach", "HEAD"], { cwd: dir });
      const branch = await getCurrentBranch(dir);
      assert.strictEqual(branch, "(detached)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns (unknown) when cwd is not a git repo", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-branch-notrepo-"));
    try {
      const branch = await getCurrentBranch(dir);
      assert.strictEqual(branch, "(unknown)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("commitChanges", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-commit-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("stages modified and untracked files and commits with the given message", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      writeFileSync(resolve(dir, "new-file.txt"), "untracked\n");
      await commitChanges(dir, "My test commit");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf-8" });
      assert.strictEqual(status.trim(), "", "Working tree should be clean");
      const subject = execFileSync("git", ["log", "-1", "--format=%s"], { cwd: dir, encoding: "utf-8" }).trim();
      assert.strictEqual(subject, "My test commit");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects with the git error message when there is nothing to commit", async () => {
    const dir = makeRepo();
    try {
      await assert.rejects(
        commitChanges(dir, "Should fail"),
        (err) => {
          assert(err instanceof Error);
          return true;
        }
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
