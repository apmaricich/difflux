# Tree Sidebar — Design Notes (task #130)

> Status: **Phases 1–4 shipped 2026-12-17.** `difflux ui` is implemented and
> shipped. This document records the design options, the decisions made, and
> the phase plan — the phase table and open questions below are kept as the
> record of the process.
> Goal of this document: record the design options for the two-pane
> (sidebar + main view) interface, the recommended approach, the open
> questions, and a phased implementation plan. Once the open questions are
> answered, each phase becomes a task in the task manager.

> **Decisions (recorded 2026-12-17):**
> 1. **Command shape** — new `difflux ui` subcommand (bare `difflux` and
>    `--watch`/`tree --watch` stay untouched).
> 2. **Focus model** — display-only sidebar in phase 1; all keys work on the
>    main pane. Focusable sidebar is a follow-up.
> 3. **Sidebar content** — nested directory tree, consistent with `difflux tree`.
> 4. **Staged files** — collapsed flat at the top of the sidebar, matching
>    `--watch`.

## Completion (2026-12-17)

Shipped:

- `difflux ui` — new `src/ui.js` lifecycle (`runUi`, mirroring `runWatch`), CLI wiring, and `sidebarWidth` config (16–60, default 30, no CLI flag).
- Sidebar + composite frame — `src/sidebar.js` model builder (`buildSidebarModel` / `findFileLineIndex` / `sidebarOffsetFor`), `renderUiFrame` in `src/terminal.js` (additive; `renderWatchFrame` unchanged), file-highlight sync with independent sidebar scroll, narrow-terminal fallback.
- Full watch key surface through the composite frame — search, staging, editor, commit dialog, notices, pan keys, wrap mode (`--watch`/`tree --watch`/one-shot unchanged).
- Docs — README two-pane section, configuration, and project-structure entries; AGENTS.md capability bullet.

Intentionally deferred (task #139):

- Shared-session refactor (extract a shared `runWatchSession` from `watch.js`).
- Sidebar keyboard focus + navigation.
- Search-in-sidebar matches.

Not done: the phase-4 screenshot mentioned in the phase table — deliberately not generated in this pass; it needs a live two-pane run captured from a demo repo.

## 1. The feature

The task describes a new interactive interface:

- Running `difflux` (or `difflux ui`) brings up a two-pane view.
- The **left sidebar** shows the changed-files tree (the same data
  `difflux tree --watch` renders).
- The **main view** shows the live diff view (the same data
  `difflux --watch` renders).
- As the cursor scrolls through file contents in the main view, the file the
  cursor is currently within is **highlighted in the tree view**.

This is the next evolution of the interactive interface — a natural follow-on
to the existing `--watch` and `tree --watch` modes, not a replacement for
them.

## 2. Framing

The feature is really three pieces:

1. **Layout** — split the screen into sidebar + main pane, with a divider,
   kept in sync on refresh and resize.
2. **Sync** — map the main-view cursor to the file it lives in, and highlight
   (and scroll) that file in the sidebar.
3. **Lifecycle** — watch mode's chokidar + polling loop, the status bars,
   and all existing keys (`j`/`k`, page up/down, `g`/`G`, `Shift+J`/`Shift+K`,
   `/` search, `a`/`A` staging, `c` commit dialog, `e` editor, `q` quit) —
   now running over a two-pane frame.

Everything else — git plumbing, ignore rules, config, search, dialog,
word-wrap, staging/editor resolution — is already built and should be
reused unchanged.

## 3. Major design decisions (and options)

### 3.1 How the new mode is exposed

| Option | Pros | Cons |
|--------|------|------|
| **A. New subcommand `difflux ui`** (recommended) | Existing `difflux` / `--watch` / `tree --watch` stay byte-for-byte identical; opt-in; easy to test in isolation; the `ui` name reads well in `difflux ui src`. | Slightly more CLI surface area. |
| B. Make bare `difflux` open the new UI | "A simple `difflux` is run" as the task hints. | Breaks the current one-shot default; one-shot diff output is the most common entry point; breaks the README contract. Not recommended without an explicit product decision. |
| C. Extend `difflux --watch` with a `--sidebar` flag | One interactive mode, one entry point. | Forks the render path and the key handling into two experimental shapes; hard to keep the plain watch mode clean; flag-heavy. |

**Recommendation: A.** `difflux ui` (and `difflux ui <path>`, `difflux ui --interval=...`) is a new, separate command that leaves `--watch` untouched. Bare `difflux` and `difflux --watch` keep their current behavior. Revisit B only if the team decides the new interface should become the default.

### 3.2 Screen layout

```
┌────────────────────────────────────────────────────────────────┐
│ myrepo: <commit message>              (+a, -d counts)           │  top bar (full width, shared)
├───────────────┬────────────────────────────────────────────────┤
│ Sided:        │                                                 │
│   .           │  ./file1.js  (+A, -D)                           │
│   ├─ dir/     │  ●  file1.js                                    │
│   ├─ file1.js │    @@ -1,1 +1,1 @@                              │
│   └─ file2.js │      ...                                        │
│               │                                                 │  main pane (diff view)
│ Untracked:    │                                                 │
│   file3.js    │                                                 │
├───────────────┼────────────────────────────────────────────────┤
│ branch · line 41/230 · ./src/file1.js · H 0/12   Watching... (q) │  bottom bar (full width)
└───────────────┴────────────────────────────────────────────────┘
```

- Top and bottom bars span the full terminal width, unchanged in look.
- Main pane gets the rest of the width (minus the sidebar and a 1-column
  divider); the sidebar is fixed-width and truncates, never wraps.
- **Sidebar collapse**: below a minimum total width (recommend ~100 cols)
  the sidebar is hidden and the main pane gets the full width; the bottom
  bar shows `sidebar hidden (narrow terminal)` in place of the file segment
  instead of guessing a too-small sidebar.
- Alternative considered: proportional sidebar (e.g. one third of the width).
  Rejected for the first iteration — fixed width is predictable, easy to
  unit-test, and avoids re-computing layout on every resize.

### 3.3 Sidebar width and config

- `sidebarWidth` config key, integer in **[16, 60]** columns, **default 30**
  (no CLI flag override — consistent with `treeIndent` and `hScrollStep`).
- Width is clamped to `totalWidth - 40` so the main pane never drops below
  40 columns.

### 3.4 Sidebar content model

| Option | Pros | Cons |
|--------|------|------|
| **A. Render the existing tree text** (`formatTreeOutput`) into the sidebar | One renderer total; zero new code for the tree. | The sidebar becomes opaque text: cannot map the main cursor → file, cannot highlight a file line, cannot scroll it independently, cannot offer the `file N/M` position. |
| **B. Structured sidebar model** (recommended) | Fully introspectable: file lines carry their path, headers, staged markers, and counts; the highlight rule maps cursor → path → model line, which is exactly what the sync feature needs. | A parallel renderer to `formatTreeOutput`. Mitigated: the model builder is a pure, heavily-unit-tested helper that shares the same data source (`changedFiles`, `untracked`, `stagedSet`) as the watch tree. |

**Recommendation: A+B in the hybrid form.** Build a pure `buildSidebarModel(changedFiles, untrackedFiles, stagedSet, opts)` in a new `src/sidebar.js` that returns an array of tagged lines:

```js
{ kind: "header", text: "Staged:" }
{ kind: "file", path: "src/a.js", text: "● a.js (+3, -1)", additions: 3, deletions: 1, staged: true }
{ kind: "header", text: "Modified:" }
{ kind: "dir",   text: "src/", ... }
{ kind: "file", path: "src/b.js", text: "b.js (+2, -0)", ... }
{ kind: "header", text: "Untracked:" }
{ kind: "file", path: "src/new.js", text: "new.js (New)", untracked: true }
```

The tree is **rendered from the model**, never from a raw string. The sidebar renderer is a thin layer over the model. This keeps the visual output of `difflux tree` untouched (the model is a second renderer, not a replacement) while making the sidebar introspectable.

The default section order mirrors the current watch tree: `Staged:` (flat, one line per staged file) → `Modified:` (nested tree) → `Untracked:` (nested tree). Staged files appear once (collapsed at the top), unstaged and untracked below — exactly like the diff view's current collapsed-staged-line rendering.

### 3.5 Cursor → file sync (the core rule)

The main pane resolves the file under the cursor with the **same rule the staging/editor paths already use** for the diff view (`resolveDiffViewFilePath`: nearest `● ` file header at-or-above the cursor). That rule is deliberately reused verbatim so `a`/`e`/sync agree about which file is "under" the cursor. When the cursor is above every header (or the diff is empty), the rule resolves to nothing — the sidebar shows no highlight, and the bottom bar omits the file segment.

The sidebar highlight rule:

- A file line renders **highlighted** (bold + accent color + faint background) iff its `path` equals the main view's current file.
- The sidebar scrolls so the highlighted line stays visible in the sidebar's own window (sidebar offset is independent of the main view's scroll offset).
- When the main view resolves no file (`resolveDiffViewFilePath` returns undefined — e.g. the cursor is above every `● ` header, or the diff is empty), nothing is highlighted and the bottom bar omits the file segment.

Explicitly rejected: highlight-on-scroll / highlight-on-cursor-line-only. The rule above ("the file the cursor is within") is the most useful definition — moving into a gap line still highlights the file it belongs to.

### 3.6 Bottom bar file segment

`branch · line N/M · ./<file> · H x/y · Watching... (q to quit)`

The `<file>` segment shows the path of the highlighted file (truncated with left ellipsis, like the watch tree's root line). This is the cheapest visible proof of the sync and costs one segment in the existing bottom-bar renderer.

### 3.7 Keyboard model

First iteration — **the sidebar is display-only**:

- Every key that works today in the diff watch mode works identically in the main pane.
- The sidebar is a mirror: it renders the same data each cycle and never consumes keys.

Possible later phases (documented, not in scope):

- Sidebar focus (`Tab`/`Ctrl+I`) with `j`/`k` moving between file lines and `Enter` jumping the main cursor to that file's header — the richer "the tree sidebar is the navigation" experience from the task description.
- Highlighting the *unchanged* (gap) lines in the main pane still works — the file rule is the same anchor.

### 3.8 Lifecycle and refresh

Mirror `runWatch`'s loop, not its internals:

- chokidar watcher on the target path + the periodic interval timer (`intervalMs`).
- One refresh cycle fetches **both** views' data: diff body (numstat + diff + status + staged set + untracked blocks, for the main view) and the file model (numstat + untracked + staged set, for the sidebar).
- One render per cycle: clear + composite frame (top bar / sidebar+main / bottom bar).
- Same debounce (half-interval throttle), same SIGINT/q handling, same `SIGWINCH` handling (re-render, clamp sidebar offset).

Recommended implementation shape: a **new `src/ui.js`** holding the composite frame and its lifecycle, sharing the pure helpers (`resolveDiffViewFilePath`, `parseNumstatOutput`, `buildTree`-equivalent model builder, status-bar helpers) with `--watch`. The watch-mode renderer (`renderWatchFrame`) is **not** modified — the composite frame is a new function (`renderUiFrame`) that reuses its building blocks (`formatTopStatusBar`, bottom-bar construction, highlight/truncate helpers). This keeps the proven watch mode byte-identical and the new mode isolated.

Rejected: extracting a shared `runWatchSession` out of `watch.js`. That is a legitimate, worthwhile refactor — but it changes the well-tested watch loop to serve a feature that doesn't exist yet. Recommended as a follow-up after the first iteration ships (tracked as a task), not inside this feature.

### 3.9 What stays untouched

- `difflux` (one-shot), `difflux --watch`, `difflux tree`, `difflux tree --watch`: no behavioral change.
- `format.js`'s tree/diff renderers: untouched; the sidebar model is a new module.
- `terminal.js`: the watch renderer is untouched; `renderUiFrame` shares helpers but is additive.

### 3.10 Word wrap

- Main pane wraps exactly as `--watch` does today (`wordWrap` config + `--word-wrap`).
- Sidebar never wraps; it truncates with a left ellipsis. The `H x/y` pan indicator is dropped in wrap mode (unchanged rule for the main pane).

## 4. Edge cases and open decisions

| Edge case | Proposed behavior |
|-----------|-------------------|
| Terminal too narrow for sidebar | Sidebar hidden, main pane full width, bottom bar shows `(sidebar hidden)` instead of the file segment. |
| Empty diff / clean tree | Main pane: `Working tree clean.` (same as today). Sidebar: `Working tree clean.` dimmed. |
| Cursor above the first `●` header | Sync resolves to nothing — no highlight, bottom bar omits the file segment (same rule as `resolveDiffViewFilePath`). |
| Cursor on a gap/blank line | File rule still resolves (header at-or-above) — highlight does not flicker when moving across a gap. |
| Staged + unstaged + untracked at the same time | Staged section at the top of the sidebar, flat; Modified and Untracked below, tree-shaped (mirrors watch mode). |
| `Shift+J`/`Shift+K` jump to file headers | Same jump; sidebar highlight follows. |
| `a` (stage) or `e` (editor) | Same file-resolution rule as `--watch`; the staging notice + refresh re-render both panes. |
| Commit dialog | Overlays the whole screen as today (dialog + watch render path). |
| Search | Works over the main pane exactly as today; matches do not highlight the sidebar (documented limitation; see below). |
| Resize | Both panes re-render; sidebar offset clamped; main scroll offset unchanged. |

**Known limitation (documented, accepted for phase 1):** search matches do not highlight the sidebar. Adding orange match highlights to sidebar file lines is trivial but is out of scope for the first iteration.

## 5. Module layout (proposed)

```
src/
  ui.js          — new. runUi(): lifecycle, refresh loop, key routing, composite render call.
  sidebar.js     — new. buildSidebarModel(), findFileLineIndex(), highlightFor(), sidebarOffsetFor().
  terminal.js    — extended (additive): renderUiFrame(), renderSidebar(), sidebar/divider helpers.
  cli.js         — extended: recognize `ui` as a command, pass ui flags through.
  config.js      — extended: sidebarWidth (validated 16–60, default 30).
index.js         — extended: route `ui` to runUi.
```

No changes to `git.js`, `format.js`, `search.js`, `wordwrap.js`, `ignore.js`, `editor.js`, `watch.js`.

Optional follow-ups (not in this feature's scope):

- Extract a shared `runWatchSession` from `watch.js` and delete the duplication.
- Sidebar keyboard focus + navigation.
- Sidebar match highlights in search.

## 6. Testing plan

- **Unit tests** (`test/sidebar.test.js`): model builder output (ordering, staged/unstaged/untracked split, indentation), `findFileLineIndex` (hit, miss, staged/unstaged/untracked lookup, truncation fallback), `sidebarOffsetFor` (keeps highlighted line visible, clamps, handles empty model).
- **Unit tests** (`test/sidebar-render.test.js` or folded into terminal tests): the composite frame — highlight/dim states, divider, width clamps, hidden-sidebar mode, bottom-bar file segment.
- **CLI tests** (`test/cli-ui.test.js` or extend `difflux.test.js`): `ui` command parsing, path target validation, `--interval` validation, no `--word-wrap` conflicts.
- **Integration tests**: run `runUi`-style render against a fixture repo? Existing watch tests (`test/watch-*.test.js`) use the same structure for watch mode; the sidebar tests should stay pure-helper level plus a small frame-render test to keep the suite fast.
- **Full suite**: `npm test` — every existing test must stay green (no behavioral changes to `--watch`, one-shot, tree).
- **Lint**: `npm run lint`.

## 7. Phased implementation plan

| Phase | Scope | Exit criteria |
|-------|--------|---------------|
| **1. Skeleton** | `src/sidebar.js` model builder + `src/ui.js` skeleton + CLI wiring + config (`sidebarWidth`). No new rendering yet — `ui` prints the watch frame (guarded: same as `--watch`). | Unit tests for `sidebar.js` pass; CLI parses `ui`; `npm test` green. |
| **2. Sidebar render + sync** | `renderUiFrame` in terminal.js; sidebar render from model; highlight rule + sidebar scroll; bottom-bar file segment; narrow-terminal fallback. | Frame-render tests pass; manual run shows highlight follows the cursor. |
| **3. Main-pane feature parity** | All watch keys wired through the composite frame (`j`/`k`, page, `g`/`G`, `Shift+J`/`Shift+K`, `/` search, `n`/`p`, `a`/`A`, `e`, `c` dialog, `q`, resize, SIGINT, wrap mode). | Keys behave identically to `--watch`; all existing watch test families stay green. |
| **4. Docs + polish** | README section, AGENTS.md capabilities, screenshot; `npm test` + `npm run lint` full green; mark task #130 done. | — |
| **5. (Follow-up)** | Shared-session refactor; sidebar keyboard focus; search-in-sidebar. | — |

## 8. Open questions

1. **Command shape** — ✅ **`difflux ui`** (decided 2026-12-17). Bare
   `difflux` and `--watch` stay untouched.
2. **Focus model** — ✅ **display-only** sidebar in phase 1 (decided
   2026-12-17). Focusable sidebar + `Tab` navigation are a follow-up.
3. **Width** — **fixed 30 cols default** (open — user did not rule; proceed
   with the recommendation unless told otherwise).
4. **Content** — ✅ **nested tree** (decided 2026-12-17).
5. **Narrow-terminal fallback** — **hide below ~100 cols** (open — user did not
   rule; proceed with the recommendation unless told otherwise).
6. **Bottom bar** — **include the `./<file>` segment** (open — user did not rule;
   proceed with the recommendation unless told otherwise).
7. **Staged-file treatment** — ✅ **collapsed flat at the top** (decided
   2026-12-17).

## 9. References

- Task #130 (this doc's parent).
- `src/watch.js` — existing watch lifecycle, key handling, cursor/scroll helpers.
- `src/terminal.js` — `renderWatchFrame`, `formatTopStatusBar`, bottom-bar construction, highlight/truncate helpers.
- `src/format.js` — `formatTreeOutput` / `formatDiffBody` (data source for the model).
- `src/git.js` — `listFileStatus`, `buildNumstatArgs`, `parseNumstatOutput`, `listStagedFiles`, `listUntrackedFiles`, `buildUntrackedDiffBlocks`.
- `test/watch-wrap.test.js`, `test/terminal.test.js`, `test/difflux.test.js` — test patterns to follow.
