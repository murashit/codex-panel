#!/usr/bin/env bash
set -euo pipefail

npm run test:coverage:unit -- --coverage.reportsDirectory=reports/unit >&2
npm run test:cli -- --coverage --coverage.reportsDirectory=reports/cli >&2
PANEL_SCENARIO=all PANEL_COVERAGE_BUILD=1 bash scripts/smoke/desktop.sh >&2
node scripts/smoke/coverage-report.mjs
