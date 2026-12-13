#!/usr/bin/env bash
set -euo pipefail
stage=$(mktemp -d)
if [[ "${1:-}" == --with-dependencies ]]; then
  npm ci &
  dependencies=$!
fi
version=$(node scripts/app-server/compatibility.mjs --tested-cli-version)
platform=$(node -p 'process.platform + "-" + process.arch')
npm install --prefix "$stage" --no-save --ignore-scripts --no-audit "@openai/codex@$version-$platform"
binary=$(find "$stage/node_modules/@openai/codex/vendor" -type f \( -name codex -o -name codex.exe \) -print -quit)
test -n "$binary"
if [[ "$platform" == win32-* ]]; then binary=$(cygpath -w "$binary"); fi
if [[ -n "${dependencies:-}" ]]; then wait "$dependencies"; fi
echo "PANEL_CODEX_BINARY=$binary" >> "$GITHUB_ENV"
