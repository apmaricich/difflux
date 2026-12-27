/**
 * Shared interactive-session core — the chokidar watcher, polling loop,
 * half-interval throttle, session state, all key handlers, the dialog/picker/
 * send-dialog factory wirings, the stdin routing chain, SIGINT/SIGWINCH
 * handlers, and the raw-input/close lifecycle. Every interactive behavior is
 * identical between the watch session (src/watch.js) and the two-pane ui
 * session (src/ui.js); the only per-view differences are injected through the
 * `view` adapter (diff/tree rendering, sidebar plumbing, column budget).
 * The `io` option is a test seam — its defaults are today's process globals.
 */

import path from "path";
import chokidar from "chokidar";
import { stagePath, stageAll } from "./git.js";
import { readIgnorePatterns, createIgnoreFunction } from "./ignore.js";
import { setupRawInput, getTerminalDimensions, lineVisibleWidth, formatTopStatusBar, formatAttachedUpdated } from "./terminal.js";
import { createCommitDialog } from "./dialog.js";
import { createOpencodePicker, createSendDialog } from "./opencode-dialog.js";
import { createHelpDialog } from "./help-dialog.js";
import { openEditor } from "./editor.js";
import { launchOpencode, getSessionStatus, replyToPermission, replyToForm } from "./opencode.js";
import { createPendingRequestDialog } from "./pending-request.js";
import { searchArgumentFor, applySearchKey, searchScrollOffset } from "./search.js";
import { applyModeKey, selectionRange, clampSelection, selectionText } from "./modes.js";
import { copyText } from "./clipboard.js";
import { STATUS_BAR_ROWS } from "./constants.js";
import { buildRowModel, cursorRowFor } from "./wordwrap.js";
import {
  DEFAULT_TREE_INDENT,
  moveCursor,
  findNonBlankIndex,
  resolveSearchNavTarget,
  findFileHeaderOffsets,
  nextFileHeaderIndex,
  prevFileHeaderIndex,
  pinHeaderToTop,
  logicalLineForRow,
  resolveDiffViewFilePath,
  treeFilePathAt,
  resolveSelectionFile,
  resolveEditorTarget,
  normalizeScrollState,
} from "./session-helpers.js";

/**
 * Create and manage a shared interactive watch/ui session.
 * @param {object} options - Session configuration.
 * @param {object} options.view - Per-view adapter (see the shape below).
 * @param {boolean} options.view.isTree - Whether the view is a tree view.
 * @param {() => number} options.view.mainCols - Main-pane column budget.
 * @param {(content: string, dims: {rows: number, cols: number}, scrollState: object, bannerRows?: number) => void} [options.view.afterNormalize] - Optional hook called by normalizeScroll after normalizeScrollState runs. The 4th argument is the number of banner rows the view must reserve (integer >= 0; missing/malformed is treated as 0) — the same value normalizeScrollState and the page-key rows use.
 * @param {(ctx: {ignoreFn: Function}) => Promise<{content: string, summary: string, commitMessage: string, branchName: string, sidebarText?: string|null, model?: Array}>} options.view.buildContent - The refresh body; returns the next content + commit/branch/sidebar.
 * @param {(frame: object) => void} options.view.renderFrame - The per-view frame call. frame = { content, scrollState, commitMessage, summary, folderName, branchName, notice, searchArg, mode, selection, attachedTitle, attachedStatus, attachedContextPct, attachedSubagents, attachedUpdatedAt, permissionRequests, formRequests, now, dot }.
 * @param {string} options.currentDir - Working directory.
 * @param {string} options.relativeTarget - Target path to watch.
 * @param {number} options.intervalMs - Polling interval (ms).
 * @param {number} [options.hScrollStep=1] - Horizontal pan step (columns).
 * @param {number} [options.treeIndent=DEFAULT_TREE_INDENT] - Tree connector/indent width (characters).
 * @param {boolean} [options.typewriterCursor=false] - Anchor the cursor near the middle of the visible window.
 * @param {boolean} [options.wordWrap=false] - Wrap lines to the main-pane width instead of panning.
 * @param {object} [options.io] - Test-seam overrides: { stdin?, stdout?, setupRawInput?, watch?, exit?, getNow?, flashIntervalMs?, statusIntervalMs?, launchOpencode?, opencodeExecImpl? }. `flashIntervalMs` (number, default 1000) is the cadence at which the header-bar dot toggles — tests inject a small value. `statusIntervalMs` (number, default 5000) is the cadence at which the attached-session status is re-fetched — tests inject a small value. `launchOpencode` (defaults to the real helper from src/opencode.js) is the opencode launch seam; `opencodeExecImpl` is passed to the picker, send dialog and the status poll (undefined means the real CLI fetch).
 * @returns {Promise<{close: () => void, getScrollState: () => object}>} Session handle.
 */
export async function createSession(options = {}) {
  const {
    currentDir,
    relativeTarget,
    intervalMs,
    hScrollStep = 1,
    treeIndent = DEFAULT_TREE_INDENT,
    typewriterCursor = false,
    wordWrap = false,
    view,
    io = {},
  } = options;
  const {
    stdin = process.stdin,
    stdout = process.stdout,
    setupRawInput: rawInput = setupRawInput,
    watch: watchFn = chokidar.watch,
    exit = (code) => process.exit(code),
    getNow = () => Date.now(),
    flashIntervalMs = 1000,
    // eslint-disable-next-line no-magic-numbers
    statusIntervalMs = 5000,
    launchOpencode: launchOpencodeFn = launchOpencode,
    opencodeExecImpl,
  } = io;

  const folderName = path.basename(currentDir) || ".";

  // The ignore function is built once at session start and passed through on
  // every refresh (the watch diff branch previously rebuilt it per refresh).
  const customPatterns = readIgnorePatterns(currentDir);
  const ignoreFn = createIgnoreFunction(currentDir, customPatterns);

  const isMacOS = process.platform === "darwin";
  const watchOptions = {
    cwd: currentDir,
    ignoreInitial: true,
    ignored: ignoreFn,
  };

  // Use native OS watchers for better performance
  if (isMacOS) {
    watchOptions.backend = "native";
  }

  const watcher = watchFn(relativeTarget || ".", watchOptions);

  let refreshTimer = null;
  let lastPoll = getNow();
  let content = null;
  let prevContent = null;
  let prevSummary = "";
  let prevCommitMessage = "";
  let prevBranchName = "";
  let prevSidebarText = null;
  let refreshTriggered = false;
  let commitMessage = "";
  let branchName = "";
  let summary = "";

  // Search state: the prompt is open while typing, then confirmed (highlight
  // kept, stale draft discarded) or cleared by Escape. It is intentionally
  // not reset on content refresh — matches recompute from the current content
  // on every render — and not reset on quit.
  let search = { open: false, query: "", confirmedQuery: null, error: null };

  // Mode state: the session is in nav mode (the full watch key surface) by
  // default. Select mode renders and extends a selection (task #182); app
  // mode carries the opencode attach picker (task #183).
  let mode = "nav";
  let selection = null;

  // Attached opencode session (in-memory only — never persisted), seeded once
  // per session by the picker's setAttached hook. Shown in the bottom bar.
  let attachedSession = null;

  // Status of the attached session ("active" | "pending" | "inactive", or
  // null when nothing has resolved yet) and its context-window usage
  // percentage (integer 0..100, or null). Both reset to null whenever the
  // attachment is cleared or replaced. Shown in the banner row — the picker's
  // setAttached hook resets them and fires the immediate status fetch.
  let attachedStatus = null;
  let attachedContextPct = null;
  // The attached session's last-updated epoch milliseconds (from the status
  // poll's session-record fetch), or null when nothing has resolved yet.
  // Renders as the right-hand timestamp on the banner row. Resets to null
  // whenever the attachment is cleared or replaced, same as the status/pct.
  let attachedUpdated = null;
  // The attached session's count of active child (subagent) sessions — an
  // integer >= 0 when the children fetch resolved (0 = no active subagents),
  // or null when the children fetch failed or nothing has resolved yet.
  // Resets to null whenever the attachment is cleared or replaced, same as
  // the status/pct. The banner row sanitizes it before rendering — 0/invalid
  // values carry no tail.
  let attachedSubagents = null;
  // The last text the banner rendered for the timestamp — the poll guard
  // compares against this (not a freshly computed text from the same clock,
  // which can never differ) so the banner re-renders when the relative text
  // rolls over even when nothing else changed. Reset alongside attachedUpdated.
  let attachedUpdatedText = null;
  // Pending permission requests for the attached session (the same records
  // the status poll parses). Resets to [] whenever the attachment is cleared
  // or replaced. Shown as the banner-row affordance above the footer bar and
  // consumed by the pending-request dialog.
  let pendingRequests = [];
  // Pending form/question requests for the attached session — the same reset
  // semantics as pendingRequests. Shown as the questions affordance and
  // consumed (tagged kind:"form") by the pending-request dialog.
  let pendingForms = [];
  // Guard against overlapping status fetches — a poll must never start twice.
  let statusPollInFlight = false;

  // Launch-after-attach flag: set when the "o" key is pressed in app mode
  // with no attached session — the picker opens first, and the launch fires
  // from the picker's onSuccess hook once the user attaches (Enter). Cleared
  // by the picker's onCancel hook (Esc cancel).
  let launchAfterAttach = false;

  // Apply a mode transition. Entering select mode anchors the selection at
  // the current cursor; entering nav/app mode (or setting nav/app) clears
  // the selection. Returns the current selection.
  function setMode(nextMode, anchorCursor) {
    if (nextMode === "select") {
      mode = "select";
      selection = { anchor: anchorCursor, head: anchorCursor };
    } else {
      mode = nextMode;
      selection = null;
    }
    return selection;
  }

  // Return to nav mode: in select/app modes, switch back to nav (which
  // clears the selection) and render; a no-op in nav mode.
  function returnToNav() {
    if (mode === "nav") return;
    setMode("nav", null);
    render();
  }

  // The header-bar dot (green `●` vs. a blank space). Starts on; flipped by
  // the flash interval below.
  let dotOn = true;

  // Transient bottom-bar notice shown after a staging action (`a` / `A`) or
  // an editor or opencode launch failure. Cleared by the timer below; never
  // cleared by content refreshes.
  let notice = null;
  let noticeTimer = null;

  // While the editor or opencode child process is open the difflux process yields
  // the terminal: render paths and SIGINT are no-ops, and stdin is paused by
  // restoreTerminal. The flag is set synchronously when the child is launched
  // and cleared in the finally block of the launch helper.
  let childRunning = false;

  const scrollState = {
    scrollOffset: 0,
    maxScrollOffset: 0,
    hScrollOffset: 0,
    maxHOffset: 0,
    cursor: 0,
    followBottom: false,
    lineCount: 0,
    sidebarOffset: 0,
  };

  // Thin wrapper preserving the local name/shape used below.
  function normalizeScroll(content) {
    const dims = getTerminalDimensions();
    normalizeScrollState(scrollState, content, { rows: dims.rows, cols: view.mainCols() }, { typewriterCursor, wrap: wordWrap, bannerRows: attachedSession ? 1 : 0 });
    view.afterNormalize?.(content, dims, scrollState, attachedSession ? 1 : 0);
  }

  // Build the search argument for the current content, or null when the search is not active.
  function currentSearchArg(content) {
    const lines = content ? content.split("\n") : [];
    return searchArgumentFor(lines, scrollState.cursor, search);
  }

  // Clamp the selection to the content lines after a refresh and keep its
  // head pinned to the cursor (normalizeScroll may move the cursor — e.g. the
  // followBottom pin or the blank/skip snap — so the head follows it). An
  // invalid or empty selection is cleared. Anchor stays clamped in range.
  function reconcileSelection(content) {
    if (selection === null) return;
    const lineCount = content.split("\n").length;
    selection = clampSelection(selection, lineCount);
    if (selection === null) {
      selection = null;
      return;
    }
    selection.head = scrollState.cursor;
  }

  // Render the current content, no-op if nothing has been rendered yet.
  function render() {
    // The editor or opencode child process owns the terminal while it is open — nothing may render.
    if (childRunning) return;
    if (prevContent === null) {
      dialog.overlayRender();
      picker.overlayRender();
      sendDialog.overlayRender();
      helpDialog.overlayRender();
      pendingDialog.overlayRender();
      return;
    }
    normalizeScroll(prevContent);
    reconcileSelection(prevContent);
    view.renderFrame({
      content: prevContent,
      scrollState,
      commitMessage,
      summary,
      folderName,
      branchName,
      notice,
      searchArg: currentSearchArg(prevContent),
      mode,
      selection: selectionRange(selection),
      attachedTitle: attachedSession?.title ?? null,
      attachedStatus,
      attachedContextPct,
      attachedSubagents,
      attachedUpdatedAt: attachedUpdated,
      permissionRequests: pendingRequests,
      formRequests: pendingForms,
      now: getNow(),
      dot: dotOn,
    });
    dialog.overlayRender();
    picker.overlayRender();
    sendDialog.overlayRender();
    helpDialog.overlayRender();
    pendingDialog.overlayRender();
  }

  // Show a transient bottom-bar notice (~2s), replacing the right-aligned status text.
  function showNotice(text) {
    clearTimeout(noticeTimer);
    notice = text;
    render();
    noticeTimer = setTimeout(() => {
      notice = null;
      render();
    }, 2000); // eslint-disable-line no-magic-numbers
  }

  // Staging helpers (nav mode).

  // Stage the file under the cursor — diff view: the file whose header is
  // nearest at-or-above the cursor; tree view: the file line under the cursor.
  // Shows "No file under cursor" when nothing resolves; on success shows
  // `Staged ./<path>` + schedules a refresh; failures render `Failed: <msg>`.
  async function pickAndStageFile() {
    const lines = prevContent ? prevContent.split("\n") : [];
    const resolved = view.isTree
      ? treeFilePathAt(lines, scrollState.cursor, treeIndent)?.path
      : resolveDiffViewFilePath(lines, scrollState.cursor);
    if (!resolved) {
      showNotice("No file under cursor");
      return false;
    }
    try {
      await stagePath(currentDir, resolved);
      showNotice(`Staged ./${resolved}`);
      scheduleRefresh();
      return true;
    } catch (err) {
      showNotice(`Failed: ${err.message}`);
      return false;
    }
  }

  // Stage all tracked changes + untracked files. Shows "Staged all changes"
  // + schedules a refresh; failures render `Failed: <msg>`.
  async function stageAllTrackedChanges() {
    try {
      await stageAll(currentDir);
      showNotice("Staged all changes");
      scheduleRefresh();
      return true;
    } catch (err) {
      showNotice(`Failed: ${err.message}`);
      return false;
    }
  }

  // Select mode: j/k/arrows/Page Up/Page Down/g/G move the cursor and extend
  // the selection (the cursor stays pinned to the head), "y" copies the
  // selection to the clipboard, and every other key is inert (Shift+J/K is
  // deliberately not implemented here, nor m/s — task #184). Movement mirrors
  // the nav chain exactly — same destinations, same skip-line rules, same
  // followBottom logic — with the Shift+J/K header jump and pan keys dropped.
  async function handleSelectModeKey(key) {
    const lines = prevContent ? prevContent.split("\n") : [];
    if (lines.length === 0) return;

    if (key === "y") {
      const range = selectionRange(selection);
      if (!range || range.end < range.start) {
        showNotice("No selection");
        return;
      }
      const text = selectionText(lines, range);
      if (!text || text.trim() === "") {
        showNotice("No selection");
        return;
      }
      const result = await copyText(text);
      if (result && result.ok === true) {
        const count = range.end - range.start + 1;
        showNotice(`Copied ${count} line${count === 1 ? "" : "s"}`);
        returnToNav();
      } else {
        const message = (result && typeof result.error === "string" && result.error) || "unknown error";
        showNotice(`Copy failed: ${message}`);
      }
      return;
    }

    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Shared destination-and-render helper: snap the destination off any
    // blank/skip line, extend the selection to it, mirror the nav
    // followBottom logic, and render.
    const moveTo = (rawDest, direction, followBottomOverride) => {
      const dest = findNonBlankIndex(lines, rawDest, direction);
      scrollState.cursor = dest;
      if (selection) selection.head = dest;
      scrollState.followBottom = followBottomOverride !== undefined ? followBottomOverride : dest === lastNonBlank;
      render();
    };

    if (key === "\x1b[5~") {
      // Page Up: same row-based/plain destination as the nav chain.
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS - (attachedSession ? 1 : 0);
      if (wordWrap) {
        const rows = buildRowModel(lines, view.mainCols());
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow - pageRows), rows.length - 1);
          moveTo(logicalLineForRow(rows, destRow), -1);
        }
      } else {
        moveTo(moveCursor(scrollState.cursor, -pageRows, scrollState.lineCount), -1);
      }
      return;
    }

    if (key === "\x1b[6~") {
      // Page Down.
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS - (attachedSession ? 1 : 0);
      if (wordWrap) {
        const rows = buildRowModel(lines, view.mainCols());
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow + pageRows), rows.length - 1);
          moveTo(logicalLineForRow(rows, destRow), 1);
        }
      } else {
        moveTo(moveCursor(scrollState.cursor, pageRows, scrollState.lineCount), 1);
      }
      return;
    }

    if (key === "k" || key === "\x1b[A") {
      moveTo(moveCursor(scrollState.cursor, -1, scrollState.lineCount), -1);
      return;
    }

    if (key === "j" || key === "\x1b[B") {
      moveTo(moveCursor(scrollState.cursor, 1, scrollState.lineCount), 1);
      return;
    }

    if (key === "g") {
      moveTo(0, 1);
      return;
    }

    if (key === "G") {
      moveTo(lines.length - 1, -1, true);
      return;
    }
    // Everything else is inert in select mode (Shift+J/K, m/s, pan keys, ...).
  }

  // Reassignable: each editor or opencode invocation re-creates this closure
  // via the raw-input seam after the child exits, so every quit / SIGINT
  // path always calls the current cleanup.
  let restoreTerminal;

  // Open the file under the cursor in the editor. Suspends watch mode: the
  // terminal is restored to cooked mode so the editor can take over the
  // screen, the editor runs in the foreground, then raw mode is re-entered
  // and the view refreshes. Never throws: editor launch failures become a
  // transient notice, and the function always settles.
  async function openEditorInWatch(target) {
    let editorError = null;
    try {
      try {
        // The editor owns the terminal — the real cursor must be visible.
        stdout.write("\x1b[?25h");
        // Hand the terminal back so the editor gets a cooked tty.
        restoreTerminal();
      } catch (err) {
        editorError = (err && err.message) || "spawn failed";
      }
      if (editorError === null) {
        try {
          await openEditor(currentDir, target);
        } catch (err) {
          editorError = (err && err.message) || "spawn failed";
        }
      }
    } finally {
      // Re-enter raw mode, re-hide the cursor, and clear the guard regardless of the outcome.
      restoreTerminal = rawInput();
      childRunning = false;
      stdout.write("\x1b[?25l");
    }
    // On success there is no notice — silent resume with a refresh + redraw.
    if (editorError !== null) {
      showNotice(`Failed to launch editor: ${editorError}`);
    }
    scheduleRefresh();
    render();
  }

  // Open opencode attached to the given session, with the same lifecycle as
  // the editor flow: show the real cursor, hand the terminal back to the
  // child in cooked mode, then re-enter raw mode and re-hide the cursor.
  // Never throws: launch failures become a transient notice. Returns to nav
  // mode unconditionally when the launch completes (success or failure — the
  // user chose return-to-nav for both), then schedules a refresh + redraw.
  async function openOpencodeInWatch(sessionId) {
    let launchError = null;
    try {
      try {
        // The child owns the terminal — the real cursor must be visible.
        stdout.write("\x1b[?25h");
        // Hand the terminal back so the child gets a cooked tty.
        restoreTerminal();
      } catch (err) {
        launchError = (err && err.message) || "spawn failed";
      }
      if (launchError === null) {
        try {
          await launchOpencodeFn(currentDir, sessionId);
        } catch (err) {
          launchError = (err && err.message) || "spawn failed";
        }
      }
    } finally {
      // Re-enter raw mode, re-hide the cursor, and clear the guard regardless of the outcome.
      restoreTerminal = rawInput();
      childRunning = false;
      stdout.write("\x1b[?25l");
    }
    returnToNav();
    if (launchError !== null) {
      showNotice(`Failed to launch opencode: ${launchError}`);
    }
    scheduleRefresh();
    render();
  }

  function scheduleRefresh() {
    if (refreshTriggered) return;
    refreshTriggered = true;

    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      try {
        const now = getNow();
        // Throttle: wait until at least half the interval has elapsed
        // eslint-disable-next-line no-magic-numbers
        if (now - lastPoll < intervalMs / 2) {
          // Throttle: wait until interval has elapsed
          await new Promise((r) =>
            setTimeout(r, intervalMs - (now - lastPoll)),
          );
        }
        lastPoll = getNow();

        // One stagedSet shared by the diff body and the sidebar model — the
        // adapter does all fetching.
        const result = await view.buildContent({ ignoreFn });
        commitMessage = result.commitMessage;
        branchName = result.branchName;
        summary = result.summary;
        content = result.content;
        const sidebarText = result.sidebarText ?? null;

        // Detect changes
        if (content !== prevContent || summary !== prevSummary || commitMessage !== prevCommitMessage || branchName !== prevBranchName || sidebarText !== prevSidebarText) {
          // The editor or opencode child process owns the terminal while it
          // is open — skip the redraw; the after-launch refresh picks up the change.
          if (childRunning) return;
          prevContent = content;
          prevSummary = summary;
          prevCommitMessage = commitMessage;
          prevBranchName = branchName;
          prevSidebarText = sidebarText;
          render();
        }

        // Keep the dialog's staged hint fresh while the dialog is open.
        dialog.refreshStagedHint();
      } catch {
        // Ignore transient errors during watch
      } finally {
        refreshTriggered = false;
      }
    }, 0);
  }

  // The commit dialog owns its state and rendering; the caller's full
  // render (frame + overlay) is passed in — the factory never calls
  // renderCommitDialog directly for full-screen redraws.
  const dialog = createCommitDialog({
    currentDir,
    render: () => render(),
    scheduleRefresh: () => scheduleRefresh(),
    onSuccess: () => returnToNav(),
  });

  // Current attach id, or "" when no session is attached / the id is blank.
  function currentAttachedId() {
    if (!attachedSession || typeof attachedSession.id !== "string") return "";
    return attachedSession.id.trim();
  }

  // Fetch the attached session's status — used for the immediate fetch on
  // attach and the interval re-poll. Inert when no session is attached (and
  // never starts while one is already in flight). Never renders while a
  // dialog is open or while the editor/opencode child process owns the
  // terminal; the immediate fetch fires even before the first content lands
  // (the frame no-ops in that case, and the first render picks up the result).
  // Re-renders ONLY when the
  // status, the pct, the permission requests or the formatted last-updated
  // text actually CHANGED vs. the previous frame (the timestamp text is
  // compared, not the epoch, so the "N minutes ago" text ticks every
  // minute even when the session's time.updated is unchanged). A failed
  // fetch (getSessionStatus throws or the exec errors) leaves the previous
  // state — never surfaces a notice, never throws, and never rejects an
  // unhandled promise. A stale response (the attachment changed while the
  // fetch was in flight) is discarded.
  async function pollStatus() {
    const id = currentAttachedId();
    if (!id) return;
    if (statusPollInFlight) return;
    if (childRunning) return;
    if (dialog.state?.open || picker.state?.open || sendDialog.state?.open || helpDialog.state?.open || pendingDialog.state?.open) return;
    statusPollInFlight = true;
    try {
      const result = await getSessionStatus(id, { execImpl: opencodeExecImpl });
      // Stale response: the attachment changed while the fetch was in flight.
      if (currentAttachedId() !== id) return;
      const status = result && (result.status === "active" || result.status === "pending" || result.status === "inactive") ? result.status : null;
      // eslint-disable-next-line no-magic-numbers
      const pct = result && Number.isInteger(result.contextPct) && result.contextPct >= 0 && result.contextPct <= 100 ? result.contextPct : null;
      // The session's last-updated epoch (integer ms, > 0), or null — the
      // banner row renders it as the right-hand timestamp.
      const updated = result && typeof result.updated === "number" && Number.isFinite(result.updated) && result.updated > 0 ? Math.floor(result.updated) : null;
      // The count of active child (subagent) sessions — an integer >= 0 when
      // the children fetch resolved (0 = no active subagents), or null when
      // it failed. The banner row sanitizes it before rendering (0/invalid
      // values carry no tail).
      const subagents = result && Number.isInteger(result.subagents) && result.subagents >= 0 ? result.subagents : null;
      const list = Array.isArray(result && result.permissionRequests)
        ? result.permissionRequests
          .filter((r) => r && typeof r.id === "string" && r.id.trim())
          .map((r) => ({
            id: r.id.trim(),
            action: typeof r.action === "string" && r.action.trim() ? r.action.trim() : "unknown",
            resources: Array.isArray(r.resources) ? r.resources.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()) : [],
            message: typeof r.message === "string" && r.message.trim() ? r.message.trim() : undefined,
          }))
        : [];
      // Pending form/question requests (kind:"form") — kept with only the
      // fields the unified dialog and banner need; deep sanitization happens
      // in the dialog. Empty when the form fetch failed.
      const formList = Array.isArray(result && result.formRequests)
        ? result.formRequests
          .filter((r) => r && typeof r.id === "string" && r.id.trim())
          .map((r) => ({
            kind: "form",
            id: r.id.trim(),
            title: typeof r.title === "string" && r.title.trim() ? r.title.trim() : "Questions",
            fields: Array.isArray(r.fields) ? r.fields : [],
          }))
        : [];
      const nextSig = JSON.stringify(list);
      const nextFormSig = JSON.stringify(formList);
      // The relative text ticks every minute even when the session is idle —
      // compare it against the text the banner last rendered (not a fresh
      // text from the same clock, which can never differ) so the banner
      // re-renders on minute rollover.
      const nextUpdatedText = formatAttachedUpdated(updated, getNow());
      if (status === attachedStatus && pct === attachedContextPct && subagents === attachedSubagents && nextSig === JSON.stringify(pendingRequests) && nextFormSig === JSON.stringify(pendingForms) && nextUpdatedText === attachedUpdatedText) return;
      attachedStatus = status;
      attachedContextPct = pct;
      attachedUpdated = updated;
      attachedUpdatedText = nextUpdatedText;
      attachedSubagents = subagents;
      pendingRequests = list;
      pendingForms = formList;
      render();
    } catch {
      // Ignore — leave the previous state untouched.
    } finally {
      statusPollInFlight = false;
    }
  }

  // The opencode session picker owns the "a" key in app mode (and the
  // "o"-launch flow when no session is attached) and re-fetches on every
  // open. It is disabled (isEnabled false) outside app mode, where "a" is
  // inert. onSuccess is extended for the "o" flow: when the picker was
  // opened by the o-launch interception (launchAfterAttach), the attached
  // session is launched immediately after the attach; any other attach
  // (the plain "a" flow) just returns to nav mode.
  const picker = createOpencodePicker({
    currentDir,
    render: () => render(),
    isEnabled: () => mode === "app",
    getAttached: () => attachedSession,
    setAttached: (session) => {
      const nextId = session && typeof session.id === "string" ? session.id.trim() : "";
      const prevId = currentAttachedId();
      attachedSession = nextId ? session : null;
      if (nextId !== prevId) {
        // Unattach or session replace — the previous status is stale.
        attachedStatus = null;
        attachedContextPct = null;
        attachedUpdated = null;
        attachedUpdatedText = null;
        attachedSubagents = null;
        pendingRequests = [];
        pendingForms = [];
      }
      if (nextId) pollStatus().catch(() => {});
    },
    showNotice,
    execImpl: opencodeExecImpl,
    onSuccess: () => {
      if (launchAfterAttach) {
        launchAfterAttach = false;
        const id = attachedSession && typeof attachedSession.id === "string" ? attachedSession.id : null;
        if (id) {
          childRunning = true;
          openOpencodeInWatch(id).catch(() => {});
        }
      } else {
        returnToNav();
      }
    },
    onCancel: () => { launchAfterAttach = false; },
  });

  // The send dialog owns the "m" key (text flow in nav mode — opens without
  // a selection; steer flow in select mode — reads and copies the selection
  // first, same as the "y" flow). The "s" key is retired. It never opens
  // while the commit dialog or the picker is open. Inert in app mode.
  function selectionTextForSend() {
    const range = selectionRange(selection);
    if (!range || range.end < range.start) return null;
    const lines = prevContent ? prevContent.split("\n") : [];
    const text = selectionText(lines, range);
    if (!text || text.trim() === "") return null;
    const file = resolveSelectionFile(lines, range, view.isTree, treeIndent) ?? null;
    return { text, lineCount: range.end - range.start + 1, file };
  }
  const sendDialog = createSendDialog({
    currentDir,
    render: () => render(),
    isEnabled: () => mode !== "app" && !dialog.state?.open && !picker.state?.open,
    isSelectMode: () => mode === "select" && !dialog.state?.open && !picker.state?.open,
    getAttached: () => attachedSession,
    getSelectionText: () => selectionTextForSend(),
    showNotice,
    execImpl: opencodeExecImpl,
    onSuccess: () => returnToNav(),
  });

  // The pending-request dialog owns the "r" key (and the whole keyboard while
  // it is open). It is enabled only while a usable request is pending —
  // getRequests reads the live snapshot (permissions first, then forms), so
  // it opens and shows the first request, renders the reply lifecycle through
  // the same render path, and shows the "Replied:"/"Answered:" notice on
  // success (the caller re-polls the snapshot afterwards).
  const pendingDialog = createPendingRequestDialog({
    getRequests: () => [...pendingRequests, ...pendingForms],
    reply: ({ requestId, decision }) => replyToPermission(currentAttachedId(), requestId, decision, { execImpl: opencodeExecImpl }),
    replyForm: ({ formId, answer }) => replyToForm(currentAttachedId(), formId, answer, { execImpl: opencodeExecImpl }),
    // "o" in either view launches opencode attached to the session — the same
    // childRunning/openOpencodeInWatch lifecycle as the app-mode "o" handler.
    // The dialog closes silently right after this hook returns.
    openCode: async () => {
      const id = currentAttachedId();
      if (!id) return; // no session attached — nothing to launch
      childRunning = true;
      await openOpencodeInWatch(id);
    },
    render: () => render(),
    showNotice,
    onSuccess: () => { pollStatus().catch(() => {}); },
  });

  // The help dialog owns the "?" key and the whole keyboard while it is
  // open. It is read-only (no input, no cursor, no I/O).
  const helpDialog = createHelpDialog({
    render: () => render(),
    getMode: () => mode,
  });

  watcher.on("change", scheduleRefresh);
  watcher.on("add", scheduleRefresh);
  watcher.on("unlink", scheduleRefresh);

  // Initial render
  scheduleRefresh();

  // Polling loop for index-only changes
  const pollTimer = setInterval(scheduleRefresh, intervalMs);

  // 1-second flash of the header-bar dot — toggles between the green ●
  // and a blank space each interval so the app shows it is running.
  // Cleared in close(), the q-quit path and the SIGINT handler.
  const flashTimer = setInterval(() => {
    dotOn = !dotOn;
    if (childRunning) return;
    if (dialog.state?.open || picker.state?.open || sendDialog.state?.open || helpDialog.state?.open || pendingDialog.state?.open) return;
    if (prevContent === null) return;
    const dims = getTerminalDimensions();
    stdout.write(`\x1b[1;1H${formatTopStatusBar(commitMessage, summary, dims.cols, folderName, dotOn)}`);
  }, flashIntervalMs);

  // Status poll for the attached session — re-fetches every statusIntervalMs
  // while a session is attached. Same guard semantics as the flash timer
  // (skip the body while a dialog is open / childRunning / no content); the
  // poll itself is inert when no session is attached and re-renders only on
  // change. Cleared in close(), the q-quit path and the SIGINT handler.
  const statusTimer = setInterval(() => { pollStatus().catch(() => {}); }, statusIntervalMs);

  // Keyboard handling. Reassignable: each editor or opencode invocation
  // re-creates this closure via setupRawInput() after the child exits, so
  // every quit / SIGINT path always calls the current cleanup.
  restoreTerminal = rawInput();

  // The session owns the hidden steady state: hide the real cursor so the
  // frame's top bar shows only the drawn dot, and dialogs / the editor or
  // opencode child process show it when they own the terminal.
  stdout.write("\x1b[?25l");

  const stdinHandler = async (data) => {
    // While the editor or opencode child process is open nothing is
    // processed — the child owns the terminal, and a queued event must never
    // reach the quit/commit/staging handlers even if the pause misses it.
    if (childRunning) return;
    const key = data.toString();

    // Search: while the prompt is open it owns every key — route before the
    // commit-dialog and normal key handlers so typing never opens the
    // dialog, stages, opens the editor, quits, or moves the cursor. Closed,
    // "/" opens the prompt, Escape variants clear the search, and n/p
    // navigate between matches.
    if (search.open) {
      const { searchState } = applySearchKey(search, key);
      search = searchState;
      render();
      return;
    }

    // Send dialog owns all keys while it is open — route before the commit
    // dialog and the picker so a key typed while it is open is never
    // swallowed by them (the commit dialog would otherwise open on "c" and
    // eat the key the user meant for the send dialog).
    if (await sendDialog.handleKey(key)) return;

    // Commit dialog owns all keys while open — route before the normal
    // key handlers so scroll keys are never swallowed or misinterpreted.
    if (await dialog.handleKey(key)) return;

    // Opencode session picker owns all keys while it is open — route before
    // the search/quit/mode-switch/per-mode routing so no key is swallowed.
    // "o" does NOT go through this route: the o-launch interception below
    // (placed after the help dialog and before the search block) owns it,
    // so an attached session launches opencode instead of opening the picker.
    if (key !== "o" && await picker.handleKey(key)) return;

    // Help dialog owns all keys while it is open — and opens on "?". It is
    // routed after the send/commit/picker blocks so a "?" typed while one of
    // those owns the keyboard goes to them instead.
    if (await helpDialog.handleKey(key)) return;

    // Pending-request dialog owns all keys while it is open — and opens on
    // "r" when a request is pending. Routed after the help dialog and before
    // the app-mode launch interception and the search block so it owns the
    // keyboard first once a request is waiting.
    if (await pendingDialog.handleKey(key)) return;

    // App mode: "o" launches opencode with the attached session. With no
    // session attached, the attach picker opens and the launch happens after
    // the user attaches — the launchAfterAttach flag is consumed by the
    // picker's onSuccess (cleared by its onCancel). The guard leaves "o" to
    // the picker while the picker is open.
    if (mode === "app" && key === "o" && !childRunning && !picker.state?.open) {
      const attachedId = attachedSession && typeof attachedSession.id === "string" && attachedSession.id.trim() ? attachedSession.id.trim() : null;
      if (attachedId) {
        childRunning = true;
        await openOpencodeInWatch(attachedId);
        return;
      }
      launchAfterAttach = true;
      if (await picker.handleKey("o")) return;
      // The picker refused — clear the flag.
      launchAfterAttach = false;
      return;
    }

    // Search (closed): "/" opens the prompt (inert in app mode) and Escape
    // variants clear the search (and render so the highlight drops
    // immediately). Everything else falls through to the normal handlers
    // unchanged.
    if (mode !== "app" && key === "/") {
      const { searchState } = applySearchKey(search, key);
      search = searchState;
      render();
      return;
    }

    // Escape variants clear the search — nav mode only. In select/app modes
    // the mode switch below owns the Escape key.
    if (mode === "nav" && (key === "\x1b" || key === "\x1b[3~" || key === "\x1b[27;2u")) {
      const { searchState, action: searchAction } = applySearchKey(search, key);
      if (searchAction === "cancel") {
        search = searchState;
        render();
        return;
      }
      // Not a cancel (search not active) — fall through to the normal handlers.
    }

    // q/Q: quit — mode-independent. Same behavior as the nav chain had:
    // restore the terminal, destroy stdin, close the watcher, clear timers.
    // Runs after the prompt/dialog routing above and before the mode switch.
    if (key === "q" || key === "Q") {
      // Never leave the terminal with the cursor hidden (idempotent).
      stdout.write("\x1b[?25h");
      restoreTerminal();
      stdin.destroy();
      watcher.close();
      clearInterval(pollTimer);
      clearInterval(flashTimer);
      clearInterval(statusTimer);
      clearTimeout(refreshTimer);
      exit(0);
      return;
    }

    // Mode switch: v enters/exits select, i enters/exits app, Escape exits
    // select/app back to nav. Everything else falls through unchanged.
    const modeResult = applyModeKey(mode, key);
    if (modeResult.action !== "none") {
      if (modeResult.action === "enter-select") {
        setMode("select", scrollState.cursor);
      } else {
        setMode(modeResult.mode, null);
      }
      render();
      return;
    }

    // Per-mode dispatch: select mode runs its own key handler (movement +
    // copy); app mode is inert (a is the picker, c is the commit dialog —
    // handled outside this dispatch); nav mode runs the full key chain below.
    if (mode === "select") {
      await handleSelectModeKey(key);
      return;
    }
    if (mode !== "nav") return;

    if (key === "n" || key === "p") {
      const lines = prevContent ? prevContent.split("\n") : [];
      if (lines.length === 0) return;

      // No confirmed search: the key is inert — fall through silently (no
      // other n/p handler exists).
      if ((search.confirmedQuery ?? "") === "") return;

      const active = searchArgumentFor(lines, scrollState.cursor, search);
      if (active === null) return;
      if (active.matches.length > 0) {
        const nav = resolveSearchNavTarget(lines, active.matches, scrollState.cursor, key === "n" ? "next" : "prev");
        if (nav) {
          const target = nav.target;
          const targetMatch = active.matches.find((m) => m.lineIndex === target);
          const targetSpan = targetMatch && Array.isArray(targetMatch.spans) ? targetMatch.spans[0] : null;
          scrollState.cursor = nav.cursor;
          scrollState.followBottom = scrollState.cursor === findNonBlankIndex(lines, lines.length - 1, -1);
          // Pan horizontally so the full matched term on the destination line
          // is visible (preferably centered); keep H=0 when the term fits there.
          // In wrap mode the wrapped match is visible without panning, so the
          // horizontal-pan block is skipped entirely. The pan centers the
          // ORIGINAL matched line's term, not the snapped cursor line's.
          if (!wordWrap && targetSpan) {
            const mainWidth = view.mainCols();
            const line = lines[target] ?? "";
            const maxOffset = Math.max(0, lineVisibleWidth(line) - mainWidth);
            scrollState.hScrollOffset = searchScrollOffset(targetSpan, mainWidth, maxOffset);
          }
        }
        render();
        return;
      }
      // Search is active but there is nothing to navigate: re-render and stop.
      render();
      return;
    }

    // a: stage the file under the cursor (diff view: last file header at-or-above
    // the cursor; tree view: the file line under the cursor).
    if (key === "a") {
      await pickAndStageFile();
      return;
    }

    // A: stage all tracked changes + untracked files.
    if (key === "A") {
      await stageAllTrackedChanges();
      return;
    }

    // e: open the file under the cursor in the editor. childRunning is set
    // synchronously (before any await) so this branch can never re-enter.
    if (key === "e") {
      if (childRunning) return;
      childRunning = true;
      const lines = prevContent ? prevContent.split("\n") : [];
      const target = resolveEditorTarget(lines, scrollState.cursor, { isTree: view.isTree, indent: treeIndent });
      if (!target) {
        childRunning = false;
        showNotice("No file under cursor");
        return;
      }
      await openEditorInWatch(target);
      return;
    }

    // No content yet (before the first render lands): skip the cursor keys.
    const lines = prevContent ? prevContent.split("\n") : [];
    if (lines.length === 0) return;

    // Shared last navigable line for the cursor keys below.
    const lastNonBlank = findNonBlankIndex(lines, lines.length - 1, -1);

    // Page Up: move the cursor one full page up, skipping blank/skip lines
    if (key === "\x1b[5~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS - (attachedSession ? 1 : 0);
      if (wordWrap) {
        // Row-based page: a page is `pageRows` physical rows, and the cursor
        // lands on the logical line owning the destination row.
        const rows = buildRowModel(lines, view.mainCols());
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow - pageRows), rows.length - 1);
          const dest = logicalLineForRow(rows, destRow);
          scrollState.cursor = findNonBlankIndex(lines, dest, -1);
          scrollState.followBottom = scrollState.cursor === lastNonBlank;
          render();
        }
      } else {
        const dest = moveCursor(scrollState.cursor, -pageRows, scrollState.lineCount);
        scrollState.cursor = findNonBlankIndex(lines, dest, -1);
        scrollState.followBottom = scrollState.cursor === lastNonBlank;
        render();
      }
    }

    // Page Down: move the cursor one full page down, skipping blank/skip lines
    if (key === "\x1b[6~") {
      const dims = getTerminalDimensions();
      const pageRows = dims.rows - STATUS_BAR_ROWS - (attachedSession ? 1 : 0);
      if (wordWrap) {
        // Row-based page (see Page Up).
        const rows = buildRowModel(lines, view.mainCols());
        if (rows.length > 0) {
          const cursorRow = cursorRowFor(rows, scrollState.cursor);
          const baseRow = cursorRow === -1 ? 0 : cursorRow;
          const destRow = Math.min(Math.max(0, baseRow + pageRows), rows.length - 1);
          const dest = logicalLineForRow(rows, destRow);
          scrollState.cursor = findNonBlankIndex(lines, dest, 1);
          scrollState.followBottom = scrollState.cursor === lastNonBlank;
          render();
        }
      } else {
        const dest = moveCursor(scrollState.cursor, pageRows, scrollState.lineCount);
        scrollState.cursor = findNonBlankIndex(lines, dest, 1);
        scrollState.followBottom = scrollState.cursor === lastNonBlank;
        render();
      }
    }

    // Up arrow / k: move the cursor one line up, skipping blank/skip lines
    if (key === "k" || key === "\x1b[A") {
      const dest = moveCursor(scrollState.cursor, -1, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, -1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Down arrow / j: move the cursor one line down, skipping blank/skip lines
    if (key === "j" || key === "\x1b[B") {
      const dest = moveCursor(scrollState.cursor, 1, scrollState.lineCount);
      scrollState.cursor = findNonBlankIndex(lines, dest, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // Shift+J: move the cursor to the next file header (diff view)
    if (key === "J" || key === "\x1b[74;2u") {
      const headers = findFileHeaderOffsets(lines);
      const next = nextFileHeaderIndex(headers, scrollState.cursor);
      if (next !== undefined) {
        if (wordWrap) {
          const rows = buildRowModel(lines, view.mainCols());
          pinHeaderToTop(scrollState, next, lastNonBlank, rows);
        } else {
          pinHeaderToTop(scrollState, next, lastNonBlank);
        }
        render();
      }
    }

    // Shift+K: move the cursor to the previous file header (diff view)
    if (key === "K" || key === "\x1b[75;2u") {
      const headers = findFileHeaderOffsets(lines);
      const prev = prevFileHeaderIndex(headers, scrollState.cursor);
      const dest = prev ?? 0;
      if (wordWrap) {
        const rows = buildRowModel(lines, view.mainCols());
        pinHeaderToTop(scrollState, dest, lastNonBlank, rows);
      } else {
        pinHeaderToTop(scrollState, dest, lastNonBlank);
      }
      render();
    }

    // g: jump the cursor to the first navigable line
    if (key === "g") {
      scrollState.cursor = findNonBlankIndex(lines, 0, 1);
      scrollState.followBottom = scrollState.cursor === lastNonBlank;
      render();
    }

    // G: jump the cursor to the last navigable line
    if (key === "G") {
      scrollState.cursor = findNonBlankIndex(lines, lines.length - 1, -1);
      scrollState.followBottom = true;
      render();
    }

    // Left arrow / h: show earlier columns (pan toward the far left)
    // In wrap mode the pan is inert — the rows are already wrapped to the width.
    if (!wordWrap && (key === "\x1b[D" || key === "h")) {
      scrollState.hScrollOffset = Math.max(0, scrollState.hScrollOffset - hScrollStep);
      render();
    }

    // Right arrow / l: show later columns (pan toward the far right)
    if (!wordWrap && (key === "\x1b[C" || key === "l")) {
      scrollState.hScrollOffset = Math.min(
        scrollState.hScrollOffset + hScrollStep,
        scrollState.maxHOffset,
      );
      render();
    }

    // Shift+H: jump to the far left of the content (horizontal offset 0)
    if (!wordWrap && (key === "H" || key === "\x1b[72;2u")) {
      scrollState.hScrollOffset = 0;
      render();
    }

    // Shift+L: jump to the far right of the content (max horizontal offset)
    if (!wordWrap && (key === "L" || key === "\x1b[76;2u")) {
      scrollState.hScrollOffset = scrollState.maxHOffset;
      render();
    }
  };

  stdin.on("data", stdinHandler);

  // SIGINT: restore the terminal, close the watcher, clear timers, exit.
  // Named refs so close() can remove them.
  function handleSigint() {
    // The editor or opencode child process owns the signal while it is
    // open (e.g. Ctrl+C aborts the launch) — difflux must not kill itself
    // out from under the child.
    if (childRunning) return;
    stdout.write("\x1b[?25h");
    restoreTerminal();
    watcher.close();
    clearInterval(pollTimer);
    clearInterval(flashTimer);
    clearInterval(statusTimer);
    clearTimeout(refreshTimer);
    exit(0);
  }
  process.on("SIGINT", handleSigint);

  // Terminal resize: re-render at new dimensions
  function handleSigwinch() {
    render();
  }
  process.on("SIGWINCH", handleSigwinch);

  // close() — tear down the session (test seam; the q/Q quit path and the
  // SIGINT handler remain the production quit paths). Idempotent on the
  // restoreTerminal() call.
  function close() {
    stdin.removeListener("data", stdinHandler);
    process.removeListener("SIGINT", handleSigint);
    process.removeListener("SIGWINCH", handleSigwinch);
    clearInterval(pollTimer);
    clearInterval(flashTimer);
    clearInterval(statusTimer);
    clearTimeout(refreshTimer);
    clearTimeout(noticeTimer);
    watcher.close();
    stdout.write("\x1b[?25h");
    restoreTerminal();
  }

  function getScrollState() {
    return {
      mode,
      selection: selectionRange(selection),
      search: { ...search },
      notice,
      scrollState: {
        cursor: scrollState.cursor,
        scrollOffset: scrollState.scrollOffset,
        hScrollOffset: scrollState.hScrollOffset,
        maxHOffset: scrollState.maxHOffset,
        followBottom: scrollState.followBottom,
        lineCount: scrollState.lineCount,
      },
      attachedTitle: attachedSession?.title ?? null,
      attachedStatus,
      attachedContextPct,
      attachedSubagents,
      attachedUpdatedAt: attachedUpdated,
      pendingRequests,
      pendingForms,
    };
  }

  return { close, getScrollState };
}
