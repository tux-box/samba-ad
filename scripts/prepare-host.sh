#!/usr/bin/env bash
# Direct-install host preparation only. Never used in Docker or Podman.
#
# The container path is: Dockerfile -> scripts/docker-entrypoint.sh ->
# scripts/provision.sh -> supervisord. Containers do not touch host IPv6,
# host resolvers or host services.
#
# The direct-install path is: scripts/install.sh -> scripts/install-deps.sh ->
# scripts/prepare-host.sh (this script) -> scripts/provision.sh -> systemd.
# Packages are installed first, before the host resolver is stopped, so package
# downloads still use working DNS.
#
# This script:
#   1. Stops the distribution Samba units (the project runs its own Samba).
#   2. Disables IPv6 by default (DISABLE_IPV6=true in .env), via a sysctl
#      drop-in that persists across reboots.
#   3. Stops the default Linux resolver (systemd-resolved) or frees port 53
#      without stopping it (DNSStubListener=no), and stops NetworkManager from
#      rewriting /etc/resolv.conf.
#   4. Checks that the DC ports are free when the samba-ad service is not
#      running yet.
set -Eeuo pipefail

LOG_TAG="host"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

[[ $EUID -eq 0 ]] || die "Run as root (for example: sudo bash scripts/prepare-host.sh)."
if is_container; then
    # The container path (Docker/Podman image) never calls this script. This
    # case is a direct install tested inside a container: systemd and sysctl
    # changes may not apply, so log a note and continue.
    log "Note: this looks like a container. The container path does not use this script; continuing the direct-install host preparation."
fi

RUNNING=false
case "${1:-}" in
    "") ;;
    --running) RUNNING=true ;;
    *) die "Unknown option: $1 (use --running when the samba-ad service is already running)" ;;
esac

HAS_SYSTEMD=false
if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
    HAS_SYSTEMD=true
fi

# ---------------------------------------------------------------------------
# 1. Distribution Samba units would hold the AD ports. Stop and disable them.
# ---------------------------------------------------------------------------
if [[ "$HAS_SYSTEMD" == true ]]; then
    # Unit names differ: Debian uses smbd/nmbd/winbind/samba-ad-dc, Fedora
    # uses smb/nmb/samba/samba-bgqd.
    for unit in smbd nmbd winbind samba-ad-dc smb nmb samba samba-bgqd; do
        if systemctl list-unit-files --no-legend "$unit.service" 2>/dev/null | grep -q .; then
            systemctl disable --now "$unit.service" >/dev/null 2>&1 || true
        fi
    done
fi

# ---------------------------------------------------------------------------
# 2. IPv6 is off by default (DISABLE_IPV6=true in .env)
# ---------------------------------------------------------------------------
SYSCTL_FILE="/etc/sysctl.d/90-samba-ad.conf"
if [[ "${DISABLE_IPV6,,}" == "true" ]]; then
    install -d -m 0755 /etc/sysctl.d
    cat > "$SYSCTL_FILE" <<'EOF'
# Written by samba-ad (scripts/prepare-host.sh).
# IPv6 is disabled by default for the direct install. Set DISABLE_IPV6=false
# in .env and run scripts/install.sh again to keep IPv6 enabled.
net.ipv6.conf.all.disable_ipv6 = 1
net.ipv6.conf.default.disable_ipv6 = 1
net.ipv6.conf.lo.disable_ipv6 = 1
EOF
    sysctl -e -p "$SYSCTL_FILE" >/dev/null 2>&1 || true
    log "IPv6 disabled ($SYSCTL_FILE). Set DISABLE_IPV6=false in .env to keep IPv6."
else
    if [[ -f "$SYSCTL_FILE" ]]; then
        rm -f "$SYSCTL_FILE"
        sysctl -w net.ipv6.conf.all.disable_ipv6=0 \
            net.ipv6.conf.default.disable_ipv6=0 \
            net.ipv6.conf.lo.disable_ipv6=0 >/dev/null 2>&1 || true
    fi
    log "IPv6 left enabled (DISABLE_IPV6=$DISABLE_IPV6)."
fi

# ---------------------------------------------------------------------------
# 3. Default Linux resolver: free port 53 for Samba AD DNS
# ---------------------------------------------------------------------------
# systemd-resolved listens on 127.0.0.53:53 and manages /etc/resolv.conf.
# Stop and disable it on a dedicated DC host. If it cannot be stopped
# (dependencies), keep it running and disable only its stub listener.
RESOLVED_ENABLED=false
if [[ "$HAS_SYSTEMD" == true ]] && command -v systemctl >/dev/null 2>&1; then
    if systemctl list-unit-files --no-legend systemd-resolved.service 2>/dev/null | grep -q .; then
        RESOLVED_ENABLED=true
    fi
fi
if [[ "$RESOLVED_ENABLED" == true ]]; then
    if systemctl is-active --quiet systemd-resolved 2>/dev/null ||
        systemctl is-enabled --quiet systemd-resolved 2>/dev/null; then
        log "Stopping systemd-resolved: Samba AD DNS needs port 53 and /etc/resolv.conf."
        systemctl disable --now systemd-resolved >/dev/null 2>&1 || true
    fi
    if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
        mkdir -p /etc/systemd/resolved.conf.d
        printf '[Resolve]\nDNSStubListener=no\n' > /etc/systemd/resolved.conf.d/90-samba-ad.conf
        systemctl restart systemd-resolved >/dev/null 2>&1 || true
        log "systemd-resolved stayed active. Disabled its stub listener on port 53 (DNSStubListener=no)."
    fi
fi

# NetworkManager is the default network manager on Fedora Server and can
# rewrite /etc/resolv.conf on network changes. Stop it from doing so.
if [[ -d /etc/NetworkManager ]]; then
    mkdir -p /etc/NetworkManager/conf.d
    printf '[main]\ndns=none\n' > /etc/NetworkManager/conf.d/90-samba-ad.conf
    log "Configured NetworkManager (dns=none) so it does not rewrite /etc/resolv.conf."
    if [[ "$HAS_SYSTEMD" == true ]]; then
        systemctl reload NetworkManager >/dev/null 2>&1 ||
            systemctl restart NetworkManager >/dev/null 2>&1 || true
    fi
fi

# Fail early on port conflicts from other programs. Read the process name too,
# so the error names the program that holds the port (for example dnsmasq).
if [[ "$RUNNING" == false ]]; then
    port_owner() {
        local proto_flag="$1" port="$2"
        if command -v ss >/dev/null 2>&1; then
            ss -H "$proto_flag" "sport = :$port" 2>/dev/null | head -n1
        fi
    }
    for port in 53 88 389 445 636 "$WEB_PORT"; do
        if [[ -n "$(port_owner -ltn "$port")" ]]; then
            die "TCP port $port is already in use ($(port_owner -ltn "$port")). Stop the program that uses it, or set WEB_PORT in .env for the web console, then run again."
        fi
    done
    for port in 53 88 464; do
        if [[ -n "$(port_owner -lun "$port")" ]]; then
            die "UDP port $port is already in use ($(port_owner -lun "$port")). Stop the program that uses it, then run again."
        fi
    done
fi

log "Host preparation is complete."
