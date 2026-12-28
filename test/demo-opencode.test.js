import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Fake CLI under test (docs/screenshots/demo-opencode.mjs). */
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs", "screenshots", "demo-opencode.mjs");

/** Timeout for a single fake invocation — plenty for a pre-built Node spawn. */
const SPAWN_TIMEOUT_MS = 10000;

// The canned ids / values the fake serves — mirrored from the implementation so
// the tests double as an executable contract for the vhs demo recordings.
const DEMO_SESSION_ID = "ses_demo";
const CHILD_IDS = ["sub_1", "sub_2"];
const PERMISSION_REQUEST_ID = "per_demo";
const FORM_ID = "frm_demo";
const CONTEXT_WINDOW_MEASURED = 92000;
const CONTEXT_WINDOW_LIMIT = 200000;

/** Shared temp cwd the fake is spawned in (realpath compared client-side). */
let tempDir;
let tempReal;

/** Baseline env with DIFFLUX_DEMO_MOCK_STATE stripped — every test re-adds it explicitly. */
const BASE_ENV = (() => {
  const env = { ...process.env };
  delete env.DIFFLUX_DEMO_MOCK_STATE;
  return env;
})();

/** Build the child env for a test: the baseline, plus the mock state when given. */
function envFor(state) {
  if (state === undefined) return BASE_ENV;
  return { ...BASE_ENV, DIFFLUX_DEMO_MOCK_STATE: state };
}

/**
 * Shell out to the fake CLI. Never rejects: resolves with the exit code and
 * stdout so every test fails on a fact, not on a spawn crash.
 * @param {string[]} args - argv passed after the script path.
 * @param {{cwd?: string, env?: object}} [opts] - Spawn options.
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
function runFake(args, { cwd, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, ...args],
      { cwd, env, timeout: SPAWN_TIMEOUT_MS },
      (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof err.code === "number" ? err.code : 1;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

/** GET a path, parse the JSON payload, and assert exit 0. */
async function getJson(route, env) {
  const { code, stdout } = await runFake(["api", "get", route], { cwd: tempDir, env });
  assert.equal(code, 0, "fake exits 0 on the GET route");
  return JSON.parse(stdout);
}

before(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), "difflux-demo-opencode-"));
  tempReal = realpathSync(tempDir);
});

after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("demo-opencode — default (active) state", () => {
  test("active set returns all three canned sessions", async () => {
    const parsed = await getJson("/api/session/active", envFor(undefined));
    assert.deepEqual(Object.keys(parsed.data).sort(), [DEMO_SESSION_ID, ...CHILD_IDS].sort());
    for (const id of [DEMO_SESSION_ID, ...CHILD_IDS]) {
      assert.equal(parsed.data[id].type, "running");
    }
  });

  test("session record carries the realpath directory and a fresh updated timestamp", async () => {
    const parsed = await getJson(`/api/session/${DEMO_SESSION_ID}`, envFor(undefined));
    assert.equal(parsed.data.id, DEMO_SESSION_ID);
    assert.equal(parsed.data.location.directory, tempReal);
    assert.ok(Number.isFinite(parsed.data.time.updated));
    assert.ok(parsed.data.time.updated > 0);
  });

  test("session list returns the three canned sessions, all pointing at the realpath", async () => {
    const parsed = await getJson("/api/session", envFor(undefined));
    assert.deepEqual(parsed.data.map((r) => r.id), [DEMO_SESSION_ID, ...CHILD_IDS]);
    for (const record of parsed.data) {
      assert.equal(record.location.directory, tempReal);
    }
  });

  test("context usage returns the canned window (46%)", async () => {
    const parsed = await getJson(`/api/experimental/session/${DEMO_SESSION_ID}/context/usage`, envFor(undefined));
    assert.equal(parsed.data.window.measured, CONTEXT_WINDOW_MEASURED);
    assert.equal(parsed.data.window.limit, CONTEXT_WINDOW_LIMIT);
  });
});

describe("demo-opencode — permission state", () => {
  test("permission endpoint returns the canned permission request", async () => {
    const parsed = await getJson(`/api/session/${DEMO_SESSION_ID}/permission`, envFor("permission"));
    assert.equal(parsed.data.length, 1);
    assert.equal(parsed.data[0].id, PERMISSION_REQUEST_ID);
    assert.equal(parsed.data[0].action, "shell");
    assert.ok(parsed.data[0].resources.includes("git add ."));
  });

  test("form endpoint stays empty in the permission state", async () => {
    const parsed = await getJson(`/api/session/${DEMO_SESSION_ID}/form`, envFor("permission"));
    assert.deepEqual(parsed.data, []);
  });
});

describe("demo-opencode — question state", () => {
  test("form endpoint returns the canned multiselect field with 3 options", async () => {
    const parsed = await getJson(`/api/session/${DEMO_SESSION_ID}/form`, envFor("question"));
    assert.equal(parsed.data.length, 1);
    assert.equal(parsed.data[0].id, FORM_ID);
    const field = parsed.data[0].fields[0];
    assert.equal(field.type, "multiselect");
    assert.equal(field.options.length, 3);
  });

  test("permission endpoint stays empty in the question state", async () => {
    const parsed = await getJson(`/api/session/${DEMO_SESSION_ID}/permission`, envFor("question"));
    assert.deepEqual(parsed.data, []);
  });
});

describe("demo-opencode — session list", () => {
  test("parentID=null and parentID=ses_demo serve the same list", async () => {
    const argsNull = ["api", "get", "/api/session", "--param", "order=desc", "--param", "limit=50", "--param", "parentID=null"];
    const argsChild = ["api", "get", "/api/session", "--param", "order=desc", "--param", "limit=50", "--param", "parentID=ses_demo"];
    const [a, b] = await Promise.all([
      runFake(argsNull, { cwd: tempDir, env: envFor(undefined) }),
      runFake(argsChild, { cwd: tempDir, env: envFor(undefined) }),
    ]);
    assert.equal(a.code, 0);
    assert.equal(b.code, 0);
    const parsedA = JSON.parse(a.stdout);
    const parsedB = JSON.parse(b.stdout);
    // The real server ignores parentID; the mock may serve the same list in both cases.
    assert.deepEqual(parsedA.data.map((r) => r.id), [DEMO_SESSION_ID, ...CHILD_IDS]);
    assert.deepEqual(parsedB.data.map((r) => r.id), parsedA.data.map((r) => r.id));
  });
});

describe("demo-opencode — POST endpoints", () => {
  test("prompt / permission-reply / form-reply all exit 0", async () => {
    const prompt = await runFake(
      ["api", "post", `/api/session/${DEMO_SESSION_ID}/prompt`, "--data", JSON.stringify({ text: "hello" })],
      { cwd: tempDir, env: envFor(undefined) },
    );
    assert.equal(prompt.code, 0);
    const permissionReply = await runFake(
      ["api", "post", `/api/session/${DEMO_SESSION_ID}/permission/${PERMISSION_REQUEST_ID}/reply`, "--data", JSON.stringify({ decision: "once" })],
      { cwd: tempDir, env: envFor(undefined) },
    );
    assert.equal(permissionReply.code, 0);
    const formReply = await runFake(
      ["api", "post", `/api/session/${DEMO_SESSION_ID}/form/${FORM_ID}/reply`, "--data", JSON.stringify({ answer: { scope: ["parser"] } })],
      { cwd: tempDir, env: envFor(undefined) },
    );
    assert.equal(formReply.code, 0);
  });

  test("create-session returns the canned demo record with id and title", async () => {
    const { code, stdout } = await runFake(
      ["api", "post", "/api/session", "--data", JSON.stringify({ location: { directory: tempDir } })],
      { cwd: tempDir, env: envFor(undefined) },
    );
    assert.equal(code, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.data.id, DEMO_SESSION_ID);
    assert.equal(parsed.data.title, "Demo session");
    assert.equal(parsed.data.location.directory, tempReal);
  });
});

describe("demo-opencode — state fallback", () => {
  test("an unknown state value falls back to the active payloads", async () => {
    const env = envFor("bogus");
    const permission = await getJson(`/api/session/${DEMO_SESSION_ID}/permission`, env);
    const form = await getJson(`/api/session/${DEMO_SESSION_ID}/form`, env);
    assert.deepEqual(permission.data, []);
    assert.deepEqual(form.data, []);
  });
});
