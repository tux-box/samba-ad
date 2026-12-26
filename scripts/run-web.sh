#!/usr/bin/env bash
# Run the web console (gunicorn). Started by supervisord in the container and
# by the samba-ad systemd service on a direct install.
set -Eeuo pipefail

LOG_TAG="web"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"
load_env

export SAMBA_AD_PROJECT="$PROJECT_DIR"
export SUPERVISOR_CONF="${SUPERVISOR_CONF:-$PROJECT_DIR/supervisord.conf}"

cd "$PROJECT_DIR"
exec "$VENV_DIR/bin/gunicorn" \
    --bind "${WEB_BIND}:${WEB_PORT}" \
    --workers 2 --threads 4 --timeout 180 \
    --access-logfile - --error-logfile - \
    web.app:app
