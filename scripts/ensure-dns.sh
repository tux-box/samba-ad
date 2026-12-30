#!/usr/bin/env bash
# Make sure the DC host name has an A record in the AD DNS zone.
# Samba normally registers the record when the DC starts. This one-shot check
# runs from supervisord after Samba starts (Docker, Podman and direct install),
# waits for Samba, and adds or corrects the record when it is missing.
set -Eeuo pipefail

LOG_TAG="dnsrecord"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

: "${DOMAIN:?DOMAIN is required (for example example.internal)}"
DC_HOSTNAME="${DC_HOSTNAME:-$(hostname -s 2>/dev/null || hostname)}"
IP="$(detect_ip "$DNS_FORWARDER")"
if [[ -z "$IP" ]]; then
    log "Could not determine the IP address of this machine. DNS host record not checked."
    exit 1
fi

# Wait for Samba to answer directory queries (up to 2 minutes).
READY=false
for _ in $(seq 1 60); do
    if samba-tool domain info 127.0.0.1 >/dev/null 2>&1; then
        READY=true
        break
    fi
    sleep 2
done
if [[ "$READY" != true ]]; then
    log "Samba is not ready. Host A record for $DC_HOSTNAME.$DOMAIN was not checked."
    exit 1
fi

# Use the web console service account (Domain Admins) for DNS RPC calls.
CREDS_FILE="$WEB_DATA_DIR/svc-web.json"
if [[ ! -s "$CREDS_FILE" ]]; then
    log "Missing $CREDS_FILE. Host A record for $DC_HOSTNAME.$DOMAIN was not checked."
    exit 1
fi
DNS_USER="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["username"])' "$CREDS_FILE")"
DNS_PASS="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["password"])' "$CREDS_FILE")"

# Current A records for the DC host in the domain zone (empty when missing).
EXISTING="$(samba-tool dns query 127.0.0.1 "$DOMAIN" "$DC_HOSTNAME" A -U "$DNS_USER%$DNS_PASS" 2>/dev/null || true)"
EXISTING_IPS="$(printf '%s\n' "$EXISTING" | sed -n 's/.*A: *\([0-9][0-9.]*\).*/\1/p' | sort -u)"

# Remove stale A records for the same name (old IP addresses).
while IFS= read -r old_ip; do
    [[ -n "$old_ip" && "$old_ip" != "$IP" ]] || continue
    log "Removing stale host record $DC_HOSTNAME.$DOMAIN A $old_ip..."
    samba-tool dns delete 127.0.0.1 "$DOMAIN" "$DC_HOSTNAME" A "$old_ip" -U "$DNS_USER%$DNS_PASS" >/dev/null 2>&1 || true
done <<< "$EXISTING_IPS"

if printf '%s\n' "$EXISTING_IPS" | grep -Fxq "$IP"; then
    log "Host record $DC_HOSTNAME.$DOMAIN A $IP is present."
    exit 0
fi

log "Adding host record $DC_HOSTNAME.$DOMAIN A $IP..."
if samba-tool dns add 127.0.0.1 "$DOMAIN" "$DC_HOSTNAME" A "$IP" -U "$DNS_USER%$DNS_PASS" >/dev/null; then
    log "Host record $DC_HOSTNAME.$DOMAIN A $IP added."
    exit 0
fi

log "Could not add the host record. Add it in the web console DNS page: zone $DOMAIN, name $DC_HOSTNAME, type A, value $IP."
exit 1
