# `difflux ui` — per-beat search recording (GIF only).
#
# Beat: after the AI driver lands the api.js/utils.js edits plus the
# untracked logger.js file, open the regex search with "/", type "API_"
# (lowercase = case-insensitive; 3 matches in src/api.js), confirm with
# Enter so `n` steps to the next match, then clear the search with Escape
# and quit. Self-contained: run via run-demo.sh (which re-seeds the demo
# repo and launches the AI driver in the background).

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
Output docs/screenshots/ui-search.gif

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

# The search beat: "API_" matches the API_BASE_URL context line, the
# API_TIMEOUT_MS = 5000 deletion line and the API_TIMEOUT_MS = 15000 addition
# line in src/api.js -> 3 matches.
Type "/"
Type "API_"
Wait+Screen /\/API_/
Sleep 600ms
# Confirm the search (Enter) so `n` steps to the next match instead of being
# typed into the open prompt's query.
Enter
Sleep 200ms
Type "n"
Sleep 500ms
# Clear the search (highlight included) and quit.
Escape
Sleep 400ms
Type "q"
Sleep 1200ms
