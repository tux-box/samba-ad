# How to Use Samba AD (Docker, Podman or Direct Install)

This guide shows how to set up and start the domain (in Docker, with Podman on
Fedora, or directly on a Linux host), how to configure host DNS and the
firewall, and how to use the web console. For the full reference (architecture,
configuration variables, backup and restore), read [README.md](README.md).

**Ports at a glance**

- Docker and Podman (default host ports): 8080 web console, 1389 LDAP, 1636
  LDAPS, 1445 SMB, 15353 DNS (TCP and UDP), 1088 Kerberos (TCP and UDP).
- Direct install (host ports): 53 DNS (TCP and UDP), 88 Kerberos (TCP and
  UDP), 135 RPC, 137-138 NetBIOS (UDP), 139 NetBIOS (TCP), 389 LDAP (TCP and
  UDP), 445 SMB, 464 Kerberos password change (TCP and UDP), 636 LDAPS, 3268
  and 3269 Global Catalog, 8080 web console.
- The full table is in [Ports](#ports).

## Set up with Docker

Use this option to run the domain controller as a Debian-based Docker
container. For Fedora with Podman, see
[Set up with Podman on Fedora](#set-up-with-podman-on-fedora).

**Requirements**

- Docker Engine or Docker Desktop with the Compose plugin.
- Free host ports (TCP unless noted): 8080 (web console), 1389 (LDAP), 1636
  (LDAPS), 1445 (SMB), 15353 (DNS, TCP and UDP), 1088 (Kerberos, TCP and UDP).
  Change them in `.env` if they are in use. See [Ports](#ports).

**Steps**

1. Open a terminal in the project folder.
2. Optional: create your configuration file and edit it:

   ```sh
   cp .env.example .env
   # edit DOMAIN, REALM, NETBIOS, DC_HOSTNAME, ADMIN_PASSWORD, DNS_FORWARDER
   ```

   `REALM` must be `DOMAIN` in uppercase. If you leave `ADMIN_PASSWORD` empty,
   a random password is generated on the first start.
3. Build and start:

   ```sh
   docker compose up -d --build
   ```

4. Wait until the container is healthy:

   ```sh
   docker compose ps
   ```

   `Up ... (healthy)` means the web console and Samba are ready. The first
   start takes about 30-60 seconds.
5. Find the Administrator password:
   - If you set `ADMIN_PASSWORD` in `.env`, use that value.
   - If it was empty, read the generated password:

     ```sh
     docker compose logs samba-ad | grep -i "Administrator password"
     ```

     The password is on the line after the text. It is also stored in the
     container at `/var/lib/samba-web/initial-admin-password.txt`.
6. Open `http://localhost:8080` and sign in as `Administrator` (see
   [Sign in](#1-sign-in)).

**Use the container**

```sh
docker compose ps                                  # state and health
docker compose logs -f samba-ad                    # logs
docker compose restart samba-ad                    # restart Samba, web, backup
docker exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
docker exec -it samba-ad bash                     # shell in the container (samba-tool)
docker compose stop                                # stop, keep data
docker compose up -d                               # start again
docker compose down                                # remove container, keep data volumes
docker compose down -v                             # remove container and delete all data
docker compose up -d --build                       # apply project updates
```

- Host ports to use from this machine: `http://localhost:8080` (web
  console), `localhost:1389` (LDAP), `localhost:1636` (LDAPS),
  `localhost:1445` (SMB), `localhost:15353` (DNS) and `localhost:1088`
  (Kerberos). Change them in `.env`. See [Ports](#ports).
- Containers on the Docker network `samba-ad-net` can use the domain. Start
  them with `--dns 172.30.0.2` (see [Connecting clients](#11-connecting-clients)).
- The default port mapping is enough for the web console and for tests from
  the host. Other machines cannot join the domain through the mapped ports.
  For real clients, use macvlan or host networking on a Linux Docker host (see
  [README.md](README.md#networking-and-dns)) and open the firewall ports.
- Data lives in Docker volumes. `docker compose down` keeps the domain.
  `docker compose down -v` deletes it.

## Set up with Podman on Fedora

Use this option to run the Fedora container with Podman on a Fedora host.

**Requirements**

- Fedora Server or Workstation with Podman and `podman-compose`:

  ```sh
  sudo dnf install podman podman-compose
  ```

- Run Podman as root (`sudo`). Rootless Podman is not supported: Samba needs
  `CAP_SYS_ADMIN` for sysvol NT ACLs and writes to system data paths.
- Free host ports (TCP unless noted): 8080 (web console), 1389 (LDAP), 1636
  (LDAPS), 1445 (SMB), 15353 (DNS, TCP and UDP), 1088 (Kerberos, TCP and UDP).
  Change them in `.env` if they are in use. See [Ports](#ports).

**Steps**

1. Open a terminal in the project folder.
2. Create and edit your configuration file:

   ```sh
   cp .env.example .env
   # set BASE_IMAGE=fedora:44, DOMAIN, REALM, NETBIOS, DC_HOSTNAME,
   # ADMIN_PASSWORD, DNS_FORWARDER
   ```

   `BASE_IMAGE` selects the Fedora base image (use a supported Fedora release).
   `REALM` must be `DOMAIN` in uppercase. If you leave `ADMIN_PASSWORD` empty,
   a random password is generated on the first start.
3. Build the Fedora image and start:

   ```sh
   sudo podman-compose up -d --build
   ```

   If `podman-compose` does not find the compose file, add
   `-f docker-compose.yml`.
4. Wait until the container is healthy (60-120 seconds on the first start):

   ```sh
   sudo podman ps
   ```

   `Up ... (healthy)` means the web console and Samba are ready. The
   healthcheck has a 90 second start period.
5. Find the Administrator password:
   - If you set `ADMIN_PASSWORD` in `.env`, use that value.
   - If it was empty, read the generated password:

     ```sh
     sudo podman logs samba-ad | grep -i "Administrator password"
     ```

     The password is on the line after the text. It is also stored in the
     container at `/var/lib/samba-web/initial-admin-password.txt`.
6. Open `http://localhost:8080` and sign in as `Administrator` (see
   [Sign in](#1-sign-in)).

**Use the container**

```sh
sudo podman ps                                    # state and health
sudo podman logs -f samba-ad                      # logs
sudo podman-compose restart samba-ad              # restart Samba, web, backup
sudo podman exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status
sudo podman exec -it samba-ad bash                # shell in the container (samba-tool)
sudo podman-compose stop                          # stop, keep data
sudo podman-compose up -d                         # start again
sudo podman-compose down                          # remove container, keep data volumes
sudo podman-compose down -v                       # remove container and delete all data
sudo podman-compose up -d --build                 # apply project updates
```

- Host ports to use from this machine: `http://localhost:8080` (web
  console), `localhost:1389` (LDAP), `localhost:1636` (LDAPS),
  `localhost:1445` (SMB), `localhost:15353` (DNS) and `localhost:1088`
  (Kerberos). Change them in `.env`. See [Ports](#ports).
- The Fedora container uses the same scripts and data paths as the Docker
  container. The Fedora 44 image uses Samba 4.24 and Fedora's Python.
- Ports are published by Podman (netavark rules), not by firewalld. This is
  the same as Docker; see [Firewall configuration](#firewall-configuration).
- Other containers on the network `samba-ad-net` can use the domain. Start
  them with `--dns 172.30.0.2` (see
  [Connecting clients](#11-connecting-clients)).
- For real clients outside the host, use macvlan or host networking on a Linux
  host (see [README.md](README.md#networking-and-dns)) and open the firewall
  ports.
- Data lives in Podman volumes (`sudo podman volume ls`).
  `sudo podman-compose down` keeps the domain; `down -v` deletes it.

## Set up as a direct install (no Docker or Podman)

Use this option to install the domain controller directly on a Linux system.
The project runs as a systemd service named `samba-ad`.

**Requirements**

- A dedicated Debian 12, Ubuntu 22.04+ or Fedora Server host or virtual machine
  with root access (`sudo`). Tested with Debian 12 (Samba 4.17) and Fedora 44
  (Samba 4.24). Use a dedicated machine or VM: the install changes the host
  name, the DNS resolver and opens service ports.
- The installer checks that these TCP ports are free: 53, 88, 389, 445, 636
  and 8080 (`WEB_PORT`), and these UDP ports: 53, 88 and 464. The DC also uses
  TCP 135, 137-139, 464, 3268, 3269 and UDP 389, 137-138. See [Ports](#ports).
- Internet access on the first install to download packages.
- The installer disables IPv6 by default (`DISABLE_IPV6=true` in `.env`). Set
  `DISABLE_IPV6=false` to keep IPv6. It frees port 53 from the host resolver
  and detects the primary network interface automatically.

**Steps**

1. Copy the project folder to the host, for example `/opt/samba-ad`, and open
   a terminal in that folder.
2. Optional: edit `.env` (copy it from `.env.example` first) to set `DOMAIN`,
   `REALM`, `NETBIOS`, `DC_HOSTNAME`, `ADMIN_PASSWORD`, `DNS_FORWARDER`,
   `WEB_PORT`, `WEB_BIND` and `DISABLE_IPV6`. If `.env` does not exist, the installer creates
   it and generates a random Administrator password.
3. Run the installer as root:

   ```sh
   sudo bash scripts/install.sh
   ```

4. The installer prints a summary with the domain, the web console URL, the
   Administrator password and the log paths. Wait for
   `Status: running (Samba AD DC and web console are ready)`.
5. Open `http://<host-ip>:8080/` (or `http://127.0.0.1:8080/` on the host)
   and sign in as `Administrator` (see [Sign in](#1-sign-in)).
6. Opens the DC ports on the host firewall automatically when firewalld or ufw
   is active (see [Firewall configuration](#firewall-configuration)).

**What the installer does to the host**

1. Creates `.env` if needed and copies it to `/etc/samba-ad/samba-ad.env`
   (root only, mode 600). Generates a random Administrator password if
   `ADMIN_PASSWORD` is empty.
2. Installs packages with `scripts/install-deps.sh`: `apt-get` on Debian/Ubuntu
   or `dnf` on Fedora (Samba AD DC, tools, supervisor, Python environment).
   Packages are installed before any DNS change, so downloads use the normal
   host resolver.
3. Runs `scripts/prepare-host.sh` (direct install only): stops and disables
   the distribution Samba services (`smbd`, `nmbd`, `winbind`, `samba-ad-dc`;
   on Fedora `smb`, `nmb`, `samba`, `samba-bgqd`); disables IPv6 by default
   (`DISABLE_IPV6=true`) with `/etc/sysctl.d/90-samba-ad.conf`; stops and
   disables `systemd-resolved` (if it cannot be stopped, sets
   `DNSStubListener=no`); on Fedora Server writes
   `/etc/NetworkManager/conf.d/90-samba-ad.conf` (`dns=none`) and reloads
   NetworkManager; then checks the free TCP ports (53, 88, 389, 445, 636,
   `WEB_PORT`) and UDP ports (53, 88, 464). The error names the program that
   holds a busy port.
4. Runs `scripts/provision.sh`: detects the host IP and the primary network
   interface (`ens18`, `enp1s0` or another name, not hardcoded `eth0`) and
   sets `interfaces = lo <interface>`. On the first run it sets the host name
   to `DC_HOSTNAME`, adds `<host-ip> <DC_HOSTNAME>.<DOMAIN> <DC_HOSTNAME>` to
   `/etc/hosts`, writes `/etc/resolv.conf` with `nameserver 127.0.0.1`,
   `nameserver <host-ip>` and `search <domain>`, installs `/etc/krb5.conf` and
   creates the `svc-web` service account.
5. Writes and starts the systemd service `samba-ad`. It runs `supervisord`,
   which runs Samba, the web console, the backup scheduler and the one-shot
   `scripts/ensure-dns.sh` check. The check uses `DC_HOSTNAME` and `DOMAIN`
   from `.env` and the host IP, waits up to 180 seconds for Samba AD DNS, then
   adds or updates `<DC_HOSTNAME>` A `<host-ip>` in the AD zone. It also
   creates the reverse lookup zone for the host IP and adds or corrects the
   PTR record `<host-ip>` -> `<DC_HOSTNAME>.<DOMAIN>`. Failed attempts are
   retried by supervisord (log: `/var/log/samba-ad-dns-record.log`).
6. Runs `scripts/firewall.sh` to open the DC ports in the host firewall
   (firewalld or ufw). The web console port comes from `WEB_PORT` in `.env`;
   the AD ports are fixed by Samba. Then waits for the console and the DC and
   prints the summary.

The old files are saved as `/etc/hosts.samba-ad.bak`,
`/etc/resolv.conf.samba-ad.bak` and `/etc/samba/smb.conf.samba-ad.bak`. The
drop-ins are `/etc/sysctl.d/90-samba-ad.conf`,
`/etc/systemd/resolved.conf.d/90-samba-ad.conf` and
`/etc/NetworkManager/conf.d/90-samba-ad.conf`.

**Use the direct install**

```sh
systemctl status samba-ad                         # service state
systemctl restart samba-ad                        # restart Samba, web, backup
journalctl -u samba-ad -n 100                     # service log (supervisord)
supervisorctl -c "$PWD/supervisord.conf" status   # Samba, web, backup programs
supervisorctl -c "$PWD/supervisord.conf" restart samba
samba-tool domain info 127.0.0.1                  # directory tools work on the host
samba-tool user list
sudo bash scripts/install.sh                      # re-apply .env settings and restart
sudo bash scripts/uninstall.sh                    # remove the service, keep data
sudo bash scripts/uninstall.sh --purge            # remove the service and all domain data
```

- Ports to use on the host and for clients: 53 (DNS, TCP and UDP), 88
  (Kerberos, TCP and UDP), 135 (RPC), 137-138 (NetBIOS, UDP), 139 (NetBIOS,
  TCP), 389 (LDAP, TCP and UDP), 445 (SMB), 464 (Kerberos password change, TCP
  and UDP), 636 (LDAPS), 3268 and 3269 (Global Catalog) and 8080 (web
  console, or `WEB_PORT`). The host has no port mapping. See [Ports](#ports).
- Logs: `/var/log/samba/samba-process.log`, `/var/log/web.log`,
  `/var/log/samba-ad-backup-scheduler.log`, `/var/log/samba-ad-dns-record.log`.
- Re-running `sudo bash scripts/install.sh` is safe. It does not create a new
  domain when the existing domain is complete. It re-applies settings and
  restarts the service.
- `ADMIN_PASSWORD` is used only for the first provisioning. Change passwords
  later in the web console.

## Host DNS resolver configuration

The DC serves DNS on port 53 with Samba's internal DNS. The host that runs the
DC must use this DNS for the AD domain and must not run another DNS server on
port 53. Names outside the domain go to `DNS_FORWARDER`.

### Direct install

The installer already does this for you. After all packages are installed,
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

Check it on the host:

```sh
cat /etc/resolv.conf
getent hosts dc1.example.internal      # -> <host-ip>  dc1.example.internal dc1
hostname -f                            # -> dc1.example.internal
dig @127.0.0.1 dc1.example.internal A +short
dig @127.0.0.1 _ldap._tcp.example.internal SRV +short
dig @127.0.0.1 -x <host-ip> +short          # -> dc1.example.internal.
```

**If DNS stops working after a reboot, update or network change**, another
resolver tool probably took `/etc/resolv.conf` back. Check and fix:

```sh
systemctl status systemd-resolved     # should be inactive and disabled
ls -l /etc/resolv.conf                # should be a regular file, not a symlink
cat /etc/NetworkManager/conf.d/90-samba-ad.conf  # Fedora: should contain dns=none

# Fix (same steps as the installer):
sudo systemctl disable --now systemd-resolved
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[main]\ndns=none\n' | sudo tee /etc/NetworkManager/conf.d/90-samba-ad.conf
sudo systemctl reload NetworkManager
sudo rm -f /etc/resolv.conf           # only when it is a symlink
printf 'nameserver 127.0.0.1\nnameserver <host-ip>\nsearch <domain>\noptions timeout:2 attempts:2\n' | sudo tee /etc/resolv.conf
sudo systemctl restart samba-ad
```

**Keep systemd-resolved running (optional).** If the host needs
`systemd-resolved` for other links, stop it from listening on port 53. Keep
`/etc/resolv.conf` as a regular file with `nameserver 127.0.0.1`. The installer
sets this automatically when `systemd-resolved` cannot be stopped:

```sh
sudo mkdir -p /etc/systemd/resolved.conf.d
printf '[Resolve]\nDNSStubListener=no\n' | sudo tee /etc/systemd/resolved.conf.d/90-samba-ad.conf
sudo systemctl restart systemd-resolved
```

**NetworkManager.** The installer writes this on hosts where
`/etc/NetworkManager` exists (Fedora Server). Stop it from rewriting
`/etc/resolv.conf`:

```sh
sudo mkdir -p /etc/NetworkManager/conf.d
printf '[main]\ndns=none\n' | sudo tee /etc/NetworkManager/conf.d/90-samba-ad.conf
sudo systemctl reload NetworkManager
```

Optionally stop DHCP from sending its own DNS servers:

```sh
nmcli connection modify "<connection-name>" ipv4.ignore-auto-dns yes
nmcli connection up "<connection-name>"
```

**resolvconf package (Debian/Ubuntu).** If `resolvconf` is installed, add the
nameserver to its head file and regenerate:

```sh
echo 'nameserver 127.0.0.1' | sudo tee /etc/resolvconf/resolv.conf.d/head
sudo resolvconf -u
```

Or remove the `resolvconf` package, then run `sudo bash scripts/install.sh`
again so the installer writes `/etc/resolv.conf` directly.

**Restore the old resolver after uninstall:**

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

### Docker and Podman

No host resolver change is needed to run the container. At start the container
writes its own `/etc/resolv.conf` (`nameserver 127.0.0.1` and the container IP).
Samba answers on port 53 inside the container and forwards other names to
`DNS_FORWARDER`. This applies to Docker and Podman.

Docker's own DNS at `127.0.0.11:53` does not conflict with Samba's DNS on port
53. Docker DNS answers for container names and external names. Samba answers
on `127.0.0.1` and the container IP for the AD domain and forwards other names
to `DNS_FORWARDER`. Both worked at the same time in tests on this project.

- The DC container replaces its own `/etc/resolv.conf`, so its tools use Samba.
  Container names are not looked up from inside the DC container.
- Other containers keep Docker DNS. Give domain clients `--dns 172.30.0.2` (or
  `dns: [172.30.0.2]` in Compose).
- Use a real upstream resolver IP for `DNS_FORWARDER` (default `1.1.1.1`),
  never `127.0.0.1` or the DC's own IP.
- With `network_mode: host` there is no Docker DNS. The host resolver steps
  above apply instead.
- With Podman, container-name DNS (aardvark-dns) runs on the network gateway,
  outside the DC container, and does not conflict with Samba on port 53. The DC
  container replaces its own `/etc/resolv.conf` with Samba; give client
  containers `--dns 172.30.0.2`.

- To test DNS from the host (Docker or Podman) through the published port:

  ```sh
  nslookup -port=15353 dc1.example.internal 127.0.0.1
  dig @127.0.0.1 -p 15353 dc1.example.internal +short
  dig @127.0.0.1 -p 15353 _ldap._tcp.example.internal SRV +short
  ```

- To make a Linux Docker or Podman host use the AD DNS, point the host at the
  container IP (`172.30.0.2`), or at the LAN address when you use macvlan or
  host networking:

  ```sh
  resolvectl dns <interface> 172.30.0.2
  resolvectl domain <interface> example.internal
  resolvectl status
  ```

  With a plain `/etc/resolv.conf` (back it up first): `nameserver 172.30.0.2`
  and `search example.internal`.

- On Docker Desktop (Windows/macOS) the host cannot reach `172.30.0.2`. Use
  the port 15353 tests above. To serve DNS on port 53, use host networking on
  a Linux Docker host or use the direct install.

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
  The web console uses `WEB_PORT` (default 8080).
- A container maps the published host port to the DC port inside the container.
  The host port numbers are the defaults in `docker-compose.yml` and `.env`.
  Change them in `.env` if they are in use.
- Only the web console, DNS, Kerberos, LDAP, LDAPS and SMB are published. Port
  mapping does not let an outside client join the domain (see
  [Connecting clients](#11-connecting-clients)).
- From the host, test through the published ports: `http://localhost:8080`
  (web console), `localhost:1389` (LDAP), `localhost:1636` (LDAPS),
  `localhost:1445` (SMB), `localhost:15353` (DNS) and `localhost:1088`
  (Kerberos).

## Firewall configuration

Open only the ports that clients need. The DC listens on these ports. A direct
install uses them on the host. Docker and Podman publish the host ports in
[Ports](#ports) and add their own firewall rules.

| Port | Protocol | Service | Needed for |
| --- | --- | --- | --- |
| 53 | TCP + UDP | DNS | All clients and the DC host |
| 88 | TCP + UDP | Kerberos | Domain logon, domain join |
| 135 | TCP | RPC endpoint mapper | Windows clients, RSAT |
| 137, 138 | UDP | NetBIOS name and datagram | Network browsing, older clients (optional) |
| 139 | TCP | NetBIOS session | Older clients (optional) |
| 389 | TCP + UDP | LDAP | Web console, LDAP clients (UDP is CLDAP) |
| 445 | TCP | SMB | Group Policy, domain join, file shares |
| 464 | TCP + UDP | Kerberos password change | Client password changes |
| 636 | TCP | LDAPS | Encrypted LDAP (optional) |
| 3268, 3269 | TCP | Global Catalog | RSAT and multi-domain tools (optional) |
| 8080 | TCP | Web console (HTTP) | Administrators only |

Clients also need accurate time for Kerberos. Keep client clocks within 5
minutes of the DC.

### Direct install firewall

`scripts/install.sh` opens these ports automatically when firewalld or ufw is
active. The web console port comes from `WEB_PORT` in `.env`; the AD ports are
fixed by Samba. To apply the rules again without a full reinstall, run
`sudo bash scripts/firewall.sh`. The manual commands below do the same thing.

With ufw (Debian/Ubuntu):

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
sudo ufw allow from 192.168.1.0/24 to any port 8080 proto tcp   # web console, your admin network
sudo ufw status
```

With firewalld (Fedora Server, on by default):

```sh
sudo firewall-cmd --permanent --add-service=dns --add-service=kerberos \
    --add-service=kpasswd --add-service=ldap --add-service=ldaps \
    --add-service=samba
sudo firewall-cmd --permanent --add-port=135/tcp --add-port=3268/tcp \
    --add-port=3269/tcp --add-port=8080/tcp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

On a cloud VM, also open the ports in the cloud security group. To keep the
web console local only, set `WEB_BIND=127.0.0.1` in `.env`, re-run
`sudo bash scripts/install.sh`, and use an SSH tunnel or a TLS reverse proxy.

### Container firewall (Docker and Podman)

- Published ports (`ports:` in `docker-compose.yml`) are handled by Docker or
  Podman (netavark). They add their own firewall rules, so ufw/firewalld rules
  do not filter these ports. To keep the web console on localhost only, change
  its mapping in `docker-compose.yml` to
  `"127.0.0.1:${WEB_PORT:-8080}:8080"`.
- Default published ports for the host: 8080 web (TCP), 1389 LDAP (TCP), 1636
  LDAPS (TCP), 1445 SMB (TCP), 15353 DNS (TCP+UDP), 1088 Kerberos (TCP+UDP).
  See [Ports](#ports). Outside clients cannot join the domain through these
  ports.
- For domain-joining clients, use macvlan or host networking on a Linux Docker
  or Podman host. With host networking, open the host firewall as above. With
  macvlan, the container has its own LAN address; the host firewall usually
  does not filter it, so use your LAN firewall.
- Docker Desktop (Windows/macOS): allow TCP 8080 in Windows Defender Firewall
  (or the macOS firewall) if other machines must open the web console.

## 1. Sign in

1. Open `http://localhost:8080` (Docker or Podman) or `http://<host-ip>:8080` (direct install).
2. Enter an AD account that is a member of **Domain Admins** or **Enterprise Admins**.
   - Username: `Administrator`, or `EXAMPLE\username`, or `username@EXAMPLE.INTERNAL`
   - Password: the `ADMIN_PASSWORD` value from `.env`.
   - If `ADMIN_PASSWORD` was empty at first start, a random password was generated:
     the container prints it in the log (`docker compose logs samba-ad` or
     `sudo podman logs samba-ad`, search for "Administrator password"); the
     direct installer prints it at the end and saves it in `.env`.
3. Click **Sign in**.

The console binds to the directory with your credentials. A wrong password, a
disabled account, or a non-admin account is rejected with a message. Use
**Sign out** at the bottom of the sidebar when you finish. Sessions last up to
12 hours.

The sidebar lists every area: Dashboard, Users, Groups, Computers,
Organizational Units, DNS, Group Policy, File Shares, Domain Settings and
System. On narrow screens use the menu button to open the sidebar.

## 2. Dashboard

The Dashboard shows:

- Counts of users, groups, computers, OUs and Group Policy Objects. Click a card to open that page.
- Domain summary: domain name, NetBIOS name, Kerberos realm, DC FQDN, forest and domain functional levels, Samba version, DNS forwarders.
- Operations master roles (FSMO): all role holders for the domain and forest.
- Services: Samba AD DC and Web console state and uptime. **Restart Samba** restarts the DC process; the console keeps running.
- Backups: number of stored backups and the latest backup time.
- Quick actions: shortcuts to add a user, open DNS, or open the password policy.

## 3. Users

### Find a user

Type in the search box to filter by display name, username or email. The table
shows the name, username, email, status badges (Enabled/Disabled, Locked, Must
change password), and the container (OU) that holds the user.

### Add a user

Click **Add user** and fill in:

| Field | Notes |
| --- | --- |
| Username | Logon name, up to 20 characters: letters, digits, dots, underscores, hyphens |
| Display name | Optional; defaults to first + last name, or the username |
| First name / Last name | Optional, set `givenName` and `sn` |
| Email | Optional, set `mail` |
| Password / Confirm password | Required, at least 7 characters, must satisfy the domain password policy (complexity is on by default) |
| Organizational unit | Where the user is created; defaults to the `Users` container |
| Require password change at next sign-in | Sets `pwdLastSet = 0` so the user must change the password |
| Profile fields | Job title, department, telephone, office, description |

The user principal name is set to `<username>@<REALM>`.

### Manage a user

Click **Manage** on a row to open the user dialog:

- **Profile**: edit display name, first/last name, email, title, department,
  company, phone, mobile, office, address fields, home phone and description,
  then **Save profile**.
- **Password**: enter a new password and confirmation, optionally require a
  change at next sign-in, then **Set password**. Password changes for the
  Administrator and the console service account are blocked here.
- **Groups**: shows current groups as chips. Click `x` to remove a group. Choose
  a group in **Add to group** and click **Add to group**.
- **Account actions**: **Disable account** / **Enable account**; **Unlock
  account** appears when the account is locked.
- **Move to container**: choose an OU or container and click **Move user**.
- **Delete user**: asks for confirmation, then deletes the account. Built-in
  accounts (Administrator, Guest, krbtgt, svc-web) cannot be deleted.

Deleting a user does not delete the computer or other objects that reference
the user.

## 4. Groups

### List, create and delete

The table shows group name, scope (Global, Domain Local, Universal), type
(Security or Distribution), member count and location. Search by name or
description.

Click **Add group** to create one:

- **Group name**: logon name (`sAMAccountName`)
- **Group scope**: Global, Domain Local or Universal
- **Group type**: Security (can be used for permissions) or Distribution (email lists only)
- **Organizational unit**: where to create it
- **Display name**, **Description**, **Email**: optional

Built-in groups (Domain Admins, Domain Users, Enterprise Admins, DnsAdmins,
etc.) cannot be deleted. You can add or remove members in Domain Admins; the
console blocks removing the signed-in user from Domain Admins.

### Manage members

Click **Manage**:

- Edit display name, email and description with **Save details**.
- The **Members** table lists direct members with their type (user, computer,
  group) and a **Remove** button.
- **Add member**: choose a user, computer or group from the list and click
  **Add member**. The list excludes objects that are already members.

## 5. Computers

Computer accounts appear after a machine joins the domain, or can be created
in advance.

- **Prestage computer**: creates a computer account with `name$` as logon name
  and `name.<domain>` as DNS host name. Choose the OU (default `Computers`),
  optional description and location.
- **Manage**: view details, edit description and location, enable/disable the
  account, move it to another container, or delete it.
- Domain controllers (the DC object itself and objects under the Domain
  Controllers OU) cannot be deleted from the console.

To join a client, see [section 11](#11-connecting-clients).

## 6. Organizational units

The OU page shows a tree starting at the domain root. Expand and collapse OUs
with the arrow button. Each OU shows its description and the number of direct
child objects.

- **New OU**: enter a name, choose the parent (domain root or an existing OU), and an optional description.
- Hover an OU and use the buttons on the right:
  - `+` creates a sub-OU inside it.
  - Pencil edits the name, parent container and description. Renaming or moving an OU changes the DN of everything inside it; the console refreshes the tree.
  - Trash deletes the OU. The OU must be empty; move or delete its contents first.
- The **Domain Controllers** OU is protected from rename, move and delete.

Users, groups and computers can be placed in OUs when you create them, or moved
there with **Move**.

## 7. DNS

When the service starts, `scripts/ensure-dns.sh` runs from supervisord. It
uses `DC_HOSTNAME` and `DOMAIN` from `.env` and the host IP, waits up to 180
seconds for Samba's directory and DNS services, finds the AD zone for `DOMAIN`,
then adds or updates the host A record (`<DC_HOSTNAME>` A `<host-ip>`). It also
removes stale A records for the same name.

For reverse DNS, the script finds or creates the reverse lookup zone for the
host IP (for example `1.181.10.in-addr.arpa` for `10.181.1.219/24`) and adds
the PTR record `<host-ip>` -> `<DC_HOSTNAME>.<DOMAIN>`. If the host IP already
has a wrong PTR record (for example a `localdomain` name from DHCP), the
script replaces it. A failed attempt is retried by supervisord. The result is
in `/var/log/samba-ad-dns-record.log`. You can also create or inspect reverse
zones and PTR records on this page.

The DNS page has a zone list on the left and the selected zone's records on the
right. Above the records is the DNS forwarder setting.

### Zones

- The zones `example.internal` (your domain) and `_msdcs.example.internal` are
  created by AD and marked **AD**. They cannot be deleted here.
- **New zone** creates a new AD-integrated primary zone, for example
  `lab.example.internal`. Select it in the list to manage its records.
- **Delete zone** appears for non-AD zones and removes the zone and all its
  records.

### Records

The records table shows name (`@ (zone root)` for the apex), type, value and
TTL. SOA records are shown but not deletable; Samba maintains them.

**Add record**: choose the zone first, then click **Add record**:

| Type | Value format | Example |
| --- | --- | --- |
| A | IPv4 address | `10.0.0.25` |
| AAAA | IPv6 address | `fd00::25` |
| CNAME | Target host name | `dc1.example.internal` |
| MX | `mail-server preference` | `mail.example.internal 10` |
| TXT | Text. Spaces allowed; the console adds quoting | `v=spf1 include:example.com ~all` |
| SRV | `target port priority weight` | `dc1.example.internal 389 1 2` |
| PTR | Target host name | `dc1.example.internal` |
| NS | Name server | `dc1.example.internal` |

Record names are relative to the zone (`www`, `_ldap._tcp.dc._msdcs`) or `@`
for the zone root. Click **Delete** on a record row to remove that value. TTL
is not editable; Samba uses the default (900 seconds). Records created by AD
itself (DC locator SRV records, `dc1` A record) can be deleted, so take care to
keep the DC locator records intact.

### DNS forwarders

Edit **DNS forwarders** (space- or comma-separated addresses, for example
`1.1.1.1, 8.8.8.8`) and click **Save forwarders**. The setting is saved to
`smb.conf` and Samba restarts automatically; the page reloads when it is ready.

## 8. Group Policy

The Group Policy page lists all GPOs with GUID, linked containers, version and
actions.

- **New GPO**: creates an empty GPO with the given display name (defaults for
  the domain and Domain Controllers are already present).
- **Link**: choose a container (domain root, Computers container, or an OU),
  and optionally tick **Enforced** or **Link disabled**. Click **Link GPO**.
- Each linked container appears under **Linked to** with its option label
  (Enabled, Enforced, disabled, etc.). Click `x` on a link to unlink it.
- **Delete** removes a non-default GPO from all containers and SYSVOL. The two
  default policies are protected.

Policy settings inside a GPO (registry values, security settings, scripts,
preferences) are not edited in this console. Use the Group Policy Management
console from RSAT on Windows, connected to this domain controller, or edit the
GPO files in SYSVOL directly. New policies created here apply once policy
content is added and clients refresh policy.

## 9. File shares

The File Shares page lists SMB shares from `smb.conf`. System shares (`sysvol`,
`netlogon`, `IPC$`, `print$`) are read-only in the console.

**Add share**:

| Field | Description |
| --- | --- |
| Share name | Name clients connect to (`\\server\sharename`); letters, digits, dots, underscores, hyphens |
| Directory path | Absolute path in the container. Defaults to `/srv/samba/shares/<name>`. The directory is created if missing. Paths such as `/etc`, `/var/lib/samba` and `/` are refused |
| Comment | Text shown in share listings |
| Read only | Unchecked gives read/write |
| Browseable | Show the share in network browsing |
| Allowed users / groups | Optional `valid users` list, comma-separated: `Administrator, @'Domain Admins', EXAMPLE\jdoe`. Empty allows all authenticated users |
| Write list | Optional `write list` for read-only shares |
| Allow guest access | Sets `guest ok = yes`. Not recommended |

**Edit** updates the share section and **Delete** removes it from `smb.conf`
(the directory is kept). Changes are validated with `testparm` and reloaded
with `smbcontrol all reload-config`, so no restart is needed.

Share data is stored inside the container. The default path `/srv/samba/shares`
is the `samba-shares` volume (Podman names it `samba-ad_samba-shares`). To use
an existing host directory, mount it in `docker-compose.yml` under
`/srv/samba/shares` (or another path) and use that path for the share.

### Connect to a share

- From the container network (Docker or Podman) or a routable network:
  - Windows: `\\dc1.example.internal\projects` or `\\<DC_IP>\projects`
  - Linux: `smbclient //<DC_IP>/projects -U 'EXAMPLE\jdoe'` or mount with `cifs-utils`
- From the host only (port mapping, Docker or Podman): `smbclient //127.0.0.1/projects -p 1445 -U Administrator`
  and `smbclient -L //127.0.0.1 -p 1445 -U Administrator` to list shares.
  Windows Explorer cannot use a custom SMB port directly.

## 10. Domain settings and password policy

**Domain Settings** shows domain identity and the current password policy.
The policy form edits these AD domain attributes:

| Field | Meaning |
| --- | --- |
| Minimum password length | Characters, default 7 |
| Password history length | Number of old passwords remembered |
| Minimum password age (days) | Days before a user may change the password again; 0 disables the wait |
| Maximum password age (days) | Days until the password expires; **0 = never expires** |
| Account lockout threshold | Failed attempts before lockout; **0 = never lock out** |
| Account lockout duration (minutes) | How long the account stays locked |
| Reset lockout counter after (minutes) | Window for counting failed attempts |
| Password must meet complexity requirements | At least three of uppercase, lowercase, digits, symbols |
| Store passwords using reversible encryption | Off by default; not recommended |

Click **Save password policy**. Changes apply to new password changes
immediately. Raising the minimum length does not invalidate existing passwords
until they are changed.

## 11. Connecting clients

Clients need the DC as their DNS server and a route to its IP address. A direct
install uses the host IP. Docker and Podman use the container IP (`172.30.0.2`
by default): inside the container network this works immediately; see
[Networking and DNS](README.md#networking-and-dns) for routable network options.
Open the AD ports on the DC host firewall before you join a client (see
[Firewall configuration](#firewall-configuration)).

### Windows workstation

1. Set the client's DNS server to the DC IP (the host IP for a direct install,
   or `172.30.0.2` for the default container network) and make sure the client
   can reach the DC on ports 53, 88, 135, 389, 445, 464, 636, 3268 and 3269.
   137-138 (UDP) and 139 (TCP) are optional for NetBIOS.
2. Join from an elevated PowerShell:

   ```powershell
   Add-Computer -DomainName example.internal -Credential EXAMPLE\Administrator -Restart
   ```

   Or use **System Properties -> Change -> Domain**.
3. Sign in with an AD account: `EXAMPLE\jdoe`.
4. The computer appears under **Computers** in the console. Group policies
   linked to its OU apply after `gpupdate /force` or a restart.

### Linux client (Samba/Winbind or SSSD)

1. Set `/etc/resolv.conf` to `nameserver <DC_IP>` and `search example.internal`.
2. Copy the DC's `/etc/krb5.conf` (or set realm `EXAMPLE.INTERNAL`,
   `kdc = dc1.example.internal`, `default_ccache_name` as in Samba's generated
   file).
3. Install `samba-winbind` or `realmd` + `sssd`, set workgroup `EXAMPLE` and
   join with `net ads join -U Administrator` or `realm join example.internal`.
4. Verify with `kinit Administrator` and `wbinfo -u`.

A quick smoke test with the same image as a client container on the domain
network (with Podman, use `sudo podman run` with the same options):

```sh
docker run --rm -it --network samba-ad-net --dns 172.30.0.2 \
  --hostname member1 --cap-add SYS_ADMIN --entrypoint bash samba-ad-web:latest
# inside:
printf 'nameserver 172.30.0.2\nsearch example.internal\n' > /etc/resolv.conf
IP=$(hostname -i | awk '{print $1}'); echo "$IP member1.example.internal member1" >> /etc/hosts
cp /path/to/krb5.conf /etc/krb5.conf   # or copy from the DC container
kinit Administrator
smbclient -L //172.30.0.2 -U Administrator
samba-tool domain join example.internal MEMBER -U Administrator
net ads testjoin
```

Prefer creating the computer account with **Prestage computer** in the console
first if you want to control its OU.

## 12. System

- **Services**: state, PID and uptime for Samba AD DC and the Web console.
  **Refresh** reloads; **Restart Samba** restarts the DC (about 5-15 seconds).
- **Backups**: **Backup now** runs an online domain backup. The table lists
  backups with creation time, size and archive name. **Delete** removes a
  backup. Automatic backups run at start and every `BACKUP_INTERVAL_HOURS`
  (default 24), keeping `BACKUP_KEEP` (default 7) backups.
- **Logs**: choose Samba AD DC, Web console or Backup scheduler and the number
  of lines, then **Refresh**. Logs are read from `/var/log` on the host or in the container.

See [README.md](README.md#backups) for backup restore guidance.

## 13. Command-line equivalents

On a direct install, run these commands in the host shell. In a container, run
them inside it (`docker exec -it samba-ad bash`, or
`sudo podman exec -it samba-ad bash`). All installations run the same scripts:
`scripts/` in the project directory, copied to `/opt/samba-ad/scripts` in the
container images.

```sh
samba-tool domain info 127.0.0.1                 # domain summary
samba-tool user list                             # list users
samba-tool user create jdoe 'Str0ngPass!234'     # create a user
samba-tool group addmembers 'Domain Admins' jdoe # add to group
samba-tool dns zonelist 127.0.0.1 -U svc-web%... # DNS zones
samba-tool gpo listall -U svc-web%...            # GPOs
samba-tool domain backup online --server=127.0.0.1 --targetdir=/var/backups/samba-ad/manual -U svc-web%...
```

The service account password is in `/var/lib/samba-web/svc-web.json`
(`.password`) for root. Normal administration should use the console or
`samba-tool` as root without credentials where supported.

Service and project scripts:

```sh
# Docker
docker compose up -d --build            # build and start
docker compose ps                       # health
docker compose restart samba-ad         # restart all services
docker exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status

# Podman (Fedora container)
sudo podman-compose up -d --build       # build and start
sudo podman ps                          # health
sudo podman-compose restart samba-ad    # restart all services
sudo podman exec samba-ad supervisorctl -c /opt/samba-ad/supervisord.conf status

# Direct install (from the project directory)
sudo bash scripts/install.sh            # install, or re-apply .env and restart
sudo bash scripts/uninstall.sh          # remove the service, keep data
sudo bash scripts/uninstall.sh --purge  # remove the service and all domain data
systemctl status samba-ad
```

## 14. Troubleshooting

| Symptom | Check |
| --- | --- |
| Sign-in says "Invalid username or password" | Confirm the password and that the account is enabled. The first-start password is the `ADMIN_PASSWORD` from `.env` at the time the domain was created (or the generated password printed at first start), not a later `.env` edit |
| Sign-in says account is not a Domain Admin | The console requires Domain Admins or Enterprise Admins membership |
| Container keeps restarting during first start | Run `docker compose logs samba-ad` (Docker) or `sudo podman logs samba-ad` (Podman). Provisioning needs `cap_add: SYS_ADMIN` and a writable `/var/lib/samba` volume. If a start is interrupted, the next start resets partial data and provisions again |
| Container stays `(starting)` for 1-2 minutes | Normal on first start: the healthcheck has a 90 second start period. Wait for `(healthy)`, or check with `docker exec samba-ad samba-tool domain info 127.0.0.1` (Podman: `sudo podman exec ...`) |
| Podman: permission errors, or DNS/Samba does not start | Run Podman as root (`sudo podman-compose ...`). Rootless Podman is not supported: Samba needs `CAP_SYS_ADMIN` to write sysvol NT ACLs and writes to system data paths |
| Container unhealthy but web works | Healthcheck also runs `samba-tool domain info 127.0.0.1`; check Samba logs in **System -> Logs** |
| Direct install: service does not start | `systemctl status samba-ad`, `journalctl -u samba-ad -n 100`, and the logs in `/var/log/samba/samba-process.log` and `/var/log/web.log`. The install log names the failed step |
| Direct install: port already in use | Stop the program that uses TCP port 53, 88, 389, 445, 636 or `WEB_PORT` (or UDP port 53, 88, 464), or change `WEB_PORT` in `.env`, then run `sudo bash scripts/install.sh` again. The error names the program that holds the busy port. Keep the other DC ports in [Ports](#ports) free too. Port 53 is often held by `systemd-resolved`, `dnsmasq` or another DNS server: stop and disable it. `scripts/prepare-host.sh` stops `systemd-resolved` automatically |
| Direct install: DNS stops after a reboot or update | The host resolver was taken back (for example `systemd-resolved` is active again, `/etc/resolv.conf` is a symlink, or on Fedora NetworkManager rewrote it because `/etc/NetworkManager/conf.d/90-samba-ad.conf` is missing). See [Host DNS resolver configuration](#host-dns-resolver-configuration) and apply the fix commands |
| Direct install: `dig @127.0.0.1 dc1.example.internal` fails | Check that Samba is running (`systemctl status samba-ad`), and that `/etc/resolv.conf` has `nameserver 127.0.0.1`. Check the Samba log in **System -> Logs** |
| Clients cannot reach the DC | Open the AD ports on the DC host firewall (53, 88, 135, 389, 445, 464, 636 and others you need; see [Firewall configuration](#firewall-configuration)). From the client test `nslookup dc1.example.internal <dc-ip>` and `nc -vz <dc-ip> 445` |
| DNS forwarder change fails | The page restarts Samba and waits for LDAP; check the logs if it times out, then refresh |
| Share not visible | Check `testparm -s` inside the container and the share's `valid users`; reload happens automatically. Check the Samba log in **System -> Logs** |
| Cannot log in after changing Domain Admins | Use an account still in Domain Admins/Enterprise Admins, or reset access with `samba-tool` on the host container |
| Client cannot join domain | Client DNS must point only at the DC, and the client must reach the DC IP on AD ports. SRV records publish the container IP, not host-mapped ports (see README) |
| Web page shows an error banner | Read the message; API errors come from the directory (for example password policy, duplicate name) or from `samba-tool` (for example DNS record already exists) |
| Lost console password / service account | The service account `svc-web` is recreated with a new random password on restart if its credentials file or account is missing; the domain is untouched |

Container operations (Docker):

```sh
docker compose ps
docker compose logs --tail=100 samba-ad
docker compose restart samba-ad
docker exec -it samba-ad bash
docker compose down            # stop, keep data
docker compose down -v         # stop and delete all domain data (destructive)
```

Container operations (Podman):

```sh
sudo podman ps
sudo podman logs --tail=100 samba-ad
sudo podman-compose restart samba-ad
sudo podman exec -it samba-ad bash
sudo podman-compose down       # stop, keep data
sudo podman-compose down -v    # stop and delete all domain data (destructive)
```

Direct install operations (run from the project directory):

```sh
systemctl status samba-ad
systemctl restart samba-ad
journalctl -u samba-ad -n 100
supervisorctl -c "$PWD/supervisord.conf" status
sudo bash scripts/install.sh
sudo bash scripts/uninstall.sh           # keep data
sudo bash scripts/uninstall.sh --purge   # delete data (destructive)
```
