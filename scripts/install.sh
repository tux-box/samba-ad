#!/usr/bin/env bash
# Direct install on a Debian, Ubuntu or Fedora host (dedicated domain controller).
#
# Steps: create/load .env, install packages, provision the domain, install a
# systemd service that runs supervisord (Samba + web console + backups).
# Uses the same scripts as the container image: install-deps.sh,
# provision.sh, run-samba.sh, run-web.sh, backup-daily.sh.
set -Eeuo pipefail

LOG_TAG="install"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$SCRIPT_DIR/lib.sh"

[[ $EUID -eq 0 ]] || die "Run as root: sudo bash scripts/install.sh"
if ! command -v apt-get >/dev/null 2>&1 && ! command -v dnf >/dev/null 2>&1; then
    die "Direct install supports Debian/Ubuntu (apt-get) and Fedora (dnf) hosts. For other systems use the container image (Docker or Podman)."
fi
if is_container; then
    log "Note: this looks like a container. For Docker, use 'docker compose up -d --build'; for Podman, use 'podman-compose up -d --build'. Continuing with the direct install."
fi

UNIT_NAME="samba-ad.service"
UNIT_PATH="/etc/systemd/system/$UNIT_NAME"
RUNTIME_ENV_DIR="/etc/samba-ad"
RUNTIME_ENV_FILE="$RUNTIME_ENV_DIR/samba-ad.env"
PROJECT_ENV="$PROJECT_DIR/.env"
GENERATED_ADMIN_PASSWORD=""
CREATED_ENV=false
FIREWALL_STATUS=""

# ---------------------------------------------------------------------------
# 1. Configuration file (project .env), runtime copy in /etc/samba-ad
# ---------------------------------------------------------------------------
if [[ ! -f "$PROJECT_ENV" ]]; then
    [[ -f "$PROJECT_DIR/.env.example" ]] || die "Missing $PROJECT_DIR/.env.example"
    install -m 0600 "$PROJECT_DIR/.env.example" "$PROJECT_ENV"
    CREATED_ENV=true
    log "Created $PROJECT_ENV from .env.example."
fi

# Set a random Administrator password when it is empty so a plain install works.
CURRENT_ADMIN_PASSWORD="$(sed -n 's/^ADMIN_PASSWORD=//p' "$PROJECT_ENV" | tail -n1)"
if [[ -z "$CURRENT_ADMIN_PASSWORD" ]]; then
    GENERATED_ADMIN_PASSWORD="$(generate_password)"
    if grep -q '^ADMIN_PASSWORD=' "$PROJECT_ENV"; then
        sed -i "s|^ADMIN_PASSWORD=.*|ADMIN_PASSWORD=$GENERATED_ADMIN_PASSWORD|" "$PROJECT_ENV"
    else
        printf 'ADMIN_PASSWORD=%s\n' "$GENERATED_ADMIN_PASSWORD" >> "$PROJECT_ENV"
    fi
    log "Generated an Administrator password and saved it in $PROJECT_ENV."
fi
export SAMBA_AD_ENV="$PROJECT_ENV"
load_env

: "${DOMAIN:?DOMAIN is required in .env}"
: "${REALM:?REALM is required in .env}"
: "${NETBIOS:?NETBIOS is required in .env}"
[[ "${REALM^^}" == "${DOMAIN^^}" ]] || die "REALM ($REALM) must equal DOMAIN ($DOMAIN) in uppercase."
[[ "$NETBIOS" =~ ^[A-Za-z0-9-]{1,15}$ ]] || die "NETBIOS must be 1-15 letters, digits or hyphens."

install -d -m 0700 "$RUNTIME_ENV_DIR"
install -m 0600 "$PROJECT_ENV" "$RUNTIME_ENV_FILE"
export SAMBA_AD_ENV="$RUNTIME_ENV_FILE"
load_env
log "Configuration copied to $RUNTIME_ENV_FILE (mode 0600)."

# Is our service already running? (re-run / upgrade case)
ALREADY_RUNNING=false
if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then
    systemctl is-active --quiet "$UNIT_NAME" 2>/dev/null && ALREADY_RUNNING=true
elif supervisorctl -c "$PROJECT_DIR/supervisord.conf" status >/dev/null 2>&1; then
    ALREADY_RUNNING=true
fi

# ---------------------------------------------------------------------------
# 2. Packages and Python environment (shared with the Docker image)
# ---------------------------------------------------------------------------
bash "$PROJECT_DIR/scripts/install-deps.sh"

# ---------------------------------------------------------------------------
# 3. Host preparation (dedicated domain controller)
# ---------------------------------------------------------------------------
if [[ "$ALREADY_RUNNING" == false ]]; then
    if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
        # The distribution Samba units would hold the AD ports. This project
        # runs Samba and the web console under its own samba-ad service.
        # Unit names differ: Debian uses smbd/nmbd/samba-ad-dc, Fedora uses
        # smb/nmb/samba/samba-bgqd.
        for unit in smbd nmbd winbind samba-ad-dc smb nmb samba samba-bgqd; do
            if systemctl list-unit-files --no-legend "$unit.service" 2>/dev/null | grep -q .; then
                systemctl disable --now "$unit.service" >/dev/null 2>&1 || true
            fi
        done
        # Samba's internal DNS needs port 53. systemd-resolved also uses port 53
        # and manages /etc/resolv.conf, so stop it on a dedicated DC host.
        if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
            log "Stopping systemd-resolved: Samba AD DNS needs port 53 and /etc/resolv.conf."
            systemctl disable --now systemd-resolved >/dev/null 2>&1 || true
            if systemctl is-active --quiet systemd-resolved 2>/dev/null; then
                # It could not be stopped (dependencies). Keep it running but
                # release port 53.
                mkdir -p /etc/systemd/resolved.conf.d
                printf '[Resolve]\nDNSStubListener=no\n' > /etc/systemd/resolved.conf.d/90-samba-ad.conf
                systemctl restart systemd-resolved >/dev/null 2>&1 || true
                log "systemd-resolved stayed active. Disabled its stub listener on port 53 (DNSStubListener=no)."
            fi
        fi
        # NetworkManager is the default network manager on Fedora Server and
        # rewrites /etc/resolv.conf on network changes. Stop it from doing so.
        if [[ -d /etc/NetworkManager ]]; then
            mkdir -p /etc/NetworkManager/conf.d
            printf '[main]\ndns=none\n' > /etc/NetworkManager/conf.d/90-samba-ad.conf
            log "Configured NetworkManager (dns=none) so it does not rewrite /etc/resolv.conf."
            systemctl reload NetworkManager >/dev/null 2>&1 || systemctl restart NetworkManager >/dev/null 2>&1 || true
        fi
    fi
    # Fail early on port conflicts from other programs.
    for port in 53 88 389 445 636 "$WEB_PORT"; do
        if command -v ss >/dev/null 2>&1 && ss -H -ltn "sport = :$port" 2>/dev/null | grep -q .; then
            die "TCP port $port is already in use. Stop the program that uses it, or set WEB_PORT in .env for the web console, then run again."
        fi
    done
    for port in 53 88 464; do
        if command -v ss >/dev/null 2>&1 && ss -H -lun "sport = :$port" 2>/dev/null | grep -q .; then
            die "UDP port $port is already in use. Stop the program that uses it, then run again."
        fi
    done
fi

# ---------------------------------------------------------------------------
# 4. Provision the domain and apply settings (shared with Docker)
# ---------------------------------------------------------------------------
bash "$PROJECT_DIR/scripts/provision.sh"

# ---------------------------------------------------------------------------
# 5. Service: systemd runs supervisord (samba, web, backup scheduler)
# ---------------------------------------------------------------------------
SUPERVISORD="$(command -v supervisord || true)"
[[ -n "$SUPERVISORD" ]] || die "supervisord was not installed by scripts/install-deps.sh."

if command -v systemctl >/dev/null 2>&1 && [[ -d /run/systemd/system ]]; then
    cat > "$UNIT_PATH" <<EOF
[Unit]
Description=Samba AD DC and web console (samba-ad)
Documentation=file://$PROJECT_DIR/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
Environment=SAMBA_AD_ENV=$RUNTIME_ENV_FILE
Environment=SAMBA_AD_PROJECT=$PROJECT_DIR
ExecStart=$SUPERVISORD -n -c $PROJECT_DIR/supervisord.conf
Restart=on-failure
RestartSec=5
TimeoutStopSec=45

[Install]
WantedBy=multi-user.target
EOF
    chmod 0644 "$UNIT_PATH"
    systemctl daemon-reload
    systemctl enable "$UNIT_NAME" >/dev/null 2>&1 || true
    if systemctl is-active --quiet "$UNIT_NAME"; then
        log "Restarting the samba-ad service..."
        systemctl restart "$UNIT_NAME"
    else
        log "Starting the samba-ad service..."
        systemctl start "$UNIT_NAME"
    fi
else
    if supervisorctl -c "$PROJECT_DIR/supervisord.conf" status >/dev/null 2>&1; then
        log "systemd is not available. Restarting supervisord..."
        supervisorctl -c "$PROJECT_DIR/supervisord.conf" restart all >/dev/null
    else
        log "systemd is not available. Starting supervisord in the background..."
        nohup env SAMBA_AD_ENV="$RUNTIME_ENV_FILE" SAMBA_AD_PROJECT="$PROJECT_DIR" \
            "$SUPERVISORD" -c "$PROJECT_DIR/supervisord.conf" \
            >/var/log/supervisord.log 2>&1 &
        sleep 1
    fi
fi

# ---------------------------------------------------------------------------
# 5b. Open the DC ports in the host firewall (firewalld or ufw)
# ---------------------------------------------------------------------------
set +e
bash "$PROJECT_DIR/scripts/firewall.sh"
FIREWALL_RC=$?
set -e
case "$FIREWALL_RC" in
    0) FIREWALL_STATUS="AD ports opened automatically" ;;
    2) FIREWALL_STATUS="no active firewalld or ufw; open the ports yourself (see HOW-TO-USE.md)" ;;
    *) FIREWALL_STATUS="automatic setup failed; open the ports yourself (see HOW-TO-USE.md)" ;;
esac

# ---------------------------------------------------------------------------
# 6. Wait for the web console and the DC, then print the summary
# ---------------------------------------------------------------------------
READY=false
for _ in $(seq 1 45); do
    if curl -fsS -o /dev/null "http://127.0.0.1:${WEB_PORT}/login" 2>/dev/null &&
        samba-tool domain info 127.0.0.1 >/dev/null 2>&1; then
        READY=true
        break
    fi
    sleep 2
done

HOST_IP="$(detect_ip "$DNS_FORWARDER")"
echo
log "==================== Install summary ===================="
log "Domain:      $DOMAIN (NetBIOS: $NETBIOS, Realm: $REALM)"
log "Controller:  ${DC_HOSTNAME}.${DOMAIN} ($HOST_IP)"
log "Web console: http://${HOST_IP}:${WEB_PORT}/  (also http://127.0.0.1:${WEB_PORT}/)"
log "Admin login: Administrator"
if [[ -n "$GENERATED_ADMIN_PASSWORD" ]]; then
    log "Password:    $GENERATED_ADMIN_PASSWORD  (saved in $PROJECT_ENV)"
else
    log "Password:    the ADMIN_PASSWORD value in $PROJECT_ENV"
fi
if [[ "$READY" == true ]]; then
    log "Status:      running (Samba AD DC and web console are ready)"
else
    log "Status:      starting. Check the logs (see below) if it is not ready in a minute."
fi
if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then
    log "Manage:      systemctl status|restart|stop samba-ad"
fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
    log "Firewall:    $FIREWALL_STATUS"
elif command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    log "Firewall:    $FIREWALL_STATUS"
fi
log "Logs:        /var/log/samba/samba-process.log, /var/log/web.log, /var/log/samba-ad-backup-scheduler.log, /var/log/samba-ad-dns-record.log"
log "Uninstall:   sudo bash $PROJECT_DIR/scripts/uninstall.sh   (keeps domain data)"
log "=========================================================="
if [[ "$CREATED_ENV" == true ]]; then
    log "Next time: edit $PROJECT_ENV before the first install to choose your own domain names and password."
fi
