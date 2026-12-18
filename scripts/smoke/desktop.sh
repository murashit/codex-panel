#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then
  cat <<'HELP'
Run Obsidian in an isolated vault on Linux with Docker, gh, curl and jq.

  bash scripts/smoke/desktop.sh [--with-dependencies]

Set PANEL_CODEX_BINARY to the absolute path of the tested Codex CLI, or use
--with-dependencies to install the CLI and run npm ci.

  PANEL_SCENARIO  all (default), composer, navigation, popout, archive or settings
  PANEL_OBSIDIAN  latest (default) or minimum
  PANEL_THEME     default or Minimal
  PANEL_MODE      dark (default) or light

  PANEL_SCENARIO=navigation PANEL_THEME=Minimal PANEL_MODE=light bash scripts/smoke/desktop.sh

Find the log and failure screenshots in reports/desktop/.
HELP
  exit 0
fi

stage=$(mktemp -d)
image=panel-smoke-$(basename "$stage" | tr '[:upper:]' '[:lower:]')
cleanup() {
  if [[ -n "${build:-}" ]]; then wait "$build" || true; fi
  docker rm -f "$image" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  for image_file in reports/desktop/{obsidian,interaction}.png; do
    if [[ ! -s "$image_file" ]]; then rm -f "$image_file"; fi
  done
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
if [[ "${PANEL_OBSIDIAN:-latest}" == minimum ]]; then release="tags/v$(jq -er .minAppVersion manifest.json)"; fi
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
cp scripts/smoke/{desktop*,run-desktop}.mjs scripts/smoke/model-fixture.mts "$stage/opt/"
if [[ "${PANEL_THEME:-default}" == Minimal ]]; then bash scripts/smoke/minimal.sh "$stage/opt/Minimal"; fi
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
for name in obsidian interaction; do install -m 666 /dev/null "reports/desktop/$name.png"; done
timeout 180 docker run --name "$image" --rm --init --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --shm-size 256m --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  -e PANEL_MODE -e PANEL_THEME -e PANEL_SCENARIO \
  -v "$PWD/reports/desktop/interaction.png:/tmp/interaction.png" \
  -v "$stage/opt:/opt:ro" "${coverage_mount[@]}" -v "$PWD/reports/desktop/obsidian.png:/tmp/obsidian.png" "$image" 2>&1 | tee reports/desktop/obsidian.log
