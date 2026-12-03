# Difflux

- This is a small Node.js ESM package. The executable entrypoint is `index.js`; `npm start` runs `node index.js`.
- The CLI accepts an optional path as its first argument. It resolves that path relative to the current working directory and runs `git diff --unified=0 --no-color --no-ext-diff HEAD -- <path>`.
- Runtime requires Node.js `>=20.19.0` (enforced via the `engines` field in package.json) because `chokidar` and its dependency declare that engine requirement.
- Test suite: `npm test` runs `node --test test/difflux.test.js test/terminal.test.js test/resize.test.js test/git.test.js test/diffluxignore.test.js test/format.test.js test/config.test.js test/dialog.test.js test/dialog-keys.test.js`. Lint: `npm run lint` (eslint).

## Implemented capabilities

- One-shot diff view: `difflux [path]` — shows colored diff between HEAD and working tree; each hunk line renders with a side-by-side old/new line-number gutter (`<old> │ <new>  <content>`).
- Untracked files in the diff view (one-shot and watch): untracked files are listed via `git ls-files -o --exclude-standard` and rendered as synthetic per-file diff blocks appended after the tracked diff — plain-text files show their content as green additions (`● A ./<path>` header); binary files render as a header plus a dim `Binary file (N bytes)` note (no raw bytes); empty files render as a header plus a dim `(empty file)` note. Tracked files still use `git diff`. The untracked summary segment shows tracked counts plus a separate `· N untracked (+K)` segment. `.diffluxignore` also applies to untracked files in the diff view, and the target path filter applies to the untracked-files listing (this also fixes the tree view, which previously ignored the target for untracked files).
- Changed lines (a run of deletions followed by a run of additions in one hunk) collapse into one output line with a word-level inline diff: inserted words are highlighted green, deleted words are struck-through red, matched words render as plain text. Unpaired deletions render as `<old> │ —` with the line struck-through red; unpaired additions render as `— │ <new>` with the line highlighted green. Context lines show both numbers in plain text; `\ No newline at end of file` markers still render dim with no line number.
- Changed-files tree view: `difflux tree [path]` — shows directory tree of changed files with addition/deletion counts.
- Untracked files appear in the tree view with an "(New)" label; when both modified and untracked files exist, they are shown in separate "Modified:" and "Untracked:" sections (uses `git ls-files -o --exclude-standard -z`).
- Commit dialog (watch mode): pressing `c` opens a centered dialog that asks for a commit message; `Enter` runs `git add --all` then `git commit -m <message>`; `Esc` cancels; failures (including an empty message) are shown inside the dialog and can be retried; while a commit is in flight, all keys are ignored; the status bar and summary refresh after a successful commit. Implemented via a `commitChanges` helper in `src/git.js`, dialog rendering helpers in `src/terminal.js`, key handling in `src/watch.js`, and tests in `test/dialog.test.js` and `test/dialog-keys.test.js`.
- Live watch mode: `difflux --watch [path]` and `difflux tree --watch [path]` — uses `chokidar` filesystem notifications plus periodic `git diff` polling (default 1000ms, configurable via `--interval=1..60000`) to refresh automatically. `--interval` is validated as a finite positive integer between 1 and 60000 milliseconds.
- `.diffluxignore` support: a `.diffluxignore` file in the working directory lists gitignore-style patterns to exclude from watch/diff output (untracked files in the diff view are filtered by it; tracked-file ignore filtering is still open). Blank lines and lines starting with `#` are ignored. Default ignores (applied always): `node_modules/`, `.git/`, `dist/`, `build/`, `tmp/`, `coverage/`, `.cache/`, `.next/`, `.nuxt/`, `.vite/`, `__pycache__/`, `*.pyc`, `*.log`, `.DS_Store`.
- Plugin-tree directory: `plugin-tree/` contains an OpenCode TUI plugin (`src/index.ts`, `src/tui.tsx`, `src/ansi.ts`) that displays the changed-files tree in the OpenCode sidebar. Install by copying `plugin-tree/` into `~/.config/opencode/plugins/` and adding it to the OpenCode server config's `plugins` array.
- Custom terminal renderer with scroll anchoring: `↑`/`↓` (or `k`/`j`) to scroll, `Page Up`/`Page Down` to scroll by page, `g`/`G` to jump to top/bottom, `q` or `Ctrl+C` to quit.
- Watch mode shows a persistent top status bar (current folder name followed by the latest commit message, e.g. "myrepo: <commit message>") and a bottom status bar with scroll position. The footer also shows the current git branch (left-aligned), refreshed automatically via `git branch --show-current` on each refresh cycle.
- Git exit code 1 from `git diff` is treated as success (no changes); actual failures are rejected.
- `--no-ext-diff` is passed to Git to prevent external diff programs from executing.
- `--context=N` specifies the number of context lines in diff output (default 0, max 100). CLI flag overrides config.
- Config file support: reads `~/.config/difflux/config.json` for default values (e.g., `{"context": 3, "hScrollStep": 2, "treeIndent": 1}`). `hScrollStep` controls the horizontal pan step in watch mode (positive integer, default 1, no CLI flag override). `treeIndent` controls the tree view connector/indent width in characters (0-10, default 3, no CLI flag override), applied to both one-shot and watch tree views. CLI flags override config.
- Terminal control characters are sanitized from repository content before display, and output is sanitized/rendered safely.
- Node built-in `node:test` coverage exists for CLI behavior, interval validation, path validation, empty/changed state, .diffluxignore handling, git parsing, formatting/sanitization, and terminal rendering.
- `chokidar@^5.0.0` is used for filesystem monitoring, compatible with Node.js `>=20.19.0`.

## Remaining work

- One-shot output larger than the terminal should use `less` with `-L -R -S -X +F` when stdout is a TTY; currently no pager integration exists.
- Optional `--pager less` flag for watch mode could be added if needed.
- Terminal dimensions detection reads `LINES`/`COLUMNS` env vars first, then `process.stdout.columns`/`rows`, then a 24x80 default.
- Tests for coalesced refreshes, large-output paging, and scroll-position retention are not yet written (staged/unstaged changes, paging, and less fallback remain open).
- `.diffluxignore` filtering of tracked diff/tree output is not yet implemented (untracked files in the diff view are filtered; tracked-file filtering remains open — task 81).
