#!/usr/bin/env bash
# Docker entrypoint: prepare the host and provision the domain with the same
# script a direct install uses, then start supervisord (Samba + web + backups).
set -Eeuo pipefail

LOG_TAG="entrypoint"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

"$PROJECT_DIR/scripts/provision.sh"

log "Starting services (supervisord)..."
exec /usr/bin/supervisord -c "$PROJECT_DIR/supervisord.conf" -n
