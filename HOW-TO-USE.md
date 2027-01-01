# How to Use Samba AD (Direct Install)

This guide shows how to install and start the domain controller directly on a
Linux host, how to configure host DNS and the firewall, and how to use the web
console. For the full reference (architecture, configuration variables, backup
and restore), read [README.md](README.md).

**Ports at a glance**

- Host ports: 53 DNS (TCP and UDP), 88 Kerberos (TCP and UDP), 135 RPC
  endpoint mapper, 137-138 NetBIOS (UDP), 139 NetBIOS (TCP), 389 LDAP (TCP
  and UDP), 445 SMB, 464 Kerberos password change (TCP and UDP), 636 LDAPS,
  3268 and 3269 Global Catalog, 49152-65535 RPC dynamic (TCP), 8080 web
  console.
- The full table is in [Ports](#ports).

## Set up as a direct install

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
3. Runs `scripts/prepare-host.sh`: stops and disables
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
  console, or `WEB_PORT`). See [Ports](#ports).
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

The installer does this for you. After all packages are installed,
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

## Ports

These are the ports that the domain controller listens on on the host.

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
- Samba uses TCP 135 for the RPC endpoint mapper and TCP 49152-65535 for the
  RPC services (LSA, SAM, Netlogon and others). `smb.conf` sets
  `rpc server dynamic port range = 49152-65535`.
- Clients and the host use these ports directly.

## Firewall configuration

Open only the ports that clients need. The DC listens on these ports on the
host.

| Port | Protocol | Service | Needed for |
| --- | --- | --- | --- |
| 53 | TCP + UDP | DNS | All clients and the DC host |
| 88 | TCP + UDP | Kerberos | Domain logon, domain join |
| 135 | TCP | RPC endpoint mapper | Windows clients, RSAT |
| 49152-65535 | TCP | RPC dynamic ports | RPC services (LSA, SAM, Netlogon, GPO, RSAT) after port 135 |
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

### Automatic firewall setup

`scripts/install.sh` opens these ports automatically when firewalld or ufw is
active. The web console port comes from `WEB_PORT` in `.env`; the AD ports and
the dynamic RPC range (TCP 49152-65535) are fixed by Samba. To apply the rules
again without a full reinstall, run `sudo bash scripts/firewall.sh`. The manual
commands below do the same thing.

With ufw (Debian/Ubuntu):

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
sudo ufw allow from 192.168.1.0/24 to any port 8080 proto tcp   # web console, your admin network
sudo ufw status
```

With firewalld (Fedora Server, on by default):

```sh
sudo firewall-cmd --permanent --add-service=dns --add-service=kerberos \
    --add-service=kpasswd --add-service=ldap --add-service=ldaps \
    --add-service=samba
sudo firewall-cmd --permanent --add-port=135/tcp \
    --add-port=49152-65535/tcp --add-port=3268/tcp \
    --add-port=3269/tcp --add-port=8080/tcp
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

On a cloud VM, also open the ports in the cloud security group. To keep the
web console local only, set `WEB_BIND=127.0.0.1` in `.env`, re-run
`sudo bash scripts/install.sh`, and use an SSH tunnel or a TLS reverse proxy.

## 1. Sign in

1. Open `http://<host-ip>:8080` (or `http://127.0.0.1:8080` on the host).
2. Enter an AD account that is a member of **Domain Admins** or **Enterprise Admins**.
   - Username: `Administrator`, or `EXAMPLE\username`, or `username@EXAMPLE.INTERNAL`
   - Password: the `ADMIN_PASSWORD` value from `.env`.
   - If `ADMIN_PASSWORD` was empty at first install, a random password was
     generated: the installer prints it at the end and saves it in `.env`.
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
| User cannot change password | Denies the Change Password right to the user and Everyone, like RSAT. Cannot be combined with the option above |
| Password never expires | Sets the `DONT_EXPIRE_PASSWORD` account flag |
| Account is disabled | Creates the account disabled; enable it later |
| Profile fields | Job title, department, telephone, office, description |

The user principal name is set to `<username>@<REALM>`.

### Manage a user

Click **Manage** on a row to open the user dialog. It has tabs like the RSAT
Active Directory Users and Computers properties dialog:

- **General**: first name, initials, last name, display name, email,
  description, office, telephone and web page. Click **Save profile**.
- **Address**: street, P.O. Box, city, state/province, zip/postal code,
  country/region code and name. Click **Save profile**.
- **Account**: user logon name (UPN and pre-Windows 2000 name), account options
  (user must change password at next logon, user cannot change password,
  password never expires, store password using reversible encryption, account
  is disabled, smart card required, sensitive and cannot be delegated, use only
  Kerberos DES, AES 128, AES 256, do not require Kerberos preauthentication),
  account expiry date, **Log on to** computer names and a **Logon hours** grid
  (UTC). Click **Save account settings**.
- **Profile**: profile path, logon script, home folder path and home drive
  letter. Click **Save profile**.
- **Telephones**: home, pager, mobile, fax, IP phone and notes. Click **Save
  profile**.
- **Organization**: job title, department, company, manager (choose another
  user) and direct reports (read-only list of users whose manager is this
  user). Click **Save profile**.
- **Member Of**: current groups as chips. The primary group has a **Primary**
  tag and cannot be removed here. Click `x` to remove another group; choose a
  group in **Add to group** and click **Add to group**. To change the primary
  group, choose one of the user's other groups in **Set primary group** and
  click **Set primary group**.
- **Dial-in**: network access permission (Allow access, Deny access, Control
  access through NPS Network Policy). The value is stored in AD; this setup
  does not include an NPS/RADIUS server.
- **Password**: enter a new password and confirmation, optionally require a
  change at next sign-in, then **Set password**. Password changes for the
  Administrator and the console service account are blocked here.

Below the tabs:

- **Account actions**: **Disable account** / **Enable account**; **Unlock
  account** appears when the account is locked.
- **Move to container**: choose an OU or container and click **Move user**.
- **Delete user**: asks for confirmation, then deletes the account. Built-in
  accounts (Administrator, Guest, krbtgt, svc-web) cannot be deleted.

Deleting a user does not delete the computer or other objects that reference
the user.

The **User cannot change password** option is stored as two deny access
control entries on the user object, as in RSAT: the Change Password extended
right is denied to the user (SELF) and to Everyone. The console reads and
writes these entries with the Samba Python modules.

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
- **Display name**, **Description**, **Email**, **Notes**: optional

Built-in groups (Domain Admins, Domain Users, Enterprise Admins, DnsAdmins,
etc.) cannot be deleted. You can add or remove members in Domain Admins; the
console blocks removing the signed-in user from Domain Admins.

### Manage members

Click **Manage**:

- Edit display name, email, description, notes and **Managed by** (a user,
  group or computer) with **Save details**.
- The **Members** table lists direct members with their type (user, computer,
  group) and a **Remove** button.
- **Add member**: choose a user, computer or group from the list and click
  **Add member**. The list excludes objects that are already members.
- **Member Of**: shows the groups that contain this group as chips. Click `x`
  to remove the group from a parent group. Choose another group in **Add to
  group** and click **Add to group** to nest this group in it.

## 5. Computers

Computer accounts appear after a machine joins the domain, or can be created
in advance.

- **Prestage computer**: creates a computer account with `name$` as logon name
  and `name.<domain>` as DNS host name. Choose the OU (default `Computers`),
  optional description, location, operating system and operating system
  version.
- **Manage**: tabs like RSAT:
  - **General**: description, location and **Managed by**.
  - **Operating System**: operating system and version (usually filled in when
    the computer joins; editable here).
  - **Member Of**: groups that contain the computer, with add and remove.
  - **Delegation**: trust the computer for delegation to any service (Kerberos
    only), and account is sensitive and cannot be delegated.
  - **Actions**: enable/disable the account, move it to another container, or
    delete it.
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
| Directory path | Absolute path on the host. Defaults to `/srv/samba/shares/<name>`. The directory is created if missing. Paths such as `/etc`, `/var/lib/samba` and `/` are refused |
| Comment | Text shown in share listings |
| Read only | Unchecked gives read/write |
| Browseable | Show the share in network browsing |
| Allowed users / groups | Optional `valid users` list, comma-separated: `Administrator, @'Domain Admins', EXAMPLE\jdoe`. Empty allows all authenticated users |
| Write list | Optional `write list` for read-only shares |
| Allow guest access | Sets `guest ok = yes`. Not recommended |

**Edit** updates the share section and **Delete** removes it from `smb.conf`
(the directory is kept). Changes are validated with `testparm` and reloaded
with `smbcontrol all reload-config`, so no restart is needed.

Share data is stored on the host in `/srv/samba/shares`.

### Connect to a share

- Windows: `\\dc1.example.internal\projects` or `\\<host-ip>\projects`
- Linux: `smbclient //<host-ip>/projects -U 'EXAMPLE\jdoe'` or mount with `cifs-utils`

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

Clients need the DC as their DNS server and a route to its IP address. The DC
uses the host IP. Open the AD ports on the DC host firewall before you join a
client (see [Firewall configuration](#firewall-configuration)).

### Windows workstation

1. Set the client's DNS server to the DC host IP and make sure the client can
   reach the DC on ports 53, 88, 135, 389, 445, 464, 636, 3268 and 3269,
   and on ports 49152-65535 (TCP, RPC dynamic). 137-138 (UDP) and 139 (TCP)
   are optional for NetBIOS.
2. Join from an elevated PowerShell:

   ```powershell
   Add-Computer -DomainName example.internal -Credential EXAMPLE\Administrator -Restart
   ```

   Or use **System Properties -> Change -> Domain**.
3. Sign in with an AD account: `EXAMPLE\jdoe`.
4. The computer appears under **Computers** in the console. Group policies
   linked to its OU apply after `gpupdate /force` or a restart.

### Linux client (Samba/Winbind or SSSD)

1. Set `/etc/resolv.conf` to `nameserver <host-ip>` and `search example.internal`.
2. Copy the DC's `/etc/krb5.conf` (or set realm `EXAMPLE.INTERNAL`,
   `kdc = dc1.example.internal`, `default_ccache_name` as in Samba's generated
   file).
3. Install `samba-winbind` or `realmd` + `sssd`, set workgroup `EXAMPLE` and
   join with `net ads join -U Administrator` or `realm join example.internal`.
4. Verify with `kinit Administrator` and `wbinfo -u`.

Prefer creating the computer account with **Prestage computer** in the console
first if you want to control its OU.

## 12. System

- **Services**: state, PID and uptime for Samba AD DC and the Web console.
  **Refresh** reloads; **Restart Samba** restarts the DC (about 5-15 seconds).
- **Backups**: **Backup now** runs an online domain backup. The table lists
  backups with creation time, size and archive name. **Delete** removes a
  backup. Automatic backups run at start and every `BACKUP_INTERVAL_HOURS`
  (default 24), keeping `BACKUP_KEEP` (default 7) backups.
- **Web console update**: the console watches the git repository for changes
  in `web/` and `requirements.txt` (at start and every 15 minutes). When an
  update is available, the System item shows an **Update** badge and this card
  lists the new commits. **Check now** checks immediately. **Update web
  console** backs up the current files, applies only web console files, and
  restarts only the web console; Samba and the domain data keep running. The
  Samba AD code base is not changed.
- **Logs**: choose Samba AD DC, Web console or Backup scheduler and the number
  of lines, then **Refresh**. Logs are read from `/var/log` on the host.

See [README.md](README.md#backups) for backup restore guidance, and
[README.md](README.md#web-console-updates) for update details.

## 13. Command-line equivalents

Run these commands in the host shell. The scripts are in the project directory.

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

Service and project scripts (from the project directory):

```sh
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
| Direct install: service does not start | `systemctl status samba-ad`, `journalctl -u samba-ad -n 100`, and the logs in `/var/log/samba/samba-process.log` and `/var/log/web.log`. The install log names the failed step |
| Direct install: port already in use | Stop the program that uses TCP port 53, 88, 389, 445, 636 or `WEB_PORT` (or UDP port 53, 88, 464), or change `WEB_PORT` in `.env`, then run `sudo bash scripts/install.sh` again. The error names the program that holds the busy port. Keep the other DC ports in [Ports](#ports) free too. Port 53 is often held by `systemd-resolved`, `dnsmasq` or another DNS server: stop and disable it. `scripts/prepare-host.sh` stops `systemd-resolved` automatically |
| Direct install: DNS stops after a reboot or update | The host resolver was taken back (for example `systemd-resolved` is active again, `/etc/resolv.conf` is a symlink, or on Fedora NetworkManager rewrote it because `/etc/NetworkManager/conf.d/90-samba-ad.conf` is missing). See [Host DNS resolver configuration](#host-dns-resolver-configuration) and apply the fix commands |
| Direct install: `dig @127.0.0.1 dc1.example.internal` fails | Check that Samba is running (`systemctl status samba-ad`), and that `/etc/resolv.conf` has `nameserver 127.0.0.1`. Check the Samba log in **System -> Logs** |
| Clients cannot reach the DC | Open the AD ports on the DC host firewall (53, 88, 135, 389, 445, 464, 636, 49152-65535 and others you need; see [Firewall configuration](#firewall-configuration)). From the client test `nslookup dc1.example.internal <dc-ip>` and `nc -vz <dc-ip> 445` |
| RPC errors from clients (for example "RPC server is unavailable") | Open TCP port 135 and the dynamic RPC range 49152-65535 on the DC host firewall. Samba uses this range for RPC services after the client asks the endpoint mapper on port 135. Re-run `sudo bash scripts/firewall.sh` |
| DNS forwarder change fails | The page restarts Samba and waits for LDAP; check the logs if it times out, then refresh |
| Share not visible | Check `testparm -s` on the host and the share's `valid users`; reload happens automatically. Check the Samba log in **System -> Logs** |
| Cannot log in after changing Domain Admins | Use an account still in Domain Admins/Enterprise Admins, or reset access with `samba-tool` on the host |
| Client cannot join domain | Client DNS must point only at the DC, and the client must reach the DC host IP on the AD ports |
| Web page shows an error banner | Read the message; API errors come from the directory (for example password policy, duplicate name) or from `samba-tool` (for example DNS record already exists) |
| Lost console password / service account | The service account `svc-web` is recreated with a new random password on restart if its credentials file or account is missing; the domain is untouched |
| Web console update says it is not available | The project must be a git checkout with an `origin` remote and network access. Check `git -C /opt/samba-ad remote -v` on the host. The card shows the git error |
| Web console update is blocked | Local changes to `web/` or `requirements.txt` conflict with the update. Commit or revert them (`git status -- web requirements.txt`), then check again |
| "User cannot change password" fails | The helper uses the Samba Python modules from `/usr/bin/python3`. Check `sudo /usr/bin/python3 -c "import samba"` on the host |

Service operations (run from the project directory):

```sh
systemctl status samba-ad
systemctl restart samba-ad
journalctl -u samba-ad -n 100
supervisorctl -c "$PWD/supervisord.conf" status
sudo bash scripts/install.sh
sudo bash scripts/uninstall.sh           # keep data
sudo bash scripts/uninstall.sh --purge   # delete data (destructive)
```
