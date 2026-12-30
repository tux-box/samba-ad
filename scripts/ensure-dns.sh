#!/usr/bin/env bash
# Make sure the DC host name has correct forward and reverse records in AD DNS.
# Started as a one-shot program by supervisord after Samba starts (Docker,
# Podman and direct install). It uses DC_HOSTNAME, DOMAIN and the host IP
# (detect_ip on a host, the container IP in Docker/Podman), waits for Samba's
# directory and DNS services, and reliably adds or updates:
#
#   <DC_HOSTNAME>.<DOMAIN>  A    <IP>
#   <IP>                    PTR  <DC_HOSTNAME>.<DOMAIN>
#
# For the PTR record the script creates the matching reverse lookup zone
# (for example 1.181.10.in-addr.arpa) when it does not exist, and replaces a
# wrong PTR for the DC IP (for example a name from DHCP with "localdomain").
#
# Exit codes: 0 = records are present (added, updated or already correct),
#             1 = could not check or add a record (supervisord retries).
set -Eeuo pipefail

LOG_TAG="dnsrecord"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

: "${DOMAIN:?DOMAIN is required (for example example.internal)}"
DC_HOSTNAME="${DC_HOSTNAME:-$(hostname -s 2>/dev/null || hostname)}"
FQDN="${DC_HOSTNAME}.${DOMAIN}"
MODE="host"
if is_container; then MODE="container"; fi

IP="$(detect_ip "$DNS_FORWARDER")"
if [[ -z "$IP" ]]; then
    log "Could not determine the IP address of this machine. DNS host records for $FQDN were not checked."
    exit 1
fi

log "Checking host records for $FQDN ($IP, mode: $MODE)..."

# Credentials for DNS RPC calls: the svc-web service account (Domain Admins),
# with the Administrator password as fallback.
DNS_USERS=()
DNS_PASSES=()
CREDS_FILE="$WEB_DATA_DIR/svc-web.json"
if [[ -s "$CREDS_FILE" ]]; then
    DNS_USER="$(python3 - "$CREDS_FILE" username 2>/dev/null <<'PY' || true
import json, sys
print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))
PY
)"
    DNS_PASS="$(python3 - "$CREDS_FILE" password 2>/dev/null <<'PY' || true
import json, sys
print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))
PY
)"
    if [[ -n "$DNS_USER" && -n "$DNS_PASS" ]]; then
        DNS_USERS+=("$DNS_USER")
        DNS_PASSES+=("$DNS_PASS")
    fi
fi
if [[ -n "${ADMIN_PASSWORD:-}" ]]; then
    DNS_USERS+=("Administrator")
    DNS_PASSES+=("$ADMIN_PASSWORD")
fi
if [[ ${#DNS_USERS[@]} -eq 0 ]]; then
    log "No DNS credentials found ($CREDS_FILE is missing and ADMIN_PASSWORD is empty). Host records for $FQDN were not checked."
    exit 1
fi

# Run a DNS RPC subcommand against the local DC with one credential set.
# Usage: dns_cmd <cred-index> <subcommand> [args...]
dns_cmd() {
    local idx="$1" sub="$2"
    shift 2
    timeout 20 samba-tool dns "$sub" 127.0.0.1 "$@" \
        -U "${DNS_USERS[$idx]}%${DNS_PASSES[$idx]}"
}

extract_ips() {
    sed -n 's/.*A: *\([0-9][0-9.]*\).*/\1/p' | sort -u
}

extract_ptrs() {
    sed -n 's/.*PTR: *\([^[:space:]]*\).*/\1/p' | sed 's/\.$//' | sort -u
}

# Zone names from "samba-tool dns zonelist". Accept both output formats:
#   "  1: example.internal (DS integrated)" and "  pszZoneName : example.internal"
zone_names() {
    sed -n \
        -e 's/^[[:space:]]*[0-9][0-9]*:[[:space:]]*\([^[:space:]]*\).*/\1/p' \
        -e 's/^[[:space:]]*pszZoneName[[:space:]]*:[[:space:]]*\([^[:space:]]*\).*/\1/p' |
        sed 's/\.$//' | sort -u
}

# Wait for Samba's directory and DNS RPC, then for DNS to answer on port 53.
# Samba needs time after start: retry every 2 seconds for up to 3 minutes.
READY=false
ACTIVE_CRED=-1
ZONE=""
DEADLINE=$((SECONDS + 180))
while (( SECONDS < DEADLINE )); do
    if timeout 10 samba-tool domain info 127.0.0.1 >/dev/null 2>&1; then
        for idx in "${!DNS_USERS[@]}"; do
            ZL="$(dns_cmd "$idx" zonelist 2>/dev/null || true)"
            [[ -n "$ZL" ]] || continue
            # Pick the zone that matches DOMAIN from .env (case-insensitive).
            ZONE="$(printf '%s\n' "$ZL" | zone_names |
                awk -v want="${DOMAIN,,}" 'tolower($0) == want {print; exit}')"
            [[ -n "$ZONE" ]] || ZONE="$DOMAIN"
            if command -v dig >/dev/null 2>&1; then
                # Wait until Samba DNS also answers queries on port 53.
                if ! timeout 5 dig +short +time=1 +tries=1 "@127.0.0.1" "$ZONE" SOA 2>/dev/null | grep -q .; then
                    continue
                fi
            fi
            ACTIVE_CRED="$idx"
            READY=true
            break
        done
        [[ "$READY" == true ]] && break
    fi
    sleep 2
done
if [[ "$READY" != true ]]; then
    log "Samba AD DNS did not become ready at 127.0.0.1 within 180 seconds. Host records for $FQDN were not checked."
    exit 1
fi

# ---------------------------------------------------------------------------
# 1. Forward record: <DC_HOSTNAME>.<DOMAIN> A <IP>
# ---------------------------------------------------------------------------
EXISTING_IPS="$(dns_cmd "$ACTIVE_CRED" query "$ZONE" "$DC_HOSTNAME" A 2>/dev/null | extract_ips || true)"

# Remove stale A records for the same name (old IP addresses).
while IFS= read -r old_ip; do
    [[ -n "$old_ip" && "$old_ip" != "$IP" ]] || continue
    log "Removing stale host record $FQDN A $old_ip..."
    dns_cmd "$ACTIVE_CRED" delete "$ZONE" "$DC_HOSTNAME" A "$old_ip" >/dev/null 2>&1 || true
done <<< "$EXISTING_IPS"

if printf '%s\n' "$EXISTING_IPS" | grep -Fxq "$IP"; then
    log "Host record $FQDN A $IP is present (zone $ZONE)."
else
    # Add the record. Retry: Samba DNS RPC can briefly fail during startup, and
    # a parallel attempt can report "record already exists".
    log "Adding host record $FQDN A $IP (zone $ZONE)..."
    ADDED=false
    ADD_ERR=""
    for _ in 1 2 3 4 5; do
        if OUT="$(dns_cmd "$ACTIVE_CRED" add "$ZONE" "$DC_HOSTNAME" A "$IP" 2>&1)"; then
            ADDED=true
            break
        fi
        ADD_ERR="$(printf '%s' "$OUT" | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
        EXISTING_IPS="$(dns_cmd "$ACTIVE_CRED" query "$ZONE" "$DC_HOSTNAME" A 2>/dev/null | extract_ips || true)"
        if printf '%s\n' "$EXISTING_IPS" | grep -Fxq "$IP"; then
            ADDED=true
            break
        fi
        sleep 3
    done

    if [[ "$ADDED" != true ]]; then
        log "Could not add the host record $FQDN A $IP (zone $ZONE). Last error: ${ADD_ERR:-unknown}."
        log "Add it in the web console DNS page: zone $ZONE, name $DC_HOSTNAME, type A, value $IP."
        exit 1
    fi

    # Confirm the record is now returned by Samba DNS.
    FINAL_IPS="$(dns_cmd "$ACTIVE_CRED" query "$ZONE" "$DC_HOSTNAME" A 2>/dev/null | extract_ips || true)"
    if ! printf '%s\n' "$FINAL_IPS" | grep -Fxq "$IP"; then
        log "Added $FQDN A $IP, but a DNS query does not show it yet. Check the Samba log."
        exit 1
    fi
    log "Host record $FQDN A $IP added and verified (zone $ZONE)."
fi

# ---------------------------------------------------------------------------
# 2. Reverse record: <IP> PTR <FQDN> in the matching in-addr.arpa zone
# ---------------------------------------------------------------------------
# Pick the reverse lookup zone from the IP and the interface prefix (/8, /16
# or /24). Without a prefix, use the /24 that holds the IP. A wrong PTR for
# this IP (for example a "*.localdomain" name from DHCP) is replaced.
IFACE="$(detect_iface "$DNS_FORWARDER")"
PREFIX="$(ip -4 -o addr show dev "$IFACE" 2>/dev/null |
    awk -v ip="$IP" '{split($4, a, "/"); if (a[1] == ip) {print a[2]; exit}}')"
if [[ -z "$PREFIX" ]]; then
    PREFIX="$(ip -4 -o addr show scope global 2>/dev/null |
        awk -v ip="$IP" '{split($4, a, "/"); if (a[1] == ip) {print a[2]; exit}}')"
fi
[[ -n "$PREFIX" ]] || PREFIX=24
IFS=. read -r O1 O2 O3 O4 <<< "$IP"
REV_OCTETS=("$O4" "$O3" "$O2" "$O1")
REV_LABELS=3
case "$PREFIX" in
    8)  REV_LABELS=1 ;;
    16) REV_LABELS=2 ;;
esac

# Use the most specific reverse zone that already exists and covers this IP.
REV_LIST="$(dns_cmd "$ACTIVE_CRED" zonelist 2>/dev/null | zone_names || true)"
EXISTING_REV=""
BEST_LABELS=0
while IFS= read -r z; do
    [[ -n "$z" ]] || continue
    lz="${z,,}"
    [[ "$lz" == *.in-addr.arpa ]] || continue
    prefix_part="${lz%.in-addr.arpa}"
    IFS=. read -r -a Z_PARTS <<< "$prefix_part"
    k=${#Z_PARTS[@]}
    (( k >= 1 && k <= 4 )) || continue
    match=true
    start=$((4 - k))
    for i in "${!Z_PARTS[@]}"; do
        if [[ "${Z_PARTS[$i]}" != "${REV_OCTETS[$((start + i))]}" ]]; then
            match=false
            break
        fi
    done
    if [[ "$match" == true && ${#Z_PARTS[@]} -gt $BEST_LABELS ]]; then
        BEST_LABELS=${#Z_PARTS[@]}
        EXISTING_REV="$z"
    fi
done <<< "$REV_LIST"

if [[ -n "$EXISTING_REV" ]]; then
    REV_ZONE="$EXISTING_REV"
    REV_LABELS="$BEST_LABELS"
else
    ZONE_PARTS=("${REV_OCTETS[@]:$((4 - REV_LABELS)):$REV_LABELS}")
    REV_ZONE="$(IFS=.; printf '%s' "${ZONE_PARTS[*]}").in-addr.arpa"
    log "Creating reverse lookup zone $REV_ZONE..."
    CREATED=false
    CREATE_ERR=""
    for _ in 1 2 3; do
        if OUT="$(dns_cmd "$ACTIVE_CRED" zonecreate "$REV_ZONE" 2>&1)"; then
            CREATED=true
            break
        fi
        CREATE_ERR="$(printf '%s' "$OUT" | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
        if dns_cmd "$ACTIVE_CRED" zonelist 2>/dev/null | zone_names | grep -Fxiq "$REV_ZONE"; then
            CREATED=true
            break
        fi
        sleep 2
    done
    if [[ "$CREATED" != true ]]; then
        log "Could not create reverse lookup zone $REV_ZONE. PTR record for $IP was not checked. Last error: ${CREATE_ERR:-unknown}."
        log "Create it in the web console DNS page: zone $REV_ZONE, then run this check again."
        exit 1
    fi
fi

PTR_PARTS=("${REV_OCTETS[@]:0:$((4 - REV_LABELS))}")
PTR_NAME="$(IFS=.; printf '%s' "${PTR_PARTS[*]}")"
PTR_TARGET_LOWER="${FQDN,,}"

EXISTING_PTRS="$(dns_cmd "$ACTIVE_CRED" query "$REV_ZONE" "$PTR_NAME" PTR 2>/dev/null | extract_ptrs || true)"
if printf '%s\n' "$EXISTING_PTRS" | tr '[:upper:]' '[:lower:]' | grep -Fxq "$PTR_TARGET_LOWER"; then
    log "Reverse record $IP PTR $FQDN is present (zone $REV_ZONE)."
    exit 0
fi

# Remove wrong PTR records for this IP (for example from DHCP).
while IFS= read -r old_ptr; do
    [[ -n "$old_ptr" ]] || continue
    log "Removing wrong reverse record $IP PTR $old_ptr (zone $REV_ZONE)..."
    dns_cmd "$ACTIVE_CRED" delete "$REV_ZONE" "$PTR_NAME" PTR "$old_ptr" >/dev/null 2>&1 || true
done <<< "$EXISTING_PTRS"

log "Adding reverse record $IP PTR $FQDN (zone $REV_ZONE)..."
PTR_ADDED=false
PTR_ERR=""
for _ in 1 2 3 4 5; do
    if OUT="$(dns_cmd "$ACTIVE_CRED" add "$REV_ZONE" "$PTR_NAME" PTR "$FQDN" 2>&1)"; then
        PTR_ADDED=true
        break
    fi
    PTR_ERR="$(printf '%s' "$OUT" | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
    EXISTING_PTRS="$(dns_cmd "$ACTIVE_CRED" query "$REV_ZONE" "$PTR_NAME" PTR 2>/dev/null | extract_ptrs || true)"
    if printf '%s\n' "$EXISTING_PTRS" | tr '[:upper:]' '[:lower:]' | grep -Fxq "$PTR_TARGET_LOWER"; then
        PTR_ADDED=true
        break
    fi
    sleep 3
done

if [[ "$PTR_ADDED" != true ]]; then
    log "Could not add the reverse record $IP PTR $FQDN (zone $REV_ZONE). Last error: ${PTR_ERR:-unknown}."
    log "Add it in the web console DNS page: zone $REV_ZONE, name $PTR_NAME, type PTR, value $FQDN."
    exit 1
fi

# Confirm the PTR record is now returned by Samba DNS.
FINAL_PTRS="$(dns_cmd "$ACTIVE_CRED" query "$REV_ZONE" "$PTR_NAME" PTR 2>/dev/null | extract_ptrs || true)"
if printf '%s\n' "$FINAL_PTRS" | tr '[:upper:]' '[:lower:]' | grep -Fxq "$PTR_TARGET_LOWER"; then
    log "Reverse record $IP PTR $FQDN added and verified (zone $REV_ZONE)."
    exit 0
fi

log "Added $IP PTR $FQDN, but a DNS query does not show it yet. Check the Samba log."
exit 1
