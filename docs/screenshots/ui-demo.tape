# `difflux ui` — two-pane live AI-agent review demo.
#
# Beats (all required): clean repo -> live AI edits land -> duplicate-line
# navigation -> real vim edit + `:wq` -> cursor jumps (g / J / K) -> regex
# search -> `A` stages everything -> `c` commit dialog with an example message ->
# Enter runs the commit -> `q` quits.
#
# The demo repo is seeded by seed-demo.sh and bumped by demo-driver.mjs
# (~3s api.js, ~4s utils.js, ~5.5s untracked logger.js). Vim opens at the
# gutter line's new-side line number via `$EDITOR` + `+<line>`.

Set Theme "Catppuccin Frappe"
Set Columns 110
Set Rows 28
Set FontSize 15
Set Padding 24
Set Margin 40
Set MarginFill "#1e1e2e"
Set BorderRadius 12
Set Framerate 15
Set TypingSpeed 80ms
Set CursorBlink false
Env EDITOR "vim -u NONE"
Output docs/screenshots/ui-demo.gif

# Hidden setup: enter the demo repo and launch `difflux ui`. Wait for the
# bottom bar to render while still hidden so the first captured frame shows
# the clean repo (never the shell boot).
Hide
Type@5ms "cd /tmp/difflux-demo"
Enter
Type@5ms "node $REPO_DIR/index.js ui"
Enter
Wait+Screen /line \d+\/\d+/
Show

# Beat 1: the clean repo renders.
Sleep 2200ms

# Beat 2: the simulated AI agent lands the tracked edits + the new untracked
# file, and the view refreshes live (2 modified + 1 untracked).
Wait+Screen /logger\.js/
Sleep 1200ms
Screenshot docs/screenshots/ui-hero.png

# Beat 3: navigate the cursor onto the api.js addition line (the only `+` line
# in src/api.js — the `API_TIMEOUT_MS = 15000;` line). With 2 context lines
# the content layout is:
#   0 header | 1 blank | 2 anchor | 3+4 context | 5 deletion | 6 addition | ...
# Four Downs from line 0 land on line 6 — the addition line (green).
Down
Down
Down
Down

# Beat 4: open vim at the gutter line's new-side line number (line 3 of
# src/api.js), make a real edit, and save/quit.
Type "e"
Wait+Screen /"src\/api\.js"/
Sleep 200ms
# f1: jump to the single '1' in the line — the `15000` digits (no '1' appears
# earlier on the line).
Type "f1"
# cw: change from the cursor to end of the "15000" word. Vim's `w` stops at
# the `;` word boundary (a punctuation word), so the trailing `;` survives.
Type "cw"
# Type only the replacement digits — the trailing `;` is already in the file.
Type@20ms "8000"
Escape
Sleep 100ms
Type ":wq"
Enter
Wait+Screen /API_TIMEOUT_MS = 8000/
Sleep 300ms

# Beat 5: cursor jumps. No screen-gated dependencies — pure sleeps.
#   g  -> first navigable line (the api.js header)
#   J  -> next file header (the utils.js header)
#   K  -> previous file header (the api.js header)
# (No `G`: it pins the cursor to the last line via followBottom, which would
# pin the view to the bottom of the 43-line content and hide the search
# matches in Beat 6.)
Type "g"
Sleep 300ms
Type "J"
Sleep 300ms
Type "K"
Sleep 300ms

# Beat 6: regex search. "API_" matches the `API_BASE_URL` context line, the
# `API_TIMEOUT_MS = 5000` deletion line and the `API_TIMEOUT_MS = 8000`
# addition line in src/api.js -> 3 matches.
Type "/"
Type "API_"
Wait+Screen /\/API_/
Sleep 600ms
Screenshot docs/screenshots/ui-search.png
# Confirm the search (Enter) so `n` steps to the next match instead of being
# typed into the open prompt's query.
Enter
Sleep 200ms
Type "n"
Sleep 400ms
Escape
Sleep 300ms

# Beat 7: stage all — tracked changes + untracked logger.js collapse into the
# Staged: section.
Type "A"
Wait+Screen /Staged:/
Sleep 600ms
Screenshot docs/screenshots/ui-staged.png

# Beat 8: commit dialog, example message, Enter submits the commit.
Type "c"
Wait+Screen /Commit/
Sleep 300ms
Type "Increase API timeout to 8s"
Sleep 600ms
Screenshot docs/screenshots/ui-commit-dialog.png
Enter
Wait+Screen /Increase API timeout/
Sleep 600ms

# Quit — the GIF ends at the shell prompt.
Type "q"
Sleep 1.5s
