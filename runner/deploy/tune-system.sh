#!/usr/bin/env bash
# tune-system.sh: Configure host Linux system for 24/7 runner daemon operation.
# Disables sleep on laptop lid close and switches CPU governor to performance.

set -euo pipefail

DRY_RUN=0
SKIP_GOVERNOR=0
CONFIG_DIR="/etc/systemd/logind.conf.d"
RELOAD_LOGIND=1
CUSTOM_CONFIG_DIR=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Configure host system power settings and CPU frequency governor for running the daemon 24/7.

Options:
  --dry-run             Print the proposed configuration changes without applying them.
  --config-dir <dir>    Directory for systemd-logind drop-in configuration (default: /etc/systemd/logind.conf.d).
  --skip-governor       Skip CPU governor configuration.
  --no-reload           Do not reload systemd-logind after writing configuration.
  -h, --help            Show this help message.
EOF
  exit 0
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --config-dir)
      CONFIG_DIR="$2"
      CUSTOM_CONFIG_DIR=1
      shift 2
      ;;
    --skip-governor)
      SKIP_GOVERNOR=1
      shift
      ;;
    --no-reload)
      RELOAD_LOGIND=0
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage
      ;;
  esac
done

echo "=== Runner Host System Tuning ==="

# 1. Lid Switch Power Inhibition
LOGIND_CONF_CONTENT="[Login]
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore"

TARGET_FILE="${CONFIG_DIR}/runner.conf"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[DRY RUN] Would write logind drop-in to ${TARGET_FILE}:"
  echo "${LOGIND_CONF_CONTENT}"
  echo "[DRY RUN] Would set CPU governor to performance: cpupower frequency-set -g performance"
else
  # Verify root privileges if modifying real /etc system paths
  if [[ "$CONFIG_DIR" == /etc* && "$(id -u)" -ne 0 ]]; then
    echo "Error: Modifying ${CONFIG_DIR} requires root privileges. Please run with sudo." >&2
    exit 1
  fi

  echo "Configuring logind lid switch handling in ${TARGET_FILE}..."
  mkdir -p "${CONFIG_DIR}"
  printf "%s\n" "${LOGIND_CONF_CONTENT}" > "${TARGET_FILE}"
  echo "✓ Written ${TARGET_FILE}"

  # Only attempt to reload system logind if we wrote to the actual system directory as root
  if [[ "$RELOAD_LOGIND" -eq 1 && "$CUSTOM_CONFIG_DIR" -eq 0 && "$(id -u)" -eq 0 ]] && command -v systemctl >/dev/null 2>&1; then
    if systemctl is-active --quiet systemd-logind 2>/dev/null; then
      echo "Reloading systemd-logind..."
      SYSTEMD_NO_ASK_PASSWORD=1 systemctl --no-ask-password kill -s HUP systemd-logind 2>/dev/null || true
      echo "✓ systemd-logind reloaded"
    fi
  fi
fi

# 2. CPU Governor Tuning
if [[ "$SKIP_GOVERNOR" -eq 0 && "$DRY_RUN" -eq 0 ]]; then
  echo "Configuring CPU governor to performance..."
  if command -v cpupower >/dev/null 2>&1; then
    if [[ "$(id -u)" -ne 0 ]]; then
      echo "Warning: Setting CPU governor via cpupower requires root privileges." >&2
    else
      cpupower frequency-set -g performance || echo "Warning: cpupower frequency-set failed." >&2
    fi
  else
    # Fallback to sysfs if available and writable
    shopt -s nullglob
    governors=(/sys/devices/system/cpu/cpu*/cpufreq/scaling_governor)
    shopt -u nullglob
    if [[ ${#governors[@]} -gt 0 ]]; then
      if [[ "$(id -u)" -eq 0 ]]; then
        for gov in "${governors[@]}"; do
          echo "performance" > "$gov" 2>/dev/null || true
        done
        echo "✓ CPU scaling governor set to performance via sysfs"
      else
        echo "Note: Install 'cpupower' (linux-tools-generic) and run as root to set performance CPU governor."
      fi
    else
      echo "Note: No CPU frequency scaling hardware detected or cpupower not installed."
    fi
  fi
fi

echo "=== Host tuning complete ==="
