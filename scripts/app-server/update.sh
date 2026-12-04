#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
  echo "Usage: bash scripts/app-server/update.sh X.Y.Z" >&2
  exit 2
fi

node scripts/app-server/update-candidate.mjs update "$1"
bash scripts/app-server/source-pin.sh stage
node --run generate:app-server-types
node --run generate:app-server-types:check
node --run api:baseline
