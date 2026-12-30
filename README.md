# Samba AD DC with Web Console (Docker, Podman or direct install)

A complete Active Directory domain controller built on Samba 4, with a web
console to manage the whole domain. The domain is provisioned automatically on
first start. The project runs in three ways from the same code and the same
scripts:

1. **Docker container** (Debian 12 image): `docker compose up -d --build`
2. **Podman container on Fedora** (Fedora image): set `BASE_IMAGE=fedora:44` in
   `.env`, then `sudo podman-compose up -d --build`
3. **Direct install** on a Debian, Ubuntu or Fedora host:
   `sudo bash scripts/install.sh`

There are two install paths that share the scripts:

- **Container path** (Docker and Podman): `Dockerfile` installs packages, then
  `scripts/docker-entrypoint.sh` runs `scripts/provision.sh` and starts
  `supervisord` as PID 1. It changes only the container, never the host IPv6
  or host resolver.
- **Direct-install path**: `scripts/install.sh` installs packages first, then
  runs `scripts/prepare-host.sh` (host IPv6 and resolver changes), then
  `scripts/provision.sh`, and runs the same `supervisord` under a systemd
  service named `samba-ad`.

Both paths use the same packages, provisioning script, services (Samba AD DC,
web console, backup scheduler) and data paths.

- Domain controller: Samba 4 (4.17 on Debian 12, 4.24 on Fedora 44), AD domain services, Kerberos KDC, LDAP, SMB, DNS (internal DNS backend)
- Web console: Flask + gunicorn backend, single-page UI, domain-admin sign-in
- Data: domain database, `smb.conf`, sysvol, shares, backups in fixed system paths
- Backups: automatic online domain backups (default: every 24 hours, last 7 kept)

See [HOW-TO-USE.md](HOW-TO-USE.md) for the step-by-step guide and the web
console reference.

Where to start:

- [Option A: Docker container](#option-a-docker-container)
- [Option B: Podman container on Fedora](#option-b-podman-container-on-fedora)
- [Option C: Direct install (Debian, Ubuntu or Fedora host)](#option-c-direct-install-debian-ubuntu-or-fedora-host)
- [Ports](#ports)
- [Networking and DNS](#networking-and-dns)
- [Firewall configuration](#firewall-configuration)
- [Host DNS resolver configuration](#host-dns-resolver-configuration)

## What the web console manages

| Area | Capabilities |
| --- | --- |
| Dashboard | Domain summary, functional levels, FSMO roles, service status, backup status |
| Users | Create, edit profile, reset password, require password change, enable/disable, unlock, move between OUs, add/remove groups, delete |
| Groups | Create (Global / Domain Local / Universal, security or distribution), edit, add/remove members (users, groups, computers), delete |
| Computers | Prestage computer accounts, edit, enable/disable, move, delete |
| Organizational units | Browse tree, create, rename/move, edit description, delete empty OUs |
| DNS | List zones, create/delete custom AD-integrated zones, add/delete A, AAAA, CNAME, MX, TXT, SRV, PTR, NS records, change DNS forwarders |
| Group Policy | List GPOs and their links, create, link (with enforced/disabled options), unlink, delete |
| File shares | Create, edit and delete SMB shares in `smb.conf` (path, read-only, browseable, allowed users, write list, guest access) and reload Samba without restart |
| Domain settings | Domain information, password policy (length, history, complexity, ages, lockout), reversible encryption |
| System | Service status and restart, process logs, online backups (create, list, delete) |

## First verification run

Verified on the supplied Docker host (Docker Desktop on Windows, Linux
containers) and on this project's images:

- Docker (Debian 12, Samba 4.17): `docker compose up -d --build` provisions the domain and reports **healthy**. Supervisord runs `samba`, `web` and `backup`; the scheduler creates a backup at start.
- Fedora container (Fedora 44, Samba 4.24.10, Python 3.14): built with `--build-arg BASE_IMAGE=fedora:44`; provisioned the domain, reported **healthy**, passed the same API smoke test (93 passed, 0 failed), resolved A, SRV and external names, created a backup, and accepted `kinit` and domain SMB logins.
- Podman path: built the Fedora image with `podman-compose up -d --build` (Podman 5.8.11, podman-compose 1.6.0, rootful, inside a privileged Fedora 44 test container); assigned the fixed address `172.30.0.2`, reported healthy, generated and accepted the Administrator password, created a backup.
- API smoke test covering every console area: **all checks passed, 0 failed** (create/update/delete flows, error cases, auth, nested DNS names such as SRV records).
- Web UI loaded in a browser: sign-in, dashboard, all ten pages and a user detail dialog render without console errors.
- Client container on the domain network: DNS SRV/A lookups and forwarding, `kinit`, SMB share listing with domain credentials, **domain join succeeded**, `net ads testjoin` reports `Join is OK`.
- Online backup created and restored with `samba-tool domain backup restore` into a separate target directory.
- Direct install script tested in a disposable Debian 12 container and a disposable Fedora 44 container without systemd: packages installed with `apt-get` / `dnf`, domain provisioned, random Administrator password generated and stored, web console login worked, Samba/web/backup ran under supervisord, backup created, re-run of the script was idempotent, `scripts/uninstall.sh` (keep data) and `--purge` worked.
- Docker first start with an empty `ADMIN_PASSWORD`: random password generated, printed in the container log, saved in the container, and accepted by the web console login.

Not verified: the systemd unit written by `scripts/install.sh` on a real
systemd host (Debian or Fedora; the test environment had no systemd), a
Fedora host with SELinux enforcing, Podman on a native Fedora host (it was
tested in a privileged Fedora 44 container with rootful Podman), Fedora
releases other than 44, in-place restore into live data, Windows client domain
join, and GPO policy content editing (not part of this console).

## Architecture

```
Browser ──HTTP :8080──► web console (Flask + gunicorn)
                              │  LDAP over ldapi (service account svc-web)
                              │  samba-tool for DNS, GPO, backup and directory helpers
                              ▼
                        Samba AD DC process (samba --foreground)
                        ├─ LDAP 389/636, Kerberos 88/464, SMB 445, RPC 135,
                        │  Global Catalog 3268/3269
                        ├─ Internal DNS (UDP/TCP 53)
                        └─ Data: /var/lib/samba, /etc/samba, /var/log/samba,
                                 /srv/samba/shares, /var/backups/samba-ad,
                                 /var/lib/samba-web
```

`scripts/provision.sh` also runs the backup scheduler through supervisord:

```
supervisord (container PID 1, or systemd service samba-ad on a direct install)
├─ samba   (scripts/run-samba.sh)   Samba AD DC in the foreground
├─ web     (scripts/run-web.sh)     gunicorn web console
└─ backup  (scripts/backup-daily.sh) online backup loop
```

## Scripts (shared by Docker and the direct install)

| Script | Purpose |
| --- | --- |
| `scripts/lib.sh` | Shared helpers: project paths, `.env` loading, logging, IP and primary network interface detection, password generation |
| `scripts/install-deps.sh` | Installs Samba AD DC, tools and the Python virtual environment (`/opt/venv`). Uses `apt-get` on Debian/Ubuntu and `dnf` on Fedora. Used by `Dockerfile` and `scripts/install.sh` (before any DNS change) |
| `scripts/prepare-host.sh` | Direct install only: stops distribution Samba units, disables IPv6 by default (`DISABLE_IPV6`), stops `systemd-resolved` or frees port 53, stops NetworkManager rewriting `/etc/resolv.conf`, and checks free ports. Not used by the container path |
| `scripts/provision.sh` | Detects the IP and primary network interface (not hardcoded `eth0`); prepares host name, `/etc/hosts` and DNS resolver; provisions the domain on first run; patches `smb.conf`; installs `krb5.conf`; creates the `svc-web` service account and web secret. Used by `scripts/docker-entrypoint.sh` and `scripts/install.sh` |
| `scripts/ensure-dns.sh` | One-shot startup check (supervisord program `dnsrecord`): waits for Samba AD DNS, then adds or updates the host A record, creates the matching reverse lookup zone, and adds or corrects the PTR record for the host IP |
| `scripts/firewall.sh` | Direct install only: opens the DC ports in firewalld or ufw |
| `scripts/run-samba.sh` | Runs Samba in the foreground. Started by supervisord |
| `scripts/run-web.sh` | Runs gunicorn for the web console. Started by supervisord |
| `scripts/backup-daily.sh` | Scheduled online backup loop. Started by supervisord; retries the first backup during startup; stops cleanly when `BACKUP_ENABLED` is not `true` |
| `scripts/patch-smb-conf.py` | Updates keys in the `[global]` section of `smb.conf` |
| `scripts/docker-entrypoint.sh` | Container path only (Docker and Podman): runs `provision.sh`, then `supervisord` |
| `scripts/install.sh` | Direct-install path on a Debian/Ubuntu/Fedora host: configuration, dependencies, `prepare-host.sh`, provisioning, systemd service `samba-ad`, firewall, start and summary |
| `scripts/uninstall.sh` | Removes the direct install (systemd service and supervisord). `--purge` also deletes domain data |

## Option A: Docker container

This option builds the Debian 12 container and runs it with Docker. For the
Fedora container with Podman, see
[Option B](#option-b-podman-container-on-fedora).

### Requirements

- Docker Engine or Docker Desktop with the Compose plugin
- The container runs with `cap_add: SYS_ADMIN`. Samba stores NT ACLs for sysvol
  in the `security.*` extended-attribute namespace, which requires this
  capability. Provisioning fails without it.
- About 1 GB RAM available to Docker and about 1 GB disk for the image and data
- Free host ports (defaults): `8080` web console (TCP), `1389` LDAP (TCP),
  `1636` LDAPS (TCP), `1445` SMB (TCP), `15353` DNS (TCP and UDP), `1088`
  Kerberos (TCP and UDP). These non-default host ports avoid collisions with
  services already using 53/445 on Docker Desktop for Windows. Change them in
  `.env` if they are in use. See [Ports](#ports) for the full port table.

### Start

```sh
# 1. Optional: create your own configuration. Without .env the defaults apply.
cp .env.example .env

# 2. Edit .env: set DOMAIN, REALM, NETBIOS and, if you want, ADMIN_PASSWORD.
#    REALM must be DOMAIN in uppercase.

# 3. Build and start
docker compose up -d --build

# 4. Check health
docker compose ps
docker compose logs -f samba-ad
```

Open `http://localhost:8080` and sign in as `Administrator`.

- If `ADMIN_PASSWORD` is set in `.env`, use that value.
- If `ADMIN_PASSWORD` is empty, the first start generates a random password
  and prints it in the log:

  ```sh
  docker compose logs samba-ad | grep -i "Administrator password"
  ```

  It is also saved in the container at `/var/lib/samba-web/initial-admin-password.txt`.

The first start takes roughly 30-60 seconds: Samba provisions the domain,
creates the service account, then starts the services. The container
healthcheck turns healthy when the web port answers and `samba-tool domain
info` works.

### Use the container

```sh
docker compose ps                                  # state and health
docker compose logs -f samba-ad                    # provision, service and error logs
docker compose logs samba-ad | grep -i "Administrator password"
docker exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
docker exec -it samba-ad bash                     # shell inside the container
docker compose restart samba-ad                    # restart all services (data kept)
docker compose stop                                # stop, keep data
docker compose up -d                               # start again
docker compose down                                # remove container, keep volumes
docker compose down -v                             # remove container and delete all domain data
docker compose up -d --build                       # rebuild after a project update
```

- Web console: `http://localhost:8080`. Data: Docker volumes (see
  [Data locations](#data-locations)).
- Host ports to use on this machine: `localhost:8080` (web console),
  `localhost:1389` (LDAP), `localhost:1636` (LDAPS), `localhost:1445` (SMB),
  `localhost:15353` (DNS) and `localhost:1088` (Kerberos). Change them in
  `.env`. See [Ports](#ports).
- The container runs Samba AD DC, the web console and the backup scheduler.
  Use the console or `docker exec -it samba-ad bash` for `samba-tool` commands.
- Other containers on the Docker network `samba-ad-net` can join the domain.
  Start them with `--dns 172.30.0.2` (see [Networking and DNS](#networking-and-dns)).
- To let other machines or your LAN join the domain, the container needs a
  routable address (macvlan or host networking). Port mapping alone is not
  enough. See [Networking and DNS](#networking-and-dns) and
  [Firewall configuration](#firewall-configuration).

## Option B: Podman container on Fedora

Use this option to run the Fedora container with Podman on Fedora. It uses the
same `Dockerfile`, `docker-compose.yml` and scripts as the Docker option. Only
the base image changes: `scripts/install-deps.sh` installs Fedora packages with
`dnf` (`samba-dc` 4.24 on Fedora 44) and the web console uses Fedora's Python.

### Requirements

- Fedora Server (or Fedora Workstation) with Podman and `podman-compose`:

  ```sh
  sudo dnf install podman podman-compose
  ```

  Tested with Fedora 44, rootful Podman 5.8 and podman-compose 1.6.
- Run Podman as root (`sudo podman ...`, `sudo podman-compose ...`). Rootless
  Podman is not supported: Samba needs `CAP_SYS_ADMIN` to write `security.*`
  extended attributes for sysvol NT ACLs, and the AD data paths are system
  paths.
- About 1 GB RAM available and about 1 GB disk for the image and data.
- Free host ports (defaults): `8080` web console (TCP), `1389` LDAP (TCP),
  `1636` LDAPS (TCP), `1445` SMB (TCP), `15353` DNS (TCP and UDP), `1088`
  Kerberos (TCP and UDP). Change them in `.env` if they are in use. See
  [Ports](#ports) for the full port table.

### Start

```sh
# 1. Create your configuration
cp .env.example .env

# 2. Edit .env: set BASE_IMAGE=fedora:44 (a supported Fedora release),
#    DOMAIN, REALM, NETBIOS and, if you want, ADMIN_PASSWORD.

# 3. Build the Fedora image and start
sudo podman-compose up -d --build

# 4. Check state and logs
sudo podman ps
sudo podman logs -f samba-ad
```

`podman-compose` reads `BASE_IMAGE` from `.env` and passes it to the image build
(`ARG BASE_IMAGE` in `Dockerfile`). The default `debian:12-slim` is used when
`BASE_IMAGE` is not set. If `podman-compose` does not find the file in the
project folder, add `-f docker-compose.yml`.

Open `http://localhost:8080` and sign in as `Administrator`.

- If `ADMIN_PASSWORD` is set in `.env`, use that value.
- If it is empty, the first start generates a random password:

  ```sh
  sudo podman logs samba-ad | grep -i "Administrator password"
  ```

  It is also saved at `/var/lib/samba-web/initial-admin-password.txt` in the
  container (Podman volume `samba-ad_web-data`).

`sudo podman ps` shows `Up ... (healthy)` after about 60-120 seconds (the
healthcheck has a 90 second start period).

### Use the container

```sh
sudo podman ps                                    # state and health
sudo podman logs -f samba-ad                      # logs
sudo podman logs samba-ad | grep -i "Administrator password"
sudo podman exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
sudo podman exec -it samba-ad bash                # shell inside the container
sudo podman-compose restart samba-ad              # restart all services (data kept)
sudo podman-compose stop                          # stop, keep data
sudo podman-compose up -d                         # start again
sudo podman-compose down                          # remove container, keep volumes
sudo podman-compose down -v                       # remove container and delete all domain data
sudo podman-compose up -d --build                 # rebuild after a project update
```

- Web console: `http://localhost:8080`. Data: Podman named volumes (see
  [Data locations](#data-locations)). List them with `sudo podman volume ls`.
- Host ports to use on this machine: `localhost:8080` (web console),
  `localhost:1389` (LDAP), `localhost:1636` (LDAPS), `localhost:1445` (SMB),
  `localhost:15353` (DNS) and `localhost:1088` (Kerberos). Change them in
  `.env`. See [Ports](#ports).
- Podman publishes the ports with its own firewall rules (netavark), not with
  firewalld. This is the same behavior as Docker; see
  [Firewall configuration](#firewall-configuration).
- Other containers on the Podman network `samba-ad-net` can join the domain
  when they use `--dns 172.30.0.2` (see
  [Networking and DNS](#networking-and-dns)).
- For clients on other machines, use macvlan or host networking, and open the
  firewall ports. See [Networking and DNS](#networking-and-dns).

## Option C: Direct install (Debian, Ubuntu or Fedora host)

Use a dedicated Debian 12, Ubuntu 22.04+ or Fedora Server host or virtual
machine with root access. Do not use a workstation where other services need
the same ports. The direct install was tested with Debian 12 (Samba 4.17) and
Fedora 44 (Samba 4.24).

### What the installer does

`sudo bash scripts/install.sh` performs these steps:

1. Creates `.env` from `.env.example` if it does not exist and generates a
   random `ADMIN_PASSWORD` if it is empty. Copies the configuration to
   `/etc/samba-ad/samba-ad.env` (mode 600, root only).
2. Runs `scripts/install-deps.sh`: installs Samba, tools and the Python virtual
   environment from the distribution packages (`apt-get` on Debian/Ubuntu,
   `dnf` on Fedora). Packages are installed **before** any DNS or resolver
   change, so package downloads use the normal host resolver.
3. Runs `scripts/prepare-host.sh` (direct install only):
   - Stops and disables the distribution Samba units (`smbd`, `nmbd`, `winbind`,
     `samba-ad-dc` on Debian/Ubuntu; `smb`, `nmb`, `samba`, `samba-bgqd` on
     Fedora), because the project runs its own Samba.
   - Disables IPv6 by default (`DISABLE_IPV6=true` in `.env`) with
     `/etc/sysctl.d/90-samba-ad.conf`. The setting persists across reboots. Set
     `DISABLE_IPV6=false` in `.env` to keep IPv6.
   - Stops and disables `systemd-resolved` so Samba AD DNS can use port 53 and
     `/etc/resolv.conf`. If `systemd-resolved` cannot be stopped, its stub
     listener on port 53 is disabled (`DNSStubListener=no` in
     `/etc/systemd/resolved.conf.d/90-samba-ad.conf`).
   - On hosts with NetworkManager (Fedora Server), writes
     `/etc/NetworkManager/conf.d/90-samba-ad.conf` (`dns=none`) so
     NetworkManager does not rewrite `/etc/resolv.conf`.
   - Checks that TCP ports 53, 88, 389, 445, 636 and `WEB_PORT` (8080) are free,
     and that UDP ports 53, 88 and 464 are free. The error names the program
     that holds the port. The DC also uses TCP 135, 137-139, 464, 3268, 3269
     and UDP 389, 137-138; keep these free too (see [Ports](#ports)). The port
     check is skipped when the `samba-ad` service is already running.
4. Runs `scripts/provision.sh`. It detects the host IP and the primary network
   interface (`detect_ip` and `detect_iface`; the name can be `ens18`, `enp1s0`
   or another name, not only `eth0`) and sets `interfaces = lo <interface>` in
   `smb.conf`. On first run this:
   - sets the host name to `DC_HOSTNAME` and adds `<IP> <DC_HOSTNAME>.<DOMAIN> <DC_HOSTNAME>` to `/etc/hosts` (backup: `/etc/hosts.samba-ad.bak`),
   - writes `/etc/resolv.conf` with `nameserver 127.0.0.1` (backup: `/etc/resolv.conf.samba-ad.bak`),
   - provisions the domain and applies the `smb.conf` settings,
   - installs the generated `/etc/krb5.conf`,
   - creates the `svc-web` service account and the web session secret.
5. Writes the systemd unit `/etc/systemd/system/samba-ad.service`. It runs
   `supervisord -n -c <project>/supervisord.conf` with
   `SAMBA_AD_ENV=/etc/samba-ad/samba-ad.env`. The unit is enabled and started
   (or restarted on a re-run). Supervisord starts Samba, the web console, the
   backup scheduler and the one-shot `scripts/ensure-dns.sh` check, which waits
   for Samba AD DNS and adds or updates the host A and PTR records. Without
   systemd the script starts `supervisord` in the background and continues.
6. Runs `scripts/firewall.sh` to open the DC ports in the host firewall when
   firewalld (Fedora Server) or ufw (Debian/Ubuntu) is active. The script
   reads `WEB_PORT` from `.env` for the web console port; the AD ports are
   fixed by Samba (see [Ports](#ports)).
7. Waits for the web console and the DC, then prints the URL, the
   Administrator password and the log paths.

### Commands

```sh
# First install, or apply changed settings (safe to run again)
sudo bash scripts/install.sh

# Service management (systemd)
systemctl status samba-ad
systemctl restart samba-ad
journalctl -u samba-ad -n 50

# Logs
tail -f /var/log/web.log /var/log/samba/samba-process.log /var/log/samba-ad-backup-scheduler.log /var/log/samba-ad-dns-record.log

# Supervisord view (Samba, web console, backup scheduler)
supervisorctl -c "$PWD/supervisord.conf" status

# Uninstall (keeps domain data)
sudo bash scripts/uninstall.sh

# Uninstall and delete all domain data
sudo bash scripts/uninstall.sh --purge
```

After the install, open `http://<host-ip>:8080/` (or `http://127.0.0.1:8080/`)
and sign in as `Administrator`. Use the password printed by the installer; it
is stored in `.env` (and `/etc/samba-ad/samba-ad.env`). To choose your own
domain names or password, edit `.env` **before** the first install; the values
are used only for the first provisioning.

Re-running `scripts/install.sh` re-applies `smb.conf` settings, refreshes
`/etc/samba-ad/samba-ad.env` from `.env`, and restarts the service. It does not
provision a new domain when the existing one is complete. `ADMIN_PASSWORD`
changes after provisioning do not change the Administrator password; change
passwords in the web console.

### Use the direct install

```sh
systemctl status samba-ad                         # service state
systemctl restart samba-ad                        # restart Samba, web, backup
journalctl -u samba-ad -n 100                     # service log (supervisord)
supervisorctl -c "$PWD/supervisord.conf" status   # Samba, web, backup programs
supervisorctl -c "$PWD/supervisord.conf" restart samba
samba-tool domain info 127.0.0.1                  # domain summary (host shell)
samba-tool user list                              # directory commands work directly
sudo bash scripts/install.sh                      # re-apply .env settings and restart
sudo bash scripts/uninstall.sh                    # remove the service, keep data
sudo bash scripts/uninstall.sh --purge            # remove the service and all domain data
```

- Web console: `http://<host-ip>:8080/` (or `http://127.0.0.1:8080/` on the host).
- Ports to use on the host and for clients: 53 (DNS, TCP and UDP), 88
  (Kerberos, TCP and UDP), 135 (RPC), 137-138 (NetBIOS, UDP), 139 (NetBIOS,
  TCP), 389 (LDAP, TCP and UDP), 445 (SMB), 464 (Kerberos password change, TCP
  and UDP), 636 (LDAPS), 3268 and 3269 (Global Catalog) and 8080 (web
  console). The host has no port mapping. See [Ports](#ports).
- Logs: `/var/log/samba/samba-process.log`, `/var/log/web.log`,
  `/var/log/samba-ad-backup-scheduler.log`, `/var/log/samba-ad-dns-record.log`.
- A direct install uses the host's real IP address in AD DNS. Clients on your
  network can use the host as their DNS server and join the domain directly.
  Allow the AD ports in the host firewall: see
  [Firewall configuration](#firewall-configuration).
- The host itself must use Samba's DNS. The installer sets this up: see
  [Host DNS resolver configuration](#host-dns-resolver-configuration).

Note on the host: this installs and runs services on the machine and changes
the host name, `/etc/resolv.conf` and `/etc/hosts`. Backups of the changed
files are kept as `*.samba-ad.bak`. Use a dedicated host or VM.

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `BASE_IMAGE` | `debian:12-slim` | Container only: base image for `Dockerfile`. Set a Fedora release, for example `fedora:44`, for the Fedora container with Podman |
| `DOMAIN` | `example.internal` | DNS domain name |
| `REALM` | `EXAMPLE.INTERNAL` | Kerberos realm; must equal `DOMAIN` in uppercase |
| `NETBIOS` | `EXAMPLE` | NetBIOS (workgroup) domain name, 1-15 characters |
| `DC_HOSTNAME` | `dc1` | Short host name; FQDN becomes `<DC_HOSTNAME>.<DOMAIN>` |
| `ADMIN_PASSWORD` | (empty) | Administrator password, used only when the domain is first provisioned. Leave empty to generate a random one |
| `DC_IP` | `172.30.0.2` | Docker and Podman only: fixed container address on the private `samba-ad-net` network. Keep it stable after provisioning |
| `DNS_FORWARDER` | `1.1.1.1` | Upstream DNS server(s) for names outside the domain |
| `WEB_BIND` | `0.0.0.0` | Listen address of the web console (direct install). Docker uses `0.0.0.0` inside the container |
| `WEB_PORT` | `8080` | Web console port. Docker: published host port; direct install: listen port |
| `DISABLE_IPV6` | `true` | Direct install only: disables IPv6 through `/etc/sysctl.d/90-samba-ad.conf`. Set `false` to keep IPv6 |
| `LDAP_PORT` / `LDAPS_PORT` | `1389` / `1636` | Docker and Podman only: host ports for LDAP / LDAPS |
| `SMB_PORT` | `1445` | Docker and Podman only: host port for SMB (445 is usually taken on Windows) |
| `DNS_PORT` | `15353` | Docker and Podman only: host port for DNS (UDP and TCP) |
| `KERBEROS_PORT` | `1088` | Docker and Podman only: host port for Kerberos (UDP and TCP) |
| `TZ` | `UTC` | Time zone for the services |
| `BACKUP_ENABLED` | `true` | Run the scheduled online backup loop |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic backups |
| `BACKUP_KEEP` | `7` | Number of backups to keep |

- **Docker and Podman** read `.env` for Compose variable substitution and pass
  the values into the container as environment variables. The file is not
  copied into the image. For the Fedora container with Podman, set
  `BASE_IMAGE=fedora:44`.
- **Direct install** uses `.env` in the project directory as the source and
  copies it to `/etc/samba-ad/samba-ad.env` on every install run. The systemd
  service and all scripts load that file.

`ADMIN_PASSWORD`, `REALM` and the domain names are used at first provisioning
only. Changing them later does not change the existing domain. Use the web
console to manage accounts after that. Keep `DC_IP` unchanged for Docker: the
domain controller IP address is fixed in the container network definition
(`docker-compose.yml`).

## Data locations

The scripts use the same fixed paths in both modes:

| Path | Content |
| --- | --- |
| `/var/lib/samba` | AD database (`sam.ldb`, `private/`), sysvol, DNS, idmap |
| `/etc/samba` | `smb.conf` and TLS files |
| `/var/log/samba` | Samba logs |
| `/srv/samba/shares` | Default directory for file shares created in the console |
| `/var/backups/samba-ad` | Online domain backups (`online-<timestamp>/`) |
| `/var/lib/samba-web` | Web session secret, service account credentials, generated initial password (`600`, root only) |
| `/etc/samba-ad/samba-ad.env` | Direct install runtime configuration (`600`, root only) |

In Docker and Podman these paths are named volumes:

| Volume | Mount |
| --- | --- |
| `samba-data` | `/var/lib/samba` |
| `samba-etc` | `/etc/samba` |
| `samba-logs` | `/var/log/samba` |
| `samba-shares` | `/srv/samba/shares` |
| `samba-backups` | `/var/backups/samba-ad` |
| `web-data` | `/var/lib/samba-web` |

Podman adds the project name as a prefix, for example `samba-ad_samba-data`
(list them with `sudo podman volume ls`). `docker compose down` and
`sudo podman-compose down` keep the volumes. `docker compose down -v` and
`sudo podman-compose down -v` delete the domain and all data. On a host,
`scripts/uninstall.sh --purge` deletes the same data paths (except `/etc/samba`,
which is left in place).

## First start, service account and provisioning

1. `scripts/provision.sh` sets the host name and `/etc/hosts`, points
   `/etc/resolv.conf` at Samba's internal DNS, and runs
   `samba-tool domain provision` with the internal DNS backend and RFC 2307
   idmap.
2. On success it writes `/var/lib/samba/private/.provision-complete`. If a
   previous attempt was interrupted (marker missing), the next start resets the
   partial Samba data and provisions again.
3. Every start applies the site settings to `smb.conf` (`interfaces = lo
   <primary-interface>`, detected automatically; `bind interfaces only = no`,
   `dns forwarder`, `ldap server require strong auth = no`, RFC 2307 idmap,
   logging) and installs the generated `krb5.conf`.
4. A service account `svc-web` is created and added to `Domain Admins`. Its
   random password and DN are stored in `/var/lib/samba-web/svc-web.json`
   (`chmod 600`). It is used by the console for LDAP operations,
   `samba-tool dns`, `samba-tool gpo` and backups. Its password is never shown
   in the UI and cannot be changed there.
5. `supervisord` starts `samba`, `web`, the `backup` scheduler and the
   one-shot `dnsrecord` check (`scripts/ensure-dns.sh`).

The web console authenticates users against AD with an LDAP bind and allows
only members of `Domain Admins` or `Enterprise Admins` (including nested
membership).

## Networking and DNS

The domain controller publishes its IP address in AD DNS (A records and SRV
records). Clients that join or use the domain must reach that address on the AD
ports and must use it as their DNS server.

### Direct install

The DC uses the host's IP address (`detect_ip` uses the source address of the
default route) and Samba is configured with `interfaces = lo
<primary-interface>` (`detect_iface`; the interface name is detected, not
hardcoded to `eth0`). Point client DNS at this host and open the AD ports in
the host firewall. Domain join, Kerberos, LDAP, SMB and DNS then work like any
other domain controller. DNS records publish the host IP automatically. When
the service starts, `scripts/ensure-dns.sh` runs from supervisord: it uses
`DC_HOSTNAME` and `DOMAIN` from `.env` and the host IP, waits up to 180 seconds
for Samba's directory and DNS services, finds the AD zone for `DOMAIN`, and
adds or updates `<DC_HOSTNAME>` A `<host-ip>`. It removes stale A records for
the same name. It also creates the reverse lookup zone for the host IP
(for example `1.181.10.in-addr.arpa` for `10.181.1.219/24`) and adds or
corrects the PTR record `<host-ip>` PTR `<DC_HOSTNAME>.<DOMAIN>`. A wrong PTR
for the host IP (for example a `localdomain` name from DHCP) is replaced. A
failed check is retried by supervisord. The result is in
`/var/log/samba-ad-dns-record.log`.

See [Firewall configuration](#firewall-configuration) and
[Host DNS resolver configuration](#host-dns-resolver-configuration).

### Container (Docker and Podman)

The controller registers its container IP (`DC_IP`, default `172.30.0.2`).

- **Inside the container network (`samba-ad-net`)**: this works out of the box.
  Run client containers on `samba-ad-net` with `--dns 172.30.0.2`. Domain join,
  Kerberos, LDAP, SMB and DNS were verified this way.
- **Podman DNS**: Podman's DNS for container names (aardvark-dns) runs on the
  network gateway, outside the DC container, and does not conflict with
  Samba's DNS on port 53 inside the container. The DC container replaces its
  own `/etc/resolv.conf` with Samba; give client containers `--dns 172.30.0.2`.
- **From the host through published ports**: the web console
  (`localhost:8080`), LDAP (`localhost:1389`), LDAPS (`localhost:1636`), SMB
  (`localhost:1445`), DNS (`localhost:15353`) and Kerberos (`localhost:1088`)
  are reachable for testing. A full domain join from
  outside is not possible through port mapping, because SRV records point to
  `dc1.example.internal` -> `172.30.0.2`, which is private to the container host.
  DNS tests from the host: `dig @127.0.0.1 -p 15353 dc1.example.internal` or
  `nslookup -port=15353 dc1.example.internal 127.0.0.1`.
- **For domain-joining clients**: run the stack on a Linux Docker or Podman
  host and give the container an address that clients can reach:
  - a `macvlan` network with an address from your LAN, or
  - host networking (then the container uses the host's IP and the DC ports in
    [Ports](#ports)), or
  - a routed bridge subnet that your clients can reach.

  Set `DC_IP` (or the compose network) to that address before the first start,
  and point clients' DNS at the DC address.

Macvlan example (replace `eth0` and the addresses with your LAN values). Put
this under the `adnet:` entry in `docker-compose.yml`, set `DC_IP` to an address
in the range (here `192.168.1.230`), and set `name: samba-ad-net` as before:

```yaml
  adnet:
    name: samba-ad-net
    driver: macvlan
    driver_opts:
      parent: eth0
    ipam:
      config:
        - subnet: 192.168.1.0/24
          gateway: 192.168.1.1
          ip_range: 192.168.1.224/28
```

With macvlan, clients use `192.168.1.230` as their DNS server and the container
is a normal host on the LAN. The `ports:` entries are not needed for this mode.
Many Linux hosts cannot reach a macvlan container from the host itself; use
another machine to test. Macvlan is not available on Docker Desktop. The same
network settings work with Podman (run the commands with `sudo podman`).

Host networking is simpler when the Docker or Podman host can give up the DC
ports in [Ports](#ports): set `network_mode: host`, remove `ports:`, `networks:` and
`DC_IP`, and use the host IP as the DC address. The host then needs the DNS
resolver setup below.

On Docker Desktop for Windows/macOS, use the console and single-container
clients on `samba-ad-net` for testing. For real Windows workstations joining the
domain, use the direct install on a Linux host or move the stack to a Linux
Docker host with one of the network options above.

## Ports

These are the ports that the domain controller listens on, and the host ports
that Docker and Podman publish by default.

| Service | DC port (direct install, and inside the container) | Protocol | Published host port (Docker and Podman) | `.env` variable |
| --- | --- | --- | --- | --- |
| Web console (HTTP) | 8080 (direct install: `WEB_PORT`) | TCP | 8080 | `WEB_PORT` |
| DNS | 53 | TCP + UDP | 15353 | `DNS_PORT` |
| Kerberos KDC | 88 | TCP + UDP | 1088 | `KERBEROS_PORT` |
| Kerberos password change (kpasswd) | 464 | TCP + UDP | not published | - |
| LDAP | 389 | TCP + UDP | 1389 | `LDAP_PORT` |
| LDAPS | 636 | TCP | 1636 | `LDAPS_PORT` |
| SMB | 445 | TCP | 1445 | `SMB_PORT` |
| RPC endpoint mapper | 135 | TCP | not published | - |
| NetBIOS | 137, 138 (UDP) and 139 (TCP) | UDP + TCP | not published | - |
| Global Catalog | 3268, 3269 | TCP | not published | - |

- A direct install uses the DC ports on the host. There is no port mapping.
- A container maps the published host port to the DC port inside the container.
  The host port numbers are the defaults in `docker-compose.yml` and `.env`.
  Change them in `.env` if they are in use.
- Only the web console, DNS, Kerberos, LDAP, LDAPS and SMB are published. Port
  mapping does not let an outside client join the domain (see
  [Networking and DNS](#networking-and-dns)).
- From the host, test through the published ports: `http://localhost:8080`
  (web console), `localhost:1389` (LDAP), `localhost:1636` (LDAPS),
  `localhost:1445` (SMB), `localhost:15353` (DNS) and `localhost:1088`
  (Kerberos).

## Firewall configuration

The DC needs these ports for domain clients. Open only the ports you use.
These are the DC ports: a direct install uses them on the host; Docker and
Podman publish the host ports in [Ports](#ports) and add their own firewall
rules.

| Port | Protocol | Service | Needed for |
| --- | --- | --- | --- |
| 53 | TCP + UDP | DNS | All clients and the DC host. Clients must query the DC here |
| 88 | TCP + UDP | Kerberos | Domain logon, domain join |
| 135 | TCP | RPC endpoint mapper | Windows clients, RSAT tools |
| 137, 138 | UDP | NetBIOS name and datagram | Network browsing and older clients (optional on a modern domain) |
| 139 | TCP | NetBIOS session | Older clients (optional on a modern domain) |
| 389 | TCP + UDP | LDAP | Web console, LDAP clients (UDP is CLDAP) |
| 445 | TCP | SMB | Group Policy, domain join, file shares |
| 464 | TCP + UDP | Kerberos password change | Client password changes |
| 636 | TCP | LDAPS | Encrypted LDAP (optional) |
| 3268, 3269 | TCP | Global Catalog | RSAT and multi-domain tools (optional) |
| 8080 | TCP | Web console (HTTP) | Administrators only |

Clients also need accurate time (NTP) for Kerberos: keep client clocks within
5 minutes of the DC.

### Direct install firewall

`scripts/install.sh` opens these ports automatically when firewalld or ufw is
active (it also runs again on each install and restarts the firewall when
needed). The web console port comes from `WEB_PORT` in `.env`; the AD ports are
fixed by Samba. To apply the rules again without a full reinstall, run
`sudo bash scripts/firewall.sh`. The manual commands below do the same thing.

On Debian/Ubuntu with ufw:

```sh
sudo ufw allow 53/tcp
sudo ufw allow 53/udp
sudo ufw allow 88/tcp
sudo ufw allow 88/udp
sudo ufw allow 135/tcp
sudo ufw allow 139/tcp
sudo ufw allow 137/udp
sudo ufw allow 138/udp
sudo ufw allow 389/tcp
sudo ufw allow 389/udp
sudo ufw allow 445/tcp
sudo ufw allow 464/tcp
sudo ufw allow 464/udp
sudo ufw allow 636/tcp
sudo ufw allow 3268/tcp
sudo ufw allow 3269/tcp
# Web console: allow your admin network only (change the address)
sudo ufw allow from 192.168.1.0/24 to any port 8080 proto tcp
sudo ufw status
```

On Fedora Server (firewalld is on by default):

```sh
sudo firewall-cmd --permanent --add-service=dns --add-service=kerberos \
    --add-service=kpasswd --add-service=ldap --add-service=ldaps \
    --add-service=samba
sudo firewall-cmd --permanent --add-port=135/tcp --add-port=3268/tcp \
    --add-port=3269/tcp --add-port=8080/tcp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

With nftables directly, add equivalent accept rules for the ports above. On a
cloud VM, also open the ports in the cloud security group.

To keep the web console off the network, set `WEB_BIND=127.0.0.1` in `.env`,
re-run `scripts/install.sh`, and use an SSH tunnel
(`ssh -L 8080:127.0.0.1:8080 user@host`) or a TLS reverse proxy instead.

### Container firewall (Docker and Podman)

On a Linux Docker or Podman host:

- Published ports (`ports:` in `docker-compose.yml`) are handled by Docker or
  Podman (netavark). They add their own firewall rules, so ufw/firewalld INPUT
  rules do not filter these ports. To keep a published port on localhost only,
  bind it in `docker-compose.yml`, for example
  `"127.0.0.1:${WEB_PORT:-8080}:8080"`.
- Default published ports for testing and the host: 8080 web console (TCP),
  1389 LDAP (TCP), 1636 LDAPS (TCP), 1445 SMB (TCP), 15353 DNS (TCP+UDP),
  1088 Kerberos (TCP+UDP). See [Ports](#ports). These do not let an outside
  client join the domain, because the domain records point to
  the container IP.
- For domain-joining clients, use macvlan or host networking (see
  [Networking and DNS](#networking-and-dns)). With host networking, open the
  host firewall as for a direct install. With macvlan, the container has its
  own LAN address and the host firewall usually does not filter its traffic;
  use your LAN or router firewall.

Docker Desktop (Windows/macOS): if other machines must open the web console,
allow TCP 8080 in Windows Defender Firewall (or the macOS firewall) when
asked, or add a rule for it. Domain join from other machines needs a Linux
Docker host with macvlan or host networking.

## Host DNS resolver configuration

The DC serves DNS on port 53 through Samba's internal DNS. The host that runs
the DC must use this DNS for the AD domain and must not run another DNS process
on port 53. Samba forwards names outside the domain to `DNS_FORWARDER`.

### Direct install

`scripts/install.sh` installs all packages first, then runs
`scripts/prepare-host.sh`. The container path does not run this script and
does not change host IPv6 or the host resolver. For a direct install:

1. Disables IPv6 by default (`DISABLE_IPV6=true` in `.env`) with
   `/etc/sysctl.d/90-samba-ad.conf`. Set `DISABLE_IPV6=false` to keep IPv6.
2. Stops and disables `systemd-resolved` when it is active.
   `systemd-resolved` listens on 127.0.0.53:53 and would block Samba's DNS
   listener. If it cannot be stopped, the installer writes
   `/etc/systemd/resolved.conf.d/90-samba-ad.conf` (`DNSStubListener=no`) so it
   no longer holds port 53.
3. When systemd is active and `/etc/NetworkManager` exists (Fedora Server),
   writes `/etc/NetworkManager/conf.d/90-samba-ad.conf` (`dns=none`) and
   reloads NetworkManager so it does not rewrite `/etc/resolv.conf`.
4. Replaces `/etc/resolv.conf` with a regular file (if it was a link to
   systemd-resolved) and writes:

   ```
   nameserver 127.0.0.1
   nameserver <host-ip>
   search <domain>
   options timeout:2 attempts:2
   ```

   The old file is saved as `/etc/resolv.conf.samba-ad.bak`.
5. Adds `<host-ip> <DC_HOSTNAME>.<DOMAIN> <DC_HOSTNAME>` to `/etc/hosts` (old
   file: `/etc/hosts.samba-ad.bak`).
6. Copies the generated Kerberos configuration to `/etc/krb5.conf`.

`scripts/provision.sh` writes the same `resolv.conf` and hosts entries again
on every service start.

Check the result on the host:

```sh
cat /etc/resolv.conf
getent hosts dc1.example.internal      # -> <host-ip>  dc1.example.internal dc1
hostname -f                            # -> dc1.example.internal
dig @127.0.0.1 dc1.example.internal A +short
dig @127.0.0.1 _ldap._tcp.example.internal SRV +short
dig @127.0.0.1 example.internal SOA +short
dig @127.0.0.1 -x <host-ip> +short          # -> dc1.example.internal.
```

`dig` comes from the `bind9-dnsutils` package on Debian/Ubuntu or `bind-utils`
on Fedora (both installed by `scripts/install-deps.sh`).
`nslookup dc1.example.internal 127.0.0.1` also works.

#### If DNS stops resolving after a reboot, update or network change

Another resolver tool may have taken `/etc/resolv.conf` back. Check:

```sh
systemctl status systemd-resolved     # should be inactive and disabled
ls -l /etc/resolv.conf                # should be a regular file, not a symlink
cat /etc/NetworkManager/conf.d/90-samba-ad.conf  # Fedora: should contain dns=none
```

Fix it with the same steps the installer uses, then restart the service:

```sh
sudo systemctl disable --now systemd-resolved
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[main]\ndns=none\n' | sudo tee /etc/NetworkManager/conf.d/90-samba-ad.conf
sudo systemctl reload NetworkManager
sudo rm -f /etc/resolv.conf           # only when it is a symlink
printf 'nameserver 127.0.0.1\nnameserver <host-ip>\nsearch <domain>\noptions timeout:2 attempts:2\n' | sudo tee /etc/resolv.conf
sudo systemctl restart samba-ad
```

#### Keep systemd-resolved running (optional)

If the host needs `systemd-resolved` for other links, stop it from using port
53 and keep a regular `/etc/resolv.conf` with `nameserver 127.0.0.1`. The
installer does this automatically when `systemd-resolved` cannot be stopped:

```sh
sudo mkdir -p /etc/systemd/resolved.conf.d
printf '[Resolve]\nDNSStubListener=no\n' | sudo tee /etc/systemd/resolved.conf.d/90-samba-ad.conf
sudo systemctl restart systemd-resolved
```

With `DNSStubListener=no`, resolved does not answer on 127.0.0.53:53. The host
uses Samba directly through `/etc/resolv.conf` (`nameserver 127.0.0.1`).

#### NetworkManager

On Fedora Server, NetworkManager is the default network manager. The installer
writes this setting on hosts where `/etc/NetworkManager` exists; the manual
steps are:

```sh
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[main]\ndns=none\n' | sudo tee /etc/NetworkManager/conf.d/90-samba-ad.conf
sudo systemctl reload NetworkManager
```

Stop DHCP from overriding DNS on the connection (optional):

```sh
nmcli connection modify "<connection-name>" ipv4.ignore-auto-dns yes
nmcli connection up "<connection-name>"
```

#### resolvconf package (Debian/Ubuntu)

If the `resolvconf` package is installed, add the nameserver to its head file
and regenerate:

```sh
echo 'nameserver 127.0.0.1' | sudo tee /etc/resolvconf/resolv.conf.d/head
sudo resolvconf -u
```

Alternatively, remove the `resolvconf` package and let `scripts/install.sh`
write `/etc/resolv.conf` directly (`sudo bash scripts/install.sh` afterwards).

#### Restore the old resolver (after uninstall)

```sh
sudo rm -f /etc/NetworkManager/conf.d/90-samba-ad.conf
sudo rm -f /etc/systemd/resolved.conf.d/90-samba-ad.conf
sudo systemctl enable --now systemd-resolved
sudo cp /etc/hosts.samba-ad.bak /etc/hosts
sudo rm -f /etc/resolv.conf
sudo ln -s /run/systemd/resolve/stub-resolv.conf /etc/resolv.conf
# or reload NetworkManager and let it create /etc/resolv.conf again
```

### Docker and Podman

No change to the host resolver is needed to run the container. At start the
container writes its own `/etc/resolv.conf` (`nameserver 127.0.0.1` and the
container IP). Samba listens on port 53 inside the container and forwards
other names to `DNS_FORWARDER`. This applies to the Docker and Podman options.

Docker's embedded DNS does not conflict with this setup. On a user-defined
network, Docker runs its own DNS at `127.0.0.11:53` in each container. It
answers for container names and external names. Samba binds `0.0.0.0:53` and
answers on `127.0.0.1` and the container IP (`172.30.0.2`). Both work at the
same time: this was tested in the project container. `dig @127.0.0.11
example.com` resolves external names, `dig @172.30.0.2 dc1.example.internal`
and SRV lookups return the domain records, and the Samba logs show no bind
errors.

- The DC container replaces its own `/etc/resolv.conf` (written by
  `scripts/provision.sh`), so its tools use Samba (`127.0.0.1`) and not Docker's
  DNS. Container-name lookups from inside the DC container are not used.
- Other containers keep Docker's DNS (`127.0.0.11`). Give domain clients
  `--dns 172.30.0.2` (or `dns: [172.30.0.2]` in Compose) so they query Samba.
- Set `DNS_FORWARDER` to a real upstream resolver IP (default `1.1.1.1`). Never
  set it to `127.0.0.1` or to the DC's own IP: Samba would forward to itself.
- With `network_mode: host` there is no Docker DNS. The container uses the
  host's port 53 and the host resolver setup from the direct install applies
  (`systemd-resolved` must not hold port 53; see above).
- **Podman**: Podman resolves container names with aardvark-dns on the network
  gateway, outside the DC container. It does not conflict with Samba on port 53
  inside the container. The DC container replaces its own `/etc/resolv.conf`
  with Samba; give client containers `--dns 172.30.0.2`.

To make a Linux Docker or Podman host use the AD DNS, point the host at the
container IP (`172.30.0.2`) or at the LAN address when you use macvlan or host
networking.
With `systemd-resolved`:

```sh
resolvectl dns <interface> 172.30.0.2
resolvectl domain <interface> example.internal
resolvectl status
```

With a plain `/etc/resolv.conf` (back it up first):

```
nameserver 172.30.0.2
search example.internal
```

On Docker Desktop (Windows/macOS) the host cannot reach `172.30.0.2`. Test the
DNS through the published port instead:

```sh
nslookup -port=15353 dc1.example.internal 127.0.0.1
# or
dig @127.0.0.1 -p 15353 dc1.example.internal +short
dig @127.0.0.1 -p 15353 _ldap._tcp.example.internal SRV +short
```

To serve DNS on port 53 from a Docker or Podman host, use host networking on a
Linux Docker or Podman host (then the resolver steps from the direct install
apply) or use the direct install.

## Security notes

- The web console uses HTTP on port 8080. Put it behind a TLS reverse proxy if
  it is reachable by other users.
- The console login is restricted to Domain Admins / Enterprise Admins. The
  account you use must be able to sign in with a password.
- `ldap server require strong auth = no` is set so the console and
  `samba-tool` can use simple binds over the local LDAP socket and publish
  LDAP on TCP. Use LDAPS (port 636, published on 1636) or SASL/Kerberos for
  clients, and keep the LDAP port off untrusted networks.
- `svc-web` is a Domain Admin with a password stored only in the root-only
  `/var/lib/samba-web` directory (the `web-data` volume in Docker and Podman).
  Protect root access to the host, Docker or Podman (run Podman as root).
- `.env` and `/etc/samba-ad/samba-ad.env` contain `ADMIN_PASSWORD`. `.env` is
  ignored by Git and excluded from the image. Both should stay mode `600`.
- File shares created in the console get directories with mode `0777`, so SMB
  share permissions and AD accounts decide access. Use `valid users` /
  `write list` or adjust permissions on the filesystem if you need POSIX
  restrictions.

## Backups

- After Samba is ready at start and every `BACKUP_INTERVAL_HOURS`, the backup
  program runs `samba-tool domain backup online` and stores a `.tar.bz2` archive
  under `/var/backups/samba-ad/online-<UTC timestamp>/`. Old backups beyond
  `BACKUP_KEEP` are removed.
- You can create a backup now or delete backups in **System -> Backups**.
- Backup creation was verified. `samba-tool domain backup restore` was verified
  against a backup into a separate target directory.

### Restore outline (not exercised end-to-end on live data)

Stop the services, keep a copy of the current data, and restore into a
temporary directory. In Docker, use a temporary container from the same image
with `cap_add: SYS_ADMIN`:

```sh
docker compose stop
docker run --rm -it --cap-add SYS_ADMIN --entrypoint bash \
  -v samba-ad_samba-backups:/backups:ro \
  samba-ad-web:latest
# inside the temporary container:
FILE=$(ls /backups/online-*/samba-backup-*.tar.bz2 | tail -n1)
mkdir -p /tmp/restore
samba-tool domain backup restore --backup-file="$FILE" --newservername=DC1 --targetdir=/tmp/restore
# Review the restored files, then copy them into the data volumes:
#   /tmp/restore/private, bind-dns, state, ... -> /var/lib/samba
#   /tmp/restore/etc/smb.conf                   -> /etc/samba/smb.conf
# Unpack the restored sysvol into /var/lib/samba/sysvol (the backup archive
# contains sysvol.tar.gz), re-apply the site settings with
#   python3 /opt/samba-ad/scripts/patch-smb-conf.py --global "dns forwarder=..." ...
# and create the completion marker:
touch /var/lib/samba/private/.provision-complete
```

With Podman, use `sudo podman run` in place of `docker run` and the Podman
volume names (`sudo podman volume ls`, for example `samba-ad_samba-backups`).

On a direct install, run the same `samba-tool domain backup restore` command
on the host after `systemctl stop samba-ad`, and copy the restored files into
`/var/lib/samba` and `/etc/samba`, then start the service again.

Keep the pre-restore data until you confirm the restore. If you are unsure,
test the restore into a new directory first.

## Operations

### Docker

```sh
docker compose logs -f samba-ad          # container logs (provision + supervisord)
docker compose ps                        # health status
docker exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
docker compose restart samba-ad          # restart everything (data is kept)
```

- Web console logs: **System -> Logs** (source `Web console`), or `/var/log/web.log` in the container.
- Samba logs: **System -> Logs** (source `Samba AD DC`), or `/var/log/samba/samba-process.log`.
- Backup scheduler log: `/var/log/samba-ad-backup-scheduler.log`. Host DNS record check: `/var/log/samba-ad-dns-record.log`.
- Restarting Samba from the console applies DNS forwarder changes; share changes reload without restart.
- Updating the image: `git pull`, then `docker compose up -d --build` (volumes and domain are kept).
- Complete reset: `docker compose down -v`, then `docker compose up -d --build` provisions a new domain.

### Podman

```sh
sudo podman-compose logs -f samba-ad     # container logs (provision + supervisord)
sudo podman ps                           # health status
sudo podman exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
sudo podman-compose restart samba-ad     # restart everything (data is kept)
```

- Logs inside the container use the same paths as Docker: `/var/log/web.log`,
  `/var/log/samba/samba-process.log`, `/var/log/samba-ad-backup-scheduler.log`,
  `/var/log/samba-ad-dns-record.log`.
- Updating the image: `git pull`, then `sudo podman-compose up -d --build`
  (volumes and domain are kept).
- Complete reset: `sudo podman-compose down -v`, then
  `sudo podman-compose up -d --build` provisions a new domain.

### Direct install

```sh
systemctl status samba-ad                # service state
systemctl restart samba-ad               # restart everything (data is kept)
supervisorctl -c "$PWD/supervisord.conf" status
supervisorctl -c "$PWD/supervisord.conf" restart samba
tail -f /var/log/web.log                 # web console log
sudo bash scripts/install.sh             # re-apply .env settings and restart
sudo bash scripts/uninstall.sh           # remove the service, keep data
```

Inside the host shell you can use `samba-tool` directly, for example
`samba-tool domain info 127.0.0.1` or `samba-tool user list`.

## Limitations

- Single domain controller. The console shows FSMO roles and domain/forest
  levels but does not configure AD replication or additional DCs.
- GPO content (policy settings, registry.pol, scripts) is not edited in this
  console. Create, link, unlink and delete GPOs here; edit policy settings with
  the Windows Group Policy Management Console (RSAT) connected to this DC or on
  SYSVOL.
- DNS record TTL is not editable; Samba uses its default TTL (900 seconds).
- Changing `Domain Admins` membership can lock you out of the console; the
  built-in Administrator cannot be disabled, deleted, moved, or removed from
  Domain Admins through the console.
- Share data lives in `/srv/samba/shares` (the `samba-shares` volume in
  Docker); the console creates directories below that path only.
- Domain-provisioning settings (domain names, Administrator password, DC IP)
  cannot be changed from the console after provisioning.
- Direct install supports Debian/Ubuntu (`apt-get`) and Fedora (`dnf`) hosts;
  tested on Debian 12 and Fedora 44. The systemd unit is written by
  `scripts/install.sh`; on hosts without systemd the script starts `supervisord`
  in the background.
- The Fedora container requires rootful Podman (`sudo`) and uses Samba 4.24
  (Fedora 44); the Debian container uses Samba 4.17. The Podman path was tested
  inside a privileged Fedora 44 container with rootful Podman 5.8 and
  podman-compose 1.6, not on a bare Fedora host.

## Repository layout

```
docker-compose.yml        Compose stack: network, ports, volumes (Docker and Podman)
Dockerfile                Debian 12 or Fedora image (BASE_IMAGE); runs scripts/install-deps.sh (Docker and Podman)
.dockerignore             Keeps secrets, docs and local files out of the image
supervisord.conf          Runs samba, web and backup programs via scripts/*.sh (both installs)
requirements.txt          Flask, gunicorn, ldap3
scripts/lib.sh            Shared helpers: paths, env loading, logging, IP and password helpers
scripts/install-deps.sh   OS packages (apt-get or dnf) + Python venv (container and direct install)
scripts/provision.sh      Host prep, provisioning, smb.conf, krb5, service account (Docker and direct install)
scripts/run-samba.sh      Samba foreground process
scripts/run-web.sh        gunicorn web console process
scripts/backup-daily.sh   Online backup scheduler
scripts/patch-smb-conf.py Updates [global] settings in smb.conf
scripts/docker-entrypoint.sh  Container entrypoint (Docker and Podman): provision.sh + supervisord
scripts/install.sh        Direct install on Debian/Ubuntu/Fedora: config, deps, provision, systemd service
scripts/uninstall.sh      Remove the direct install (optional --purge)
web/app.py                Flask JSON API (LDAP + samba-tool)
web/templates/            login.html, index.html
web/static/               app.js, style.css
.env.example              Template configuration; copy to .env (BASE_IMAGE selects the container base)
README.md                 This file
HOW-TO-USE.md             Web console and administration guide
```
