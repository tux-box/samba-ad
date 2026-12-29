#!/usr/bin/env bash
# Periodically creates an online Samba AD backup and keeps the newest backups.
# Started by supervisord (container and direct install). Controlled by
# BACKUP_ENABLED (default true), BACKUP_INTERVAL_HOURS (default 24) and
# BACKUP_KEEP (default 7). Exits 0 without restarting when backups are disabled.
set -u

LOG_TAG="backup"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

DIR="$BACKUP_DIR"
CREDS="$WEB_DATA_DIR/svc-web.json"
KEEP="${BACKUP_KEEP:-7}"

log() { printf '[backup] %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

if [[ "${BACKUP_ENABLED:-true}" != "true" ]]; then
    log "Backups are disabled (BACKUP_ENABLED=$BACKUP_ENABLED). Scheduler stops."
    exit 0
fi

make_backup() {
    local stamp target pass output
    stamp="$(date -u +%Y%m%d-%H%M%S)"
    target="$DIR/online-$stamp"
    [[ -r "$CREDS" ]] || { log "Missing service credentials: $CREDS"; return 1; }
    pass="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["password"])' "$CREDS")" || return 1
    mkdir -p "$target"
    if output="$(samba-tool domain backup online --server=127.0.0.1 --targetdir="$target" \
            -U "svc-web%$pass" 2>&1)"; then
        log "Backup created: $target"
        ls -1dt "$DIR"/online-* 2>/dev/null | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
            [[ -n "$old" ]] && rm -rf -- "$old"
        done
    else
        log "Backup failed for $target: $(printf '%s\n' "$output" | tail -n 3 | tr '\n' ' ' | cut -c1-300)"
        rmdir "$target" 2>/dev/null || true
        return 1
    fi
}

# Wait for the DC to become ready after start, then create the first backup.
# The DC can accept LDAP before DNS/SMB are fully ready, so retry the first
# backup a few times instead of waiting for the next interval.
for _ in $(seq 1 60); do
    if samba-tool domain info 127.0.0.1 >/dev/null 2>&1; then break; fi
    sleep 5
done

for attempt in 1 2 3 4; do
    if make_backup; then break; fi
    if [[ "$attempt" -lt 4 ]]; then
        log "Backup attempt $attempt failed; retrying in 15 seconds."
        sleep 15
    fi
done
while true; do
    interval="$(( ${BACKUP_INTERVAL_HOURS:-$(cat "$DIR/.schedule" 2>/dev/null || echo 24)} * 3600 ))"
    [[ "$interval" -gt 0 ]] || interval=86400
    sleep "$interval"
    make_backup
done
