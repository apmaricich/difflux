/**
 * Opencode session picker dialog — the attach flow for app mode (task #183).
 *
 * Mirrors the commit-dialog pattern: pure formatting (formatOpencodeDialog)
 * plus the absolute-positioned write (renderOpencodeDialog), a pure key
 * handler (applyOpencodeKey) and a stateful factory (createOpencodePicker)
 * that fetches sessions on every open and owns the dialog's lifecycle.
 * The picker never reads the commit dialog or staging state.
 *
 * No top-level side effects: the CLI runs through the injected execImpl
 * (defaulting to the opencode CLI), and rendering flows through the caller's
 * full render (frame + overlay).
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { getTerminalDimensions, lineVisibleWidth, truncateLineToWidth, padLineToWidth } from "./terminal.js";
import { listSessions, sendPrompt, createOpencodeSession } from "./opencode.js";
import { copyText } from "./clipboard.js";

/** Width cap of the picker box. */
const BOX_MAX_WIDTH = 64;

/** Minimum content width of the box. */
const BOX_MIN_WIDTH = 24;

/** Floor for the degenerate very-narrow box width. */
const BOX_MIN_CONTENT = 10;

/** Columns of chrome around the content: border + one padding column each side. */
const BOX_CHROME = 4;

/** Visible width of the marker prefix ("▶ "/"● "/"  ") on a session row. */
const MARKER_PREFIX_CHARS = 2;

/** Maximum session rows rendered at once. */
const SESSION_ROW_CAP = 10;

/** Row count of the box chrome: top border + title + blank + hint + bottom border. */
const BOX_FIXED_ROWS = 5;

/**
 * Pure opencode-dialog key handler. Maps a raw key against the dialog state
 * and returns a new state plus a semantic action. Never throws.
 *
 * Rules:
 * - Closed: all keys ignored (returns { open: false, action: "none" }) — the
 *   factory opens the dialog on "a" or "o", not this function.
 * - Loading or creating: all keys ignored except Esc (cancel).
 * - Error: Esc (cancel), Enter (retry — re-create after a failed create, or
 *   re-fetch after a failed list fetch), everything else ignored.
 * - Ready: j/k/arrow-up/down (move sessionIndex, clamped), Enter (attach),
 *   "n" (create a new session — the factory fires the create flow),
 *   Esc (cancel), everything else ignored.
 *
 * @param {{open: boolean, loading: boolean, creating: boolean, sessions: Array<{id: string, title: string, updated: number, running: boolean}>, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null}} state - Current state.
 * @param {string} key - Raw key string.
 * @returns {{open: boolean, loading: boolean, creating: boolean, sessions: Array, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null, action: "none"|"cancel"|"retry"|"move"|"attach"|"create"}}
 */
export function applyOpencodeKey(state, key) {
  const s = state ?? { open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };

  if (!s.open) {
    return { open: false, action: "none" };
  }

  // Esc and its common alternate forms: cancel, clearing the state.
  const isEsc = key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u";

  // While loading or creating, only Esc cancels.
  if (s.loading || s.creating) {
    if (isEsc) {
      return { ...s, open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null, action: "cancel" };
    }
    return { ...s, action: "none" };
  }

  // While in error, only Esc cancels and Enter retries.
  if (s.error) {
    if (isEsc) {
      return { ...s, open: false, creating: false, error: null, sessions: [], sessionIndex: 0, attached: null, action: "cancel" };
    }
    if (key === "\r" || key === "\n") {
      return { ...s, action: "retry" };
    }
    return { ...s, action: "none" };
  }

  // While ready, "n" creates a new session — checked before the other ready-state branches (j/k/Enter/Esc unchanged).
  if (key === "n") {
    return { ...s, action: "create" };
  }

  // While ready: Esc cancels, Enter attaches, movement keys move the index.
  if (isEsc) {
    return { ...s, open: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null, action: "cancel" };
  }
  if (key === "\r" || key === "\n") {
    const hasSession = Array.isArray(s.sessions) && s.sessions.length > 0 && s.sessionIndex >= 0 && s.sessionIndex < s.sessions.length;
    if (hasSession) {
      return { ...s, action: "attach" };
    }
    return { ...s, action: "none" };
  }

  const count = Array.isArray(s.sessions) ? s.sessions.length : 0;
  if (key === "j" || key === "\x1b[B") {
    const next = Math.min(s.sessionIndex + 1, Math.max(0, count - 1));
    return { ...s, sessionIndex: next, action: "move" };
  }
  if (key === "k" || key === "\x1b[A") {
    const next = Math.max(s.sessionIndex - 1, 0);
    return { ...s, sessionIndex: next, action: "move" };
  }

  return { ...s, action: "none" };
}

/**
 * Sanitize a single session title for display.
 * @param {unknown} value - Raw title.
 * @returns {string} Sanitized title, or "(untitled)" when it is missing or blank.
 */
function sanitizeTitle(value) {
  if (typeof value !== "string") return "(untitled)";
  const cleaned = sanitizeForTerminal(value).replace(/[\r\n]+/g, " ").trim();
  return cleaned || "(untitled)";
}

/**
 * Build one session-prefix marker for a session row.
 * Running sessions show "▶ ", the attached session shows "● "; a session
 * that is both shows "▶ " (running wins). Others get two spaces so titles
 * align.
 * @param {{running?: boolean}} session - Session record.
 * @param {boolean} isAttached - Whether the session is the attached one.
 * @returns {string} Marker prefix.
 */
function markerFor(session, isAttached) {
  if (session && session.running) return "▶ ";
  if (isAttached) return "● ";
  return "  ";
}

/**
 * Truncate plain (non-ANSI) row content to a visible width, keeping the head
 * and appending an ellipsis. Mirrors the commit dialog's truncation style.
 * @param {string} text - Visible text (no ANSI).
 * @param {number} width - Maximum visible width in columns.
 * @returns {string} Truncated text.
 */
function truncateTitle(text, width) {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `${text.slice(0, width - 1)}…`;
}

/**
 * Pure opencode-dialog formatter. Mirrors formatCommitDialog: sanitizes the
 * inputs, computes the box geometry (clamped so the box never exceeds the
 * terminal bounds) and renders each box line as a plain string. ANSI escapes
 * inside the returned raw lines are allowed; the caller is responsible for
 * absolute-positioning the box on screen. In the ready state the box also
 * renders a dim "Press n to create a new session" line above the hint row
 * (hidden in the loading/creating/error states, where "n" is inert). Never throws.
 * @param {object|null} [rawOpts] - Dialog options (non-object input is treated as {}).
 * @param {Array<{id: string, title: string, updated: number, running: boolean}>} [options.sessions] - Sessions to list.
 * @param {number} [options.sessionIndex=0] - Selected session index (clamped to the list).
 * @param {boolean} [options.loading=false] - Whether sessions are loading.
 * @param {boolean} [options.creating=false] - Whether a new-session create is in flight (mirrors loading: one dim "Creating a session…" row and the "Esc to cancel" hint).
 * @param {string|null} [options.error=null] - Error message to render (takes precedence over the list).
 * @param {{id: string, title: string}|null} [options.attached=null] - The attached session (renders the ● marker).
 * @param {number} [options.cols=80] - Terminal width in columns.
 * @param {number} [options.rows=24] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[], cursorCol: number, cursorRowIndex: number}} Box geometry, rendered lines and the absolute 1-indexed cursor position.
 */
export function formatOpencodeDialog(rawOpts = {}) {
  try {
    const opts = rawOpts && typeof rawOpts === "object" ? rawOpts : {};
    const { sessions, sessionIndex, loading = false, creating = false, error = null, attached = null, cols = 80, rows = 24 } = opts; // eslint-disable-line no-magic-numbers
    const colsN = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24; // eslint-disable-line no-magic-numbers

    const safeError = error !== null && error !== undefined ? sanitizeForTerminal(String(error)).replace(/[\r\n]+/g, " ").trim() : "";
    const isLoading = Boolean(loading) && !safeError;
    const isCreating = Boolean(creating) && !safeError;
    const isError = Boolean(safeError);

    // Defensive session list: ids required, anything malformed dropped.
    const list = Array.isArray(sessions) ? sessions : [];
    const valid = list.filter((s) => s && typeof s === "object" && typeof s.id === "string" && s.id.trim());
    let index = Number(sessionIndex);
    if (!Number.isFinite(index)) index = 0;
    index = Math.max(0, Math.min(Math.floor(index), Math.max(0, valid.length - 1)));

    const attachedId = attached && typeof attached === "object" && typeof attached.id === "string" && attached.id.trim() ? attached.id : null;

    // Box width: 64 by default, at least 24 columns on normal terminals,
    // shrunk for very small terminals so the box stays on screen.
    let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, colsN - 4)); // eslint-disable-line no-magic-numbers
    if (width > colsN - 2) { // eslint-disable-line no-magic-numbers
      width = Math.max(colsN - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
    }
    width = Math.min(width, colsN);
    const innerWidth = Math.max(0, width - BOX_CHROME);

    // Rows rendered inside the box: title, session area, blank, the
    // new-session hint line (ready state only), hint. The session area shows
    // one dim status row while loading/empty, the red error row while in
    // error, or the session rows when ready.
    const sessionAreaRows = [];
    if (isLoading || isCreating) {
      sessionAreaRows.push({ text: isCreating ? "Creating a session…" : "Loading sessions…", kind: "dim" });
    } else if (isError) {
      // The error row is rendered in the blank/error slot below; no sessions.
      // The session area is empty.
    } else if (valid.length === 0) {
      sessionAreaRows.push({ text: "No sessions found", kind: "dim" });
    } else {
      const count = Math.min(valid.length, SESSION_ROW_CAP);
      for (let i = 0; i < count; i++) {
        sessionAreaRows.push({ text: valid[i], kind: "session", index: i });
      }
    }

    // The ready state offers session creation — a dim line telling the user
    // they can press "n". Not shown in loading/creating/error states (where
    // "n" is inert).
    const showCreateLine = !isError && !isLoading && !isCreating;
    const height = BOX_FIXED_ROWS + sessionAreaRows.length + (showCreateLine ? 1 : 0);

    // Center the box on both axes, clamping so it never leaves the screen.
    let left = Math.floor((colsN - width) / 2); // eslint-disable-line no-magic-numbers
    left = Math.max(0, Math.min(left, Math.max(0, colsN - width)));
    let top = Math.floor((rowsN - height) / 2); // eslint-disable-line no-magic-numbers
    top = Math.max(1, Math.min(top, Math.max(1, rowsN - height)));

    // Title row: "Sessions" centered, bold.
    const titleText = "Opencode Sessions";
    const titlePad = Math.max(0, Math.floor((innerWidth - titleText.length) / 2)); // eslint-disable-line no-magic-numbers
    const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleText}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleText.length - titlePad))}`;

    // Hint row: dim key bindings that match the current state.
    let hintText;
    if (isLoading || isCreating) {
      hintText = "Esc to cancel";
    } else if (isError) {
      hintText = "Enter to retry · Esc to cancel";
    } else if (valid.length === 0) {
      hintText = "Esc to cancel";
    } else {
      hintText = "j/k select · Enter to attach · Esc to cancel";
    }
    const hintContent = `${ANSI.DIM}${hintText}${ANSI.RESET}`;

    // Blank/error slot: blank when ready/loading/empty, red Error row on error.
    const errorContent = isError ? `${ANSI.RED}Error: ${sanitizeTitle(error)}${ANSI.RESET}` : "";

    // Build every box line.
    const border = (leftGlyph, rightGlyph) => `${ANSI.DIM}${leftGlyph}${"─".repeat(Math.max(0, width - 2))}${rightGlyph}${ANSI.RESET}`; // eslint-disable-line no-magic-numbers
    const topBorder = truncateLineToWidth(border("╭", "╮"), width);
    const bottomBorder = truncateLineToWidth(border("╰", "╯"), width);

    // The selected session row is the cursor row: rendered in reverse video.
    const cursorRowIndex = isError || isLoading || isCreating || valid.length === 0 ? 2 : 2 + index; // eslint-disable-line no-magic-numbers

    const rawLines = [
      padLineToWidth(topBorder, width),
      `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(titleContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    ];

    for (const row of sessionAreaRows) {
      let content;
      let prefixLen = 0;
      if (row.kind === "dim") {
        content = `${ANSI.DIM}${sanitizeTitle(row.text)}${ANSI.RESET}`;
      } else if (row.kind === "session") {
        const session = row.text;
        const isAttached = attachedId !== null && session.id === attachedId;
        const prefix = markerFor(session, isAttached);
        const title = sanitizeTitle(session.title);
        content = truncateTitle(`${prefix}${title}`, innerWidth);
        prefixLen = MARKER_PREFIX_CHARS; // the marker prefix stays un-reversed
      } else {
        content = "";
      }
      // Unknown kinds (e.g. "blank") render an empty row.
      content = truncateLineToWidth(content, innerWidth);
      const isCursor = rawLines.length === cursorRowIndex;
      if (isCursor) {
        // Reverse the padded content region from the title (or, for dim
        // rows, from the text start — no marker prefix) through the end of
        // the inner content area. The marker prefix, the borders and the
        // surrounding padding stay dim and un-reversed. Inner resets are
        // re-asserted after each one so the trailing padding stays reversed.
        const head = content.slice(0, prefixLen);
        const tail = content.slice(prefixLen);
        const wrapped = `${ANSI.REVERSE}${tail}`.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.REVERSE}`);
        const padding = Math.max(0, innerWidth - head.length - lineVisibleWidth(tail));
        const reversed = `${wrapped}${" ".repeat(padding)}${ANSI.RESET}`;
        const line = `${ANSI.DIM}│${ANSI.RESET} ${head}${reversed} ${ANSI.DIM}│${ANSI.RESET}`;
        rawLines.push(padLineToWidth(line, width));
      } else {
        const line = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(content, innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
        rawLines.push(padLineToWidth(line, width));
      }
    }

    // Blank/error row (blank when no error).
    const blankContent = errorContent ? truncateLineToWidth(errorContent, innerWidth) : "";
    const blankLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(blankContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
    rawLines.push(padLineToWidth(blankLine, width));

    // New-session line (ready state only): a small dim line telling the user
    // they can press "n" to create a new session. Mirrors the hint row's
    // shape; the hint row stays the line above the bottom border.
    if (showCreateLine) {
      const createContent = `${ANSI.DIM}Press n to create a new session${ANSI.RESET}`;
      const createLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(createContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
      rawLines.push(padLineToWidth(createLine, width));
    }

    // Hint row.
    const hintLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
    rawLines.push(padLineToWidth(hintLine, width));

    rawLines.push(padLineToWidth(bottomBorder, width));

    // Absolute 1-indexed cursor position on the session-index row: the box's
    // left edge (1-indexed: left + 1) plus the border glyph and the following
    // space (2 columns), plus the visible width of the truncated row content.
    const cursorRowContent = (() => {
      if (isCreating) {
        return "";
      }
      if (isError || isLoading || valid.length === 0) {
        const row = sessionAreaRows[0];
        return row && row.kind === "dim" ? row.text : "";
      }
      const session = valid[index];
      if (!session) return "";
      const isAttached = attachedId !== null && session.id === attachedId;
      const prefix = markerFor(session, isAttached);
      return truncateTitle(`${prefix}${sanitizeTitle(session.title)}`, innerWidth);
    })();
    const cursorCol = left + 3 + lineVisibleWidth(cursorRowContent); // eslint-disable-line no-magic-numbers

    return {
      lines: rawLines.length,
      width,
      height,
      top,
      left,
      rawLines,
      cursorCol,
      cursorRowIndex,
    };
  } catch {
    return {
      lines: 0,
      width: 0,
      height: 0,
      top: 1,
      left: 0,
      rawLines: [],
      cursorCol: 1,
      cursorRowIndex: 0,
    };
  }
}

/**
 * Render a centered opencode picker dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the frame); each box line is placed at its own top/left. The
 * cursor is NOT repositioned — the selected row is the visual indicator, so
 * the real cursor must not sit inside the band. The screen is not cleared.
 * Never throws.
 * @param {object} opts - Dialog options (see formatOpencodeDialog).
 * @returns {void}
 */
export function renderOpencodeDialog(opts = {}) {
  try {
    const dialog = formatOpencodeDialog(opts);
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
 * Create and manage the opencode picker's session state.
 *
 * Owns the picker state (open/loading/sessions/sessionIndex/error/attached)
 * and every interaction with the picker: the key handler, the fetch-on-open
 * lifecycle and the overlay rendering. The caller owns the full-screen
 * render: this factory renders via the injected `render` (which is expected
 * to draw the frame and then call `overlayRender()`), never via a direct
 * full-screen redraw.
 *
 * The dialog opens on "a" or "o" — the picker is mode-agnostic; the caller
 * gates the mode via `isEnabled`. The attached session is snapshotted from
 * `getAttached()` on every open (and retry) and is used to render the
 * attached marker in the list. The picker re-fetches sessions on every open
 * and never reads the commit dialog or staging state.
 *
 * @param {object} options - Factory options.
 * @param {string} options.currentDir - Working directory (client-side filter).
 * @param {() => void} options.render - The caller's full render (frame + overlay).
 * @param {() => boolean} options.isEnabled - Whether the picker may open (app mode only).
 * @param {() => {id: string, title: string}|null} options.getAttached - Current attached session (snapshotted on open).
 * @param {(session: {id: string, title: string}|null) => void} options.setAttached - Attach hook called on Enter (or on a successful "n" create).
 * @param {(text: string) => void} options.showNotice - Bottom-bar notice hook.
 * @param {(args: string[]) => Promise<string>} [options.execImpl] - Injectable exec for tests.
 * @param {() => void} [options.onSuccess] - Optional hook fired once an attach or create succeeds (after the attached session is set and the notice is shown). May be omitted.
 * @param {() => void} [options.onCancel] - Optional hook fired once the dialog is cancelled (Esc) while open. May be omitted.
 * @returns {{handleKey: (key: string) => Promise<boolean>, overlayRender: () => void, state: {open: boolean, loading: boolean, creating: boolean, sessions: Array, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null}}}
 */
export function createOpencodePicker({ currentDir, render, isEnabled, getAttached, setAttached, showNotice, execImpl, onSuccess, onCancel } = {}) {
  const doRender = typeof render === "function" ? render : () => {};
  const doShowNotice = typeof showNotice === "function" ? showNotice : () => {};
  const doSetAttached = typeof setAttached === "function" ? setAttached : () => {};
  const doOnSuccess = typeof onSuccess === "function" ? onSuccess : () => {};
  const doOnCancel = typeof onCancel === "function" ? onCancel : () => {};
  const getAttachedSnapshot = () => {
    try {
      if (typeof getAttached !== "function") return null;
      const attached = getAttached();
      if (attached && typeof attached === "object" && typeof attached.id === "string" && attached.id) {
        return { id: attached.id, title: typeof attached.title === "string" && attached.title.trim() ? attached.title : "(untitled)" };
      }
    } catch {
      // Ignore — the marker is best-effort.
    }
    return null;
  };

  let state = { open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };

  // Set when the last action was a failed create — the retry branch re-runs
  // the create (not the list fetch) when this is true. Reset on every fresh
  // open and on Esc-cancel. Never read outside the retry/create paths.
  let lastFailedCreate = false;

  // Fetch sessions and update the state. Never throws.
  async function fetchSessions() {
    try {
      const sessions = await listSessions({ directory: currentDir, limit: 10, execImpl });
      if (!state.open) return;
      const attached = getAttachedSnapshot();
      const list = Array.isArray(sessions) ? sessions : [];
      let sessionIndex = 0;
      if (attached) {
        const idx = list.findIndex((s) => s && s.id === attached.id);
        if (idx >= 0) {
          sessionIndex = idx;
        } else {
          const runningIdx = list.findIndex((s) => s && s.running);
          if (runningIdx >= 0) sessionIndex = runningIdx;
        }
      } else {
        const runningIdx = list.findIndex((s) => s && s.running);
        if (runningIdx >= 0) sessionIndex = runningIdx;
      }
      state = { open: true, loading: false, creating: false, sessions: list, sessionIndex, error: null, attached };
    } catch (err) {
      if (!state.open) return;
      const message = err && typeof err.message === "string" && err.message ? err.message : "Unknown error";
      state = { open: true, loading: false, creating: false, sessions: [], sessionIndex: 0, error: message, attached: getAttachedSnapshot() };
    }
    doRender();
  }

  // Open (or refresh) the dialog: loading state + fetch in-flight. Never throws.
  function openDialog() {
    lastFailedCreate = false;
    state = { open: true, loading: true, creating: false, sessions: [], sessionIndex: 0, error: null, attached: getAttachedSnapshot() };
    doRender();
    // Fire-and-forget: the fetch updates the state when it lands.
    fetchSessions();
  }

  // Create a new (untitled) session via the opencode CLI and attach it on
  // success — the dialog closes and onSuccess fires, exactly like a normal
  // attach. On failure the dialog stays open in the error state (the caller
  // retries the create via Enter). Fire-and-forget: the factory does NOT
  // await the create. Never throws.
  async function runCreate() {
    state = { ...state, creating: true, loading: false, error: null };
    doRender();
    let newSession;
    try {
      newSession = await createOpencodeSession({ directory: currentDir, execImpl });
    } catch (err) {
      if (!state.open || !state.creating) return; // cancelled mid-flight — ignore the late failure
      const message = err && typeof err.message === "string" && err.message ? err.message : "Failed to create session";
      lastFailedCreate = true;
      state = { ...state, creating: false, error: message };
      doRender();
      return;
    }
    if (!state.open || !state.creating) return; // cancelled mid-flight — ignore the late response
    state = { open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };
    doSetAttached({ id: newSession.id, title: newSession.title });
    doShowNotice(`Attached to ${newSession.title}`);
    try {
      doOnSuccess();
    } catch {
      // A throwing hook never breaks the dialog.
    }
    doRender();
  }

  async function handleKey(key) {
    try {
      const keyStr = typeof key === "string" ? key : "";

      // Closed: only "a" or "o" open the dialog — and only when enabled (app mode).
      if (!state.open) {
        if (keyStr !== "a" && keyStr !== "o") return false;
        if (typeof isEnabled !== "function" || !isEnabled()) return false;
        openDialog();
        return true;
      }

      const next = applyOpencodeKey(state, keyStr);
      if (next.action === "cancel") {
        lastFailedCreate = false;
        state = { open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };
        doRender();
        try {
          doOnCancel();
        } catch {
          // A throwing hook never breaks the dialog.
        }
        return true;
      }
      if (next.action === "retry") {
        if (lastFailedCreate) {
          // The error is from a failed create — re-create, not re-fetch.
          runCreate();
          return true;
        }
        // Re-fetch the session list.
        state = { open: true, loading: true, creating: false, sessions: [], sessionIndex: 0, error: null, attached: getAttachedSnapshot() };
        doRender();
        fetchSessions();
        return true;
      }
      if (next.action === "create") {
        // Create a new session and attach it — fire-and-forget (the factory
        // does not await the create).
        runCreate();
        return true;
      }
      if (next.action === "move") {
        state = { ...state, sessionIndex: next.sessionIndex };
        doRender();
        return true;
      }
      if (next.action === "attach") {
        const session = Array.isArray(state.sessions) ? state.sessions[state.sessionIndex] : undefined;
        state = { open: false, loading: false, creating: false, sessions: [], sessionIndex: 0, error: null, attached: null };
        if (session) {
          doSetAttached({ id: session.id, title: typeof session.title === "string" && session.title.trim() ? session.title : "(untitled)" });
          doShowNotice(`Attached to ${typeof session.title === "string" && session.title.trim() ? session.title : "(untitled)"}`);
          try {
            doOnSuccess();
          } catch {
            // A throwing hook never breaks the dialog.
          }
        }
        doRender();
        return true;
      }
      // "none" — owned but inert (e.g. a key while loading, or an unmapped key).
      doRender();
      return true;
    } catch {
      // The dialog owns every key while open — never throw.
      return true;
    }
  }

  // Cursor visibility around the dialog, tracked so each transition is
  // written only on change. The session owns the hidden steady state; the
  // picker's box has no input row, so the cursor must stay hidden while the
  // dialog is open. The flag starts visible (conservative) so the first
  // ensureHidden() writes the hide transition exactly once.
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
      renderOpencodeDialog({
        sessions: state.sessions,
        sessionIndex: state.sessionIndex,
        loading: state.loading,
        creating: state.creating,
        error: state.error,
        attached: state.attached,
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
      return { ...state, creating: state.creating };
    },
  };
}

/* ------------------------------------------------------------------------ */
/* Send dialog (task #184) — m in nav/select mode (text in nav, steer in     */
/* select). The "s" key is retired. Same pattern as before, separate from    */
/* the attach picker: pure formatter + pure key handler + factory,            */
/* mirroring the commit-dialog pattern.                                      */
/* ------------------------------------------------------------------------ */

/** Printable-key check (same rule as the commit dialog): no ESC, no control chars. */
const CONTROL_CHAR_LIMIT = 0x20;
const DELETE_CHAR_CODE = 0x7f;

function isPrintableKey(key) {
  if (!key || typeof key !== "string" || key.startsWith("\x1b")) return false;
  for (const ch of key) {
    const code = ch.codePointAt(0);
    if (code < CONTROL_CHAR_LIMIT || code === DELETE_CHAR_CODE) return false;
  }
  return true;
}

/* ------------------------------ key handler ---------------------------- */

/**
 * Pure send-dialog key handler (task #184). Maps a raw key against the send
 * state and returns the next state plus a semantic action. Never throws.
 *
 * Rules:
 * - Closed: all keys ignored (returns { open: false, action: "none" }) — the
 *   factory opens the dialog on "m", not this function.
 * - Pick phase, loading: only Esc cancels.
 * - Pick phase, error: Esc cancels, Enter retries the fetch (error →
 *   "retry-fetch"), everything else ignored.
 * - Pick phase, ready: Esc cancels; j/k/arrow-up/down move sessionIndex
 *   (clamped); Enter yields "confirm-pick" (moves to the message phase);
 *   everything else ignored.
 * - Message phase, sending: everything ignored.
 * - Message phase, Esc cancels; Enter yields "submit"; backspace drops the
 *   last character; printable keys append to the message (clearing error);
 *   everything else ignored.
 *
 * @param {object} state - Current send state (see createSendDialog).
 * @param {string} key - Raw key string.
 * @returns {{open: boolean, phase?: string, action: string, [key: string]: unknown}}
 */
export function applySendKey(state, key) {
  const s = state ?? { open: false, phase: "pick", loading: false, sessions: [], sessionIndex: 0, error: null, message: "", sending: false, attached: null, picked: null, flow: "text" };

  const isEsc = key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u";

  if (!s.open) {
    return { open: false, action: "none" };
  }

  // Message phase: sending owns all keys; Esc/Enter/backspace/typing/others.
  if (s.phase === "message") {
    if (s.sending) {
      return { ...s, action: "none" };
    }
    if (isEsc) {
      return { ...s, open: false, action: "cancel" };
    }
    if (key === "\r" || key === "\n") {
      return { ...s, action: "submit" };
    }
    if (key === "\x7f" || key === "\b") {
      return { ...s, message: (typeof s.message === "string" ? s.message : "").slice(0, -1), action: "none" };
    }
    if (isPrintableKey(key)) {
      return { ...s, message: `${typeof s.message === "string" ? s.message : ""}${key}`, error: null, action: "none" };
    }
    return { ...s, action: "none" };
  }

  // Pick phase.
  if (s.loading) {
    if (isEsc) {
      return { ...s, open: false, loading: false, sessions: [], sessionIndex: 0, error: null, picked: null, attached: null, action: "cancel" };
    }
    return { ...s, action: "none" };
  }

  if (s.error) {
    if (isEsc) {
      return { ...s, open: false, error: null, sessions: [], sessionIndex: 0, picked: null, attached: null, action: "cancel" };
    }
    if (key === "\r" || key === "\n") {
      return { ...s, action: "retry-fetch" };
    }
    return { ...s, action: "none" };
  }

  // Ready.
  if (isEsc) {
    return { ...s, open: false, sessions: [], sessionIndex: 0, error: null, picked: null, attached: null, action: "cancel" };
  }
  if (key === "\r" || key === "\n") {
    const hasSession = Array.isArray(s.sessions) && s.sessions.length > 0 && s.sessionIndex >= 0 && s.sessionIndex < s.sessions.length;
    if (hasSession) {
      return { ...s, action: "confirm-pick" };
    }
    return { ...s, action: "none" };
  }

  const count = Array.isArray(s.sessions) ? s.sessions.length : 0;
  if (key === "j" || key === "\x1b[B") {
    const next = Math.min(s.sessionIndex + 1, Math.max(0, count - 1));
    return { ...s, sessionIndex: next, action: "move" };
  }
  if (key === "k" || key === "\x1b[A") {
    const next = Math.max(s.sessionIndex - 1, 0);
    return { ...s, sessionIndex: next, action: "move" };
  }

  return { ...s, action: "none" };
}

/* ------------------------------ sent text ------------------------------ */

/**
 * Build the text sent to the session for a send flow.
 * - "text" (nav-mode m): the instruction verbatim (the caller passes the
 *   already sanitized, single-line instruction).
 * - "steer" (select-mode m): the instruction followed by a fenced code block
 *   carrying the ANSI-stripped selection (no language tag). When a file path
 *   is usable after sanitizing, a "File: <path>" line is inserted between the
 *   instruction and the fenced block; otherwise the file line is omitted.
 *
 * Pure and never throws.
 *
 * @param {"text"|"steer"} flow - Flow discriminator (nav-mode m → "text", select-mode m → "steer").
 * @param {string} instruction - Sanitized single-line instruction.
 * @param {string} selectionText - ANSI-stripped selection text (may be empty).
 * @param {string} [filePath] - Repo-relative path of the file the selection came from; omitted/blank when unknown.
 * @returns {string} The text to send.
 */
export function buildSendText(flow, instruction, selectionText, filePath) {
  const instr = typeof instruction === "string" ? instruction : "";
  if (flow === "steer") {
    const sel = typeof selectionText === "string" ? selectionText : "";
    const rawFile = typeof filePath === "string" ? filePath : "";
    const file = sanitizeForTerminal(String(rawFile)).replace(/[\r\n]+/g, " ").trim();
    if (file) {
      return `${instr}\n\nFile: ${file}\n\n\`\`\`\n${sel}\n\`\`\``;
    }
    return `${instr}\n\n\`\`\`\n${sel}\n\`\`\``;
  }
  return instr;
}

/* ------------------------------ formatter ---------------------------- */

/** Row count of the message-phase box: top border + title + input + blank + error + hint + bottom border. */
const SEND_BOX_HEIGHT = 7;

/**
 * Truncate plain (non-ANSI) text to a visible width, keeping the tail and
 * prefixing an ellipsis. Mirrors the commit dialog's truncateTail.
 * @param {string} text - Visible text (no ANSI).
 * @param {number} width - Maximum visible width in columns.
 * @returns {string} Truncated text.
 */
function truncateTailText(text, width) {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return `…${text.slice(text.length - (width - 1))}`;
}

/**
 * Width of the pick-phase/message-phase box (64 cap, at least 24, shrunk for
 * very narrow terminals so the box never leaves the screen).
 * @param {number} cols - Terminal width in columns (sanitized).
 * @returns {number} Box width in columns.
 */
function sendBoxWidth(cols) {
  let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, cols - 4)); // eslint-disable-line no-magic-numbers
  if (width > cols - 2) { // eslint-disable-line no-magic-numbers
    width = Math.max(cols - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
  }
  return Math.min(width, cols);
}

/**
 * Center a box on both axes, clamping so it never leaves the screen.
 * @param {number} cols - Terminal width in columns.
 * @param {number} rows - Terminal height in rows.
 * @param {number} width - Box width in columns.
 * @param {number} height - Box height in rows.
 * @returns {{top: number, left: number}} Top row (1-indexed) and left column (0-indexed).
 */
function centerBox(cols, rows, width, height) {
  let left = Math.floor((cols - width) / 2); // eslint-disable-line no-magic-numbers
  left = Math.max(0, Math.min(left, Math.max(0, cols - width)));
  let top = Math.floor((rows - height) / 2); // eslint-disable-line no-magic-numbers
  top = Math.max(1, Math.min(top, Math.max(1, rows - height)));
  return { top, left };
}

/**
 * Head-truncate plain (non-ANSI) text to a visible width, keeping the head and
 * appending an ellipsis. Mirrors the attach picker's truncateTitle.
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
 * Format the pick phase of the send dialog. Mirrors formatOpencodeDialog —
 * identical box geometry, session-row rendering (▶ running / ● attached /
 * two-space plain), reverse-video selected row starting at the title,
 * un-reversed borders, blank/error slot, rounded borders and the 64-col cap —
 * with the ready hint changed to "j/k select · Enter to continue · Esc to cancel".
 * @param {object} args - Inputs: sessions, sessionIndex, loading, error, attached, cols, rows.
 * @returns {object} The box descriptor (cursorCol/cursorRowIndex are 0 — cursor hidden).
 */
function formatSendPickPhase({ sessions, sessionIndex, loading = false, error = null, attached = null, cols, rows }) {
  const safeError = error !== null && error !== undefined ? sanitizeForTerminal(String(error)).replace(/[\r\n]+/g, " ").trim() : "";
  const isLoading = Boolean(loading) && !safeError;
  const isError = Boolean(safeError);

  // Defensive session list: ids required, anything malformed dropped.
  const list = Array.isArray(sessions) ? sessions : [];
  const valid = list.filter((s) => s && typeof s === "object" && typeof s.id === "string" && s.id.trim());
  let index = Number(sessionIndex);
  if (!Number.isFinite(index)) index = 0;
  index = Math.max(0, Math.min(Math.floor(index), Math.max(0, valid.length - 1)));

  const attachedId = attached && typeof attached === "object" && typeof attached.id === "string" && attached.id.trim() ? attached.id : null;

  const width = sendBoxWidth(cols);
  const innerWidth = Math.max(0, width - BOX_CHROME);

  const sessionAreaRows = [];
  if (isLoading) {
    sessionAreaRows.push({ text: "Loading sessions…", kind: "dim" });
  } else if (isError) {
    // The error row renders in the blank/error slot below; the area is empty.
  } else if (valid.length === 0) {
    sessionAreaRows.push({ text: "No sessions found", kind: "dim" });
  } else {
    const count = Math.min(valid.length, SESSION_ROW_CAP);
    for (let i = 0; i < count; i++) {
      sessionAreaRows.push({ text: valid[i], kind: "session", index: i });
    }
  }

  const height = BOX_FIXED_ROWS + sessionAreaRows.length;
  const { top, left } = centerBox(cols, rows, width, height);

  // Title row: bold centered "Opencode Sessions" (truncated with ellipsis).
  const titleText = "Opencode Sessions";
  const titleBudget = innerWidth;
  const titleRaw = headTruncate(titleText, titleBudget);
  const titlePad = Math.max(0, Math.floor((innerWidth - titleRaw.length) / 2)); // eslint-disable-line no-magic-numbers
  const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleRaw}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleRaw.length - titlePad))}`;

  // Hint row: dim key bindings that match the current state.
  let hintText;
  if (isLoading) {
    hintText = "Esc to cancel";
  } else if (isError) {
    hintText = "Enter to retry · Esc to cancel";
  } else if (valid.length === 0) {
    hintText = "Esc to cancel";
  } else {
    hintText = "j/k select · Enter to continue · Esc to cancel";
  }
  const hintContent = `${ANSI.DIM}${hintText}${ANSI.RESET}`;

  // Blank/error slot: blank when ready/loading/empty, red Error row on error.
  const errorContent = isError ? `${ANSI.RED}Error: ${sanitizeTitle(error)}${ANSI.RESET}` : "";

  const border = (leftGlyph, rightGlyph) => `${ANSI.DIM}${leftGlyph}${"─".repeat(Math.max(0, width - 2))}${rightGlyph}${ANSI.RESET}`; // eslint-disable-line no-magic-numbers
  const topBorder = truncateLineToWidth(border("╭", "╮"), width);
  const bottomBorder = truncateLineToWidth(border("╰", "╯"), width);

  // Internally driven cursor row (drives the reverse-video span); the RETURNED
  // cursorRowIndex/cursorCol are 0 — the real cursor is hidden in pick phase.
  const internalCursorRowIndex = isError || isLoading || valid.length === 0 ? 2 : 2 + index; // eslint-disable-line no-magic-numbers

  const rawLines = [
    padLineToWidth(topBorder, width),
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(titleContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
  ];

  for (const row of sessionAreaRows) {
    let content;
    let prefixLen = 0;
    if (row.kind === "dim") {
      content = `${ANSI.DIM}${sanitizeTitle(row.text)}${ANSI.RESET}`;
    } else if (row.kind === "session") {
      const session = row.text;
      const isAttached = attachedId !== null && session.id === attachedId;
      const prefix = markerFor(session, isAttached);
      const title = sanitizeTitle(session.title);
      content = truncateTitle(`${prefix}${title}`, innerWidth);
      prefixLen = MARKER_PREFIX_CHARS;
    } else {
      content = "";
    }
    content = truncateLineToWidth(content, innerWidth);
    const isCursor = rawLines.length === internalCursorRowIndex;
    if (isCursor) {
      const head = content.slice(0, prefixLen);
      const tail = content.slice(prefixLen);
      const wrapped = `${ANSI.REVERSE}${tail}`.replace(/\x1b\[0m/g, `\x1b[0m${ANSI.REVERSE}`);
      const padding = Math.max(0, innerWidth - head.length - lineVisibleWidth(tail));
      const reversed = `${wrapped}${" ".repeat(padding)}${ANSI.RESET}`;
      const line = `${ANSI.DIM}│${ANSI.RESET} ${head}${reversed} ${ANSI.DIM}│${ANSI.RESET}`;
      rawLines.push(padLineToWidth(line, width));
    } else {
      const line = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(content, innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
      rawLines.push(padLineToWidth(line, width));
    }
  }

  // Blank/error row (blank when no error).
  const blankContent = errorContent ? truncateLineToWidth(errorContent, innerWidth) : "";
  const blankLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(blankContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
  rawLines.push(padLineToWidth(blankLine, width));

  // Hint row.
  const hintLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
  rawLines.push(padLineToWidth(hintLine, width));

  rawLines.push(padLineToWidth(bottomBorder, width));

  return {
    lines: rawLines.length,
    width,
    height,
    top,
    left,
    rawLines,
    cursorCol: 0,
    cursorRowIndex: 0,
  };
}

/**
 * Format the message phase of the send dialog. Mirrors the commit dialog's
 * box (rounded single-line borders, 7 rows — 8 when a file is present,
 * min(64, cols-4), at least 24): bold centered "Send to <title>" title
 * (head-truncated with ellipsis), single-line input row rendering the typed
 * message (tail-truncated with ellipsis, plus a block cursor, or the dim
 * sending note), an optional dim "File: <path>" row (between the input row
 * and the blank/error slot), blank/error slot (red "Error: <msg>"), hint
 * row, and the block geometry clamped to the terminal. The real cursor is
 * positioned just past the rendered input content (absolute 1-indexed).
 * @param {object} args - Inputs: message, error, sending, picked, file, cols, rows.
 * @returns {object} The box descriptor.
 */
function formatSendMessagePhase({ message, error, sending = false, picked = null, file = null, cols, rows }) {
  const safeMessage = sanitizeForTerminal(String(message ?? "")).replace(/[\r\n]+/g, " ").trim();
  const safeError = error ? sanitizeForTerminal(String(error)).replace(/[\r\n]+/g, " ").trim() : "";
  const safeFile = typeof file === "string" && file.trim() ? sanitizeForTerminal(file).replace(/[\r\n]+/g, " ").trim() : "";
  const isSending = Boolean(sending) && !safeError;

  const width = sendBoxWidth(cols);
  const innerWidth = Math.max(0, width - BOX_CHROME);
  const height = SEND_BOX_HEIGHT + (safeFile ? 1 : 0);

  const { top, left } = centerBox(cols, rows, width, height);

  // Title row: "Send to <title>", bold, centered, head-truncated with ellipsis.
  const pickedTitle = picked && typeof picked === "object" ? sanitizeTitle(picked.title) : "(untitled)";
  const titleText = `Send to ${pickedTitle}`;
  const titleRaw = headTruncate(titleText, innerWidth);
  const titlePad = Math.max(0, Math.floor((innerWidth - titleRaw.length) / 2)); // eslint-disable-line no-magic-numbers
  const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleRaw}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleRaw.length - titlePad))}`;

  // Input row: label + tail-truncated message + block cursor (or the dim
  // sending note). The real cursor sits at the end of the rendered content.
  const label = "Message: ";
  const cursor = "█";
  let inputContent;
  if (isSending) {
    const note = `${ANSI.DIM}Sending…${ANSI.RESET}`;
    const noteVisible = "Sending…".length;
    const budget = Math.max(0, innerWidth - label.length - 1 - noteVisible);
    inputContent = `${label}${truncateTailText(safeMessage, budget)} ${note}`;
  } else {
    const budget = Math.max(0, innerWidth - label.length - 1);
    inputContent = `${label}${truncateTailText(safeMessage, budget)}${ANSI.BOLD}${cursor}${ANSI.RESET}`;
  }

  // Error slot: blank when idle, red "Error: <msg>" when error.
  let errorContent = "";
  if (safeError) {
    const errorPrefix = "Error: ";
    const errorBudget = Math.max(0, innerWidth - errorPrefix.length);
    errorContent = `${ANSI.RED}${errorPrefix}${truncateTailText(safeError, errorBudget)}${ANSI.RESET}`;
  }

  // Hint row: dim key bindings ("Sending…" while sending, retry hint on error).
  let hintText;
  if (isSending) {
    hintText = "Sending…";
  } else if (safeError) {
    hintText = "Enter to retry · Esc to cancel";
  } else {
    hintText = "Enter to send · Esc to cancel";
  }
  const hintContent = `${ANSI.DIM}${hintText}${ANSI.RESET}`;

  const topBorder = truncateLineToWidth(`${ANSI.DIM}╭${"─".repeat(Math.max(0, width - 2))}╮${ANSI.RESET}`, width); // eslint-disable-line no-magic-numbers
  const bottomBorder = truncateLineToWidth(`${ANSI.DIM}╰${"─".repeat(Math.max(0, width - 2))}╯${ANSI.RESET}`, width); // eslint-disable-line no-magic-numbers

  // File row: dim "File: <path>", padded/truncated like the other rows.
  // Rendered between the input row and the blank/error slot; the blank row
  // is pushed down when a file is present (7-row shape otherwise).
  const fileContent = safeFile ? `${ANSI.DIM}File: ${safeFile}${ANSI.RESET}` : "";

  const rawLines = [
    padLineToWidth(topBorder, width),
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(titleContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(inputContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
  ];
  if (safeFile) {
    rawLines.push(`${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(fileContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`);
  }
  rawLines.push(
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth("", innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(errorContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    padLineToWidth(bottomBorder, width),
  );

  // Absolute 1-indexed column the cursor lands on the input row (index 2) —
  // the box's left edge (1-indexed: left + 1) plus the border glyph and the
  // following space (2 columns), plus the visible width of the clipped input.
  const cursorRowIndex = 2;
  const cursorCol = left + 3 + lineVisibleWidth(truncateLineToWidth(inputContent, innerWidth)); // eslint-disable-line no-magic-numbers

  return {
    lines: rawLines.length,
    width,
    height,
    top,
    left,
    rawLines,
    cursorCol,
    cursorRowIndex,
  };
}

/**
 * Pure send-dialog formatter. Mirrors formatOpencodeDialog / formatCommitDialog:
 * sanitizes the inputs, computes the box geometry (clamped so the box never
 * exceeds the terminal bounds) and renders each box line as a plain string.
 * ANSI escapes inside the returned raw lines are allowed; the caller is
 * responsible for absolute-positioning the box on screen. Never throws.
 *
 * Pick phase (phase === "pick"): identical box geometry and row rendering to
 * the attach picker (title row, session rows with ▶ running marker and ●
 * attached marker, reverse-video selected row starting at the title,
 * borders un-reversed, blank/error slot, hint row, rounded borders, 64-col
 * cap), with the ready hint "j/k select · Enter to continue · Esc to cancel".
 * cursorCol/cursorRowIndex are 0 — the real cursor is hidden.
 *
 * Message phase (phase === "message"): commit-dialog-style box — bold centered
 * "Send to <picked title>" title, single-line input row rendering the typed
 * message (plain, clipped at the box width), an optional dim "File: <path>"
 * row (when rawOpts.file is usable), blank/error slot, dim hint row,
 * rounded single-line borders. cursorCol is the absolute 1-indexed column at
 * the end of the rendered input; cursorRowIndex is the input row index (2).
 *
 * @param {object} rawOpts - Dialog options.
 * @param {boolean} [rawOpts.open] - Whether the dialog is open (unused for layout).
 * @param {"pick"|"message"} [rawOpts.phase] - Phase discriminator (default "pick").
 * @param {Array} [rawOpts.sessions] - Sessions to list (pick phase).
 * @param {number} [rawOpts.sessionIndex=0] - Selected session index (clamped).
 * @param {boolean} [rawOpts.loading=false] - Whether sessions are loading (pick).
 * @param {string|null} [rawOpts.error=null] - Error message to render (takes precedence).
 * @param {boolean} [rawOpts.sending=false] - Whether a send is in flight (message).
 * @param {string} [rawOpts.message=""] - Typed message (message).
 * @param {{id: string, title: string}|null} [rawOpts.attached=null] - Attached marker (pick).
 * @param {{id: string, title: string}|null} [rawOpts.picked=null] - Picked session (message).
 * @param {string|null} [rawOpts.file=null] - Repo-relative path of the file the selection came from (message).
 * @param {number} [rawOpts.cols=80] - Terminal width in columns.
 * @param {number} [rawOpts.rows=24] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[], cursorCol: number, cursorRowIndex: number}}
 */
export function formatSendDialog(rawOpts = {}) {
  try {
    const opts = rawOpts && typeof rawOpts === "object" ? rawOpts : {};
    const {
      phase = "pick",
      loading = false,
      sessions,
      sessionIndex,
      error = null,
      message = "",
      sending = false,
      attached = null,
      picked = null,
      file = null,
      cols = 80, // eslint-disable-line no-magic-numbers
      rows = 24, // eslint-disable-line no-magic-numbers
    } = opts;
    const colsN = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24; // eslint-disable-line no-magic-numbers

    if (phase === "message") {
      return formatSendMessagePhase({ message, error, sending, picked, file, cols: colsN, rows: rowsN });
    }
    return formatSendPickPhase({ sessions, sessionIndex, loading, error, attached, cols: colsN, rows: rowsN });
  } catch {
    return {
      lines: 0,
      width: 0,
      height: 0,
      top: 1,
      left: 0,
      rawLines: [],
      cursorCol: 0,
      cursorRowIndex: 0,
    };
  }
}

/* ------------------------------- render ------------------------------ */

/**
 * Render a centered send dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the frame); each box line is placed at its own top/left. Pick phase
 * writes box lines only — no absolute position (the selected row is the visual
 * indicator and the real cursor is hidden by the overlay). Message phase also
 * places the real cursor just past the rendered input content (absolute
 * 1-indexed), like the commit dialog. The screen is not cleared.
 * Never throws.
 * @param {object} opts - Dialog options (see formatSendDialog).
 * @returns {void}
 */
export function renderSendDialog(opts = {}) {
  try {
    const phase = opts && typeof opts === "object" && opts.phase === "message" ? "message" : "pick";
    const dialog = formatSendDialog(opts);
    if (dialog.rawLines.length === 0) return;
    const out = [];
    for (let i = 0; i < dialog.rawLines.length; i++) {
      out.push(`\x1b[${dialog.top + 1 + i};${dialog.left + 1}H`);
      out.push(dialog.rawLines[i]);
    }
    if (phase === "message") {
      const row = Number.isFinite(Number(dialog.cursorRowIndex)) && dialog.cursorRowIndex >= 0 ? Math.floor(Number(dialog.cursorRowIndex)) : 2; // eslint-disable-line no-magic-numbers
      const col = Number.isFinite(Number(dialog.cursorCol)) && dialog.cursorCol > 0 ? Math.floor(Number(dialog.cursorCol)) : dialog.left + 3; // eslint-disable-line no-magic-numbers
      out.push(`\x1b[${dialog.top + 1 + row};${col}H`);
    }
    process.stdout.write(out.join(""));
  } catch {
    // Rendering is best-effort — never throw from a dialog overlay.
  }
}

/* ------------------------------ factory ------------------------------ */

const INITIAL_SEND_STATE = {
  open: false,
  phase: "pick",
  loading: false,
  sessions: [],
  sessionIndex: 0,
  error: null,
  message: "",
  sending: false,
  attached: null,
  picked: null,
  flow: "text",
  selectionText: "",
  file: null,
};

function freshSendState() {
  return { ...INITIAL_SEND_STATE, sessions: [] };
}

/**
 * Create and manage the send dialog's session state.
 *
 * Owns the send dialog state (open/phase/loading/sessions/sessionIndex/error/
 * message/sending/attached/picked/flow/selectionText/file) and every interaction
 * with the dialog: the key handler, the fetch-on-open lifecycle and the overlay
 * rendering. The caller owns the full-screen render: this factory renders via
 * the injected `render` (which is expected to draw the frame and then call
 * `overlayRender()`), never via a direct full-screen redraw.
 *
 * On "m": the dialog opens directly in the pick phase. In nav mode the
 * selection text is NOT read or copied, no notice is shown, and the flow is
 * "text" (as-is). In select mode the selection text is read via the injected
 * `getSelectionText` hook, copied to the clipboard via `copyImpl` (a failure
 * or a missing selection shows a bottom-bar notice and keeps the dialog
 * closed), and the dialog opens in the pick phase — flow "steer" (instruction
 * + fenced selection block). The selection text is captured at open and never
 * changes while the dialog is open. The "s" key is retired — it never opens
 * the dialog. The dialog re-fetches sessions on every open and never reads
 * the commit dialog, staging state, or the attach picker.
 *
 * Attached-session shortcut: when a session is already attached (the attach
 * picker set one via "a"), the dialog opens straight in the message phase
 * with that session pre-picked — no pick phase, no session list, no session
 * fetch. The nav branch passes the attached session as `picked` (flow "text",
 * empty selectionText, no copy, no notice); the select branch still reads,
 * copies and notices the selection first, then passes the attached session
 * as `picked` (flow "steer", selectionText = the selection). When nothing is
 * attached the current two-phase behavior is unchanged.
 *
 * @param {object} options - Factory options.
 * @param {string} options.currentDir - Working directory (client-side filter).
 * @param {() => void} options.render - The caller's full render (frame + overlay).
 * @param {() => boolean} options.isEnabled - Whether the "m" flow may open (nav + select modes; no selection required).
 * @param {() => boolean} [options.isSelectMode] - Whether the select-mode behavior may open (select mode only). Defaults to false (nav behavior).
 * @param {() => {id: string, title: string}|null} options.getAttached - Current attached session (snapshotted on open).
 * @param {() => {text: string, lineCount: number, file?: string|null}|null} options.getSelectionText - Injected hook: { text, lineCount, file? } or null (used by the select-mode "m" flow only). `file` is the repo-relative path of the file the selection came from (omitted/blank when unknown) — it is included in the state and passed to the steer-flow sent text.
 * @param {(text: string) => void} options.showNotice - Bottom-bar notice hook.
 * @param {(args: string[]) => Promise<string>} [options.execImpl] - Injectable exec for tests.
 * @param {(text: string) => Promise<{ok: boolean, error?: string}>} [options.copyImpl] - Injectable clipboard hook (defaults to the real copyText; used by the select-mode "m" flow only).
 * @param {() => void} [options.onSuccess] - Optional hook fired once the prompt is sent (after the "Sent to <title>" notice is shown). May be omitted.
 * @returns {{handleKey: (key: string) => Promise<boolean>, overlayRender: () => void, state: object}}
 */
export function createSendDialog({ currentDir, render, isEnabled, isSelectMode, getAttached, getSelectionText, showNotice, execImpl, copyImpl, onSuccess } = {}) {
  const doRender = typeof render === "function" ? render : () => {};
  const doShowNotice = typeof showNotice === "function" ? showNotice : () => {};
  const doIsEnabled = typeof isEnabled === "function" ? isEnabled : () => true;
  const doIsSelectMode = typeof isSelectMode === "function" ? isSelectMode : () => false;
  const doGetSelection = typeof getSelectionText === "function" ? getSelectionText : () => null;
  const doGetAttached = typeof getAttached === "function" ? getAttached : () => null;
  const doCopy = typeof copyImpl === "function" ? copyImpl : copyText;
  const doOnSuccess = typeof onSuccess === "function" ? onSuccess : () => {};

  let state = freshSendState();

  const getAttachedSnapshot = () => {
    try {
      const attached = doGetAttached();
      if (attached && typeof attached === "object" && typeof attached.id === "string" && attached.id) {
        return { id: attached.id, title: typeof attached.title === "string" && attached.title.trim() ? attached.title : "(untitled)" };
      }
    } catch {
      // Ignore — the marker is best-effort.
    }
    return null;
  };

  // Fetch sessions and update the state. Never throws.
  async function fetchSessions() {
    try {
      const sessions = await listSessions({ directory: currentDir, limit: 10, execImpl });
      if (!state.open) return;
      const attached = getAttachedSnapshot();
      const list = Array.isArray(sessions) ? sessions : [];
      let sessionIndex = 0;
      if (attached) {
        const idx = list.findIndex((s) => s && s.id === attached.id);
        if (idx >= 0) {
          sessionIndex = idx;
        } else {
          const runningIdx = list.findIndex((s) => s && s.running);
          if (runningIdx >= 0) sessionIndex = runningIdx;
        }
      } else {
        const runningIdx = list.findIndex((s) => s && s.running);
        if (runningIdx >= 0) sessionIndex = runningIdx;
      }
      state = { ...state, phase: "pick", loading: false, sessions: list, sessionIndex, error: null, attached };
    } catch (err) {
      if (!state.open) return;
      const message = err && typeof err.message === "string" && err.message ? err.message : "Unknown error";
      state = { ...state, phase: "pick", loading: false, sessions: [], sessionIndex: 0, error: message, attached: getAttachedSnapshot() };
    }
    doRender();
  }

  // Open the dialog. When `picked` is provided (an attached session), the
  // dialog opens straight in the message phase with that session pre-picked —
  // no pick phase, no session list, no fetch. Otherwise the dialog opens in
  // the pick phase with a loading state + fetch in-flight. Either way, `file`
  // (the repo-relative path the selection came from, or null when unknown) is
  // carried in the state and rendered/sent with the flow. Never throws.
  function openDialog({ flow, selectionText, picked, file }) {
    if (picked) {
      state = {
        open: true,
        phase: "message",
        loading: false,
        sessions: [],
        sessionIndex: 0,
        error: null,
        message: "",
        sending: false,
        attached: picked,
        picked,
        flow,
        selectionText,
        file: file ?? null,
      };
      doRender();
      return;
    }
    state = {
      open: true,
      phase: "pick",
      loading: true,
      sessions: [],
      sessionIndex: 0,
      error: null,
      message: "",
      sending: false,
      attached: getAttachedSnapshot(),
      picked: null,
      flow,
      selectionText,
      file: file ?? null,
    };
    doRender();
    // Fire-and-forget: the fetch updates the state when it lands.
    fetchSessions();
  }

  async function handleKey(key) {
    try {
      const keyStr = typeof key === "string" ? key : "";

      // Closed: only "m" opens the dialog (the "s" key is retired). Nav mode
      // opens directly (no selection, no copy, no notice, flow "text"); select
      // mode reads and copies the selection first (flow "steer"). When a
      // session is already attached the dialog opens straight in the message
      // phase with that session pre-picked — no pick phase, no session list,
      // no fetch.
      if (!state.open) {
        if (keyStr !== "m") return false;
        if (!doIsEnabled()) return false;
        const attached = getAttachedSnapshot();

        if (doIsSelectMode()) {
          // Read the selection (non-null/empty only) — the dialog copies it, then opens.
          let sel = null;
          try {
            sel = doGetSelection();
          } catch {
            sel = null;
          }
          if (!sel || typeof sel !== "object" || typeof sel.text !== "string" || !sel.text.trim()) {
            doShowNotice("No selection");
            return true;
          }

          // Copy the selection to the clipboard — same as the "y" flow.
          let result = null;
          try {
            result = await doCopy(sel.text);
          } catch (err) {
            result = { ok: false, error: err && err.message ? err.message : "unknown error" };
          }
          if (!result || result.ok !== true) {
            const message = (result && typeof result.error === "string" && result.error) || "unknown error";
            doShowNotice(`Copy failed: ${message}`);
            return true;
          }

          const count = Number.isFinite(Number(sel.lineCount)) ? Math.floor(Number(sel.lineCount)) : 0;
          doShowNotice(`Copied ${count} line${count === 1 ? "" : "s"}`);
          const file = sel && typeof sel.file === "string" && sel.file.trim() ? sel.file : null;
          openDialog({ flow: "steer", selectionText: sel.text, picked: attached, file });
          return true;
        }

        openDialog({ flow: "text", selectionText: "", picked: attached });
        return true;
      }

      const next = applySendKey(state, keyStr);
      const action = next && next.action ? next.action : "none";

      // Cancel: clear everything and close.
      if (action === "cancel") {
        state = freshSendState();
        doRender();
        return true;
      }

      // Retry-fetch: re-fetch with the same flow/selectionText (kept).
      if (action === "retry-fetch") {
        state = { ...state, phase: "pick", loading: true, sessions: [], sessionIndex: 0, error: null, attached: getAttachedSnapshot() };
        doRender();
        fetchSessions();
        return true;
      }

      // Apply the pure handler's state (message/sessionIndex/error land here).
      state = { ...state, ...next };
      delete state.action;

      if (action === "move") {
        doRender();
        return true;
      }

      // Confirm the pick: leave the loading/pick phase for the message phase.
      if (action === "confirm-pick") {
        const picked = Array.isArray(state.sessions) ? state.sessions[state.sessionIndex] : undefined;
        state = { ...state, phase: "message", loading: false, sending: false, error: null, message: "", picked: picked && typeof picked === "object" ? picked : null };
        doRender();
        return true;
      }

      // Submit: validate, then send.
      if (action === "submit") {
        const trimmed = sanitizeForTerminal(String(state.message ?? "")).replace(/[\r\n]+/g, " ").trim();
        if (!trimmed) {
          state = { ...state, error: "Message cannot be empty" };
          doRender();
          return true;
        }
        if (!state.picked || !state.picked.id) {
          state = { ...state, error: "No session selected" };
          doRender();
          return true;
        }
        const pickedTitle = typeof state.picked.title === "string" && state.picked.title.trim() ? state.picked.title : "(untitled)";
        const sendId = state.picked.id;
        const flow = state.flow;
        const selectionText = state.selectionText;
        const file = state.file;

        state = { ...state, sending: true, error: null };
        doRender();
        let failure = null;
        try {
          await sendPrompt(sendId, buildSendText(flow, trimmed, selectionText, file), { execImpl });
        } catch (err) {
          failure = err;
        }
        if (failure) {
          const message = failure && typeof failure.message === "string" && failure.message ? failure.message : "Send failed";
          state = { ...state, sending: false, error: message };
          doRender();
          return true;
        }

        state = freshSendState();
        doShowNotice(`Sent to ${pickedTitle}`);
        try {
          doOnSuccess();
        } catch {
          // A throwing hook never breaks the dialog.
        }
        doRender();
        return true;
      }

      // "none" — owned but inert (typing, backspace, movement in pick phase).
      doRender();
      return true;
    } catch {
      // The dialog owns every key while open — never throw.
      return true;
    }
  }

  // Cursor visibility around the dialog, tracked so each transition is
  // written only on change. The session owns the hidden steady state. Pick
  // phase hides the cursor (the selected row is the visual indicator); the
  // message phase shows it and places it at the end of the typed message
  // (renderSendDialog writes the absolute position).
  let cursorVisible = true;

  function ensureVisible() {
    if (!cursorVisible) {
      cursorVisible = true;
      process.stdout.write("\x1b[?25h");
    }
  }

  function ensureHidden() {
    if (cursorVisible) {
      cursorVisible = false;
      process.stdout.write("\x1b[?25l");
    }
  }

  function overlayRender() {
    try {
      if (!state.open) {
        ensureHidden();
        return;
      }
      const pickPhase = state.phase !== "message";
      if (pickPhase) {
        ensureHidden();
      } else {
        ensureVisible();
      }
      const dims = getTerminalDimensions();
      renderSendDialog({
        phase: state.phase,
        loading: state.loading,
        sessions: state.sessions,
        sessionIndex: state.sessionIndex,
        error: state.error,
        message: state.message,
        sending: state.sending,
        attached: state.attached,
        picked: state.picked,
        file: state.file,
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
      return {
        open: state.open,
        phase: state.phase,
        loading: state.loading,
        sessions: Array.isArray(state.sessions) ? [...state.sessions] : [],
        sessionIndex: state.sessionIndex,
        error: state.error,
        message: state.message,
        sending: state.sending,
        attached: state.attached ? { ...state.attached } : null,
        picked: state.picked ? { ...state.picked } : null,
        flow: state.flow,
        selectionText: state.selectionText,
        file: state.file ?? null,
      };
    },
  };
}
