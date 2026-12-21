/**
 * Clipboard integration for Difflux.
 *
 * copyText copies text to the system clipboard. It never throws — every
 * failure mode (missing tool, non-zero exit, timeout, spawn error) is
 * flattened into { ok: false, error: <string> }.
 *
 * Platform selection (read at call time so tests can override it):
 * - darwin: pbcopy
 * - other platforms: xclip -selection clipboard, then wl-copy
 *
 * The exec implementation is injectable for tests: execImpl(command, args,
 * { input, timeoutMs }) must return a promise that resolves on success and
 * rejects with an Error (or any throwable) on failure. The default
 * implementation uses node:child_process execFile with a short timeout and
 * feeds the text to the child's stdin.
 */

import { execFile } from "node:child_process";

/** Default short timeout (ms) for the clipboard command. */
export const CLIPBOARD_TIMEOUT_MS = 5000;

/** Commands attempted, in order, per platform family. */
const CLIPBOARD_COMMANDS = {
  darwin: [{ command: "pbcopy", args: [] }],
  other: [
    { command: "xclip", args: ["-selection", "clipboard"] },
    { command: "wl-copy", args: [] },
  ],
};

/**
 * Default exec implementation: spawn the command with execFile and write
 * `input` to its stdin. Resolves with the child's exit code on success;
 * rejects with an Error describing the failure. A non-zero exit code or a
 * spawn error rejects — the caller tries the next command.
 * @param {string} command - Executable to run.
 * @param {string[]} args - Arguments for the command.
 * @param {{ input: string, timeoutMs: number }} options - Text to write to stdin and the timeout in milliseconds.
 * @returns {Promise<number>} Resolves with the child exit code.
 */
function defaultExec(command, args, { input, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = execFile(command, args, { timeout: timeoutMs }, (error) => {
        if (error) {
          const detail = error && error.message ? error.message : "command failed";
          reject(new Error(`${command}: ${detail}`));
          return;
        }
        resolve(0);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
      return;
    }
    try {
      if (child.stdin) {
        // A dead/unavailable child emits a stdin error; the process error
        // already surfaces via the execFile callback.
        child.stdin.on("error", () => {});
        if (typeof input === "string" && input !== "") {
          child.stdin.write(input);
        }
        child.stdin.end();
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * Copy text to the system clipboard. Never throws.
 *
 * The platform chain (darwin → pbcopy; other → xclip, then wl-copy) is
 * attempted in order; the first success wins. The `execImpl` is injectable
 * for tests: execImpl(command, args, { input, timeoutMs }) must return a
 * promise that resolves on success and rejects with an Error (or any
 * throwable) on failure. The default implementation uses node:child_process
 * execFile with a short timeout and feeds the text to the child's stdin.
 *
 * @param {string} text - Text to copy.
 * @param {(command: string, args: string[], options: { input: string, timeoutMs: number }) => Promise<unknown>} [execImpl] - Injectable exec implementation (defaults to execFile).
 * @returns {Promise<{ ok: boolean, error?: string }>} { ok: true } on success; { ok: false, error } otherwise.
 */
export async function copyText(text, execImpl) {
  try {
    const impl = typeof execImpl === "function" ? execImpl : defaultExec;
    const platform = process.platform;
    const chain = platform === "darwin" ? CLIPBOARD_COMMANDS.darwin : CLIPBOARD_COMMANDS.other;
    const steps = chain.length > 0 ? chain : CLIPBOARD_COMMANDS.other;
    let lastError = null;
    for (const step of steps) {
      try {
        await impl(step.command, step.args, { input: typeof text === "string" ? text : "", timeoutMs: CLIPBOARD_TIMEOUT_MS });
        return { ok: true };
      } catch (err) {
        lastError = err instanceof Error ? err.message : (err && err.message ? String(err.message) : String(err));
      }
    }
    return { ok: false, error: lastError || "no clipboard tool available" };
  } catch {
    return { ok: false, error: "unknown error" };
  }
}
