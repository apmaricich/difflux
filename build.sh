#!/usr/bin/env bash
# Difflux build script (safe local build/validate)
#
# Default: installs dependencies and runs the test suite (and lint).
#          No global install.
#
# Opt-in global install: ./build.sh --global
#   Also runs `npm install -g .` so the `difflux` command is available
#   system-wide (the plugin install path). Requires the global `difflux`
#   command to be on PATH.
#
# Usage:
#   ./build.sh           install deps + lint + test (local only)
#   ./build.sh --global  same, plus `npm install -g .`

set -euo pipefail

GLOBAL=0
for arg in "$@"; do
  case "$arg" in
    --global) GLOBAL=1 ;;
    -h|--help)
      echo "Usage: $0 [--global]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--global]" >&2
      exit 2
      ;;
  esac
done

echo "Installing npm dependencies..."
npm install

echo "Running linter..."
npm run lint

echo "Running test suite..."
npm test

if [ "$GLOBAL" -eq 1 ]; then
  echo "Globally installing difflux..."
  npm install -g .
  echo "Global install complete. Run 'difflux' to verify."
else
  echo "Build complete (local install only)."
  echo "To install globally, run: ./build.sh --global"
fi
