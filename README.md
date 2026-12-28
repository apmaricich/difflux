# <img src="https://raw.githubusercontent.com/apmaricich/difflux/main/docs/icon-difflux.gif" alt="Difflux icon" width="42" height="42" /> Difflux

> A clear, live view of changes made in a Git repository—especially changes created by AI agents.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.19.0-339933?logo=nodejs&logoColor=white)](https://nodejs.org/)

Difflux is a small command-line tool that turns Git's native `git diff` output into a readable terminal experience. It compares the working tree with `HEAD`, highlights additions and deletions, renders side-by-side old/new line numbers, and watches the repository live—so you can review what an AI agent is changing in real time, jump to a line, open it in your editor, and stage or commit it from the same view.

Difflux is distributed via npm as [`difflux`](https://www.npmjs.com/package/difflux) — `npm install -g difflux` puts a `difflux` command on your `PATH` (see [Install](#install)). The OpenCode plugin ships inside the same package.

![Difflux two-pane view](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-opencode.gif)

*Live two-pane view, from the steering flow — live agent edits land, the user attaches to the running opencode session with `i` + `a`, selects a change in visual mode with `v`, then sends a message with `m`: the changed-files tree on the left, the live diff on the right.*

## Features

- Display a complete diff between `HEAD` and the working tree, with untracked files rendered as synthetic per-file blocks (plain-text files as green additions, binary files as a `Binary file (N bytes)` note, empty files as an `(empty file)` note).
- Render each hunk line with side-by-side old/new line numbers — code is syntax-highlighted (JS/TS/JSX, JSON, Clojure, Rust, Python, Bash, Lua, Swift), with the line identity rendered per the `highlight` setting (`lineBG` by default).
- Limit the diff to a specific file or directory.
- View changed files as a sorted directory tree with addition/deletion counts (untracked files labeled `(New)`).
- Watch for live changes via filesystem notifications + polling — or the two-pane `ui` view with a live sidebar.
- Navigate and search the diff (cursor line, regex search, panning), stage files, open the selection in your editor, and commit from the same view.
- OpenCode steering — three interaction modes (nav/select/app) in both views, selection mode with clipboard copy (`y`), app mode with an attach picker (`a` — can also create a new session with `n`), opencode launch (`o`), a send dialog (`m`) that pipes the typed instruction and/or a fenced selection block to a chosen OpenCode session — in the steer flow the sent text also carries the name of the file the selection came from — and a pending-request dialog (`r`) that replies to the permission requests and answers the form/question requests the session is waiting on.
- Exclude files with `.diffluxignore` (gitignore-style patterns).
- Sanitize terminal control characters from repository content before display.
- A persistent top bar (green flashing dot + bold bright `difflux` wordmark + folder + latest commit message, diff summary right-aligned), a banner row directly above the footer while a session is attached (`<icon> <title>` plus optional ` · <pct>%` and ` · N subagent(s)` tails right-aligned, with a `⏸ Permission request · <action>` affordance on the left when a permission request is pending (otherwise a `⏸ Questions · <title>` affordance when a form/question request is pending)), and a bottom bar (bold bright mode tag, dim branch/line N/M/range/file/pan segments, right-aligned watching/notice) in watch mode — every inner segment re-asserts the deep background (#161a24) after its SGR close, so no part of the bar — mode tag, dim segments, gap, hint, padding, truncation ellipsis, search prompt, banner segments — falls back to the terminal's default background.
- An OpenCode TUI plugin that renders the changed-files tree in your sidebar.

## Install

Prerequisites:

- [Node.js](https://nodejs.org/) `>=20.19.0` (required by the CLI and `chokidar`)
- [Git](https://git-scm.com/) installed and configured
- [npm](https://www.npmjs.com/) `>=10`

Install globally from npm:

```bash
npm install -g difflux
```

That puts the `difflux` command on your `PATH` — no build step needed. The package ships `index.js`, `src/`, `plugin-tree/dist/`, `plugin-tree/src/`, `plugin-tree/package.json`, `AGENTS.md`, and `README.md` / `LICENSE` (`files` whitelist); it is licensed under MIT.

Or install from a source checkout:

```bash
git clone https://github.com/apmaricich/difflux.git
cd difflux
./build.sh
npm start
```

The default build is local-only: it installs dependencies, runs `npm run lint` and `npm test`, and makes no global changes. To install the `difflux` command globally from source (opt-in):

```bash
./build.sh --global
```

That runs the same build steps and then `npm install -g .`, placing `difflux` on your `PATH`.

## Release

Releases are automated as a guarded local script:

```bash
npm run release -- <patch|minor|major>
```

The version argument is required (`patch`, `minor` or `major`). Flags:

| Flag | Description |
| --- | --- |
| `--skip-screenshots` | Skip the vhs demo-recording step |
| `--yes` | Skip the confirmation prompts (unattended) |
| `--notes-file <path>` | Use the file as the release notes, overriding the auto-generated ones |
| `--dry-run` | Print the full plan and exit 0 without touching anything (read-only; notes draft printed inline) |

Step by step:

1. **Preflight guards** — clean working tree (offending paths printed), not on `main`, `main` an ancestor of HEAD, a latest tag exists, package.json not ahead of the latest tag, the new version unused locally and remotely, lint and tests green, `gh` and `npm` authenticated, vhs present (unless `--skip-screenshots`), and the site repo found (`KB3WRY_SITE_DIR` override); a best-effort `git fetch --tags origin` runs first (warn-and-continue on failure).
2. **Version bump** — `npm version` updates `package.json` and `package-lock.json` (no commit, no tag).
3. **Demo assets** — regenerate the demo GIFs/PNGs via `docs/screenshots/run-demo.sh` (unless `--skip-screenshots`).
4. **Site assets** — copy the 5 demo assets into the kb3wry.net site repo (`~/Code/kb3wry.net/difflux/screenshots/`, override via `KB3WRY_SITE_DIR`) — copy-only, no commit in the site repo.
5. **Release notes** — draft from `git log` since the last tag (or from `--notes-file`).
6. **Confirmation** — review the notes and the new version interactively (skipped with `--yes`).
7. **Destructive chain** — commit the release branch (`git add` + `git commit`), fast-forward merge into `main`, an annotated tag (`git tag -a`), then two explicit pushes (`git push origin refs/heads/main`, then `git push origin refs/tags/<version>`) — never `--follow-tags`, which silently skips lightweight tags — then `gh release create` (with `--verify-tag`, so a missing remote tag aborts loudly) and `npm publish`. A failed push reports the specific ref that failed and what remains; it never force-pushes and never re-runs the script (which would bump the version).
8. **Verify + summary** — `npm view difflux version` must match the new version; the release URL is printed (from `gh release view`).

Steps 1–5 are local and reversible, with the site copy (step 4) the one step that writes outside the difflux repo (5 files into the kb3wry.net site repo — copy-only, no commit in the site repo). Everything destructive — commit, merge, tag, push, the GitHub release and `npm publish` — runs only after your confirmation (or with `--yes`). The release is a manual act: nothing is published without your go-ahead. The underlying npm publish mechanics (`prepack` rebuild, `prepublishOnly` lint + test) are described in [Releasing](#releasing).

## Typical workflow

Difflux is built for reviewing changes made by an AI agent. The tour:

1. Run `difflux ui` — a live two-pane view: changed-files tree on the left, the diff on the right.
2. Watch the interface update live as your AI agent makes edits.
3. Navigate to a changed line (`j`/`↓` or arrow keys) and open it in your editor with `e`.
4. Save the edit (`:wq` in vim) — watch mode resumes, refreshes, and redraws.
5. Stage the file under the cursor with `a` — it collapses under a `Staged:` section (`A` stages everything).
6. Commit with `c` — enter the message and `Enter` runs the commit; the staged state is re-checked at submit time, so the commit is correct even if the hint was stale.

### Demo assets

The release's canonical demo assets — `ui-editor.gif`, `ui-opencode.gif`, `ui-opencode-status.png`, `ui-prompt-answer.png` and `ui-question-answer.png`, one per workflow:

![Git/editor integration demo](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-editor.gif)

*Git/editor integration — live edits land, a vim edit, cursor jumps, search, stage-all and the commit dialog.*

![OpenCode steering demo](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-opencode.gif)

*OpenCode steering — live agent edits land, attach with `i` + `a`, select a change with `v`, send with `m`.*

![OpenCode status bar demo](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-opencode-status.png)

*OpenCode status bar — the attached session banner with name, context-usage percentage and subagents.*

![Permission prompt answer demo](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-prompt-answer.png)

*Permission prompt answer — the pending-request dialog with a permission row.*

![Question answer demo](https://raw.githubusercontent.com/apmaricich/difflux/main/docs/screenshots/ui-question-answer.png)

*Question answer — the form-answer dialog with one option selected.*

## Modes

Difflux runs in one of three interaction modes in both watch and two-pane views. The bold bright mode tag (`[NAV]` / `[SEL]` / `[APP]`) heads the bottom bar's left segment (omitted from the search prompt):

- **nav** — the default review mode: the full key surface (cursor, panning, search, staging, commit dialog, editor hand-off, send dialog, pending-request dialog).
- **select** — entered with `v`: movement keys extend a selection (anchored at the first selected line, the head follows the cursor); `y` copies the selection, `m` opens the steer send flow. Exit with `v` or `Esc`.
- **app** — entered with `i`: the attach picker (`a`), the opencode launch (`o`), the commit dialog (`c`) and the pending-request dialog (`r`) when a request is pending; everything else is inert. Exit with `i` or `Esc`.

Shared keys:

| Key | Action |
| --- | --- |
| `v` | Toggle select mode — in select mode, exit back to nav |
| `i` | Toggle app mode — in app mode, exit back to nav |
| `Esc` | Exit select/app to nav — in nav mode, clears an active search |
| `q` / `Ctrl+C` | Quit (any mode) |
| `/` | Start regex search (nav + select only) |
| `n` / `p` | Step between confirmed matches (nav mode) |
| `c` | Open the commit dialog (all modes) |
| `r` | Open the pending-request dialog — respond to a pending permission request or answer a pending question/form (all modes) |
| `?` | Open the keyboard-shortcuts dialog (Esc / ? / Enter to close) — all modes |

Pressing `?` pops a centered modal dialog listing the shortcuts for the current mode — the shared keys always, plus the current mode's keys — scrollable with `j` / `k` / `↑` / `↓`; `Esc` / `?` / `Enter` closes it. The dialog owns the keyboard while open, and it is inert in one-shot mode.

Nav mode — the full key chain:

| Key | Action |
| --- | --- |
| `j` / `k`, `↑` / `↓` | Move the cursor line |
| `g` / `G` | Jump to first / last navigable line |
| `Shift+J` / `Shift+K` | Jump onto the next / previous file header (diff view) |
| `h` / `l`, `←` / `→` | Pan left / right (`Shift+H` / `Shift+L` jump to the edges) |
| `a` / `A` | Stage the file under the cursor / stage everything |
| `e` | Open the file under the cursor in the editor |
| `m` | Open the send dialog — text flow (sends the typed instruction as-is) |
| `y` | Inert (no copy in nav mode) |

Select mode — movement, copy, steer send:

| Key | Action |
| --- | --- |
| `j` / `k`, `↑` / `↓` | Move the cursor and extend the selection (anchor = first selected line, head follows the cursor) |
| `g` / `G` | Jump to first / last navigable line (extending the selection) |
| `y` | Copy the selection — `Copied N line(s)` / `Copy failed: …` / `No selection` |
| `m` | Open the send dialog — steer flow (copies the selection, sends the instruction + a `File: <path>` line + a fenced block of the selection) |
| `q` | Quit |
| `v` | Exit to nav |
| `i` | Enter app mode |
| `Esc` | Exit to nav |

The selection renders as a slate fill plus a bottom-bar `start–end (N lines)` segment; the cursor stays on the head.

App mode — attach picker, launch, commit dialog:

| Key | Action |
| --- | --- |
| `a` | Open the attach picker — `j` / `k` move, Enter attaches (in-memory only), `n` creates an untitled session, Esc cancels |
| `o` | Launch opencode with the attached session — no session attached: the picker opens first, then launches on attach |
| `c` | Open the commit dialog |
| `v` | Enter select mode |
| `i` | Exit to nav |
| `Esc` | Exit to nav |

While a session is attached, the banner row directly above the footer shows the attached segment — `<icon> <title>` with the status icon before the title (`▶` green `active` / `⏸` amber `pending` / `⏸` dim `inactive`), plus an optional ` · <pct>%` context-usage tail when the endpoint answers and an optional ` · N subagent(s)` tail — the count of running child sessions of the attached session (singular "1 subagent", plural "2 subagents", hidden entirely when 0) — see [OpenCode steering](#opencode-steering). When a permission request is pending for the attached session, the left side of the banner renders the affordance — `⏸ Permission request · <action>` with an optional ` · resources: [<r1, r2>]` tail — and the attached segment moves to the right. When no permission request is pending but a form/question request is, the left side instead renders the questions affordance — `⏸ Questions · <title>` (title defaulting to `Questions`) — with permission requests always keeping priority; the attached segment and timestamp render as before.

Everything else is inert in app mode — no search, no selection, no pan, no editor, no send dialog — except `r`, which opens the pending-request dialog when a request is pending.

While any dialog or the picker is open, it owns the keyboard. The send dialog never opens while the commit dialog or the picker is open, and is inert in app mode. In word-wrap mode the pan keys are inert.

## OpenCode steering

Difflux can hand a prompt to an OpenCode session — no HTTP plumbing and no config writes: everything goes through the `opencode api` CLI.

1. **Attach (app mode)** — press `i` to enter app mode, then `a` to open the picker. Sessions are listed running-first (`▶` running / `●` attached), newest first within groups, with a 10-session display cap (fetched from a 50-session API cap) and a client-side directory filter (the current directory). `j` / `k` move, Enter attaches (the attached session is set in memory, never persisted), Esc cancels; Enter retries after an error. `n` creates an untitled session at the repo's directory (`opencode api post /api/session` with body `{"location": {"directory": <abs cwd>}}` — no title): the dialog shows a dim `Creating a session…` row while in flight (all keys inert except Esc), and on failure stays open with the error (Enter retries the create, Esc cancels); on success the created session is attached with the same `Attached to <title>` notice — in the `a` flow that attach happens without launching. The ready state also shows a dim `Press n to create a new session` line above the hint row. The attached session shows in the banner row directly above the footer bar — `<icon> <title>` with the icon before the title (`▶` in green for `active`, `⏸` in amber for `pending` / awaiting input, i.e. a pending permission or form request, `⏸` in dim grey for `inactive`) — with an optional ` · <pct>%` tail (an integer 0–100) appended after the title: the context-window usage percentage, shown only when OpenCode's experimental `/api/experimental/session/<id>/context/usage` endpoint answers (experimental — may change without compatibility guarantees — and silently omitted on any failure), and an optional ` · N subagent(s)` tail appended after the pct — the count of running child (subagent) sessions of the attached session (singular "1 subagent", plural "2 subagents", hidden entirely when the count is 0), as in `▶ My Session · 42% · 2 subagents`. The status poll fetches it from `/api/session` (parentID filter applied client-side — this server does not implement the documented children route — intersected with the already-fetched `/api/session/active` set) and silently omits the tail when the children call fails. The status is re-fetched every 5000 ms (`statusIntervalMs` io seam, default 5000) and once immediately on attach, and the frame re-renders only when the status, the percentage, the subagent count or the permission-request list actually changes; the poll is inert while a dialog is open or while a child process owns the terminal, a failing status call leaves the previous state untouched, and both the icon and the percentage are held in memory only, never persisted.
2. **Launch (app mode)** — press `o` to launch opencode in the current window with the attached session (`opencode --session <id>`). With no session attached, the attach picker opens first, and opencode launches immediately once the user attaches (or, with `n`, creates). After the launch exits — success or failure — difflux returns to nav mode; a failed launch shows a `Failed to launch opencode: <msg>` notice, while a successful launch shows no notice (plain silent resume).
3. **Send (nav/select mode)** — back in nav or select mode, press `m`. In select mode the dialog reads and copies the selected lines first (`Copied N line(s)` notice, or `Copy failed: …` / `No selection`), and sends the instruction followed by a blank line, then a `File: <path>` line (the file the selection came from — resolved at the selection's start line via the same diff/tree helpers staging and the editor use), then a blank line and a fenced code block (triple backticks, no language tag) carrying the selection. If no file resolves, the `File:` line is omitted. In nav mode no selection is read or copied and the typed instruction is sent as-is. If a session is attached, the dialog opens straight in the message phase with that session pre-picked (no session picker); otherwise it is two-phase — pick → message.
4. **Message phase** — a commit-dialog-style box: a bold centered `Send to <title>` title, a single-line input row that tail-scrolls as you type (`…` + last characters, bold `█` block cursor when idle, dim `Sending…` note while sending), an optional dim `File: <path>` row between the input row and the blank/error slot (shown only when a file resolved — the box grows from 7 to 8 rows), an error row and hint row. Enter sends — `Sent to <title>` notice on success, or an inline error with retry inside the dialog on failure; Esc cancels.
5. **Transport** — the text goes through the `opencode api` CLI (`POST /api/session/<id>/prompt` with the JSON body `{ "text": <text> }`), so no HTTP plumbing lives in difflux. The picker and the send dialog drive only the already-attached session and the chosen session, and the picker also creates new sessions via `POST /api/session` — no background polling, no writes to config files. `s` is retired (inert everywhere); `m` owns the send flow in nav and select modes.
6. **Pending requests — permissions and questions (all modes)** — while a session is attached, the status poll also parses the pending permission requests (`/api/session/<id>/permission`, via `parsePermissionRequestList` — tolerates `{data: [...]}` and bare-array payloads, drops id-less entries, normalizes action/resources/message) and the pending form/question requests (`/api/session/<id>/form`, via `parseFormList` — same tolerant reading: `{data: [...]}` and bare-array payloads, id-less entries and hidden fields dropped, type normalized to string/number/integer/boolean/multiselect/external/unknown, options kept only for string-with-options and multiselect fields, minItems/maxItems kept only as finite integers >= 0, title defaulting to `Questions`), and the banner row shows the first one (permission requests always keep priority: the banner renders the permission affordance when any permission request is pending, else the questions affordance). Press `r` to open the pending-request dialog: a centered box listing a unified list of rows — permission rows first (`1` / `y` / `Enter` → once, `2` / `a` → always, `3` / `n` → reject, decision keys on a form row inert), then form/question rows (`Enter` drops into the answering sub-flow) — with `j` / `k` / arrows moving, `Enter` → reply/open, `o` → launch opencode attached to the session (the same childRunning/openOpencodeInWatch lifecycle as app-mode `o`, closing the dialog silently), and `Esc` to dismiss. Permission replies go through the CLI (`POST /api/session/<id>/permission/<requestId>/reply` via `opencode api post` with `--data '{ "decision": <once|always|reject> }'`, plus an optional `message`), fire-and-forget; on success the dialog closes with a `Replied: <decision> to <action>` notice and the poll re-fetches, leaving the dialog open in the error state with the decision keys as the retry on failure. Pressing `Enter` on a form row enters the answering sub-flow: the form's fields render as a flat list (`▸ ` under the cursor, required fields marked with a bold `*`), with the selected field's option rows beneath it (multiselect: `○` unselected / `●` selected; single-select string: `○` / `▸●`; a `custom: true` field renders an extra `Custom…` pseudo-option row — selecting it sets an inline error and is not answerable). Unanswerable fields (plain string/number/integer/boolean/external) and hidden fields render as non-navigable informational rows (`!` marker). `j` / `k` move, `space` toggles/selects the option under the cursor (multiselect: toggle the value in `answers[key]`; single-select: radio-pick `answers[key] = value`), `Enter` validates and submits (required option-bearing fields must be answered — `Missing answers: <titles...>`; multiselect must reach minItems — `Select at least N for <title>`; over maxItems — `Select at most N for <title>`; a required unanswerable field — `Unavailable required field ('<title>') — press o to open opencode` — the answer is posted via `replyToForm` as `POST /api/session/<id>/form/<formId>/reply` with `--data '{ "answer": {key: value}}'`, unanswered optional fields omitted), `o` launches opencode (the escape hatch for free-text/custom answers — the dialog closes silently and the child takes the terminal), and `Esc` backs to the list view (draft answers discarded; `Esc` again closes the dialog and fires onCancel). On success the dialog closes with an `Answered: <title>` notice and the poll re-fetches; on failure the dialog stays open with the error inline and `o` as the escape hatch. Request ids and the title surface in the notice and the banner; `Esc` in the list view cancels.

## The interface

`difflux ui` opens the two-pane view:

- **Left sidebar** — the changed-files tree: a flat `Staged:` section, then nested `Modified:` and `Untracked:` trees. The file under the cursor is highlighted (bold + light-gray background) and the sidebar scrolls independently to keep it visible. It is display-only — every key acts on the main pane.
- **Main pane** — the live diff view with the same cursor and scroll behavior as watch mode; line numbers sit in a `<old> │ <new>` gutter.
- **Top bar** — a green bold flashing dot (#3fb950, 1s on / 1s off; blank dot column when off), the bold bright `difflux` wordmark (#dde3ee), then a dim ` · <folderName>: <commit message>` (#8b949e), with the dim diff summary right-aligned — e.g. `● difflux · myrepo: <commit message>`. One-shot output has no top bar.
- **Banner row** — a full-width row directly above the footer bar, shown only while a session is attached: the attached-session segment right-aligned (`<icon> <title>` dim, `▶` green / `⏸` amber / `⏸` dim for active / pending / inactive, plus an optional ` · <pct>%` context-usage tail from the experimental context/usage endpoint, omitted when it fails, and an optional ` · N subagent(s)` tail — the count of running child sessions of the attached session (singular "1 subagent", plural "2 subagents", hidden when 0), appended after the pct) with a dim last-updated timestamp beside it (`just now` under a minute, `N minutes ago` under an hour, the exact 12-hour time `h:MM AM/PM` at or beyond an hour with a ` · M/D/YY` date appended when the update is not on the same day; from the session record's `time.updated`, skewed/future values clamp to `just now`) and — when a permission request is pending — a `⏸ Permission request · <action>` affordance on the left in bold yellow with an optional ` · resources: [<r1, r2>]` tail (permission requests always keep priority; when only a form/question request is pending, the left side renders a `⏸ Questions · <title>` affordance instead, title defaulting to `Questions`). The left part keeps priority and the attached segment is truncated or dropped entirely when the row is too crowded (the timestamp survives, truncated only when it cannot fit at all); one row of the content area is reserved and the scroll region excludes it.
- **Bottom bar** — the bold bright mode tag (`[NAV]` / `[SEL]` / `[APP]`) on the left, then dim segments (branch, the `line N/M` cursor position, range, the file under the cursor as `./<path>`, and the horizontal pan indicator (`H x/y`, dropped in word wrap mode)), with `Watching... (q to quit)` right-aligned in dim — the search prompt renders bright (bold block cursor and red error kept), and a transient notice replaces the watching text. Both bars sit on the dark site palette (#161a24) — every inner segment re-asserts the deep background after its SGR close (including the truncation ellipsis), so no part of the bar falls back to the terminal's default background.

The full key surface (nav/select/app) is documented in the [Modes](#modes) section above. The interface-relevant keys: `j` / `k` / `↑` / `↓` move the cursor, `h` / `l` pan, `/` starts regex search — `Enter` confirms, `n` / `p` step between matches, `Esc` clears — `a` / `A` stage files, `e` opens the file in the editor, `c` commits, `r` opens the pending-request dialog, `o` launches opencode with the attached session (app mode), `m` sends a prompt (see [OpenCode steering](#opencode-steering)), and `q` / `Ctrl+C` quits.

All-lowercase queries match case-insensitively; any uppercase letter in the query makes it case-sensitive.

Regex search in the two-pane view: matches highlight orange, the bottom bar shows the `/query` prompt and the `k/N` counter.

Staged files collapse to a single line under a `Staged:` header (diff view: a bold `● ` + status marker + `./<path>` + `(+A, -D)` + a dim ` (staged)` suffix; tree view: flat single lines).

The commit dialog asks for a message and, on `Enter`, runs `git add --all` + `git commit -m <message>` when nothing is staged, or `git commit -m <message>` when something is. `Esc` cancels; failures (including an empty message) are shown inside the dialog and can be retried.

### Demo recordings

Five vhs-recorded workflows make up the demo assets — one per workflow:

| Workflow | Asset | Flow |
| --- | --- | --- |
| Git/editor integration | `ui-editor.gif` | Live edits → vim edit → cursor jumps → search → stage-all → commit dialog |
| Live-agent review / OpenCode steering | `ui-opencode.gif` | Live edits → `i` + `a` attach → `v` select → `m` send |
| OpenCode status bar | `ui-opencode-status.png` | The attached session banner — name, context-usage percentage, subagents |
| Permission prompt answer | `ui-prompt-answer.png` | Pending-request dialog with a permission row |
| Question answer | `ui-question-answer.png` | Form-answer dialog with one option selected |

Full key-by-key details (cursor anchoring, search behavior, staged/untracked rendering, editor hand-off) are in the reference below and in the [AGENTS.md](AGENTS.md).

## Terminal options

### Commands

| Command | Description |
| --- | --- |
| `difflux` | One-shot diff view (HEAD vs working tree) |
| `difflux tree` | Changed files as a directory tree with +/− counts |
| `difflux --watch` | Live diff view (filesystem notifications + polling) |
| `difflux tree --watch` | Live tree view |
| `difflux ui` | Two-pane view (sidebar + live diff) |

### Flags

| Flag | Description |
| --- | --- |
| `--watch` | Watch mode (diff and tree) — ignores the one-shot output |
| `--interval=N` | Polling interval in ms — finite positive integer, `1`–`60000` (default `1000`) |
| `--context=N` | Context lines per hunk — `0`–`100` (default `0`, overrides config) |
| `--config=PATH` | Read config from a different file |
| `--word-wrap` | Force word wrap on (overrides the config value; no `--no-word-wrap`) |
| `--no-syntax` | Disable syntax highlighting (forces `syntaxHighlight` off; no `--syntax` to enable) |
| `--stacked` | Force the stacked (paired) hunk rendering — overrides the config's `diffMode` |

Usage examples: `difflux`, `difflux tree`, `difflux ui src`, `difflux --watch src`, `difflux --context=3`.

Untracked files render in the diff view as synthetic per-file blocks after the tracked diff — plain-text files show their content as green additions, binary files render as a header plus a dim `Binary file (N bytes)` note, empty files as a header plus a dim `(empty file)` note — with a separate `· N untracked (+K)` summary segment.

### Side-by-side line numbers

Each diff line shows old and new line numbers in a gutter, separated by `│`: `<old> │ <new>  <content>`. Context lines show both numbers in plain text; a missing number is an em dash. When syntax highlighting is on (the default), the line-identity coloring follows the `highlight` setting (see below); the code itself is syntax-highlighted in every mode.

### Hunk rendering

Changed lines render **grouped** by default — within each hunk block, all deletions (red) render first, then all additions (green), each with side-by-side old/new line numbers and the gutter shape unchanged (no word-level diff). `diffMode: "stacked"` in the config file (or the `--stacked` CLI flag) restores the older paired deletion/addition interleaved rendering. With syntax highlighting on (the default), the code is syntax-highlighted in every mode, and the line identity is rendered per the `highlight` setting:

- `"lineNumberFG"` — the gutter numbers are colored red (deletion) or green (addition); the code is syntax-highlighted on a plain background.
- `"gutterBG"` — the entire gutter region (both number cells, separator, and spacing) is filled with a solid red or green background with dark text; the code is syntax-highlighted on a plain background.
- `"lineBG"` (the default) — the entire line (gutter and code) is filled with a subtle dark red or dark green background that extends to the full width of the terminal; the code is syntax-highlighted on top of it.

With syntax highlighting off (`--no-syntax` or `syntaxHighlight: false`), the code is full-line red/green text instead. The gutter and line identity are identical either way:

```text
5 │ —  let timeout = 1000;
— │ 5  let timeout = 5000;
```

Unpaired deletions render as `<old> │ —`, unpaired additions as `— │ <new>`, and context lines show both numbers in plain text. `\ No newline at end of file` markers render dim with no line number.

### `.diffluxignore`

A `.diffluxignore` file in the working directory lists gitignore-style patterns to exclude — one pattern per line; blank lines and lines starting with `#` are ignored. Patterns match the file's relative path (e.g. `dist/` matches anything under a `dist/` directory, `*.log` matches any `.log` filename). It filters untracked files in the diff view (tracked-file filtering is not yet implemented). Default ignores (always applied):

- `node_modules/`, `.git/`, `dist/`, `build/`, `tmp/`, `coverage/`
- `.cache/`, `.next/`, `.nuxt/`, `.vite/`, `__pycache__/`
- `*.pyc`, `*.log`, `.DS_Store`

### Config file

Difflux reads defaults from `~/.config/difflux/config.json`. A missing or empty file is fine (defaults apply). Nine settings:

| Setting | Default | Notes |
| --- | --- | --- |
| `context` | `0` | Context lines per hunk — `0`–`100`. CLI `--context` overrides this. |
| `hScrollStep` | `1` | Horizontal pan step per `h`/`l` press — positive integer. No CLI flag. |
| `treeIndent` | `3` | Characters inserted after the connector glyph in the tree view — `0`–`10`. No CLI flag. |
| `syntaxHighlight` | `true` | Syntax-highlight code in the diff view (JS/TS/JSX, JSON, Clojure, Rust, Python, Bash, Lua, Swift). `--no-syntax` forces it off. |
| `highlight` | `"lineBG"` | Line-identity highlight: `"lineNumberFG"` (numbers colored red/green), `"gutterBG"` (solid red/green background filled over the whole gutter region), `"lineBG"` (subtle dark red/green background filled over the whole line — default). Ignored when `syntaxHighlight` is off. No CLI flag. |
| `diffMode` | `"grouped"` | Hunk line ordering — `"grouped"` (default) renders all deletions then all additions per block; `"stacked"` renders the paired deletion/addition interleaved rendering. `--stacked` forces `"stacked"`. Diff view only (tree view unaffected). |
| `typewriterCursor` | `false` | Keep the cursor anchored to the middle of the visible window (watch mode). No CLI flag. |
| `wordWrap` | `false` | Wrap lines to the terminal width instead of panning — watch mode and one-shot output (TTY only; piped output stays raw). `--word-wrap` forces it on. |
| `sidebarWidth` | `30` | Sidebar columns — `16`–`60`, clamped so the main pane keeps ≥40 columns; the sidebar hides entirely below 100-column terminals (bottom bar shows `(sidebar hidden)`). No CLI flag. |

`--context` overrides the config's `context`; `--word-wrap` forces `wordWrap` on regardless of the config value; `--no-syntax` forces `syntaxHighlight` off; `--stacked` forces `diffMode` to `"stacked"`. `--config=PATH` points at a different file (useful for tests or alternate setups).

Display help: `difflux --help`.

## Known limitations

- Multi-line input — the send/commit dialogs are single-line; text is sanitized to one line and there is no multi-line editor.
- No session search filter — the picker/send-dialog session list has no search/filter; it shows running-first ordering, a 10-session display cap (fetched from a 50-session CLI cap), and a client-side directory filter only.

## OpenCode plugin

Difflux ships an OpenCode TUI plugin (`plugin-tree/`) that displays the `difflux tree` output in your OpenCode sidebar, auto-refreshing every 30 seconds. It preserves ANSI color formatting for additions and deletions and runs against the OpenCode workspace directory.

### Install

From npm (recommended) — install the package and copy the plugin into your OpenCode plugins directory:

```bash
npm install -g difflux
mkdir -p ~/.config/opencode/plugins
cp -r "$(npm root -g)/difflux/plugin-tree" ~/.config/opencode/plugins/
```

From a source checkout:

```bash
cp -r plugin-tree ~/.config/opencode/plugins/
```

Add the plugin to your OpenCode server config (`~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "plugins": [
    // ... other plugins
    "./plugins/plugin-tree"
  ]
}
```

Restart OpenCode after installing or configuring. The plugin resolves the CLI at runtime — first from the repository checkout next to the plugin (when running from source or the npm package), then from the `difflux` command on your `PATH` (installed via `npm install -g difflux` or `./build.sh --global`). No machine-specific paths are hardcoded.

## Releasing

Releases are driven by the automated flow described in [Release](#release); this section covers the underlying npm publish mechanics (`prepack`, `prepublishOnly`).

Difflux is distributed via npm as [`difflux`](https://www.npmjs.com/package/difflux). The version lives in `package.json`.

```bash
npm publish
```

This is a one-command flow: `prepack` rebuilds the OpenCode plugin (`plugin-tree/dist/tui.js`, which is gitignored but shipped in the tarball) and `prepublishOnly` runs `npm run lint && npm test` before the tarball is created. Inspect the contents first with `npm pack --dry-run`.

The plugin build requires `plugin-tree`'s dev dependencies once: `npm --prefix plugin-tree install` (needed by `npm pack`/`npm publish` via `prepack`).

## Regenerating the screenshots

The GIF and PNGs are rendered from a seeded example repo. Run:

```bash
./docs/screenshots/run-demo.sh
```

This reseeds `/tmp/difflux-demo` (throwaway repo, fresh git history) and records `ui` via [vhs](https://github.com/charmbracelet/vhs) (`brew install vhs`; ffmpeg is already installed) — one fresh seed and one AI-driver launch per tape, so every recording starts clean. The five workflows are `ui-editor` (git/editor integration), `ui-opencode` (OpenCode steering), `ui-opencode-status` (status bar), `ui-prompt-answer` (permission prompt answer) and `ui-question-answer` (question answer). With no arguments all five workflows render; with a tape name it renders just that one (e.g. `./docs/screenshots/run-demo.sh ui-editor`). Outputs: `docs/screenshots/ui-editor.gif` and `ui-opencode.gif` (GIFs), `ui-opencode-status.png`, `ui-prompt-answer.png` and `ui-question-answer.png` (PNGs).

## Project structure

```text
difflux/
├── index.js                  # CLI entry point
├── build.sh                  # Local build/validate script (--global for opt-in global install)
├── package.json              # Metadata, binary, files whitelist, scripts
├── plugin-tree/              # OpenCode TUI plugin (src/index.ts, src/tui.tsx, src/ansi.ts)
├── docs/screenshots/         # vhs recordings: 2 GIFs (ui-editor, ui-opencode) + 3 PNGs
                              # (ui-opencode-status, ui-prompt-answer, ui-question-answer);
                              # run-demo.sh renders the 5 workflows (ui-editor, ui-opencode,
                              # ui-opencode-status, ui-prompt-answer, ui-question-answer),
                              # + *.tape, demo-driver.mjs, seed-demo.sh
├── src/                      # cli, clipboard, config, constants, dialog, editor, format, git, highlight, ignore, modes, opencode, opencode-dialog, search, session-core, session-helpers, sidebar, terminal, ui, watch, wordwrap
└── test/                     # node:test suites (CLI, staging, search, ui, sidebar, modes, clipboard, selection, opencode, opencode-dialog, app-mode, session-core, …)
```

Both interactive views (`watch`/`ui`) are thin wiring over a shared session core (`src/session-core.js` — `createSession()` owns the watcher, polling loop, throttle, key routing, dialogs and lifecycle); `src/watch.js` and `src/ui.js` inject a per-view adapter (`isTree`/`mainCols`/`buildContent`/`renderFrame`/optional `afterNormalize`), with pure scroll/cursor/target-resolution helpers in `src/session-helpers.js`.

## Contributing

Contributions are welcome. Fork, create a descriptive branch, make changes, then run `npm test` (and `npm run lint`) before opening a pull request with a clear summary and test results. Type-checking, code generation, and CI are not configured yet.

## License

MIT — see [LICENSE](LICENSE) for details.

## Contact

- Maintainer: [apmaricich](https://github.com/apmaricich)
- Repository: [apmaricich/difflux](https://github.com/apmaricich/difflux)
- Issue tracker: [GitHub Issues](https://github.com/apmaricich/difflux/issues)
