/**
 * Commit dialog for Difflux.
 * Renders the centered commit-message dialog (pure formatting plus the
 * absolute-positioned write), handles the dialog's keyboard input, and
 * owns the dialog's session state (open/message/error/committing/staged)
 * for watch-mode sessions via createCommitDialog.
 */

import { ANSI } from "./constants.js";
import { sanitizeForTerminal } from "./format.js";
import { getTerminalDimensions, lineVisibleWidth, truncateLineToWidth, padLineToWidth } from "./terminal.js";
import { hasStagedChanges, commitChanges } from "./git.js";

/**
 * Box height of the commit dialog: top border, title, input row, blank,
 * error row, hint row, bottom border.
 */
const DIALOG_HEIGHT = 7;  

/**
 * Inner content width of the dialog box (border plus one padding column on
 * each side).
 * @param {number} width - Total box width in columns.
 * @returns {number} Visible columns of dialog content.
 */
function dialogInnerWidth(width) {
  return Math.max(0, width - 4); // eslint-disable-line no-magic-numbers
}

/**
 * Truncate a plain (non-ANSI) line to a visible width, keeping the tail and
 * prefixing an ellipsis.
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
 * Check whether a key string consists only of printable characters.
 * Escape sequences (starting with ESC) are not printable; control characters
 * (code < 0x20 or 0x7f) are not printable either.
 * @param {string} key - Raw key string.
 * @returns {boolean}
 */
const CONTROL_CHAR_LIMIT = 0x20; // control characters are code < 0x20
const DELETE_CHAR_CODE = 0x7f;

function isPrintableKey(key) {
  if (!key || key.startsWith("\x1b")) return false;
  for (const ch of key) {
    const code = ch.codePointAt(0);
    if (code < CONTROL_CHAR_LIMIT || code === DELETE_CHAR_CODE) return false;
  }
  return true;
}

/**
 * Pure commit-dialog key handler. Maps a raw key (the result of
 * `data.toString()`) against the dialog state and returns the next state plus
 * a semantic action. No I/O, timers, or git calls happen here.
 * @param {{open: boolean, message: string, error: string|null, committing: boolean, staged: boolean|null}} dialogState - Current dialog state.
 * @param {string} key - Raw key string.
 * @returns {{dialogState: {open: boolean, message: string, error: string|null, committing: boolean, staged: boolean|null}, action: "none"|"open"|"cancel"|"submit"}}
 */
export function applyDialogKey(dialogState, key) {
  const state = dialogState ?? { open: false, message: "", error: null, committing: false, staged: null };

  // Dialog closed: only "c"/"C" opens it; everything else is ignored.
  if (!state.open) {
    if (key === "c" || key === "C") {
      return { dialogState: { open: true, message: "", error: null, committing: false, staged: null }, action: "open" };
    }
    return { dialogState: { ...state }, action: "none" };
  }

  // While committing, ignore every key.
  if (state.committing) {
    return { dialogState: { ...state }, action: "none" };
  }

  // Enter: submit request (caller validates the message).
  if (key === "\r" || key === "\n") {
    return { dialogState: { ...state }, action: "submit" };
  }

  // Esc and its common alternate forms: cancel, clearing the message.
  if (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u") {
    return { dialogState: { open: false, message: "", error: null, committing: false, staged: null }, action: "cancel" };
  }

  // Backspace: drop the last character (no-op when empty).
  if (key === "\x7f" || key === "\b") {
    return { dialogState: { ...state, message: state.message.slice(0, -1) }, action: "none" };
  }

  // Anything else printable is typed into the message (even "q" — the dialog
  // owns all keys while open). Escape sequences and control chars are ignored.
  if (isPrintableKey(key)) {
    return { dialogState: { ...state, message: state.message + key }, action: "none" };
  }

  return { dialogState: { ...state }, action: "none" };
}

/**
 * Format a centered commit dialog.
 * Pure function: sanitizes the inputs, computes the box geometry (clamped so
 * the box never exceeds the terminal bounds) and renders each box line as a
 * plain string. ANSI escapes inside the returned raw lines are allowed; the
 * caller is responsible for absolute-positioning the box on screen.
 * @param {object} options - Dialog options.
 * @param {string} [options.message] - Single-line user-typed commit message.
 * @param {string} [options.error] - Optional error message to render.
 * @param {boolean} [options.committing] - Whether a commit is in flight.
 * @param {boolean|null} [options.staged] - Whether changes are staged: true selects the
 *   "commit staged files" hint, false selects the "stage everything" hint, null/undefined
 *   (or unknown) selects the neutral "Enter to commit" hint. Ignored while committing.
 * @param {number} [options.cols] - Terminal width in columns.
 * @param {number} [options.rows] - Terminal height in rows.
 * @returns {{lines: number, width: number, height: number, top: number, left: number, rawLines: string[], cursorCol: number}} Box geometry, rendered lines, and the absolute 1-indexed cursor column for the input row.
 */
export function formatCommitDialog({ message = "", error = null, committing = false, staged = null, cols = 80, rows = 24 } = {}) { // eslint-disable-line no-magic-numbers
  // Single-line input: strip control characters and collapse newlines.
  const safeMessage = sanitizeForTerminal(message ?? "").replace(/[\r\n]+/g, " ").trim();
  const safeError = error ? sanitizeForTerminal(error).replace(/[\r\n]+/g, " ").trim() : "";

  // Box width: 64 columns by default, at least 20 columns on normal terminals,
  // shrunk for very small terminals so the box stays on screen.
  let width = Math.min(64, Math.max(20, cols - 4)); // eslint-disable-line no-magic-numbers
  if (width > cols - 2) { // eslint-disable-line no-magic-numbers
    width = Math.max(cols - 2, 10); // eslint-disable-line no-magic-numbers
  }
  width = Math.min(width, cols);

  const innerWidth = dialogInnerWidth(width);
  const height = DIALOG_HEIGHT;

  // Center the box on both axes, clamping so it never leaves the screen.
  let left = Math.floor((cols - width) / 2); // eslint-disable-line no-magic-numbers
  left = Math.max(0, Math.min(left, Math.max(0, cols - width)));
  let top = Math.floor((rows - height) / 2); // eslint-disable-line no-magic-numbers
  top = Math.max(1, Math.min(top, Math.max(1, rows - height)));

  // Title row: "Commit" centered, bold.
  const titleText = "Commit";
  const titlePad = Math.max(0, Math.floor((innerWidth - titleText.length) / 2)); // eslint-disable-line no-magic-numbers
  const titleContent = `${" ".repeat(titlePad)}${ANSI.BOLD}${titleText}${ANSI.RESET}${" ".repeat(Math.max(0, innerWidth - titleText.length - titlePad))}`;

  // Input row: label + truncated message + block cursor (or committing note).
  const label = "Message: ";
  const cursor = "█";
  let inputContent;
  if (committing) {
    const note = `${ANSI.DIM}Committing…${ANSI.RESET}`;
    const noteVisible = "Committing…".length;  
    const budget = Math.max(0, innerWidth - label.length - 1 - noteVisible);  
    inputContent = `${label}${truncateTail(safeMessage, budget)} ${note}`;
  } else {
    const budget = Math.max(0, innerWidth - label.length - 1);  
    inputContent = `${label}${truncateTail(safeMessage, budget)}${ANSI.BOLD}${cursor}${ANSI.RESET}`;
  }

  // Error row: red "Error: <message>" line, or a blank row.
  let errorContent = "";
  if (safeError) {
    const errorPrefix = "Error: ";
    const errorBudget = Math.max(0, innerWidth - errorPrefix.length);
    errorContent = `${ANSI.RED}${errorPrefix}${truncateTail(safeError, errorBudget)}${ANSI.RESET}`;
  }

  // Hint row: dim key bindings, or the committing state.
  let hintContent;
  if (committing) {
    hintContent = `${ANSI.DIM}Committing…${ANSI.RESET}`;
  } else if (staged === true) {
    hintContent = `${ANSI.DIM}Enter to commit staged files · Esc to cancel${ANSI.RESET}`;
  } else if (staged === false) {
    hintContent = `${ANSI.DIM}Enter to stage everything & commit · Esc to cancel${ANSI.RESET}`;
  } else {
    hintContent = `${ANSI.DIM}Enter to commit · Esc to cancel${ANSI.RESET}`;
  }

  // Border lines: rounded single-line, dim-colored, kept within the box width.
  const topBorder = truncateLineToWidth(`${ANSI.DIM}╭${"─".repeat(Math.max(0, width - 2))}╮${ANSI.RESET}`, width); // eslint-disable-line no-magic-numbers
  const bottomBorder = truncateLineToWidth(`${ANSI.DIM}╰${"─".repeat(Math.max(0, width - 2))}╯${ANSI.RESET}`, width); // eslint-disable-line no-magic-numbers

  // Build every box line: border, padded content rows, bottom border.
  const rawLines = [
    padLineToWidth(topBorder, width),
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(titleContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(inputContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth("", innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(errorContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    `${ANSI.DIM}│${ANSI.RESET} ${padLineToWidth(truncateLineToWidth(hintContent, innerWidth), innerWidth)} ${ANSI.DIM}│${ANSI.RESET}`,
    padLineToWidth(bottomBorder, width),
  ];

  // Absolute 1-indexed column the cursor lands on the input row (index 2):
  // the box's left edge (1-indexed: left + 1) plus the border glyph and the
  // following space (2 columns), plus the visible width of the truncated input
  // content — i.e. just past the last visible content char.
  const cursorCol = left + 3 + lineVisibleWidth(truncateLineToWidth(inputContent, innerWidth)); // eslint-disable-line no-magic-numbers

  return {
    lines: rawLines.length,
    width,
    height,
    top,
    left,
    rawLines,
    cursorCol,
  };
}

/**
 * Render a centered commit dialog to process.stdout.
 * Writes the box with absolute cursor positioning (the caller has already
 * rendered the watch frame) and leaves the cursor at the input row so it
 * appears in-line. The screen is not cleared.
 * @param {object} options - Dialog options (see formatCommitDialog).
 * @param {string} [options.message] - Single-line user-typed commit message.
 * @param {string} [options.error] - Optional error message to render.
 * @param {boolean} [options.committing] - Whether a commit is in flight.
 * @param {boolean|null} [options.staged] - Whether changes are staged; forwarded to
 *   formatCommitDialog (see its docs).
 * @param {number} [options.cols] - Terminal width in columns.
 * @param {number} [options.rows] - Terminal height in rows.
 * @returns {void}
 */
export function renderCommitDialog({ message = "", error = null, committing = false, staged = null, cols = 80, rows = 24 } = {}) { // eslint-disable-line no-magic-numbers
  const dialog = formatCommitDialog({ message, error, committing, staged, cols, rows });
  const out = [];
  for (let i = 0; i < dialog.rawLines.length; i++) {
    out.push(`\x1b[${dialog.top + 1 + i};${dialog.left + 1}H`);
    out.push(dialog.rawLines[i]);
  }
  // Leave the cursor at the input row (index 2), just past the input content.
  const inputRowIndex = 2;
  out.push(`\x1b[${dialog.top + 1 + inputRowIndex};${dialog.cursorCol}H`);
  process.stdout.write(out.join(""));
}

/**
 * Create and manage the commit-dialog session state.
 *
 * Owns the dialog state (open/message/error/committing/staged) and every
 * interaction with the dialog: the key handler (applyDialogKey plus the
 * open/cancel/submit/overlay rendering), the advisory staged-hint refresh,
 * and the commit submission. The caller owns the full-screen render: this
 * factory renders via the injected `render` (which is expected to draw the
 * frame and then call `overlayRender()`), never via a direct full-screen
 * redraw. `scheduleRefresh` is fired fire-and-forget on a successful commit
 * to pick up the refreshed view.
 *
 * @param {object} options - Factory options.
 * @param {string} options.currentDir - Working directory the commit runs in.
 * @param {() => void} options.render - The caller's full render (frame + overlay).
 * @param {() => void} options.scheduleRefresh - The caller's refresh scheduler (fire-and-forget).
 * @param {() => void} [options.onSuccess] - Optional hook fired once the commit succeeds (after the dialog closes and `scheduleRefresh` runs). May be omitted.
 * @param {object} [options.git] - Git operations to use; defaults to the
 *   ./git.js `hasStagedChanges` / `commitChanges` implementations.
 * @returns {{handleKey: (key: string) => Promise<boolean>, refreshStagedHint: () => Promise<void>, overlayRender: () => void, state: {open: boolean, message: string, error: string|null, committing: boolean, staged: boolean|null}}}
 */
export function createCommitDialog({ currentDir, render, scheduleRefresh, git, onSuccess } = {}) {
  const gitImpl = git ?? { hasStagedChanges, commitChanges };
  const doOnSuccess = typeof onSuccess === "function" ? onSuccess : () => {};

  let state = { open: false, message: "", error: null, committing: false, staged: null };

  // Commit the staged changes with the typed message. Renders the dialog
  // once when submitting and once when the result lands; never throws.
  async function handleCommitSubmit() {
    const trimmed = sanitizeForTerminal(state.message).replace(/[\r\n]+/g, " ").trim();
    if (!trimmed) {
      state = { ...state, error: "Commit message cannot be empty" };
      render();
      return;
    }
    state = { ...state, committing: true, error: null };
    render();
    try {
      await gitImpl.commitChanges(currentDir, state.message);
      state = { open: false, message: "", error: null, committing: false, staged: null };
      scheduleRefresh();
      try {
        doOnSuccess();
      } catch {
        // A throwing hook never breaks the dialog.
      }
    } catch (err) {
      state = { ...state, error: err.message, committing: false };
      render();
    }
  }

  // Advisory staged-state check for the dialog hint. Fired when the dialog
  // opens and again on each refresh cycle while it is open. Loads nothing away:
  // the git status call only reads the index. Failures (e.g. the repo is gone)
  // degrade the hint to the neutral text rather than crashing the watcher.
  async function refreshStagedHint() {
    if (!state.open || state.committing) return;
    let staged;
    try {
      staged = await gitImpl.hasStagedChanges(currentDir);
    } catch {
      staged = null;
    }
    if (!state.open || state.committing) return;
    if (staged === state.staged) return;
    state = { ...state, staged };
    render();
  }

  // Route a key through the dialog. Returns true when the key was owned by
  // (or opened) the dialog — the caller must not fall through to the normal
  // key handlers.
  async function handleKey(key) {
    const { dialogState, action } = applyDialogKey(state, key);
    state = dialogState;
    if (action === "cancel") {
      render();
      return true;
    }
    if (action === "open") {
      render();
      refreshStagedHint();
      return true;
    }
    if (action === "submit") {
      await handleCommitSubmit();
      return true;
    }
    if (state.open) {
      render();
      return true;
    }
    return false;
  }

  // Cursor visibility around the dialog, tracked so each transition is
  // written only on change. The session owns the hidden steady state; the
  // dialog shows the real cursor while open (renderCommitDialog places a
  // caret in the input row) and hides it on close.
  let cursorVisible = false;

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

  // Draw the dialog on top of the caller's frame, if it is open.
  function overlayRender() {
    if (!state.open) {
      ensureHidden();
      return;
    }
    ensureVisible();
    const dims = getTerminalDimensions();
    renderCommitDialog({ message: state.message, error: state.error, committing: state.committing, staged: state.staged, cols: dims.cols, rows: dims.rows });
  }

  return {
    handleKey,
    refreshStagedHint,
    overlayRender,
    get state() {
      return { ...state };
    },
  };
}
