# `difflux ui` — OpenCode steering workflow.
#
# Beats (all required): live AI edits land -> app mode (i) -> attach picker
# (a) -> Demo session attached -> nav mode -> first navigable line (g) ->
# select mode (v) -> selection extended with j -> steer send (m) -> the
# instruction + selected lines go to the attached session -> q quits.
#
# The demo repo is seeded by seed-demo.sh and bumped by demo-driver.mjs
# (~3s api.js, ~4s utils.js, ~5.5s untracked logger.js). The demo session is
# served by the fake opencode CLI (docs/screenshots/bin/opencode) with the
# DIFFLUX_DEMO_MOCK_STATE=active mock state.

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
Output docs/screenshots/ui-opencode.gif

# Hidden setup: enter the demo repo, point PATH at the fake opencode CLI, and
# launch `difflux ui`. Wait for the bottom bar to render while still hidden so
# the first captured frame shows the clean repo (never the shell boot).
Hide
Type@5ms "cd /tmp/difflux-demo"
Enter
Type@5ms `export PATH="$REPO_DIR/docs/screenshots/bin:$PATH"`
Enter
Type@5ms "export DIFFLUX_DEMO_MOCK_STATE=active"
Enter
Type@5ms "node $REPO_DIR/index.js ui"
Enter
Wait+Screen /line \d+\/\d+/
Show

# Beat 1: wait for the AI driver's edits to land (api.js ~3s, utils.js ~4s,
# untracked logger.js ~5.5s), then let the view settle.
Wait+Screen /logger\.js/
Sleep 1200ms

# Beat 2 (attach): app mode -> attach picker -> Demo session.
Type "i"
Sleep 300ms
Type "a"
Wait+Screen /Demo session/
Sleep 1000ms
Enter
Wait+Screen /Demo session · 46% · 2 subagents/
Sleep 800ms

# Beat 3 (select): back in nav mode — jump to the first navigable line, then
# enter select mode and extend the selection with j.
Type "g"
Sleep 300ms
Type "v"
Type "j"
Sleep 100ms
Type "j"
Sleep 100ms
Type "j"
Sleep 100ms
Type "j"
Sleep 100ms
Type "j"
Sleep 500ms

# Beat 4 (send): steer flow — the instruction + the selected lines are copied
# and sent to the attached session.
Type "m"
Wait+Screen /Send to Demo session/
Sleep 400ms
Type@40ms "The 15s timeout is too aggressive - back it off to 5000"
Sleep 700ms
Enter
Wait+Screen /Sent to Demo session/
Sleep 1000ms
Type "q"
Sleep 1.5s
