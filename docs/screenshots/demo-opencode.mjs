#!/usr/bin/env node
/**
 * Fake `opencode` CLI for the difflux vhs demo recordings.
 *
 * Serves canned `opencode api ...` responses so the demo tapes can exercise
 * the attach / status / permission / question flows through difflux without
 * a real server or real session data. No network calls, no real paths —
 * everything is canned.
 *
 * State selection via the DIFFLUX_DEMO_MOCK_STATE environment variable:
 *   "active"    — permission/form endpoints return empty lists (default)
 *   "permission" — permission endpoint returns one canned request
 *   "question"  — form endpoint returns one canned multiselect form
 * Anything unset, empty or unrecognized falls back to "active".
 *
 * Every canned session points at fs.realpathSync(process.cwd()) — difflux
 * compares `path.resolve(directory)` client-side, and on macOS the shell may
 * `cd` through /tmp which resolves to /private/tmp; the realpath is always
 * emitted, never the logical cwd.
 *
 * GET requests print the JSON payload to stdout; POST requests print a small
 * JSON echo ({}) or the canned create-session record; unknown argv shapes
 * exit 0 with empty stdout (never crash the difflux process that spawns us).
 */

import { realpathSync } from "node:fs";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Environment variable selecting the canned mock state. */
const STATE_ENV_VAR = "DIFFLUX_DEMO_MOCK_STATE";

/** The three recognized state values. Anything else falls back to "active". */
const STATE_ACTIVE = "active";
const STATE_PERMISSION = "permission";
const STATE_QUESTION = "question";
const RECOGNIZED_STATES = new Set([STATE_ACTIVE, STATE_PERMISSION, STATE_QUESTION]);

/** Fixed session ids used by the canned payloads. */
const DEMO_SESSION_ID = "ses_demo";
const CHILD_IDS = ["sub_1", "sub_2"];

/** Display titles, matching the canned sessions in order. */
const DEMO_SESSION_TITLE = "Demo session";
const CHILD_TITLES = ["Demo subagent 1", "Demo subagent 2"];

/** The three canned sessions (top-level + two children), in list order. */
const CANNED_SESSIONS = [
  { id: DEMO_SESSION_ID, title: DEMO_SESSION_TITLE, parentID: null },
  { id: CHILD_IDS[0], title: CHILD_TITLES[0], parentID: DEMO_SESSION_ID },
  { id: CHILD_IDS[1], title: CHILD_TITLES[1], parentID: DEMO_SESSION_ID },
];

/** Canned context-window usage: measured/limit -> 46% (window.limit kept documented). */
const CONTEXT_WINDOW_MEASURED = 92000;
const CONTEXT_WINDOW_LIMIT = 200000; // limit is kept for documentation/parity with the real server

/** How far back the canned session's created timestamp sits, in milliseconds. */
const SESSION_AGE_MS = 60000;

/** argv positions after slicing off node/script: api <method> <route> [rest...]. */
const ARGV_API_INDEX = 0;
const ARGV_METHOD_INDEX = 1;
const ARGV_ROUTE_INDEX = 2;
const ARGV_REST_START = 3;
/** process.argv positions of the script path's two leading elements (node, script). */
const PROCESS_ARGV_SLICE_START = 2;

// ---------------------------------------------------------------------------
// Payload builders
// ---------------------------------------------------------------------------

/**
 * Resolve the directory the canned records point at: the realpath of the
 * process cwd (differing from the logical cwd on macOS, where /tmp symlinks
 * to /private/tmp). Falls back to the logical cwd if realpath fails.
 * @returns {string} Absolute realpath of the cwd.
 */
function resolvedDirectory() {
  try {
    return realpathSync(process.cwd());
  } catch {
    return process.cwd();
  }
}

/**
 * Build one canned session record (top-level or child).
 * @param {{id: string, title: string, parentID: string|null}} session - Canned session descriptor.
 * @param {number} now - Epoch ms used for time.created/time.updated.
 * @returns {{id: string, title: string, parentID: string|null, location: {directory: string}, time: {created: number, updated: number}}}
 */
function buildSessionRecord(session, now) {
  return {
    id: session.id,
    title: session.title,
    parentID: session.parentID,
    location: { directory: resolvedDirectory() },
    time: { created: now - SESSION_AGE_MS, updated: now },
  };
}

/**
 * Build the full canned session list (top-level + children), in canonical order.
 * @param {number} now - Epoch ms.
 * @returns {{data: Array<object>}}
 */
function sessionListPayload(now) {
  return { data: CANNED_SESSIONS.map((session) => buildSessionRecord(session, now)) };
}

/**
 * Build the active-set payload: every canned session marked running.
 * @returns {{data: Record<string, {type: "running"}>}}
 */
function activePayload() {
  const data = {};
  for (const session of CANNED_SESSIONS) {
    data[session.id] = { type: "running" };
  }
  return { data };
}

/**
 * Build the context-usage payload for the demo session (46%).
 * @returns {{data: {window: {measured: number, limit: number}}}}
 */
function usagePayload() {
  return { data: { window: { measured: CONTEXT_WINDOW_MEASURED, limit: CONTEXT_WINDOW_LIMIT } } };
}

/**
 * Build the permission payload for the current state.
 * @param {string} state - Resolved mock state ("active" | "permission" | "question").
 * @returns {{data: Array<object>}}
 */
function permissionPayload(state) {
  if (state !== STATE_PERMISSION) return { data: [] };
  return {
    data: [
      {
        id: "per_demo",
        action: "shell",
        resources: ["git add .", "git status"],
        message: "Run these commands?",
      },
    ],
  };
}

/**
 * Build the form payload for the current state.
 * @param {string} state - Resolved mock state ("active" | "permission" | "question").
 * @returns {{data: Array<object>}}
 */
function formPayload(state) {
  if (state !== STATE_QUESTION) return { data: [] };
  return {
    data: [
      {
        id: "frm_demo",
        sessionID: DEMO_SESSION_ID,
        title: "Refactor scope",
        fields: [
          {
            key: "scope",
            title: "What should stay in this pass?",
            description: "Select at least one area",
            type: "multiselect",
            required: true,
            minItems: 1,
            options: [
              { value: "parser", label: "Parser", description: "Keep the current parser" },
              { value: "formatter", label: "Formatter", description: "Keep the current formatter" },
              { value: "tests", label: "Tests", description: "Keep the current tests" },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Build the create-session payload: a JSON record with the canned session id
 * and title (reused — no third session is invented).
 * @param {number} now - Epoch ms.
 * @returns {{data: object}}
 */
function createSessionPayload(now) {
  const demo = CANNED_SESSIONS[0];
  return { data: buildSessionRecord(demo, now) };
}

// ---------------------------------------------------------------------------
// State / argv parsing
// ---------------------------------------------------------------------------

/**
 * Resolve the mock state from the environment. Recognized values are
 * "active", "permission" and "question"; anything unset, empty or unknown
 * falls back to "active". The value is trimmed before matching.
 * @returns {string} One of "active" | "permission" | "question".
 */
function currentState() {
  const raw = process.env[STATE_ENV_VAR];
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return RECOGNIZED_STATES.has(trimmed) ? trimmed : STATE_ACTIVE;
}

/**
 * Split argv into `api <method> <route> <rest...>`.
 * @param {string[]} argv - The full argv slice (process.argv minus node/script).
 * @returns {{method: "get"|"post", route: string, rest: string[]}|null}
 */
function parseArgv(argv) {
  if (argv.length < ARGV_REST_START) return null;
  if (argv[ARGV_API_INDEX] !== "api") return null;
  const method = argv[ARGV_METHOD_INDEX];
  const route = argv[ARGV_ROUTE_INDEX];
  if (method !== "get" && method !== "post") return null;
  if (typeof route !== "string" || !route.startsWith("/")) return null;
  return { method, route, rest: argv.slice(ARGV_REST_START) };
}

/**
 * Print a payload as single-line JSON to stdout.
 * @param {object} payload - The canned response payload.
 */
function writeJson(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

/**
 * Serve a GET route. Unknown shapes exit 0 with empty stdout.
 * @param {string} route - The URL path (e.g. "/api/session").
 */
function handleGet(route) {
  // Order matters: "/api/session/active" must be checked before the
  // generic "/api/session/<id>" route (an id of "active" would match).
  if (route === "/api/session") {
    writeJson(sessionListPayload(Date.now()));
    return;
  }
  if (route === "/api/session/active") {
    writeJson(activePayload());
    return;
  }
  const sessionMatch = route.match(/^\/api\/session\/([^/]+)$/);
  if (sessionMatch) {
    const entry = CANNED_SESSIONS.find((session) => session.id === sessionMatch[1]);
    if (entry) writeJson({ data: buildSessionRecord(entry, Date.now()) });
    return;
  }
  const permissionMatch = route.match(/^\/api\/session\/([^/]+)\/permission$/);
  if (permissionMatch) {
    writeJson(permissionPayload(currentState()));
    return;
  }
  const formMatch = route.match(/^\/api\/session\/([^/]+)\/form$/);
  if (formMatch) {
    writeJson(formPayload(currentState()));
    return;
  }
  const usageMatch = route.match(/^\/api\/experimental\/session\/([^/]+)\/context\/usage$/);
  if (usageMatch) {
    writeJson(usagePayload());
    return;
  }
}

/**
 * Serve a POST route. Unknown shapes exit 0 with empty stdout.
 * @param {string} route - The URL path (e.g. "/api/session").
 */
function handlePost(route) {
  if (route === "/api/session") {
    writeJson(createSessionPayload(Date.now()));
    return;
  }
  const promptMatch = route.match(/^\/api\/session\/([^/]+)\/prompt$/);
  if (promptMatch) {
    writeJson({});
    return;
  }
  const permissionReplyMatch = route.match(/^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/);
  if (permissionReplyMatch) {
    writeJson({});
    return;
  }
  const formReplyMatch = route.match(/^\/api\/session\/([^/]+)\/form\/([^/]+)\/reply$/);
  if (formReplyMatch) {
    writeJson({});
    return;
  }
}

// ---------------------------------------------------------------------------
// Entry point — never crashes; unknown shapes exit 0 with empty stdout.
// ---------------------------------------------------------------------------

const parsed = parseArgv(process.argv.slice(PROCESS_ARGV_SLICE_START));
if (parsed) {
  if (parsed.method === "get") handleGet(parsed.route);
  else handlePost(parsed.route);
}
