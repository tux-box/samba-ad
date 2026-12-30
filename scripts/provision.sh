#!/usr/bin/env bash
# Prepare the host and provision the Samba AD domain on first run, then apply
# the site settings, Kerberos configuration and the web service account.
# Idempotent: run it on every start (Docker) or from scripts/install.sh.
set -Eeuo pipefail

LOG_TAG="provision"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

: "${DOMAIN:?DOMAIN is required (for example example.internal)}"
: "${REALM:?REALM is required (for example EXAMPLE.INTERNAL)}"
: "${NETBIOS:?NETBIOS is required (for example EXAMPLE)}"
DC_HOSTNAME="${DC_HOSTNAME:-$(hostname -s 2>/dev/null || hostname)}"
export DC_HOSTNAME
FQDN="${DC_HOSTNAME}.${DOMAIN}"
PROVISION_MARKER="/var/lib/samba/private/.provision-complete"
PATCH_SMB="$PROJECT_DIR/scripts/patch-smb-conf.py"

MODE="host"
if is_container; then MODE="container"; fi

# ---------------------------------------------------------------------------
# 1. Directories, host name, hosts file and resolver
# ---------------------------------------------------------------------------
mkdir -p /var/log/samba /var/log/samba/cores "$BACKUP_DIR" "$SHARE_DIR" "$WEB_DATA_DIR" /run/samba
chmod 0700 "$WEB_DATA_DIR"

IP="$(detect_ip "$DNS_FORWARDER")"
[[ -n "$IP" ]] || die "Could not determine the IP address of this machine."
# Never hardcode eth0: the primary interface can be ens18, enp1s0, ...
IFACE="$(detect_iface "$DNS_FORWARDER")"
[[ -n "$IFACE" ]] || die "Could not determine the network interface of this machine."

# Make the DC FQDN resolve locally before provisioning and on every start.
# Rewrite any existing hosts line that carries the short name so the FQDN is
# the canonical name returned by getaddrinfo()/gethostname() lookups.
python3 - "$IP" "$FQDN" "$DC_HOSTNAME" "$MODE" <<'PY'
import sys
from pathlib import Path

ip, fqdn, short, mode = sys.argv[1:5]
path = Path("/etc/hosts")
if mode == "host" and path.exists():
    backup = Path("/etc/hosts.samba-ad.bak")
    if not backup.exists():
        backup.write_bytes(path.read_bytes())
lines = path.read_text().splitlines() if path.exists() else []
kept = []
for line in lines:
    stripped = line.strip()
    if not stripped or stripped.startswith("#"):
        kept.append(line)
        continue
    names = stripped.split()[1:]
    if fqdn in names or short in names:
        continue
    kept.append(line)
kept.append(f"{ip}\t{fqdn} {short}")
path.write_text("\n".join(kept).rstrip() + "\n")
PY

# Set the short host name so the FQDN is derived from the hosts file.
if [[ "$(hostname -s 2>/dev/null || hostname)" != "$DC_HOSTNAME" ]]; then
    if [[ "$MODE" == "container" ]]; then
        hostname "$DC_HOSTNAME" 2>/dev/null || true
    elif command -v hostnamectl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
        log "Setting the host name to $DC_HOSTNAME..."
        hostnamectl set-hostname "$DC_HOSTNAME" || die "Could not set the host name to $DC_HOSTNAME."
    else
        hostname "$DC_HOSTNAME" || die "Could not set the host name to $DC_HOSTNAME."
    fi
fi

log "Mode: $MODE, IP: $IP, interface: $IFACE, host: $FQDN, domain: $NETBIOS, realm: $REALM"

# ---------------------------------------------------------------------------
# 2. First-start provisioning
# ---------------------------------------------------------------------------
if [[ ! -f "$PROVISION_MARKER" ]]; then
    if [[ -f /var/lib/samba/private/sam.ldb ]]; then
        log "Previous provisioning attempt did not complete. Resetting Samba data..."
        rm -rf /var/lib/samba/* /var/lib/samba/.[!.]* 2>/dev/null || true
    fi
    if [[ -z "${ADMIN_PASSWORD:-}" ]]; then
        ADMIN_PASSWORD="$(generate_password)"
        printf '%s\n' "$ADMIN_PASSWORD" > "$WEB_DATA_DIR/initial-admin-password.txt"
        chmod 0600 "$WEB_DATA_DIR/initial-admin-password.txt"
        log "ADMIN_PASSWORD was not set. Generated a password for Administrator:"
        log "    $ADMIN_PASSWORD"
        log "It is also saved in $WEB_DATA_DIR/initial-admin-password.txt"
    fi
    log "No existing domain database found. Provisioning $REALM ..."
    if [[ -f /etc/samba/smb.conf && "$MODE" == "host" && ! -f /etc/samba/smb.conf.samba-ad.bak ]]; then
        cp -a /etc/samba/smb.conf /etc/samba/smb.conf.samba-ad.bak
    fi
    rm -f /etc/samba/smb.conf
    if ! samba-tool domain provision \
        --realm="$REALM" \
        --domain="$NETBIOS" \
        --server-role=dc \
        --dns-backend=SAMBA_INTERNAL \
        --use-rfc2307 \
        --adminpass="$ADMIN_PASSWORD" \
        --option="dns forwarder=$DNS_FORWARDER" \
        --option="interfaces=lo $IFACE" \
        --option="bind interfaces only=no" \
        --option="idmap_ldb:use rfc2307=yes" \
        --option="ldap server require strong auth=no" \
        --option="netbios name=${DC_HOSTNAME^^}"; then
        die "Domain provisioning failed. In Docker, check that the container has CAP_SYS_ADMIN (cap_add: SYS_ADMIN) and a writable /var/lib/samba volume, then restart. On a host, check the log above."
    fi
    touch "$PROVISION_MARKER"
    unset ADMIN_PASSWORD
    log "Domain provisioned."
fi

# Apply the site-specific settings on every start so configuration is
# deterministic, even when upgrading with existing data.
log "Applying smb.conf settings..."
python3 "$PATCH_SMB" \
    --global "netbios name=${DC_HOSTNAME^^}" \
    --global "dns forwarder=$DNS_FORWARDER" \
    --global "interfaces=lo $IFACE" \
    --global "bind interfaces only=no" \
    --global "idmap_ldb:use rfc2307=yes" \
    --global "ldap server require strong auth=no" \
    --global "server role=active directory domain controller" \
    --global "template shell=/bin/bash" \
    --global "winbind use default domain=yes" \
    --global "log file=/var/log/samba/log.%m" \
    --global "max log size=50000" \
    --global "log level=1"

# Install the Kerberos configuration generated at provisioning.
if [[ -f /var/lib/samba/private/krb5.conf ]]; then
    install -m 0644 /var/lib/samba/private/krb5.conf /etc/krb5.conf
fi

# Point the resolver at Samba's internal DNS so samba-tool and local tools
# resolve the AD domain. In a container /etc/resolv.conf is a bind mount, so
# it must be rewritten in place. On a host a symlink (systemd-resolved) is
# replaced by a regular file after a backup is saved.
python3 - "$IP" "$DOMAIN" "$MODE" <<'PY'
import os
import sys
from pathlib import Path

ip, domain, mode = sys.argv[1:4]
path = Path("/etc/resolv.conf")
content = (
    "nameserver 127.0.0.1\n"
    f"nameserver {ip}\n"
    f"search {domain}\n"
    "options timeout:2 attempts:2\n"
)
if mode == "host":
    if path.exists() and not Path("/etc/resolv.conf.samba-ad.bak").exists():
        Path("/etc/resolv.conf.samba-ad.bak").write_bytes(path.read_bytes())
    if path.is_symlink():
        path.unlink()
    elif path.exists():
        os.chmod(path, 0o644)
path.write_text(content)
PY

# ---------------------------------------------------------------------------
# 3. Web data: Flask secret and the service account used for CLI operations
# ---------------------------------------------------------------------------
if [[ ! -s "$WEB_DATA_DIR/secret_key" ]]; then
    log "Generating web session secret..."
    python3 -c 'import secrets; print(secrets.token_hex(48))' > "$WEB_DATA_DIR/secret_key"
    chmod 0600 "$WEB_DATA_DIR/secret_key"
fi

if [[ ! -s "$WEB_DATA_DIR/svc-web.json" ]] || ! samba-tool user show svc-web >/dev/null 2>&1; then
    log "Creating the web console service account (svc-web)..."
    SVC_PASS="$(python3 -c 'import secrets,string; a=string.ascii_letters+string.digits+"-_.!@#+"; print("Sv1!"+"".join(secrets.choice(a) for _ in range(28)))')"
    if samba-tool user show svc-web >/dev/null 2>&1; then
        samba-tool user setpassword svc-web --newpassword="$SVC_PASS" >/dev/null
    else
        samba-tool user create svc-web "$SVC_PASS" \
            --description="Samba AD Web Console service account" >/dev/null
    fi
    # The service account needs rights for DNS, GPO and directory operations.
    samba-tool group addmembers "Domain Admins" svc-web >/dev/null 2>&1 || true
    samba-tool user setexpiry svc-web --noexpiry >/dev/null 2>&1 || true
    python3 - "$WEB_DATA_DIR/svc-web.json" "$SVC_PASS" <<'PY'
import json, os, sys
path, password = sys.argv[1], sys.argv[2]
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    json.dump({"username": "svc-web", "password": password}, f)
PY
    chmod 0600 "$WEB_DATA_DIR/svc-web.json"
    unset SVC_PASS
fi

# Always record the current service account DN so the web backend can bind.
SVC_DN="$(samba-tool user show svc-web 2>/dev/null | sed -n 's/^dn: *//p' | head -n1)"
if [[ -n "$SVC_DN" && -s "$WEB_DATA_DIR/svc-web.json" ]]; then
    python3 - "$WEB_DATA_DIR/svc-web.json" "$SVC_DN" <<'PY'
import json, os, sys
path, dn = sys.argv[1], sys.argv[2]
with open(path) as f:
    data = json.load(f)
data["dn"] = dn
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    json.dump(data, f)
PY
fi

log "Host preparation and provisioning are complete."
