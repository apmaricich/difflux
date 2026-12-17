import { Plugin } from "@opencode/plugin/tui";
import { execFile } from "child_process";
import { createSignal } from "solid-js";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import { parseAnsi } from "./ansi";

// The CLI is resolved in this order:
// 1. The repository checkout next to this plugin (running from source / built dist).
// 2. The `difflux` command on PATH (globally installed via `./build.sh --global`).
// Never hardcode an absolute path to a machine.
const REPO_INDEX = fileURLToPath(new URL("../../index.js", import.meta.url));
const LOCAL_CLI = existsSync(REPO_INDEX)
  ? { command: process.execPath, args: [REPO_INDEX] }
  : { command: "difflux", args: [] as string[] };

async function getDiffluxTree(dir: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(LOCAL_CLI.command, [...LOCAL_CLI.args, "tree"], { cwd: dir }, (error, stdout) => {
      // Trust the exit status only: a warning on stderr must not blank a
      // valid tree that arrived on stdout.
      resolve(error ? "" : stdout.trim());
    });
  });
}

function colorToCode(name: string): string {
  if (name.startsWith("#")) {
    return name;
  }
  const map: Record<string, string> = {
    black: "black",
    red: "red",
    green: "green",
    yellow: "yellow",
    blue: "blue",
    magenta: "magenta",
    cyan: "cyan",
    white: "white",
  };
  return map[name] ?? "white";
}

function toOpenTuiStyle(style?: { fg?: string; bg?: string; bold?: boolean; underline?: boolean; italic?: boolean; dim?: boolean }) {
  if (!style) return undefined;
  const result: any = {};
  if (style.fg) result.fg = colorToCode(style.fg);
  if (style.bg) result.bg = colorToCode(style.bg);
  if (style.bold) result.bold = true;
  if (style.underline) result.underline = true;
  if (style.italic) result.italic = true;
  if (style.dim) result.dim = true;
  return Object.keys(result).length > 0 ? result : undefined;
}

export default Plugin.define({
  id: "plugin-tree.tui",
  setup(ctx) {
    let disposed = false;
    let refreshing = false;

    // Prefer the host-owned reactive store: updates are synchronous, it
    // survives plugin hot reloads, and the host re-renders the slot when
    // the store changes. Fall back to a local signal on older hosts whose
    // Context predates ctx.storage.
    let tree: () => string;
    let setTree: (value: string) => void;
    if (typeof ctx.storage?.memory === "function") {
      const [state, setState] = ctx.storage.memory<{ tree: string }>("plugin-tree", {
        initial: { tree: "" },
      });
      tree = () => state.tree;
      setTree = (value: string) => {
        setState((draft) => {
          draft.tree = value;
        });
      };
    } else {
      const [signal, setter] = createSignal<string>("");
      tree = signal;
      setTree = setter;
    }

    const refresh = async () => {
      if (disposed || refreshing) return;
      refreshing = true;
      try {
        const dir = ctx.location?.directory ?? process.cwd();
        const result = await getDiffluxTree(dir);
        if (!disposed) setTree(result);
      } catch {
        if (!disposed) setTree("");
      } finally {
        refreshing = false;
      }
    };

    refresh();
    const interval = setInterval(refresh, 30000);

    const disposeSlot = ctx.ui.slot({
      append: "sidebar.content",
      render: () => {
        if (disposed) return null;
        const treeText = tree();
        if (!treeText) {
          return null;
        }

        const segments = parseAnsi(treeText);
        const lines: any[][] = [];
        let currentLine: any[] = [];

        for (const seg of segments) {
          if (seg.text.includes('\n')) {
            const parts = seg.text.split('\n');
            for (let i = 0; i < parts.length; i++) {
              if (i > 0 && currentLine.length > 0) {
                lines.push(currentLine);
                currentLine = [];
              }
              if (parts[i].length > 0) {
                currentLine.push({ text: parts[i], style: seg.style });
              }
            }
          } else {
            currentLine.push(seg);
          }
        }
        if (currentLine.length > 0) {
          lines.push(currentLine);
        }

        return (
          <box>
            {lines.map((lineSegments) => (
              <text>
                {lineSegments.map((seg) => {
                  const style = toOpenTuiStyle(seg.style);
                  if (style) {
                    return <span style={style}>{seg.text}</span>;
                  }
                  return seg.text;
                })}
              </text>
            ))}
          </box>
        );
      },
    });

    // The host expects a cleanup function for everything the plugin owns:
    // stop polling AND release the slot claim.
    return () => {
      disposed = true;
      clearInterval(interval);
      disposeSlot();
    };
  },
});