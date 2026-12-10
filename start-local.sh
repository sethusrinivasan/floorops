#!/usr/bin/env bash
set -euo pipefail

# Start local FloorOps deployment using Docker Compose + DynamoDB Local emulator.
# Usage:
#   ./start-local.sh            # build and run in foreground (http://localhost:3000)
#   ./start-local.sh --detached # build, start in background, and wait for /api/health
#   ./start-local.sh --stop     # stop and remove local containers

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

MODE="foreground"
for arg in "$@"; do
  case "$arg" in
    -d|--detached)
      MODE="detached"
      ;;
    --stop)
      MODE="stop"
      ;;
    -h|--help)
      echo "Usage: ./start-local.sh [--detached|-d] [--stop]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$MODE" == "stop" ]]; then
  docker compose down
  exit 0
fi

if [[ "$MODE" == "detached" ]]; then
  docker compose up -d --build
  echo "Waiting for http://localhost:3000/api/health ..."
  for _ in $(seq 1 30); do
    if curl -fsS http://localhost:3000/api/health >/dev/null 2>&1; then
      echo "FloorOps local stack is ready at http://localhost:3000"
      exit 0
    fi
    sleep 1
  done
  echo "FloorOps failed to become healthy within 30s. Check: docker compose logs" >&2
  exit 1
fi

echo "Starting FloorOps local stack (http://localhost:3000)..."
exec docker compose up --build
