#!/usr/bin/env bash
# Seeds a throwaway example repo in /tmp/difflux-demo, then renders the
# `difflux ui` recordings (one GIF or PNG asset per tape) via vhs.
#
# Usage: run-demo.sh [tape ...]
#   No args: render all five tapes (ui-editor, ui-opencode, ui-opencode-status,
#     ui-prompt-answer, ui-question-answer).
#   With args: render only the named tapes (e.g. `run-demo.sh ui-opencode-status`).
#
# The example repo is recreated from scratch on every run (delete + recreate,
# fresh git history) so each recording is deterministic. The AI driver is
# launched in the background per tape and killed on exit (any path).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEMO_DIR="/tmp/difflux-demo"
DRIVER="$REPO_DIR/docs/screenshots/demo-driver.mjs"
SEED="$SCRIPT_DIR/seed-demo.sh"

ALL_TAPES=(ui-editor ui-opencode ui-opencode-status ui-prompt-answer ui-question-answer)

if [[ $# -gt 0 ]]; then
  TAPES=()
  for arg in "$@"; do
    name="${arg%.tape}"
    found=0
    for t in "${ALL_TAPES[@]}"; do
      if [[ "$name" == "$t" ]]; then
        found=1
        break
      fi
    done
    if [[ "$found" -eq 0 ]]; then
      echo "Unknown tape: $arg (expected one of: ${ALL_TAPES[*]})" >&2
      exit 1
    fi
    TAPES+=("$name")
  done
else
  TAPES=("${ALL_TAPES[@]}")
fi

DRIVER_PID=""

cleanup() {
  if [[ -n "$DRIVER_PID" ]] && kill -0 "$DRIVER_PID" 2>/dev/null; then
    kill "$DRIVER_PID" 2>/dev/null || true
    wait "$DRIVER_PID" 2>/dev/null || true
  fi
  DRIVER_PID=""
}
trap cleanup EXIT

for TAPE in "${TAPES[@]}"; do
  # --- 1. Recreate the throwaway example repo (fresh, clean per recording) ---
  bash "$SEED" "$DEMO_DIR"

  # --- 2. Launch the AI driver in the background ------------------------------
  node "$DRIVER" "$DEMO_DIR" &
  DRIVER_PID=$!

  # --- 3. Render the recording --------------------------------------------------
  cd "$REPO_DIR"
  REPO_DIR="$REPO_DIR" vhs "docs/screenshots/$TAPE.tape"

  # --- 4. Kill the driver before the next re-seed -------------------------------
  cleanup
done

# --- Report artifacts produced ------------------------------------------------------
cat <<REPORT_EOF
Artifacts produced:
REPORT_EOF
for TAPE in "${TAPES[@]}"; do
  case "$TAPE" in
    ui-editor)
      echo "  ui-editor.gif — git/editor integration (live edits → vim → jumps → search → stage-all → commit)"
      echo "      $REPO_DIR/docs/screenshots/ui-editor.gif"
      ;;
    ui-opencode)
      echo "  ui-opencode.gif — OpenCode steering (live edits → i+a attach → v select → m send)"
      echo "      $REPO_DIR/docs/screenshots/ui-opencode.gif"
      ;;
    ui-opencode-status)
      echo "  ui-opencode-status.png — status bar image"
      echo "      $REPO_DIR/docs/screenshots/ui-opencode-status.png"
      ;;
    ui-prompt-answer)
      echo "  ui-prompt-answer.png — permission prompt answer image"
      echo "      $REPO_DIR/docs/screenshots/ui-prompt-answer.png"
      ;;
    ui-question-answer)
      echo "  ui-question-answer.png — question answer image"
      echo "      $REPO_DIR/docs/screenshots/ui-question-answer.png"
      ;;
  esac
done
