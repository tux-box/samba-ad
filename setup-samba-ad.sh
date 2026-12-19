#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${SCRIPT_DIR}/samba-ad.conf"
BASELINE_SCRIPT="${SCRIPT_DIR}/gather-baseline.sh"
[[ -r "$CONFIG" ]] || { echo "Missing config: $CONFIG" >&2; exit 1; }
[[ -r "$BASELINE_SCRIPT" ]] || { echo "Missing or unreadable $BASELINE_SCRIPT" >&2; exit 1; }
# shellcheck source=/dev/null
source "$CONFIG"

FQDN="${HOST}.${DOMAIN}"

die() { echo "ERROR: $*" >&2; exit 1; }
for key in DOMAIN REALM NETBIOS HOST DC_IP INTERFACE DNS_FORWARDER STATE_DIR; do
    [[ -n "${!key:-}" ]] || die "Required setting $key is missing from samba-ad.conf."
done
STATE_DIR="${STATE_DIR}"
BASELINE_DIR="${STATE_DIR}/baseline"
META="${BASELINE_DIR}/metadata.txt"
LOG="${STATE_DIR}/setup.log"
need_cmd() { command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"; }

[[ $EUID -eq 0 ]] || die "Run with sudo."
for c in hostnamectl nmcli ip rpm dnf tar awk grep sed systemctl firewall-cmd python3 restorecon install ss tee head sleep dig; do
    # samba-tool is installed by this script, so check it later.
    [[ "$c" == samba-tool ]] && continue
    need_cmd "$c"
done

#[[ -r /etc/fedora-release ]] || die "This script is intended for Fedora Server 45."
#grep -qE '^Fedora release 45([[:space:].]|$)' /etc/fedora-release || die "Expected Fedora 45; found: $(cat /etc/fedora-release)"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || die "Invalid DOMAIN in config."
[[ "$REALM" =~ ^[A-Z0-9.-]+$ ]] || die "Invalid REALM in config."
[[ "$NETBIOS" =~ ^[A-Za-z0-9-]{1,15}$ ]] || die "NETBIOS must be 1-15 letters, digits, or hyphens."
[[ "$REALM" == "${DOMAIN^^}" ]] || die "REALM must equal DOMAIN in uppercase."
[[ "$HOST" =~ ^[A-Za-z0-9-]+$ ]] || die "Invalid HOST in config."
[[ "$DC_IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "DC_IP must be IPv4."
[[ "$DNS_FORWARDER" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || die "DNS_FORWARDER must be IPv4."
ip -4 addr show dev "$INTERFACE" | grep -Fq "$DC_IP/" || die "$DC_IP is not assigned to $INTERFACE."
ip link show "$INTERFACE" >/dev/null 2>&1 || die "Interface $INTERFACE does not exist."

# This deployment is intentionally for a clean Samba AD host. Do not erase
# an existing Samba installation or domain database.
for p in /etc/samba /var/lib/samba /var/cache/samba /var/log/samba; do
    [[ ! -e "$p" ]] || die "$p already exists. Refusing to overwrite existing Samba state."
done
if rpm -q samba-dc >/dev/null 2>&1; then
    die "samba-dc is already installed. Refusing to take ownership of an existing deployment."
fi
if systemctl is-active --quiet smb smbd nmb winbind samba 2>/dev/null; then
    die "A Samba service is already active."
fi
for unit in smb nmb winbind samba; do
    if systemctl is-enabled --quiet "$unit" 2>/dev/null; then
        die "Samba unit $unit is already enabled. Refusing to change pre-existing service state."
    fi
done

# Ensure the active connection can be identified before taking the baseline.
NM_CONNECTION="$(nmcli -g GENERAL.CONNECTION device show "$INTERFACE" 2>/dev/null | head -n1)"
[[ -n "$NM_CONNECTION" && "$NM_CONNECTION" != "--" ]] || die "No active NetworkManager connection found for $INTERFACE."

mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"
if [[ -d "$BASELINE_DIR" ]]; then
    PRIOR_STATUS="$(sed -n 's/^status=//p' "$BASELINE_DIR/metadata.txt" 2>/dev/null | head -n1)"
    if [[ "$PRIOR_STATUS" == "rolled-back" ]]; then
        rm -rf "$BASELINE_DIR"
    fi
fi
if [[ ! -d "$BASELINE_DIR" ]]; then
    bash "$BASELINE_SCRIPT" --create
fi
[[ -f "$META" && -f "${BASELINE_DIR}/packages-before.txt" && -f "${BASELINE_DIR}/system-state.tar" ]] || die "Baseline is incomplete."
grep -q '^status=baseline-ready$' "$META" || die "Baseline status is not baseline-ready; inspect $META."
sed -i 's/^status=.*/status=deployment-in-progress/' "$META"

mkdir -p "$STATE_DIR"
exec > >(tee -a "$LOG") 2>&1
trap 'rc=$?; if (( rc != 0 )); then sed -i "s/^status=.*/status=deployment-failed/" "$META" 2>/dev/null || true; echo "Setup exited with status $rc; rollback remains available."; fi' EXIT
echo "================================================"
echo " SAMBA 4 ACTIVE DIRECTORY DEPLOYMENT"
echo "================================================"
echo "Hostname:       $FQDN"
echo "Domain:         $DOMAIN"
echo "Realm:          $REALM"
echo "NetBIOS:        $NETBIOS"
echo "DC IPv4:        $DC_IP"
echo "Interface:      $INTERFACE"
echo "DNS forwarder:  $DNS_FORWARDER"
echo "Baseline:       $BASELINE_DIR"
echo

ADMINPASS=""
read -r -s -p "Enter the AD Administrator password (minimum 10 characters): " ADMINPASS
echo
[[ ${#ADMINPASS} -ge 10 ]] || die "Password must be at least 10 characters."
read -r -s -p "Confirm password: " ADMINPASS_CONFIRM
echo
[[ "$ADMINPASS" == "$ADMINPASS_CONFIRM" ]] || die "Passwords do not match."
unset ADMINPASS_CONFIRM

# Samba's KDC/password-change service writes logs under /var/log/samba.
# Create the directory before provisioning/starting Samba and apply Fedora's
# default SELinux labels. The cores directory is used by Samba diagnostics.
echo "Preparing Samba log directories..."
install -d -m 0755 /var/log/samba /var/log/samba/cores
restorecon -RF /var/log/samba

# Bootstrap external DNS through AdGuard while packages are installed.
echo "Configuring temporary bootstrap DNS..."
nmcli connection modify "$NM_CONNECTION" ipv4.dns "$DNS_FORWARDER" ipv4.ignore-auto-dns yes ipv6.ignore-auto-dns yes
nmcli device reapply "$INTERFACE" || true

echo "Installing required packages..."
DNF_HISTORY_BEFORE="$(dnf -q history list 2>/dev/null | awk 'NR>2 && $1 ~ /^[0-9]+$/ {print $1; exit}' || true)"
dnf install -y samba-dc samba-client krb5-workstation bind-utils firewalld
# Capture every RPM name added by this specific install transaction, including
# dependencies. Rollback uses this manifest instead of guessing package names.
rpm -qa --qf '%{NAME}\n' | sort -u > "${BASELINE_DIR}/packages-after-install.txt"
comm -13 "${BASELINE_DIR}/packages-before.txt" "${BASELINE_DIR}/packages-after-install.txt" > "${BASELINE_DIR}/deployment-packages.txt"
chmod 600 "${BASELINE_DIR}/packages-after-install.txt" "${BASELINE_DIR}/deployment-packages.txt"
DNF_HISTORY_AFTER="$(dnf -q history list 2>/dev/null | awk 'NR>2 && $1 ~ /^[0-9]+$/ {print $1; exit}' || true)"
printf 'dnf_history_before=%s\ndnf_history_install=%s\n' "$DNF_HISTORY_BEFORE" "$DNF_HISTORY_AFTER" >> "$META"

echo "Packages added by setup:"
if [[ -s "${BASELINE_DIR}/deployment-packages.txt" ]]; then sed 's/^/  /' "${BASELINE_DIR}/deployment-packages.txt"; else echo "  none"; fi

command -v samba-tool >/dev/null 2>&1 || die "samba-tool was not installed."
echo "Setting hostname and hosts entry..."
hostnamectl set-hostname "$FQDN"
python3 - "$DC_IP" "$FQDN" "$HOST" <<'PY'
from pathlib import Path
import sys
ip, fqdn, short = sys.argv[1:]
p = Path("/etc/hosts")
lines = p.read_text().splitlines() if p.exists() else []
kept = []
for line in lines:
    s = line.strip()
    if not s or s.startswith("#"):
        kept.append(line)
        continue
    fields = s.split()
    if len(fields) >= 2 and (fqdn in fields[1:] or short in fields[1:]):
        # Preserve localhost and unrelated aliases; remove only our host aliases.
        aliases = [a for a in fields[1:] if a not in (fqdn, short)]
        if aliases:
            kept.append(fields[0] + "\t" + "\t".join(aliases))
        continue
    kept.append(line)
kept.append(f"{ip}\t{fqdn} {short}")
p.write_text("\n".join(kept).rstrip() + "\n")
PY

echo "Provisioning the AD domain..."
# samba-tool accepts the password on its command line. On a multi-user host,
# another privileged local user may briefly see it in process listings.
samba-tool domain provision \
    --realm="$REALM" \
    --domain="$NETBIOS" \
    --server-role=dc \
    --dns-backend=SAMBA_INTERNAL \
    --use-rfc2307 \
    --adminpass="$ADMINPASS"
unset ADMINPASS

# Add only the site-specific options to the generated [global] section.
python3 - "$INTERFACE" "$DNS_FORWARDER" <<'PY'
from pathlib import Path
import sys
interface, forwarder = sys.argv[1:]
p = Path("/etc/samba/smb.conf")
lines = p.read_text().splitlines()
wanted = {
    "dns forwarder": forwarder,
    "interfaces": f"lo {interface}",
    # Required for the embedded KDC password-change listener to bind on IPv4.
    "bind interfaces only": "no",
    "idmap_ldb:use rfc2307": "yes",
}
out, in_global = [], False
seen = set()
for line in lines:
    stripped = line.strip()
    if stripped.startswith("[") and stripped.endswith("]"):
        if in_global:
            for k, v in wanted.items():
                if k not in seen:
                    out.append(f"    {k} = {v}")
        in_global = stripped.lower() == "[global]"
        out.append(line)
        continue
    if in_global and "=" in line and not stripped.startswith(("#", ";")):
        key = line.split("=", 1)[0].strip().lower()
        if key in wanted:
            out.append(f"    {key} = {wanted[key]}")
            seen.add(key)
            continue
    out.append(line)
if in_global:
    for k, v in wanted.items():
        if k not in seen:
            out.append(f"    {k} = {v}")
p.write_text("\n".join(out) + "\n")
PY

# Install Samba's generated Kerberos configuration as the system default.
install -m 0644 /var/lib/samba/private/krb5.conf /etc/krb5.conf

echo "Configuring firewall..."
systemctl enable --now firewalld
ZONE="$(firewall-cmd --get-zone-of-interface="$INTERFACE" 2>/dev/null || true)"
[[ -n "$ZONE" && "$ZONE" != "no zone" ]] || ZONE="$(firewall-cmd --get-default-zone)"
firewall-cmd --permanent --zone="$ZONE" --add-service=samba-dc
# Explicitly retain the Kerberos password-change ports in the selected zone.
firewall-cmd --permanent --zone="$ZONE" --add-port=464/tcp
firewall-cmd --permanent --zone="$ZONE" --add-port=464/udp
firewall-cmd --reload

# systemd-resolved's local DNS stub occupies 127.0.0.53:53 (and may also
# occupy 127.0.0.54:53). Disable it before Samba starts its own DNS listener.
# The baseline includes both this drop-in directory and /etc/resolv.conf.
echo "Disabling systemd-resolved DNS stub listener..."
systemctl cat systemd-resolved.service >/dev/null 2>&1 || die "systemd-resolved.service is unavailable."
install -d -m 0755 /etc/systemd/resolved.conf.d
cat > /etc/systemd/resolved.conf.d/10-samba-ad-dns.conf <<'EOF'
[Resolve]
DNSStubListener=no
EOF
ln -sfn ../run/systemd/resolve/resolv.conf /etc/resolv.conf
systemctl restart systemd-resolved

# Point the host resolver at Samba AD DNS after the stub listener is disabled.
echo "Switching the DC resolver to its own AD DNS service..."
nmcli connection modify "$NM_CONNECTION" ipv4.dns "$DC_IP" ipv4.ignore-auto-dns yes ipv6.ignore-auto-dns yes
nmcli device reapply "$INTERFACE" || true

echo "Starting Samba AD DC..."
systemctl disable --now smb nmb winbind 2>/dev/null || true
systemctl enable --now samba

echo "Waiting for Samba DNS and LDAP..."
for i in {1..30}; do
    if dig +time=2 +tries=1 @"$DC_IP" "_ldap._tcp.${DOMAIN}" SRV 2>/dev/null | grep -q 'SRV'; then
        break
    fi
    sleep 2
done
dig +time=3 +tries=1 @"$DC_IP" "_ldap._tcp.${DOMAIN}" SRV | grep -q 'SRV' || die "LDAP SRV lookup failed."
dig +time=3 +tries=1 @"$DC_IP" "_kerberos._tcp.${DOMAIN}" SRV | grep -q 'SRV' || die "Kerberos SRV lookup failed."
samba-tool user show Administrator >/dev/null || die "Administrator account lookup failed."

echo "Verifying Kerberos and password-change listeners..."
for proto in tcp udp; do
    if [[ "$proto" == tcp ]]; then sockets="$(ss -H -lntp)"; else sockets="$(ss -H -lunp)"; fi
    for port in 88 464; do
        grep -Eq "0\.0\.0\.0:${port}([[:space:]]|$)|${DC_IP}:${port}([[:space:]]|$)" <<<"$sockets" || die "Kerberos IPv4 $proto/$port is not listening. Check Samba configuration and logs."
    done
done

# Verify that the host resolver uses the non-stub resolver file and that
# AdGuard can resolve both the DC host record and an AD locator record.
grep -Eq '^[[:space:]]*DNSStubListener=no([[:space:]]|$)' /etc/systemd/resolved.conf.d/10-samba-ad-dns.conf || die "DNSStubListener=no is not configured."
[[ "$(readlink /etc/resolv.conf 2>/dev/null || true)" == "../run/systemd/resolve/resolv.conf" ]] || die "/etc/resolv.conf is not linked to systemd-resolved's non-stub resolver file."
dig +time=3 +tries=1 +short @127.0.0.1 "$FQDN" A | grep -Fxq "$DC_IP" || die "Local resolver does not resolve the DC A record."
dig +time=3 +tries=1 +short @"$DNS_FORWARDER" "$FQDN" A | grep -Fxq "$DC_IP" || die "AdGuard does not resolve the DC A record."
dig +time=3 +tries=1 +short @"$DNS_FORWARDER" "_ldap._tcp.dc._msdcs.$DOMAIN" SRV | grep -q "$FQDN" || die "AdGuard does not return the AD LDAP locator record."

sed -i 's/^status=.*/status=deployment-complete/' "$META"
echo
echo "Deployment completed."
echo "Verify from a Windows client before joining it to the domain."
echo "Baseline retained at: $BASELINE_DIR"
echo "To undo this attempt, run: sudo ${SCRIPT_DIR}/remove-samba-ad.sh"
