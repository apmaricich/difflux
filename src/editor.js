/**
 * Editor command resolution and launching for Difflux.
 * resolveEditorCommand is a pure helper: no I/O, no imports, never throws.
 * openEditor is a promise-based side-effecting helper: it spawns the editor
 * in the foreground (stdio: "inherit", never detached) and resolves with the
 * child exit code on "close". It never throws synchronously and never leaves
 * the returned promise unsettled — every failure mode is flattened into a
 * rejection for the caller to handle.
 */

import { spawn } from "node:child_process";

/**
 * Resolve the editor command from the environment.
 * $EDITOR is read first; $VISUAL is the fallback. An environment value is
 * treated as unusable when it is missing, not a string, or trims to empty.
 * When nothing is usable, falls back to vim.
 * The value is split on /\s+/ naively — no quoting support: "code --wait"
 * yields { cmd: "code", args: ["--wait"] }.
 * Never throws.
 * @param {object} [env=process.env] - Environment object to read.
 * @returns {{cmd: string, args: string[]}} Editor command and arguments.
 */
export function resolveEditorCommand(env = process.env) {
  try {
    const source = env !== null && typeof env === "object" ? env : {};
    for (const key of ["EDITOR", "VISUAL"]) {
      const value = source[key];
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (trimmed === "") continue;
      const [cmd, ...args] = trimmed.split(/\s+/);
      if (!cmd) continue;
      return { cmd, args };
    }
    return { cmd: "vim", args: [] };
  } catch {
    return { cmd: "vim", args: [] };
  }
}

/**
 * Open a file in the editor. Resolves with the child exit code when the child
 * emits "close"; rejects with the Error when the child emits "error" (e.g. a
 * missing editor binary). Never throws synchronously and never leaves the
 * returned promise unsettled.
 *
 * Vim convention: `<editor> <args> +<line> <path>` — the `+<line>` argument
 * (only present when target.line is a finite number) goes BEFORE the path
 * argument, so the editor jumps straight to the line.
 *
 * Never detached: the child inherits the difflux process's stdio and exits
 * with the same terminal session.
 *
 * @param {string} currentDir - Working directory for the child (cwd).
 * @param {{path: string, line?: number}} target - File to open, relative to currentDir; line is an optional finite number.
 * @returns {Promise<number|null>} Resolves with the child exit code (null when the child exited by signal).
 */
export async function openEditor(currentDir, target) {
  try {
    if (!target || typeof target.path !== "string" || target.path === "") {
      throw new Error("openEditor: target requires a non-empty path");
    }
    const { cmd, args } = resolveEditorCommand();
    const argv = [...args];
    if (typeof target.line === "number" && Number.isFinite(target.line)) {
      argv.push(`+${target.line}`);
    }
    argv.push(target.path);
    return await new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      let child;
      try {
        child = spawn(cmd, argv, { stdio: "inherit", cwd: currentDir });
      } catch (err) {
        // Synchronous spawn failure (invalid options/args): flatten it into a
        // rejection so the caller always gets a settled promise.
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
