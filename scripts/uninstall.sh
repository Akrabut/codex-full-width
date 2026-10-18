#!/bin/bash
set -euo pipefail

legacy_label="local.codex-full-width.helper"
install_root="${CODEX_FULL_WIDTH_INSTALL_ROOT:-$HOME}"
launchctl_bin="${CODEX_FULL_WIDTH_LAUNCHCTL:-/bin/launchctl}"
support_dir="$install_root/Library/Application Support/CodexFullWidth"
agent_path="$install_root/Library/LaunchAgents/$legacy_label.plist"
launcher_app="$install_root/Applications/Codex Full Width.app"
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
expected_support="$install_root/Library/Application Support/CodexFullWidth"
expected_agent="$install_root/Library/LaunchAgents/$legacy_label.plist"
expected_app="$install_root/Applications/Codex Full Width.app"
if [[ "$support_dir" != "$expected_support" ||
      "$agent_path" != "$expected_agent" ||
      "$launcher_app" != "$expected_app" ]]; then
  echo "Refusing unexpected uninstall targets." >&2
  exit 2
fi

if $dry_run; then
  echo "UNLOAD gui/$(id -u)/$legacy_label"
  echo "REMOVE $agent_path"
  echo "REMOVE $support_dir"
  echo "REMOVE $launcher_app"
  exit 0
fi

if [[ "${CODEX_FULL_WIDTH_NO_LAUNCHCTL:-0}" != "1" ]]; then
  domain="gui/$(id -u)"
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
if [[ -d "$support_dir" ]]; then
  /bin/rm -r "$support_dir"
fi
if [[ -d "$launcher_app" ]]; then
  /bin/rm -r "$launcher_app"
fi

echo "Uninstalled Codex Full Width. Quit and reopen the official app to remove an active style."
