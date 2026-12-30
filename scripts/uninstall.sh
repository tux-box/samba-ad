#!/usr/bin/env bash
# Remove a direct install: stop and remove the samba-ad systemd service.
# Domain data is kept unless --purge is given.
# Usage: sudo bash scripts/uninstall.sh [--purge]
set -Eeuo pipefail

LOG_TAG="uninstall"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"

[[ $EUID -eq 0 ]] || die "Run as root: sudo bash scripts/uninstall.sh [--purge]"
if is_container; then
    log "Note: this looks like a container. For Docker, use 'docker compose down' ('-v' deletes data); for Podman, use 'podman-compose down' ('-v' deletes data). Continuing with the direct uninstall."
fi

PURGE=false
case "${1:-}" in
    "") ;;
    --purge) PURGE=true ;;
    *) die "Unknown option: $1 (use --purge to also delete domain data)" ;;
esac

UNIT_PATH="/etc/systemd/system/samba-ad.service"

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
    systemctl disable --now samba-ad.service >/dev/null 2>&1 || true
    rm -f "$UNIT_PATH"
    systemctl daemon-reload || true
    log "Removed systemd service samba-ad.service."
fi
# Stop supervisord if it is still running (for example on a host without systemd).
if command -v supervisorctl >/dev/null 2>&1; then
    supervisorctl -c "$PROJECT_DIR/supervisord.conf" shutdown >/dev/null 2>&1 || true
fi

if [[ "$PURGE" == true ]]; then
    rm -rf /var/lib/samba /var/lib/samba-web /var/backups/samba-ad /srv/samba/shares /etc/samba-ad
    rm -f /etc/krb5.conf /etc/systemd/system/samba-ad.service
    log "Purged domain data and configuration (/var/lib/samba, /var/lib/samba-web, backups, shares, /etc/samba-ad)."
else
    log "Domain data is kept. Run with --purge to delete it."
fi

log "Uninstall complete. Host name, /etc/hosts, /etc/resolv.conf, IPv6 (sysctl), systemd-resolved and NetworkManager changes stay until you revert them by hand (backups: /etc/hosts.samba-ad.bak, /etc/resolv.conf.samba-ad.bak, /etc/samba/smb.conf.samba-ad.bak; drop-ins: /etc/sysctl.d/90-samba-ad.conf, /etc/systemd/resolved.conf.d/90-samba-ad.conf, /etc/NetworkManager/conf.d/90-samba-ad.conf)."
