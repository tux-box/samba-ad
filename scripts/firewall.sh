#!/usr/bin/env bash
# Open the DC ports in the host firewall for a direct install.
# Called by scripts/install.sh (also safe to run again: sudo bash scripts/firewall.sh).
#
# Ports:
#   - Web console: WEB_PORT from .env (default 8080).
#   - AD DC ports: fixed by Samba and the AD protocols (DNS 53, Kerberos 88,
#     kpasswd 464, LDAP 389, LDAPS 636, SMB 445, RPC 135, NetBIOS 137-139,
#     Global Catalog 3268/3269). See README.md, Ports.
# Supported firewalls: firewalld (Fedora Server) and ufw (Debian/Ubuntu).
# Docker and Podman manage the rules for published container ports themselves,
# so the script does nothing inside a container.
#
# Exit codes: 0 = rules added (or not needed in a container),
#             2 = no active firewalld or ufw found,
#             1 = firewall command failed.
set -Eeuo pipefail

LOG_TAG="firewall"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

[[ $EUID -eq 0 ]] || die "Run as root (for example: sudo bash scripts/firewall.sh)."

if is_container; then
    log "Container detected: Docker/Podman manage the published ports. No host firewall rules are added."
    exit 0
fi

WEB_PORT="${WEB_PORT:-8080}"
WEB_BIND="${WEB_BIND:-0.0.0.0}"
TCP_PORTS=(53 88 135 139 389 445 464 636 3268 3269)
# Open the web console port only when the console listens on all addresses.
case "$WEB_BIND" in
    127.*|localhost) ;;
    *) TCP_PORTS+=("$WEB_PORT") ;;
esac
UDP_PORTS=(53 88 137 138 389 464)

if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    for port in "${TCP_PORTS[@]}"; do
        firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null
    done
    for port in "${UDP_PORTS[@]}"; do
        firewall-cmd --permanent --add-port="${port}/udp" >/dev/null
    done
    firewall-cmd --reload >/dev/null
    log "Opened ports in firewalld. TCP: ${TCP_PORTS[*]}. UDP: ${UDP_PORTS[*]}."
    exit 0
fi

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    for port in "${TCP_PORTS[@]}"; do
        ufw allow "${port}/tcp" >/dev/null
    done
    for port in "${UDP_PORTS[@]}"; do
        ufw allow "${port}/udp" >/dev/null
    done
    log "Opened ports in ufw. TCP: ${TCP_PORTS[*]}. UDP: ${UDP_PORTS[*]}."
    exit 0
fi

log "No active firewalld or ufw found. If another firewall filters inbound traffic, open these ports: TCP ${TCP_PORTS[*]}; UDP ${UDP_PORTS[*]}."
exit 2
