#!/usr/bin/env bash
# Difflux test script — runs the test suite.
#
# Usage:
#   ./test.sh            run all tests
#   ./test.sh --help     show this help

set -euo pipefail

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      echo "Usage: $0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0" >&2
      exit 2
      ;;
  esac
done

npm test
