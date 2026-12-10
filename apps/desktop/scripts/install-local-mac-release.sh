#!/bin/bash
set -euo pipefail

if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  printf 'This release installer requires an Apple Silicon Mac.\n' >&2
  exit 1
fi

release_dir="$HOME/Applications/pi-gui Release"
app_name="pi-gui Fork.app"
installed_app="$release_dir/$app_name"
launcher="$HOME/Applications/Open pi-gui Release.command"

require_release_closed() {
  local executable="$installed_app/Contents/MacOS/pi-gui Fork"
  if /bin/ps -axo comm= | /usr/bin/awk -v exe="$executable" '
    $0 == exe { found = 1 }
    END { exit !found }
  '; then
    printf 'Quit pi-gui Fork with Command-Q before replacing the release.\n' >&2
    exit 1
  fi
}

require_release_closed
mkdir -p "$release_dir"
staging="$release_dir/.update"
if ! mkdir "$staging"; then
  printf 'The release update directory is already in use: %s\n' "$staging" >&2
  exit 1
fi
previous_app="$staging/previous.app"
cleanup() {
  if [[ -d "$previous_app" && ! -e "$installed_app" ]]; then
    mv "$previous_app" "$installed_app" || return
  fi
  rm -rf -- "$staging"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

pnpm run build
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --arm64 --dir --publish never \
  -c.directories.output="$staging" \
  -c.productName="pi-gui Fork" \
  -c.appId="com.maxhastings.pi-gui.fork" \
  -c.mac.identity=- \
  -c.mac.notarize=false

built_app="$staging/mac-arm64/$app_name"
codesign --verify --deep --strict "$built_app"

cat > "$staging/Open pi-gui Release.command" <<'LAUNCHER'
#!/bin/bash
set -euo pipefail
exec /usr/bin/open -a "$HOME/Applications/pi-gui Release/pi-gui Fork.app" \
  --env "PI_APP_USER_DATA_DIR=$HOME/Library/Application Support/Pi" \
  --env "PI_CODING_AGENT_DIR=$HOME/.pi/agent" \
  --env "PI_APP_INITIAL_WORKSPACES=" \
  --env "PI_APP_TEST_MODE="
LAUNCHER
chmod +x "$staging/Open pi-gui Release.command"

require_release_closed
if [[ -d "$installed_app" ]]; then
  mv "$installed_app" "$previous_app"
fi
mv "$built_app" "$installed_app"
mv -f "$staging/Open pi-gui Release.command" "$launcher"
printf 'Installed %s\nLauncher: %s\n' "$installed_app" "$launcher"
