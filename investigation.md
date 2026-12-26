# Task #246 investigation — permissions + yellow pause status not propagating to the `ui` view

**Task #246** (pinned, no description): "permissions are not propogating up to the ui. and neither is the yellow pause status"

**State:** unresolved. Root cause NOT yet confirmed. Full test suite is green (1236/1236), so this is a real runtime symptom not caught by tests.

## The feature (as implemented, latest commits)

Attached-session banner row — rendered directly above the footer bar in both the watch and ui views (shared render path in `src/terminal.js`, built by `buildBannerRow`):

- **Left:** `⏸ Permission request · <action> [· resources: [r1, r2]]` — yellow **bold** (only when `pendingRequests` is non-empty)
- **Right:** `<icon> <title> · <pct>%` — the attached segment: `▶` green-deep for `active`, **`⏸` in YELLOW for `pending`**, `⏸` dim for `inactive`, plus the dim last-updated timestamp ("just now" / "N minutes ago" / "h:MM AM/PM[ · M/D/YY]")
- One row is reserved (the banner) and the scroll region / sidebar / main pane adjust for it

Plumbing (shared between views):

- `src/session-core.js` — owns `attachedSession`, `attachedStatus`, `attachedContextPct`, `attachedUpdated`, `attachedUpdatedText`, `pendingRequests`; `pollStatus()` refetches every 5s (`statusIntervalMs`, default 5000) + once immediately on attach (picker's `setAttached` hook); the frame passed to `view.renderFrame` carries `attachedTitle`, `attachedStatus`, `attachedContextPct`, `attachedUpdatedAt`, `permissionRequests`, `now`; `normalizeScrollState` receives `bannerRows: attachedSession ? 1 : 0`; PageUp/PageDown also subtract the banner row.
- `src/opencode.js` — `getSessionStatus(id, { execImpl })`: active check → skip permission/form if running; otherwise permission+form in parallel → `status` (`pending` if either non-empty) + `permissionRequests` (parsed list); always context/usage + session record in parallel → `contextPct` + `updated`. Failure-degrading, never throws.
- `src/pending-request.js` — the "r" dialog: lists requests, replies via `POST /api/session/<id>/permission/<requestId>/reply` (`replyToPermission`). Shared by both views.
- `src/terminal.js` — `renderFrame` (one implementation for both views) builds the banner via `buildBannerRow({ attachedTitle, attachedStatus, attachedContextPct, attachedUpdatedAt, requests: options.permissionRequests, cols, now })`, reserves a row, sets the scroll region, and writes the banner at `\x1b[${dims.rows - 1};1H`.

## Why it looks wired correctly

- `src/watch.js` and `src/ui.js` both pass `permissionRequests: frame.permissionRequests` (plus the rest) into their frame render calls (one-line diffs added in `fabcec6` "added new attached bar & bubble up permissions requests" and `718d4bf` "added last message received timestamp").
- Verified with a synthetic `renderUiFrame` probe (sidebar payload `{lines, highlightedIndex, scrollOffset}`, rows=24, cols=100, `permissionRequests: [{id:"req_1", action:"bash", resources:["git status"]}]`, `attachedStatus:"pending"`, `attachedContextPct: 50`): the banner row on row 23 rendered `⏸ Permission request · bash · resources: [git status]` on the left and `⏸ Test session… · 50%` on the right — the UI render path does NOT lose the data.
- `src/session-core.js` `render()` calls `view.renderFrame({ ... permissionRequests: pendingRequests, attachedStatus, ... })` — the data is in the frame.
- Tests: full suite green (`npm test` → 1236 pass / 0 fail). Crucially, **no test covers the permission-request propagation through the ui view** — `test/app-mode.test.js` covers `renderUiFrame` with `attachedTitle`/`attachedStatus`/`attachedContextPct` but never with `permissionRequests`; the affordance tests in `test/terminal.test.js` exercise `buildBannerRow` directly, not through `renderUiFrame`. Banner/permission wiring is untested at the ui-view level, which is plausibly why this bug shipped.

## Known suspects (confirmed vs unconfirmed)

1. **`ui.js` `afterNormalize` ignores the banner row** (CONFIRMED, minor):
   `visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS)` — no `- (attachedSession ? 1 : 0)`. The main-pane `normalizeScrollState` (via `bannerRows:`) and PageUp/PageDown (via `attachedSession ? 1 : 0`) both account for the banner; the sidebar offset computation does not. So the sidebar can drift one line relative to the main pane while a session is attached. Not a permissions bug by itself.
2. **`pollStatus()` immediate fetch is skipped when `prevContent === null`** (CONFIRMED, minor): the first content lands only after the initial refresh's half-interval throttle. In the ui-only path (`runUi`), content lands with the same cadence as watch. If the user attaches within the first second, the immediate fetch silently returns and the attached state only arrives on the next 5s interval poll — banner shows title-only for up to 5s.
3. **Real-ui repro attempt fails before attach** (UNCONFIRMED — top open question):
   - Ran the real app headlessly: `cd /tmp/difflux-repro/repo && { sleep 1.5; printf 'i'; sleep 1; printf 'a'; sleep 2.5; printf '\r'; sleep 9; printf 'q' } | PATH=... LINES=24 COLUMNS=100 node /Users/apmaricich/Code/difflux/index.js ui --interval=1000 > screen.txt` with a fake `opencode` CLI on PATH serving canned `/api/session` + `/api/session/active` + `/api/session/<id>/permission` + `/api/session/<id>/form` + `/api/experimental/session/<id>/context/usage` + `/api/session/<id>`.
   - Result: the ui view rendered correctly (sidebar + main pane + `[APP]` tag + summary), but the picker showed **"No sessions found"** — the attach never happened, so the pending status / yellow pause were never exercised in the real app. `grep -c "Permission request" screen.txt` → **0** (the only banner present carried just the title).
   - The fake CLI works when invoked directly (`cd repo && PATH=... opencode api get /api/session ...` → valid JSON with `location.directory` = the repo dir), but `listSessions({ directory })` returned `[]` in probes. Two possibilities to rule out:
     - In probes without a PATH prefix, the **real `opencode` CLI on the machine** was used (it exists) and returned whatever it had — empty.
     - In the app run, even with the fake on PATH, the picker showed "No sessions found" — need to verify the fake was actually invoked (e.g. log `opencode` args) and that `parseSessions` didn't throw/filter.
   - The app was killed (SIGTERM) mid-run; the screen file is at `/tmp/difflux-repro/out/screen.txt` if more inspection is wanted.
4. **`getSessionStatus` is shared and works** (confirmed via `test/session-core.test.js` watch-style adapter — active/pending/inactive paths, `permissionRequests` parse, `updated` parse) — so the fetch/poll side is fine in watch mode; whether the ui path differs is unverified.

## Open questions to answer / fix next

1. Why did the real `difflux ui` picker show "No sessions found" with the fake CLI — is the fake actually being invoked (cwd/args)? Confirm the picker's listSessions path works (write a probe with the fake on PATH and explicit logging).
2. Once attach actually happens, reproduce and inspect: does the banner still show only the title (no yellow ⏸ / no affordance) in the ui view? If yes, trace `frame.attachedStatus`/`frame.permissionRequests` in the ui adapter's `renderFrame` (vs watch) — the most likely remaining seam is an untested gap between session-core's frame payload and the ui adapter's render path.
3. Sidebar offset drift (finding #1) — fix the `visibleRows` in `ui.js` `afterNormalize` to subtract the banner row.
4. Gap: no ui-view banner/permission tests — add renderUiFrame + session tests for `permissionRequests`/yellow pause through the real ui adapter.

## Environment notes

- Repo: `/Users/apmaricich/Code/difflux` (clean tree, HEAD `718d4bf`)
- Scratch dir: `/tmp/difflux-repro/` (fake `bin/opencode`, temp git repo `/tmp/difflux-repro/repo` with one modified tracked file `a.js` + untracked `src/b.js`, captured screen at `out/screen.txt`) — safe to delete
- Full test suite green at HEAD
- Plan mode — no code changed yet

## Update 2 — manual test against the fake CLI

**Fixed harness artifact:** the fake at `/tmp/difflux-repro/bin/opencode` emitted the shell's logical `$PWD` (`/tmp/difflux-repro/repo`) but the app's `process.cwd()` is the resolved path (`/private/tmp/...` on macOS), so `parseSessions`' directory filter dropped the session ("No sessions found"). The fake now emits `pwd -P`. Verified: `listSessions` returns the session.

**Manual test result (user in a real terminal, fake CLI):**
1. Picker shows exactly one row: "Test session" ✓
2. After Enter + wait: the banner row above the footer shows the yellow **"Permission request"** affordance + resources ✓ (the yellow ⏸ + `· 25%` icon are in the same banner render — user confirmed the affordance, not explicitly the attached-segment icon)
3. `r` opens the pending-request dialog ✓

**So the reported bug does NOT reproduce with the fake CLI** — the affordance and dialog work in the ui view. Remaining suspects before calling this done:
- The yellow ⏸ icon specifically in the attached segment (the literal "yellow pause status" in the task) — only partially confirmed; user re-check needed.
- The ui-view banner is NOT the only place a regression could hide: sidebar offset/highlight drift (finding #1) — unverified visually.
- Real-world shape: the fake serves the exact documented payload; the REAL opencode CLI may emit different payloads (e.g. form-only pending) where the yellow ⏸ icon shows but the permission affordance doesn't (form requests only affect status — `permissionRequests` comes from the permission endpoint alone).
- No ui-view test coverage of permissionRequests propagation (only watch-style adapter coverage).

## Update 3 — real-CLI verification + remaining defects

**Real opencode CLI (v2.5.1) payload shapes — all parse cleanly:**
- `/api/session/active` → `{"data":{"<id>":{"type":"running"}, ...}}}` (data = object keyed by id → `parseActiveIds` handles)
- `/api/session` list → `{"data":[{id, projectID, agent, model, cost, tokens, outcome, time:{created, updated, busy, idle, viewed}, title, location:{directory}}]}` (top-level sessions; `location.directory` is what the directory filter compares)
- `/api/session/<id>/permission` → `{"data":[]}` (or a non-empty array) → `parsePermissionRequestList` handles
- `/api/session/<id>/form` → `{"data":[{id:"frm_…", sessionID, title, metadata:{kind, tool:{messageID, id}}, fields:[{key, title, description, type, options:[...]}]}]}`
- `/api/experimental/session/<id>/context/usage` → `{"data":{..., "window":{"measured":57544,"limit":200000, ...}}}` → `parseContextUsage` reads window.measured/limit → pct ≈ 29% ✓
- `/api/session/<id>` → `{"data":{id, ..., time:{created, updated, busy, ...}, title, location}}` → `parseSessionUpdated` reads time.updated ✓

**Real pending state visible on this machine (2026-12-26):** `ses_d4c124bb9ffeJWwQH2DuitLPh6` ("Plan for task 40 implementation", directory `/Users/apmaricich/Code/Pier`) has a **pending FORM** ("Questions" form with `fields` entries) — `/api/session/<id>/permission` returns `[]`. So the only real-world pending state I can find is **form-only**: the banner shows the yellow ⏸ icon (status pending via form) but NO "Permission request" affordance (the affordance reads the permission endpoint only), and pressing `r` is inert (`handleKey` only opens the dialog when the snapshot is non-empty → form-only yields empty `pendingRequests` → inert). This is worth confirming with the user against the real UI.

**Code path confirmed in the real app:**
- `renderUiFrame` is a thin wrapper over `renderFrame` — one render implementation for both views (no ui-specific render code). `src/ui.js` `renderFrame` forwards `permissionRequests: frame.permissionRequests` + `now` + everything else. So the ui path is as correct as the watch path by construction — the render path does not drop banner data.

**Confirmed code defects (small, actionable):**
1. `src/ui.js` `afterNormalize` computes sidebar `visibleRows = Math.max(1, dims.rows - STATUS_BAR_ROWS)` — no `- (attachedSession ? 1 : 0)` — so while a session is attached, the sidebar offset can drift one line vs. the main pane (which does subtract the banner via `normalizeScrollState`'s `bannerRows:`). The render frame itself (`renderFrame`) does subtract the banner row (`visibleRows = dims.rows - STATUS_BAR_ROWS - (bannerShown ? 1 : 0)`) — only the sidebar offset helper is wrong.
2. `pollStatus()` in `src/session-core.js` returns early when `prevContent === null` (first content not landed yet) — the immediate attach fetch is skipped, so the banner stays title-only until the next 5s interval poll. Cheap fix: drop the early return; `render()` already no-ops the frame when `prevContent === null` (it just renders overlays), and state is set regardless.

**Test gap:** no test exercises `permissionRequests`/yellow-pause through the ui adapter — `test/app-mode.test.js` covers `renderUiFrame` with `attachedTitle`/`attachedStatus`/`attachedContextPct` but never `permissionRequests`; `test/ui-frame.test.js` has no banner/permission tests; `test/session-core.test.js` uses a mocked adapter (not the real ui adapter). A regression in the ui adapter's banner forwarding would ship silently.

## Update 4 — final outcome

**Root cause found and fixed (not #251/#252):** `getSessionStatus` in src/opencode.js short-circuited on the active path — when a session id is in /api/session/active, it returned `status: "active"` and `permissionRequests: []`, skipping the /permission and /form fetches entirely. The FosterHome session (`ses_d4bd8da95ffeKvO1vrh04ZE9Qm`, listed as running, outcome "succeeded", one pending permission request `per_2b429cef0001BmX1B9TXXDSgES` — action "shell", resources ["git add test.md", "git status --short"]) showed a green ▶ with no affordance and an inert `r` — exactly the reported symptom. Fix: the active path now always fetches /permission and /form; a non-empty pending array overrides "active" → "pending", and permissionRequests is parsed on the active path too. See task #254.

**Fixes shipped:**
- #254 (root cause): src/opencode.js — active path fetches permission/form; pending overrides active; permissionRequests parsed on active path. Tests in test/opencode.test.js updated + added (active+pending-permission → pending; active+pending-form → pending; active+empty → active).
- #251 (sidebar drift): src/ui.js — afterNormalize accepts the bannerRows arg and reserves the banner row in the sidebar budget; src/session-core.js passes it. Sidebar test added.
- #252 (immediate fetch): pollStatus no longer early-returns when prevContent === null; attach fetch fires immediately.
- #253 (coverage): test/ui-adapter.test.js (new) drives the real createUiAdapter through renderFrame; renderUiFrame banner/permission cases in test/ui-frame.test.js (6 cases); session-level frame permissionRequests assertions in test/session-core.test.js.

**Verification:** npm run lint clean; npm test → 1250/1250 green. Manual test by the user confirms the yellow ⏸ / affordance / r dialog now surface in ~/Code/FosterHome.
