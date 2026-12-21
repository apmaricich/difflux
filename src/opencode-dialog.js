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
import { listSessions } from "./opencode.js";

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
 *   factory opens the dialog on "o", not this function.
 * - Loading: all keys ignored except Esc (cancel).
 * - Error: Esc (cancel), Enter (retry), everything else ignored.
 * - Ready: j/k/arrow-up/down (move sessionIndex, clamped), Enter (attach),
 *   Esc (cancel), everything else ignored.
 *
 * @param {{open: boolean, loading: boolean, sessions: Array<{id: string, title: string, updated: number, running: boolean}>, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null}} state - Current state.
 * @param {string} key - Raw key string.
 * @returns {{open: boolean, loading: boolean, sessions: Array, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null, action: "none"|"cancel"|"retry"|"move"|"attach"}}
 */
export function applyOpencodeKey(state, key) {
  const s = state ?? { open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };

  if (!s.open) {
    return { open: false, action: "none" };
  }

  // Esc and its common alternate forms: cancel, clearing the state.
  const isEsc = key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u";

  // While loading, only Esc cancels.
  if (s.loading) {
    if (isEsc) {
      return { ...s, open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null, action: "cancel" };
    }
    return { ...s, action: "none" };
  }

  // While in error, only Esc cancels and Enter retries.
  if (s.error) {
    if (isEsc) {
      return { ...s, open: false, error: null, sessions: [], sessionIndex: 0, attached: null, action: "cancel" };
    }
    if (key === "\r" || key === "\n") {
      return { ...s, action: "retry" };
    }
    return { ...s, action: "none" };
  }

  // While ready: Esc cancels, Enter attaches, movement keys move the index.
  if (isEsc) {
    return { ...s, open: false, sessions: [], sessionIndex: 0, error: null, attached: null, action: "cancel" };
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
 * absolute-positioning the box on screen. Never throws.
 * @param {object|null} [rawOpts] - Dialog options (non-object input is treated as {}).
 * @param {Array<{id: string, title: string, updated: number, running: boolean}>} [options.sessions] - Sessions to list.
 * @param {number} [options.sessionIndex=0] - Selected session index (clamped to the list).
 * @param {boolean} [options.loading=false] - Whether sessions are loading.
 * @param {string|null} [options.error=null] - Error message to render (takes precedence over the list).
 * @param {{id: string, title: string}|null} [options.attached=null] - The attached session (renders the ● marker).
 * @param {number} [options.cols=80] - Terminal width in columns.
 * @param {number} [options.rows=24] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[], cursorCol: number, cursorRowIndex: number}} Box geometry, rendered lines and the absolute 1-indexed cursor position.
 */
export function formatOpencodeDialog(rawOpts = {}) {
  try {
    const opts = rawOpts && typeof rawOpts === "object" ? rawOpts : {};
    const { sessions, sessionIndex, loading = false, error = null, attached = null, cols = 80, rows = 24 } = opts; // eslint-disable-line no-magic-numbers
    const colsN = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24; // eslint-disable-line no-magic-numbers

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

    // Box width: 64 by default, at least 24 columns on normal terminals,
    // shrunk for very small terminals so the box stays on screen.
    let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, colsN - 4)); // eslint-disable-line no-magic-numbers
    if (width > colsN - 2) { // eslint-disable-line no-magic-numbers
      width = Math.max(colsN - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
    }
    width = Math.min(width, colsN);
    const innerWidth = Math.max(0, width - BOX_CHROME);

    // Rows rendered inside the box: title, session area, blank, hint.
    // The session area shows one dim status row while loading/empty, the
    // red error row while in error, or the session rows when ready.
    const sessionAreaRows = [];
    if (isLoading) {
      sessionAreaRows.push({ text: "Loading sessions…", kind: "dim" });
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

    const height = BOX_FIXED_ROWS + sessionAreaRows.length;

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
    if (isLoading) {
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
    const cursorRowIndex = isError || isLoading || valid.length === 0 ? 2 : 2 + index; // eslint-disable-line no-magic-numbers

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

    // Hint row.
    const hintLine = `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
    rawLines.push(padLineToWidth(hintLine, width));

    rawLines.push(padLineToWidth(bottomBorder, width));

    // Absolute 1-indexed cursor position on the session-index row: the box's
    // left edge (1-indexed: left + 1) plus the border glyph and the following
    // space (2 columns), plus the visible width of the truncated row content.
    const cursorRowContent = (() => {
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
 * The attached session is snapshotted from `getAttached()` on every open
 * (and retry) and is used to render the attached marker in the list. The
 * picker re-fetches sessions on every open and never reads the commit dialog
 * or staging state.
 *
 * @param {object} options - Factory options.
 * @param {string} options.currentDir - Working directory (client-side filter).
 * @param {() => void} options.render - The caller's full render (frame + overlay).
 * @param {() => boolean} options.isEnabled - Whether the picker may open (app mode only).
 * @param {() => {id: string, title: string}|null} options.getAttached - Current attached session (snapshotted on open).
 * @param {(session: {id: string, title: string}|null) => void} options.setAttached - Attach hook called on Enter.
 * @param {(text: string) => void} options.showNotice - Bottom-bar notice hook.
 * @param {(args: string[]) => Promise<string>} [options.execImpl] - Injectable exec for tests.
 * @returns {{handleKey: (key: string) => Promise<boolean>, overlayRender: () => void, state: {open: boolean, loading: boolean, sessions: Array, sessionIndex: number, error: string|null, attached: {id: string, title: string}|null}}}
 */
export function createOpencodePicker({ currentDir, render, isEnabled, getAttached, setAttached, showNotice, execImpl } = {}) {
  const doRender = typeof render === "function" ? render : () => {};
  const doShowNotice = typeof showNotice === "function" ? showNotice : () => {};
  const doSetAttached = typeof setAttached === "function" ? setAttached : () => {};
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

  let state = { open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };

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
      state = { open: true, loading: false, sessions: list, sessionIndex, error: null, attached };
    } catch (err) {
      if (!state.open) return;
      const message = err && typeof err.message === "string" && err.message ? err.message : "Unknown error";
      state = { open: true, loading: false, sessions: [], sessionIndex: 0, error: message, attached: getAttachedSnapshot() };
    }
    doRender();
  }

  // Open (or refresh) the dialog: loading state + fetch in-flight. Never throws.
  function openDialog() {
    state = { open: true, loading: true, sessions: [], sessionIndex: 0, error: null, attached: getAttachedSnapshot() };
    doRender();
    // Fire-and-forget: the fetch updates the state when it lands.
    fetchSessions();
  }

  async function handleKey(key) {
    try {
      const keyStr = typeof key === "string" ? key : "";

      // Closed: only "o" opens the dialog — and only when enabled (app mode).
      if (!state.open) {
        if (keyStr !== "o") return false;
        if (typeof isEnabled !== "function" || !isEnabled()) return false;
        openDialog();
        return true;
      }

      const next = applyOpencodeKey(state, keyStr);
      if (next.action === "cancel") {
        state = { open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };
        doRender();
        return true;
      }
      if (next.action === "retry") {
        // Re-fetch the session list.
        state = { open: true, loading: true, sessions: [], sessionIndex: 0, error: null, attached: getAttachedSnapshot() };
        doRender();
        fetchSessions();
        return true;
      }
      if (next.action === "move") {
        state = { ...state, sessionIndex: next.sessionIndex };
        doRender();
        return true;
      }
      if (next.action === "attach") {
        const session = Array.isArray(state.sessions) ? state.sessions[state.sessionIndex] : undefined;
        state = { open: false, loading: false, sessions: [], sessionIndex: 0, error: null, attached: null };
        if (session) {
          doSetAttached({ id: session.id, title: typeof session.title === "string" && session.title.trim() ? session.title : "(untitled)" });
          doShowNotice(`Attached to ${typeof session.title === "string" && session.title.trim() ? session.title : "(untitled)"}`);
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

  // Hide/show the real cursor around the dialog. The box's reverse-video row
  // is the visual indicator, so the blinking block must never sit inside the
  // band. State transitions are written only on change; a closed dialog keeps
  // the cursor visible.
  let cursorHidden = false;

  // Draw the dialog on top of the caller's frame, if it is open.
  function overlayRender() {
    try {
      if (!state.open) {
        // The dialog is closed — the real cursor must be visible again.
        if (cursorHidden) {
          cursorHidden = false;
          process.stdout.write("\x1b[?25h");
        }
        return;
      }
      if (!cursorHidden) {
        cursorHidden = true;
        process.stdout.write("\x1b[?25l");
      }
      const dims = getTerminalDimensions();
      renderOpencodeDialog({
        sessions: state.sessions,
        sessionIndex: state.sessionIndex,
        loading: state.loading,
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
      return { ...state };
    },
  };
}
