/**
 * Release automation — pure helper module.
 *
 * Everything in this module is a pure function of its arguments: no git, no
 * npm, no network, no filesystem access, no process.exit, no console output.
 * The orchestrator (scripts/release.mjs, sibling task) owns all side effects
 * and consumes these helpers.
 */

import path from "node:path";
import { homedir } from "node:os";

/**
 * Parse a strict "<major>.<minor>.<patch>" version string.
 * No "v" prefix, no leading zeros, no extra fields. Never throws — returns
 * null for any input that is not exactly that shape.
 * @param {string} str - Candidate version string.
 * @returns {{major: number, minor: number, patch: number} | null}
 */
export function parseVersion(str) {
  if (typeof str !== "string") return null;
  if (!/^\d+\.\d+\.\d+$/.test(str)) return null;
  const [major, minor, patch] = str.split(".");
  // No leading zeros (except a bare "0") — "01" is not a valid component.
  if (major !== "0" && major.startsWith("0")) return null;
  if (minor !== "0" && minor.startsWith("0")) return null;
  if (patch !== "0" && patch.startsWith("0")) return null;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
  };
}

/**
 * True iff parseVersion accepts the string.
 * @param {string} str - Candidate version string.
 * @returns {boolean}
 */
export function isValidVersion(str) {
  return parseVersion(str) !== null;
}

/**
 * Bump a valid version string by a semver-style bump type.
 * patch: increment patch; minor: increment minor, reset patch; major:
 * increment major, reset minor and patch. The current version must be a
 * valid "<major>.<minor>.<patch>" string.
 * @param {string} current - Current version string.
 * @param {"patch"|"minor"|"major"} type - Bump type.
 * @returns {string} The new version string.
 * @throws {TypeError} On non-string inputs or invalid current/type.
 */
export function bumpVersion(current, type) {
  if (typeof current !== "string") {
    throw new TypeError(`bumpVersion: current must be a string, got ${typeof current}`);
  }
  if (typeof type !== "string") {
    throw new TypeError(`bumpVersion: type must be a string, got ${typeof type}`);
  }
  const parsed = parseVersion(current);
  if (parsed === null) {
    throw new TypeError(`bumpVersion: invalid current version "${current}"`);
  }
  if (type !== "patch" && type !== "minor" && type !== "major") {
    throw new TypeError(`bumpVersion: unsupported bump type "${type}" (expected "patch", "minor" or "major")`);
  }
  let { major, minor, patch } = parsed;
  if (type === "patch") {
    patch += 1;
  } else if (type === "minor") {
    minor += 1;
    patch = 0;
  } else {
    major += 1;
    minor = 0;
    patch = 0;
  }
  return `${major}.${minor}.${patch}`;
}

/**
 * Draft a markdown changelog for a release.
 * Output: a "# Difflux v<version>" heading, an optional "Auto-generated
 * from git log since <lastTag>" line, a "## Changes" section and one
 * "- <subject>" bullet per commit (or a dim "no commits" note when the
 * commit list is empty). Never mutates the input.
 * @param {{version: string, commits?: string[], lastTag?: string|null}} options
 *   version: valid release version string (required — throws on invalid).
 *   commits: commit subject strings; may be empty.
 *   lastTag: optional tag the notes are generated since.
 * @returns {string} Markdown release notes.
 * @throws {TypeError} On invalid version or non-string lastTag.
 */
export function draftNotes({ version, commits = [], lastTag }) {
  if (typeof version !== "string") {
    throw new TypeError(`draftNotes: version must be a string, got ${typeof version}`);
  }
  if (parseVersion(version) === null) {
    throw new TypeError(`draftNotes: invalid version "${version}"`);
  }
  if (!Array.isArray(commits)) {
    throw new TypeError(`draftNotes: commits must be an array, got ${typeof commits}`);
  }
  for (const subject of commits) {
    if (typeof subject !== "string") {
      throw new TypeError(`draftNotes: each commit subject must be a string, got ${typeof subject}`);
    }
  }
  if (lastTag !== undefined && lastTag !== null && typeof lastTag !== "string") {
    throw new TypeError(`draftNotes: lastTag must be a string, got ${typeof lastTag}`);
  }

  const lines = [`# Difflux v${version}`];
  if (typeof lastTag === "string" && lastTag !== "") {
    lines.push("", `_Auto-generated from git log since ${lastTag}._`);
  }
  lines.push("", "## Changes", "");
  if (commits.length === 0) {
    lines.push("_No commits since the last tag._");
  } else {
    for (const subject of commits) {
      lines.push(`- ${subject}`);
    }
  }
  return lines.join("\n");
}

const GIF_NAMES = ["ui-demo.gif", "ui-search.gif", "ui-cursor.gif", "ui-stage-all.gif"];
const PNG_NAMES = ["ui-hero.png", "ui-search.png", "ui-staged.png", "ui-commit-dialog.png"];

/**
 * Ordered artifact list for the release: 4 gifs then 4 pngs, each as
 * { src, dest, kind }. src is repo-relative, dest is site-repo-relative.
 * Pure — the files' existence is never checked here (the orchestrator
 * verifies them).
 * @returns {Array<{src: string, dest: string, kind: "gif"|"png"}>}
 */
export function artifactList() {
  const gifs = GIF_NAMES.map((name) => ({
    src: `docs/screenshots/${name}`,
    dest: `screenshots/${name}`,
    kind: "gif",
  }));
  const pngs = PNG_NAMES.map((name) => ({
    src: `docs/screenshots/${name}`,
    dest: `screenshots/${name}`,
    kind: "png",
  }));
  return [...gifs, ...pngs];
}

/**
 * Resolve the kb3wry.net site repo root from the environment.
 * Defaults to ~/Code/kb3wry.net; KB3WRY_SITE_DIR overrides verbatim. A
 * leading "~" is expanded to the home directory (env.HOME, falling back to
 * os.homedir()). Trailing slashes are stripped.
 * @param {object} [env=process.env] - Environment object to read.
 * @returns {string} Absolute path to the site repo root.
 */
export function resolveSiteDir(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  const home = (typeof source.HOME === "string" && source.HOME !== "" ? source.HOME : null) ?? homedir();

  const raw = typeof source.KB3WRY_SITE_DIR === "string" && source.KB3WRY_SITE_DIR !== ""
    ? source.KB3WRY_SITE_DIR
    : path.join(home, "Code", "kb3wry.net");

  // "~/" is two characters — slice off the tilde and slash before joining.
  const TILDE_PREFIX = "~/";
  const expanded = raw === "~"
    ? home
    : raw.startsWith(TILDE_PREFIX) ? path.join(home, raw.slice(TILDE_PREFIX.length)) : raw;

  const stripped = expanded.replace(/[/\\]+$/, "");
  // Never reduce a path to empty (e.g. a bare "/" override).
  return stripped === "" ? expanded : stripped;
}

/**
 * Strip ANSI SGR escape sequences (e.g. color codes) from captured output.
 * Never throws — non-string input is treated as empty.
 * @param {string} [text] - Captured output.
 * @returns {string} Plain text with ANSI escapes removed.
 */
export function stripAnsi(text) {
  return String(text ?? "").replace(/\u001b\[[0-9;]*m/g, "");
}

/**
 * Extract the staged version from an npm publish failure, if this is the
 * known "Cannot publish over previously staged version" race (npm holds a
 * newly uploaded version in a temporary staged state while it malware-scans
 * it). The returned version is exactly what npm reported — it may or may not
 * match the version being published (the caller decides).
 * @param {string} [output] - Captured npm publish output (stdout + stderr).
 * @returns {string|null} The staged version, or null when the failure is a
 *   different error (or the output carries no parseable staged version).
 */
export function stagedVersionFromOutput(output) {
  const clean = stripAnsi(output);
  const match = clean.match(/Cannot publish over previously staged version\s*"([^"]+)"/i);
  return match ? match[1] : null;
}
