# `difflux ui` — two-pane live AI-agent review demo.
#
# Beats (all required): clean repo -> live AI edits land -> navigate onto the
# changed line -> `e` (vim opens the file at the gutter line) -> real vim edit
# + `:wq` -> `a` stages the file (Staged: collapse) -> `c` commit dialog with
# an example message -> Enter runs the commit -> `q` quits.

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

# Beat 2: the simulated AI agent lands the tracked edit + the new untracked
# file, and the view refreshes live.
Wait+Screen /logger\.js/
Sleep 1200ms
Screenshot docs/screenshots/ui-hero.png

# Beat 3: navigate the cursor onto the changed line (green addition).
# With context: 2 the content layout is:
#   0 header | 1 anchor | 2+3 context lines | 4 deletion | 5 addition
Down
Down
Down
Down

# Beat 4+5: open vim at the gutter line, make a real edit, save and quit.
Type "e"
Wait+Screen /"src\/api\.js"/
Sleep 500ms
Type "C"
Type "export const API_TIMEOUT_MS = 8000;"
Escape
Sleep 300ms
Type ":wq"
Enter
Wait+Screen /API_TIMEOUT_MS = 8000/
Sleep 800ms

# Beat 6a: stage the file — it collapses into the Staged: section.
Type "a"
Wait+Screen /Staged:/
Sleep 600ms
Screenshot docs/screenshots/ui-staged.png

# Beat 6b: commit dialog, example message, Enter submits the commit.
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
