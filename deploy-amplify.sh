#!/usr/bin/env bash
set -euo pipefail

# Safely test and deploy FloorOps changes to AWS Amplify Gen 3.
# Usage:
#   ./deploy-amplify.sh                        # test + deploy to 'preview' (default)
#   ./deploy-amplify.sh --env production       # test + confirm + deploy to 'production'
#   ./deploy-amplify.sh --env production --yes # non-interactive production deploy

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

TARGET_ENV="preview"
SKIP_TESTS=false
AUTO_YES=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    -e|--env)
      TARGET_ENV="${2:?Missing environment name for $1}"
      shift 2
      ;;
    --skip-tests)
      SKIP_TESTS=true
      shift
      ;;
    -y|--yes)
      AUTO_YES=true
      shift
      ;;
    -h|--help)
      echo "Usage: ./deploy-amplify.sh [--env preview|production] [--skip-tests] [--yes]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

echo "Checking AWS credentials..."
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "AWS credentials are missing or expired. Run 'aws login' first." >&2
  exit 1
fi

if [[ "$SKIP_TESTS" == "false" ]]; then
  ./run-tests.sh --no-build
fi

if [[ "$TARGET_ENV" == "production" && "$AUTO_YES" == "false" ]]; then
  read -r -p "Deploy FloorOps to AWS Amplify 'production' environment? [y/N] " reply
  if [[ ! "$reply" =~ ^[Yy]$ ]]; then
    echo "Aborted production deployment."
    exit 1
  fi
fi

echo "Deploying FloorOps to Amplify environment '$TARGET_ENV'..."
aws amplifygen3 deploy --env "$TARGET_ENV"
