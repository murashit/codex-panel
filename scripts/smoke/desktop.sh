#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == --help || "${1:-}" == -h ]]; then
  cat <<'HELP'
npm run test:desktop -- [--with-dependencies] [file] [-t pattern]
Run on Linux with Docker, gh, curl and jq. Uses the pinned native Codex CLI.
--with-dependencies also runs npm ci. PANEL_CODEX_BINARY overrides the native executable.
PANEL_OBSIDIAN=latest|minimum
PANEL_SCENARIO=navigation is equivalent to passing navigation as a file filter.
Reports are in reports/desktop/.
HELP
  exit 0
fi

stage=$(mktemp -d)
container=panel-smoke-$(basename "$stage" | tr '[:upper:]' '[:lower:]')
cleanup() {
  if [[ -n "${build:-}" ]]; then wait "$build" || true; fi
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$stage"
  echo "Desktop total: ${SECONDS}s"
}
trap cleanup EXIT
cache=${PANEL_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/codex-panel}
mkdir -p "$cache" "$stage/panel" "$stage/results" reports/desktop
rm -f reports/desktop/{*.png,obsidian.log}
cache=$(realpath "$cache")
image=panel-smoke:$(sha256sum scripts/smoke/Dockerfile | cut -c1-16)
(docker image inspect "$image" >/dev/null 2>&1 || docker build -q -t "$image" - < scripts/smoke/Dockerfile) &
build=$!
if [[ "${1:-}" == --with-dependencies ]]; then
  npm ci
  shift
fi
PANEL_CODEX_BINARY=$(bash scripts/smoke/install-cli.sh --print)
release=latest
if [[ "${PANEL_OBSIDIAN:-latest}" == minimum ]]; then release="tags/v$(jq -er .minAppVersion manifest.json)"; fi
if [[ -n "${PANEL_COVERAGE_BUILD:-}" ]]; then release=tags/v1.15.1; fi
gh api --cache 1h "repos/obsidianmd/obsidian-releases/releases/$release" > "$stage/release.json"
version=$(jq -er .tag_name "$stage/release.json")
asset=$(jq -ec --arg name "Obsidian-${version#v}.AppImage" '.assets[] | select(.name == $name)' "$stage/release.json")
digest=$(jq -er '.digest | select(test("^sha256:[0-9a-f]{64}$"))' <<< "$asset")
echo "Obsidian $version $digest"
runtime="$cache/${digest#sha256:}"
if [[ ! -x "$runtime/obsidian" ]]; then
  archive="$runtime.AppImage"
  if ! echo "${digest#sha256:}  $archive" | sha256sum --check --status 2>/dev/null; then
    curl -fLsS --retry 3 "$(jq -r .browser_download_url <<< "$asset")" -o "$stage/image"
    echo "${digest#sha256:}  $stage/image" | sha256sum -c -
    mv "$stage/image" "$archive"
  fi
  chmod +x "$archive"
  (cd "$stage"; "$archive" --appimage-extract >/dev/null)
  chmod -R a+rX "$stage/squashfs-root"
  mv -T "$stage/squashfs-root" "$runtime" || test -x "$runtime/obsidian"
fi
if [[ ${PANEL_SCENARIO:-all} != all ]]; then set -- "$PANEL_SCENARIO" "$@"; fi
envs=()
npm run build
out=.
if [[ -n "${PANEL_COVERAGE_BUILD:-}" ]]; then
  out=reports/desktop
  rm -f "$out/coverage.json" "$out/coverage-restart.json"
  envs+=(-e PANEL_COVERAGE_FILE=/reports/coverage)
fi
cp manifest.json "$out/main.js" "$out/styles.css" "$stage/panel/"
wait "$build"
build=
echo "Desktop preparation: ${SECONDS}s"
chmod 777 "$stage/results"
chmod -R a+rX "$stage/panel"
status=0
timeout 300 docker run --name "$container" --rm --init --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --shm-size 256m --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
  -e PANEL_VAULT=/tmp/Vault "${envs[@]}" \
  -v "$PWD/node_modules:/work/node_modules:ro" -v "$PWD/scripts:/work/scripts:ro" -v "$PWD/package.json:/work/package.json:ro" \
  -v "$stage/panel:/opt/panel:ro" -v "$runtime:/opt/obsidian:ro" -v "$PANEL_CODEX_BINARY:/opt/bin/codex:ro" \
  -v "$(node -p 'process.execPath'):/opt/bin/node:ro" -v "$stage/results:/reports" \
  "$image" run --config scripts/smoke/desktop.config.mjs --configLoader native "$@" 2>&1 | tee reports/desktop/obsidian.log || status=$?
cp -r "$stage/results/." reports/desktop/
exit "$status"
