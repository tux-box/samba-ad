#!/usr/bin/env bash

# Samba AD DNS one-time diagnostic
# Read-only: does not change system configuration.

set +e

OUT="/tmp/samba-dns-diagnostic-$(date +%Y%m%d-%H%M%S).txt"
exec > >(tee "$OUT") 2>&1

section() {
    echo
    echo "=================================================="
    echo "$1"
    echo "=================================================="
}

run() {
    echo
    echo "### $*"
    "$@" 2>&1
    echo "EXIT CODE: $?"
}

echo "SAMBA AD DNS DIAGNOSTIC"
echo "Date: $(date)"
echo "Hostname: $(hostname -f)"
echo "Kernel: $(uname -a)"

section "1. HOST AND NETWORK INFORMATION"

run hostnamectl
run ip -brief address
run ip route
run ip -6 route

section "2. DNS LISTENERS"

run ss -tulpn
run ss -lntup '( sport = :53 )'

section "3. SAMBA SERVICES"

run systemctl status samba-ad-dc --no-pager
run systemctl status systemd-resolved --no-pager

section "4. SAMBA VERSION AND DOMAIN INFORMATION"

run samba --version
run samba-tool domain info 127.0.0.1

section "5. SAMBA CONFIGURATION SUMMARY"

if command -v testparm >/dev/null 2>&1; then
    testparm -s 2>/dev/null | grep -Ei \
    '^\[|server role|realm|workgroup|interfaces|bind interfaces only|dns forwarder|server services|private dir'
fi

section "6. RESOLVER CONFIGURATION"

run cat /etc/resolv.conf
run resolvectl status

section "7. FIREWALL STATUS"

if command -v nft >/dev/null 2>&1; then
    run nft list ruleset
fi

if command -v iptables >/dev/null 2>&1; then
    run iptables -L -n -v
    run iptables -t nat -L -n -v
fi

if command -v ufw >/dev/null 2>&1; then
    run ufw status verbose
fi

section "8. DETERMINE AD DOMAIN"

DOMAIN=$(testparm -s 2>/dev/null |
    awk -F= 'tolower($1) ~ /realm/ {
        gsub(/[[:space:]]/, "", $2);
        print tolower($2);
        exit
    }')

if [ -z "$DOMAIN" ]; then
    DOMAIN=$(hostname -d)
fi

echo "Detected AD DNS domain: $DOMAIN"

section "9. DNS TESTS AGAINST LOCALHOST"

if command -v dig >/dev/null 2>&1; then

    run dig @127.0.0.1 "$DOMAIN" SOA +time=3 +tries=1
    run dig @127.0.0.1 "$DOMAIN" NS +time=3 +tries=1

    run dig @127.0.0.1 "_ldap._tcp.$DOMAIN" SRV +time=3 +tries=1
    run dig @127.0.0.1 "_kerberos._tcp.$DOMAIN" SRV +time=3 +tries=1
    run dig @127.0.0.1 "_ldap._tcp.dc._msdcs.$DOMAIN" SRV +time=3 +tries=1

    run dig @127.0.0.1 google.com A +time=3 +tries=1

else
    echo "ERROR: dig is not installed"
fi

section "10. DNS TESTS AGAINST EACH VM IP"

if command -v dig >/dev/null 2>&1; then

    for IP in $(hostname -I); do
        echo
        echo "Testing interface address: $IP"

        dig @"$IP" "$DOMAIN" SOA +time=3 +tries=1
        dig @"$IP" "_ldap._tcp.$DOMAIN" SRV +time=3 +tries=1
        dig @"$IP" google.com A +time=3 +tries=1
    done

fi

section "11. SAMBA DNS ZONES"

if command -v samba-tool >/dev/null 2>&1; then
    samba-tool dns zonelist 127.0.0.1 -U Administrator
fi

section "12. SAMBA DNS RECORDS"

if [ -n "$DOMAIN" ]; then
    samba-tool dns query 127.0.0.1 "$DOMAIN" @ ALL -U Administrator
fi

section "13. DOMAIN CONTROLLER REPLICATION"

run samba-tool drs showrepl

section "14. DNS AND SAMBA LOGS"

if [ -d /var/log/samba ]; then
    echo "Recent Samba DNS-related log entries:"
    grep -iE 'dns|query|denied|error|fail' \
        /var/log/samba/log.samba 2>/dev/null | tail -100
fi

journalctl -u samba-ad-dc -n 150 --no-pager 2>/dev/null

section "15. DNS PACKET CAPTURE"

echo "If tcpdump is available, the next 20 seconds will capture DNS traffic."
echo "During this period, run the following on the Windows client:"
echo "nslookup $DOMAIN <VM-IP>"
echo

if command -v tcpdump >/dev/null 2>&1; then
    timeout 20 tcpdump -ni any -nn -vv 'port 53' 2>&1
else
    echo "tcpdump not installed; packet capture skipped."
fi

section "16. FINAL STATUS"

echo "Diagnostic completed: $(date)"
echo "Output file: $OUT"

echo
echo "Please upload this diagnostic file."