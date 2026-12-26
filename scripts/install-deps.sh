#!/usr/bin/env bash
# Install operating system packages and the Python virtual environment for the
# Samba AD DC and the web console.
# Used by the Dockerfile and by scripts/install.sh (direct install).
set -Eeuo pipefail

LOG_TAG="deps"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"

[[ $EUID -eq 0 ]] || die "Run as root (for example: sudo bash scripts/install-deps.sh)."
command -v apt-get >/dev/null 2>&1 ||
    die "This project supports Debian and Ubuntu hosts (apt-get), plus the Docker image built from Dockerfile."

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

log "Installing operating system packages..."
apt-get update -qq
apt-get install -y --no-install-recommends "${PACKAGES[@]}"
rm -rf /var/lib/apt/lists/*

log "Preparing the Python environment ($VENV_DIR)..."
if [[ ! -x "$VENV_DIR/bin/python" ]]; then
    python3 -m venv "$VENV_DIR"
fi
"$VENV_DIR/bin/pip" install --quiet --no-cache-dir -r "$PROJECT_DIR/requirements.txt"

log "Dependencies are ready."
