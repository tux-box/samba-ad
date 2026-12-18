#!/usr/bin/env bash
# Read-only Samba AD validation. Environment-specific values are loaded from samba-ad.conf.
# Usage: sudo bash validate-samba-ad.sh [--verbose|-v]
set -u
VERBOSE=0
case "${1:-}" in
  -v|--verbose) VERBOSE=1 ;;
  -h|--help)
    echo "Usage: sudo bash $0 [--verbose|-v]"
    echo "  --verbose  Print each diagnostic step and shell command as it runs."
    exit 0
    ;;
  "") ;;
  *) echo "Unknown option: $1" >&2; echo "Usage: sudo bash $0 [--verbose|-v]" >&2; exit 2 ;;
esac
vlog() { (( VERBOSE )) && printf '[%s] %s\n' "$(date '+%H:%M:%S')" "$*" || true; }
if (( VERBOSE )); then
  export PS4='+ [${BASH_SOURCE##*/}:${LINENO}] '
  set -x
fi
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${SCRIPT_DIR}/samba-ad.conf"
if [[ ! -r "$CONFIG" ]]; then echo "Missing config: $CONFIG" >&2; exit 2; fi
# shellcheck source=/dev/null
source "$CONFIG"
for key in DOMAIN REALM NETBIOS HOST DC_IP INTERFACE DNS_FORWARDER STATE_DIR; do
  if [[ -z "${!key:-}" ]]; then echo "Required setting $key is missing from samba-ad.conf." >&2; exit 2; fi
done
DC="${HOST}.${DOMAIN}"
IP="$DC_IP"
IFACE="$INTERFACE"
FORWARDER="$DNS_FORWARDER"
PASS=0; WARN=0; FAIL=0
pass(){ echo " [PASS] $*"; PASS=$((PASS+1)); }
warn(){ echo " [WARN] $*"; WARN=$((WARN+1)); }
fail(){ echo " [FAIL] $*"; FAIL=$((FAIL+1)); }
section(){ printf '\n========== %s ==========\n' "$*"; }

if (( EUID != 0 )); then echo "Run: sudo bash $0" >&2; exit 2; fi

section "Host and network"
vlog "Checking hostname, interface address, and local name resolution"
[[ "$(hostname -f 2>/dev/null)" == "$DC" ]] && pass "FQDN is $DC" || warn "Hostname is $(hostname -f 2>/dev/null || hostname), expected $DC"
ip -4 addr show dev "$IFACE" 2>/dev/null | grep -Fq "$IP/" && pass "$IP assigned to $IFACE" || fail "$IP not assigned to $IFACE"
getent hosts "$DC" | awk '{print $1}' | grep -Fxq "$IP" && pass "NSS resolves $DC to $IP" || warn "NSS does not resolve $DC to $IP"

section "Packages and services"
vlog "Checking installed Samba package and systemd services"
rpm -q samba-dc >/dev/null 2>&1 && pass "samba-dc installed ($(rpm -q samba-dc))" || fail "samba-dc package missing"
for svc in samba firewalld; do
  systemctl is-active --quiet "$svc" && pass "$svc active" || fail "$svc not active"
done
systemctl is-active --quiet chronyd && pass "chronyd active" || warn "chronyd not active"

vlog "Running: testparm -s"
if testparm -s >/dev/null 2>&1; then
  pass "testparm validates smb.conf"
else
  fail "testparm reports smb.conf errors"
fi
# -s is important here: it suppresses testparm's interactive
# "Press enter to see a dump" prompt on some Samba builds.
vlog "Reading effective Samba parameters (non-interactive testparm -s)"
BIND="$(testparm -s --parameter-name='bind interfaces only' 2>/dev/null | tail -n1 | tr '[:upper:]' '[:lower:]')"
IFACES="$(testparm -s --parameter-name='interfaces' 2>/dev/null | tail -n1)"
echo "       bind interfaces only=$BIND; interfaces=$IFACES"
[[ "$BIND" == "no" ]] && pass "bind interfaces only=no (IPv4 kpasswd listener fix)" || fail "bind interfaces only is not no"

section "Domain health"
vlog "Querying local AD domain information and Administrator account"
vlog "Running: samba-tool domain info 127.0.0.1"
DOMAIN_INFO="$(samba-tool domain info 127.0.0.1 2>&1)"
if [[ $? -eq 0 ]]; then
  pass "samba-tool domain info"
  printf '%s\n' "$DOMAIN_INFO" | sed 's/^/       /'
  REPORTED_NETBIOS="$(awk -F: 'tolower($1) ~ /netbios domain/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print toupper($2); exit}' <<<"$DOMAIN_INFO")"
  if [[ "$REPORTED_NETBIOS" == "${NETBIOS^^}" ]]; then
    pass "NetBIOS domain is $NETBIOS"
  else
    fail "NetBIOS domain is '${REPORTED_NETBIOS:-not reported}', expected $NETBIOS"
  fi
else
  fail "samba-tool domain info failed: $DOMAIN_INFO"
fi
vlog "Running: samba-tool user show Administrator"
samba-tool user show Administrator >/dev/null 2>&1 && pass "Administrator account query" || fail "Administrator account query failed"

section "DNS resolver configuration"
vlog "Checking systemd-resolved stub listener and resolver symlink"
if grep -Eq '^[[:space:]]*DNSStubListener=no([[:space:]]|$)' /etc/systemd/resolved.conf.d/10-samba-ad-dns.conf 2>/dev/null; then
  pass "systemd-resolved DNS stub listener disabled"
else
  fail "DNSStubListener=no missing from Samba AD drop-in"
fi
if [[ "$(readlink /etc/resolv.conf 2>/dev/null || true)" == "../run/systemd/resolve/resolv.conf" ]]; then
  pass "/etc/resolv.conf points to systemd-resolved non-stub resolver file"
else
  fail "/etc/resolv.conf is not linked to ../run/systemd/resolve/resolv.conf"
fi
systemctl is-active --quiet systemd-resolved && pass "systemd-resolved active" || warn "systemd-resolved is not active"

section "DNS sockets"
vlog "Inspecting UDP/TCP DNS listeners with ss"
ss -H -lunp | grep -Eq "0\.0\.0\.0:53([[:space:]]|$)|${IP}:53([[:space:]]|$)" && pass "IPv4 UDP/53 listener" || fail "No IPv4 UDP/53 listener"
ss -H -lntp | grep -Eq "0\.0\.0\.0:53([[:space:]]|$)|${IP}:53([[:space:]]|$)" && pass "IPv4 TCP/53 listener" || warn "No IPv4 TCP/53 listener"

section "AD DNS answers (localhost and DC address)"
vlog "Issuing bounded DNS queries to 127.0.0.1 and $IP; each dig attempt has a 2-second timeout"
if ! command -v dig >/dev/null 2>&1; then
  fail "dig missing; install bind-utils"
else
  dnscheck() {
    local server="$1" name="$2" type="$3" label="$4" out status count
    vlog "dig @$server $name $type (2s timeout)"
    out="$(dig +time=2 +tries=1 +noall +comments +answer @"$server" "$name" "$type" 2>&1 || true)"
    status="$(sed -n 's/.*status: \([^,]*\),.*/\1/p' <<<"$out" | head -n1)"
    count="$(awk -v t="$type" '$4==t {n++} END{print n+0}' <<<"$out")"
    if [[ "$status" == NOERROR && "$count" -gt 0 ]]; then
      pass "$label via $server"
      awk -v t="$type" '$4==t {print "       "$0}' <<<"$out"
    else
      fail "$label via $server: status=${status:-no-response}, answer-count=$count"
      tail -n 3 <<<"$out" | sed 's/^/       /'
    fi
  }
  for server in 127.0.0.1 "$IP"; do
    vlog "Starting AD DNS record checks against $server"
    echo "--- DNS server $server ---"
    dnscheck "$server" "$DC" A "DC host A record"
    dnscheck "$server" "$DOMAIN" SOA "AD zone SOA"
    dnscheck "$server" "_ldap._tcp.$DOMAIN" SRV "LDAP SRV"
    dnscheck "$server" "_ldap._tcp.dc._msdcs.$DOMAIN" SRV "DC locator LDAP SRV"
    dnscheck "$server" "_kerberos._tcp.dc._msdcs.$DOMAIN" SRV "DC locator Kerberos SRV"
    dnscheck "$server" "_kerberos._udp.$DOMAIN" SRV "Kerberos UDP SRV"
    dnscheck "$server" "_kpasswd._tcp.$DOMAIN" SRV "Password-change SRV"
  done
  vlog "Checking AdGuard -> Samba AD DNS forwarding at $FORWARDER"
  dnscheck "$FORWARDER" "$DC" A "AdGuard -> Samba DC A record"
  dnscheck "$FORWARDER" "_ldap._tcp.dc._msdcs.$DOMAIN" SRV "AdGuard -> AD LDAP locator SRV"
  dnscheck "$FORWARDER" "_kerberos._tcp.dc._msdcs.$DOMAIN" SRV "AdGuard -> AD Kerberos locator SRV"
  vlog "dig @$IP example.com A (3s timeout; tests Samba-to-AdGuard forwarding)"
  ext="$(dig +time=3 +tries=1 +short @"$IP" example.com A 2>&1 || true)"
  if grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' <<<"$ext"; then
    pass "External DNS forwarding via Samba -> AdGuard ($FORWARDER): $ext"
  else
    warn "External DNS forwarding did not return IPv4: ${ext:-empty}"
  fi
fi

section "Kerberos and password-change listeners"
vlog "Inspecting TCP/UDP listeners on ports 88 and 464"
for proto in tcp udp; do
  if [[ "$proto" == tcp ]]; then sockets="$(ss -H -lntp)"; else sockets="$(ss -H -lunp)"; fi
  for port in 88 464; do
    if grep -Eq "0\\.0\\.0\\.0:${port}([[:space:]]|$)|${IP}:${port}([[:space:]]|$)" <<<"$sockets"; then
      pass "IPv4 $proto/$port listening"
    else
      fail "IPv4 $proto/$port not listening"
    fi
  done
done

section "Firewall"
vlog "Checking active firewalld zone and Samba service permissions"
if systemctl is-active --quiet firewalld; then
  zone="$(firewall-cmd --get-zone-of-interface="$IFACE" 2>/dev/null)"
  [[ -n "$zone" && "$zone" != "no zone" ]] || zone="$(firewall-cmd --get-default-zone)"
  echo "       interface=$IFACE zone=$zone"
  firewall-cmd --zone="$zone" --query-service=samba-dc >/dev/null 2>&1 && pass "samba-dc service allowed in $zone" || fail "samba-dc service not allowed in $zone"
  for spec in 464/tcp 464/udp; do
    if firewall-cmd --zone="$zone" --query-port="$spec" >/dev/null 2>&1; then
      pass "$spec explicitly allowed"
    elif firewall-cmd --info-service=samba-dc 2>/dev/null | grep -Eq "(^|[[:space:]])${spec%/*}(/|[[:space:]])"; then
      pass "$spec included in samba-dc service definition"
    else
      warn "$spec not explicitly open or found in samba-dc service definition"
    fi
  done
  firewall-cmd --zone="$zone" --list-all | sed 's/^/       /'
else
  warn "firewalld inactive; zone not checked"
fi

section "Time service"
vlog "Checking Chrony tracking and UDP/123 listener"
if systemctl is-active --quiet chronyd && command -v chronyc >/dev/null 2>&1; then
  tracking="$(chronyc tracking 2>&1)"
  grep -q 'Leap status.*Normal' <<<"$tracking" && pass "Chrony synchronized (Leap status Normal)" || warn "Chrony not reporting Leap status Normal"
  sed 's/^/       /' <<<"$tracking"
  ss -H -lunp | grep -Eq "0\.0\.0\.0:123([[:space:]]|$)|${IP}:123([[:space:]]|$)" && pass "NTP UDP/123 listening on IPv4" || warn "NTP UDP/123 not listening on IPv4"
else
  warn "Chrony could not be checked"
fi

section "Recent Samba errors"
vlog "Reading Samba journal errors from the last 30 minutes"
errors="$(journalctl -u samba --since '-30 min' -p err --no-pager 2>/dev/null | tail -n 10)"
if [[ -z "$errors" ]]; then pass "No Samba journal errors in last 30 minutes"; else warn "Samba journal errors in last 30 minutes:"; sed 's/^/       /' <<<"$errors"; fi

section "Summary"
printf ' PASS: %d\n WARN: %d\n FAIL: %d\n' "$PASS" "$WARN" "$FAIL"
if (( FAIL )); then echo " RESULT: FAIL — investigate [FAIL] items."; exit 1
elif (( WARN )); then echo " RESULT: CORE CHECKS PASSED WITH WARNINGS."; exit 0
else echo " RESULT: ALL CHECKS PASSED."; exit 0; fi
