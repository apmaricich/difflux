import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  parseVersion,
  isValidVersion,
  bumpVersion,
  draftNotes,
  artifactList,
  resolveSiteDir,
  stripAnsi,
  stagedVersionFromOutput,
} from "../scripts/lib/release-core.mjs";

describe("parseVersion", () => {
  test("parses valid versions", () => {
    assert.deepStrictEqual(parseVersion("0.2.1"), { major: 0, minor: 2, patch: 1 });
    assert.deepStrictEqual(parseVersion("1.0.0"), { major: 1, minor: 0, patch: 0 });
    assert.deepStrictEqual(parseVersion("0.2.0"), { major: 0, minor: 2, patch: 0 });
    assert.deepStrictEqual(parseVersion("10.20.30"), { major: 10, minor: 20, patch: 30 });
  });

  test("rejects invalid inputs", () => {
    assert.strictEqual(parseVersion(""), null);
    assert.strictEqual(parseVersion("v0.2.1"), null);
    assert.strictEqual(parseVersion("1.2"), null);
    assert.strictEqual(parseVersion("0.2.1.0"), null);
    assert.strictEqual(parseVersion("01.02.03"), null);
    assert.strictEqual(parseVersion("latest"), null);
    assert.strictEqual(parseVersion(null), null);
    assert.strictEqual(parseVersion(undefined), null);
    assert.strictEqual(parseVersion(42), null);
    assert.strictEqual(parseVersion(["0.2.1"]), null);
    assert.strictEqual(parseVersion("0.2.1 "), null);
    assert.strictEqual(parseVersion(" 0.2.1"), null);
    assert.strictEqual(parseVersion("0.2.1-rc.1"), null);
  });
});

describe("isValidVersion", () => {
  test("true for valid strings", () => {
    assert.strictEqual(isValidVersion("0.2.1"), true);
    assert.strictEqual(isValidVersion("1.0.0"), true);
    assert.strictEqual(isValidVersion("0.2.0"), true);
  });

  test("false for invalid strings and non-strings", () => {
    assert.strictEqual(isValidVersion(""), false);
    assert.strictEqual(isValidVersion("v0.2.1"), false);
    assert.strictEqual(isValidVersion("1.2"), false);
    assert.strictEqual(isValidVersion("01.02.03"), false);
    assert.strictEqual(isValidVersion("latest"), false);
    assert.strictEqual(isValidVersion(null), false);
    assert.strictEqual(isValidVersion(undefined), false);
    assert.strictEqual(isValidVersion(42), false);
  });
});

describe("bumpVersion", () => {
  test("patch bump on 0.x.y", () => {
    assert.strictEqual(bumpVersion("0.2.1", "patch"), "0.2.2");
  });

  test("minor bump on 0.x.y resets patch", () => {
    assert.strictEqual(bumpVersion("0.2.1", "minor"), "0.3.0");
  });

  test("major bump on 0.x.y resets minor and patch", () => {
    assert.strictEqual(bumpVersion("0.2.1", "major"), "1.0.0");
  });

  test("patch bump on 1.x.y", () => {
    assert.strictEqual(bumpVersion("1.2.3", "patch"), "1.2.4");
  });

  test("minor bump on 1.x.y resets patch", () => {
    assert.strictEqual(bumpVersion("1.2.3", "minor"), "1.3.0");
  });

  test("major bump on 1.x.y resets minor and patch", () => {
    assert.strictEqual(bumpVersion("1.2.3", "major"), "2.0.0");
  });

  test("throws on invalid current", () => {
    assert.throws(() => bumpVersion("not-a-version", "patch"), TypeError);
    assert.throws(() => bumpVersion("", "patch"), TypeError);
    assert.throws(() => bumpVersion("v0.2.1", "patch"), TypeError);
    assert.throws(() => bumpVersion("01.02.03", "patch"), TypeError);
  });

  test("throws on unsupported type", () => {
    assert.throws(() => bumpVersion("0.2.1", "premajor"), TypeError);
    assert.throws(() => bumpVersion("0.2.1", ""), TypeError);
    assert.throws(() => bumpVersion("0.2.1", "PATCH"), TypeError);
  });

  test("throws on non-string inputs", () => {
    assert.throws(() => bumpVersion(42, "patch"), TypeError);
    assert.throws(() => bumpVersion(null, "patch"), TypeError);
    assert.throws(() => bumpVersion("0.2.1", 42), TypeError);
    assert.throws(() => bumpVersion("0.2.1", null), TypeError);
  });
});

describe("draftNotes", () => {
  test("heading contains the version", () => {
    const notes = draftNotes({ version: "0.2.1", commits: ["a commit"] });
    assert.ok(notes.startsWith("# Difflux v0.2.1"), `heading missing: ${notes}`);
  });

  test("includes the auto-generated line only when lastTag is present", () => {
    const withTag = draftNotes({ version: "0.2.1", commits: ["a"], lastTag: "v0.2.0" });
    assert.ok(withTag.includes("Auto-generated from git log since v0.2.0"));

    const withoutTag = draftNotes({ version: "0.2.1", commits: ["a"] });
    assert.ok(!withoutTag.includes("Auto-generated"));

    const nullTag = draftNotes({ version: "0.2.1", commits: ["a"], lastTag: null });
    assert.ok(!nullTag.includes("Auto-generated"));
  });

  test("every commit subject appears as a bullet", () => {
    const commits = ["feat: add thing", "fix: broken thing", "docs: update"];
    const notes = draftNotes({ version: "0.2.1", commits });
    assert.ok(notes.includes("## Changes"));
    for (const subject of commits) {
      assert.ok(notes.includes(`- ${subject}`), `missing bullet for ${subject}`);
    }
  });

  test("empty commits produces the no-commits note", () => {
    const notes = draftNotes({ version: "0.2.1", commits: [] });
    assert.ok(notes.includes("## Changes"));
    assert.ok(notes.includes("No commits"), `expected no-commits note: ${notes}`);
    assert.ok(!/^- /m.test(notes), "should not render any bullets");
  });

  test("throws on invalid version", () => {
    assert.throws(() => draftNotes({ version: "not-a-version", commits: [] }), TypeError);
    assert.throws(() => draftNotes({ version: "", commits: [] }), TypeError);
    assert.throws(() => draftNotes({ version: 42, commits: [] }), TypeError);
  });

  test("throws on non-array commits", () => {
    assert.throws(() => draftNotes({ version: "0.2.1", commits: "feat: x" }), TypeError);
  });

  test("throws on non-string commit subjects and non-string lastTag", () => {
    assert.throws(() => draftNotes({ version: "0.2.1", commits: [42] }), TypeError);
    assert.throws(() => draftNotes({ version: "0.2.1", commits: [], lastTag: 42 }), TypeError);
  });

  test("does not mutate the input", () => {
    const commits = ["feat: a", "fix: b"];
    const input = { version: "0.2.1", commits, lastTag: "v0.2.0" };
    const commitsSnapshot = [...commits];
    draftNotes(input);
    assert.deepStrictEqual(commits, commitsSnapshot);
    assert.strictEqual(input.lastTag, "v0.2.0");
    assert.strictEqual(input.version, "0.2.1");
  });
});

describe("artifactList", () => {
  test("returns exactly 8 entries, 4 gifs then 4 pngs", () => {
    const artifacts = artifactList();
    assert.strictEqual(artifacts.length, 8);

    const gifs = artifacts.filter((a) => a.kind === "gif");
    const pngs = artifacts.filter((a) => a.kind === "png");
    assert.strictEqual(gifs.length, 4);
    assert.strictEqual(pngs.length, 4);

    // gifs come first
    assert.ok(artifacts.indexOf(gifs[0]) < artifacts.indexOf(pngs[0]));
  });

  test("src is repo-relative, dest is site-repo-relative", () => {
    for (const a of artifactList()) {
      assert.ok(a.src.startsWith("docs/screenshots/"), `src missing prefix: ${a.src}`);
      assert.ok(a.dest.startsWith("screenshots/"), `dest missing prefix: ${a.dest}`);
      assert.ok(!a.dest.startsWith("docs/"), `dest should not include docs/: ${a.dest}`);
      const filename = a.src.slice("docs/screenshots/".length);
      assert.strictEqual(a.dest, `screenshots/${filename}`);
      assert.strictEqual(typeof a.src, "string");
      assert.strictEqual(typeof a.dest, "string");
      assert.strictEqual(typeof a.kind, "string");
    }
  });

  test("contains exactly the expected filenames", () => {
    const names = artifactList().map((a) => a.src.slice("docs/screenshots/".length)).sort();
    assert.deepStrictEqual(names, [
      "ui-commit-dialog.png",
      "ui-cursor.gif",
      "ui-demo.gif",
      "ui-hero.png",
      "ui-search.gif",
      "ui-search.png",
      "ui-stage-all.gif",
      "ui-staged.png",
    ].sort());
  });

  test("no duplicate srcs", () => {
    const srcs = artifactList().map((a) => a.src);
    assert.strictEqual(new Set(srcs).size, srcs.length);
  });

  test("gifs precede pngs", () => {
    const artifacts = artifactList();
    const kindOrder = artifacts.map((a) => a.kind);
    assert.deepStrictEqual(
      kindOrder,
      ["gif", "gif", "gif", "gif", "png", "png", "png", "png"],
    );
  });
});

describe("resolveSiteDir", () => {
  test("default expands ~ to the provided HOME", () => {
    const dir = resolveSiteDir({ HOME: "/fake/home" });
    assert.ok(dir.endsWith("/Code/kb3wry.net"), `unexpected default: ${dir}`);
    assert.ok(!dir.includes("~"), `tilde not expanded: ${dir}`);
    assert.ok(dir.startsWith("/fake/home"), `unexpected default: ${dir}`);
  });

  test("KB3WRY_SITE_DIR override is honored verbatim", () => {
    const dir = resolveSiteDir({ HOME: "/fake/home", KB3WRY_SITE_DIR: "/custom/site" });
    assert.strictEqual(dir, "/custom/site");
  });

  test("KB3WRY_SITE_DIR with a leading ~ is expanded", () => {
    const dir = resolveSiteDir({ HOME: "/fake/home", KB3WRY_SITE_DIR: "~/sites/kb3wry.net" });
    assert.strictEqual(dir, "/fake/home/sites/kb3wry.net");
  });

  test("trailing slashes are stripped", () => {
    assert.strictEqual(resolveSiteDir({ HOME: "/fake/home", KB3WRY_SITE_DIR: "/custom/site///" }), "/custom/site");
    const defaultDir = resolveSiteDir({ HOME: "/fake/home" });
    assert.ok(!defaultDir.endsWith("/"), `trailing slash: ${defaultDir}`);
  });

  test("bare ~ override expands to the home directory", () => {
    assert.strictEqual(resolveSiteDir({ HOME: "/fake/home", KB3WRY_SITE_DIR: "~" }), "/fake/home");
  });

  test("non-object env falls back to a sane default", () => {
    const dir = resolveSiteDir(null);
    assert.ok(typeof dir === "string" && dir !== "");
    assert.ok(dir.endsWith("/Code/kb3wry.net"));
  });
});

describe("stripAnsi", () => {
  test("removes SGR color escape sequences", () => {
    assert.strictEqual(stripAnsi("\u001b[32mgreen\u001b[0m plain"), "green plain");
    assert.strictEqual(stripAnsi("\u001b[1;31mbold red\u001b[0m"), "bold red");
    assert.strictEqual(stripAnsi("\u001b[38;5;220morange\u001b[0m"), "orange");
  });

  test("leaves plain text and unrelated content untouched", () => {
    assert.strictEqual(stripAnsi("plain output"), "plain output");
    assert.strictEqual(stripAnsi(""), "");
    assert.strictEqual(stripAnsi(undefined), "");
    assert.strictEqual(stripAnsi(null), "");
    assert.strictEqual(stripAnsi(42), "42");
  });
});

describe("stagedVersionFromOutput", () => {
  test("extracts the staged version from the 409 failure output", () => {
    const output = "npm error 409 Conflict - PUT https://registry.npmjs.org/difflux - Cannot publish over previously staged version \"0.2.3\".\n";
    assert.strictEqual(stagedVersionFromOutput(output), "0.2.3");
  });

  test("is case-insensitive and tolerates ANSI codes", () => {
    const output = "\u001b[31mnpm error\u001b[0m 409 Conflict - PUT https://registry.npmjs.org/difflux - Cannot publish over previously staged version \"1.0.0\".\n";
    assert.strictEqual(stagedVersionFromOutput(output), "1.0.0");
    const mixed = "cannot publish over previously staged version \"0.0.1-rc.1\"";
    assert.strictEqual(stagedVersionFromOutput(mixed), "0.0.1-rc.1");
  });

  test("returns null for other publish failures", () => {
    assert.strictEqual(stagedVersionFromOutput("npm error 401 Unauthorized\n"), null);
    assert.strictEqual(stagedVersionFromOutput("npm error 409 Conflict - PUT https://registry.npmjs.org/difflux - some other reason\n"), null);
    assert.strictEqual(stagedVersionFromOutput(""), null);
    assert.strictEqual(stagedVersionFromOutput(undefined), null);
    assert.strictEqual(stagedVersionFromOutput(null), null);
  });
});
