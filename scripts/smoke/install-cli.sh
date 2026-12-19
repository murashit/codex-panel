#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == --with-dependencies ]]; then
  npm ci &
  dependencies=$!
fi
version=$(node scripts/app-server/compatibility.mjs --tested-cli-version)
platform=$(node -p 'process.platform + "-" + process.arch')
cache=${PANEL_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/codex-panel}
binary="${PANEL_CODEX_BINARY:-$cache/codex-$version-$platform}"
if [[ -z ${PANEL_CODEX_BINARY:-} ]]; then
  if [[ $platform == win32-* ]]; then binary+=.exe; fi
  if [[ ! -x $binary ]]; then
    mkdir -p "$cache"
    stage=$(mktemp -d "$cache/install.XXXXXXXX")
    trap 'rm -rf "$stage"' EXIT
    npm install --prefix "$stage" --no-save --ignore-scripts --no-audit "@openai/codex@$version-$platform" >&2
    source=$(find "$stage/node_modules/@openai/codex/vendor" -type f \( -name codex -o -name codex.exe \) -print -quit)
    chmod 755 "$source"
    mv "$source" "$binary"
  fi
fi
[[ $("$binary" --version) == "codex-cli $version" ]] || { echo "Expected native Codex $version" >&2; exit 1; }
if [[ "$platform" == win32-* ]]; then binary=$(cygpath -w "$binary"); fi
if [[ -n "${dependencies:-}" ]]; then wait "$dependencies"; fi
if [[ "${1:-}" == --print ]]; then
  echo "$binary"
else
  echo "PANEL_CODEX_BINARY=$binary" >> "$GITHUB_ENV"
fi
