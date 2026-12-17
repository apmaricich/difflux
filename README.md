# Difflux

> A clear, live view of changes made in a Git repository—especially changes created by AI agents.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

> Difflux is not published to npm and has no CI configured yet. It is installed from this
> repository and run with Node.js directly.

## About the Project

Difflux is a small command-line tool that turns Git's native `git diff` output into a more readable terminal experience. It compares the current working tree with `HEAD`, highlights additions and deletions, and lets you inspect changes within a specific directory.

The tool was built to make it easier to review what an AI agent is changing in an application. Live monitoring shows those changes as they happen, while a custom terminal renderer helps you keep your place when reviewing a long diff.

![Example diff output](./docs/screenshots/diff-output.png)

## Features

- Display a complete diff between `HEAD` and the current working tree.
- Render untracked files as green additions in the diff view (binary files as a header plus a "Binary file (N bytes)" note, empty files as a dim "(empty file)" note), with a separate `· N untracked (+K)` summary segment.
- Render each hunk line with side-by-side old/new line numbers (`old │ new  <content>`). In the default "stacked" mode each paired deletion renders on its own red line and each paired addition on its own green line (full-line coloring, no word-level diff). The "inline" mode collapses each pair into a single line with word-level highlighting — inserted words highlighted green, deleted words rendered red.
- Limit output to a specific file or directory.
- View changed files as a sorted directory tree with addition and deletion counts, including untracked files labeled "(New)".
- Watch a repository for live changes using filesystem notifications plus periodic polling.
- Two-pane view: `difflux ui [path]` — the changed-files tree in a left sidebar, the live diff in the main pane, and the sidebar highlight follows the file under the cursor.
- Move and keep a highlighted cursor line while reviewing long outputs (optionally keep it centered in the window with the `typewriterCursor` config option).
- Configure the watch refresh interval from 1 to 60,000 milliseconds.
- Configurable number of context lines per diff (via `--context` or the config file).
- Exclude files and directories with `.diffluxignore` (gitignore-style patterns).
- Sanitize terminal control characters from repository content before displaying it.
- Persistent top status bar showing the current folder name followed by the most recent commit message in watch mode.
- An OpenCode TUI plugin that renders the changed-file tree in the sidebar.

![Live watch mode](./docs/screenshots/live-watch.png)

## Built With

- [Node.js](https://nodejs.org/) — JavaScript runtime
- [npm](https://www.npmjs.com/) — package installation and command execution
- [Chokidar](https://github.com/paulmillr/chokidar) — filesystem event monitoring
- [Git](https://git-scm.com/) — version control and diff engine

![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.19.0-339933?logo=nodejs&logoColor=white)
![npm](https://img.shields.io/badge/npm-%3E%3D10-cc3432?logo=npm&logoColor=white)
![Chokidar](https://img.shields.io/badge/Chokidar-5.0.0-000000?logo=nodejs&logoColor=white)
![Git](https://img.shields.io/badge/Git-%3E%3D2.0-F05032?logo=git&logoColor=white)

## Getting Started

### Prerequisites

Install the following before running Difflux:

- [Node.js](https://nodejs.org/) version `20.19.0` or newer
- [Git](https://git-scm.com/) installed and configured
- [npm](https://www.npmjs.com/) version `10` or newer

No environment variables or additional configuration are required.

### Install the Project

Clone the repository and install its local dependencies (and run the linter and test suite):

```bash
git clone https://github.com/apmaricich/difflux.git
cd difflux
./build.sh
```

The default build is local-only: it installs dependencies, runs `npm run lint` and `npm test`, and makes no global changes.

### Run in Development

Start the local CLI from the repository:

```bash
npm start
```

Difflux compares the current directory with `HEAD`. To inspect a subdirectory, provide its relative path:

```bash
npm start -- src
```

To install the `difflux` command globally (opt-in), run:

```bash
./build.sh --global
```

This runs the same build steps and then `npm install -g .`, placing the `difflux` command on your PATH. Installing globally is only needed to run the CLI from any directory; the local `npm start` / `./build.sh` path is sufficient otherwise.

### Packaging

The package is `private` and not published to npm. Node.js `>=20.19.0` is required (enforced via the `engines` field in `package.json`), and the `files` whitelist in `package.json` ships only `index.js`, `src/`, `plugin-tree/src/`, `plugin-tree/package.json`, and `AGENTS.md`. The package is licensed under MIT (see [LICENSE](LICENSE)).

## Usage

### Show a Repository Diff

Display all unstaged and staged changes relative to `HEAD`:

```bash
difflux
```

Untracked files appear as green additions rendered from synthetic per-file diff blocks, after the tracked diff. Plain-text files show their content; binary files render as a header plus a dim `Binary file (N bytes)` note (no raw bytes); empty files render as a header plus a dim `(empty file)` note. Tracked files still come from `git diff`, and the summary line combines tracked counts with a separate untracked segment:

```text
1 file changed, +1 -0 · 1 untracked (+1)
```

Or run the repository-local copy:

```bash
npm start
```

### Inspect a Directory

Limit the diff to a file or directory inside the current working directory:

```bash
difflux src/agents
```

The target also filters untracked files in the diff view (and in the tree view). A clean path produces no diff output.

### Show Changed Files as a Tree

Use the `tree` command to display a tree of changed files with their addition and deletion counts. Untracked files appear under an `Untracked:` section labeled "(New)", and the target path filters untracked files too:

```bash
difflux tree
```

Or restrict the view to a directory:

```bash
difflux tree src
```

### Watch for Live Changes

Run the normal diff view in watch mode — untracked files render the same way as in one-shot mode:

```bash
difflux --watch
```

Inspect a subdirectory while it changes:

```bash
difflux --watch src
```

The default polling interval is `1000` milliseconds. The `--interval` option accepts a finite, positive integer from `1` to `60000`.

### Watch the Changed-File Tree

Watch the `tree` output as files are added, changed, or removed:

```bash
difflux tree --watch
```

Customize the polling interval:

```bash
difflux tree --watch --interval=250
```

Watch mode displays a persistent top status bar showing the current folder name followed by the most recent commit message, and a bottom status bar showing the git branch, the `line N/M` cursor position, and the horizontal pan indicator (e.g. `H 0/12`), with `Watching... (q to quit)` right-aligned. The top status bar remains visible while scrolling.

When word wrap is enabled (`wordWrap: true` in the config file, or the `--word-wrap` flag), long lines are wrapped to the terminal width instead of being panned horizontally: the view wraps each line across as many rows as it needs (each row never exceeds the terminal width, with the ANSI SGR state re-asserted on continuation rows), the `H x/y` indicator is dropped, and the pan keys become inert.

Terminal controls:

- `j` / `↓` — move the highlighted cursor line down one line
- `k` / `↑` — move the highlighted cursor line up one line
- `Page Up` / `Page Down` — move the highlighted cursor line up / down one page
- `g` / `G` — jump the highlighted cursor line to the first / last navigable line
- `Shift+J` / `Shift+K` — jump the highlighted cursor line to the next / previous file header (diff view); the jumped-to header is pinned to the top of the visible window so the file can be reviewed below it (with `typewriterCursor` enabled, the header is re-centered in the window instead)
- `/` — search the content lines (regex): the prompt appears in the bottom status bar as you type, matches highlight in orange (including on the cursor line), `Enter` confirms, `n` / `p` move the cursor to the next / previous match (wrapping around the ends; when the matched term is off the screen the view pans horizontally so the full term is visible, preferably centered, keeping H=0 when the term fits there), `Esc` clears the search
- `h` / `←` and `l` / `→` — pan left / right (inert in word wrap mode)
- `Shift+H` / `Shift+L` — jump to the far left / right of the content (inert in word wrap mode)
- `a` — stage the file under the cursor (diff view: the file whose header is at-or-above the cursor; tree view: the file line under the cursor)
- `A` — stage all changes (`git add --all`)
- `c` — open the commit dialog
- `e` — open the selection in the editor (diff view: the file under the cursor — the gutter line's new-side line number, falling back to the hunk start for deletion-only lines, falling back to the file for header/metadata/gap lines; tree view: the file line under the cursor)
- `q` — quit the watcher
- `Ctrl+C` — stop the watcher

The cursor is the single highlighted line (full-width reverse video), and the view scrolls to keep it visible. The cursor never rests on a blank line, an `@@` hunk-anchor line, or a `··· N unchanged lines ···` gap-marker line — all stay displayed (dim), and every move snaps it to the nearest navigable line; after a content refresh it stays at its line (snapped off those lines), following the last navigable line if it was at the bottom. The shortcut list above is for watch mode only.

When `typewriterCursor` is enabled, the cursor stays anchored to the middle of the visible window most of the time, only moving within the window toward the top/bottom edge when scrolling is not possible (top/bottom of content); with it enabled, `Shift+J`/`Shift+K` land the cursor on the header with the header centered rather than pinned to the top.

Pressing `c` in watch mode opens a centered commit dialog that asks for a commit message. Type the message and press `Enter` to commit. The dialog hint line is dynamic: it reads `Enter to commit` while the staged state is being checked, `Enter to stage everything & commit` when nothing is staged, and `Enter to commit staged files` when something is staged. The hint is advisory — Difflux re-checks the index at submit time, so the commit is correct even if the hint is stale. If nothing is staged, Difflux runs `git add --all` followed by `git commit -m <message>`; if something is already staged, it does not stage anything more and runs only `git commit -m <message>`, committing exactly the staged changes and leaving unstaged and untracked files untouched. After a successful commit the status bar and scroll position summary refresh automatically. `Esc` cancels the dialog. Failures (including an empty message) are shown inside the dialog and can be retried. While a commit is in flight, all keys are ignored.

Pressing `a` in watch mode stages the file under the cursor — in the diff view, the file whose `●` header is nearest at-or-above the cursor; in the tree view, the file line under the cursor (directory lines, section headers, blank lines, and the root line are no-ops). Staged files render collapsed at the top of the watch view: each staged file — including partially-staged files — collapses to a single line under a plain `Staged:` header, in the diff view as a bold `● ` + status marker + `./<path>` + `(+A, -D)` + a dim ` (staged)` suffix (tree view: flat single lines with no marker), with the modified and untracked sections unchanged below it. The collapsed lines count as file headers, so `a` stages the file under them and the cursor keys (including `Shift+J`/`Shift+K`) treat them like other `● ` headers. Pressing `A` (Shift+A) stages all tracked changes plus untracked files via `git add --all`. After either, the view refreshes; untracked files staged via `a` drop out of the untracked block on refresh. A transient dim bottom-bar notice confirms the result (e.g. `Staged ./path`, `Staged all changes`, `Failed: <message>`, `No file under cursor`), replacing the right-aligned `Watching... (q to quit)` text and fading after ~2 seconds. Staging does not commit anything.

Pressing `e` in watch mode opens the file under the cursor in your editor — in the diff view, the file whose `●` header is nearest at-or-above the cursor, at the gutter line's new-side line number (for a deletion-only line, the new-side start of the nearest hunk anchor at-or-above it; for header, metadata, gap, or bare-anchor lines, the file with no line number); in the tree view, the file line under the cursor (directory lines, section headers, blank lines, and the root line are no-ops). Difflux suspends watch mode: it restores the terminal (raw mode off, stdin paused), launches `$EDITOR` — falling back to `$VISUAL`, then vim — with the file passed as the last argument, at the `+<line>` argument before the path when the cursor line carries a file line number, and waits for the editor to exit before re-entering watch mode. While the editor is open the view does not refresh or re-render, stdin is paused, and `Ctrl+C` is left to the editor. On success there is no notice — watch mode simply resumes, refreshes, and redraws. If nothing is under the cursor, a transient dim bottom-bar notice confirms the result (`No file under cursor`). If the editor cannot be launched (e.g. it is missing), a transient dim bottom-bar notice confirms the failure (`Failed to launch editor: <message>`) and watch mode resumes. The file is passed relative to the current working directory; the editor runs in the foreground with inherited stdio — it is never detached.

Pressing `/` in watch mode opens a regex search over the content lines — both the diff and the tree views — pre-filling the prompt with the confirmed query when one is set. The bottom bar shows the `/<query>` prompt as you type, with a `k/N` counter and the `line N/M` cursor position; matches highlight orange (background + bold) in the content — including on the cursor line, which keeps its full-width reverse video with the orange span on top of it. The search runs against the full content lines, not just the visible window, and matches per line (patterns containing newlines never match). `Enter` confirms the search — keeping the highlight while discarding the stale draft. `n` / `p` move the cursor between matched lines, wrapping around the ends — when the matched line is an `@@` anchor or an unchanged-count gap line, the cursor snaps to the nearest navigable line while the highlight and the `k/N` counter still track the matched line; when the matched term is off the screen, the view pans horizontally so the full term is visible on the destination line (preferably centered), keeping H=0 when the term fits there. `Esc` clears the search entirely, highlight included. An invalid regex highlights nothing while typing, and `Enter` on a broken regex rejects it with an inline red `Invalid regex: <error>` message in the bottom bar. The search survives content refreshes and cursor movement — matches recompute on every render. The search applies to watch mode only; there is no CLI flag.

### Two-pane view

`difflux ui [path]` opens a live two-pane view: a fixed-width changed-files tree in a left sidebar and the same live diff view `difflux --watch` renders in the main pane. The sidebar mirrors the data the watch tree shows — a flat `Staged:` section, then a nested `Modified:` tree, then a nested `Untracked:` tree — and the main pane renders the diff view with the same cursor and scroll behavior as watch mode. It uses the same `--interval`, `--context`, and `--word-wrap` flags as `--watch`:

```bash
difflux ui
difflux ui src
difflux ui --interval=250 src
```

As the cursor scrolls through the file contents, the file the cursor is within is highlighted in the sidebar (bold + light-gray background), and the sidebar scrolls to keep the highlighted line visible — independently of the main pane's scroll offset. The file rule is the same one `a` (stage) and `e` (editor) use — the nearest `● ` file header at-or-above the cursor — so the sidebar highlight, staging, and editor all agree about which file is "under" the cursor; when the cursor is above every header (or the diff is empty), no file is highlighted and the bottom bar omits the file segment.

The `ui` command inherits the full watch key surface: `j`/`k` and arrow keys, `Page Up`/`Page Down`, `g`/`G`, `Shift+J`/`Shift+K`, `/` search with `n`/`p`, `a`/`A` staging, `c` commit dialog, `e` editor, pan keys (`h`/`l`, `Shift+H`/`Shift+L`), and `q`/`Ctrl+C` to quit. The pan keys and the `H x/y` indicator behave exactly like watch mode.

The sidebar is display-only: it never consumes keys — every key acts on the main pane. The bottom status bar shows the file under the cursor as a `./<path>` segment (and `(sidebar hidden)` in narrow terminals). In word wrap mode the sidebar truncates with an ellipsis (never wraps) and the `H x/y` indicator stays inert — the same rule as watch mode in wrap mode.

Below 100 columns the sidebar is hidden entirely: the main pane takes the full width and the bottom bar shows `(sidebar hidden)` in place of the file segment.

The sidebar's requested width is configurable via `sidebarWidth` (columns, default `30`, range `16`–`60`, no CLI flag). The requested width is clamped so the main pane keeps at least 40 columns — including the 1-column divider — and the sidebar is hidden entirely below 100 columns.

The two-pane view is the next evolution of `--watch`, not a replacement: `--watch`, `tree --watch`, and the one-shot view are unchanged.

### Ignore Files with `.diffluxignore`

Create a `.diffluxignore` file to tell Difflux to ignore specific files and directories when watching for changes and when rendering the diff view. This is useful for excluding build output, generated files, or other noise. It filters untracked files in the diff view (tracked-file ignore filtering is not yet implemented).

```bash
echo "dist/" > .diffluxignore
echo "node_modules/" >> .diffluxignore
echo "*.log" >> .diffluxignore
```

The file supports one pattern per line. Blank lines and lines starting with `#` are ignored. Patterns are gitignore-style and are matched against the file's relative path (e.g. `dist/` matches any file under a `dist/` directory, `*.log` matches any `.log` filename).

By default, Difflux ignores:
- `node_modules/`
- `.git/`
- `dist/`, `build/`, `tmp/`, `coverage/`
- `.cache/`, `.next/`, `.nuxt/`, `.vite/`
- `__pycache__/`
- `*.pyc`, `*.log`, `.DS_Store`

### Context Lines

The diff view shows no context lines by default. Use `--context=N` to include `N` lines of context per hunk (`0`–`100`):

```bash
difflux --context=3
difflux --context=3 src
```

### Side-by-side Line Numbers

Each line in the diff view shows the old and new line numbers in a gutter, separated by a box-drawing pipe: `<old> │ <new>  <content>`. Context lines show both numbers in plain text; a missing number is shown as an em dash.

Changed lines (a run of deletions followed by a run of additions in one hunk) render differently in the two hunk modes. In the default "stacked" mode, each paired deletion renders on its own line as red text with gutter `<old> │ —`, followed by the paired addition as green text with gutter `— │ <new>` — full-line coloring, no word-level diff:

```text
5 │ —  let timeout = 1000;
— │ 5  let timeout = 5000;
```

In the "inline" mode, changed lines collapse into a single output line with a word-level inline diff — the inserted words render in green text, the deleted words are rendered red, and matched words render as plain text.

```text
3 │ 3  function render(input) {
5 │ 5  let timeout = 5000;
— │ 6  handle("fatal")
```

The middle line in the inline example is a changed line: the inserted word (`5000`) is rendered in green text and the deleted word (`1000`) is rendered in red; matched words render as plain text. A context line shows both numbers in plain text, and a missing number is an em dash.

Unpaired deletions render as `<old> │ —` with the whole line rendered in red text; unpaired additions render as `— │ <new>` with the whole line rendered in green text. Deleted lines never render with strikethrough.

`\ No newline at end of file` markers still render dim as metadata, with no line number.

### Configuration File

Difflux reads defaults from `~/.config/difflux/config.json`. Seven settings are supported: `context`, `hScrollStep`, `treeIndent`, `hunkDisplay`, `typewriterCursor`, `wordWrap`, and `sidebarWidth`:

```json
{
  "context": 3,
  "hScrollStep": 2,
  "treeIndent": 1,
  "hunkDisplay": "stacked",
  "typewriterCursor": true,
  "wordWrap": true,
  "sidebarWidth": 30
}
```

- `context` — default number of context lines per hunk (`0`–`100`).
- `hScrollStep` — horizontal pan step in watch mode; how many characters the view pans left/right per `h`/`l` or arrow key press (positive integer, default `1`). No CLI flag overrides it.
- `treeIndent` — characters inserted after the angle/vertical glyph in the tree view connector and prefix; `0` = single-character `├`/`└` connector, `3` = current default (range `0`–`10`). No CLI flag overrides it.
- `hunkDisplay` — how paired deletions and additions render. `"stacked"` (default) renders one line per deletion (red, gutter `<old> │ —`) followed by one line per addition (green, gutter `— │ <new>`), full-line coloring, no word-level diff; `"inline"` renders one line per pair with a word-level diff. No CLI flag overrides it.
- `typewriterCursor` — boolean, default `false`, watch-mode only. When `true`, the cursor stays anchored to the middle of the visible window and the view scrolls to follow it (instead of edge-only scrolling); `Shift+J`/`Shift+K` still jump to a file header, but the view re-centers the header rather than pinning it to the top of the window. No CLI flag overrides it.
- `wordWrap` — boolean, default `false`. When `true`, watch mode wraps long lines to the terminal width instead of requiring horizontal panning (the `h`/`l`/`Shift+H`/`Shift+L` pan keys and the `H x/y` indicator become inert); one-shot output wraps too, but only when stdout is a TTY — piped one-shot output stays raw. The `--word-wrap` CLI flag forces `wordWrap` on; there is no `--no-word-wrap` — drop the flag and the config value applies.
- `sidebarWidth` — columns, default `30`, range `16`–`60`; no CLI flag override; clamped to `totalWidth − 41` so the main pane keeps ≥40 columns (including the divider); the sidebar is hidden entirely below 100-column terminals (bottom bar shows `(sidebar hidden)`).

The CLI `--context` flag overrides the config file's context value; `hScrollStep`, `treeIndent`, `hunkDisplay`, and `typewriterCursor` have no CLI flag. `--word-wrap` forces `wordWrap` on regardless of the config file value — there is no `--no-word-wrap`, so to turn wrap mode off, drop the flag and set the config value to `false`. A missing or empty config file is fine (defaults apply). Use `--config=PATH` to point at a different file — useful for tests or alternate setups.

### Display Help

Show all available commands and options:

```bash
difflux --help
```

## OpenCode Plugin

Difflux includes an OpenCode TUI plugin that displays the changed-files tree in your sidebar, automatically refreshing every 30 seconds. This gives you live visibility into what's being modified without needing to manually run `difflux tree`.

### Features

- Displays the `difflux tree` output directly in the OpenCode sidebar
- Auto-refreshes every 30 seconds to show new changes
- Preserves ANSI color formatting for additions and deletions
- Runs in the current OpenCode workspace directory

### Installation

The plugin is located in the `plugin-tree/` directory of this repository. To install:

```bash
# Copy the plugin to OpenCode's plugins directory
cp -r plugin-tree ~/.config/opencode/plugins/
```

### Configuration

Add the plugin to your OpenCode server configuration (`~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "plugins": [
    // ... other plugins
    "./plugins/plugin-tree"
  ]
}
```

Restart OpenCode after installing or configuring the plugin.

Note: the plugin resolves the CLI at runtime — first from the repository checkout
next to the plugin (when running from source), then from the `difflux` command on
your `PATH` (installed via `./build.sh --global`). No machine-specific paths are
hardcoded; it runs against the OpenCode workspace directory.

## Project Structure

```text
difflux/
├── AGENTS.md              # Project and development notes
├── build.sh               # Local build/validate script (--global for opt-in global install)
├── index.js               # CLI entry point
├── LICENSE                # MIT license
├── package.json           # Package metadata, binary, files whitelist, and scripts
├── package-lock.json      # Reproducible dependency versions
├── plugin-tree/           # OpenCode TUI plugin
│   ├── src/
│   │   ├── index.ts       # Plugin server definition
│   │   ├── tui.tsx        # Plugin TUI component
│   │   └── ansi.ts        # ANSI color parser
│   └── package.json       # Plugin package metadata
├── docs/
│   └── screenshots/       # README screenshots
├── src/
│   ├── cli.js             # CLI argument parsing
│   ├── config.js          # Config file reading and validation
│   ├── constants.js       # ANSI codes and configuration constants
│   ├── format.js          # Output formatting and sanitization
│   ├── git.js             # Git command execution and parsing
│   ├── sidebar.js         # Sidebar model builder (two-pane view)
│   ├── terminal.js        # Terminal dimensions and rendering
│   ├── ui.js              # Two-pane view lifecycle (sidebar + main pane)
│   └── watch.js           # Live watch mode with filesystem monitoring
├── test/
│   ├── difflux.test.js    # CLI integration tests
│   ├── diffluxignore.test.js
│   ├── format.test.js     # Formatting and sanitization tests
│   ├── git.test.js        # Git parsing tests
│   ├── resize.test.js     # Terminal resize handling tests
│   ├── sidebar.test.js    # Sidebar model tests
│   ├── terminal.test.js   # Terminal dimension and status bar tests
│   ├── ui.test.js         # Two-pane view tests
│   └── ui-frame.test.js   # Composite frame tests
└── README.md              # User documentation
```

## Contributing

Contributions are welcome. Please follow these steps:

1. Fork the repository.
2. Create a descriptive feature or fix branch.
3. Make the requested changes.
4. Run the test suite with `npm test`.
5. Start the CLI with `npm start` to verify the change manually.
6. Open a pull request with a clear summary and relevant test results.

Difflux uses Node.js's built-in `node:test` runner. The `npm test` script runs the full suite; `npm run lint` runs ESLint. `./build.sh` exercises both (and is the local build/validate step). Type-checking, code generation, and CI are not configured yet.

## License

MIT — see [LICENSE](LICENSE) for details.

## Contact

- Maintainer: [apmaricich](https://github.com/apmaricich)
- Repository: [apmaricich/difflux](https://github.com/apmaricich/difflux)
- Issue tracker: [GitHub Issues](https://github.com/apmaricich/difflux/issues)
