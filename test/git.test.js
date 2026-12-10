import { describe, test } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { parseNumstatOutput, getCurrentBranch, commitChanges, hasStagedChanges, stagePath, stageAll, listStagedFiles } from "../src/git.js";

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

  test("commits only staged changes and leaves unstaged and untracked files untouched", async () => {
    const dir = makeRepo();
    try {
      // Stage a new file A on top of the baseline HEAD.
      writeFileSync(resolve(dir, "fileA.txt"), "A\n");
      execFileSync("git", ["add", "fileA.txt"], { cwd: dir });
      // Modify tracked file B (unstaged) and add untracked file C.
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      writeFileSync(resolve(dir, "fileC.txt"), "untracked\n");
      await commitChanges(dir, "Staged only");
      const subject = execFileSync("git", ["log", "-1", "--format=%s"], { cwd: dir, encoding: "utf-8" }).trim();
      assert.strictEqual(subject, "Staged only");
      const committedFiles = execFileSync("git", ["show", "--name-only", "--format=", "HEAD"], { cwd: dir, encoding: "utf-8" });
      assert.ok(committedFiles.includes("fileA.txt"), "staged file A is committed");
      assert(!committedFiles.includes("README.md"), "unstaged file B is not committed");
      const diff = execFileSync("git", ["diff", "--name-only"], { cwd: dir, encoding: "utf-8" });
      assert.ok(diff.includes("README.md"), "unstaged file B is still modified");
      const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: dir, encoding: "utf-8" });
      assert.ok(status.includes("fileC.txt"), "untracked file C is still untracked");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("commits a staged new file cleanly", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "newfile.txt"), "new\n");
      execFileSync("git", ["add", "newfile.txt"], { cwd: dir });
      await commitChanges(dir, "Add new file");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf-8" });
      assert.strictEqual(status.trim(), "", "Working tree should be clean");
      const subject = execFileSync("git", ["log", "-1", "--format=%s"], { cwd: dir, encoding: "utf-8" }).trim();
      assert.strictEqual(subject, "Add new file");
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

describe("hasStagedChanges", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-staged-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("returns true when something is staged", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "staged.txt"), "staged\n");
      execFileSync("git", ["add", "staged.txt"], { cwd: dir });
      assert.strictEqual(await hasStagedChanges(dir), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns false when only unstaged changes exist", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      assert.strictEqual(await hasStagedChanges(dir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns false when only untracked files exist", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "untracked.txt"), "untracked\n");
      assert.strictEqual(await hasStagedChanges(dir), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects when the directory is not a git repo", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-staged-notrepo-"));
    try {
      await assert.rejects(
        hasStagedChanges(dir),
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

describe("stagePath", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-stagepath-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("stages a tracked modification", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      await stagePath(dir, "README.md");
      const cached = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: dir, encoding: "utf-8" });
      assert.ok(cached.split("\n").includes("README.md"), "README.md should be staged");
      const worktree = execFileSync("git", ["diff", "--name-only"], { cwd: dir, encoding: "utf-8" });
      assert.ok(!worktree.split("\n").includes("README.md"), "README.md should have no unstaged changes");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf-8" });
      assert.ok(status.split("\n").some((l) => l.startsWith("M ") && l.slice(3).trim() === "README.md"), "README.md should show as staged");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("stages an untracked file", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "new-file.txt"), "untracked\n");
      await stagePath(dir, "new-file.txt");
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf-8" });
      assert.ok(status.split("\n").some((l) => l.startsWith("A ") && l.slice(3).trim() === "new-file.txt"), "new-file.txt should be staged");
      assert.ok(!status.split("\n").some((l) => l.trim().startsWith("??")), "no untracked section should remain");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("stageAll", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-stageall-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("stages a modified tracked file and an untracked file", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      writeFileSync(resolve(dir, "untracked.txt"), "untracked\n");
      await stageAll(dir);
      const status = execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf-8" });
      const lines = status.split("\n").filter((l) => l.trim() !== "");
      assert.strictEqual(lines.length, 2, "both files should be staged");
      for (const line of lines) {
        assert.notStrictEqual(line.charAt(0), " ", `line "${line}" should not be unstaged`);
        assert(!line.trim().startsWith("??"), `line "${line}" should not be untracked`);
      }
      assert(lines.some((l) => l.slice(3).trim() === "README.md"), "README.md should be staged");
      assert(lines.some((l) => l.slice(3).trim() === "untracked.txt"), "untracked.txt should be staged");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("listStagedFiles", () => {
  function makeRepo() {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-liststaged-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(resolve(dir, "README.md"), "# Test\n");
    execFileSync("git", ["add", "README.md"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "Initial commit"], { cwd: dir });
    return dir;
  }

  test("returns staged files after git add", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "new-file.txt"), "new\n");
      execFileSync("git", ["add", "new-file.txt"], { cwd: dir });
      const staged = await listStagedFiles("", dir);
      assert.strictEqual(staged.size, 1, "Only the newly staged file should be listed");
      assert.ok(staged.has("new-file.txt"), "Staged file should be in the set");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns an empty set when nothing is staged", async () => {
    const dir = makeRepo();
    try {
      // Dirty the worktree with an untracked file; nothing is staged.
      writeFileSync(resolve(dir, "untracked.txt"), "untracked\n");
      const staged = await listStagedFiles("", dir);
      assert.ok(staged instanceof Set, "Result should be a Set");
      assert.strictEqual(staged.size, 0, "Nothing is staged, so the set should be empty");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns only paths within the target", async () => {
    const dir = makeRepo();
    try {
      mkdirSync(resolve(dir, "src/sub"), { recursive: true });
      writeFileSync(resolve(dir, "src/a.txt"), "a\n");
      writeFileSync(resolve(dir, "src/sub/b.txt"), "b\n");
      execFileSync("git", ["add", "src/a.txt", "src/sub/b.txt"], { cwd: dir });
      execFileSync("git", ["commit", "-q", "-m", "Add src files"], { cwd: dir });
      // Stage modifications to both files under src/
      writeFileSync(resolve(dir, "src/a.txt"), "a2\n");
      writeFileSync(resolve(dir, "src/sub/b.txt"), "b2\n");
      execFileSync("git", ["add", "src/a.txt", "src/sub/b.txt"], { cwd: dir });
      let staged = await listStagedFiles("src", dir);
      assert.strictEqual(staged.size, 2, "Only the two staged src files should be listed");
      assert.ok(staged.has("src/a.txt"), "src/a.txt should be in the set");
      assert.ok(staged.has("src/sub/b.txt"), "src/sub/b.txt should be in the set");
      // Stage a file at the repo root; it should not appear under the src target.
      writeFileSync(resolve(dir, "root.txt"), "root\n");
      execFileSync("git", ["add", "root.txt"], { cwd: dir });
      staged = await listStagedFiles("src", dir);
      assert.strictEqual(staged.size, 2, "Only the two staged src files should still be listed");
      assert.ok(staged.has("src/a.txt"), "src/a.txt should be in the set");
      assert.ok(staged.has("src/sub/b.txt"), "src/sub/b.txt should be in the set");
      assert.ok(!staged.has("root.txt"), "root.txt should be excluded by the src target");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("never throws on a non-repo directory", async () => {
    const dir = mkdtempSync(resolve(tmpdir(), "difflux-liststaged-notrepo-"));
    try {
      const staged = await listStagedFiles("", dir);
      assert.ok(staged instanceof Set, "Result should be a Set");
      assert.strictEqual(staged.size, 0, "Non-repo should yield an empty set");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns a staged tracked modification", async () => {
    const dir = makeRepo();
    try {
      writeFileSync(resolve(dir, "README.md"), "# Test\n\nModified\n");
      execFileSync("git", ["add", "README.md"], { cwd: dir });
      const staged = await listStagedFiles("", dir);
      assert.ok(staged.has("README.md"), "README.md should be in the set");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
