import { describe, test, before, after } from "node:test";
import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { readConfig } from "../src/config.js";
import { parseArgs } from "../src/cli.js";

describe("readConfig", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-"));
    configPath = resolve(tmpDir, "config.json");
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("missing file returns defaults", () => {
    const config = readConfig(resolve(tmpDir, "nonexistent.json"));
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 1);
    assert.strictEqual(config.treeIndent, 3);
  });

  test("valid config with context and hScrollStep returns both", () => {
    writeFileSync(configPath, JSON.stringify({ context: 3, hScrollStep: 2 }));
    const config = readConfig(configPath);
    assert.strictEqual(config.context, 3);
    assert.strictEqual(config.hScrollStep, 2);
    assert.strictEqual(config.treeIndent, 3);
  });

  test("config with only hScrollStep keeps default context", () => {
    writeFileSync(configPath, JSON.stringify({ hScrollStep: 4 }));
    const config = readConfig(configPath);
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 4);
  });

  test("config with only treeIndent keeps other defaults", () => {
    writeFileSync(configPath, JSON.stringify({ treeIndent: 5 }));
    const config = readConfig(configPath);
    assert.strictEqual(config.treeIndent, 5);
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 1);
  });

  test("valid treeIndent value returns N", () => {
    writeFileSync(configPath, JSON.stringify({ treeIndent: 6 }));
    const config = readConfig(configPath);
    assert.strictEqual(config.treeIndent, 6);
  });

  test("invalid treeIndent values throw descriptive error", () => {
    const invalidValues = [-1, 2.5, "3", null, 11, 100];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ treeIndent: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"treeIndent"/);
          assert.match(err.message, /non-negative integer/);
          assert.match(err.message, /between 0 and 10/);
          return true;
        },
        `expected error for treeIndent=${JSON.stringify(value)}`,
      );
    }
  });

  test("invalid hScrollStep values throw descriptive error", () => {
    const invalidValues = [0, -1, "3", 2.5, null];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ hScrollStep: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"hScrollStep"/);
          assert.match(err.message, /positive integer/);
          return true;
        },
        `expected error for hScrollStep=${JSON.stringify(value)}`,
      );
    }
  });

  test("valid context behavior unchanged", () => {
    writeFileSync(configPath, JSON.stringify({ context: 5 }));
    const config = readConfig(configPath);
    assert.strictEqual(config.context, 5);
    assert.strictEqual(config.hScrollStep, 1);

    writeFileSync(configPath, JSON.stringify({}));
    const defaults = readConfig(configPath);
    assert.strictEqual(defaults.context, 0);
    assert.strictEqual(defaults.hScrollStep, 1);
  });
});

describe("readConfig hunkDisplay", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-hunk-"));
    configPath = resolve(tmpDir, "config.json");
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("default hunkDisplay is stacked", () => {
    const config = readConfig(resolve(tmpDir, "nonexistent.json"));
    assert.strictEqual(config.hunkDisplay, "stacked");
  });

  test("valid hunkDisplay values are accepted", () => {
    for (const value of ["inline", "stacked"]) {
      writeFileSync(configPath, JSON.stringify({ hunkDisplay: value }));
      const config = readConfig(configPath);
      assert.strictEqual(config.hunkDisplay, value);
    }
  });

  test("invalid hunkDisplay values throw descriptive error", () => {
    const invalidValues = ["list", "stacked2", 1, true, null];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ hunkDisplay: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"hunkDisplay"/);
          assert.match(err.message, /"inline" or "stacked"/);
          return true;
        },
        `expected error for hunkDisplay=${JSON.stringify(value)}`,
      );
    }
  });

  test("non-string hunkDisplay throws", () => {
    writeFileSync(configPath, JSON.stringify({ hunkDisplay: 42 }));
    assert.throws(
      () => readConfig(configPath),
      (err) => {
        assert.match(err.message, /"hunkDisplay"/);
        assert.match(err.message, /got 42/);
        return true;
      },
    );
  });
});

describe("readConfig typewriterCursor", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-typewriter-"));
    configPath = resolve(tmpDir, "config.json");
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("default typewriterCursor is false", () => {
    const config = readConfig(resolve(tmpDir, "nonexistent.json"));
    assert.strictEqual(config.typewriterCursor, false);
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 1);
    assert.strictEqual(config.treeIndent, 3);
    assert.strictEqual(config.hunkDisplay, "stacked");
  });

  test("valid typewriterCursor values are accepted", () => {
    for (const value of [true, false]) {
      writeFileSync(configPath, JSON.stringify({ typewriterCursor: value }));
      const config = readConfig(configPath);
      assert.strictEqual(config.typewriterCursor, value);
      assert.strictEqual(config.context, 0);
      assert.strictEqual(config.hScrollStep, 1);
      assert.strictEqual(config.treeIndent, 3);
      assert.strictEqual(config.hunkDisplay, "stacked");
    }
  });

  test("invalid typewriterCursor values throw descriptive error", () => {
    const invalidValues = ["true", "yes", 1, 0, 42, null, [true]];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ typewriterCursor: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"typewriterCursor"/);
          assert.match(err.message, /boolean/);
          return true;
        },
        `expected error for typewriterCursor=${JSON.stringify(value)}`,
      );
    }
  });
});

describe("readConfig wordWrap", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-wordwrap-"));
    configPath = resolve(tmpDir, "config.json");
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("default wordWrap is false", () => {
    const config = readConfig(resolve(tmpDir, "nonexistent.json"));
    assert.strictEqual(config.wordWrap, false);
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 1);
    assert.strictEqual(config.treeIndent, 3);
    assert.strictEqual(config.hunkDisplay, "stacked");
    assert.strictEqual(config.typewriterCursor, false);
  });

  test("valid wordWrap values are accepted", () => {
    for (const value of [true, false]) {
      writeFileSync(configPath, JSON.stringify({ wordWrap: value }));
      const config = readConfig(configPath);
      assert.strictEqual(config.wordWrap, value);
    }
  });

  test("invalid wordWrap values throw descriptive error", () => {
    const invalidValues = ["yes", "true", 1, 0, 42, null, {}, [true]];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ wordWrap: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"wordWrap"/);
          assert.match(err.message, /boolean/);
          return true;
        },
        `expected error for wordWrap=${JSON.stringify(value)}`,
      );
    }
  });
});

describe("parseArgs word-wrap flag", () => {
  let tmpDir;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-flag-"));
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("--word-wrap sets wordWrap to true", () => {
    const configPath = resolve(tmpDir, "nonexistent.json");
    const result = parseArgs(["node", "difflux", `--config=${configPath}`, "--word-wrap"]);
    assert.strictEqual(result.wordWrap, true);
  });

  test("default wordWrap is false when the flag is absent", () => {
    const configPath = resolve(tmpDir, "nonexistent.json");
    const result = parseArgs(["node", "difflux", `--config=${configPath}`]);
    assert.strictEqual(result.wordWrap, false);
  });

  test("config-driven wordWrap is respected when the flag is absent", () => {
    const configPath = resolve(tmpDir, "config-true.json");
    writeFileSync(configPath, JSON.stringify({ wordWrap: true }));
    const result = parseArgs(["node", "difflux", `--config=${configPath}`]);
    assert.strictEqual(result.wordWrap, true);
  });

  test("flag forces wordWrap true even when the config sets it false", () => {
    const configPath = resolve(tmpDir, "config-false.json");
    writeFileSync(configPath, JSON.stringify({ wordWrap: false }));
    const result = parseArgs(["node", "difflux", `--config=${configPath}`, "--word-wrap"]);
    assert.strictEqual(result.wordWrap, true);
  });
});

describe("readConfig sidebarWidth", () => {
  let tmpDir;
  let configPath;

  before(() => {
    tmpDir = mkdtempSync(resolve(tmpdir(), "difflux-test-config-sidebar-"));
    configPath = resolve(tmpDir, "config.json");
  });

  after(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("default sidebarWidth is 30", () => {
    const config = readConfig(resolve(tmpDir, "nonexistent.json"));
    assert.strictEqual(config.sidebarWidth, 30);
    assert.strictEqual(config.context, 0);
    assert.strictEqual(config.hScrollStep, 1);
    assert.strictEqual(config.treeIndent, 3);
  });

  test("valid sidebarWidth values are accepted unchanged", () => {
    for (const value of [16, 30, 60]) {
      writeFileSync(configPath, JSON.stringify({ sidebarWidth: value }));
      const config = readConfig(configPath);
      assert.strictEqual(config.sidebarWidth, value);
    }
  });

  test("invalid sidebarWidth values throw descriptive error", () => {
    const invalidValues = [15, 61, 2.5, "30", null];
    for (const value of invalidValues) {
      writeFileSync(configPath, JSON.stringify({ sidebarWidth: value }));
      assert.throws(
        () => readConfig(configPath),
        (err) => {
          assert.match(err.message, /"sidebarWidth"/);
          assert.match(err.message, /an integer between 16 and 60/);
          return true;
        },
        `expected error for sidebarWidth=${JSON.stringify(value)}`,
      );
    }
  });
});
