# `difflux ui` — form-answer dialog image (no GIF).
#
# Beats (all required): live AI edits land -> app mode (i) -> attach picker
# (a) -> Demo session attached -> the banner shows the questions affordance
# (⏸ Questions · Refactor scope) -> r opens the dialog -> Enter drops into the
# answering sub-flow -> j moves onto the first option row -> Space toggles it
# on -> Screenshot -> q quits.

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

# Hidden setup: enter the demo repo, point PATH at the fake opencode CLI
# (DIFFLUX_DEMO_MOCK_STATE=question serves one canned multiselect form), and
# launch `difflux ui`. Wait for the bottom bar to render while still hidden so
# the first captured frame shows the clean repo (never the shell boot).
Hide
Type@5ms "cd /tmp/difflux-demo"
Enter
Type@5ms `export PATH="$REPO_DIR/docs/screenshots/bin:$PATH"`
Enter
Type@5ms "export DIFFLUX_DEMO_MOCK_STATE=question"
Enter
Type@5ms "node $REPO_DIR/index.js ui"
Enter
Wait+Screen /line \d+\/\d+/
Show

# Beat 1: wait for the AI driver's edits to land (api.js ~3s, utils.js ~4s,
# untracked logger.js ~5.5s), then let the view settle.
Wait+Screen /logger\.js/
Sleep 1200ms

# Attach the Demo session (app mode -> attach picker -> Enter) — the banner
# only renders the affordance once pendingForms land.
Type "i"
Sleep 300ms
Type "a"
Wait+Screen /Demo session/
Enter
Wait+Screen /Questions · Refactor scope/
Type "r"
Wait+Screen /form: Refactor scope/
Sleep 400ms
Enter
Wait+Screen /What should stay in this pass?/
Type "j"
Sleep 300ms
Space
Sleep 500ms
Screenshot docs/screenshots/ui-question-answer.png
Type "q"
Sleep 1.2s
