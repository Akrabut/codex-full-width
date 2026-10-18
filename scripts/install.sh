#!/bin/bash
set -euo pipefail

legacy_label="local.codex-full-width.helper"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source_root="$(cd "$script_dir/.." && pwd)"
install_root="${CODEX_FULL_WIDTH_INSTALL_ROOT:-$HOME}"
launchctl_bin="${CODEX_FULL_WIDTH_LAUNCHCTL:-/bin/launchctl}"
defaults_bin="${CODEX_FULL_WIDTH_DEFAULTS:-/usr/bin/defaults}"
if [[ -n "${CODEX_FULL_WIDTH_NODE:-}" ]]; then
  node_bin="$CODEX_FULL_WIDTH_NODE"
elif command -v node >/dev/null 2>&1; then
  node_bin="$(node -p 'process.execPath')"
else
  echo "Node.js 22 or newer is required to install Codex Full Width." >&2
  exit 2
fi
support_dir="$install_root/Library/Application Support/CodexFullWidth"
agent_path="$install_root/Library/LaunchAgents/$legacy_label.plist"
launcher_app="$install_root/Applications/Codex Full Width.app"
contents_dir="$launcher_app/Contents"
macos_dir="$contents_dir/MacOS"
resources_dir="$contents_dir/Resources"
core_path="$support_dir/codex-full-width.mjs"
launcher_path="$support_dir/cdp-launcher.mjs"
wrapper_path="$macos_dir/codex-full-width-launcher"
info_path="$contents_dir/Info.plist"
icon_path="$resources_dir/electron.icns"
source_core="$source_root/src/codex-full-width.mjs"
source_launcher="$source_root/src/cdp-launcher.mjs"
source_icon="/Applications/ChatGPT.app/Contents/Resources/electron.icns"
source_icon_catalog="/Applications/ChatGPT.app/Contents/Resources/Assets.car"
source_icon_name="$(/usr/bin/plutil -extract CFBundleIconName raw -o - /Applications/ChatGPT.app/Contents/Info.plist 2>/dev/null || true)"
stdout_log="$support_dir/launcher.log"
stderr_log="$support_dir/launcher.error.log"
dry_run=false

if [[ "${1:-}" == "--dry-run" ]]; then
  dry_run=true
elif [[ $# -gt 0 ]]; then
  echo "Usage: $0 [--dry-run]" >&2
  exit 2
fi

if [[ -z "$install_root" || "$install_root" == "/" ]]; then
  echo "Refusing unsafe install root: $install_root" >&2
  exit 2
fi
if [[ ! -x "$node_bin" ]]; then
  echo "Node executable is missing: $node_bin" >&2
  exit 2
fi
if ! "$node_bin" -e '
  if (
    typeof globalThis.fetch !== "function" ||
    typeof globalThis.AbortSignal !== "function" ||
    typeof globalThis.AbortSignal.timeout !== "function" ||
    typeof globalThis.WebSocket !== "function"
  ) process.exit(1);
'; then
  echo "Node.js 22 or newer with fetch, AbortSignal.timeout, and WebSocket is required." >&2
  exit 2
fi
if [[ ! -f "$source_core" || ! -f "$source_launcher" ]]; then
  echo "Launcher source is missing." >&2
  exit 2
fi
if [[ ! -f "$source_icon" ]]; then
  echo "The official ChatGPT app icon is missing: $source_icon" >&2
  exit 2
fi

if $dry_run; then
  echo "DISABLE gui/$(id -u)/$legacy_label"
  echo "UNLOAD gui/$(id -u)/$legacy_label"
  echo "REMOVE $agent_path"
  echo "WRITE $support_dir"
  echo "WRITE $core_path"
  echo "WRITE $launcher_path"
  echo "WRITE $launcher_app"
  exit 0
fi

# Match the original app's Dock plugin, including its current selected family.
selected_icon=""
icon_preference="$("$defaults_bin" read com.openai.codex DockIconPreference 2>/dev/null || true)"
case "$icon_preference" in
  codex-system|space-system|codex-light|codex-dark)
    icon_resource="$("$defaults_bin" read com.openai.codex DockIconResourceName 2>/dev/null || true)"
    if [[ "$icon_preference" == *-system ]]; then
      appearance="$("$defaults_bin" read -g AppleInterfaceStyle 2>/dev/null || true)"
      if [[ "$appearance" == "Dark" ]]; then
        icon_resource="${icon_resource/icon-codex-light/icon-codex-dark-color}"
        icon_resource="${icon_resource/icon-space-light/icon-space-dark}"
      fi
    fi
    if [[ "$icon_resource" =~ ^icon-[A-Za-z0-9_-]+\.png$ && -f "/Applications/ChatGPT.app/Contents/Resources/$icon_resource" ]]; then
      selected_icon="/Applications/ChatGPT.app/Contents/Resources/$icon_resource"
    fi
    ;;
esac

if [[ "${CODEX_FULL_WIDTH_NO_LAUNCHCTL:-0}" != "1" ]]; then
  domain="gui/$(id -u)"
  "$launchctl_bin" disable "$domain/$legacy_label"
  if ! bootout_error="$(
    "$launchctl_bin" bootout "$domain/$legacy_label" 2>&1
  )"; then
    if "$launchctl_bin" print "$domain/$legacy_label" >/dev/null 2>&1; then
      echo "Failed to unload legacy LaunchAgent: $bootout_error" >&2
      exit 1
    elif ! "$launchctl_bin" print "$domain" >/dev/null 2>&1; then
      echo "Could not confirm legacy LaunchAgent removal: $bootout_error" >&2
      exit 1
    fi
  fi
fi

/bin/rm -f "$agent_path"
/bin/mkdir -p "$support_dir" "$macos_dir" "$resources_dir"
/bin/chmod 700 "$support_dir"
/usr/bin/install -m 600 "$source_core" "$core_path"
/usr/bin/install -m 600 "$source_launcher" "$launcher_path"
/usr/bin/install -m 644 "$source_icon" "$icon_path"

{
  printf '%s\n' '#!/bin/bash'
  printf '%s\n' 'set -u'
  printf 'node_bin=%q\n' "$node_bin"
  printf 'launcher_path=%q\n' "$launcher_path"
  printf 'stdout_log=%q\n' "$stdout_log"
  printf 'stderr_log=%q\n' "$stderr_log"
  printf '%s\n' 'if "$node_bin" "$launcher_path" >> "$stdout_log" 2> "$stderr_log"; then'
  printf '%s\n' '  exit 0'
  printf '%s\n' 'else'
  printf '%s\n' '  status=$?'
  printf '%s\n' '  output="$(/usr/bin/tail -c 8192 "$stderr_log" 2>/dev/null)"'
  printf '%s\n' '  CODEX_FULL_WIDTH_ERROR="$output" /usr/bin/osascript -e '\''display alert "Codex Full Width" message (system attribute "CODEX_FULL_WIDTH_ERROR") as critical'\'' >/dev/null 2>&1 || true'
  printf '%s\n' '  exit "$status"'
  printf '%s\n' 'fi'
} > "$wrapper_path"
/bin/chmod 700 "$wrapper_path"

{
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>'
  printf '%s\n' '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
  printf '%s\n' '<plist version="1.0">'
  printf '%s\n' '<dict>'
  printf '%s\n' '  <key>CFBundleDisplayName</key>'
  printf '%s\n' '  <string>Codex Full Width</string>'
  printf '%s\n' '  <key>CFBundleName</key>'
  printf '%s\n' '  <string>Codex Full Width</string>'
  printf '%s\n' '  <key>CFBundleIdentifier</key>'
  printf '%s\n' '  <string>local.codex-full-width.launcher</string>'
  printf '%s\n' '  <key>CFBundleExecutable</key>'
  printf '%s\n' '  <string>codex-full-width-launcher</string>'
  printf '%s\n' '  <key>CFBundleIconFile</key>'
  printf '%s\n' '  <string>electron.icns</string>'
  printf '%s\n' '  <key>CFBundlePackageType</key>'
  printf '%s\n' '  <string>APPL</string>'
  printf '%s\n' '  <key>CFBundleShortVersionString</key>'
  printf '%s\n' '  <string>1.0</string>'
  printf '%s\n' '  <key>CFBundleVersion</key>'
  printf '%s\n' '  <string>1</string>'
  printf '%s\n' '  <key>LSUIElement</key>'
  printf '%s\n' '  <true/>'
  printf '%s\n' '  <key>NSHighResolutionCapable</key>'
  printf '%s\n' '  <true/>'
  printf '%s\n' '</dict>'
  printf '%s\n' '</plist>'
} > "$info_path"
/bin/chmod 644 "$info_path"
if [[ -n "$selected_icon" ]]; then
  icon_work_dir="$(/usr/bin/mktemp -d -t codex-selected-icon)"
  iconset_dir="$icon_work_dir/Selected.iconset"
  trap '/bin/rm -f "$iconset_dir/icon_512x512@2x.png"; /bin/rmdir "$iconset_dir" "$icon_work_dir"' EXIT
  /bin/mkdir "$iconset_dir"
  /usr/bin/install -m 644 "$selected_icon" "$iconset_dir/icon_512x512@2x.png"
  /usr/bin/iconutil --convert icns --output "$icon_path" "$iconset_dir"
elif [[ -n "$source_icon_name" && -f "$source_icon_catalog" ]]; then
  /usr/bin/install -m 644 "$source_icon_catalog" "$resources_dir/Assets.car"
  /usr/bin/plutil -insert CFBundleIconName -string "$source_icon_name" "$info_path"
fi
/usr/bin/plutil -lint "$info_path" >/dev/null
/usr/bin/codesign --force --deep --sign - "$launcher_app" >/dev/null

echo "Installed one-click launcher: $launcher_app"
echo "Quit ChatGPT/Codex before opening Codex Full Width."
