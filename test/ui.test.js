import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../src/cli.js";

const REPO_ROOT = resolve(fileURLToPath(import.meta.url), "../..");

describe("ui command", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-ui-"));
    // A valid, empty config file so the user's real config never leaks in.
    configPath = resolve(tmpDir, "config.json");
    writeFileSync(configPath, JSON.stringify({}));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("parses as a command with the default project-root target", () => {
    const result = parseArgs(["node", "index.js", `--config=${configPath}`, `--cwd=${REPO_ROOT}`, "ui"]);
    assert.strictEqual(result.command, "ui");
    assert.strictEqual(result.relativeTarget, "");
    assert.strictEqual(result.isWatchMode, false);
    assert.strictEqual(result.sidebarWidth, 30);
  });

  test("target validation errors match tree's exact message shape", () => {
    assert.throws(
      () => parseArgs(["node", "index.js", `--config=${configPath}`, `--cwd=${REPO_ROOT}`, "ui", "nonexistent-dir"]),
      (err) => {
        assert.match(err.message, /^Target path does not exist: nonexistent-dir$/);
        return true;
      },
    );
    assert.throws(
      () => parseArgs(["node", "index.js", `--config=${configPath}`, `--cwd=${REPO_ROOT}`, "tree", "nonexistent-dir"]),
      (err) => {
        assert.match(err.message, /^Target path does not exist: nonexistent-dir$/);
        return true;
      },
    );
  });

  test("ui coexists with --interval and --context in one argv", () => {
    const result = parseArgs(["node", "index.js", `--config=${configPath}`, `--cwd=${REPO_ROOT}`, "ui", "--interval=100", "--context=3", "src"]);
    assert.strictEqual(result.command, "ui");
    assert.strictEqual(result.relativeTarget, "src");
    assert.strictEqual(result.intervalMs, 100);
    assert.strictEqual(result.contextLines, 3);
  });

  test("ui coexists with --context and passes the value through", () => {
    const result = parseArgs(["node", "index.js", `--config=${configPath}`, `--cwd=${REPO_ROOT}`, "ui", "--context=7"]);
    assert.strictEqual(result.contextLines, 7);
    assert.strictEqual(result.relativeTarget, "");
  });
});
