#!/usr/bin/env bash
set -euo pipefail
stage=$(mktemp -d)
image=panel-smoke-$(basename "$stage" | tr '[:upper:]' '[:lower:]')
screenshot=
cleanup() {
  if [[ -n "${build:-}" ]]; then wait "$build" || true; fi
  docker rm -f "$image" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  if [[ -n "${screenshot:-}" && ! -s "$screenshot" ]]; then rm -f "$screenshot"; fi
  rm -rf "$stage"
}
trap cleanup EXIT
docker build -q -t "$image" - < scripts/smoke/Dockerfile &
build=$!
if [[ "${1:-}" == --with-dependencies ]]; then
  GITHUB_ENV="$stage/cli.env" bash scripts/smoke/install-cli.sh --with-dependencies
  PANEL_CODEX_BINARY=$(sed -n 's/^PANEL_CODEX_BINARY=//p' "$stage/cli.env")
fi
npm run build
release=latest
if [[ -n "${PANEL_COVERAGE_BUILD:-}" ]]; then release=tags/v1.15.1; fi
gh api "repos/obsidianmd/obsidian-releases/releases/$release" > "$stage/release.json"
version=$(jq -er .tag_name "$stage/release.json")
asset=$(jq -ec --arg name "Obsidian-${version#v}.AppImage" '.assets[] | select(.name == $name)' "$stage/release.json")
digest=$(jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$asset")
echo "Obsidian $version $digest"
curl -fLsS --retry 3 "$(jq -r .browser_download_url <<< "$asset")" -o "$stage/image"
(
  cd "$stage"
  echo "${digest#sha256:}  image" | sha256sum -c -
  chmod +x image
  ./image --appimage-extract >/dev/null
  rm image
)
mkdir -p "$stage/opt"/{panel,bin}
mv "$stage/squashfs-root" "$stage/opt/obsidian"
cp scripts/smoke/{desktop.mjs,run-desktop.mjs} "$stage/opt/"
cp manifest.json "$stage/opt/panel/"
coverage_mount=()
if [[ -n "${PANEL_COVERAGE_BUILD:-}" ]]; then
  cp reports/desktop/{main.js,styles.css} "$stage/opt/panel/"
  for suffix in .json -restart.json; do install -m 666 /dev/null "reports/desktop/coverage$suffix"; done
  coverage_mount=(-e PANEL_COVERAGE_FILE=/tmp/coverage -v "$PWD/reports/desktop/coverage.json:/tmp/coverage.json" -v "$PWD/reports/desktop/coverage-restart.json:/tmp/coverage-restart.json")
else
  cp main.js styles.css "$stage/opt/panel/"
fi
cp "$PANEL_CODEX_BINARY" "$stage/opt/bin/codex"
cp "$(node -p 'process.execPath')" "$stage/opt/bin/node"
chmod a+x "$stage/opt/bin/"{codex,node}
chmod -R a+rX "$stage/opt"
wait "$build"
build=
mkdir -p reports/desktop
screenshot="$PWD/reports/desktop/obsidian.png"
install -m 666 /dev/null "$screenshot"
timeout 180 docker run --name "$image" --rm --init --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --shm-size 256m --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  -v "$stage/opt:/opt:ro" "${coverage_mount[@]}" -v "$screenshot:/tmp/obsidian.png" "$image" 2>&1 | tee reports/desktop/obsidian.log
