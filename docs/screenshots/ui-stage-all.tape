# `difflux ui` — per-beat stage-all recording (GIF only).
#
# Beat: after the AI driver lands the api.js/utils.js edits plus the
# untracked logger.js file, stage everything with "A" — tracked changes and
# the untracked logger.js collapse into the "Staged:" section at the top of
# the view — then quit. Self-contained: run via run-demo.sh (which re-seeds
# the demo repo and launches the AI driver in the background).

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
Output docs/screenshots/ui-stage-all.gif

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

# Wait for the AI driver's edits to land (api.js ~3s, utils.js ~4s,
# untracked logger.js ~5.5s), then let the view settle.
Wait+Screen /logger\.js/
Sleep 1000ms

# Stage-all beat: `A` stages tracked + untracked changes; everything collapses
# into the "Staged:" section.
Type "A"
Wait+Screen /Staged:/
Sleep 800ms
Type "q"
Sleep 1200ms
