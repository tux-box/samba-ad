#!/usr/bin/env bash
# Install operating system packages and the Python virtual environment for the
# Samba AD DC and the web console.
# Used by the Dockerfile and by scripts/install.sh (direct install).
# Supports Debian/Ubuntu (apt-get) and Fedora (dnf).
set -Eeuo pipefail

LOG_TAG="deps"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"

[[ $EUID -eq 0 ]] || die "Run as root (for example: sudo bash scripts/install-deps.sh)."

if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    PACKAGES=(
        samba
        samba-ad-provision
        samba-dsdb-modules
        samba-vfs-modules
        smbclient
        winbind
        libnss-winbind
        libpam-winbind
        krb5-user
        bind9-dnsutils
        ldap-utils
        ldb-tools
        python3
        python3-venv
        supervisor
        procps
        iproute2
        tzdata
        ca-certificates
        openssl
        acl
        attr
        curl
        less
    )
    log "Installing Debian/Ubuntu packages (apt-get)..."
    apt-get update -qq
    apt-get install -y --no-install-recommends "${PACKAGES[@]}"
    rm -rf /var/lib/apt/lists/*
elif command -v dnf >/dev/null 2>&1; then
    # Fedora: the AD DC lives in samba-dc; the package set is split differently
    # from Debian (no samba-vfs-modules package; acl_xattr is in samba-dc-libs).
    PACKAGES=(
        samba-dc
        samba-dc-libs
        samba-dc-provision
        samba-common
        samba-common-tools
        samba-client
        samba-winbind
        samba-winbind-clients
        samba-winbind-modules
        samba-tools
        samba-ldb-ldap-modules
        ldb-tools
        krb5-workstation
        bind-utils
        openldap-clients
        python3
        python3-pip
        supervisor
        procps-ng
        iproute
        hostname
        tzdata
        ca-certificates
        openssl
        acl
        attr
        curl
        less
    )
    log "Installing Fedora packages (dnf)..."
    dnf -y --setopt=install_weak_deps=False install "${PACKAGES[@]}"
    dnf clean all >/dev/null 2>&1 || true
    rm -rf /var/cache/dnf /var/cache/libdnf5
else
    die "This project supports Debian/Ubuntu (apt-get) and Fedora (dnf) hosts, plus the container image built from Dockerfile."
fi

log "Preparing the Python environment ($VENV_DIR)..."
if [[ ! -x "$VENV_DIR/bin/python" ]]; then
    python3 -m venv "$VENV_DIR"
fi
"$VENV_DIR/bin/pip" install --quiet --no-cache-dir -r "$PROJECT_DIR/requirements.txt"

log "Dependencies are ready."
