#!/usr/bin/env bash
# Shared helpers for all samba-ad scripts (direct install on a Linux host).
# shellcheck shell=bash

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
export SAMBA_AD_PROJECT="$PROJECT_DIR"
# Runtime env file. The install script keeps a copy in /etc/samba-ad/samba-ad.env.
export SAMBA_AD_ENV="${SAMBA_AD_ENV:-$PROJECT_DIR/.env}"

# Fixed data paths on the host.
SAMBA_DATA_DIR="/var/lib/samba"
SAMBA_ETC_DIR="/etc/samba"
WEB_DATA_DIR="${WEB_DATA_DIR:-/var/lib/samba-web}"
BACKUP_DIR="/var/backups/samba-ad"
SHARE_DIR="/srv/samba/shares"
VENV_DIR="/opt/venv"

log() { printf '[%s] %s\n' "${LOG_TAG:-samba-ad}" "$*"; }
die() { printf '[%s] ERROR: %s\n' "${LOG_TAG:-samba-ad}" "$*" >&2; exit 1; }

# Load configuration from the env file (if present) and apply defaults.
load_env() {
    if [[ -r "$SAMBA_AD_ENV" ]]; then
        set -a
        # shellcheck disable=SC1090
        source "$SAMBA_AD_ENV"
        set +a
    fi
    : "${DNS_FORWARDER:=1.1.1.1}"
    : "${DC_HOSTNAME:=dc1}"
    : "${WEB_DATA_DIR:=/var/lib/samba-web}"
    : "${WEB_BIND:=0.0.0.0}"
    : "${WEB_PORT:=8080}"
    : "${BACKUP_ENABLED:=true}"
    : "${BACKUP_INTERVAL_HOURS:=24}"
    : "${BACKUP_KEEP:=7}"
    : "${TZ:=UTC}"
    : "${DISABLE_IPV6:=true}"
    export DNS_FORWARDER DC_HOSTNAME WEB_DATA_DIR WEB_BIND WEB_PORT
    export BACKUP_ENABLED BACKUP_INTERVAL_HOURS BACKUP_KEEP TZ DISABLE_IPV6
    export SAMBA_AD_PROJECT SAMBA_AD_ENV
}

# A random alphanumeric string (no early pipe close, safe with pipefail).
random_alnum() {
    local count="${1:-16}"
    head -c 512 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-"$count"
}

# A password that meets the default AD complexity rules (three character classes).
generate_password() {
    printf 'Aa1!%s' "$(random_alnum 16)"
}

# First IPv4 address of the primary interface (source address of the default route).
detect_ip() {
    local target="${1:-${DNS_FORWARDER:-1.1.1.1}}" ip
    ip="$(ip -4 route get "$target" 2>/dev/null |
        awk '{for (i = 1; i <= NF; i++) if ($i == "src") {print $(i + 1); exit}}')"
    [[ -n "$ip" ]] || ip="$(hostname -i 2>/dev/null | awk '{print $1}')"
    printf '%s' "$ip"
}

# Name of the primary interface (the one that routes to DNS_FORWARDER).
# Interface names differ (eth0, ens18, enp1s0, ...), so never hardcode one.
detect_iface() {
    local target="${1:-${DNS_FORWARDER:-1.1.1.1}}" iface
    iface="$(ip -4 route get "$target" 2>/dev/null |
        awk '{for (i = 1; i <= NF; i++) if ($i == "dev") {print $(i + 1); exit}}')"
    if [[ -z "$iface" ]]; then
        iface="$(ip -4 route show default 2>/dev/null |
            awk '{for (i = 1; i <= NF; i++) if ($i == "dev") {print $(i + 1); exit}}')"
    fi
    if [[ -z "$iface" ]]; then
        iface="$(ip -4 -o addr show scope global 2>/dev/null |
            awk '{print $2; exit}' | cut -d@ -f1)"
    fi
    # Last fallback when no route or address is available.
    [[ -n "$iface" ]] || iface="eth0"
    printf '%s' "$iface"
}
