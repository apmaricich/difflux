/**
 * Form-answer sub-flow for the pending-request dialog (task #240).
 *
 * A form record (what OpenCode's `/api/session/<id>/form` surface carries — a
 * single titled form made up of a list of typed fields) is answered in a
 * nested sub-flow of the pending-request dialog: the dialog owns a unified
 * list of rows (permission records + form records), and Enter on a form row
 * drops the user into the answering view (stage "answer"). This module owns
 * everything about the answering view:
 *
 * - `sanitizeFormRecord(raw)` — the defensive normalize (drops malformed
 *   fields, keeps the id, normalizes options/minItems/maxItems/custom).
 * - `buildFormAnswerRows(form, fieldIndex, optionIndex)` — the ONE source of
 *   truth for the flat row list (field rows + the selected field's option
 *   rows + the custom pseudo-option row); used by both the formatter and the
 *   key handler for movement.
 * - `formatFormAnswerDialog(opts)` — a pure formatter (geometry clamped to
 *   the terminal, rows padded/truncated to the box width) mirroring
 *   formatPendingDialog. Never throws; malformed top-level input returns the
 *   zero-box sentinel.
 * - `renderFormAnswerDialog(opts)` — the pure write over the formatted box.
 * - `applyFormAnswerKey(state, key)` — the pure key handler (j/k/arrows
 *   move, space toggles/selects, Enter validates + submits, Esc backs to the
 *   list view, o opens opencode). Never throws.
 *
 * The factory (src/pending-request.js) owns the state machine and the reply
 * lifecycle; this module is pure — it never reads git state, the filesystem
 * or the terminal beyond the injected geometry, and never throws.
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { padLineToWidth, truncateLineToWidth } from "./terminal.js";

/** Minimum box width on normal terminals. */
const BOX_MIN_WIDTH = 20;

/** Width cap of the form-answer box. */
const BOX_MAX_WIDTH = 64;

/** Floor for the degenerate very-narrow box width. */
const BOX_MIN_CONTENT = 10;

/** Columns of chrome around the content: border + one padding column each side. */
const BOX_CHROME = 4;

/** Fixed dialog title (the form's own title is rendered dim beneath it). */
const TITLE_TEXT = "Questions";

/** Esc key forms, identical to the other dialogs. */
const ESC_FORMS = new Set(["\x1b", "\x1b[3~", "\x1b[27;2u"]);

/** Known field types; anything else normalizes to "unknown". */
const FIELD_TYPES = new Set(["string", "number", "integer", "boolean", "multiselect", "external"]);

/** Types that may carry option rows (string-with-options and multiselect). */
const OPTION_TYPES = new Set(["string", "multiselect"]);

/** Placeholder value of the custom pseudo-option row. */
const CUSTOM_PSEUDO_VALUE = "__custom__";

/** Default title applied when the raw record carries no usable title. */
const DEFAULT_TITLE = "Questions";

/** Answer summary for an unanswerable field. */
const UNAVAILABLE_SUMMARY = "(unavailable)";

/**
 * Truncate plain (non-ANSI) text to a visible width, keeping the tail and
 * prefixing an ellipsis. Mirrors the other dialogs' truncateTail.
 * @param {string} text - Visible text (no ANSI).
 * @param {number} width - Maximum visible width in columns.
 * @returns {string} Truncated text.
 */
function truncateTail(text, width) {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `…${text.slice(text.length - (width - 1))}`;
}

/**
 * Head-truncate plain (non-ANSI) text to a visible width, appending an
 * ellipsis. Used for the centered title.
 * @param {string} text - Visible text (no ANSI).
 * @param {number} width - Maximum visible width in columns.
 * @returns {string} Truncated text.
 */
function headTruncate(text, width) {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `${text.slice(0, width - 1)}…`;
}

/**
 * Normalize an arbitrary value to a finite non-negative integer (or null).
 * A finite number >= 0 is floored (fractional parts are discarded); anything
 * else — missing, non-numeric, negative, non-finite — becomes null. Never
 * throws.
 * @param {unknown} value - Raw value.
 * @returns {number|null} Finite integer >= 0, or null.
 */
function finiteNonNegInt(value) {
  if (value === null || value === undefined) return null;
  let n;
  if (typeof value === "number") {
    n = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    n = Number(value);
  } else {
    return null;
  }
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

/**
 * Sanitize a field title / description for display: single line, no ANSI, no
 * control characters. Never throws; returns "" for missing or blank input.
 * @param {unknown} value - Raw value.
 * @returns {string} Sanitized single-line text.
 */
function sanitizeText(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  return sanitizeForTerminal(trimmed).replace(/[\r\n]+/g, " ").trim();
}

/**
 * Sanitize one option entry. Keeps the value only when it is a non-empty
 * trimmed string (dropped otherwise), label falls back to the value, and
 * description is sanitized to a single line ("" when blank). Never throws.
 * @param {unknown} raw - Raw option entry.
 * @returns {{value: string, label: string, description: string}|null}
 */
function sanitizeOption(raw) {
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const valueRaw = typeof raw.value === "string"
      ? raw.value
      : (typeof raw.value === "number" || typeof raw.value === "boolean" ? String(raw.value) : "");
    const value = sanitizeText(valueRaw);
    if (!value) return null;
    const label = sanitizeText(raw.label) || value;
    const description = sanitizeText(raw.description);
    return { value, label, description };
  } catch {
    return null;
  }
}

/**
 * Sanitize one field entry. Drops the field when the record is not an object,
 * when it is hidden === true, or when it carries no usable key. Options are
 * normalized only for string-with-options and multiselect types (options are
 * dropped entirely for every other type, so a plain string has no options).
 * minItems/maxItems normalize to a finite integer >= 0 or null. Never throws.
 * @param {unknown} raw - Raw field entry.
 * @returns {{key: string, type: string, title: string, description: string, required: boolean, options: Array<{value: string, label: string, description: string}>, minItems: number|null, maxItems: number|null, custom: boolean}|null}
 */
function sanitizeField(raw) {
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (raw.hidden === true) return null;
    const key = sanitizeText(raw.key);
    if (!key) return null;
    const typeRaw = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
    const type = FIELD_TYPES.has(typeRaw) ? typeRaw : "unknown";
    const title = sanitizeText(raw.title);
    const description = sanitizeText(raw.description);
    const required = Boolean(raw.required);
    const options = [];
    if (OPTION_TYPES.has(type) && Array.isArray(raw.options)) {
      for (const rawOption of raw.options) {
        const clean = sanitizeOption(rawOption);
        if (clean) options.push(clean);
      }
    }
    return {
      key,
      type,
      title,
      description,
      required,
      options,
      minItems: finiteNonNegInt(raw.minItems),
      maxItems: finiteNonNegInt(raw.maxItems),
      custom: raw.custom === true,
    };
  } catch {
    return null;
  }
}

/**
 * Sanitize a raw form record for display and use. Never throws.
 *
 * Returns null when the record carries no usable id (the only case the
 * list-view formatter drops it). The title defaults to "Questions" and is
 * sanitized to a single line; fields that are not objects, missing a key,
 * or hidden === true are dropped. Each field is normalized (see sanitizeField).
 *
 * @param {unknown} raw - Raw form record.
 * @returns {{id: string, title: string, fields: Array<{key: string, type: string, title: string, description: string, required: boolean, options: Array<{value: string, label: string, description: string}>, minItems: number|null, maxItems: number|null, custom: boolean}>}|null}
 */
export function sanitizeFormRecord(raw) {
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const id = sanitizeText(raw.id);
    if (!id) return null;
    const rawTitle = typeof raw.title === "string" ? raw.title.trim() : "";
    const title = rawTitle ? sanitizeText(rawTitle) || DEFAULT_TITLE : DEFAULT_TITLE;
    const fields = [];
    if (Array.isArray(raw.fields)) {
      for (const rawField of raw.fields) {
        const clean = sanitizeField(rawField);
        if (clean) fields.push(clean);
      }
    }
    return { id, title, fields };
  } catch {
    return null;
  }
}

/**
 * Check whether a field can actually be answered (it carries option rows, or
 * a custom pseudo-option row). Plain string/number/integer/boolean and
 * external fields — and any other type without options — are unanswerable
 * and render as informational rows. Never throws.
 * @param {object} field - Sanitized field record.
 * @returns {boolean} True when option rows can be rendered for it.
 */
function isNavigableField(field) {
  try {
    if (!field || typeof field !== "object") return false;
    if (!Array.isArray(field.options) || field.options.length < 1) return field.custom === true;
    return true;
  } catch {
    return false;
  }
}

/**
 * Build the flat row list for the answering view, in render/movement order.
 * This is the ONE source of truth for the rows — the formatter renders from
 * it and the key handler moves from it.
 *
 * For every non-hidden field: `{type:"field", fieldIndex, field, navigable}`.
 * For the selected field (fieldIndex) with options: one
 * `{type:"option", fieldIndex, optionIndex: j, option}` row per option, in
 * option order. Plus, for the selected field with custom === true: one extra
 * `{type:"pseudo", fieldIndex, optionIndex: options.length, pseudo:"custom",
 * option:{value:"__custom__", label:"Custom…"}}` row — appended AFTER any
 * option rows (even when the field has no options, e.g. a custom-only
 * plain string).
 *
 * The optionIndex argument is retained for cursor consistency (the row list
 * is the same regardless of the cursor position on the selected field).
 * Never throws.
 *
 * @param {object|null} form - Sanitized form record (null/malformed → []).
 * @param {number} fieldIndex - Index of the selected field (clamped to the list).
 * @param {number} [optionIndex] - Cursor option index (not used by the row list).
 * @returns {Array<{type: "field"|"option"|"pseudo", fieldIndex: number, optionIndex?: number, field?: object, option?: {value: string, label: string, description: string}, pseudo?: string, navigable?: boolean}>}
 */
export function buildFormAnswerRows(form, fieldIndex, optionIndex = -1) {
  try {
    if (!form || typeof form !== "object" || !Array.isArray(form.fields)) return [];
    const fields = form.fields;
    let selected = Number.isFinite(Number(fieldIndex)) ? Math.floor(Number(fieldIndex)) : 0;
    selected = Math.max(0, Math.min(selected, Math.max(0, fields.length - 1)));
    const rows = [];
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (!field || typeof field !== "object") continue;
      const options = Array.isArray(field.options) ? field.options : [];
      const hasPseudo = field.custom === true;
      rows.push({ type: "field", fieldIndex: i, field, navigable: isNavigableField(field) });
      if (i === selected) {
        for (let j = 0; j < options.length; j++) {
          rows.push({ type: "option", fieldIndex: i, optionIndex: j, option: options[j] });
        }
        if (hasPseudo) {
          rows.push({
            type: "pseudo",
            fieldIndex: i,
            optionIndex: options.length,
            pseudo: "custom",
            option: { value: CUSTOM_PSEUDO_VALUE, label: "Custom…" },
          });
        }
      }
    }
    return rows;
  } catch {
    return [];
  }
}

/**
 * Current-cursor-vs-flat-row matcher. The cursor is on the field row when
 * optionIndex is -1 and on an option/pseudo row otherwise.
 * @param {object} row - A flat row descriptor from buildFormAnswerRows.
 * @param {number} fieldIndex - Cursor field index.
 * @param {number} optionIndex - Cursor option index (-1 for the field row).
 * @returns {boolean} True when this row is the cursor row.
 */
function rowMatchesCursor(row, fieldIndex, optionIndex) {
  if (!row || typeof row !== "object") return false;
  if (row.fieldIndex !== fieldIndex) return false;
  if (row.type === "field") return optionIndex === -1;
  return optionIndex === row.optionIndex;
}

/**
 * Clamp an option index for a field. Returns -1 for the field row, and a
 * value within [0, optionRows-1] otherwise. Degraded/out-of-range input
 * becomes -1 (the field row). Never throws.
 * @param {object} field - Sanitized field record.
 * @param {number} optionIndex - Candidate option index.
 * @returns {number} Clamped option index.
 */
function clampOptionIndex(field, optionIndex) {
  if (!field || typeof field !== "object") return -1;
  const options = Array.isArray(field.options) ? field.options : [];
  const hasPseudo = field.custom === true;
  const optionRows = options.length + (hasPseudo ? 1 : 0);
  const cap = Math.max(0, optionRows - 1);
  let index = Number.isFinite(Number(optionIndex)) ? Math.floor(Number(optionIndex)) : -1;
  if (index < -1) index = -1;
  if (index > cap) index = -1;
  if (optionRows === 0) index = -1;
  return index;
}

/**
 * Move the answer-view cursor by one row. Movement uses buildFormAnswerRows
 * as the single source of truth — the current row is located, then the next/
 * previous navigable row is taken (field rows of unanswerable fields are
 * skipped, so the cursor never lands on one). Clamped at both ends — no
 * wrap-around; at the edge the cursor stays put. Never throws.
 * @param {object} form - Sanitized form record.
 * @param {number} fieldIndex - Current field index.
 * @param {number} optionIndex - Current option index (-1 for the field row).
 * @param {"down"|"up"} dir - Movement direction.
 * @returns {{fieldIndex: number, optionIndex: number}}
 */
function moveCursor(form, fieldIndex, optionIndex, dir) {
  try {
    const fields = form && Array.isArray(form.fields) ? form.fields : [];
    if (fields.length === 0) return { fieldIndex: 0, optionIndex: -1 };
    let curField = Number.isFinite(Number(fieldIndex)) ? Math.floor(Number(fieldIndex)) : 0;
    curField = Math.max(0, Math.min(curField, fields.length - 1));
    const curFieldRecord = fields[curField];
    const curOptionIndex = clampOptionIndex(curFieldRecord, optionIndex);
    const rows = buildFormAnswerRows(form, curField, curOptionIndex);
    const currentIndex = rows.findIndex((row) => rowMatchesCursor(row, curField, curOptionIndex));
    let target = null;
    if (currentIndex < 0) {
      // Degraded state — snap the cursor onto the first navigable row.
      for (const row of rows) {
        if (row.type === "field" && !row.navigable) continue;
        target = row;
        break;
      }
    } else if (dir === "down") {
      for (let i = currentIndex + 1; i < rows.length; i++) {
        const row = rows[i];
        if (row.type === "field" && !row.navigable) continue;
        target = row;
        break;
      }
    } else {
      for (let i = currentIndex - 1; i >= 0; i--) {
        const row = rows[i];
        if (row.type === "field" && !row.navigable) continue;
        target = row;
        break;
      }
    }
    if (!target) return { fieldIndex: curField, optionIndex: curOptionIndex };
    if (target.type === "field") return { fieldIndex: target.fieldIndex, optionIndex: -1 };
    return { fieldIndex: target.fieldIndex, optionIndex: target.optionIndex };
  } catch {
    return { fieldIndex: 0, optionIndex: -1 };
  }
}

/**
 * Title to display for a field (falling back to the key). Never throws.
 * @param {object} field - Sanitized field record.
 * @returns {string} Trimmed title or key.
 */
function fieldTitle(field) {
  if (!field || typeof field !== "object") return "";
  return field.title || field.key || "";
}

/**
 * Validate the answers against a sanitized form, in the spec's rule order:
 * (missing required single-select / multiselect → multiselect minItems →
 * maxItems overflow → required unanswerable). Returns the error message to
 * render, or null when the answers are valid. Never throws.
 * @param {object} form - Sanitized form record.
 * @param {object} answers - Answer record ({key: string|string[]}).
 * @returns {string|null} Error message, or null when valid.
 */
function validateAnswers(form, answers) {
  try {
    const src = answers && typeof answers === "object" ? answers : {};
    const missing = [];
    const tooSmall = [];
    const tooBig = [];
    const unavailable = [];
    for (const field of form.fields) {
      if (!field || typeof field !== "object") continue;
      const optionBearing = Array.isArray(field.options) && field.options.length >= 1;
      const isMulti = field.type === "multiselect";
      const raw = src[field.key];
      const selection = isMulti
        ? (Array.isArray(raw) ? raw.filter((v) => typeof v === "string" && v.trim()) : (typeof raw === "string" && raw.trim() ? [raw.trim()] : []))
        : (typeof raw === "string" ? raw.trim() : "");
      const count = isMulti ? selection.length : (selection ? 1 : 0);
      // An unanswerable field is skipped by the answer checks below.
      if (!optionBearing) {
        if (field.required) unavailable.push(field);
        continue;
      }
      if (field.required && count === 0) {
        missing.push(field);
        continue;
      }
      if (field.required && isMulti && Number.isFinite(field.minItems) && count < field.minItems) {
        tooSmall.push(field);
      }
      if (Number.isFinite(field.maxItems) && count > field.maxItems) {
        tooBig.push(field);
      }
    }
    if (missing.length > 0) {
      return `Missing answers: ${missing.map((f) => fieldTitle(f)).join(", ")}`;
    }
    if (tooSmall.length > 0) {
      return `Select at least ${tooSmall[0].minItems} for ${fieldTitle(tooSmall[0])}`;
    }
    if (tooBig.length > 0) {
      const field = tooBig[0];
      return `Select at most ${field.maxItems} for ${fieldTitle(field)}`;
    }
    if (unavailable.length > 0) {
      return `Unavailable required field ('${fieldTitle(unavailable[0])}') — press o to open opencode`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Pure key handler for the answering sub-flow. Maps a raw key against the
 * dialog state and returns a NEW state object plus a semantic action. Never
 * throws.
 *
 * Rules:
 * - Closed: every key is ignored (returns { open: false, action: "none" }).
 * - While replying: every key is inert (all keys → "none").
 * - Esc and its alternate forms → "leave" (back to the list view — the draft
 *   answers are discarded by the factory).
 * - "o" → "openCode" (the factory fires the openCode hook and closes silently).
 * - j/k/arrow-down/arrow-up → move the cursor (field row ↔ option rows,
 *   clamped, skipping non-navigable field rows).
 * - Space → toggle/select an option on the cursor row: multiselect toggles
 *   the value in answers[key] (an empty array deletes the key); single-select
 *   replaces answers[key]; the custom pseudo-option row produces the
 *   "Custom input is unsupported" error and no state change; a field row is
 *   inert. A successful toggle clears the error slot.
 * - Enter → validate + submit. Validation failures carry the error message
 *   in the state and action "none" (the factory keeps the dialog open and
 *   does NOT reply). A valid payload carries replying: true and action
 *   "submit" (the factory performs the reply lifecycle).
 *
 * @param {object} state - Current answer-view state.
 * @param {string} key - Raw key string.
 * @returns {object} New state with an `action` in {"none"|"leave"|"submit"|"openCode"}.
 */
export function applyFormAnswerKey(state, key) {
  try {
    const s = state && typeof state === "object" ? state : {};
    if (!s.open) {
      return { ...s, open: false, action: "none" };
    }
    if (s.replying) {
      return { ...s, action: "none" };
    }
    const keyStr = typeof key === "string" ? key : "";
    if (ESC_FORMS.has(keyStr)) {
      return { ...s, action: "leave" };
    }
    if (keyStr === "o") {
      return { ...s, action: "openCode" };
    }
    const form = s.form && typeof s.form === "object" ? s.form : null;
    const fields = form && Array.isArray(form.fields) ? form.fields : [];

    if (keyStr === "j" || keyStr === "\x1b[B") {
      const next = moveCursor(form, s.fieldIndex, s.optionIndex, "down");
      return { ...s, fieldIndex: next.fieldIndex, optionIndex: next.optionIndex, action: "none" };
    }
    if (keyStr === "k" || keyStr === "\x1b[A") {
      const next = moveCursor(form, s.fieldIndex, s.optionIndex, "up");
      return { ...s, fieldIndex: next.fieldIndex, optionIndex: next.optionIndex, action: "none" };
    }

    if (keyStr === " ") {
      if (!form || fields.length === 0) return { ...s, action: "none" };
      const rawIndex = Number.isFinite(Number(s.fieldIndex)) ? Math.floor(Number(s.fieldIndex)) : 0;
      const curIndex = Math.max(0, Math.min(rawIndex, fields.length - 1));
      const field = fields[curIndex];
      if (!field) return { ...s, action: "none" };
      const optionIndex = clampOptionIndex(field, Number.isFinite(Number(s.optionIndex)) ? Math.floor(Number(s.optionIndex)) : -1);
      if (optionIndex === -1) {
        // Cursor is on the field row — space is inert (owned).
        return { ...s, action: "none" };
      }
      const options = Array.isArray(field.options) ? field.options : [];
      if (optionIndex >= options.length) {
        // The custom pseudo-option row — difflux cannot type into it.
        return {
          ...s,
          fieldIndex: curIndex,
          optionIndex,
          error: "Custom input is unsupported in difflux — press o to open opencode",
          action: "none",
        };
      }
      const option = options[optionIndex];
      if (!option) return { ...s, action: "none" };
      const answers = { ...(s.answers && typeof s.answers === "object" ? s.answers : {}) };
      if (field.type === "multiselect") {
        const current = Array.isArray(answers[field.key]) ? [...answers[field.key]] : [];
        const at = current.indexOf(option.value);
        if (at >= 0) {
          const next = current.filter((v) => v !== option.value);
          if (next.length === 0) delete answers[field.key];
          else answers[field.key] = next;
        } else {
          answers[field.key] = [...current, option.value];
        }
      } else {
        answers[field.key] = option.value;
      }
      return { ...s, fieldIndex: curIndex, optionIndex, answers, error: null, action: "none" };
    }

    if (keyStr === "\r" || keyStr === "\n") {
      if (!form || fields.length === 0) {
        // An empty form submits an empty answer (nothing to validate).
        return { ...s, error: null, replying: true, action: "submit" };
      }
      const error = validateAnswers(form, s.answers);
      if (error) {
        return { ...s, error, action: "none" };
      }
      return { ...s, error: null, replying: true, action: "submit" };
    }

    return { ...s, action: "none" };
  } catch {
    return {
      ...(state && typeof state === "object" ? state : {}),
      open: Boolean(state && typeof state === "object" && state.open),
      action: "none",
    };
  }
}

/**
 * Compute the flat-row window for the answering view: the row window includes
 * the cursor row and keeps the selection-centered offset. Never throws.
 * @param {Array} rows - Flat row list from buildFormAnswerRows.
 * @param {number} fieldIndex - Cursor field index.
 * @param {number} optionIndex - Cursor option index.
 * @param {number} budget - Maximum number of rows to render.
 * @returns {{windowStart: number, count: number}}
 */
function windowRows(rows, fieldIndex, optionIndex, budget) {
  try {
    if (!Array.isArray(rows) || rows.length === 0) return { windowStart: 0, count: 0 };
    const count = Math.max(1, Math.min(rows.length, Math.max(1, budget)));
    const cursorIndex = rows.findIndex((row) => rowMatchesCursor(row, fieldIndex, optionIndex));
    const anchor = cursorIndex >= 0 ? cursorIndex : 0;
    const windowStart = Math.max(0, Math.min(anchor - Math.floor(count / 2), rows.length - count)); // eslint-disable-line no-magic-numbers
    return { windowStart, count };
  } catch {
    return { windowStart: 0, count: 0 };
  }
}

/**
 * Build one field row's content: marker (`▸ ` cursor / `  ` / `! ` unanswerable)
 * + bold `* ` for required fields + title + dim `[tag]` (select/multi/info) +
 * answer summary. Plain text is tail-truncated with an ellipsis, the bold
 * `*` is re-embedded after the truncation pass (so it never gets cut), and
 * the row is styled (bold bright when cursor, dim otherwise). Never throws.
 * @param {object} field - Sanitized field record.
 * @param {boolean} isCursor - Whether this row is the cursor row.
 * @param {object} answers - Answer record.
 * @param {number} innerWidth - Usable inner width in columns.
 * @returns {string} Styled content.
 */
function formatFieldRow(field, isCursor, answers, innerWidth) {
  try {
    const navigable = isNavigableField(field);
    const options = Array.isArray(field.options) ? field.options : [];
    const isMulti = field.type === "multiselect";
    const raw = answers && typeof answers === "object" ? answers[field.key] : undefined;
    const title = fieldTitle(field);
    const tag = isMulti ? "multi" : (options.length >= 1 ? "select" : "info");
    const marker = navigable ? (isCursor ? "▸ " : "  ") : "! ";

    let summary;
    if (!navigable) {
      summary = UNAVAILABLE_SUMMARY;
    } else if (isMulti) {
      const arr = Array.isArray(raw) ? raw.filter((v) => typeof v === "string" && v.trim()) : [];
      summary = arr.length > 0 ? `(multi: ${arr.length})` : "(no answer)";
    } else {
      const value = typeof raw === "string" ? raw.trim() : "";
      summary = value ? `(answered: '${value}')` : "(no answer)";
    }

    // Plain body for the single-line tail-ellipsis truncation pass. The
    // bold `*` is re-embedded inside the styled row afterwards.
    const plain = `${marker}${field.required ? "* " : ""}${title} [${tag}] ${summary}`;
    const truncated = truncateTail(plain, innerWidth);
    if (isCursor) {
      // Cursor row: fully bold bright (the star inherits the bold).
      return `${ANSI.BOLD}${ANSI.FG_TEXT}${truncated}${ANSI.RESET}`;
    }
    if (field.required && truncated.length > marker.length && truncated.slice(marker.length, marker.length + 2).startsWith("*")) { // eslint-disable-line no-magic-numbers
      // Re-bold just the `*` inside the dim row (RESET would kill the dim).
      const starPos = marker.length;
      const restyled = `${ANSI.DIM}${truncated.slice(0, starPos)}${ANSI.BOLD}*${ANSI.RESET}${ANSI.DIM}${truncated.slice(starPos + 1)}${ANSI.RESET}`;
      return restyled;
    }
    return `${ANSI.DIM}${truncated}${ANSI.RESET}`;
  } catch {
    return "";
  }
}

/**
 * Build one option row's content (indented, below the selected field row).
 * The shape marker encodes selection: multiselect unchosen `○`, multiselect
 * chosen `●`, radio chosen `▸●`, radio unchosen `○`. The label — and the
 * value (in the dim tail) when it differs from the label — is shown,
 * tail-truncated. Never throws.
 * @param {object} row - Row descriptor from buildFormAnswerRows.
 * @param {object|null} field - Sanitized field record for the row.
 * @param {boolean} isCursor - Whether this row is the cursor row.
 * @param {object} answers - Answer record.
 * @param {number} innerWidth - Usable inner width in columns.
 * @returns {string} Styled content.
 */
function formatOptionRow(row, field, isCursor, answers, innerWidth) {
  try {
    const option = row && typeof row === "object" ? row.option : null;
    if (!option || typeof option !== "object") return "";
    const isMulti = field && field.type === "multiselect";
    const raw = answers && typeof answers === "object" && field ? answers[field.key] : undefined;
    const chosen = isMulti
      ? (Array.isArray(raw) && raw.includes(option.value))
      : raw === option.value;
    const shape = isMulti ? (chosen ? "●" : "○") : (chosen ? "▸●" : "○");
    const label = option.label || option.value || "";
    const valueSuffix = option.label && option.label !== option.value ? ` (${option.value})` : "";
    const plain = `  ${shape} ${label}${valueSuffix}`;
    const truncated = truncateTail(plain, innerWidth);
    return isCursor
      ? `${ANSI.BOLD}${ANSI.FG_TEXT}${truncated}${ANSI.RESET}`
      : `${ANSI.DIM}${truncated}${ANSI.RESET}`;
  } catch {
    return "";
  }
}

/**
 * Build the custom pseudo-option row (appended after the options of a
 * custom-flagged field). Plain dim row with a `○` shape — it is never
 * selectable (space on it errors with the custom-input hint). Never throws.
 * @param {object} row - Row descriptor from buildFormAnswerRows.
 * @param {boolean} isCursor - Whether this row is the cursor row.
 * @param {number} innerWidth - Usable inner width in columns.
 * @returns {string} Styled content.
 */
function formatPseudoRow(row, isCursor, innerWidth) {
  try {
    const option = row && typeof row === "object" ? row.option : null;
    const label = option && typeof option === "object" && typeof option.label === "string" ? option.label : "Custom…";
    const plain = `  ○ ${label}`;
    const truncated = truncateTail(plain, innerWidth);
    return isCursor
      ? `${ANSI.BOLD}${ANSI.FG_TEXT}${truncated}${ANSI.RESET}`
      : `${ANSI.DIM}${truncated}${ANSI.RESET}`;
  } catch {
    return "";
  }
}

/**
 * Pure form-answer dialog formatter. Mirrors formatPendingDialog: sanitizes
 * the inputs, computes the box geometry (clamped so the box never exceeds
 * the terminal bounds) and renders each box line as a plain string. ANSI
 * escapes inside the returned raw lines are allowed; the caller is
 * responsible for absolute-positioning the box on screen. Never throws;
 * returns the zero-box sentinel for top-level malformed input.
 *
 * Layout (rounded single-line dim borders): bold centered "Questions" title,
 * optional dim form-title row (omitted when the form carries no real title —
 * i.e. when it equals the default), one row per field in flat order (navigable
 * with a `▸ ` marker under the cursor or plain `  `, required fields marked
 * with a bold `*`, dim type tag after the title (`select`/`multi`/`info`),
 * answer summary right after — `(answered: 'Option A')` / `(multi: 2)` /
 * `(no answer)` / `(unavailable)`), the selected field's options beneath it
 * (indented, one row per option: `○` for multiselect-unchosen, `●` for
 * multiselect-chosen, `▸●` for the radio-chosen option, `○` for radio-
 * unchosen — label+value only, tail-truncated), a dim blank/error slot
 * (`Error: <msg>` in red when error, else blank), a dim hint row
 * ("j/k move · space select · Enter submit · o open opencode · Esc list",
 * truncated) and the bottom border. Unanswerable fields render as
 * informational rows: `! ` marker, dim everything, `(unavailable)` summary.
 * All lines are exactly `width` columns.
 *
 * @param {object|null} [rawOpts] - Dialog options (non-object input → zero box).
 * @param {object} [opts.form] - Sanitized form record.
 * @param {object} [opts.answers={}] - Answer record ({key: string|string[]}).
 * @param {number} [opts.fieldIndex=0] - Cursor field index (clamped).
 * @param {number} [opts.optionIndex=-1] - Cursor option index (-1 → the field row).
 * @param {string|null} [opts.error=null] - Error message to render.
 * @param {boolean} [opts.replying=false] - Whether a reply is in flight.
 * @param {number} [opts.cols=80] - Terminal width in columns.
 * @param {number} [opts.rows=24] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[]}}
 */
export function formatFormAnswerDialog(rawOpts) {
  try {
    if (!rawOpts || typeof rawOpts !== "object" || Array.isArray(rawOpts)) {
      return { lines: 0, width: 0, height: 0, top: 1, left: 0, rawLines: [] };
    }
    const opts = rawOpts;
    const { answers = {}, fieldIndex = 0, optionIndex = -1, error = null, replying = false } = opts;
    const colsN = Number.isFinite(Number(opts.cols)) ? Math.floor(Number(opts.cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(opts.rows)) ? Math.floor(Number(opts.rows)) : 24; // eslint-disable-line no-magic-numbers
    const isReplying = Boolean(replying);
    const safeError = error !== null && error !== undefined
      ? sanitizeForTerminal(String(error)).replace(/[\r\n]+/g, " ").trim()
      : "";

    // Defensive form record: a missing/malformed form renders a quiet empty-state box.
    const form = sanitizeFormRecord(opts.form);
    const fields = form && Array.isArray(form.fields) ? form.fields : [];

    // Cursor placement (clamped), kept in sync with buildFormAnswerRows.
    let curIndex = Number.isFinite(Number(fieldIndex)) ? Math.floor(Number(fieldIndex)) : 0;
    curIndex = Math.max(0, Math.min(curIndex, Math.max(0, fields.length - 1)));
    const curFieldRecord = fields[curIndex] ?? null;
    const curOptionIndex = curFieldRecord ? clampOptionIndex(curFieldRecord, optionIndex) : -1;

    // Box geometry: 64 columns by default, at least 20 columns on normal
    // terminals, shrunk for very small terminals so the box stays on screen.
    let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, colsN - 4)); // eslint-disable-line no-magic-numbers
    if (width > colsN - 2) { // eslint-disable-line no-magic-numbers
      width = Math.max(colsN - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
    }
    width = Math.min(width, colsN);
    const innerWidth = Math.max(0, width - BOX_CHROME);

    // Flat rows (the single source of truth for render AND movement).
    const rows = buildFormAnswerRows(form, curIndex, curOptionIndex);
    const len = rows.length;

    // The form-title row is dropped for tight budgets (like the detail row of
    // the list dialog). Fixed chrome: borders 2 + title 1 + error 1 + hint 1.
    const formTitle = form && form.title && form.title !== DEFAULT_TITLE ? form.title : "";
    let showTitleRow = formTitle.length > 0;
    const baseChrome = 5; // borders 2 + title 1 + error 1 + hint 1
    const chrome = baseChrome + (showTitleRow ? 1 : 0);
    let budget = rowsN - 2 - chrome; // eslint-disable-line no-magic-numbers
    if (budget < 1) {
      showTitleRow = false;
      budget = rowsN - 2 - baseChrome; // eslint-disable-line no-magic-numbers
    }
    const count = Math.max(1, Math.min(len, Math.max(1, budget)));
    const { windowStart } = windowRows(rows, curIndex, curOptionIndex, count);
    const windowed = rows.slice(windowStart, windowStart + count);

    // Center the box horizontally, clamping so it never leaves the screen.
    let left = Math.floor((colsN - width) / 2); // eslint-disable-line no-magic-numbers
    left = Math.max(0, Math.min(left, Math.max(0, colsN - width)));

    // Title row: "Questions", bold, centered, head-truncated.
    const titleRaw = headTruncate(TITLE_TEXT, innerWidth);
    const titlePad = Math.max(0, Math.floor((innerWidth - titleRaw.length) / 2)); // eslint-disable-line no-magic-numbers
    const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleRaw}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleRaw.length - titlePad))}`;

    // Dim form-title row (omitted when blank).
    const titleRowContent = showTitleRow ? `${ANSI.DIM}${truncateTail(formTitle, innerWidth)}${ANSI.RESET}` : "";

    // Hint row: dim key bindings ("Replying…" while a reply is in flight).
    const hintText = isReplying ? "Replying…" : "j/k move · space select · Enter submit · o open opencode · Esc list";
    const hintContent = `${ANSI.DIM}${headTruncate(hintText, innerWidth)}${ANSI.RESET}`;

    // Error slot: red "Error: <message>" when error, otherwise blank.
    const errorContent = safeError
      ? `${ANSI.RED}Error: ${truncateTail(safeError, Math.max(0, innerWidth - 7))}${ANSI.RESET}` // eslint-disable-line no-magic-numbers
      : "";

    // Body rows: the flat rows, windowed.
    const bodyLines = [];
    if (len === 0) {
      bodyLines.push({ content: `${ANSI.DIM}(no questions)${ANSI.RESET}` });
    } else {
      for (const row of windowed) {
        const isCursor = rowMatchesCursor(row, curIndex, curOptionIndex);
        const content = row.type === "field"
          ? formatFieldRow(row.field, isCursor, answers, innerWidth)
          : (row.type === "option" ? formatOptionRow(row, curFieldRecord, isCursor, answers, innerWidth) : formatPseudoRow(row, isCursor, innerWidth));
        bodyLines.push({ content });
      }
    }

    // Border lines: rounded single-line, dim-colored, kept within the box width.
    const border = (leftGlyph, rightGlyph) => `${ANSI.DIM}${leftGlyph}${"─".repeat(Math.max(0, width - 2))}${rightGlyph}${ANSI.RESET}`; // eslint-disable-line no-magic-numbers
    const topBorder = truncateLineToWidth(border("╭", "╮"), width);
    const bottomBorder = truncateLineToWidth(border("╰", "╯"), width);

    const row = (content) => `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(content, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;

    const rawLines = [padLineToWidth(topBorder, width), row(titleContent)];
    if (showTitleRow) {
      rawLines.push(row(titleRowContent));
    }
    for (const line of bodyLines) {
      rawLines.push(row(line.content));
    }
    rawLines.push(row(errorContent));
    rawLines.push(row(hintContent));
    rawLines.push(padLineToWidth(bottomBorder, width));

    // Clamp what remains to what fits the screen — the slice keeps the top
    // border and the title, whatever the "what fits" definition of the caller means.
    if (rawLines.length > rowsN) {
      rawLines.length = Math.max(1, rowsN);
    }

    const lines = rawLines.length;

    // Center the box vertically, clamping so it never leaves the screen.
    let top = Math.floor((rowsN - lines) / 2); // eslint-disable-line no-magic-numbers
    top = Math.max(1, Math.min(top, Math.max(1, rowsN - lines)));

    return {
      lines,
      width,
      height: lines,
      top,
      left,
      rawLines,
    };
  } catch {
    return { lines: 0, width: 0, height: 0, top: 1, left: 0, rawLines: [] };
  }
}

/**
 * Render a form-answer dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the frame); each box line is placed at its own top/left. The
 * cursor is NOT repositioned — the dialog has no input row, so the real
 * cursor must not sit inside the band. The screen is not cleared. Never throws.
 * @param {object} opts - Dialog options (see formatFormAnswerDialog).
 * @returns {void}
 */
export function renderFormAnswerDialog(opts = {}) {
  try {
    const dialog = formatFormAnswerDialog(opts);
    if (dialog.rawLines.length === 0) return;
    const out = [];
    for (let i = 0; i < dialog.rawLines.length; i++) {
      out.push(`\x1b[${dialog.top + 1 + i};${dialog.left + 1}H`);
      out.push(dialog.rawLines[i]);
    }
    process.stdout.write(out.join(""));
  } catch {
    // Rendering is best-effort — never throw from a dialog overlay.
  }
}
