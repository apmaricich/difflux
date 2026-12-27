/**
 * OpenCode session listing for the app-mode picker (task #183).
 *
 * parseSessions is a pure function over the raw stdout of
 * `opencode api get /api/session`: it filters to top-level sessions for the
 * current directory, marks the running ones against /api/session/active, and
 * sorts running sessions first, newest first within groups. listSessions
 * shells the two endpoints in parallel (with an injectable execImpl for
 * tests) and is the only fallible entry point — failures throw a clean
 * Error, and a failing active-sessions call degrades to running:false.
 *
 * No terminal I/O, no ANSI, no rendering lives here — the picker owns the
 * dialog state and renders through the caller's frame.
 */

import path from "node:path";
import { execFile, spawn } from "node:child_process";

/** Fetch limit used for the CLI call; the CLI does not reliably honor it, so we filter and trim client-side. */
const FETCH_LIMIT = 50;

/** Default number of sessions returned to the caller. */
const DEFAULT_LIMIT = 10;

/** Timeout for the opencode CLI invocations (both calls run in parallel). */
const CLI_TIMEOUT_MS = 10000;

/** Scale factor for converting a measured/limit ratio into a 0..100 percentage. */
const PERCENT = 100;

/** Max bytes of opencode stdout we will buffer. */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024; // eslint-disable-line no-magic-numbers

/**
 * Default exec implementation: runs the opencode CLI via execFile with a
 * timeout and a bounded buffer. Rejects with a clean Error when the CLI
 * fails (non-zero exit, timeout, or spawn error).
 * @param {string[]} args - Arguments passed to `opencode`.
 * @returns {Promise<string>} stdout (trimmed only by the parser).
 */
function defaultExec(args) {
  return new Promise((resolve, reject) => {
    execFile(
      "opencode",
      args,
      { timeout: CLI_TIMEOUT_MS, maxBuffer: MAX_BUFFER_BYTES },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr && typeof stderr === "string" && stderr.trim()) || err.message;
          reject(new Error(detail));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/**
 * Normalize the active-sessions payload into a Set of session ids.
 * Tolerates the documented shape ({ data: { <id>: { type: "running" }, ... } })
 * plus a bare object of ids, an array of id strings, and an array of objects
 * carrying an id. Missing/malformed payloads degrade to an empty set.
 * Never throws.
 * @param {unknown} jsonText - Raw stdout from `opencode api get /api/session/active`.
 * @returns {Set<string>} Active session ids.
 */
function parseActiveIds(jsonText) {
  const ids = new Set();
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return ids;
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    if (!data || typeof data !== "object") return ids;
    if (Array.isArray(data)) {
      for (const entry of data) {
        if (typeof entry === "string" && entry) ids.add(entry);
        else if (entry && typeof entry === "object" && typeof entry.id === "string" && entry.id) ids.add(entry.id);
      }
      return ids;
    }
    for (const key of Object.keys(data)) {
      if (key) ids.add(key);
    }
  } catch {
    return new Set();
  }
  return ids;
}

/**
 * Parse raw stdout from `opencode api get /api/session/<id>/permission` or
 * `/api/session/<id>/form` into a pending boolean: true when the payload carries
 * a non-empty data array (a pending permission or form request).
 *
 * Tolerates the documented shape ({ data: [...] }) and a bare array. Missing,
 * malformed or non-array payloads degrade to false. Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @returns {boolean} True when the payload carries a non-empty data array.
 */
export function parsePermissionRequests(jsonText) {
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return false;
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    if (!Array.isArray(data)) return false;
    return data.length > 0;
  } catch {
    return false;
  }
}

/**
 * Parse raw stdout from `opencode api get /api/session/<id>/permission` into a
 * list of permission requests. Tolerates the documented shape ({ data: [...] })
 * and a bare array. Each entry must be a non-null object carrying a string id
 * (trimmed, non-empty) — anything else is dropped. Entries with a missing or
 * empty action normalize to "unknown"; missing/malformed resources degrade to
 * []; non-string or blank message is omitted entirely. Order is preserved.
 *
 * Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @returns {Array<{id: string, action: string, resources: string[], message?: string}>}
 */
export function parsePermissionRequestList(jsonText) {
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return [];
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    if (!Array.isArray(data)) return [];
    const requests = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      if (!id) continue;
      const action = typeof entry.action === "string" ? entry.action.trim() : "";
      const resources = Array.isArray(entry.resources)
        ? entry.resources.map((r) => (typeof r === "string" ? r.trim() : "")).filter((r) => r)
        : [];
      const message = typeof entry.message === "string" ? entry.message.trim() : "";
      const request = { id, action: action || "unknown", resources };
      if (message) request.message = message;
      requests.push(request);
    }
    return requests;
  } catch {
    return [];
  }
}

/**
 * Form field types recognized by the parser. Anything else (including missing
 * or unrecognized types) normalizes to "unknown".
 */
const RECOGNIZED_FORM_TYPES = new Set(["string", "number", "integer", "boolean", "multiselect", "external"]);

/**
 * Parse a non-negative integer constraint for a form field. Accepts numbers
 * and numeric strings; anything else degrades to null. Never throws.
 * @param {unknown} raw - Raw minItems/maxItems value.
 * @returns {number|null} Integer >= 0, or null when the value is not a finite integer >= 0.
 */
function parseNonNegativeInt(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && !raw.trim()) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null;
  return n;
}

/**
 * Normalize one form-option entry. The value is required: a trimmed non-empty
 * string keeps the option (label falls back to the value, description defaults
 * to ""); anything else drops the option. Never throws.
 * @param {unknown} entry - Raw option entry.
 * @returns {{value: string, label: string, description: string}|null} The normalized option, or null when the entry is unusable.
 */
function normalizeFormOption(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const value = typeof entry.value === "string" ? entry.value.trim() : "";
  if (!value) return null;
  const label = typeof entry.label === "string" ? entry.label.trim() : "";
  const description = typeof entry.description === "string" ? entry.description.trim() : "";
  return { value, label: label || value, description };
}

/**
 * Normalize one form-field entry into { key, type, title, description,
 * required, options, minItems, maxItems, custom } or null when the field is
 * unusable (not an object, hidden, or missing a usable key). Hidden fields
 * (hidden === true) are dropped entirely. Options are kept only for the
 * answering-relevant shape — a string field carrying a non-empty options
 * array, or a multiselect field — and are normalized with normalizeFormOption;
 * every other type drops options to []. minItems/maxItems are kept only when
 * finite integers >= 0. Never throws.
 * @param {unknown} entry - Raw field entry.
 * @returns {{key: string, type: string, title: string, description: string, required: boolean, options: Array<{value: string, label: string, description: string}>, minItems: number|null, maxItems: number|null, custom: boolean}|null}
 */
function parseFormField(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  if (entry.hidden === true) return null;
  const key = typeof entry.key === "string" ? entry.key.trim() : "";
  if (!key) return null;
  const rawType = typeof entry.type === "string" ? entry.type.trim() : "";
  const type = RECOGNIZED_FORM_TYPES.has(rawType) ? rawType : "unknown";
  const title = typeof entry.title === "string" ? entry.title.trim() : "";
  const description = typeof entry.description === "string" ? entry.description.trim() : "";
  const required = Boolean(entry.required);
  const custom = Boolean(entry.custom);
  const minItems = parseNonNegativeInt(entry.minItems);
  const maxItems = parseNonNegativeInt(entry.maxItems);
  // Options are kept only for the answering-relevant shape (a string field
  // with a non-empty options array, or a multiselect); other types drop them.
  const options = [];
  if ((type === "string" || type === "multiselect") && Array.isArray(entry.options) && entry.options.length > 0) {
    for (const opt of entry.options) {
      const normalized = normalizeFormOption(opt);
      if (normalized) options.push(normalized);
    }
  }
  return { key, type, title, description, required, options, minItems, maxItems, custom };
}

/**
 * Parse raw stdout from `opencode api get /api/session/<id>/form` into a list
 * of form records. Tolerates the documented shape ({ data: [...] }) and a bare
 * array. Each entry must be a non-null object carrying a string id (trimmed,
 * non-empty) — anything else is dropped. The title is trimmed and defaults to
 * "Questions" when missing or blank. Fields are parsed with parseFormField:
 * hidden fields and fields without a usable key are dropped, options are kept
 * only for the answering-relevant shape (string-with-options / multiselect),
 * and minItems/maxItems are kept only when finite integers >= 0. Order is
 * preserved. Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @returns {Array<{id: string, title: string, fields: Array<{key: string, type: string, title: string, description: string, required: boolean, options: Array<{value: string, label: string, description: string}>, minItems: number|null, maxItems: number|null, custom: boolean}>}>}
 */
export function parseFormList(jsonText) {
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return [];
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && !Array.isArray(parsed) && "data" in parsed ? parsed.data : parsed;
    if (!Array.isArray(data)) return [];
    const requests = [];
    for (const entry of data) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      if (!id) continue;
      const rawTitle = typeof entry.title === "string" ? entry.title.trim() : "";
      const title = rawTitle || "Questions";
      const fields = [];
      if (Array.isArray(entry.fields)) {
        for (const field of entry.fields) {
          const parsedField = parseFormField(field);
          if (parsedField) fields.push(parsedField);
        }
      }
      requests.push({ id, title, fields });
    }
    return requests;
  } catch {
    return [];
  }
}

/**
 * Parse raw stdout from `opencode api get /api/experimental/session/<id>/context/usage`
 * into a clamped context-usage percentage. Only window.measured and window.limit are
 * used: pct = round(measured / limit * 100), clamped to 0..100.
 *
 * Missing data, malformed JSON, non-finite or non-object window values, or
 * window.limit <= 0 degrade to null. Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @returns {number|null} Integer 0..100, or null when the payload is unusable.
 */
export function parseContextUsage(jsonText) {
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return null;
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    const window = data && typeof data === "object" && "window" in data ? data.window : null;
    if (!window || typeof window !== "object") return null;
    const measured = Number(window.measured);
    const limit = Number(window.limit);
    if (!Number.isFinite(measured) || !Number.isFinite(limit) || limit <= 0) return null;
    const pct = Math.round((measured / limit) * PERCENT);
    return Math.min(PERCENT, Math.max(0, pct));
  } catch {
    return null;
  }
}

/**
 * Parse raw stdout from `opencode api get /api/session/<id>` into the
 * session's last-updated epoch milliseconds. Only time.updated is read;
 * the documented shape ({ data: { time: { updated: <epoch ms> } } }) and
 * a bare record are both tolerated. Missing/malformed payloads, a missing
 * time.updated, non-finite or non-positive values degrade to null.
 * Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @returns {number|null} Integer epoch ms (> 0), or null when the payload is unusable.
 */
export function parseSessionUpdated(jsonText) {
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return null;
    const parsed = JSON.parse(jsonText);
    const record = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    const time = record.time && typeof record.time === "object" && !Array.isArray(record.time) ? record.time : null;
    if (!time) return null;
    const updated = Number(time.updated);
    if (!Number.isFinite(updated) || updated <= 0) return null;
    return Math.floor(updated);
  } catch {
    return null;
  }
}

/**
 * Count the active child sessions of a session: parse raw stdout from
 * `opencode api get /api/session` into the number of records that are children
 * of the given parent and whose id is in the active set.
 *
 * Tolerates both the documented shape ({ data: [...] }) and a bare array.
 * A record must be a plain object carrying a string parentID (trimmed) exactly
 * equal to the trimmed parentID argument, and a usable id (string, trimmed,
 * non-empty) whose id is in the active set — anything else is skipped.
 * `activeIds` may be a Set or an array of strings; missing or anything else
 * degrades to an empty set. A blank/non-string parentID degrades to 0.
 * Never throws.
 * @param {unknown} jsonText - Raw stdout.
 * @param {Set<string>|string[]} [activeIds] - Active session ids.
 * @param {string} parentID - Parent session id to filter children by (trimmed).
 * @returns {number} Count of active child sessions (>= 0).
 */
export function parseSubagentCount(jsonText, activeIds, parentID) {
  const parent = typeof parentID === "string" ? parentID.trim() : "";
  if (!parent) return 0;
  try {
    if (typeof jsonText !== "string" || !jsonText.trim()) return 0;
    const parsed = JSON.parse(jsonText);
    const data = parsed && typeof parsed === "object" && "data" in parsed ? parsed.data : parsed;
    if (!Array.isArray(data)) return 0;
    const activeSet = activeIds instanceof Set
      ? activeIds
      : new Set(Array.isArray(activeIds) ? activeIds : []);
    let count = 0;
    for (const record of data) {
      if (!record || typeof record !== "object" || Array.isArray(record)) continue;
      const recordParent = typeof record.parentID === "string" ? record.parentID.trim() : "";
      if (recordParent !== parent) continue;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      if (!id) continue;
      if (activeSet.has(id)) count++;
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Map a raw session record into { id, title, updated, running }.
 * Returns undefined when the record has no usable id (skipped by the caller).
 * Never throws.
 * @param {unknown} record - Raw session record.
 * @param {Set<string>} activeSet - Set of active session ids (may be empty).
 * @returns {{id: string, title: string, updated: number, running: boolean}|undefined}
 */
function toSession(record, activeSet) {
  if (!record || typeof record !== "object") return undefined;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return undefined;
  const rawTitle = typeof record.title === "string" ? record.title.trim() : "";
  const title = rawTitle || "(untitled)";
  const time = record.time && typeof record.time === "object" ? record.time : null;
  const updated = time && Number.isFinite(Number(time.updated)) ? Number(time.updated) : 0;
  return { id, title, updated, running: activeSet.has(id) };
}

/**
 * Parse raw stdout from `opencode api get /api/session` into a list of
 * top-level sessions for a directory.
 *
 * - Only top-level sessions (no parentID) by default; passing a string
 *   `parentID` option keeps only sessions whose parentID is exactly that
 *   value.
 * - When `directory` is given, sessions whose `location.directory` does not
 *   resolve to the same absolute path are skipped (missing directory/location
 *   is treated as a mismatch — never throws).
 * - `activeIds` (a Set or an array of ids) marks running sessions; missing or
 *   empty input degrades to running:false.
 * - Sorts running sessions first, then by `updated` descending (newest first)
 *   within groups; missing/invalid `updated` values sort as 0.
 * - Trims the result to `limit` (default 10).
 *
 * Throws a clean Error when the payload is not valid JSON.
 *
 * @param {string} jsonText - Raw stdout (a JSON object with a `data` array).
 * @param {Set<string>|string[]} [activeIds] - Active session ids.
 * @param {{directory?: string, limit?: number, parentID?: string|null}} [options] - Filter options.
 * @returns {Array<{id: string, title: string, updated: number, running: boolean}>}
 */
export function parseSessions(jsonText, activeIds, { directory, limit = DEFAULT_LIMIT, parentID = null } = {}) {
  if (typeof jsonText !== "string" || !jsonText.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new Error(`Invalid JSON from the opencode session list: ${err.message}`, { cause: err });
  }
  const data = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray(parsed.data) ? parsed.data : null;
  if (data === null) return [];

  const activeSet = activeIds instanceof Set
    ? activeIds
    : new Set(Array.isArray(activeIds) ? activeIds : []);

  // Default mode keeps top-level sessions only; a string parentID keeps only
  // that parent's children.
  const wantTopLevel = parentID === null || parentID === undefined;
  const parentFilter = wantTopLevel ? null : String(parentID);

  let resolvedDir = null;
  if (typeof directory === "string" && directory.trim()) {
    try {
      resolvedDir = path.resolve(directory);
    } catch {
      resolvedDir = null;
    }
  }

  const sessions = [];
  for (const record of data) {
    if (!record || typeof record !== "object") continue;
    const parent = typeof record.parentID === "string" && record.parentID ? record.parentID : null;
    if (wantTopLevel) {
      if (parent !== null) continue;
    } else if (parent !== parentFilter) {
      continue;
    }

    if (resolvedDir !== null) {
      const location = record.location && typeof record.location === "object" ? record.location : null;
      const dir = location && typeof location.directory === "string" ? location.directory : null;
      if (!dir) continue;
      let resolved;
      try {
        resolved = path.resolve(dir);
      } catch {
        continue;
      }
      if (resolved !== resolvedDir) continue;
    }

    const session = toSession(record, activeSet);
    if (session === undefined) continue;
    sessions.push(session);
  }

  sessions.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    return b.updated - a.updated;
  });

  const max = Number.isFinite(Number(limit)) && Number(limit) >= 0 ? Math.floor(Number(limit)) : DEFAULT_LIMIT;
  return sessions.slice(0, max);
}

/**
 * Fetch the top-level sessions for a directory via the opencode CLI.
 *
 * Fetches `/api/session` (limit 50, desc order, top-level) and
 * `/api/session/active` in parallel with an injectable execImpl. Client-side
 * filtering happens in parseSessions: the directory filter is applied after
 * the fetch (the CLI does not reliably honor directory params), and the list
 * is trimmed to `limit`.
 *
 * - A failing list call throws a clean Error.
 * - A failing active-sessions call degrades to running:false and never throws.
 *
 * @param {{directory?: string, limit?: number, execImpl?: (args: string[]) => Promise<string>}} [options] - Options.
 * @returns {Promise<Array<{id: string, title: string, updated: number, running: boolean}>>}
 */
export async function listSessions({ directory, limit = DEFAULT_LIMIT, execImpl } = {}) {
  const exec = typeof execImpl === "function" ? execImpl : defaultExec;
  const listArgs = [
    "api", "get", "/api/session",
    "--param", "order=desc",
    "--param", `limit=${FETCH_LIMIT}`,
    "--param", "parentID=null",
  ];
  const activeArgs = ["api", "get", "/api/session/active"];

  const [listResult, activeResult] = await Promise.allSettled([
    exec(listArgs),
    exec(activeArgs),
  ]);

  if (listResult.status === "rejected") {
    const detail = listResult.reason && typeof listResult.reason.message === "string" && listResult.reason.message
      ? listResult.reason.message
      : "unknown error";
    throw new Error(`Failed to list opencode sessions: ${detail}`, { cause: listResult.reason });
  }

  let activeIds = [];
  if (activeResult.status === "fulfilled") {
    activeIds = [...parseActiveIds(activeResult.value)];
  }

  try {
    return parseSessions(listResult.value, activeIds, { directory, limit });
  } catch (err) {
    const detail = err && typeof err.message === "string" && err.message ? err.message : "invalid payload";
    throw new Error(`Failed to list opencode sessions: ${detail}`, { cause: err });
  }
}

/**
 * Send a prompt to a session via the opencode CLI.
 *
 * POSTs `/api/session/<sessionId>/prompt` with a JSON body `{ "text": <text> }`
 * (the CLI takes the body via `--data`, so the JSON rides as a single argv
 * element). Never throws for the CLI itself: a CLI failure rejects with a
 * clean Error carrying the stderr detail. Missing/empty sessionId or blank
 * text rejects with a clean Error without shelling out.
 *
 * @param {string} sessionId - Session id to send to.
 * @param {string} text - Single-line prompt text (already sanitized by the caller).
 * @param {{execImpl?: (args: string[]) => Promise<string>}} [options] - Options.
 * @returns {Promise<void>} Resolves on success; rejects with a clean Error otherwise.
 */
export async function sendPrompt(sessionId, text, { execImpl } = {}) {
  const id = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!id) {
    throw new Error("Cannot send prompt: session id is required");
  }
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) {
    throw new Error("Cannot send prompt: text is required");
  }
  const exec = typeof execImpl === "function" ? execImpl : defaultExec;
  const args = [
    "api", "post", `/api/session/${id}/prompt`,
    "--data", JSON.stringify({ text }),
  ];
  try {
    await exec(args);
  } catch (err) {
    const detail = err && typeof err.message === "string" && err.message ? err.message : "unknown error";
    throw new Error(`Failed to send prompt: ${detail}`, { cause: err });
  }
}

/**
 * Create a new session at a directory via the opencode CLI.
 *
 * POSTs `/api/session` with a JSON body `{ "location": { "directory": <abs path> } }`
 * (the CLI takes the body via `--data`, so the JSON rides as a single argv
 * element). No title is sent — the session is created untitled. A failing CLI
 * rejects with a clean Error carrying the stderr detail; a payload that is
 * not valid JSON rejects with a clean Error; a response without a usable
 * session id rejects with a clean Error. Never throws synchronously and never
 * leaves the returned promise unsettled — every failure mode is flattened
 * into a rejection for the caller to handle.
 *
 * @param {{directory?: string, execImpl?: (args: string[]) => Promise<string>}} [options] - Options.
 * @returns {Promise<{id: string, title: string}>} Resolves with the created session ({ id, title }); title falls back to "(untitled)" when the response carries none.
 */
export async function createOpencodeSession({ directory, execImpl } = {}) {
  try {
    const trimmed = typeof directory === "string" ? directory.trim() : "";
    if (!trimmed) {
      throw new Error("Cannot create session: directory is required");
    }
    const exec = typeof execImpl === "function" ? execImpl : defaultExec;
    const args = [
      "api", "post", "/api/session",
      "--data", JSON.stringify({ location: { directory: path.resolve(trimmed) } }),
    ];
    let stdout;
    try {
      stdout = await exec(args);
    } catch (err) {
      const detail = err && typeof err.message === "string" && err.message ? err.message : "unknown error";
      throw new Error(`Failed to create session: ${detail}`, { cause: err });
    }
    let parsed;
    try {
      parsed = JSON.parse(typeof stdout === "string" ? stdout : "");
    } catch (err) {
      const detail = err && typeof err.message === "string" && err.message ? err.message : "invalid payload";
      throw new Error(`Failed to create session: invalid payload (${detail})`, { cause: err });
    }
    // Tolerate both the documented shape ({ data: { id, ... } }) and a bare session object.
    const record = parsed && typeof parsed === "object" && parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("Failed to create session: response is missing a session id");
    }
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id) {
      throw new Error("Failed to create session: response is missing a session id");
    }
    const rawTitle = typeof record.title === "string" ? record.title.trim() : "";
    const title = rawTitle || "(untitled)";
    return { id, title };
  } catch (err) {
    // Flatten every failure mode into a rejection — never throw synchronously.
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Fetch a composed status snapshot for a session: a coarse liveness verdict
 * (active / pending / inactive), the context-window usage percentage, the
 * session's last-updated epoch milliseconds and the number of active child
 * (subagent) sessions.
 *
 * - Fetches /api/session/active first. Either way, then fetches
 *   /api/session/<id>/permission and /api/session/<id>/form in parallel
 *   (Promise.allSettled); a non-empty permission list OR a non-empty form
 *   list → "pending" — this includes an otherwise-running session, so a
 *   pending permission/form in a session that appears in /api/session/active
 *   yields "pending" — otherwise "active" (when the session is running) or
 *   "inactive". The active set is parsed once and kept: the boolean liveness
 *   verdict is derived from it, and the same set is passed to
 *   parseSubagentCount for the children count.
 * - The permission fetch is parsed with parsePermissionRequestList (order
 *   preserved, entries missing an id dropped) and carried through as
 *   permissionRequests ([] when the fetch rejected). The form fetch is
 *   parsed with parseFormList (same tolerant semantics: entries missing an
 *   id dropped, malformed payloads degrade to []) and carried through as
 *   formRequests ([] when the fetch rejected); the parsed form list also
 *   drives the "pending" verdict via its length, mirroring the permission
 *   side.
 * - Always fires three ancillary calls in parallel (Promise.allSettled):
 *   /api/experimental/session/<id>/context/usage → parseContextUsage,
 *   /api/session/<id> → parseSessionUpdated, and /api/session (with
 *   parentID=<id>) → parseSubagentCount. The server ignores the parentID
 *   param, so the children filter (parentID exact match, active-set
 *   filtering) happens client-side. The snapshot carries contextPct and
 *   updated (each null on any failure) plus the subagents count (integer >= 0
 *   when the children fetch fulfilled, null when it rejected).
 *
 * Ancillary call failures degrade gracefully — a failing active call degrades
 * to not-running, a failing permission/form call degrades to not-pending and
 * an empty request list for that side, a failing context/usage call degrades
 * to contextPct null, a failing session record call degrades to updated null,
 * a failing children call degrades to subagents null — and never throw.
 * The only rejection is a blank/missing session id.
 *
 * @param {string} id - Session id (trimmed before use).
 * @param {{execImpl?: (args: string[]) => Promise<string>}} [options] - Options.
 * @returns {Promise<{status: "active"|"pending"|"inactive", contextPct: number|null, permissionRequests: Array<{id: string, action: string, resources: string[], message?: string}>, formRequests: Array<{id: string, title: string, fields: Array<{key: string, type: string, title: string, description: string, required: boolean, options: Array<{value: string, label: string, description: string}>, minItems: number|null, maxItems: number|null, custom: boolean}>}>, updated: number|null, subagents: number|null}>}
 */
export async function getSessionStatus(id, { execImpl } = {}) {
  const trimmed = typeof id === "string" ? id.trim() : "";
  if (!trimmed) {
    throw new Error("Cannot get session status: session id is required");
  }
  const exec = typeof execImpl === "function" ? execImpl : defaultExec;

  let activeSet;
  try {
    const activeOut = await exec(["api", "get", "/api/session/active"]);
    activeSet = parseActiveIds(activeOut);
  } catch {
    activeSet = new Set();
  }
  const isActive = activeSet.has(trimmed);

  // The permission/form calls run regardless of the active verdict — a
  // running session can still carry a pending request, and that request is
  // the data the banner affordance and the `r` dialog gate on.
  const permArgs = ["api", "get", `/api/session/${trimmed}/permission`];
  const formArgs = ["api", "get", `/api/session/${trimmed}/form`];
  const [permResult, formResult] = await Promise.allSettled([exec(permArgs), exec(formArgs)]);
  const permPending = permResult.status === "fulfilled" && parsePermissionRequests(permResult.value);
  const formRequests = formResult.status === "fulfilled" ? parseFormList(formResult.value) : [];
  const formPending = formRequests.length > 0;
  const status = permPending || formPending ? "pending" : (isActive ? "active" : "inactive");
  const permissionRequests = permResult.status === "fulfilled" ? parsePermissionRequestList(permResult.value) : [];

  // The context-usage, session-record and children calls are independent —
  // fire them in parallel and degrade each independently. The children call
  // passes parentID=<id>, which the server ignores, so the children filter
  // (parentID exact match and active-set filtering) happens client-side in
  // parseSubagentCount.
  const [usageResult, sessionResult, childrenResult] = await Promise.allSettled([
    exec(["api", "get", `/api/experimental/session/${trimmed}/context/usage`]),
    exec(["api", "get", `/api/session/${trimmed}`]),
    exec(["api", "get", "/api/session", "--param", "order=desc", "--param", `limit=${FETCH_LIMIT}`, "--param", `parentID=${trimmed}`]),
  ]);
  const contextPct = usageResult.status === "fulfilled" ? parseContextUsage(usageResult.value) : null;
  const updated = sessionResult.status === "fulfilled" ? parseSessionUpdated(sessionResult.value) : null;
  const subagents = childrenResult.status === "fulfilled" ? parseSubagentCount(childrenResult.value, activeSet, trimmed) : null;

  return { status, contextPct, permissionRequests, formRequests, updated, subagents };
}

/**
 * Reply to a pending permission request via the opencode CLI.
 *
 * POSTs `/api/session/<sessionId>/permission/<requestId>/reply` with a JSON
 * body `{ decision: "once"|"always"|"reject", message?: <trimmed message> }`
 * (the CLI takes the body via `--data`, so the JSON rides as a single argv
 * element). The message is only included when it is a non-empty string after
 * trimming.
 *
 * Validation is synchronous inside the async function: a blank/missing session
 * id, a blank/missing request id, or a decision outside { once, always,
 * reject } reject with a clean Error without shelling out. A failing CLI
 * rejects with a clean Error carrying the stderr detail. Never throws
 * synchronously and never leaves the returned promise unsettled — every
 * failure mode is flattened into a rejection for the caller to handle.
 *
 * @param {string} sessionId - Session id to reply in.
 * @param {string} requestId - Permission request id to reply to.
 * @param {string} decision - "once", "always" or "reject".
 * @param {{message?: string, execImpl?: (args: string[]) => Promise<string>}} [options] - Options; message is optional and is omitted from the body when blank.
 * @returns {Promise<void>} Resolves on success; rejects with a clean Error otherwise.
 */
export async function replyToPermission(sessionId, requestId, decision, { message, execImpl } = {}) {
  try {
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!sid) {
      throw new Error("Cannot reply to permission request: session id is required");
    }
    const rid = typeof requestId === "string" ? requestId.trim() : "";
    if (!rid) {
      throw new Error("Cannot reply to permission request: request id is required");
    }
    const trimmedDecision = typeof decision === "string" ? decision.trim() : "";
    if (trimmedDecision !== "once" && trimmedDecision !== "always" && trimmedDecision !== "reject") {
      throw new Error("Cannot reply to permission request: decision must be once, always or reject");
    }
    const trimmedMessage = typeof message === "string" ? message.trim() : "";
    const exec = typeof execImpl === "function" ? execImpl : defaultExec;
    const payload = { decision: trimmedDecision };
    if (trimmedMessage) payload.message = trimmedMessage;
    const args = [
      "api", "post", `/api/session/${sid}/permission/${rid}/reply`,
      "--data", JSON.stringify(payload),
    ];
    try {
      await exec(args);
    } catch (err) {
      const detail = err && typeof err.message === "string" && err.message ? err.message : "unknown error";
      throw new Error(`Failed to reply to permission request: ${detail}`, { cause: err });
    }
  } catch (err) {
    // Flatten every failure mode into a rejection — never throw synchronously
    // out of the async function (it would still reject, but this keeps the
    // shape explicit and uniform) and never leave the promise unsettled.
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Reply to a pending form request via the opencode CLI.
 *
 * POSTs `/api/session/<sessionId>/form/<formId>/reply` with a JSON body
 * `{ answer: <answer object> }` (the CLI takes the body via `--data`, so the
 * JSON rides as a single argv element). The answer is passed through verbatim
 * — nothing is read from it beyond the JSON serialization, so the caller's
 * object is never mutated.
 *
 * Validation is synchronous inside the async function: a blank/missing
 * session id, a blank/missing form id, or an answer that is not a plain
 * object (not an array, not a primitive, not null) rejects with a clean Error
 * without shelling out. A failing CLI rejects with a clean Error carrying the
 * stderr detail. Never throws synchronously and never leaves the returned
 * promise unsettled — every failure mode is flattened into a rejection for
 * the caller to handle.
 *
 * @param {string} sessionId - Session id to reply in.
 * @param {string} formId - Form request id to reply to.
 * @param {object} answer - Plain object of answers to submit.
 * @param {{execImpl?: (args: string[]) => Promise<string>}} [options] - Options.
 * @returns {Promise<void>} Resolves on success; rejects with a clean Error otherwise.
 */
export async function replyToForm(sessionId, formId, answer, { execImpl } = {}) {
  try {
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!sid) {
      throw new Error("Cannot reply to form: session id is required");
    }
    const fid = typeof formId === "string" ? formId.trim() : "";
    if (!fid) {
      throw new Error("Cannot reply to form: form id is required");
    }
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
      throw new Error("Cannot reply to form: answer must be an object");
    }
    const exec = typeof execImpl === "function" ? execImpl : defaultExec;
    const args = [
      "api", "post", `/api/session/${sid}/form/${fid}/reply`,
      "--data", JSON.stringify({ answer }),
    ];
    try {
      await exec(args);
    } catch (err) {
      const detail = err && typeof err.message === "string" && err.message ? err.message : "unknown error";
      throw new Error(`Failed to reply to form: ${detail}`, { cause: err });
    }
  } catch (err) {
    // Flatten every failure mode into a rejection — never throw synchronously
    // out of the async function (it would still reject, but this keeps the
    // shape explicit and uniform) and never leave the promise unsettled.
    throw err instanceof Error ? err : new Error(String(err));
  }
}

/**
 * Launch the opencode CLI attached to a session.
 *
 * Spawns `opencode --session <sessionId>` in the foreground (stdio:
 * "inherit", never detached) with the child's working directory set to
 * currentDir. Resolves with the child exit code on "close" (null when the
 * child exits by signal); rejects with the Error on "error" (e.g. a missing
 * opencode binary); a synchronous spawn failure (broken spawnImpl or bad
 * argv) is flattened into a rejection as well. The session id is trimmed
 * before use; a missing, non-string, or blank/whitespace-only id rejects
 * with a clean Error without spawning.
 *
 * Never detached: the child inherits the difflux process's stdio and exits
 * with the same terminal session. Never throws synchronously and never
 * leaves the returned promise unsettled — every failure mode is flattened
 * into a rejection for the caller to handle, and the promise settles at most
 * once (a "close" followed by an "error" must not double-settle).
 *
 * @param {string} currentDir - Working directory for the child (cwd); passed
 * through unconditionally — undefined is fine.
 * @param {string} sessionId - Non-empty session id.
 * @param {{spawnImpl?: (cmd: string, args: string[], opts: object) => object}} [options] - Options; spawnImpl is injectable for tests.
 * @returns {Promise<number|null>} Resolves with the child exit code (null when the child exited by signal).
 */
export async function launchOpencode(currentDir, sessionId, { spawnImpl } = {}) {
  try {
    const id = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!id) {
      throw new Error("launchOpencode: session id is required");
    }
    const spawnFn = typeof spawnImpl === "function" ? spawnImpl : spawn;
    return await new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      let child;
      try {
        child = spawnFn("opencode", ["--session", id], { stdio: "inherit", cwd: currentDir });
      } catch (err) {
        // Synchronous spawn failure (invalid options/args or a broken
        // spawnImpl): flatten it into a rejection so the caller always gets
        // a settled promise.
        settle(reject, err instanceof Error ? err : new Error(String(err)));
        return;
      }
      child.on("close", (code) => {
        settle(resolve, code);
      });
      child.on("error", (err) => {
        settle(reject, err instanceof Error ? err : new Error(String(err)));
      });
    });
  } catch (err) {
    // Flatten every failure mode into a rejection — never throw synchronously
    // out of the async function (it would still reject, but this keeps the
    // shape explicit and uniform) and never leave the promise unsettled.
    throw err instanceof Error ? err : new Error(String(err));
  }
}
