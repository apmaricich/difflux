#!/usr/bin/env bash
# Seeds a throwaway example repo in /tmp/difflux-demo, then renders the
# `difflux ui` recordings (one GIF per tape) via vhs.
#
# Usage: run-demo.sh [tape ...]
#   No args: render all four tapes (ui-demo, ui-search, ui-cursor, ui-stage-all).
#   With args: render only the named tapes (e.g. `run-demo.sh ui-search ui-cursor`).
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

ALL_TAPES=(ui-demo ui-search ui-cursor ui-stage-all)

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

# --- Report artifacts produced --------------------------------------------------
cat <<EOF
Artifacts produced:
EOF
for TAPE in "${TAPES[@]}"; do
  case "$TAPE" in
    ui-demo)
      echo "  GIF:              $REPO_DIR/docs/screenshots/ui-demo.gif"
      echo "  Hero PNG:         $REPO_DIR/docs/screenshots/ui-hero.png"
      echo "  Search PNG:       $REPO_DIR/docs/screenshots/ui-search.png"
      echo "  Staged PNG:       $REPO_DIR/docs/screenshots/ui-staged.png"
      echo "  Commit dialog PNG: $REPO_DIR/docs/screenshots/ui-commit-dialog.png"
      ;;
    *)
      echo "  GIF:              $REPO_DIR/docs/screenshots/$TAPE.gif"
      ;;
  esac
done
