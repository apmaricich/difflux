/**
 * Pending permission request dialog (task #240).
 *
 * Mirrors the existing dialog pattern (src/opencode-dialog.js — the attach
 * picker — and src/dialog.js — the commit dialog): a pure formatter
 * (formatPendingDialog) that sanitizes the inputs, computes the box geometry
 * (clamped so the box never exceeds the terminal bounds) and renders each
 * box line as a plain string, a pure key handler (applyPendingKey) and a
 * stateful factory (createPendingRequestDialog) that owns the dialog state
 * and the reply lifecycle.
 *
 * No top-level side effects: the CLI owns the wires (getRequests / reply /
 * render / showNotice / onSuccess / onCancel); this module renders only via
 * the caller's full render (frame + overlay) and never reads git state.
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { getTerminalDimensions, padLineToWidth, truncateLineToWidth } from "./terminal.js";

/** Width cap of the pending-request box. */
const BOX_MAX_WIDTH = 64;

/** Minimum box width on normal terminals. */
const BOX_MIN_WIDTH = 20;

/** Floor for the degenerate very-narrow box width. */
const BOX_MIN_CONTENT = 10;

/** Columns of chrome around the content: border + one padding column each side. */
const BOX_CHROME = 4;

/** Maximum number of request rows rendered at once. */
const MAX_VISIBLE = 6;

/** Title of the dialog. */
const TITLE_TEXT = "Permission request";

/** Esc key forms, identical to the other dialogs. */
const ESC_FORMS = new Set(["\x1b", "\x1b[3~", "\x1b[27;2u"]);

/**
 * Truncate plain (non-ANSI) text to a visible width, keeping the tail and
 * prefixing an ellipsis. Mirrors the commit dialog's truncateTail.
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
 * Sanitize a raw request record for display and use: keep the id (required —
 * records without one are dropped by the formatter), collapse newlines /
 * control characters into spaces and drop blanks. Never throws.
 * @param {unknown} raw - Raw request record.
 * @returns {{id: string, action: string, resources: string[], message: string}|null} Sanitized record, or null when it carries no id.
 */
function sanitizeRequest(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  const action = typeof raw.action === "string" && raw.action.trim()
    ? sanitizeForTerminal(raw.action).replace(/[\r\n]+/g, " ").trim()
    : "unknown";
  const resources = Array.isArray(raw.resources)
    ? raw.resources
      .filter((x) => typeof x === "string" && x.trim())
      .map((x) => sanitizeForTerminal(x).replace(/[\r\n]+/g, " ").trim())
      .filter((x) => x.length > 0)
    : [];
  const message = typeof raw.message === "string" && raw.message.trim()
    ? sanitizeForTerminal(raw.message).replace(/[\r\n]+/g, " ").trim()
    : "";
  return { id: raw.id, action, resources, message };
}

/**
 * Filter a snapshot to records carrying an id (string). Display sanitization
 * happens in the formatter; the factory keeps the raw records so a missing
 * action surfaces as "the request" in the notice. Never throws.
 * @param {unknown} snapshot - Raw snapshot (expected to be an array).
 * @returns {Array<{id: string, action?: unknown, resources?: unknown, message?: unknown}>}
 */
function filterRequestRecords(snapshot) {
  const list = Array.isArray(snapshot) ? snapshot : [];
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    if (typeof raw.id !== "string" || !raw.id.trim()) continue;
    out.push({ id: raw.id, action: raw.action, resources: raw.resources, message: raw.message });
  }
  return out;
}

/**
 * Sanitize a snapshot of request records, dropping malformed entries.
 * Never throws.
 * @param {unknown} snapshot - Raw snapshot (expected to be an array).
 * @returns {Array<{id: string, action: string, resources: string[], message: string}>}
 */
function sanitizeSnapshot(snapshot) {
  const list = Array.isArray(snapshot) ? snapshot : [];
  const out = [];
  for (const raw of list) {
    const clean = sanitizeRequest(raw);
    if (clean) out.push(clean);
  }
  return out;
}

/**
 * Sanitize a request action for a one-line notice. Never throws.
 * @param {unknown} value - Raw action.
 * @returns {string} Sanitized action, or "" when it is missing or blank.
 */
function sanitizeAction(value) {
  if (typeof value !== "string") return "";
  return sanitizeForTerminal(value).replace(/[\r\n]+/g, " ").trim();
}

/**
 * Pure pending-request dialog formatter. Mirrors formatCommitDialog: sanitizes
 * the inputs, computes the box geometry (clamped so the box never exceeds the
 * terminal bounds) and renders each box line as a plain string. ANSI escapes
 * inside the returned raw lines are allowed; the caller is responsible for
 * absolute-positioning the box on screen. Never throws.
 *
 * Layout (rounded single-line dim borders): bold centered "Permission request"
 * title, up to 6 request rows (a window centered on the selection when more
 * than 6 requests exist), the selected request's message in a dim detail row
 * (blank when there is none), a red "Error: <message>" row (blank when no
 * error), a dim hint row ("Replying…" while replying, otherwise the key
 * bindings) and the bottom border. The selected row renders bold bright with
 * a "▸ " prefix; unselected rows are dim with a two-space prefix. Row content
 * truncates to the inner width with a tail ellipsis.
 *
 * @param {object|null} [rawOpts] - Dialog options (non-object input is treated as {}).
 * @param {Array<{id: string, action?: string, resources?: string[], message?: string}>} [opts.requests] - Request records to list (malformed entries dropped).
 * @param {number} [opts.selectedIndex=0] - Selected request index (clamped to the list).
 * @param {string|null} [opts.error=null] - Error message to render (blank row when not set).
 * @param {boolean} [opts.replying=false] - Whether a reply is in flight (renders the "Replying…" hint).
 * @param {number} [opts.cols=80] - Terminal width in columns.
 * @param {number} [opts.rows=24] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[]}} Box geometry and rendered lines (each exactly `width` columns). No cursorCol — the dialog has no input row.
 */
export function formatPendingDialog(rawOpts = {}) {
  try {
    const opts = rawOpts && typeof rawOpts === "object" ? rawOpts : {};
    const { requests, selectedIndex, error = null, replying = false, cols = 80, rows = 24 } = opts; // eslint-disable-line no-magic-numbers
    const colsN = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24; // eslint-disable-line no-magic-numbers

    const safeError = error !== null && error !== undefined
      ? sanitizeForTerminal(String(error)).replace(/[\r\n]+/g, " ").trim()
      : "";
    const isReplying = Boolean(replying);

    // Defensive request list: ids required, anything malformed dropped.
    const valid = sanitizeSnapshot(requests);
    let index = Number(selectedIndex);
    if (!Number.isFinite(index)) index = 0;
    index = Math.max(0, Math.min(Math.floor(index), Math.max(0, valid.length - 1)));
    const selected = valid[index] ?? null;

    // Box width: 64 columns by default, at least 20 columns on normal
    // terminals, shrunk for very small terminals so the box stays on screen.
    let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, colsN - 4)); // eslint-disable-line no-magic-numbers
    if (width > colsN - 2) { // eslint-disable-line no-magic-numbers
      width = Math.max(colsN - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
    }
    width = Math.min(width, colsN);
    const innerWidth = Math.max(0, width - BOX_CHROME);

    // Request-row budget, clamped for very short terminals: fixed chrome is
    // borders + title + error + hint (5 rows without the detail row, 6 with).
    // If the detail row must go, visible rows shrink (min 1) to fit.
    const want = valid.length === 0 ? 1 : Math.min(valid.length, MAX_VISIBLE);
    const fixedWithDetail = 6; // borders 2 + title 1 + detail 1 + error 1 + hint 1
    const baseHeight = fixedWithDetail + want;
    let showDetail = true;
    let count = want;
    if (baseHeight > rowsN - 2) { // eslint-disable-line no-magic-numbers
      showDetail = false;
      const fixedWithoutDetail = 5; // borders 2 + title 1 + error 1 + hint 1
      const budget = rowsN - 2 - fixedWithoutDetail; // eslint-disable-line no-magic-numbers
      count = Math.max(1, Math.min(want, budget));
    }

    // Window of rows containing the selection (always includes it). For a
    // full 6-row window this is exactly max(0, min(index - 3, len - 6)); the
    // floor(count / 2) offset keeps the selection inside the window when the
    // row budget is clamped to fewer than 6 rows.
    let windowStart = 0;
    if (valid.length > count) {
      windowStart = Math.max(0, Math.min(index - Math.floor(count / 2), valid.length - count)); // eslint-disable-line no-magic-numbers
    }
    const windowRows = valid.slice(windowStart, windowStart + count);

    // Center the box horizontally, clamping so it never leaves the screen.
    let left = Math.floor((colsN - width) / 2); // eslint-disable-line no-magic-numbers
    left = Math.max(0, Math.min(left, Math.max(0, colsN - width)));

    // Title row: "Permission request", bold, centered, head-truncated.
    const titleRaw = headTruncate(TITLE_TEXT, innerWidth);
    const titlePad = Math.max(0, Math.floor((innerWidth - titleRaw.length) / 2)); // eslint-disable-line no-magic-numbers
    const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleRaw}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleRaw.length - titlePad))}`;

    // Hint row: dim key bindings ("Replying…" while a reply is in flight).
    const hintText = isReplying ? "Replying…" : "1/y once · 2/a always · 3/n reject · j/k move · Esc dismiss";
    const hintContent = `${ANSI.DIM}${hintText}${ANSI.RESET}`;

    // Blank/error slot: blank when no error, red "Error: <message>" on error.
    const errorContent = safeError
      ? `${ANSI.RED}Error: ${truncateTail(safeError, Math.max(0, innerWidth - 7))}${ANSI.RESET}` // eslint-disable-line no-magic-numbers
      : "";

    // Detail row: the SELECTED request's message, dim and tail-truncated.
    const detailText = selected && selected.message ? `"${selected.message}"` : "";
    const detailContent = showDetail && detailText
      ? `${ANSI.DIM}${truncateTail(detailText, innerWidth)}${ANSI.RESET}`
      : "";

    // Request rows: dim (unselected) or bold bright (selected), marker + content.
    const rows_ = [];
    if (valid.length === 0) {
      rows_.push({ content: `${ANSI.DIM}(no pending requests)${ANSI.RESET}` });
    } else {
      for (let i = 0; i < windowRows.length; i++) {
        const absolute = windowStart + i;
        const isSelected = absolute === index;
        const req = windowRows[i];
        const list = req.resources.join(", ");
        const content = truncateTail(`${req.action} · resources: [${list}]`, Math.max(0, innerWidth - 2)); // eslint-disable-line no-magic-numbers
        const marker = isSelected ? "▸ " : "  ";
        const rowText = `${marker}${content}`;
        if (isSelected) {
          rows_.push({ content: `${ANSI.BOLD}${ANSI.FG_TEXT}${rowText}${ANSI.RESET}` });
        } else {
          rows_.push({ content: `${ANSI.DIM}${rowText}${ANSI.RESET}` });
        }
      }
    }

    // Border lines: rounded single-line, dim-colored, kept within the box width.
    const border = (leftGlyph, rightGlyph) => `${ANSI.DIM}${leftGlyph}${"─".repeat(Math.max(0, width - 2))}${rightGlyph}${ANSI.RESET}`; // eslint-disable-line no-magic-numbers
    const topBorder = truncateLineToWidth(border("╭", "╮"), width);
    const bottomBorder = truncateLineToWidth(border("╰", "╯"), width);

    const row = (content) => `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(content, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;

    const rawLines = [
      padLineToWidth(topBorder, width),
      row(titleContent),
    ];

    for (const r of rows_) {
      rawLines.push(row(r.content));
    }

    if (showDetail) {
      rawLines.push(row(detailContent));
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
 * Render a pending-request dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the frame); each box line is placed at its own top/left. The
 * cursor is NOT repositioned — the box has no input row, so the real cursor
 * must not sit inside the band. The screen is not cleared. Never throws.
 * @param {object} opts - Dialog options (see formatPendingDialog).
 * @returns {void}
 */
export function renderPendingDialog(opts = {}) {
  try {
    const dialog = formatPendingDialog(opts);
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

/**
 * Pure pending-request dialog key handler. Maps a raw key against the dialog
 * state and returns a new state plus a semantic action. Never throws.
 *
 * Rules:
 * - Closed: every key is ignored (returns { open: false, action: "none" }) —
 *   the factory opens the dialog on "r", not this function.
 * - While replying: every key is ignored (all keys → "none").
 * - Esc and its alternate forms → "cancel".
 * - j/k/arrow-down/arrow-up → "move" (selectedIndex clamped to the list).
 * - "1" or "y" or Enter → "once"; "2" or "a" → "always"; "3" or "n" → "reject".
 * - Anything else → "none" (owned but inert). Error state keeps the same
 *   rules: j/k still move, Esc still cancels, the decision keys still act.
 *
 * @param {{open: boolean, requests?: Array, selectedIndex?: number, error?: string|null, replying?: boolean}} state - Current state.
 * @param {string} key - Raw key string.
 * @returns {{open: boolean, requests: Array, selectedIndex: number, error: string|null, replying: boolean, action: "none"|"cancel"|"move"|"once"|"always"|"reject"}}
 */
export function applyPendingKey(state, key) {
  try {
    const s = state && typeof state === "object" ? state : {};

    if (!s.open) {
      return { ...s, open: false, action: "none" };
    }

    const keyStr = typeof key === "string" ? key : "";

    // While replying, every key is inert.
    if (s.replying) {
      return { ...s, action: "none" };
    }

    if (ESC_FORMS.has(keyStr)) {
      return { ...s, open: false, action: "cancel" };
    }

    // j/k/arrows move the selection, clamped to the list bounds.
    const count = Array.isArray(s.requests) ? s.requests.length : 0;
    const index = Number.isFinite(Number(s.selectedIndex)) ? Math.floor(Number(s.selectedIndex)) : 0;
    const clamped = Math.max(0, Math.min(index, Math.max(0, count - 1)));
    if (keyStr === "j" || keyStr === "\x1b[B") {
      const next = Math.min(clamped + 1, Math.max(0, count - 1));
      return { ...s, selectedIndex: next, action: "move" };
    }
    if (keyStr === "k" || keyStr === "\x1b[A") {
      const next = Math.max(clamped - 1, 0);
      return { ...s, selectedIndex: next, action: "move" };
    }

    // Decision keys — they act in the error state too (the caller re-triggers).
    if (keyStr === "1" || keyStr === "y" || keyStr === "\r" || keyStr === "\n") {
      return { ...s, action: "once" };
    }
    if (keyStr === "2" || keyStr === "a") {
      return { ...s, action: "always" };
    }
    if (keyStr === "3" || keyStr === "n") {
      return { ...s, action: "reject" };
    }

    return { ...s, action: "none" };
  } catch {
    return { open: false, action: "none" };
  }
}

/**
 * Create and manage the pending-request dialog's session state.
 *
 * Owns the dialog state (open/requests/selectedIndex/error/replying) and
 * every interaction with the dialog: the open trigger ("r"), the key handler
 * (applyPendingKey), the reply lifecycle (fire-and-forget) and the overlay
 * rendering. The caller owns the full-screen render: this factory renders via
 * the injected `render` (which is expected to draw the frame and then call
 * `overlayRender()`), never via a direct full-screen redraw.
 *
 * The dialog opens on "r" — the only trigger — and only when the snapshot
 * carries at least one request record. While open, keys route through
 * applyPendingKey: Esc closes and cancels, j/k move, and the decision keys
 * fire the injected reply (fire-and-forget — the reply is never awaited in
 * handleKey). On success the dialog closes, a notice is shown and `onSuccess`
 * fires (the caller re-polls the snapshot); on failure the dialog stays open
 * in the error state with the reply retried via the decision keys.
 *
 * @param {object} options - Factory options.
 * @param {() => Promise<Array<{id: string, action?: string, resources?: string[], message?: string}>>|Array} [options.getRequests] - Fresh snapshot on each open (sync or async). Omitted → [].
 * @param {(args: {requestId: string, decision: "once"|"always"|"reject"}) => Promise<unknown>} [options.reply] - Injected reply seam (the caller wires this to replyToPermission). Omitted → a resolved no-op.
 * @param {() => void} options.render - The caller's full render (frame + overlay).
 * @param {(text: string) => void} [options.showNotice] - Bottom-bar notice hook (called on success).
 * @param {() => void} [options.onSuccess] - Optional hook fired once a reply succeeds (after the dialog closes and the notice shows). May be omitted.
 * @param {() => void} [options.onCancel] - Optional hook fired once on Esc-cancel. May be omitted.
 * @returns {{handleKey: (key: string) => Promise<boolean>, overlayRender: () => void, state: {open: boolean, requests: Array, selectedIndex: number, error: string|null, replying: boolean}}}
 */
export function createPendingRequestDialog({ getRequests, reply, render, showNotice, onSuccess, onCancel } = {}) {
  const doRender = typeof render === "function" ? render : () => {};
  const doShowNotice = typeof showNotice === "function" ? showNotice : () => {};
  const doOnSuccess = typeof onSuccess === "function" ? onSuccess : () => {};
  const doOnCancel = typeof onCancel === "function" ? onCancel : () => {};
  const doGetRequests = typeof getRequests === "function" ? getRequests : () => [];
  const doReply = typeof reply === "function" ? reply : async () => ({ ok: true });

  let state = { open: false, requests: [], selectedIndex: 0, error: null, replying: false };

  // Fire-and-forget reply lifecycle. Awaits the injected seam; on success
  // closes the dialog and shows the notice; on failure keeps the dialog open
  // in the error state. Never throws.
  async function runReply(decision, request) {
    const requestId = request && typeof request.id === "string" ? request.id : "";
    try {
      await doReply({ requestId, decision });
    } catch (err) {
      if (!state.open || !state.replying) return; // cancelled mid-flight — ignore the late failure
      const raw = err && typeof err.message === "string" && err.message ? err.message : "Unknown error";
      const message = sanitizeForTerminal(raw).replace(/[\r\n]+/g, " ").trim();
      state = { ...state, replying: false, error: message || "Unknown error" };
      doRender();
      return;
    }
    if (!state.open || !state.replying) return; // cancelled mid-flight — ignore the late response
    const action = sanitizeAction(request && typeof request === "object" ? request.action : "") || "the request";
    state = { open: false, requests: [], selectedIndex: 0, error: null, replying: false };
    doShowNotice(`Replied: ${decision} to ${action}`);
    try {
      doOnSuccess();
    } catch {
      // A throwing hook never breaks the dialog.
    }
    doRender();
  }

  // Route a key through the dialog. Returns true when the key was owned by
  // (or opened) the dialog — the caller must not fall through to the normal
  // key handlers. Never throws.
  async function handleKey(key) {
    try {
      const keyStr = typeof key === "string" ? key : "";

      // Closed: only "r" opens the dialog — and only with a non-empty snapshot.
      if (!state.open) {
        if (keyStr !== "r") return false;
        let snapshot;
        try {
          snapshot = await doGetRequests();
        } catch {
          snapshot = [];
        }
        const list = filterRequestRecords(snapshot);
        if (list.length === 0) return false;
        state = { open: true, requests: list, selectedIndex: 0, error: null, replying: false };
        doRender();
        return true;
      }

      const next = applyPendingKey(state, keyStr);

      if (next.action === "cancel") {
        state = { open: false, requests: [], selectedIndex: 0, error: null, replying: false };
        doRender();
        try {
          doOnCancel();
        } catch {
          // A throwing hook never breaks the dialog.
        }
        return true;
      }

      if (next.action === "move") {
        state = { ...state, selectedIndex: next.selectedIndex };
        doRender();
        return true;
      }

      if (next.action === "once" || next.action === "always" || next.action === "reject") {
        const request = Array.isArray(state.requests) ? state.requests[state.selectedIndex] : undefined;
        if (!request) return true; // nothing to reply to — owned but inert
        state = { ...state, replying: true, error: null };
        doRender();
        // Fire-and-forget: the reply updates the state when it lands.
        runReply(next.action, request);
        return true;
      }

      // "none" — owned but inert (e.g. Esc while replying, or an unmapped key).
      doRender();
      return true;
    } catch {
      // The dialog owns every key while open — never throw.
      return true;
    }
  }

  // Cursor visibility around the dialog, tracked so each transition is
  // written only on change. The session owns the hidden steady state; the
  // box has no input row, so the cursor must stay hidden while the dialog is
  // open. The flag starts visible (conservative) so the first ensureHidden()
  // writes the hide transition exactly once.
  let cursorVisible = true;

  function ensureHidden() {
    if (cursorVisible) {
      cursorVisible = false;
      process.stdout.write("\x1b[?25l");
    }
  }

  // Draw the dialog on top of the caller's frame, if it is open.
  function overlayRender() {
    try {
      if (!state.open) {
        ensureHidden();
        return;
      }
      ensureHidden();
      const dims = getTerminalDimensions();
      renderPendingDialog({
        requests: state.requests,
        selectedIndex: state.selectedIndex,
        error: state.error,
        replying: state.replying,
        cols: dims.cols,
        rows: dims.rows,
      });
    } catch {
      // Overlay rendering is best-effort.
    }
  }

  return {
    handleKey,
    overlayRender,
    get state() {
      return { ...state };
    },
  };
}
