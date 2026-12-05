#!/usr/bin/env bash
set -euo pipefail
: "${PANEL_CODEX_BINARY:?Set the native binary for the supported CLI patch}"
npm run test:coverage:unit -- --coverage.reporter=json --coverage.reportsDirectory=reports/unit >&2
npm run test:cli -- --coverage --coverage.include='src/**/*.{ts,tsx}' --coverage.exclude='src/generated/**' --coverage.reporter=json --coverage.reportsDirectory=reports/cli >&2
PANEL_COVERAGE_BUILD=1 bash scripts/smoke/desktop.sh >&2
node scripts/smoke/coverage-report.mjs
