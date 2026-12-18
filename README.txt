Samba AD deployment scripts
===========================

Files
-----
samba-ad.conf.example  Safe template; copy to samba-ad.conf and edit locally
samba-ad.conf           Local configuration; intentionally excluded from Git

gather-baseline.sh      Captures selected host configuration and RPM inventory
setup-samba-ad.sh       Installs and provisions Samba AD
validate-samba-ad.sh    Read-only deployment health checks
remove-samba-ad.sh      Restores baseline and removes deployment-added packages
.gitignore              Excludes local configuration and logs

Configuration
-------------
1. Copy the template:
     cp samba-ad.conf.example samba-ad.conf
2. Edit samba-ad.conf with your own domain, realm, NetBIOS name, host, IP,
   interface, DNS forwarder, and state directory.
3. Keep samba-ad.conf local. It is intentionally ignored by Git.
4. Keep all scripts and samba-ad.conf in the same directory.

All scripts load environment-specific settings from samba-ad.conf. They do not
contain hard-coded domain names, NetBIOS names, hostnames, interface names, or
site IP addresses. The validator compares the running system against values
loaded from that same file.

Deployment
----------
Run setup as root:
     sudo ./setup-samba-ad.sh

The setup script creates a baseline before changing the host. Do not delete or
modify the state directory while deployment or rollback is in progress.

Rollback
--------
Run:
     sudo ./remove-samba-ad.sh

Rollback requires a complete baseline created by gather-baseline.sh/setup.
It refuses to guess if the baseline or exact deployment package manifest is
missing. It removes only packages recorded as newly installed by that setup,
restores captured configuration and verifies the package inventory before
removing the state directory.

IMPORTANT: If the baseline has already been deleted, this rollback script
cannot reconstruct the pre-deployment host configuration. Do not run it in
that state. Restore the machine using a separate backup or perform manual
recovery based on known pre-deployment settings.

Privacy and Git
---------------
Commit samba-ad.conf.example, never samba-ad.conf. Before pushing, inspect
`git status --ignored`, `git diff --cached`, and `git ls-files` to confirm that
samba-ad.conf, logs, backups, and state files are not staged or tracked.

Scope
-----
The baseline is a targeted configuration and package inventory backup, not a
full filesystem image. It cannot restore arbitrary files or undo unrelated
changes made after baseline capture.
