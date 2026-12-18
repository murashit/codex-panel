#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$1"
cd "$1"
for file in manifest.json theme.css; do
  curl -fsSL --retry 3 "https://github.com/kepano/obsidian-minimal/releases/download/9.1.4/$file" -o "$file"
done
sha256sum -c - <<'SUMS'
67a4ff8e848607644a3092bb5b016c934dba0672a3411143e314348ac6d4f7e7  manifest.json
b63ef8a162529a06a945b51a4dacf73333b1d273660be26c86def455584996a8  theme.css
SUMS
