#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${SCRIPT_DIR}/samba-ad.conf"
[[ -r "$CONFIG" ]] || { echo "Missing config: $CONFIG" >&2; exit 1; }
# shellcheck source=/dev/null
source "$CONFIG"

for key in DOMAIN REALM NETBIOS HOST DC_IP INTERFACE DNS_FORWARDER STATE_DIR; do
  [[ -n "${!key:-}" ]] || { echo "Required setting $key is missing from samba-ad.conf." >&2; exit 1; }
done
STATE_DIR="${STATE_DIR}"
BASELINE_DIR="${STATE_DIR}/baseline"
META="${BASELINE_DIR}/metadata.txt"
ARCHIVE="${BASELINE_DIR}/system-state.tar"
PACKAGES="${BASELINE_DIR}/packages-before.txt"
DEPLOY_PACKAGES="${BASELINE_DIR}/deployment-packages.txt"

die() { echo "ERROR: $*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "Run with sudo."
[[ -f "$META" && -f "$ARCHIVE" && -f "$PACKAGES" ]] || die "No complete baseline found at $BASELINE_DIR."

get_meta() { sed -n "s/^$1=//p" "$META" | head -n1; }
STATUS="$(get_meta status)"
case "$STATUS" in
  baseline-ready|deployment-in-progress|deployment-complete|deployment-failed|rollback-in-progress|rolled-back) ;;
  *) die "Unrecognized baseline status '${STATUS:-missing}'; refusing automatic rollback." ;;
esac

FORMAT="$(get_meta baseline_format)"
if [[ "$STATUS" != rolled-back && ! -f "$DEPLOY_PACKAGES" ]]; then
  die "This baseline has no exact deployment package manifest. Refusing to guess which packages to remove."
fi

cat <<EOF2
This will restore the recorded pre-deployment host configuration, remove Samba AD data,
and remove only packages recorded as newly installed by this deployment.
Baseline status: $STATUS
Baseline: $BASELINE_DIR
EOF2
read -r -p "Continue? [y/N] " answer
[[ "$answer" =~ ^[Yy]$ ]] || { echo "Cancelled."; exit 0; }

sed -i 's/^status=.*/status=rollback-in-progress/' "$META"

# Stop the AD DC and any standalone Samba units if present. Do not alter
# services that are not installed.
for unit in samba smb nmb winbind; do
  if systemctl list-unit-files "${unit}.service" --no-legend 2>/dev/null | grep -q "${unit}.service"; then
    systemctl disable --now "$unit" 2>/dev/null || true
  fi
done

# Setup preflight guarantees these paths were absent before provisioning.
rm -rf -- /etc/samba /var/lib/samba /var/cache/samba /var/log/samba

# For new-format baselines, remove the complete package set captured
# immediately after setup's DNF install. Never remove baseline packages.
if [[ -f "$DEPLOY_PACKAGES" ]]; then
  mapfile -t CANDIDATES < <(grep -Ev '^[[:space:]]*(#|$)' "$DEPLOY_PACKAGES" | sort -u)
  REMOVE=()
  while IFS= read -r pkg; do
    [[ -n "$pkg" ]] || continue
    if ! grep -Fxq "$pkg" "$PACKAGES" && rpm -q "$pkg" >/dev/null 2>&1; then
      REMOVE+=("$pkg")
    fi
  done < <(printf '%s\n' "${CANDIDATES[@]:-}")
  if ((${#REMOVE[@]})); then
    echo "Removing packages installed by this deployment:"
    printf '  %s\n' "${REMOVE[@]}"
    dnf remove -y "${REMOVE[@]}"
  else
    echo "No deployment-added packages remain installed."
  fi
else
  echo "No deployment package manifest: prior rollback appears to have removed its DNF transaction."
fi

# Restore exact files/directories captured by the baseline. Removing each
# target first also removes files created under directories absent at baseline.
RESTORE_PATHS=(
  etc/hostname etc/hosts etc/krb5.conf etc/resolv.conf
  etc/systemd/resolved.conf.d etc/NetworkManager/system-connections
  etc/firewalld
)
# Only format-2 baselines recorded /usr/share/samba's pre-deployment state.
if [[ "$FORMAT" == 2 ]]; then RESTORE_PATHS+=(usr/share/samba); fi
for p in "${RESTORE_PATHS[@]}"; do rm -rf -- "/$p"; done
tar -C / -xpf "$ARCHIVE"

OLD_STATIC="$(get_meta hostname_static)"
OLD_PRETTY="$(get_meta hostname_pretty)"
[[ -z "$OLD_STATIC" ]] || hostnamectl set-hostname "$OLD_STATIC" --static
[[ -z "$OLD_PRETTY" ]] || hostnamectl set-hostname "$OLD_PRETTY" --pretty

restore_unit() {
  local unit="$1" enabled="$2" active="$3"
  case "$enabled" in
    enabled|enabled-runtime) systemctl enable "$unit" >/dev/null 2>&1 || true ;;
    disabled) systemctl disable "$unit" >/dev/null 2>&1 || true ;;
    masked) systemctl mask "$unit" >/dev/null 2>&1 || true ;;
    masked-runtime) systemctl mask --runtime "$unit" >/dev/null 2>&1 || true ;;
    *) : ;;
  esac
  case "$active" in
    active) systemctl start "$unit" >/dev/null 2>&1 || true ;;
    inactive|failed) systemctl stop "$unit" >/dev/null 2>&1 || true ;;
    *) : ;;
  esac
}

restore_unit systemd-resolved "$(get_meta resolved_enabled)" "$(get_meta resolved_active)"
restore_unit samba "$(get_meta samba_enabled)" "$(get_meta samba_active)"
# Restart only if it was active before the attempt, after restoring its config.
if [[ "$(get_meta resolved_active)" == active ]]; then
  systemctl restart systemd-resolved
fi

# Reapply the original NetworkManager profile only after its saved files have
# been restored. Then restart resolved again if it was originally active.
IFACE="$(get_meta interface)"
if [[ -n "$IFACE" ]] && command -v nmcli >/dev/null 2>&1; then
  nmcli connection reload || true
  nmcli device reapply "$IFACE" >/dev/null 2>&1 || true
fi
if [[ "$(get_meta resolved_active)" == active ]]; then
  systemctl restart systemd-resolved
fi

restore_unit firewalld "$(get_meta firewalld_enabled)" "$(get_meta firewalld_active)"
if systemctl is-active --quiet firewalld 2>/dev/null; then
  firewall-cmd --reload
fi

# Remove only an empty, unowned directory left by package scriptlets. Never
# delete package-owned Samba files or the shared SELinux policy module.
if [[ -d /usr/share/samba ]] && ! rpm -qf /usr/share/samba >/dev/null 2>&1; then
  rmdir /usr/share/samba 2>/dev/null || true
fi
if [[ -d /run/samba ]] && ! rpm -qf /run/samba >/dev/null 2>&1; then
  rmdir /run/samba 2>/dev/null || true
fi

# Verify package-name inventory exactly matches the baseline. If unrelated
# packages were installed after baseline, this fails safely and retains state.
rpm -qa --qf '%{NAME}\n' | sort -u > "${BASELINE_DIR}/packages-verify.txt"
if ! diff -u "$PACKAGES" "${BASELINE_DIR}/packages-verify.txt"; then
  sed -i 's/^status=.*/status=rollback-incomplete/' "$META"
  die "Installed package inventory differs from baseline. Baseline retained at $BASELINE_DIR. Review the diff above; no state directory was deleted."
fi
if [[ -f "${BASELINE_DIR}/packages-before-nevra.txt" ]]; then
  rpm -qa --qf '%{NAME}-%{EPOCHNUM}:%{VERSION}-%{RELEASE}.%{ARCH}\n' | sort -u > "${BASELINE_DIR}/packages-verify-nevra.txt"
  if ! diff -u "${BASELINE_DIR}/packages-before-nevra.txt" "${BASELINE_DIR}/packages-verify-nevra.txt"; then
    sed -i 's/^status=.*/status=rollback-incomplete/' "$META"
    die "RPM versions differ from baseline. Baseline retained at $BASELINE_DIR; investigate before deleting rollback data."
  fi
fi

# Verify deployment-specific AD paths are absent. Package-owned shared files
# (e.g. samba-common artifacts) may legitimately remain if in the baseline.
for p in /etc/samba /var/lib/samba /var/cache/samba /var/log/samba; do
  [[ ! -e "$p" ]] || { sed -i 's/^status=.*/status=rollback-incomplete/' "$META"; die "Deployment path remains: $p"; }
done

# Preserve unknown files rather than deleting user data from the state folder.
for entry in "$STATE_DIR"/* "$STATE_DIR"/.[!.]*; do
  [[ -e "$entry" ]] || continue
  case "$entry" in
    "$BASELINE_DIR"|"$STATE_DIR/setup.log") ;;
    *) sed -i 's/^status=.*/status=rollback-incomplete/' "$META"; die "Unexpected file in state directory: $entry. Review before cleanup." ;;
  esac
done

# At this point configuration restoration and package inventory verification
# succeeded. Remove the deployment state, including the baseline and log.
rm -rf -- "$STATE_DIR"
echo
echo "Rollback verified: package inventory matches baseline and Samba AD data paths are absent."
echo "Deployment state directory removed: $STATE_DIR"
echo "A reboot is recommended. After reboot, verify hostname, DNS, firewall and package inventory."
