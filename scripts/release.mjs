#!/usr/bin/env node
/**
 * Release automation — guarded local release script.
 *
 * Flow (every destructive step runs only after interactive confirmation, or
 * with --yes):
 *   1. preflight — clean tree, not on main, main an ancestor of HEAD, a
 *      latest tag exists, the package version is not already ahead of it, the
 *      new version is unused (local + remote), lint + tests green, gh and npm
 *      authenticated, vhs present, site repo found
 *   2. version bump — `npm version <type> --no-git-tag-version`
 *   3. screenshots — regenerate the 8 demo assets via docs/screenshots/run-demo.sh
 *   4. site copy — copy the 8 assets into the site repo (copy-only)
 *   5. notes draft — from `git log` since the last tag (or --notes-file)
 *   6. confirmation — print the plan and ask for go-ahead
 *   7. commit → merge --ff-only → annotated tag → push (main, tag) → gh release create → npm publish
 *      (a 409 "Cannot publish over previously staged version" — npm's malware-scan state — is verified against the registry, never re-published)
 *   8. verify — npm view difflux version must match; print the release URL
 *
 * --dry-run prints the full plan and exits 0 without touching anything.
 *
 * Exit codes: 0 = success (or aborted by the user), 1 = guard or step failed,
 * 2 = usage error.
 */

import { spawn, spawnSync, execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  parseVersion,
  bumpVersion,
  draftNotes,
  artifactList,
  resolveSiteDir,
  stagedVersionFromOutput,
} from "./lib/release-core.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXIT_OK = 0;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;
const TOTAL_STEPS = 8;
const PHASE_PREFLIGHT = 1;
const PHASE_VERSION_BUMP = 2;
const PHASE_SCREENSHOTS = 3;
const PHASE_SITE_COPY = 4;
const PHASE_NOTES_DRAFT = 5;
const PHASE_CONFIRM = 6;
const PHASE_CHAIN = 7;
const PHASE_VERIFY = 8;
const ARGV_OFFSET = 2;
const STATUS_COLUMNS_WIDTH = 3;
const VERSION_TYPES = ["patch", "minor", "major"];
const COMMIT_MESSAGE_PREFIX = "release: v";
const BRANCH_DEFAULT = "main";
const SKIP_SCREENSHOTS_FLAG = "--skip-screenshots";
const YES_FLAG = "--yes";
const NOTES_FILE_FLAG = "--notes-file";
const DRY_RUN_FLAG = "--dry-run";
const HELP_FLAG = "--help";
const STAGED_VERIFY_TIMEOUT_MS = 5 * 60 * 1000; // eslint-disable-line no-magic-numbers
const STAGED_VERIFY_INTERVAL_MS = 15 * 1000; // eslint-disable-line no-magic-numbers

const USAGE = `Usage: node scripts/release.mjs <patch|minor|major> [flags]

Guarded local release automation. Steps 1-5 are local and reversible; everything
destructive (commit, merge, tag, push, GitHub release, npm publish) runs only
after your confirmation (or with ${YES_FLAG}).

Arguments:
  <patch|minor|major>   Version bump type (required)

Flags:
  ${SKIP_SCREENSHOTS_FLAG}           Skip the vhs demo-recording step
  ${YES_FLAG}                        Skip the interactive confirmation prompt (unattended)
  ${NOTES_FILE_FLAG} <path>        Use this file as the release notes instead of the generated draft
  ${DRY_RUN_FLAG}                  Print the full plan and exit 0 without touching anything
  ${HELP_FLAG}                     Print this usage and exit 0

Exit codes: 0 = success (or aborted by the user), 1 = guard or step failed, 2 = usage error.
`;

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "UsageError";
  }
}

class ReleaseError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = "ReleaseError";
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Low-level process helpers
// ---------------------------------------------------------------------------

/** Spawn a command with inherited stdio; returns the spawnSync result. */
function runInherit(cmd, args, options = {}) {
  return spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: "inherit",
    ...options,
  });
}

/** Run a command and return stdout; throws ReleaseError on non-zero exit. */
function query(cmd, args, errorLabel) {
  try {
    return execFileSync(cmd, args, {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = (err.stderr ?? "").toString().trim();
    const detail = stderr !== "" ? `: ${stderr}` : "";
    throw new ReleaseError(`${errorLabel}${detail}`);
  }
}

/** Silent probe; returns the child's exit status (never throws). */
function probe(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) return null;
  return result.status;
}

/** Wait for the given number of milliseconds. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** True when the exact version is already served by the registry. */
function viewVersion(version) {
  try {
    const out = execFileSync("npm", ["view", `difflux@${version}`, "version"], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim() === version ? out.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Spawn `npm publish` with live-streamed, captured stdio. The process output
 * is written through to the terminal as it arrives (same as runInherit,
 * minus TTY detection so npm prints plain output) and also returned for
 * inspection. Never throws on a non-zero exit.
 */
function runPublish() {
  return new Promise((resolve, reject) => {
    const child = spawn("npm", ["publish"], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code ?? 1, output }));
  });
}

/**
 * Wait for a version that npm reported as staged (malware-scan state) to
 * become visible in the registry. Prints a verify message and returns a
 * summary of the outcome — never re-publishes, never fails the release.
 */
async function verifyStagedPublish(version) {
  const started = Date.now();
  info(`npm publish reported a staged upload — waiting for difflux@${version} to appear in the registry (up to 5 min)…`);
  while (Date.now() - started < STAGED_VERIFY_TIMEOUT_MS) {
    if (viewVersion(version) === version) {
      const elapsed = Math.round((Date.now() - started) / 1000);
      info(`verify: difflux@${version} is visible (after ~${elapsed}s) — release chain is complete, not re-published`);
      return { state: "published" };
    }
    const remaining = STAGED_VERIFY_TIMEOUT_MS - (Date.now() - started);
    if (remaining <= 0) break;
    await sleep(Math.min(STAGED_VERIFY_INTERVAL_MS, remaining));
  }
  info(`verify: difflux@${version} is still pending after 5 min — the registry is still scanning the upload, not re-published`);
  return { state: "pending" };
}

function stepHeader(n, label) {
  process.stdout.write(`[release] ${n}/${TOTAL_STEPS}  ${label}\n`);
}

function info(message) {
  process.stdout.write(`[release] ${message}\n`);
}

function warning(message) {
  process.stderr.write(`[release] warning: ${message}\n`);
}

function fail(message, details = []) {
  throw new ReleaseError(message, details);
}

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const argv2 = argv.slice(ARGV_OFFSET);
  const positional = [];
  const flags = {
    skipScreenshots: false,
    yes: false,
    dryRun: false,
    help: false,
    notesFile: null,
  };

  for (let i = 0; i < argv2.length; i++) {
    const arg = argv2[i];
    if (arg === HELP_FLAG || arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === SKIP_SCREENSHOTS_FLAG) {
      flags.skipScreenshots = true;
      continue;
    }
    if (arg === YES_FLAG) {
      flags.yes = true;
      continue;
    }
    if (arg === DRY_RUN_FLAG) {
      flags.dryRun = true;
      continue;
    }
    if (arg === NOTES_FILE_FLAG) {
      const next = argv2[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new UsageError(`${NOTES_FILE_FLAG} requires a path`);
      }
      flags.notesFile = next;
      i++;
      continue;
    }
    if (arg.startsWith(`${NOTES_FILE_FLAG}=`)) {
      const value = arg.slice(NOTES_FILE_FLAG.length + 1);
      if (value === "") {
        throw new UsageError(`${NOTES_FILE_FLAG} requires a path`);
      }
      flags.notesFile = value;
      continue;
    }
    if (arg.startsWith("--")) {
      throw new UsageError(`Unknown flag: ${arg}`);
    }
    positional.push(arg);
  }

  if (flags.help) {
    return { ...flags, type: null };
  }
  if (positional.length === 0) {
    throw new UsageError("Missing version type (expected patch|minor|major)");
  }
  if (positional.length > 1) {
    throw new UsageError(`Unexpected argument: ${positional.slice(1).join(" ")}`);
  }

  const type = positional[0];
  if (!VERSION_TYPES.includes(type)) {
    throw new UsageError(`Invalid version type "${type}" (expected patch|minor|major)`);
  }
  return { ...flags, type };
}

// ---------------------------------------------------------------------------
// Git / misc queries (read-only)
// ---------------------------------------------------------------------------

function readPackageJson() {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  } catch (err) {
    throw new ReleaseError(`Cannot read package.json: ${err.message}`);
  }
  return pkg;
}

function currentBranch() {
  return query("git", ["branch", "--show-current"], "Failed to read the current branch").trim();
}

function porcelainPaths() {
  const out = query("git", ["status", "--porcelain"], "Failed to read the working tree state");
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function changedFilesInCommitSet(commitTargets) {
  const porcelain = porcelainPaths();
  const changed = porcelain
    .map((line) => line.slice(STATUS_COLUMNS_WIDTH).trim())
    .filter((file) => file !== "");
  return changed.filter((file) => commitTargets.includes(file));
}

function latestTag() {
  let out;
  try {
    out = execFileSync("git", ["describe", "--tags", "--abbrev=0"], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  const tag = out.trim();
  return tag === "" ? null : tag;
}

function localTags(version) {
  try {
    return query("git", ["tag", "--list", version], "Failed to list local tags")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    return null;
  }
}

function remoteTags(version) {
  let out;
  try {
    out = execFileSync("git", ["ls-remote", "--tags", "origin", `refs/tags/${version}`], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function commitsSince(tag) {
  let raw;
  try {
    raw = execFileSync("git", ["log", `${tag}..HEAD`, "--pretty=format:%s"], {
      cwd: REPO_ROOT,
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = (err.stderr ?? "").toString().trim();
    throw new ReleaseError(`Failed to enumerate commits since ${tag}${stderr !== "" ? `: ${stderr}` : ""}`);
  }
  return raw
    .split("\n")
    .map((line) => line.replace(/\r$/, "").trim())
    .filter((line) => line !== "");
}

/** Semver-ish comparison of two plain "x.y.z" version strings. */
function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return null;
  const keys = ["major", "minor", "patch"];
  for (const key of keys) {
    if (left[key] < right[key]) return -1;
    if (left[key] > right[key]) return 1;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Prompting
// ---------------------------------------------------------------------------

function promptConfirmation() {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question("[release] Proceed? [y/N] ", (answer) => {
      rl.close();
      resolve(/^(y|yes)$/i.test(answer.trim()));
    });
  });
}

function fetchRemoteTags() {
  try {
    execFileSync("git", ["fetch", "--tags", "origin"], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = (err.stderr ?? "").toString().trim();
    const reason = stderr !== "" ? stderr : err.message;
    warning(`git fetch --tags origin failed — using local tags: ${reason}`);
  }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

function preflight(ctx) {
  stepHeader(PHASE_PREFLIGHT, "preflight");

  // (a) clean working tree
  const paths = porcelainPaths();
  if (paths.length > 0) {
    fail("Working tree is not clean — commit, stash or discard local changes first", paths);
  }
  info("working tree: clean");

  // (b) not on main, and main is an ancestor of HEAD
  if (ctx.branch === BRANCH_DEFAULT) {
    fail(`Releases must be cut from a branch, not ${BRANCH_DEFAULT} — switch to the release branch first`);
  }
  const ancestor = probe("git", ["merge-base", "--is-ancestor", BRANCH_DEFAULT, "HEAD"]);
  if (ancestor === 1) {
    fail(`${BRANCH_DEFAULT} is not an ancestor of HEAD — merge ${BRANCH_DEFAULT} into the release branch first`);
  }
  if (ancestor === null || ancestor !== 0) {
    fail(`Failed to check whether ${BRANCH_DEFAULT} is an ancestor of HEAD`);
  }
  info(`branch: ${ctx.branch} (${BRANCH_DEFAULT} is an ancestor)`);

  // (c) latest tag exists
  if (ctx.lastTag === null) {
    fail("No tags found — cannot determine the release base; create a tag first");
  }
  info(`latest tag: ${ctx.lastTag}`);

  // (d) package.json is not already ahead of the latest tag
  const ahead = compareVersions(ctx.currentVersion, ctx.lastTag);
  if (ahead === null) {
    fail(`Latest tag "${ctx.lastTag}" is not a plain version (expected e.g. 0.2.1)`);
  }
  if (ahead > 0) {
    fail("package.json is ahead of the latest tag; a previous run may have committed — review the state before re-running");
  }
  info(`package.json version: ${ctx.currentVersion} (at or behind ${ctx.lastTag})`);

  // (e) the new version must not already exist locally or remotely
  const local = localTags(ctx.newVersion);
  if (local === null) {
    fail(`Failed to list local tags (refs/tags/${ctx.newVersion})`);
  }
  if (local.length > 0) {
    fail(`Tag ${ctx.newVersion} already exists locally — remove it or pick a different bump type`);
  }
  const remote = remoteTags(ctx.newVersion);
  if (remote === null) {
    fail(`Failed to check remote tags on origin (refs/tags/${ctx.newVersion})`);
  }
  if (remote.length > 0) {
    fail(`Tag ${ctx.newVersion} already exists on origin — pick a different bump type`);
  }
  info(`new version: ${ctx.newVersion} (not on local or remote tags)`);

  // (f) lint + tests green
  info("running npm run lint");
  const lint = runInherit("npm", ["run", "lint"]);
  if (lint.status !== 0) {
    fail("Lint failed — fix lint errors before releasing");
  }
  info("running npm test");
  const tests = runInherit("npm", ["test"]);
  if (tests.status !== 0) {
    fail("Tests failed — fix the failing tests before releasing");
  }
  info("lint + tests: green");

  // (g) gh and npm authenticated
  info("checking gh and npm auth");
  const ghAuth = runInherit("gh", ["auth", "status"]);
  if (ghAuth.status !== 0) {
    fail("gh auth failed — run `gh auth login` before releasing");
  }
  const npmWhoami = runInherit("npm", ["whoami"]);
  if (npmWhoami.status !== 0) {
    fail("npm auth failed — run `npm login` before releasing");
  }
  info("gh + npm auth: ok");

  // (h) vhs present (unless --skip-screenshots)
  if (!ctx.skipScreenshots) {
    const vhs = probe("sh", ["-c", "command -v vhs"]);
    if (vhs !== 0) {
      fail("vhs is required to regenerate the demo assets — install vhs or pass --skip-screenshots");
    }
    info("vhs: present");
  } else {
    info("vhs: skipped (--skip-screenshots)");
  }

  // (i) site repo exists
  if (!existsSync(ctx.siteDir) || !statSync(ctx.siteDir).isDirectory()) {
    fail(`Site repo not found: ${ctx.siteDir} — set KB3WRY_SITE_DIR to the site repo root`);
  }
  info(`site dir: ${ctx.siteDir}`);
}

function bumpVersionStep(ctx) {
  stepHeader(PHASE_VERSION_BUMP, "version bump");
  const result = runInherit("npm", ["version", ctx.type, "--no-git-tag-version"]);
  if (result.status !== 0) {
    fail(`npm version ${ctx.type} failed — the bump did not complete`);
  }
  const pkg = readPackageJson();
  if (pkg.version !== ctx.newVersion) {
    fail(`package.json was not bumped to ${ctx.newVersion} (got "${pkg.version ?? "unknown"}") — aborting before the destructive chain`);
  }
  info(`bumped: ${ctx.currentVersion} → ${ctx.newVersion}`);
}

function screenshotsStep(ctx) {
  stepHeader(PHASE_SCREENSHOTS, "screenshots");
  if (ctx.skipScreenshots) {
    info("skipping (--skip-screenshots) — demo assets are not regenerated");
    return;
  }
  const result = runInherit("bash", ["docs/screenshots/run-demo.sh"]);
  if (result.status !== 0) {
    fail("docs/screenshots/run-demo.sh failed — assets may be partially regenerated; inspect docs/screenshots before re-running");
  }
  const missing = artifactList()
    .map((artifact) => artifact.src)
    .filter((src) => !existsSync(path.join(REPO_ROOT, src)));
  if (missing.length > 0) {
    fail("Missing demo assets after regeneration", missing);
  }
  info(`regenerated ${artifactList().length} demo assets`);
}

function siteCopyStep(ctx) {
  stepHeader(PHASE_SITE_COPY, "site copy");
  const destDir = path.join(ctx.siteDir, "difflux");
  if (!existsSync(destDir) || !statSync(destDir).isDirectory()) {
    fail(`Site layout unexpected: ${destDir} does not exist — expected the site repo to contain a difflux/ directory (KB3WRY_SITE_DIR override available)`);
  }
  for (const artifact of artifactList()) {
    const from = path.join(REPO_ROOT, artifact.src);
    const to = path.join(destDir, artifact.dest);
    const parent = path.dirname(to);
    if (!existsSync(parent)) {
      fail(`Site layout unexpected: ${parent} does not exist — expected the site repo to contain a difflux/screenshots/ directory`);
    }
    try {
      copyFileSync(from, to);
    } catch (err) {
      fail(`Failed to copy ${artifact.src} → ${to}: ${err.message}`);
    }
    if (!existsSync(to)) {
      fail(`Copied asset ${artifact.dest} is missing after the copy — site layout may be unexpected`);
    }
  }
  info(`copied ${artifactList().length} assets → ${path.join(destDir, "screenshots")}`);
}

function notesDraft(ctx) {
  if (ctx.notesFile !== null) {
    if (!existsSync(ctx.notesFile)) {
      fail(`Release notes file not found: ${ctx.notesFile}`);
    }
    if (!statSync(ctx.notesFile).isFile()) {
      fail(`Release notes file is not a file: ${ctx.notesFile}`);
    }
    const content = readFileSync(ctx.notesFile, "utf8");
    if (content.trim() === "") {
      fail(`Release notes file is empty: ${ctx.notesFile}`);
    }
    return { notesFile: ctx.notesFile, body: content, draftFilePath: null };
  }

  const commits = ctx.lastTag === null ? [] : commitsSince(ctx.lastTag);
  const body = draftNotes({ version: ctx.newVersion, commits, lastTag: ctx.lastTag });
  const draftFilePath = path.join(os.tmpdir(), `release-notes-${ctx.newVersion}.md`);
  info(`draft notes via git log since ${ctx.lastTag} — ${commits.length} commit(s)`);
  return { notesFile: draftFilePath, body, draftFilePath };
}

function writeNotesTempFile(ctx, notes) {
  // The generated draft lands in the OS tmp dir as release-notes-<version>.md so
  // it can be passed to gh release create. --notes-file is used as-is (no write).
  if (notes.draftFilePath === null) return;
  if (ctx.dryRun) return;
  writeFileSync(notes.draftFilePath, notes.body, { encoding: "utf8" });
  info(`draft written to ${notes.draftFilePath}`);
}

function confirmAndMaybeAbort(ctx, notes) {
  stepHeader(PHASE_CONFIRM, "summary + confirm");
  printConfirmationBlock(ctx, notes);

  if (ctx.yes) {
    info("proceeding (--yes)");
    return "proceed";
  }
  if (!process.stdin.isTTY) {
    fail("stdin is not a TTY — rerun with --yes");
  }
  return promptConfirmation().then((confirmed) => {
    if (!confirmed) {
      process.stdout.write("[release] aborted — no commit, merge, tag, push, release or publish ran (local changes from steps 1–5 remain)\n");
      return "aborted";
    }
    return "proceed";
  });
}

function printConfirmationBlock(ctx, notes) {
  const commitTargets = ["package.json", "package-lock.json", ...ctx.artifactSources];
  const changed = changedFilesInCommitSet(commitTargets);
  const changedLines = changed.length > 0 ? changed.join(", ") : "(none — nothing to commit)";
  info(`new version: ${ctx.newVersion} (bumped from ${ctx.currentVersion})`);
  info(`files to commit: ${changedLines}`);
  info(`branch: ${ctx.branch} → fast-forward merge into ${BRANCH_DEFAULT}`);
  info(`tag: ${ctx.newVersion} (annotated)  push: origin ${BRANCH_DEFAULT}, then refs/tags/${ctx.newVersion}`);
  info(`release: gh release create ${ctx.newVersion} --title ${ctx.newVersion} --notes-file ${notes.notesFile} --verify-tag --latest`);
  info("publish: npm publish");
  if (notes.draftFilePath !== null) {
    info(`notes: draft written to ${notes.draftFilePath}`);
  } else {
    info(`notes: ${notes.notesFile}`);
  }
}

async function destructiveChain(ctx, notes) {
  stepHeader(PHASE_CHAIN, "destructive chain");

  const add = runInherit("git", ["add", "package.json", "package-lock.json", "docs/screenshots"]);
  if (add.status !== 0) {
    fail("git add failed — nothing was committed");
  }
  const commit = runInherit("git", ["commit", "-m", `${COMMIT_MESSAGE_PREFIX}${ctx.newVersion}`]);
  if (commit.status !== 0) {
    fail("git commit failed — nothing was committed — review the staged changes and re-run");
  }
  info(`committed: ${COMMIT_MESSAGE_PREFIX}${ctx.newVersion}`);

  const checkout = runInherit("git", ["checkout", BRANCH_DEFAULT]);
  if (checkout.status !== 0) {
    fail(`git checkout ${BRANCH_DEFAULT} failed — the release branch is committed but ${BRANCH_DEFAULT} was not checked out; fix the state and re-run`);
  }
  const merge = runInherit("git", ["merge", "--ff-only", ctx.branch]);
  if (merge.status !== 0) {
    fail(`merge into ${BRANCH_DEFAULT} is not a fast-forward — do not force it; resolve the divergence manually`);
  }
  info(`fast-forwarded ${BRANCH_DEFAULT} → ${ctx.branch}`);

  const tag = runInherit("git", ["tag", "-a", ctx.newVersion, "-m", `${COMMIT_MESSAGE_PREFIX}${ctx.newVersion}`]);
  if (tag.status !== 0) {
    fail("git tag failed — the merge happened but the tag could not be created");
  }
  info(`tagged ${ctx.newVersion} on ${BRANCH_DEFAULT}`);

  // Push main first, then the tag explicitly. --follow-tags silently skips
  // lightweight tags, so the tag is pushed by ref name either way. Nothing is
  // force-pushed: if a ref is rejected, the message tells you exactly which one
  // and what remains — never re-run the script (it would bump the version).
  const pushMain = runInherit("git", ["push", "origin", `refs/heads/${BRANCH_DEFAULT}`]);
  if (pushMain.status !== 0) {
    fail(`git push origin refs/heads/${BRANCH_DEFAULT} failed — the commit is on ${BRANCH_DEFAULT} and the tag is local. Fix the main push and finish the remaining steps manually (tag push, gh release create, npm publish). Do NOT re-run the script — it would bump the version and trip the preflight guards.`);
  }
  info(`pushed ${BRANCH_DEFAULT} to origin`);

  const pushTag = runInherit("git", ["push", "origin", `refs/tags/${ctx.newVersion}`]);
  if (pushTag.status !== 0) {
    fail(`git push origin refs/tags/${ctx.newVersion} failed — ${BRANCH_DEFAULT} was pushed but the tag is not on the remote. Fix the tag push manually (git push origin refs/tags/${ctx.newVersion}) and finish the remaining steps (gh release create, npm publish). If the remote already has a tag at a different commit, resolve it deliberately — never force-push. Do NOT re-run the script (it would bump the version).`);
  }
  info(`pushed ${ctx.newVersion} to origin`);

  const release = runInherit("gh", ["release", "create", ctx.newVersion, "--title", ctx.newVersion, "--notes-file", notes.notesFile, "--verify-tag", "--latest"]);
  if (release.status !== 0) {
    fail(`gh release create ${ctx.newVersion} failed — the commit, merge, tag and push already happened; verify the tag exists on the remote and create the release manually`);
  }
  info(`release ${ctx.newVersion} created`);

  const publish = await runPublish();
  if (publish.status === 0) {
    info("npm publish complete");
    return { state: "published" };
  }
  const stagedVersion = stagedVersionFromOutput(publish.output);
  if (stagedVersion !== null && stagedVersion === ctx.newVersion) {
    // npm holds a newly uploaded version in a temporary staged state while it
    // malware-scans it; the 409 is not a failure. Verify the version lands and
    // continue the release instead of failing — never re-publish over the scan.
    return await verifyStagedPublish(stagedVersion);
  }
  fail("npm publish failed — the commit, merge, tag, push and release already happened; review the publish state before re-running");
}

function verifyAndSummarize(ctx, publishState) {
  stepHeader(PHASE_VERIFY, "verify");

  let commitHash = "(unknown)";
  try {
    commitHash = query("git", ["rev-parse", "--short", "HEAD"], "git rev-parse failed").trim();
  } catch {
    // Non-fatal — the commit already happened; report it as unknown.
  }

  let published = null;
  try {
    published = query("npm", ["view", "difflux", "version"], "npm view failed").trim();
  } catch (err) {
    warning(`npm view difflux version failed: ${err.message}`);
  }

  let releaseUrl = null;
  try {
    const json = query("gh", ["release", "view", ctx.newVersion, "--json", "tagName,url"], "gh release view failed");
    const parsed = JSON.parse(json);
    releaseUrl = parsed.url ?? parsed.html_url ?? null;
  } catch {
    warning(`gh release view ${ctx.newVersion} failed — release URL unavailable`);
  }

  info(`commit: ${commitHash}  (${COMMIT_MESSAGE_PREFIX}${ctx.newVersion})`);
  info(`tag:    ${ctx.newVersion}`);
  if (releaseUrl !== null) {
    info(`release: ${releaseUrl}`);
  } else {
    info("release: (unavailable — gh release view failed)");
  }
  info(`site:   copied ${artifactList().length} assets → ${path.join(ctx.siteDir, "difflux", "screenshots")}`);

  if (publishState?.state === "pending") {
    info(`npm:    (pending scan — difflux@${ctx.newVersion} not yet visible on the registry)`);
    warning(`verify incomplete — the release chain is complete, but npm is still scanning the upload. Do NOT re-run this script; check \`npm view difflux@${ctx.newVersion}\` and \`npm stage list difflux\` once it publishes.`);
    return;
  }

  info(`npm:    ${published ?? "(unknown)"}${published === ctx.newVersion ? " (matches)" : ""}`);

  if (published !== null && published !== ctx.newVersion) {
    process.stderr.write(`[release] error: publish likely went wrong — npm view reports "${published}", expected "${ctx.newVersion}". The release already happened (commit, merge, tag, push, GitHub release) — do NOT silently swallow this; inspect the release and npm before retrying.\n`);
    process.exitCode = EXIT_FAILURE;
    return;
  }
  if (published === null) {
    warning("could not verify the published version — npm view failed");
  }
}

// ---------------------------------------------------------------------------
// Dry-run plan
// ---------------------------------------------------------------------------

function printDryRunPlan(ctx) {
  process.stdout.write("[release] DRY RUN — nothing will be touched\n\n");
  info(`plan: ${ctx.currentVersion} → ${ctx.newVersion} (${ctx.type})`);
  info(`branch: ${ctx.branch || "(unknown)"} — would commit, fast-forward merge into ${BRANCH_DEFAULT}, tag, push, release and publish`);

  stepHeader(PHASE_PREFLIGHT, "preflight (would check)");
  try {
    const paths = porcelainPaths();
    if (paths.length > 0) {
      info(`working tree: NOT CLEAN — would exit 1 (${paths.length} path(s))`);
      for (const p of paths) info(`  ${p}`);
    } else {
      info("working tree: clean");
    }
  } catch (err) {
    info(`working tree: could not check — ${err.message}`);
  }
  if (ctx.branch === BRANCH_DEFAULT) {
    info(`branch: on ${BRANCH_DEFAULT} — would exit 1 (must release from a branch)`);
  } else {
    const ancestor = probe("git", ["merge-base", "--is-ancestor", BRANCH_DEFAULT, "HEAD"]);
    if (ancestor === 1) {
      info(`branch: ${ctx.branch} — ${BRANCH_DEFAULT} is NOT an ancestor — would exit 1`);
    } else if (ancestor === 0) {
      info(`branch: ${ctx.branch} (${BRANCH_DEFAULT} is an ancestor)`);
    } else {
      info(`branch: ${ctx.branch} — could not check ${BRANCH_DEFAULT} ancestry`);
    }
  }
  if (ctx.lastTag === null) {
    info("latest tag: none — would exit 1");
  } else {
    const ahead = compareVersions(ctx.currentVersion, ctx.lastTag);
    if (ahead === null) {
      info(`latest tag: ${ctx.lastTag} — not a plain version — would exit 1`);
    } else if (ahead > 0) {
      info(`latest tag: ${ctx.lastTag} — package.json is AHEAD of it — would exit 1`);
    } else {
      info(`latest tag: ${ctx.lastTag}`);
    }
  }
  const local = localTags(ctx.newVersion);
  if (local === null) {
    info(`new version ${ctx.newVersion}: could not list local tags`);
  } else if (local.length > 0) {
    info(`new version ${ctx.newVersion}: already exists locally — would exit 1`);
  } else {
    info(`new version ${ctx.newVersion}: not on local tags — ok (remote not checked)`);
  }
  info("lint + tests: not run in dry-run");
  info("gh/npm auth: not run in dry-run");
  if (ctx.skipScreenshots) {
    info("vhs: skipped (--skip-screenshots)");
  } else {
    info("vhs: not checked in dry-run");
  }
  if (existsSync(ctx.siteDir) && statSync(ctx.siteDir).isDirectory()) {
    info(`site dir: ${ctx.siteDir} — ok`);
  } else {
    info(`site dir: ${ctx.siteDir} — missing — would exit 1`);
  }

  stepHeader(PHASE_VERSION_BUMP, "version bump (would run)");
  info(`npm version ${ctx.type} --no-git-tag-version — ${ctx.currentVersion} → ${ctx.newVersion}`);

  stepHeader(PHASE_SCREENSHOTS, "screenshots (would run)");
  if (ctx.skipScreenshots) {
    info("skipped (--skip-screenshots) — 8 assets would NOT be regenerated");
  } else {
    info("bash docs/screenshots/run-demo.sh — would regenerate the 8 assets:");
    for (const artifact of artifactList()) {
      info(`  ${artifact.src} → ${artifact.dest}`);
    }
  }

  stepHeader(PHASE_SITE_COPY, "site copy (would run)");
  info(`cp 8 assets → ${path.join(ctx.siteDir, "difflux", "screenshots")}`);

  stepHeader(PHASE_NOTES_DRAFT, "notes draft (would build)");
  let notes = null;
  let notesError = null;
  try {
    notes = notesDraft(ctx);
  } catch (err) {
    if (err instanceof ReleaseError) {
      notesError = err.message;
    } else {
      throw err;
    }
  }
  if (notesError !== null) {
    info(`would fail: ${notesError}`);
  } else if (ctx.notesFile !== null) {
    info(`using release notes from ${ctx.notesFile}`);
    process.stdout.write(`${notes.body}\n`);
  } else {
    process.stdout.write(`${notes.body}\n`);
  }

  stepHeader(PHASE_CONFIRM, "summary + confirmation (would print)");
  info(`new version: ${ctx.newVersion}`);
  const artifactNames = artifactList().map((artifact) => artifact.src);
  info(`files to commit: package.json, package-lock.json, the regenerated demo assets (only those that change — ${artifactNames.length} artifacts: ${artifactNames.map((src) => path.basename(src)).join(", ")})`);
  info(`branch: ${ctx.branch || "(unknown)"} → fast-forward merge into ${BRANCH_DEFAULT}`);
  info(`tag: ${ctx.newVersion} (annotated)`);
  info(`push: origin ${BRANCH_DEFAULT}, then refs/tags/${ctx.newVersion}`);
  info(`release: gh release create ${ctx.newVersion} --title ${ctx.newVersion} --notes-file <notes> --verify-tag --latest`);
  info("publish: npm publish");
  info("confirmation prompt: skipped in dry-run");

  stepHeader(PHASE_CHAIN, "destructive chain (would run — never in dry-run)");
  info("git add package.json package-lock.json docs/screenshots");
  info(`git commit -m "${COMMIT_MESSAGE_PREFIX}${ctx.newVersion}"`);
  info(`git checkout ${BRANCH_DEFAULT} && git merge --ff-only ${ctx.branch || "<release-branch>"}`);
  info(`git tag -a ${ctx.newVersion} -m "${COMMIT_MESSAGE_PREFIX}${ctx.newVersion}"`);
  info(`git push origin refs/heads/${BRANCH_DEFAULT}`);
  info(`git push origin refs/tags/${ctx.newVersion}`);
  info(`gh release create ${ctx.newVersion} --title ${ctx.newVersion} --notes-file <notes> --verify-tag --latest`);
  info("npm publish");

  stepHeader(PHASE_VERIFY, "verify (would run — never in dry-run)");
  info("npm view difflux version — must equal the new version");
  info(`gh release view ${ctx.newVersion} --json tagName,url — prints the release URL`);

  process.stdout.write("\n[release] DRY RUN complete — nothing was checked out, copied, committed, tagged, pushed, released or published\n");
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function main() {
  const parsed = parseArgs(process.argv);
  if (parsed.help) {
    process.stdout.write(USAGE);
    return;
  }

  fetchRemoteTags();

  const packageJson = readPackageJson();
  const currentVersion = packageJson.version;
  if (typeof currentVersion !== "string" || parseVersion(currentVersion) === null) {
    fail(`package.json has no valid version ("${String(currentVersion)}") — cannot compute the bump`);
  }
  const newVersion = bumpVersion(currentVersion, parsed.type);
  const branch = currentBranch();
  const lastTag = latestTag();
  const siteDir = resolveSiteDir();

  const ctx = {
    type: parsed.type,
    currentVersion,
    newVersion,
    branch,
    lastTag,
    siteDir,
    skipScreenshots: parsed.skipScreenshots,
    yes: parsed.yes,
    dryRun: parsed.dryRun,
    notesFile: parsed.notesFile === null ? null : path.resolve(process.cwd(), parsed.notesFile),
    artifactSources: artifactList().map((artifact) => artifact.src),
  };

  if (parsed.dryRun) {
    printDryRunPlan(ctx);
    return;
  }

  preflight(ctx);

  bumpVersionStep(ctx);
  screenshotsStep(ctx);
  siteCopyStep(ctx);

  stepHeader(PHASE_NOTES_DRAFT, "notes draft");
  if (ctx.notesFile !== null) {
    info(`using release notes from ${ctx.notesFile}`);
  }
  const notes = notesDraft(ctx);
  writeNotesTempFile(ctx, notes);

  const outcome = await confirmAndMaybeAbort(ctx, notes);
  if (outcome === "aborted") {
    process.exitCode = EXIT_OK;
    return;
  }

  const publishState = await destructiveChain(ctx, notes);
  verifyAndSummarize(ctx, publishState);
}

function printError(err) {
  if (err instanceof UsageError) {
    process.stderr.write(`${USAGE}\n`);
    process.stderr.write(`[release] error: ${err.message}\n`);
    process.exitCode = EXIT_USAGE;
    return;
  }
  if (err instanceof ReleaseError) {
    process.stderr.write(`[release] error: ${err.message}\n`);
    for (const detail of err.details) {
      process.stderr.write(`[release]   ${detail}\n`);
    }
    process.exitCode = EXIT_FAILURE;
    return;
  }
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`[release] error: ${message}\n`);
  process.exitCode = EXIT_FAILURE;
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => printError(err));
}
