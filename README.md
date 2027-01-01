# Samba AD DC with Web Console (direct install)

A complete Active Directory domain controller built on Samba 4, with a web
console to manage the whole domain. The domain is provisioned automatically on
first start. The project installs directly on a Debian, Ubuntu or Fedora host
with `sudo bash scripts/install.sh`.

The install path is: `scripts/install.sh` installs packages first, then runs
`scripts/prepare-host.sh` (host IPv6 and resolver changes), then
`scripts/provision.sh`, and runs `supervisord` under a systemd service named
`samba-ad`.

- Domain controller: Samba 4 (4.17 on Debian 12, 4.24 on Fedora 44), AD domain services, Kerberos KDC, LDAP, SMB, DNS (internal DNS backend)
- Web console: Flask + gunicorn backend, single-page UI, domain-admin sign-in
- Data: domain database, `smb.conf`, sysvol, shares, backups in fixed system paths
- Backups: automatic online domain backups (default: every 24 hours, last 7 kept)

See [HOW-TO-USE.md](HOW-TO-USE.md) for the step-by-step guide and the web
console reference.

Where to start:

- [Direct install (Debian, Ubuntu or Fedora host)](#direct-install-debian-ubuntu-or-fedora-host)
- [Ports](#ports)
- [Networking and DNS](#networking-and-dns)
- [Firewall configuration](#firewall-configuration)
- [Host DNS resolver configuration](#host-dns-resolver-configuration)

## What the web console manages

| Area | Capabilities |
| --- | --- |
| Dashboard | Domain summary, functional levels, FSMO roles, service status, backup status |
| Users | RSAT-style tabs (General, Address, Account, Profile, Telephones, Organization, Member Of, Dial-in, Password); create with "cannot change password", "password never expires" or disabled; edit logon hours, logon workstations, account expiry, UAC options (reversible encryption, smart card, delegation, DES, AES 128/256, preauth), manager and direct reports; set primary group; reset password; enable/disable; unlock; move; add/remove groups; delete |
| Groups | Create (Global / Domain Local / Universal, security or distribution), edit (description, email, notes, managed by), add/remove members (users, groups, computers), manage parent group membership (Member Of), delete |
| Computers | Prestage computer accounts (with operating system fields), edit general and OS details, managed by, Member Of group membership, delegation (trusted for delegation / sensitive), enable/disable, move, delete |
| Organizational units | Browse tree, create, rename/move, edit description, delete empty OUs |
| DNS | List zones, create/delete custom AD-integrated zones, add/delete A, AAAA, CNAME, MX, TXT, SRV, PTR, NS records, change DNS forwarders |
| Group Policy | List GPOs and their links, create, link (with enforced/disabled options), unlink, delete |
| File shares | Create, edit and delete SMB shares in `smb.conf` (path, read-only, browseable, allowed users, write list, guest access) and reload Samba without restart |
| Domain settings | Domain information, password policy (length, history, complexity, ages, lockout), reversible encryption |
| System | Service status and restart, process logs, online backups (create, list, delete), web console git update check and in-console update |

## Verification notes

- API smoke test covering every console area: **all checks passed, 0 failed**
  (create/update/delete flows, error cases, auth, nested DNS names such as SRV
  records).
- Web UI loaded in a browser: sign-in, dashboard, all ten pages and a user
  detail dialog render without console errors.
- Direct install script tested in disposable Debian 12 and Fedora 44 test
  environments without systemd: packages installed with
  `apt-get` / `dnf`, domain provisioned, random Administrator password
  generated and stored, web console login worked, Samba/web/backup ran under
  supervisord, backup created, re-run of the script was idempotent,
  `scripts/uninstall.sh` (keep data) and `--purge` worked.
- Online backup created and restored with `samba-tool domain backup restore`
  into a separate target directory.

Not verified: the systemd unit written by `scripts/install.sh` on a real
systemd host (Debian or Fedora; the test environment had no systemd), a Fedora
host with SELinux enforcing, Fedora releases other than 44, in-place restore
into live data, Windows client domain join, GPO policy content editing (not
part of this console), the new RSAT account options (including the password
permission ACL) on a live Samba AD host, and the in-console web console update.

## Architecture

```
Browser ──HTTP :8080──► web console (Flask + gunicorn)
                              │  LDAP over ldapi (service account svc-web)
                              │  samba-tool for DNS, GPO, backup and directory helpers
                              ▼
                        Samba AD DC process (samba --foreground)
                        ├─ LDAP 389/636, Kerberos 88/464, SMB 445,
                        │  RPC 135 and dynamic 49152-65535, Global Catalog 3268/3269
                        ├─ Internal DNS (UDP/TCP 53)
                        └─ Data: /var/lib/samba, /etc/samba, /var/log/samba,
                                 /srv/samba/shares, /var/backups/samba-ad,
                                 /var/lib/samba-web
```

`scripts/provision.sh` also runs the backup scheduler through supervisord:

```
supervisord (systemd service samba-ad)
├─ samba   (scripts/run-samba.sh)   Samba AD DC in the foreground
├─ web     (scripts/run-web.sh)     gunicorn web console
└─ backup  (scripts/backup-daily.sh) online backup loop
```

## Scripts

| Script | Purpose |
| --- | --- |
| `scripts/lib.sh` | Shared helpers: project paths, `.env` loading, logging, IP and primary network interface detection, password generation |
| `scripts/install-deps.sh` | Installs Samba AD DC, tools and the Python virtual environment (`/opt/venv`). Uses `apt-get` on Debian/Ubuntu and `dnf` on Fedora. Used by `scripts/install.sh` (before any DNS change) |
| `scripts/prepare-host.sh` | Stops distribution Samba units, disables IPv6 by default (`DISABLE_IPV6`), stops `systemd-resolved` or frees port 53, stops NetworkManager rewriting `/etc/resolv.conf`, and checks free ports |
| `scripts/provision.sh` | Detects the IP and primary network interface (not hardcoded `eth0`); prepares host name, `/etc/hosts` and DNS resolver; provisions the domain on first run; patches `smb.conf`; installs `krb5.conf`; creates the `svc-web` service account and web secret. Used by `scripts/install.sh` and the service start |
| `scripts/ensure-dns.sh` | One-shot startup check (supervisord program `dnsrecord`): waits for Samba AD DNS, then adds or updates the host A record, creates the matching reverse lookup zone, and adds or corrects the PTR record for the host IP |
| `scripts/firewall.sh` | Opens the DC ports in firewalld or ufw |
| `scripts/run-samba.sh` | Runs Samba in the foreground. Started by supervisord |
| `scripts/run-web.sh` | Runs gunicorn for the web console. Started by supervisord |
| `scripts/backup-daily.sh` | Scheduled online backup loop. Started by supervisord; retries the first backup during startup; stops cleanly when `BACKUP_ENABLED` is not `true` |
| `scripts/patch-smb-conf.py` | Updates keys in the `[global]` section of `smb.conf` |
| `scripts/install.sh` | Install on a Debian/Ubuntu/Fedora host: configuration, dependencies, `prepare-host.sh`, provisioning, systemd service `samba-ad`, firewall, start and summary |
| `scripts/uninstall.sh` | Removes the direct install (systemd service and supervisord). `--purge` also deletes domain data |

## Direct install (Debian, Ubuntu or Fedora host)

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
3. Runs `scripts/prepare-host.sh`:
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
   fixed by Samba (see [Ports](#ports)). It also opens the dynamic RPC range
   TCP 49152-65535.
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

### Use the service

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
  (Kerberos, TCP and UDP), 135 (RPC endpoint mapper), 137-138 (NetBIOS, UDP),
  139 (NetBIOS, TCP), 389 (LDAP, TCP and UDP), 445 (SMB), 464 (Kerberos
  password change, TCP and UDP), 636 (LDAPS), 3268 and 3269 (Global Catalog),
  49152-65535 (RPC dynamic ports, TCP) and 8080 (web console). See
  [Ports](#ports).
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

## Web console updates

The web console can update only its own files from the Git repository. This
keeps the web admin portal separate from the Samba AD code base.

- The web process checks the `origin` remote at start and every 15 minutes
  (`WEB_UPDATE_CHECK_INTERVAL` seconds, default 900). It looks for new commits
  that change `web/` or `requirements.txt`. Commits that change only `scripts/`
  or other host files do not trigger a web console update.
- When new web changes exist, the console shows an **Update** badge on the
  **System** item and a note on the **Dashboard**. Open **System -> Web console
  update** to see the new commits and the installed and latest versions.
- **Check now** runs a fetch immediately. **Update web console**:
  1. Backs up `web/` and `requirements.txt` to
     `/var/lib/samba-web/web-backups/web-<timestamp>/` (the last 5 backups are
     kept).
  2. Copies only `web/` and `requirements.txt` from the remote branch into the
     project directory. `scripts/`, `supervisord.conf`, `.env` and the domain
     data are not changed.
  3. Installs `requirements.txt` into `/opt/venv` if it changed, checks
     `web/app.py` syntax, and rolls the files back if a step fails.
  4. Restarts only the `web` supervisor program. Samba and the domain keep
     running; the browser reloads the console when it is back.
- Requirements: the project directory must be a Git checkout with an `origin`
  remote and the host must reach it. The background check runs `git fetch` as
  root. The update needs a Domain Admin sign-in.
- Local uncommitted changes to `web/` or `requirements.txt` block the update.
  Commit or revert them first.
- The update does not move the Git commit. It records the applied web commit in
  `/var/lib/samba-web/update-status.json`. To update the Samba AD code later,
  run `git pull` and `sudo bash scripts/install.sh`. If Git reports local
  changes in `web/` or `requirements.txt`, run
  `git checkout -- web requirements.txt` and pull again; the repository
  supplies the same files.

## Configuration (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `DOMAIN` | `example.internal` | DNS domain name |
| `REALM` | `EXAMPLE.INTERNAL` | Kerberos realm; must equal `DOMAIN` in uppercase |
| `NETBIOS` | `EXAMPLE` | NetBIOS (workgroup) domain name, 1-15 characters |
| `DC_HOSTNAME` | `dc1` | Short host name; FQDN becomes `<DC_HOSTNAME>.<DOMAIN>` |
| `ADMIN_PASSWORD` | (empty) | Administrator password, used only when the domain is first provisioned. Leave empty to generate a random one |
| `DNS_FORWARDER` | `1.1.1.1` | Upstream DNS server(s) for names outside the domain |
| `WEB_BIND` | `0.0.0.0` | Listen address of the web console |
| `WEB_PORT` | `8080` | Web console port |
| `DISABLE_IPV6` | `true` | Disables IPv6 through `/etc/sysctl.d/90-samba-ad.conf`. Set `false` to keep IPv6 |
| `TZ` | `UTC` | Time zone for the services |
| `BACKUP_ENABLED` | `true` | Run the scheduled online backup loop |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic backups |
| `BACKUP_KEEP` | `7` | Number of backups to keep |

- The installer uses `.env` in the project directory as the source and copies
  it to `/etc/samba-ad/samba-ad.env` on every install run. The systemd service
  and all scripts load that file.

`ADMIN_PASSWORD`, `REALM` and the domain names are used at first provisioning
only. Changing them later does not change the existing domain. Use the web
console to manage accounts after that.

## Data locations

The scripts use these fixed paths on the host:

| Path | Content |
| --- | --- |
| `/var/lib/samba` | AD database (`sam.ldb`, `private/`), sysvol, DNS, idmap |
| `/etc/samba` | `smb.conf` and TLS files |
| `/var/log/samba` | Samba logs |
| `/srv/samba/shares` | Default directory for file shares created in the console |
| `/var/backups/samba-ad` | Online domain backups (`online-<timestamp>/`) |
| `/var/lib/samba-web` | Web session secret, service account credentials, generated initial password (`600`, root only) |
| `/etc/samba-ad/samba-ad.env` | Direct install runtime configuration (`600`, root only) |

`scripts/uninstall.sh --purge` deletes the domain data paths (except
`/etc/samba`, which is left in place).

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

## Ports

These are the ports that the domain controller listens on.

| Service | Port | Protocol | `.env` variable |
| --- | --- | --- | --- |
| Web console (HTTP) | `WEB_PORT` (default 8080) | TCP | `WEB_PORT` |
| DNS | 53 | TCP + UDP | - |
| Kerberos KDC | 88 | TCP + UDP | - |
| Kerberos password change (kpasswd) | 464 | TCP + UDP | - |
| LDAP | 389 | TCP + UDP | - |
| LDAPS | 636 | TCP | - |
| SMB | 445 | TCP | - |
| RPC endpoint mapper | 135 | TCP | - |
| RPC dynamic ports | 49152-65535 | TCP | - |
| NetBIOS | 137, 138 (UDP) and 139 (TCP) | UDP + TCP | - |
| Global Catalog | 3268, 3269 | TCP | - |

- Port 53 and the AD ports are fixed by Samba and the AD protocols. Only the
  web console port changes, with `WEB_PORT` in `.env`.
- `scripts/provision.sh` sets `rpc server dynamic port range = 49152-65535` in
  `smb.conf` (the Samba default). Clients use port 135 to find the RPC port,
  then connect to a port in 49152-65535. Keep this range open in the firewall.
- Clients and the host use these ports directly. Test from the host with
  `http://127.0.0.1:8080/` (web console), `ldapsearch` on port 389,
  `smbclient -L //127.0.0.1 -U Administrator` and `dig @127.0.0.1`.

## Firewall configuration

The DC needs these ports for domain clients. Open only the ports you use.

| Port | Protocol | Service | Needed for |
| --- | --- | --- | --- |
| 53 | TCP + UDP | DNS | All clients and the DC host. Clients must query the DC here |
| 88 | TCP + UDP | Kerberos | Domain logon, domain join |
| 135 | TCP | RPC endpoint mapper | Windows clients, RSAT tools |
| 49152-65535 | TCP | RPC dynamic ports | RPC services (LSA, SAM, Netlogon, GPO, RSAT) after port 135 |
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

### Automatic firewall setup

`scripts/install.sh` opens these ports automatically when firewalld or ufw is
active (it also runs again on each install and restarts the firewall when
needed). The web console port comes from `WEB_PORT` in `.env`; the AD ports and
the dynamic RPC range (TCP 49152-65535) are fixed by Samba. To apply the rules
again without a full reinstall, run `sudo bash scripts/firewall.sh`. The manual
commands below do the same thing.

On Debian/Ubuntu with ufw:

```sh
sudo ufw allow 53/tcp
sudo ufw allow 53/udp
sudo ufw allow 88/tcp
sudo ufw allow 88/udp
sudo ufw allow 135/tcp
sudo ufw allow 49152:65535/tcp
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
sudo firewall-cmd --permanent --add-port=135/tcp \
    --add-port=49152-65535/tcp --add-port=3268/tcp \
    --add-port=3269/tcp --add-port=8080/tcp
sudo firewall-cmd --reload
```

## Host DNS resolver configuration

The DC serves DNS on port 53 with Samba's internal DNS. The host that runs the
DC must use this DNS for the AD domain and must not run another DNS server on
port 53. Names outside the domain go to `DNS_FORWARDER`.

The installer sets this up for you. After all packages are installed,
`scripts/prepare-host.sh` disables IPv6 by default (`DISABLE_IPV6=true` in
`.env`, drop-in `/etc/sysctl.d/90-samba-ad.conf`), stops and disables
`systemd-resolved` (if it cannot be stopped, it sets `DNSStubListener=no` in
`/etc/systemd/resolved.conf.d/90-samba-ad.conf`), stops NetworkManager from
rewriting `/etc/resolv.conf` on Fedora with
`/etc/NetworkManager/conf.d/90-samba-ad.conf` (`dns=none`), and
`scripts/provision.sh` writes `/etc/resolv.conf` as a regular file:

```
nameserver 127.0.0.1
nameserver <host-ip>
search <domain>
options timeout:2 attempts:2
```

The old file is saved as `/etc/resolv.conf.samba-ad.bak`. `scripts/provision.sh`
writes the same `resolv.conf` and hosts entries again on every service start.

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
sudo rm -f /etc/sysctl.d/90-samba-ad.conf
sudo sysctl -w net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.default.disable_ipv6=0 net.ipv6.conf.lo.disable_ipv6=0
sudo systemctl enable --now systemd-resolved
sudo cp /etc/hosts.samba-ad.bak /etc/hosts
sudo rm -f /etc/resolv.conf
sudo ln -s /run/systemd/resolve/stub-resolv.conf /etc/resolv.conf
# or reload NetworkManager and let it create /etc/resolv.conf again
```

## Security notes

- The web console uses HTTP on port 8080. Put it behind a TLS reverse proxy if
  it is reachable by other users.
- The console login is restricted to Domain Admins / Enterprise Admins. The
  account you use must be able to sign in with a password.
- `ldap server require strong auth = no` is set so the console and
  `samba-tool` can use simple binds over the local LDAP socket and publish
  LDAP on TCP. Use LDAPS (port 636) or SASL/Kerberos for clients, and keep the
  LDAP port off untrusted networks.
- `svc-web` is a Domain Admin with a password stored only in the root-only
  `/var/lib/samba-web` directory. Protect root access to the host.
- `.env` and `/etc/samba-ad/samba-ad.env` contain `ADMIN_PASSWORD`. `.env` is
  ignored by Git. Both should stay mode `600`.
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
temporary directory:

```sh
sudo systemctl stop samba-ad
FILE=$(ls /var/backups/samba-ad/online-*/samba-backup-*.tar.bz2 | tail -n1)
sudo mkdir -p /tmp/restore
sudo samba-tool domain backup restore --backup-file="$FILE" --newservername=DC1 --targetdir=/tmp/restore
# Review the restored files, then copy them into the data paths:
#   /tmp/restore/private, bind-dns, state, ... -> /var/lib/samba
#   /tmp/restore/etc/smb.conf                   -> /etc/samba/smb.conf
# Unpack the restored sysvol into /var/lib/samba/sysvol (the backup archive
# contains sysvol.tar.gz), re-apply the site settings with
#   python3 scripts/patch-smb-conf.py --global "dns forwarder=..." ...
# and create the completion marker:
sudo touch /var/lib/samba/private/.provision-complete
sudo systemctl start samba-ad
```

Keep the pre-restore data until you confirm the restore. If you are unsure,
test the restore into a new directory first.

## Operations

```sh
systemctl status samba-ad                # service state
systemctl restart samba-ad               # restart everything (data is kept)
supervisorctl -c "$PWD/supervisord.conf" status
supervisorctl -c "$PWD/supervisord.conf" restart samba
tail -f /var/log/web.log                 # web console log
sudo bash scripts/install.sh             # re-apply .env settings and restart
sudo bash scripts/uninstall.sh           # remove the service, keep data
```

- Web console logs: **System -> Logs** (source `Web console`), or `/var/log/web.log`.
- Samba logs: **System -> Logs** (source `Samba AD DC`), or `/var/log/samba/samba-process.log`.
- Backup scheduler log: `/var/log/samba-ad-backup-scheduler.log`. Host DNS record check: `/var/log/samba-ad-dns-record.log`.
- Restarting Samba from the console applies DNS forwarder changes; share changes reload without restart.
- Updating the Samba AD code: `git pull`, then `sudo bash scripts/install.sh` (domain data is kept).
- Updating only the web console: use **System -> Web console update** in the console (see [Web console updates](#web-console-updates)).
- Complete reset: `sudo bash scripts/uninstall.sh --purge`, then `sudo bash scripts/install.sh` provisions a new domain.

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
- RSAT coverage: the console covers the common ADUC property tabs (user General,
  Address, Account, Profile, Telephones, Organization, Member Of and Dial-in;
  group General, Members, Member Of and Managed By; computer General, Operating
  System, Member Of and Delegation). It does not include the RSAT Security (ACL)
  editor, Published Certificates, Sessions/Remote control tabs, multi-value
  "Other" phone/web fields, or NPS callback/static route details. Logon hours
  are shown and stored in UTC.
- The web console update copies `web/` and `requirements.txt` into the
  working tree without moving the Git commit. If a later `git pull` reports
  local changes in those paths, run `git checkout -- web requirements.txt` and
  pull again; the repository supplies the same files.
- Changing `Domain Admins` membership can lock you out of the console; the
  built-in Administrator cannot be disabled, deleted, moved, or removed from
  Domain Admins through the console.
- Share data lives in `/srv/samba/shares`; the console creates directories
  below that path only.
- Domain-provisioning settings (domain names, Administrator password)
  cannot be changed from the console after provisioning.
- Supports Debian/Ubuntu (`apt-get`) and Fedora (`dnf`) hosts; tested on
  Debian 12 (Samba 4.17) and Fedora 44 (Samba 4.24). The systemd unit is
  written by `scripts/install.sh`; on hosts without systemd the script starts
  `supervisord` in the background.

## Repository layout

```
supervisord.conf          Runs samba, web, backup and dnsrecord programs via scripts/*.sh
requirements.txt          Flask, gunicorn, ldap3
scripts/lib.sh            Shared helpers: paths, env loading, logging, IP and password helpers
scripts/install-deps.sh   OS packages (apt-get or dnf) + Python venv
scripts/prepare-host.sh   Stops distro Samba, disables IPv6, frees port 53, checks free ports
scripts/provision.sh      Host prep, provisioning, smb.conf, krb5, service account
scripts/ensure-dns.sh     Startup check for host A and PTR records in AD DNS
scripts/firewall.sh       Opens DC ports in firewalld or ufw
scripts/run-samba.sh      Samba foreground process
scripts/run-web.sh        gunicorn web console process
scripts/backup-daily.sh   Online backup scheduler
scripts/patch-smb-conf.py Updates [global] settings in smb.conf
scripts/install.sh        Install on Debian/Ubuntu/Fedora: config, deps, host prep, provisioning, systemd service
scripts/uninstall.sh      Remove the install (optional --purge)
scripts/diagnostic.sh     Read-only DNS diagnostic
web/app.py                Flask JSON API (LDAP + samba-tool)
web/acl.py                System Python helper for the "user cannot change password" ACL
web/templates/            login.html, index.html
web/static/               app.js, style.css
.env.example              Template configuration; copy to .env
README.md                 This file
HOW-TO-USE.md             Web console and administration guide
```
