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
artifacts_dir="$(cd -- "$(dirname -- "$0")/../../.." && pwd)/.artifacts"
mkdir -p "$artifacts_dir"
staging=$(mktemp -d "$artifacts_dir/local-mac-release.XXXXXX")
lock="$release_dir/.update"
if ! mkdir "$lock"; then
  printf 'A release update is already in progress.\n' >&2
  exit 1
fi
previous_app="$staging/previous-app.backup"
cleanup() {
  if [[ -d "$previous_app" && ! -e "$installed_app" ]]; then
    mv "$previous_app" "$installed_app" || return
  fi
  rmdir "$lock"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

signing_identity=${PI_GUI_LOCAL_SIGNING_IDENTITY:-}
if [[ -z "$signing_identity" ]]; then
  identities=$(/usr/bin/security find-identity -v -p codesigning |
    /usr/bin/awk '/"Apple Development:/ { print $2 }')
  if [[ "$identities" == *$'\n'* ]]; then
    printf 'Set PI_GUI_LOCAL_SIGNING_IDENTITY to the Apple Development identity to use.\n' >&2
    exit 1
  fi
  signing_identity=${identities:--}
fi
if [[ "$signing_identity" == "-" ]]; then
  printf 'Using ad-hoc signing. macOS permissions may need to be granted again after updates.\n' >&2
fi

pnpm run build
pnpm exec electron-builder --mac --arm64 --dir --publish never \
  -c.directories.output="$staging" \
  -c.productName="pi-gui Fork" \
  -c.appId="com.maxhastings.pi-gui.fork" \
  -c.mac.identity="$signing_identity" \
  -c.mac.type=development \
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
if [[ -f "$launcher" ]]; then
  cp -p "$launcher" "$staging/previous-launcher.command"
fi
mv -f "$staging/Open pi-gui Release.command" "$launcher"
launch_services=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
"$launch_services" -f "$installed_app"
printf 'Installed %s\nLauncher: %s\n' "$installed_app" "$launcher"
