#!/usr/bin/env bash
set -euo pipefail

# Run FloorOps correctness, concurrency, and formal verification tests (plus Vite build check).
# Usage:
#   ./run-tests.sh            # runs tests + production frontend build check
#   ./run-tests.sh --no-build # runs unit/concurrency/formal tests only

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

RUN_BUILD=true
for arg in "$@"; do
  case "$arg" in
    --no-build)
      RUN_BUILD=false
      ;;
    -h|--help)
      echo "Usage: ./run-tests.sh [--no-build]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

echo "Running FloorOps test suites..."
npm test

if [[ "$RUN_BUILD" == "true" ]]; then
  echo "Verifying frontend production build..."
  npm run build
fi

echo "All checks passed."
