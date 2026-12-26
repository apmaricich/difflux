/**
 * Keyboard-shortcuts dialog for Difflux (task #188).
 *
 * A read-only modal box listing the shortcuts available in the current mode
 * (the shared keys always, plus the current mode's section). It mirrors the
 * commit-dialog pattern: pure formatting (formatHelpDialog) plus the
 * absolute-positioned write (renderHelpDialog), a pure key handler
 * (applyHelpKey) and a stateful factory (createHelpDialog) with an injected
 * `render`.
 *
 * No top-level side effects: rendering flows through the caller's full render
 * (frame + overlay), never through a direct screen write. The dialog never
 * shows the cursor — the session owns the hidden steady state, like the picker.
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { getTerminalDimensions, lineVisibleWidth, truncateLineToWidth, padLineToWidth } from "./terminal.js";

/** Box width caps (columns). */
const BOX_MAX_WIDTH = 64;

/** Minimum box width on normal terminals (columns). */
const BOX_MIN_WIDTH = 24;

/** Floor for the degenerate very-narrow box width. */
const BOX_MIN_CONTENT = 10;

/** Columns of chrome around the content: a border column and a padding column each side. */
const BOX_SIDE_CHROME = 4;

/** Rows of chrome around the content: borders, title and hint. */
const BOX_CHROME_ROWS = 4;

/** Fixed key-column width (columns) — key text is left-aligned and padded to this. */
const KEY_COLUMN_WIDTH = 20;

/** Modes the dialog knows how to list. */
const MODES = ["nav", "select", "app"];

/* ------------------------------------------------------------------------ */
/* Content                                                                   */
/* ------------------------------------------------------------------------ */

/** Shared always-shown entries (every mode), in display order. */
const SHARED_ENTRIES = [
  { key: "?", action: "Toggle this dialog" },
  { key: "v", action: "Toggle select mode" },
  { key: "i", action: "Toggle app mode" },
  { key: "c", action: "Open the commit dialog" },
  { key: "r", action: "Respond to a pending permission request" },
  { key: "Esc", action: "Exit select/app (clear search in nav)" },
  { key: "q / Ctrl+C", action: "Quit" },
];

/** Mode-specific entries, in display order. */
const MODE_SECTIONS = {
  nav: {
    header: "NAV MODE",
    entries: [
      { key: "j/k/↑/↓", action: "Move cursor" },
      { key: "g/G", action: "First/last line" },
      { key: "Shift+J/Shift+K", action: "Next/prev file header (diff view)" },
      { key: "h/l", action: "Pan (Shift+H/L to edges)" },
      { key: "/", action: "Search (n/p step, Esc clear)" },
      { key: "a/A", action: "Stage file / stage all" },
      { key: "e", action: "Open file in editor" },
      { key: "m", action: "Send prompt" },
    ],
  },
  select: {
    header: "SELECT MODE",
    entries: [
      { key: "j/k/↑/↓", action: "Move cursor & extend selection" },
      { key: "g/G", action: "First/last line" },
      { key: "y", action: "Copy selection" },
      { key: "m", action: "Steer send (copies the selection)" },
    ],
  },
  app: {
    header: "APP MODE",
    entries: [
      { key: "a", action: "Open the attach picker (j/k move, Enter attach, n create new session, Esc cancel)" },
      { key: "o", action: "Launch opencode with the attached session" },
    ],
  },
};

/**
 * Build the plain-text content rows for a mode: the "SHARED" header and its
 * key/action lines, one blank separator row, the mode's dim header and its
 * key/action lines. Each row is kept ANSI-free (the formatter owns the
 * styling), and the array position is the row's index in the content list.
 * Unknown modes fall back to the nav section.
 * @param {string} mode - "nav" | "select" | "app".
 * @returns {Array<{kind: "header", text: string} | {kind: "key", key: string, action: string} | {kind: "blank"}>}
 */
function buildContent(mode) {
  const section = MODE_SECTIONS[MODES.includes(mode) ? mode : "nav"];
  const rows = [{ kind: "header", text: "SHARED" }];
  for (const entry of SHARED_ENTRIES) {
    rows.push({ kind: "key", key: entry.key, action: entry.action });
  }
  rows.push({ kind: "blank" });
  rows.push({ kind: "header", text: section.header });
  for (const entry of section.entries) {
    rows.push({ kind: "key", key: entry.key, action: entry.action });
  }
  return rows;
}

/**
 * Total number of content rows (section headers, blank separators and every
 * key/action line) for a mode, used to compute the max scroll offset.
 * Unknown modes fall back to the nav section.
 * @param {string} mode - "nav" | "select" | "app".
 * @returns {number} Content row count.
 */
export function contentRowCount(mode) {
  return buildContent(mode).length;
}

/* ------------------------------------------------------------------------ */
/* Pure key handler                                                          */
/* ------------------------------------------------------------------------ */

const ESC_KEYS = ["\x1b", "\x1b[3~", "\x1b[27;2u"];

/**
 * Pure help-dialog key handler. Maps a raw key against the dialog state and
 * returns the next state plus a semantic action. No I/O, timers, or reads.
 *
 * Rules:
 * - Closed: only "?" opens the dialog; every other key is ignored
 *   (returns { open: false, action: "none" }) — the caller owns the rest.
 * - Open: Esc variants / "?" / Enter (\r / \n) close the dialog (clearing
 *   the scroll offset). "j"/"\x1b[B" (Down) and "k"/"\x1b[A" (Up) scroll one
 *   row, clamped to [0, maxScroll]; "g" jumps to the top, "G" to the bottom
 *   (maxScroll). Every other key is ignored.
 *
 * @param {{open: boolean, scrollOffset: number}} state - Current dialog state.
 * @param {string} key - Raw key string.
 * @param {object} [opts] - Scroll bounds (default: maxScroll 0).
 * @param {number} [opts.maxScroll=0] - Maximum valid scroll offset (>= 0).
 * @returns {{state: {open: boolean, scrollOffset: number}, action: "none"|"open"|"close"|"scroll"}}
 */
export function applyHelpKey(state, key, opts = {}) {
  const s = state && typeof state === "object" ? state : {};
  const maxScroll = Number.isFinite(Number(opts?.maxScroll)) ? Math.max(0, Math.floor(Number(opts.maxScroll))) : 0;
  const currentOffset = Number.isFinite(Number(s.scrollOffset)) ? Math.max(0, Math.floor(Number(s.scrollOffset))) : 0;

  const clamp = (offset) => Math.max(0, Math.min(offset, maxScroll));

  if (!s.open) {
    if (key === "?") {
      return { state: { open: true, scrollOffset: 0 }, action: "open" };
    }
    return { state: { ...s }, action: "none" };
  }

  // Esc and its common alternate forms, "?" and Enter close the dialog.
  if (ESC_KEYS.includes(key) || key === "?" || key === "\r" || key === "\n") {
    return { state: { open: false, scrollOffset: 0 }, action: "close" };
  }

  if (key === "j" || key === "\x1b[B") {
    return { state: { open: true, scrollOffset: clamp(currentOffset + 1) }, action: "scroll" };
  }
  if (key === "k" || key === "\x1b[A") {
    return { state: { open: true, scrollOffset: clamp(currentOffset - 1) }, action: "scroll" };
  }
  if (key === "g") {
    return { state: { open: true, scrollOffset: 0 }, action: "scroll" };
  }
  if (key === "G") {
    return { state: { open: true, scrollOffset: clamp(maxScroll) }, action: "scroll" };
  }

  return { state: { open: true, scrollOffset: currentOffset }, action: "none" };
}

/* ------------------------------------------------------------------------ */
/* Pure formatter                                                            */
/* ------------------------------------------------------------------------ */

/**
 * Render one content row as plain-ish text: section headers are dim, blank
 * rows are empty, key rows are two-column (a bold key column left-aligned and
 * padded to KEY_COLUMN_WIDTH, then the plain action text). All text is
 * sanitized; the caller truncates the row to the inner width.
 * @param {{kind: string, text?: string, key?: string, action?: string}} row - Content row.
 * @returns {string} Styled row line (may carry ANSI escapes).
 */
function renderContentRow(row) {
  if (row.kind === "header") {
    return `${ANSI.DIM}${sanitizeForTerminal(row.text)}${ANSI.RESET}`;
  }
  if (row.kind === "blank") {
    return "";
  }
  const safeKey = truncateLineToWidth(sanitizeForTerminal(row.key), KEY_COLUMN_WIDTH);
  const safeAction = sanitizeForTerminal(row.action);
  const pad = " ".repeat(Math.max(0, KEY_COLUMN_WIDTH - lineVisibleWidth(safeKey)));
  const keyPart = `${ANSI.BOLD}${safeKey}${ANSI.RESET}`;
  return `${keyPart}${pad}${safeAction}`;
}

/**
 * Pure help-dialog formatter. Sanitizes the inputs, computes the box geometry
 * (clamped so the box never exceeds the terminal bounds) and renders each box
 * line as a plain string. ANSI escapes inside the returned raw lines are
 * allowed; the caller is responsible for absolute-positioning the box on
 * screen. Never throws.
 *
 * The title ("Keyboard shortcuts") and hint row are fixed chrome always
 * visible at the top/bottom of the box; the content rows (section headers,
 * key/action lines and the blank separator) are sliced to the visible window.
 * When the content exceeds the visible window the scroll offset is clamped to
 * [0, maxScroll] and the hint row shows "j/k scroll · Esc / ? to close";
 * otherwise it shows "Esc / ? to close".
 *
 * @param {object} [options] - Formatter options.
 * @param {"nav"|"select"|"app"} [options.mode="nav"] - Mode whose section to list (unknown values fall back to nav).
 * @param {number} [options.scrollOffset=0] - Content scroll offset (clamped to [0, maxScroll]).
 * @param {number} [options.cols=80] - Terminal width in columns.
 * @param {number} [options.rows=24] - Terminal height in rows.
 * @param {number} [options.maxScroll] - Max valid scroll offset; defaults to the geometry's own bound.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[]}} Box geometry and rendered lines.
 */
export function formatHelpDialog({ mode = "nav", scrollOffset = 0, cols = 80, rows = 24, maxScroll } = {}) { // eslint-disable-line no-magic-numbers
  try {
    const colsN = Number.isFinite(Number(cols)) ? Math.floor(Number(cols)) : 80; // eslint-disable-line no-magic-numbers
    const rowsN = Number.isFinite(Number(rows)) ? Math.floor(Number(rows)) : 24; // eslint-disable-line no-magic-numbers

    const safeMode = MODES.includes(mode) ? mode : "nav";
    const content = buildContent(safeMode);
    const contentRows = content.length;

    // Box width: 64 columns by default, at least 24 columns on normal
    // terminals, shrunk for very small terminals so the box stays on screen.
    let width = Math.min(BOX_MAX_WIDTH, Math.max(BOX_MIN_WIDTH, colsN - BOX_SIDE_CHROME));
    if (width > colsN - 2) { // eslint-disable-line no-magic-numbers
      width = Math.max(colsN - 2, BOX_MIN_CONTENT); // eslint-disable-line no-magic-numbers
    }
    width = Math.min(width, colsN);
    const innerWidth = Math.max(0, width - BOX_SIDE_CHROME);

    const height = Math.max(0, Math.min(contentRows + BOX_CHROME_ROWS, rowsN));
    if (height < BOX_CHROME_ROWS) {
      // Degenerate terminal — nothing renderable.
      return zeroGeometry();
    }
    const visibleRows = Math.max(0, height - BOX_CHROME_ROWS);
    const ownMaxScroll = Math.max(0, contentRows - visibleRows);
    const maxScrollGiven = Number.isFinite(Number(maxScroll)) ? Math.max(0, Math.floor(Number(maxScroll))) : ownMaxScroll;
    const clampedMaxScroll = Math.min(maxScrollGiven, ownMaxScroll);

    const offset = Number.isFinite(Number(scrollOffset)) ? Math.max(0, Math.floor(Number(scrollOffset))) : 0;
    const clampedOffset = Math.max(0, Math.min(offset, clampedMaxScroll));

    // Center the box on both axes, clamping so it never leaves the screen.
    let left = Math.floor((colsN - width) / 2); // eslint-disable-line no-magic-numbers
    left = Math.max(0, Math.min(left, Math.max(0, colsN - width)));
    let top = Math.floor((rowsN - height) / 2); // eslint-disable-line no-magic-numbers
    top = Math.max(0, Math.min(top, Math.max(0, rowsN - height)));

    // Title row: "Keyboard shortcuts" centered, bold.
    const titleText = "Keyboard shortcuts";
    const titlePad = Math.max(0, Math.floor((innerWidth - titleText.length) / 2)); // eslint-disable-line no-magic-numbers
    const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleText}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleText.length - titlePad))}`;

    // Hint row: dim key bindings. When the content exceeds the visible window
    // it doubles as a scroll hint.
    const overflow = contentRows > visibleRows;
    const hintText = overflow ? "j/k scroll · Esc / ? to close" : "Esc / ? to close";
    const hintContent = `${ANSI.DIM}${hintText}${ANSI.RESET}`;

    const border = (leftGlyph, rightGlyph) => `${ANSI.DIM}${leftGlyph}${"─".repeat(Math.max(0, width - 2))}${rightGlyph}${ANSI.RESET}`; // eslint-disable-line no-magic-numbers
    const topBorder = truncateLineToWidth(border("╭", "╮"), width);
    const bottomBorder = truncateLineToWidth(border("╰", "╯"), width);

    // Content rows: sliced to the visible window.
    const slice = content.slice(clampedOffset, clampedOffset + visibleRows);

    const rowLine = (content) => boxLine(content, innerWidth);

    const rawLines = [
      padLineToWidth(topBorder, width),
      padLineToWidth(rowLine(titleContent), width),
      ...slice.map((row) => padLineToWidth(rowLine(renderContentRow(row)), width)),
      padLineToWidth(rowLine(hintContent), width),
      padLineToWidth(bottomBorder, width),
    ];

    return {
      lines: rawLines.length,
      width,
      height,
      top,
      left,
      rawLines,
    };
  } catch {
    return zeroGeometry();
  }
}

/**
 * Wrap one inner row in the box: dim borders, one padding column each side,
 * the content hard-truncated and padded to the inner width.
 * @param {string} content - Styled content (may carry ANSI escapes).
 * @param {number} innerWidth - Inner content width in columns.
 * @returns {string} Bordered row line.
 */
function boxLine(content, innerWidth) {
  return `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(content, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`;
}

/**
 * Empty geometry returned on a degenerate terminal or an unexpected failure.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[]}}
 */
function zeroGeometry() {
  return { lines: 0, width: 0, height: 0, top: 0, left: 0, rawLines: [] };
}

/**
 * Render the help dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the watch frame) and leaves the cursor untouched — the session
 * owns the hidden steady state, like the picker. The screen is not cleared.
 * Never throws.
 * @param {object} options - Dialog options (see formatHelpDialog).
 * @returns {void}
 */
export function renderHelpDialog(options = {}) {
  try {
    const dialog = formatHelpDialog(options);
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

/* ------------------------------------------------------------------------ */
/* Stateful factory                                                          */
/* ------------------------------------------------------------------------ */

/**
 * Create and manage the help-dialog session state.
 *
 * Owns the dialog state (open/scrollOffset) and every interaction with it.
 * The caller owns the full-screen render: this factory renders via the
 * injected `render` (which is expected to draw the frame and then call
 * `overlayRender()`), never via a direct full-screen redraw.
 *
 * The factory never throws: getMode/render failures and malformed states are
 * swallowed (the dialog degrades to a no-op). While the dialog is open it
 * owns the whole keyboard — handleKey consumes every key (render + true)
 * and no key falls through to the normal chain, like the commit dialog in
 * src/dialog.js. Only when CLOSED, a key other than "?" (inert here) is not
 * consumed (false) and is left for the caller.
 *
 * @param {object} [options] - Factory options.
 * @param {() => void} [options.render] - The caller's full render (frame + overlay).
 * @param {() => string} [options.getMode] - Getter returning the current mode
 *   string ("nav" | "select" | "app"), read fresh at format time. Unknown or
 *   throwing values degrade to "nav".
 * @returns {{handleKey: (key: string) => Promise<boolean>, overlayRender: () => void, state: {open: boolean, scrollOffset: number}}}
 */
export function createHelpDialog({ render, getMode } = {}) {
  const doRender = typeof render === "function" ? render : () => {};

  let state = { open: false, scrollOffset: 0 };

  // Read the mode fresh at format time — the mode may change while the
  // dialog is open (the caller owns the switch).
  function currentMode() {
    try {
      const mode = typeof getMode === "function" ? getMode() : "nav";
      return MODES.includes(mode) ? mode : "nav";
    } catch {
      return "nav";
    }
  }

  // Visible content rows for the current terminal: rows minus the chrome
  // (borders, title, hint), clamped to the content size. Shared by the key
  // handler and the overlay render.
  function computeGeometry(mode) {
    const dims = getTerminalDimensions();
    const rows = Number.isFinite(Number(dims?.rows)) ? Math.floor(Number(dims.rows)) : 24; // eslint-disable-line no-magic-numbers
    const cols = Number.isFinite(Number(dims?.cols)) ? Math.floor(Number(dims.cols)) : 80; // eslint-disable-line no-magic-numbers
    const contentRows = contentRowCount(mode);
    const height = Math.max(0, Math.min(contentRows + BOX_CHROME_ROWS, rows));
    const visibleRows = Math.max(0, height - BOX_CHROME_ROWS);
    const maxScroll = Math.max(0, contentRows - visibleRows);
    return { dims: { cols, rows }, contentRows, visibleRows, maxScroll };
  }

  // Route a key through the dialog. Returns true when the key was owned by
  // (or opened) the dialog — the caller must not fall through to the normal
  // key handlers. Never throws. While the dialog is open it owns every key,
  // even inert ones: the modal must never pass a key on to the normal
  // chain (an unconsumed "q" would quit the app behind the dialog).
  async function handleKey(key) {
    try {
      const keyStr = typeof key === "string" ? key : "";
      const mode = currentMode();
      const { maxScroll } = computeGeometry(mode);
      const next = applyHelpKey(state, keyStr, { maxScroll });
      if (next.action === "open" || next.action === "close" || next.action === "scroll") {
        state = next.state;
        doRender();
        return true;
      }
      // Inert key, but the dialog is still open: the modal owns the key —
      // consume it (render + return true) without touching the offset, so
      // the key cannot fall through to the normal chain behind the dialog.
      if (next.state.open) {
        state = next.state;
        doRender();
        return true;
      }
      // Closed: not an "open" key — leave the key to the caller.
      return false;
    } catch {
      return false;
    }
  }

  // Draw the dialog on top of the caller's frame, if it is open. No cursor
  // show/hide — the cursor stays hidden (the session owns the steady state).
  function overlayRender() {
    try {
      if (!state.open) return;
      const mode = currentMode();
      const { dims, maxScroll } = computeGeometry(mode);
      renderHelpDialog({ mode, scrollOffset: state.scrollOffset, cols: dims.cols, rows: dims.rows, maxScroll });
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
