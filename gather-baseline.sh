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
ARCHIVE="${BASELINE_DIR}/system-state.tar"
PACKAGES="${BASELINE_DIR}/packages-before.txt"
META="${BASELINE_DIR}/metadata.txt"

usage() { echo "Usage: sudo $0 [--create | --status]"; }
[[ $EUID -eq 0 ]] || { echo "Run as root." >&2; exit 1; }

case "${1:---create}" in
  --status)
    [[ -f "$META" ]] || { echo "No baseline exists at $BASELINE_DIR"; exit 1; }
    cat "$META"
    exit 0
    ;;
  --create) ;;
  *) usage; exit 2 ;;
esac

if [[ -e "$BASELINE_DIR" ]]; then
  OLD_STATUS="$(sed -n 's/^status=//p' "$META" 2>/dev/null | head -n1 || true)"
  if [[ "$OLD_STATUS" == "rolled-back" ]]; then
    rm -rf -- "$BASELINE_DIR"
  else
    echo "A baseline already exists: $BASELINE_DIR (status: ${OLD_STATUS:-unknown})" >&2
    echo "It will not be overwritten. Complete rollback before starting another attempt." >&2
    exit 1
  fi
fi

mkdir -p "$BASELINE_DIR"
chmod 700 "$STATE_DIR" "$BASELINE_DIR"

# Capture every host path the setup script may alter. The Samba data paths are
# intentionally excluded because setup refuses to proceed if they exist.
PATHS=(
  etc/hostname
  etc/hosts
  etc/krb5.conf
  etc/resolv.conf
  etc/systemd/resolved.conf.d
  etc/NetworkManager/system-connections
  etc/firewalld
  usr/share/samba
)
EXISTING=()
: > "${BASELINE_DIR}/present-paths.txt"
for p in "${PATHS[@]}"; do
  if [[ -e "/$p" || -L "/$p" ]]; then
    EXISTING+=("$p")
    printf '%s\n' "$p" >> "${BASELINE_DIR}/present-paths.txt"
  fi
done
if ((${#EXISTING[@]})); then
  tar -C / -cpf "$ARCHIVE" "${EXISTING[@]}"
else
  tar -C / -cpf "$ARCHIVE" --files-from /dev/null
fi

rpm -qa --qf '%{NAME}\n' | sort -u > "$PACKAGES"
rpm -qa --qf '%{NAME}-%{EPOCHNUM}:%{VERSION}-%{RELEASE}.%{ARCH}\n' | sort -u > "${BASELINE_DIR}/packages-before-nevra.txt"

unit_state() {
  local unit="$1" value
  value="$(systemctl is-enabled "$unit" 2>/dev/null || true)"
  [[ -n "$value" ]] || value="not-found"
  printf '%s' "$value"
}
active_state() {
  local unit="$1" value
  value="$(systemctl is-active "$unit" 2>/dev/null || true)"
  [[ -n "$value" ]] || value="inactive"
  printf '%s' "$value"
}

{
  printf 'baseline_format=2\n'
  printf 'status=baseline-ready\n'
  printf 'created_utc=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'hostname_static=%s\n' "$(hostnamectl --static 2>/dev/null || hostname)"
  printf 'hostname_transient=%s\n' "$(hostnamectl --transient 2>/dev/null || true)"
  printf 'hostname_pretty=%s\n' "$(hostnamectl --pretty 2>/dev/null || true)"
  printf 'firewalld_enabled=%s\n' "$(unit_state firewalld)"
  printf 'firewalld_active=%s\n' "$(active_state firewalld)"
  printf 'resolved_enabled=%s\n' "$(unit_state systemd-resolved)"
  printf 'resolved_active=%s\n' "$(active_state systemd-resolved)"
  printf 'samba_enabled=%s\n' "$(unit_state samba)"
  printf 'samba_active=%s\n' "$(active_state samba)"
  printf 'interface=%s\n' "${INTERFACE:-unknown}"
  printf 'active_nm_connection=%s\n' "$(nmcli -g GENERAL.CONNECTION device show "${INTERFACE:-lo}" 2>/dev/null | head -n1 || true)"
  printf 'dnf_history_last_id=%s\n' "$(dnf -q history list 2>/dev/null | awk 'NR>2 && $1 ~ /^[0-9]+$/ {print $1; exit}' || true)"
} > "$META"

chmod 600 "$ARCHIVE" "$PACKAGES" "${BASELINE_DIR}/packages-before-nevra.txt" "$META" "${BASELINE_DIR}/present-paths.txt"
echo "Baseline captured: $BASELINE_DIR"
echo "Baseline includes selected configuration paths and package inventory; it is not a full filesystem image."
