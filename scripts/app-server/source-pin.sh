#!/usr/bin/env bash
# Resolve the official release once. CI can stage its gitlink without cloning the source.
set -euo pipefail
case "${1-}" in
  check|stage) ;;
  *) echo "Usage: bash $0 check|stage" >&2; exit 2 ;;
esac
path=upstream/codex
url=https://github.com/openai/codex.git
version=$(node scripts/app-server/compatibility.mjs --tested-cli-version)
tag="refs/tags/rust-v$version"
test "$(git config -f .gitmodules submodule.$path.url)" = "$url"
test "$(git config -f .gitmodules submodule.$path.path)" = "$path"
refs=$(git ls-remote --exit-code "$url" "$tag" "$tag^{}")
commit=$(awk -v tag="$tag" '$2 == tag { direct=$1 } $2 == tag "^{}" { peeled=$1 } END { print peeled ? peeled : direct }' <<< "$refs")
if [[ "$1" == stage ]]; then
  git update-index --cacheinfo "160000,$commit,$path"
fi
read -r mode pinned stage name < <(git ls-files --stage -- "$path")
if [[ "$mode" != 160000 || "$stage" != 0 || "$pinned" != "$commit" ]]; then
  echo "Expected $path to pin $tag ($commit), found $mode $pinned" >&2
  exit 1
fi
