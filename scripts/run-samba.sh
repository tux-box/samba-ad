#!/usr/bin/env bash
# Run the Samba AD DC in the foreground. Started by supervisord in the
# container and by the samba-ad systemd service on a direct install.
set -Eeuo pipefail

LOG_TAG="samba"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

mkdir -p /var/log/samba/cores /run/samba

exec /usr/sbin/samba --foreground --no-process-group
