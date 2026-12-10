#!/usr/bin/env bash
set -euo pipefail

# Generate synthetic concurrent reservation/cancellation workload against FloorOps.
# Usage:
#   ./run-workload.sh                                         # defaults to http://localhost:3000
#   ./run-workload.sh --url https://floorops.amplify.app      # target AWS Amplify deployment
#   ./run-workload.sh --url https://floorops.amplify.app --rounds 5 --interval 3

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

ROUNDS=1
INTERVAL=2
PASS_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rounds)
      ROUNDS="${2:?Missing value for --rounds}"
      shift 2
      ;;
    --interval)
      INTERVAL="${2:?Missing value for --interval}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./run-workload.sh [options]

Options:
  --url <base-url>       Target URL (default: http://localhost:3000)
  --concurrency <n>      Concurrent best-fit bookings per round (default: 10)
  --contenders <n>       Concurrent contending requests on one table (default: 5)
  --party-size <n>       Party size per booking (default: 4)
  --date <YYYY-MM-DD>    Target date (default: tomorrow)
  --timeslot <HH:MM>     Target timeslot (default: 18:30)
  --rounds <n>           Number of workload rounds to execute (default: 1; 0 = infinite)
  --interval <seconds>   Delay between rounds when --rounds != 1 (default: 2)
EOF
      exit 0
      ;;
    *)
      PASS_ARGS+=("$1")
      shift
      ;;
  esac
done

round=0
while true; do
  round=$((round + 1))
  echo "=== FloorOps Synthetic Workload (round $round) ==="
  node cli/workload.js "${PASS_ARGS[@]}"

  if [[ "$ROUNDS" -ne 0 && "$round" -ge "$ROUNDS" ]]; then
    break
  fi
  sleep "$INTERVAL"
done
