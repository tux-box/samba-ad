"""Samba AD web console backend.

Flask application that exposes a JSON API for managing a Samba AD domain:
users, groups, computers, organizational units, DNS, Group Policy Objects,
SMB shares, password policy, system services, logs and backups.
"""
import base64
import concurrent.futures
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import time
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

import ldap3
from flask import Flask, g, jsonify, redirect, render_template, request, session, url_for
from ldap3 import (
    ALL,
    BASE,
    LEVEL,
    MODIFY_ADD,
    MODIFY_DELETE,
    MODIFY_REPLACE,
    NONE,
    SIMPLE,
    SUBTREE,
    Connection,
    Server,
)
from ldap3.core.exceptions import LDAPException
from ldap3.utils.conv import escape_filter_chars
from ldap3.utils.dn import escape_rdn

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------
DOMAIN = os.environ.get("DOMAIN", "example.internal").lower()
REALM = os.environ.get("REALM", DOMAIN.upper())
NETBIOS = os.environ.get("NETBIOS", DOMAIN.split(".")[0].upper())
DC_HOSTNAME = os.environ.get("DC_HOSTNAME", "dc1")
FQDN = f"{DC_HOSTNAME}.{DOMAIN}"
BASE_DN = ",".join(f"DC={part}" for part in DOMAIN.split("."))
USERS_DN = f"CN=Users,{BASE_DN}"
COMPUTERS_DN = f"CN=Computers,{BASE_DN}"
DOMAIN_ADMINS_DN = f"CN=Domain Admins,CN=Users,{BASE_DN}"
WEB_DATA_DIR = Path(os.environ.get("WEB_DATA_DIR", "/var/lib/samba-web"))
CREDS_FILE = WEB_DATA_DIR / "svc-web.json"
SECRET_FILE = WEB_DATA_DIR / "secret_key"
SMB_CONF = Path("/etc/samba/smb.conf")
BACKUP_ROOT = Path("/var/backups/samba-ad")
SMB_SHARES_ROOT = Path("/srv/samba/shares")
SUPERVISOR_CONF = os.environ.get("SUPERVISOR_CONF") or str(
    Path(os.environ.get("SAMBA_AD_PROJECT", "/opt/samba-ad")) / "supervisord.conf"
)
LDAPI_URL = "ldapi://%2Fvar%2Flib%2Fsamba%2Fprivate%2Fldapi"
SVC_USERNAME = "svc-web"
SVC_DN = f"CN={SVC_USERNAME},{USERS_DN}"

SYSTEM_SHARES = {"ipc$", "netlogon", "sysvol", "print$"}
PROTECTED_USERS = {"administrator", "svc-web", "krbtgt"}
PROTECTED_GROUPS = {
    "domain admins",
    "domain users",
    "domain computers",
    "domain controllers",
    "domain guests",
    "enterprise admins",
    "schema admins",
    "group policy creator owners",
    "dnsadmins",
    "dnsupdateproxy",
    "read-only domain controllers",
    "protected users",
    "allowed rodc password replication group",
    "denied rodc password replication group",
    "ras and ias servers",
}
PROTECTED_GPO_GUIDS = {
    "31b2f340-016d-11d2-945f-00c04fb984f9",  # Default Domain Policy
    "6ac1786c-016f-11d2-945f-00c04fb984f9",  # Default Domain Controllers Policy
}
PROTECTED_OU_NAMES = {"domain controllers"}

DNS_RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "SRV", "PTR", "NS"]

USER_EDIT_FIELDS = [
    "displayName",
    "givenName",
    "sn",
    "mail",
    "title",
    "department",
    "telephoneNumber",
    "mobile",
    "description",
    "company",
    "physicalDeliveryOfficeName",
    "streetAddress",
    "l",
    "st",
    "postalCode",
    "homePhone",
]

# ---------------------------------------------------------------------------
# Flask application
# ---------------------------------------------------------------------------
app = Flask(__name__, static_folder="static", template_folder="templates")


def _load_secret():
    env_secret = os.environ.get("SECRET_KEY")
    if env_secret:
        return env_secret
    try:
        value = SECRET_FILE.read_text().strip()
        if value:
            return value
    except OSError:
        pass
    value = secrets.token_hex(48)
    try:
        SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
        SECRET_FILE.write_text(value)
        SECRET_FILE.chmod(0o600)
    except OSError:
        pass
    return value


app.secret_key = _load_secret()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
    MAX_CONTENT_LENGTH=2 * 1024 * 1024,
)


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
def enc(dn):
    return base64.urlsafe_b64encode(dn.encode("utf-8")).decode("ascii").rstrip("=")


def dec(token):
    try:
        return base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)).decode("utf-8")
    except Exception:
        raise ApiError("Invalid object identifier.", 400)


def first(entry, key, default=""):
    value = entry.get(key)
    if isinstance(value, list):
        return value[0] if value else default
    return default if value is None else value


def as_list(entry, key):
    value = entry.get(key)
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def split_dn(dn):
    """Split a DN into (first RDN text, parent DN) without re-escaping."""
    escaped = False
    for i, ch in enumerate(dn):
        if escaped:
            escaped = False
            continue
        if ch == "\\":
            escaped = True
            continue
        if ch == ",":
            return dn[:i].strip(), dn[i + 1:].strip()
    return dn.strip(), ""


def to_iso(value):
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    if isinstance(value, (int, float)) and value > 0:
        try:
            seconds = value / 10_000_000 - 11644473600
            if seconds > 0:
                return datetime.fromtimestamp(seconds, tz=timezone.utc).isoformat()
        except (OverflowError, OSError, ValueError):
            pass
    return None


def number(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def ldap_error_text(conn, fallback="Directory operation failed."):
    result = getattr(conn, "result", None) or {}
    desc = result.get("description") or ""
    msg = result.get("message") or ""
    text = " - ".join(part for part in (desc, msg) if part)
    if not text:
        return fallback
    text = re.sub(r"^[0-9A-Fa-f]{8}:\s*", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text or fallback


def ldap_fail(conn, fallback="Directory operation failed."):
    code = (getattr(conn, "result", None) or {}).get("result")
    status = 409 if code == 68 else 400
    raise ApiError(ldap_error_text(conn, fallback), status)


def _lookup_svc_dn():
    try:
        proc = subprocess.run(
            ["samba-tool", "user", "show", SVC_USERNAME], capture_output=True, text=True, timeout=20
        )
        for line in proc.stdout.splitlines():
            if line.lower().startswith("dn:"):
                return line.split(":", 1)[1].strip()
    except Exception:  # noqa: BLE001
        return None
    return None


def svc_creds():
    try:
        data = json.loads(CREDS_FILE.read_text())
        dn = data.get("dn") or _lookup_svc_dn() or SVC_DN
        return {"username": data["username"], "password": data["password"], "dn": dn}
    except Exception:
        raise ApiError("Web console service credentials are not available.", 500)


def _connect_ldap():
    creds = svc_creds()
    errors = []
    for url in (LDAPI_URL, "ldap://127.0.0.1"):
        try:
            server = Server(url, get_info=ALL)
            conn = Connection(
                server,
                user=creds["dn"],
                password=creds["password"],
                authentication=SIMPLE,
                auto_bind=True,
                receive_timeout=60,
                raise_exceptions=False,
            )
            if conn.bound:
                return conn
            errors.append(f"{url}: {ldap_error_text(conn)}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{url}: {exc}")
    raise ApiError("Cannot connect to the AD directory service. " + " | ".join(errors), 503)


def get_ldap():
    conn = g.get("ldap")
    if conn is None or not getattr(conn, "bound", False):
        conn = _connect_ldap()
        g.ldap = conn
    return conn


@app.teardown_appcontext
def _close_ldap(_exc):
    conn = g.pop("ldap", None)
    if conn is not None:
        try:
            conn.unbind()
        except Exception:  # noqa: BLE001
            pass


def ldap_search(conn, base, filt, attrs, scope=SUBTREE):
    try:
        ok = conn.search(base, filt, search_scope=scope, attributes=attrs, size_limit=0)
    except LDAPException as exc:
        raise ApiError(str(exc))
    if not ok:
        ldap_fail(conn)
    results = []
    for entry in conn.entries:
        item = {"dn": entry.entry_dn}
        values = entry.entry_attributes_as_dict
        for key, value in values.items():
            item[key] = value if isinstance(value, list) else [value]
        results.append(item)
    return results


def ldap_get(conn, dn, attrs):
    try:
        ok = conn.search(dn, "(objectClass=*)", search_scope=BASE, attributes=attrs, size_limit=1)
    except LDAPException:
        return None
    if not ok:
        code = (conn.result or {}).get("result")
        if code in (32, 34):  # noSuchObject / invalidDNSyntax
            return None
        ldap_fail(conn)
    entries = list(conn.entries)
    if not entries:
        return None
    entry = entries[0]
    item = {"dn": entry.entry_dn}
    for key, value in entry.entry_attributes_as_dict.items():
        item[key] = value if isinstance(value, list) else [value]
    return item


def ldap_add(conn, dn, object_class, attributes, fallback="Could not create the object."):
    if not conn.add(dn, object_class, attributes):
        ldap_fail(conn, fallback)


def ldap_modify(conn, dn, changes, fallback="Could not update the object."):
    if not changes:
        return
    if not conn.modify(dn, changes):
        ldap_fail(conn, fallback)


def ldap_delete(conn, dn, fallback="Could not delete the object."):
    if not conn.delete(dn):
        ldap_fail(conn, fallback)


def ldap_move(conn, dn, new_parent=None, new_rdn=None, fallback="Could not move the object."):
    first_rdn, current_parent = split_dn(dn)
    rdn = new_rdn or first_rdn
    superior = new_parent if new_parent is not None else current_parent
    ok = conn.modify_dn(dn, rdn, new_superior=superior)
    if not ok:
        ldap_fail(conn, fallback)
    new_dn = f"{rdn},{superior}" if superior else rdn
    return new_dn


def valid_parent(conn, parent_dn, allow_domain=False):
    if allow_domain and parent_dn.lower() == BASE_DN.lower():
        return
    entry = ldap_get(conn, parent_dn, ["distinguishedName", "objectClass"])
    if not entry:
        raise ApiError("Target container was not found.", 404)
    classes = {str(c).lower() for c in as_list(entry, "objectClass")}
    if "organizationalunit" in classes or "container" in classes:
        return
    raise ApiError("The target is not an organizational unit or container.")


def samba_tool(args, use_creds=False, timeout=90):
    cmd = ["samba-tool", *args]
    if use_creds:
        creds = svc_creds()
        cmd += ["-U", f"{creds['username']}%{creds['password']}"]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ApiError("The Samba command timed out.", 504)
    except FileNotFoundError:
        raise ApiError("samba-tool is not installed in the container.", 500)
    if proc.returncode != 0:
        raise ApiError(_tool_error_text(proc), 400)
    return proc


def _tool_error_text(proc):
    lines = [line.strip() for line in ((proc.stderr or "") + "\n" + (proc.stdout or "")).splitlines() if line.strip()]
    for line in reversed(lines):
        if line.startswith("ERROR"):
            text = re.sub(r"^ERROR(\(runtime\))?:\s*", "", line)
            if text.startswith("uncaught exception"):
                continue
            return text[:500]
    if lines:
        return lines[-1][:500]
    return "Samba command failed."


def read_json():
    data = request.get_json(silent=True)
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON object.")
    return data


def require_str(data, key, label=None, max_len=256):
    value = data.get(key)
    if value is None or str(value).strip() == "":
        raise ApiError(f"{label or key} is required.")
    value = str(value).strip()
    if len(value) > max_len:
        raise ApiError(f"{label or key} is too long (maximum {max_len} characters).")
    return value


def optional_str(data, key, max_len=512):
    if key not in data or data.get(key) is None:
        return None
    value = str(data[key]).strip()
    if len(value) > max_len:
        raise ApiError(f"{key} is too long (maximum {max_len} characters).")
    return value


def api(rule, methods=("GET",), auth=True):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            if auth and not session.get("user_dn"):
                return jsonify(ok=False, error="Authentication required."), 401
            try:
                result = fn(*args, **kwargs)
                if isinstance(result, tuple):
                    return result
                return jsonify(ok=True, data=result)
            except ApiError as exc:
                return jsonify(ok=False, error=str(exc)), exc.status
            except LDAPException as exc:
                return jsonify(ok=False, error=str(exc)), 400
            except Exception as exc:  # noqa: BLE001
                app.logger.exception("Unhandled API error")
                return jsonify(ok=False, error=f"Unexpected error: {exc}"), 500

        app.add_url_rule(rule, f"{fn.__name__}_{wrapper.__hash__()}", wrapper, methods=list(methods))
        return wrapper

    return decorator


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------
def _lookup_user_for_login(conn, username):
    name = username.strip()
    if "\\" in name:
        name = name.split("\\", 1)[1]
    if "@" in name:
        name = name.split("@", 1)[0]
    found = ldap_search(
        conn,
        BASE_DN,
        f"(&(objectClass=user)(sAMAccountName={escape_filter_chars(name)}))",
        ["sAMAccountName", "displayName", "cn", "userAccountControl", "distinguishedName"],
    )
    return found[0] if found else None


def _bind_check(user_dn, password):
    for url in (LDAPI_URL, "ldap://127.0.0.1"):
        try:
            conn = Connection(
                Server(url, get_info=NONE),
                user=user_dn,
                password=password,
                authentication=SIMPLE,
                auto_bind=False,
                receive_timeout=15,
                raise_exceptions=False,
            )
            if conn.bind():
                conn.unbind()
                return True
        except Exception:  # noqa: BLE001
            continue
    return False


def _is_domain_admin(conn, user_dn):
    groups = ldap_search(conn, BASE_DN, "(objectClass=group)", ["distinguishedName", "member"])
    membership = {}
    for group in groups:
        members = {str(m).lower() for m in as_list(group, "member")}
        membership[group["dn"].lower()] = members
    target = user_dn.lower()
    admins = DOMAIN_ADMINS_DN.lower()
    enterprise_admins = f"CN=Enterprise Admins,CN=Users,{BASE_DN}".lower()
    stack = [g for g, members in membership.items() if target in members]
    visited = set()
    while stack:
        group = stack.pop()
        if group in (admins, enterprise_admins):
            return True
        if group in visited:
            continue
        visited.add(group)
        for other, members in membership.items():
            if group in members and other not in visited:
                stack.append(other)
    return False


@app.route("/login")
def login_page():
    if session.get("user_dn"):
        return redirect(url_for("index"))
    return render_template("login.html", domain=DOMAIN, netbios=NETBIOS, realm=REALM)


@app.route("/")
def index():
    if not session.get("user_dn"):
        return redirect(url_for("login_page"))
    return render_template(
        "index.html",
        domain=DOMAIN,
        realm=REALM,
        netbios=NETBIOS,
        user=session.get("display_name") or session.get("username"),
    )


@api("/api/login", methods=("POST",), auth=False)
def api_login():
    data = read_json()
    username = require_str(data, "username", "Username", 256)
    password = data.get("password")
    if not isinstance(password, str) or password == "":
        raise ApiError("Password is required.", 400)
    conn = get_ldap()
    user = _lookup_user_for_login(conn, username)
    if not user:
        raise ApiError("Invalid username or password.", 401)
    if number(first(user, "userAccountControl", "0")) & 2:
        raise ApiError("This account is disabled.", 403)
    if not _bind_check(user["dn"], password):
        raise ApiError("Invalid username or password.", 401)
    if not _is_domain_admin(conn, user["dn"]):
        raise ApiError("This console requires membership in Domain Admins or Enterprise Admins.", 403)
    session.clear()
    session.permanent = True
    session["user_dn"] = user["dn"]
    session["username"] = first(user, "sAMAccountName")
    session["display_name"] = first(user, "displayName") or first(user, "cn") or first(user, "sAMAccountName")
    return {
        "username": session["username"],
        "displayName": session["display_name"],
        "dn": user["dn"],
    }


@api("/api/logout", methods=("POST",), auth=False)
def api_logout():
    session.clear()
    return {"ok": True}


@api("/api/me")
def api_me():
    return {
        "username": session.get("username"),
        "displayName": session.get("display_name"),
        "dn": session.get("user_dn"),
    }


# ---------------------------------------------------------------------------
# Domain overview
# ---------------------------------------------------------------------------
FUNCTIONAL_LEVELS = {
    0: "Windows Server 2000",
    1: "Windows Server 2003",
    2: "Windows Server 2008",
    3: "Windows Server 2008 R2",
    4: "Windows Server 2012",
    5: "Windows Server 2012 R2",
    6: "Windows Server 2016",
    7: "Windows Server 2025",
}

FSMO_ROLES = {
    "SchemaMasterRole": "Schema Master",
    "InfrastructureMasterRole": "Infrastructure Master",
    "RidAllocationMasterRole": "RID Master",
    "PdcEmulationMasterRole": "PDC Emulator",
    "DomainNamingMasterRole": "Domain Naming Master",
    "DomainDnsZonesMasterRole": "Domain DNS Zones Master",
    "ForestDnsZonesMasterRole": "Forest DNS Zones Master",
}


def _smb_global():
    settings = {}
    if not SMB_CONF.exists():
        return settings
    in_global = False
    for line in SMB_CONF.read_text().splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            in_global = stripped[1:-1].strip().lower() == "global"
            continue
        if in_global and stripped and not stripped.startswith(("#", ";")) and "=" in stripped:
            key, value = stripped.split("=", 1)
            settings[key.strip().lower()] = value.strip()
    return settings


def _run_lite(args, timeout=30):
    try:
        proc = subprocess.run(args, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, proc.stdout, proc.stderr
    except Exception as exc:  # noqa: BLE001
        return 1, "", str(exc)


def _fsmo_roles():
    rc, out, _ = _run_lite(["samba-tool", "fsmo", "show"], timeout=30)
    roles = []
    if rc != 0:
        return roles
    for line in out.splitlines():
        if ":" not in line:
            continue
        role_key, owner = line.split(":", 1)
        role_key = re.sub(r"\s+owner$", "", role_key.strip())
        owner = owner.strip()
        server = ""
        match = re.search(r"CN=NTDS Settings,CN=([^,]+)", owner, re.I)
        if match:
            server = match.group(1)
        roles.append({
            "key": role_key,
            "role": FSMO_ROLES.get(role_key, role_key),
            "owner": owner,
            "server": server,
        })
    return roles


def _domain_levels():
    levels = {"forest": "", "domain": ""}
    rc, out, _ = _run_lite(["samba-tool", "domain", "level", "show"], timeout=30)
    if rc == 0:
        match = re.search(r"^Forest function level:\s*(.+)$", out, re.M)
        if match:
            levels["forest"] = match.group(1).strip()
        match = re.search(r"^Domain function level:\s*(.+)$", out, re.M)
        if match:
            levels["domain"] = match.group(1).strip()
    return levels


def _service_status():
    rc, out, err = _run_lite(["supervisorctl", "-c", SUPERVISOR_CONF, "status"], timeout=15)
    services = []
    text = out or err
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[0] in ("samba", "web"):
            item = {"name": parts[0], "state": parts[1], "detail": ""}
            rest = " ".join(parts[2:])
            pid = re.search(r"pid (\d+)", rest)
            uptime = re.search(r"uptime (.+)$", rest)
            if pid:
                item["pid"] = pid.group(1)
            if uptime:
                item["uptime"] = uptime.group(1).strip()
            if parts[1] != "RUNNING":
                item["detail"] = rest
            services.append(item)
    return services


def _count(conn, filt):
    try:
        return len(ldap_search(conn, BASE_DN, filt, ["distinguishedName"]))
    except ApiError:
        return 0


@api("/api/overview")
def api_overview():
    conn = get_ldap()
    user_filter = "(&(objectCategory=person)(objectClass=user)(!(objectClass=computer)))"
    counts = {
        "users": _count(conn, user_filter),
        "groups": _count(conn, "(objectClass=group)"),
        "computers": _count(conn, "(objectClass=computer)"),
        "ous": _count(conn, "(objectClass=organizationalUnit)"),
        "gpos": _count(conn, "(objectClass=groupPolicyContainer)"),
    }
    rc, samba_version, _ = _run_lite(["samba", "--version"], timeout=10)
    backups = list_backups()
    return {
        "domain": DOMAIN,
        "realm": REALM,
        "netbios": NETBIOS,
        "baseDn": BASE_DN,
        "dcHostname": DC_HOSTNAME,
        "fqdn": FQDN,
        "counts": counts,
        "levels": _domain_levels(),
        "fsmo": _fsmo_roles(),
        "services": _service_status(),
        "sambaVersion": samba_version.strip() if rc == 0 else "",
        "dnsForwarders": _smb_global().get("dns forwarder", ""),
        "backups": {"count": len(backups), "latest": backups[0]["modified"] if backups else None},
        "serverTime": datetime.now(timezone.utc).isoformat(),
    }


# ---------------------------------------------------------------------------
# Organizational units
# ---------------------------------------------------------------------------
@api("/api/ous")
def api_ous():
    conn = get_ldap()
    ous = ldap_search(
        conn, BASE_DN, "(objectClass=organizationalUnit)", ["name", "description", "distinguishedName"]
    )
    containers = [{"dn": BASE_DN, "name": DOMAIN, "label": f"{DOMAIN} (domain root)", "root": True}]
    for ou in sorted(ous, key=lambda item: item["dn"].lower()):
        _, parent = split_dn(ou["dn"])
        containers.append({
            "dn": ou["dn"],
            "id": enc(ou["dn"]),
            "name": first(ou, "name"),
            "description": first(ou, "description"),
            "parent": parent,
            "protected": first(ou, "name").lower() in PROTECTED_OU_NAMES,
        })
    # Direct object counts per container.
    counts = {}
    for filt in (
        "(&(objectCategory=person)(objectClass=user)(!(objectClass=computer)))",
        "(objectClass=group)",
        "(objectClass=computer)",
        "(objectClass=organizationalUnit)",
    ):
        for entry in ldap_search(conn, BASE_DN, filt, ["distinguishedName"]):
            _, parent = split_dn(entry["dn"])
            key = parent.lower()
            counts[key] = counts.get(key, 0) + 1
    for container in containers:
        container["count"] = counts.get(container["dn"].lower(), 0)
    return {"containers": containers, "ous": containers[1:]}


@api("/api/ous", methods=("POST",))
def api_ou_create():
    data = read_json()
    name = require_str(data, "name", "Name", 64)
    parent = optional_str(data, "parent") or BASE_DN
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9 ._()-]*$", name):
        raise ApiError("OU name contains unsupported characters.")
    conn = get_ldap()
    valid_parent(conn, parent, allow_domain=True)
    dn = f"OU={escape_rdn(name)},{parent}"
    if ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("An object with that name already exists in the target container.", 409)
    attrs = {"name": name, "description": optional_str(data, "description") or ""}
    if not attrs["description"]:
        attrs.pop("description")
    ldap_add(conn, dn, ["top", "organizationalUnit"], attrs, "Could not create the OU.")
    return {"dn": dn, "id": enc(dn)}


@api("/api/ous/<ou_id>", methods=("PATCH",))
def api_ou_update(ou_id):
    dn = dec(ou_id)
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["objectClass"])
    if not entry or "organizationalunit" not in {str(c).lower() for c in as_list(entry, "objectClass")}:
        raise ApiError("OU not found.", 404)
    description = optional_str(data, "description")
    if description is None:
        return {"dn": dn}
    changes = {}
    if description:
        changes["description"] = [(MODIFY_REPLACE, [description])]
    else:
        changes["description"] = [(MODIFY_DELETE, [])]
    ldap_modify(conn, dn, changes)
    return {"dn": dn}


@api("/api/ous/<ou_id>/move", methods=("POST",))
def api_ou_move(ou_id):
    dn = dec(ou_id)
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["name", "distinguishedName", "objectClass"])
    if not entry:
        raise ApiError("OU not found.", 404)
    current_name = first(entry, "name")
    if current_name.lower() in PROTECTED_OU_NAMES:
        raise ApiError("The Domain Controllers OU is protected.")
    new_name = optional_str(data, "name") or current_name
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9 ._()-]*$", new_name):
        raise ApiError("OU name contains unsupported characters.")
    _, current_parent = split_dn(dn)
    new_parent = optional_str(data, "parent") or current_parent
    if new_parent.lower() == dn.lower() or new_parent.lower().endswith("," + dn.lower()):
        raise ApiError("An OU cannot be moved inside itself.")
    valid_parent(conn, new_parent, allow_domain=True)
    target_dn = f"OU={escape_rdn(new_name)},{new_parent}"
    if target_dn.lower() != dn.lower() and ldap_get(conn, target_dn, ["distinguishedName"]):
        raise ApiError("An object with that name already exists in the target container.", 409)
    new_dn = ldap_move(conn, dn, new_parent=new_parent, new_rdn=f"OU={escape_rdn(new_name)}")
    return {"dn": new_dn, "id": enc(new_dn)}


@api("/api/ous/<ou_id>", methods=("DELETE",))
def api_ou_delete(ou_id):
    dn = dec(ou_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["name", "distinguishedName"])
    if not entry:
        raise ApiError("OU not found.", 404)
    if first(entry, "name").lower() in PROTECTED_OU_NAMES:
        raise ApiError("The Domain Controllers OU is protected.")
    ok = conn.search(dn, "(objectClass=*)", search_scope=LEVEL, attributes=["distinguishedName"], size_limit=1)
    real_children = [e.entry_dn for e in conn.entries if e.entry_dn.lower() != dn.lower()] if ok else []
    if real_children:
        raise ApiError("The OU is not empty. Move or delete its objects first.")
    ldap_delete(conn, dn, "Could not delete the OU.")
    return {"dn": dn}


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------
USER_FILTER = "(&(objectCategory=person)(objectClass=user)(!(objectClass=computer)))"
USER_LIST_ATTRS = [
    "sAMAccountName",
    "displayName",
    "cn",
    "givenName",
    "sn",
    "mail",
    "userPrincipalName",
    "description",
    "title",
    "department",
    "telephoneNumber",
    "company",
    "userAccountControl",
    "lockoutTime",
    "pwdLastSet",
    "memberOf",
    "distinguishedName",
]

USER_DETAIL_ATTRS = USER_LIST_ATTRS + [
    "mobile",
    "physicalDeliveryOfficeName",
    "streetAddress",
    "l",
    "st",
    "postalCode",
    "homePhone",
    "whenCreated",
    "lastLogon",
    "badPwdCount",
]


def _user_json(entry):
    uac = number(first(entry, "userAccountControl", "512"), 512)
    pwd_last_set = first(entry, "pwdLastSet")
    lockout = first(entry, "lockoutTime")
    locked = False
    if isinstance(lockout, datetime):
        locked = lockout.year > 1601
    elif isinstance(lockout, (int, float)):
        locked = lockout > 0
    elif isinstance(lockout, str) and lockout.isdigit():
        locked = int(lockout) > 0
    dn = entry["dn"]
    _, parent = split_dn(dn)
    data = {
        "dn": dn,
        "id": enc(dn),
        "username": first(entry, "sAMAccountName"),
        "displayName": first(entry, "displayName") or first(entry, "cn") or first(entry, "sAMAccountName"),
        "firstName": first(entry, "givenName"),
        "lastName": first(entry, "sn"),
        "email": first(entry, "mail"),
        "upn": first(entry, "userPrincipalName"),
        "description": first(entry, "description"),
        "title": first(entry, "title"),
        "department": first(entry, "department"),
        "phone": first(entry, "telephoneNumber"),
        "company": first(entry, "company"),
        "office": first(entry, "physicalDeliveryOfficeName"),
        "mobile": first(entry, "mobile"),
        "streetAddress": first(entry, "streetAddress"),
        "city": first(entry, "l"),
        "state": first(entry, "st"),
        "postalCode": first(entry, "postalCode"),
        "homePhone": first(entry, "homePhone"),
        "ou": parent,
        "ouId": enc(parent),
        "enabled": not bool(uac & 2),
        "locked": locked,
        "mustChangePassword": pwd_last_set == 0 or (isinstance(pwd_last_set, datetime) and pwd_last_set.year == 1601),
        "passwordLastSet": to_iso(pwd_last_set),
        "whenCreated": to_iso(first(entry, "whenCreated")),
        "lastLogon": to_iso(first(entry, "lastLogon")),
        "badPwdCount": number(first(entry, "badPwdCount", "0")),
        "uac": uac,
        "protected": first(entry, "sAMAccountName").lower() in PROTECTED_USERS,
    }
    return data


@api("/api/users")
def api_users():
    conn = get_ldap()
    q = (request.args.get("q") or "").strip()
    filt = USER_FILTER
    if q:
        eq = escape_filter_chars(q)
        filt = (
            "(&" + USER_FILTER +
            f"(|(sAMAccountName=*{eq}*)(displayName=*{eq}*)(mail=*{eq}*)(givenName=*{eq}*)(sn=*{eq}*)))"
        )
    entries = ldap_search(conn, BASE_DN, filt, USER_LIST_ATTRS)
    users = [_user_json(entry) for entry in entries]
    users.sort(key=lambda u: (u["displayName"].lower(), u["username"].lower()))
    return {"users": users, "total": len(users)}


@api("/api/users", methods=("POST",))
def api_user_create():
    data = read_json()
    username = require_str(data, "username", "Username", 20)
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", username):
        raise ApiError("Username must start with a letter or digit and contain only letters, digits, dots, underscores or hyphens.")
    password = data.get("password")
    if not isinstance(password, str) or len(password) < 7:
        raise ApiError("Password is required and must be at least 7 characters (the AD minimum).")
    parent = optional_str(data, "ou") or USERS_DN
    conn = get_ldap()
    valid_parent(conn, parent, allow_domain=True)
    display = optional_str(data, "displayName")
    given = optional_str(data, "givenName") or ""
    surname = optional_str(data, "sn") or ""
    if not display:
        display = " ".join(part for part in (given, surname) if part) or username
    cn = display
    dn = f"CN={escape_rdn(cn)},{parent}"
    if ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("A user or object with that name already exists in the target container.", 409)
    attrs = {
        "cn": cn,
        "sAMAccountName": username,
        "userPrincipalName": f"{username}@{REALM}",
        "displayName": display,
        "userAccountControl": "512",
    }
    for field in USER_EDIT_FIELDS:
        if field in ("displayName", "givenName", "sn"):
            continue
        value = optional_str(data, field)
        if value:
            attrs[field] = value
    if given:
        attrs["givenName"] = given
    if surname:
        attrs["sn"] = surname
    ldap_add(conn, dn, ["top", "person", "organizationalPerson", "user"], attrs, "Could not create the user.")
    try:
        _set_password(conn, dn, password, bool(data.get("mustChange")))
    except ApiError:
        # Roll back a half-created user when the password is rejected.
        try:
            conn.delete(dn)
        except Exception:  # noqa: BLE001
            pass
        raise
    return {"dn": dn, "id": enc(dn)}


def _set_password(conn, dn, password, must_change=False):
    pw = ('"' + password + '"').encode("utf-16-le")
    if not conn.modify(dn, {"unicodePwd": [(MODIFY_REPLACE, [pw])]}):
        ldap_fail(conn, "Could not set the password.")
    if must_change:
        if not conn.modify(dn, {"pwdLastSet": [(MODIFY_REPLACE, ["0"])]}):
            ldap_fail(conn, "Password was set but the change-at-next-logon flag could not be applied.")


@api("/api/users/<user_id>")
def api_user_detail(user_id):
    dn = dec(user_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, USER_DETAIL_ATTRS)
    if not entry:
        raise ApiError("User not found.", 404)
    user = _user_json(entry)
    groups = ldap_search(
        conn,
        BASE_DN,
        f"(&(objectClass=group)(member={escape_filter_chars(dn)}))",
        ["sAMAccountName", "displayName", "distinguishedName"],
    )
    user["groups"] = [
        {"dn": group["dn"], "id": enc(group["dn"]), "name": first(group, "displayName") or first(group, "sAMAccountName")}
        for group in groups
    ]
    all_groups = ldap_search(
        conn,
        BASE_DN,
        "(objectClass=group)",
        ["sAMAccountName", "displayName", "groupType", "distinguishedName"],
    )
    member_of = {group["dn"].lower() for group in groups}
    user["availableGroups"] = sorted(
        [
            {
                "dn": group["dn"],
                "id": enc(group["dn"]),
                "name": first(group, "displayName") or first(group, "sAMAccountName"),
            }
            for group in all_groups
            if (number(first(group, "groupType", "0")) & 0x80000000) and group["dn"].lower() not in member_of
        ],
        key=lambda item: item["name"].lower(),
    )
    return user


@api("/api/users/<user_id>", methods=("PATCH",))
def api_user_update(user_id):
    dn = dec(user_id)
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, dn, USER_DETAIL_ATTRS)
    if not entry:
        raise ApiError("User not found.", 404)
    changes = {}
    for field in USER_EDIT_FIELDS:
        if field not in data:
            continue
        value = optional_str(data, field) or ""
        if field in ("displayName", "givenName", "sn") and not value and field == "displayName":
            raise ApiError("Display name cannot be empty.")
        if value:
            changes[field] = [(MODIFY_REPLACE, [value])]
        elif field in entry and as_list(entry, field):
            changes[field] = [(MODIFY_DELETE, [])]
    ldap_modify(conn, dn, changes, "Could not update the user.")
    return {"dn": dn}


@api("/api/users/<user_id>", methods=("DELETE",))
def api_user_delete(user_id):
    dn = dec(user_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["sAMAccountName", "distinguishedName"])
    if not entry:
        raise ApiError("User not found.", 404)
    if first(entry, "sAMAccountName").lower() in PROTECTED_USERS:
        raise ApiError("This built-in account is protected and cannot be deleted.")
    ldap_delete(conn, dn, "Could not delete the user.")
    return {"dn": dn}


@api("/api/users/<user_id>/password", methods=("POST",))
def api_user_password(user_id):
    dn = dec(user_id)
    data = read_json()
    password = data.get("password")
    if not isinstance(password, str) or len(password) < 7:
        raise ApiError("Password is required and must be at least 7 characters.")
    if data.get("confirm") is not None and data.get("confirm") != password:
        raise ApiError("Passwords do not match.")
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["sAMAccountName"])
    if not entry:
        raise ApiError("User not found.", 404)
    if first(entry, "sAMAccountName").lower() == SVC_USERNAME:
        raise ApiError("The web console service account password is managed by the container.", 403)
    _set_password(conn, dn, password, bool(data.get("mustChange")))
    return {"dn": dn}


@api("/api/users/<user_id>/state", methods=("POST",))
def api_user_state(user_id):
    dn = dec(user_id)
    data = read_json()
    enabled = bool(data.get("enabled"))
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["userAccountControl", "sAMAccountName"])
    if not entry:
        raise ApiError("User not found.", 404)
    if first(entry, "sAMAccountName").lower() in ("administrator", SVC_USERNAME):
        raise ApiError("This built-in account cannot be enabled or disabled.", 403)
    uac = number(first(entry, "userAccountControl", "512"), 512)
    new_uac = (uac & ~2) if enabled else (uac | 2)
    ldap_modify(conn, dn, {"userAccountControl": [(MODIFY_REPLACE, [str(new_uac)])]})
    return {"dn": dn, "enabled": enabled}


@api("/api/users/<user_id>/unlock", methods=("POST",))
def api_user_unlock(user_id):
    dn = dec(user_id)
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("User not found.", 404)
    ldap_modify(conn, dn, {"lockoutTime": [(MODIFY_REPLACE, ["0"])]})
    return {"dn": dn}


@api("/api/users/<user_id>/move", methods=("POST",))
def api_user_move(user_id):
    dn = dec(user_id)
    data = read_json()
    parent = require_str(data, "parent", "Target container")
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["sAMAccountName"])
    if not entry:
        raise ApiError("User not found.", 404)
    if first(entry, "sAMAccountName").lower() in PROTECTED_USERS:
        raise ApiError("This built-in account cannot be moved.", 403)
    valid_parent(conn, parent, allow_domain=True)
    if split_dn(dn)[1].lower() == parent.lower():
        raise ApiError("The user is already in that container.")
    first_rdn, _ = split_dn(dn)
    if ldap_get(conn, f"{first_rdn},{parent}", ["distinguishedName"]):
        raise ApiError("An object with that name already exists in the target container.", 409)
    new_dn = ldap_move(conn, dn, new_parent=parent)
    return {"dn": new_dn, "id": enc(new_dn)}


@api("/api/users/<user_id>/groups", methods=("POST",))
def api_user_groups(user_id):
    dn = dec(user_id)
    data = read_json()
    group_dn = require_str(data, "group", "Group")
    action = data.get("action")
    if action not in ("add", "remove"):
        raise ApiError("Action must be 'add' or 'remove'.")
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("User not found.", 404)
    group = ldap_get(conn, group_dn, ["sAMAccountName", "objectClass", "member"])
    if not group or "group" not in {str(c).lower() for c in as_list(group, "objectClass")}:
        raise ApiError("Group not found.", 404)
    members = {str(m).lower() for m in as_list(group, "member")}
    if action == "add":
        if dn.lower() in members:
            return {"dn": dn}
        ldap_modify(conn, group_dn, {"member": [(MODIFY_ADD, [dn])]}, "Could not add the user to the group.")
    else:
        if dn.lower() not in members:
            return {"dn": dn}
        if first(group, "sAMAccountName").lower() == "domain admins" and session.get("user_dn", "").lower() == dn.lower():
            raise ApiError("You cannot remove yourself from Domain Admins.")
        ldap_modify(conn, group_dn, {"member": [(MODIFY_DELETE, [dn])]}, "Could not remove the user from the group.")
    return {"dn": dn}


# ---------------------------------------------------------------------------
# Groups
# ---------------------------------------------------------------------------
GROUP_ATTRS = ["sAMAccountName", "displayName", "description", "groupType", "member", "distinguishedName", "mail"]
SCOPE_BITS = {2: "Global", 4: "Domain Local", 8: "Universal"}
SCOPE_NAMES = {"global": 2, "domain local": 4, "universal": 8}


def _group_json(entry):
    raw_type = number(first(entry, "groupType", "-2147483646"), -2147483646)
    unsigned = raw_type & 0xFFFFFFFF
    security = bool(unsigned & 0x80000000)
    scope = SCOPE_BITS.get(unsigned & 0xE, "Unknown")
    dn = entry["dn"]
    _, parent = split_dn(dn)
    members = as_list(entry, "member")
    return {
        "dn": dn,
        "id": enc(dn),
        "name": first(entry, "sAMAccountName"),
        "displayName": first(entry, "displayName") or first(entry, "sAMAccountName"),
        "description": first(entry, "description"),
        "mail": first(entry, "mail"),
        "scope": scope,
        "security": security,
        "groupType": raw_type,
        "memberCount": len(members),
        "ou": parent,
        "protected": first(entry, "sAMAccountName").lower() in PROTECTED_GROUPS,
    }


@api("/api/groups")
def api_groups():
    conn = get_ldap()
    q = (request.args.get("q") or "").strip()
    filt = "(objectClass=group)"
    if q:
        eq = escape_filter_chars(q)
        filt = f"(&(objectClass=group)(|(sAMAccountName=*{eq}*)(displayName=*{eq}*)(description=*{eq}*)))"
    entries = ldap_search(conn, BASE_DN, filt, GROUP_ATTRS)
    groups = [_group_json(entry) for entry in entries]
    groups.sort(key=lambda item: (item["name"].lower(), item["dn"].lower()))
    return {"groups": groups, "total": len(groups)}


@api("/api/groups", methods=("POST",))
def api_group_create():
    data = read_json()
    name = require_str(data, "name", "Group name", 64)
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9 ._-]*$", name):
        raise ApiError("Group name contains unsupported characters.")
    scope = (optional_str(data, "scope") or "Global").lower()
    if scope not in SCOPE_NAMES:
        raise ApiError("Scope must be Global, Domain Local or Universal.")
    security = data.get("security", True)
    security = bool(security) if not isinstance(security, str) else security.lower() in ("true", "1", "yes", "on")
    group_type = (-2147483648 if security else 0) + SCOPE_NAMES[scope]
    parent = optional_str(data, "ou") or USERS_DN
    cn = optional_str(data, "displayName") or name
    if len(cn) > 64:
        raise ApiError("Group display name is too long (maximum 64 characters).")
    conn = get_ldap()
    valid_parent(conn, parent, allow_domain=True)
    dn = f"CN={escape_rdn(cn)},{parent}"
    if ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("An object with that name already exists in the target container.", 409)
    attrs = {"cn": cn, "sAMAccountName": name, "groupType": str(group_type)}
    description = optional_str(data, "description")
    if description:
        attrs["description"] = description
    mail = optional_str(data, "mail")
    if mail:
        attrs["mail"] = mail
    ldap_add(conn, dn, ["top", "group"], attrs, "Could not create the group.")
    return {"dn": dn, "id": enc(dn)}


@api("/api/groups/<group_id>")
def api_group_detail(group_id):
    dn = dec(group_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, GROUP_ATTRS)
    if not entry:
        raise ApiError("Group not found.", 404)
    group = _group_json(entry)
    members = []
    for member_dn in as_list(entry, "member")[:1000]:
        member = ldap_get(conn, member_dn, ["sAMAccountName", "displayName", "cn", "objectClass"])
        if not member:
            members.append({"dn": member_dn, "name": member_dn, "type": "unknown"})
            continue
        classes = {str(c).lower() for c in as_list(member, "objectClass")}
        if "computer" in classes:
            kind = "computer"
        elif "group" in classes:
            kind = "group"
        else:
            kind = "user"
        members.append({
            "dn": member_dn,
            "name": first(member, "displayName") or first(member, "sAMAccountName") or first(member, "cn"),
            "username": first(member, "sAMAccountName"),
            "type": kind,
        })
    group["members"] = members
    return group


@api("/api/groups/<group_id>", methods=("PATCH",))
def api_group_update(group_id):
    dn = dec(group_id)
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["sAMAccountName", "distinguishedName"])
    if not entry:
        raise ApiError("Group not found.", 404)
    changes = {}
    for field in ("displayName", "description", "mail"):
        if field in data:
            value = optional_str(data, field) or ""
            if field == "displayName" and not value:
                raise ApiError("Display name cannot be empty.")
            if value:
                changes[field] = [(MODIFY_REPLACE, [value])]
            elif field in entry and as_list(entry, field):
                changes[field] = [(MODIFY_DELETE, [])]
    ldap_modify(conn, dn, changes, "Could not update the group.")
    return {"dn": dn}


@api("/api/groups/<group_id>", methods=("DELETE",))
def api_group_delete(group_id):
    dn = dec(group_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["sAMAccountName", "distinguishedName"])
    if not entry:
        raise ApiError("Group not found.", 404)
    if first(entry, "sAMAccountName").lower() in PROTECTED_GROUPS:
        raise ApiError("This built-in group is protected and cannot be deleted.", 403)
    ldap_delete(conn, dn, "Could not delete the group.")
    return {"dn": dn}


@api("/api/groups/<group_id>/members", methods=("POST",))
def api_group_members(group_id):
    dn = dec(group_id)
    data = read_json()
    member_dn = require_str(data, "member", "Member")
    action = data.get("action")
    if action not in ("add", "remove"):
        raise ApiError("Action must be 'add' or 'remove'.")
    conn = get_ldap()
    group = ldap_get(conn, dn, ["sAMAccountName", "distinguishedName", "objectClass", "member"])
    if not group or "group" not in {str(c).lower() for c in as_list(group, "objectClass")}:
        raise ApiError("Group not found.", 404)
    member = ldap_get(conn, member_dn, ["objectClass", "sAMAccountName", "distinguishedName"])
    if not member:
        raise ApiError("Member object not found.", 404)
    classes = {str(c).lower() for c in as_list(member, "objectClass")}
    if not ({"user", "group", "computer"} & classes):
        raise ApiError("Only users, groups and computers can be group members.")
    existing = {str(m).lower() for m in as_list(group, "member")}
    if action == "add":
        if dn.lower() == member_dn.lower():
            raise ApiError("A group cannot be a member of itself.")
        if member_dn.lower() in existing:
            return {"dn": dn}
        ldap_modify(conn, dn, {"member": [(MODIFY_ADD, [member_dn])]}, "Could not add the member.")
    else:
        if member_dn.lower() not in existing:
            return {"dn": dn}
        if (
            first(group, "sAMAccountName").lower() == "domain admins"
            and member_dn.lower() == session.get("user_dn", "").lower()
        ):
            raise ApiError("You cannot remove yourself from Domain Admins.")
        if dn.lower() == f"CN=Domain Admins,{USERS_DN}".lower() and first(member, "sAMAccountName").lower() == "administrator":
            raise ApiError("The built-in Administrator must remain in Domain Admins.")
        ldap_modify(conn, dn, {"member": [(MODIFY_DELETE, [member_dn])]}, "Could not remove the member.")
    return {"dn": dn}


# ---------------------------------------------------------------------------
# Computers
# ---------------------------------------------------------------------------
COMPUTER_ATTRS = [
    "objectClass",
    "sAMAccountName",
    "dNSHostName",
    "displayName",
    "description",
    "location",
    "operatingSystem",
    "operatingSystemVersion",
    "userAccountControl",
    "whenCreated",
    "distinguishedName",
]


def _computer_json(entry):
    uac = number(first(entry, "userAccountControl", "4096"), 4096)
    dn = entry["dn"]
    _, parent = split_dn(dn)
    sam = first(entry, "sAMAccountName")
    return {
        "dn": dn,
        "id": enc(dn),
        "name": sam.rstrip("$") or first(entry, "cn"),
        "sam": sam,
        "dnsHostName": first(entry, "dNSHostName"),
        "displayName": first(entry, "displayName"),
        "description": first(entry, "description"),
        "location": first(entry, "location"),
        "os": first(entry, "operatingSystem"),
        "osVersion": first(entry, "operatingSystemVersion"),
        "enabled": not bool(uac & 2),
        "whenCreated": to_iso(first(entry, "whenCreated")),
        "ou": parent,
        "uac": uac,
    }


@api("/api/computers")
def api_computers():
    conn = get_ldap()
    q = (request.args.get("q") or "").strip()
    filt = "(objectClass=computer)"
    if q:
        eq = escape_filter_chars(q)
        filt = f"(&(objectClass=computer)(|(sAMAccountName=*{eq}*)(dNSHostName=*{eq}*)(description=*{eq}*)))"
    entries = ldap_search(conn, BASE_DN, filt, COMPUTER_ATTRS)
    computers = [_computer_json(entry) for entry in entries]
    computers.sort(key=lambda item: item["name"].lower())
    return {"computers": computers, "total": len(computers)}


@api("/api/computers", methods=("POST",))
def api_computer_create():
    data = read_json()
    name = require_str(data, "name", "Computer name", 15).rstrip("$")
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9-]*$", name):
        raise ApiError("Computer name must contain only letters, digits and hyphens (maximum 15 characters).")
    parent = optional_str(data, "ou") or COMPUTERS_DN
    conn = get_ldap()
    valid_parent(conn, parent, allow_domain=True)
    dn = f"CN={escape_rdn(name)},{parent}"
    if ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("A computer with that name already exists.", 409)
    attrs = {
        "cn": name,
        "sAMAccountName": f"{name}$",
        "userAccountControl": "4096",
        "dNSHostName": f"{name}.{DOMAIN}",
    }
    for field in ("description", "location"):
        value = optional_str(data, field)
        if value:
            attrs[field] = value
    ldap_add(
        conn,
        dn,
        ["top", "person", "organizationalPerson", "user", "computer"],
        attrs,
        "Could not create the computer account.",
    )
    return {"dn": dn, "id": enc(dn)}


@api("/api/computers/<computer_id>")
def api_computer_detail(computer_id):
    dn = dec(computer_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, COMPUTER_ATTRS)
    if not entry or "computer" not in {str(c).lower() for c in as_list(entry, "objectClass")}:
        raise ApiError("Computer not found.", 404)
    return _computer_json(entry)


@api("/api/computers/<computer_id>", methods=("PATCH",))
def api_computer_update(computer_id):
    dn = dec(computer_id)
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, dn, COMPUTER_ATTRS)
    if not entry:
        raise ApiError("Computer not found.", 404)
    changes = {}
    for field in ("description", "location"):
        if field in data:
            value = optional_str(data, field) or ""
            if value:
                changes[field] = [(MODIFY_REPLACE, [value])]
            elif field in entry and as_list(entry, field):
                changes[field] = [(MODIFY_DELETE, [])]
    ldap_modify(conn, dn, changes, "Could not update the computer.")
    return {"dn": dn}


@api("/api/computers/<computer_id>", methods=("DELETE",))
def api_computer_delete(computer_id):
    dn = dec(computer_id)
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["objectClass", "distinguishedName"])
    if not entry:
        raise ApiError("Computer not found.", 404)
    if dn.lower() == f"CN={DC_HOSTNAME},{BASE_DN}".lower() or "domain controllers" in dn.lower():
        raise ApiError("Domain controllers cannot be deleted from this console.", 403)
    ldap_delete(conn, dn, "Could not delete the computer.")
    return {"dn": dn}


@api("/api/computers/<computer_id>/state", methods=("POST",))
def api_computer_state(computer_id):
    dn = dec(computer_id)
    data = read_json()
    enabled = bool(data.get("enabled"))
    conn = get_ldap()
    entry = ldap_get(conn, dn, ["userAccountControl"])
    if not entry:
        raise ApiError("Computer not found.", 404)
    uac = number(first(entry, "userAccountControl", "4096"), 4096)
    new_uac = (uac & ~2) if enabled else (uac | 2)
    ldap_modify(conn, dn, {"userAccountControl": [(MODIFY_REPLACE, [str(new_uac)])]})
    return {"dn": dn, "enabled": enabled}


@api("/api/computers/<computer_id>/move", methods=("POST",))
def api_computer_move(computer_id):
    dn = dec(computer_id)
    data = read_json()
    parent = require_str(data, "parent", "Target container")
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("Computer not found.", 404)
    valid_parent(conn, parent, allow_domain=True)
    first_rdn, _ = split_dn(dn)
    if ldap_get(conn, f"{first_rdn},{parent}", ["distinguishedName"]):
        raise ApiError("An object with that name already exists in the target container.", 409)
    new_dn = ldap_move(conn, dn, new_parent=parent)
    return {"dn": new_dn, "id": enc(new_dn)}


# ---------------------------------------------------------------------------
# DNS
# ---------------------------------------------------------------------------
NAME_LINE = re.compile(r"^\s+Name=(?P<name>.*?),\s+Records=(?P<records>\d+),\s+Children=(?P<children>\d+)\s*$")
RECORD_LINE = re.compile(
    r"^\s+(?P<type>[A-Z0-9]+):\s+(?P<value>.*)\s+\(flags=[0-9a-fA-F]+,\s+serial=\d+,\s+ttl=(?P<ttl>\d+)\)\s*$"
)


def _dns_zone_list():
    proc = samba_tool(["dns", "zonelist", "127.0.0.1"], use_creds=True, timeout=60)
    zones = re.findall(r"^\s*pszZoneName\s*:\s*(\S+)\s*$", proc.stdout, re.M)
    return zones


def _parse_dns_output(text, query_path):
    """Parse `samba-tool dns query` output for a queried name.

    Returns (records, next_queries). Names are relative to the zone with the
    zone apex shown as '@'.
    """
    records = []
    next_queries = []
    current = None
    current_children = 0
    for line in text.splitlines():
        name_match = NAME_LINE.match(line)
        if name_match:
            block_name = name_match.group("name").strip()
            current_children = int(name_match.group("children"))
            if query_path == "@":
                full = "@" if block_name in ("", "@") else block_name
            else:
                # samba-tool lists child nodes by their single label; DNS names are written leaf-first.
                full = query_path if block_name in ("", "@") else f"{block_name}.{query_path}"
            current = full
            if block_name not in ("", "@") and current_children > 0:
                next_queries.append(full)
            continue
        record_match = RECORD_LINE.match(line)
        if record_match and current is not None:
            rtype = record_match.group("type")
            records.append({
                "name": current,
                "type": rtype,
                "value": record_match.group("value").strip(),
                "ttl": int(record_match.group("ttl")),
            })
    return records, next_queries


def _dns_cli_value(rtype, value):
    if rtype == "MX":
        match = re.match(r"^(\S+)\s+\((\d+)\)$", value)
        if match:
            return f"{match.group(1)} {match.group(2)}"
    if rtype == "SRV":
        match = re.match(r"^(\S+)\s+\((\d+),\s*(\d+),\s*(\d+)\)$", value)
        if match:
            return f"{match.group(1)} {match.group(2)} {match.group(3)} {match.group(4)}"
    if rtype == "TXT":
        inner = value.strip()
        if inner.startswith('"') and inner.endswith('"'):
            inner = inner[1:-1]
        inner = inner.strip("'")
        return "'" + inner + "'"
    return value


def _dns_zone_records(zone):
    if not re.match(r"^[A-Za-z0-9_.-]+$", zone):
        raise ApiError("Invalid zone name.")
    collected = []
    seen = set()
    processed = set()
    queue = ["@"]
    query_arg = lambda path: "@" if path == "@" else path  # noqa: E731
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        while queue:
            batch = []
            for path in queue:
                if path.lower() in processed:
                    continue
                processed.add(path.lower())
                batch.append(path)
            queue = []
            futures = {
                pool.submit(
                    samba_tool,
                    ["dns", "query", "127.0.0.1", zone, query_arg(path), "ALL"],
                    True,
                    45,
                ): path
                for path in batch
            }
            for future in concurrent.futures.as_completed(futures):
                path = futures[future]
                try:
                    proc = future.result()
                except ApiError:
                    if path == "@":
                        raise
                    continue
                records, children = _parse_dns_output(proc.stdout, path)
                for record in records:
                    key = (record["name"].lower(), record["type"], record["value"])
                    if key in seen:
                        continue
                    seen.add(key)
                    collected.append(record)
                for child in children:
                    if child.lower() not in processed:
                        queue.append(child)
    collected.sort(key=lambda item: (item["name"].lower(), item["type"], item["value"]))
    return collected


@api("/api/dns/zones")
def api_dns_zones():
    zones = _dns_zone_list()
    forwarders = _smb_global().get("dns forwarder", "")
    return {"zones": sorted(zones, key=str.lower), "forwarders": forwarders}


@api("/api/dns/zones", methods=("POST",))
def api_dns_zone_create():
    data = read_json()
    zone = require_str(data, "name", "Zone name", 253).lower().rstrip(".")
    if not re.match(r"^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$", zone):
        raise ApiError("Enter a valid DNS zone name (for example lab.example.internal).")
    if zone in {z.lower() for z in _dns_zone_list()}:
        raise ApiError("That zone already exists.", 409)
    samba_tool(["dns", "zonecreate", "127.0.0.1", zone], use_creds=True, timeout=60)
    return {"zone": zone}


@api("/api/dns/zones/<zone>", methods=("DELETE",))
def api_dns_zone_delete(zone):
    lower = zone.lower()
    if lower in (DOMAIN, "_msdcs." + DOMAIN):
        raise ApiError("The AD domain zones are managed by the directory and cannot be deleted here.", 403)
    samba_tool(["dns", "zonedelete", "127.0.0.1", zone], use_creds=True, timeout=60)
    return {"zone": zone}


@api("/api/dns/records")
def api_dns_records():
    zone = require_str(request.args, "zone", "Zone")
    records = _dns_zone_records(zone)
    return {"zone": zone, "records": records, "types": DNS_RECORD_TYPES}


@api("/api/dns/records", methods=("POST",))
def api_dns_record_add():
    data = read_json()
    zone = require_str(data, "zone", "Zone")
    name = require_str(data, "name", "Record name", 255).strip()
    rtype = require_str(data, "type", "Record type").upper()
    value = require_str(data, "value", "Record value", 1024)
    if rtype not in DNS_RECORD_TYPES:
        raise ApiError(f"Record type must be one of: {', '.join(DNS_RECORD_TYPES)}.")
    if name != "@" and not re.match(r"^[A-Za-z0-9_@*.-]+$", name):
        raise ApiError("Record name contains unsupported characters.")
    cli_value = value
    if rtype == "TXT":
        stripped = value.strip()
        if not (stripped.startswith("'") and stripped.endswith("'")):
            stripped = stripped.strip('"')
            cli_value = "'" + stripped + "'"
    samba_tool(["dns", "add", "127.0.0.1", zone, name, rtype, cli_value], use_creds=True, timeout=60)
    return {"zone": zone, "name": name, "type": rtype, "value": value}


@api("/api/dns/records", methods=("DELETE",))
def api_dns_record_delete():
    data = read_json()
    zone = require_str(data, "zone", "Zone")
    name = require_str(data, "name", "Record name", 255)
    rtype = require_str(data, "type", "Record type").upper()
    value = require_str(data, "value", "Record value", 1024)
    if rtype in ("SOA",):
        raise ApiError("SOA records are managed automatically by Samba DNS.")
    cli_value = _dns_cli_value(rtype, value)
    samba_tool(["dns", "delete", "127.0.0.1", zone, name, rtype, cli_value], use_creds=True, timeout=60)
    return {"zone": zone, "name": name, "type": rtype, "value": value}


@api("/api/dns/forwarders")
def api_dns_forwarders():
    return {"forwarders": _smb_global().get("dns forwarder", "")}


@api("/api/dns/forwarders", methods=("PUT", "POST"))
def api_dns_forwarders_set():
    data = read_json()
    forwarders = require_str(data, "forwarders", "DNS forwarders", 512)
    entries = [part.strip() for part in re.split(r"[,\s]+", forwarders) if part.strip()]
    if not entries:
        raise ApiError("At least one DNS forwarder is required.")
    for entry in entries:
        if not re.match(r"^[0-9A-Fa-f:.]{2,45}$", entry):
            raise ApiError(f"Invalid forwarder address: {entry}")
    _patch_smb_global({"dns forwarder": " ".join(entries)})
    _restart_service("samba")
    return {"forwarders": " ".join(entries)}


# ---------------------------------------------------------------------------
# SMB configuration and shares
# ---------------------------------------------------------------------------
def _patch_smb_global(updates):
    text = SMB_CONF.read_text()
    lines = text.splitlines()
    out = []
    in_global = False
    seen = set()
    wanted = {k.lower(): (k, v) for k, v in updates.items()}
    inserted = False
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            if in_global and not inserted:
                for low, (key, value) in wanted.items():
                    if low not in seen:
                        out.append(f"    {key} = {value}")
                inserted = True
            in_global = stripped[1:-1].strip().lower() == "global"
            out.append(line)
            continue
        if in_global and stripped and not stripped.startswith(("#", ";")) and "=" in stripped:
            key = stripped.split("=", 1)[0].strip().lower()
            if key in wanted:
                if key in seen:
                    continue
                seen.add(key)
                out.append(f"    {wanted[key][0]} = {wanted[key][1]}")
                continue
        out.append(line)
    if in_global and not inserted:
        for low, (key, value) in wanted.items():
            if low not in seen:
                out.append(f"    {key} = {value}")
    _write_smb_text("\n".join(out).rstrip() + "\n")


def _write_smb_text(text):
    original = SMB_CONF.read_text() if SMB_CONF.exists() else ""
    tmp = SMB_CONF.with_name("smb.conf.web.tmp")
    tmp.write_text(text)
    # Validate before replacing the live configuration.
    check = subprocess.run(["testparm", "-s", str(tmp)], capture_output=True, text=True, timeout=30)
    if check.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise ApiError("Samba rejected the configuration: " + (check.stderr or check.stdout).strip()[:400])
    tmp.replace(SMB_CONF)
    if original != text:
        subprocess.run(["smbcontrol", "all", "reload-config"], capture_output=True, timeout=15)


def _parse_smb_sections():
    text = SMB_CONF.read_text() if SMB_CONF.exists() else "[global]\n"
    sections = [{"name": None, "lines": []}]
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            sections.append({"name": stripped[1:-1].strip(), "lines": [line]})
        else:
            sections[-1]["lines"].append(line)
    return sections


def _render_smb_sections(sections):
    lines = []
    for section in sections:
        lines.extend(section["lines"])
    return "\n".join(lines).rstrip() + "\n"


def _section_settings(section):
    settings = {}
    for line in section["lines"][1:]:
        stripped = line.strip()
        if stripped and not stripped.startswith(("#", ";")) and "=" in stripped:
            key, value = stripped.split("=", 1)
            settings[key.strip().lower()] = value.strip()
    return settings


def _share_json(section):
    settings = _section_settings(section)
    name = section["name"]
    system = name.lower() in SYSTEM_SHARES
    return {
        "name": name,
        "path": settings.get("path", ""),
        "comment": settings.get("comment", ""),
        "readOnly": settings.get("read only", "yes").lower() in ("yes", "true", "1"),
        "browseable": settings.get("browseable", settings.get("browsable", "yes")).lower() in ("yes", "true", "1"),
        "validUsers": settings.get("valid users", ""),
        "writeList": settings.get("write list", ""),
        "guestOk": settings.get("guest ok", "no").lower() in ("yes", "true", "1"),
        "system": system,
    }


def _share_section(name, data):
    lines = [f"[{name}]"]
    lines.append(f"\tpath = {data['path']}")
    if data.get("comment"):
        lines.append(f"\tcomment = {data['comment']}")
    lines.append(f"\tread only = {'Yes' if data['readOnly'] else 'No'}")
    lines.append(f"\tbrowseable = {'Yes' if data['browseable'] else 'No'}")
    if data.get("validUsers"):
        lines.append(f"\tvalid users = {data['validUsers']}")
    if data.get("writeList"):
        lines.append(f"\twrite list = {data['writeList']}")
    if data.get("guestOk"):
        lines.append("\tguest ok = Yes")
    return lines


def _validate_share_data(data, existing_path=None):
    path = optional_str(data, "path") or existing_path or ""
    if not path:
        raise ApiError("Share path is required.")
    path = path.rstrip("/") or "/"
    if not path.startswith("/"):
        raise ApiError("Share path must be an absolute path inside the container.")
    forbidden = ("/etc", "/proc", "/sys", "/dev", "/run", "/boot", "/var/lib/samba", "/var/lib/samba-web")
    if path == "/" or any(path == bad or path.startswith(bad + "/") for bad in forbidden):
        raise ApiError("That path cannot be used for a share.")
    comment = optional_str(data, "comment") or ""
    if any(ch in comment for ch in "\r\n"):
        raise ApiError("Comment must be a single line.")
    for field in ("validUsers", "writeList"):
        value = optional_str(data, field) or ""
        if any(ch in value for ch in "\r\n"):
            raise ApiError(f"{field} must be a single line.")
    return {
        "path": path,
        "comment": comment,
        "readOnly": bool(data.get("readOnly", True)),
        "browseable": bool(data.get("browseable", True)),
        "validUsers": optional_str(data, "validUsers") or "",
        "writeList": optional_str(data, "writeList") or "",
        "guestOk": bool(data.get("guestOk", False)),
    }


@api("/api/shares")
def api_shares():
    sections = _parse_smb_sections()
    shares = [_share_json(section) for section in sections if section["name"] and section["name"].lower() != "global"]
    return {"shares": shares}


@api("/api/shares", methods=("POST",))
def api_share_create():
    data = read_json()
    name = require_str(data, "name", "Share name", 32)
    if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]*$", name):
        raise ApiError("Share name must contain only letters, digits, dots, underscores and hyphens.")
    if name.lower() == "global" or name.lower() in SYSTEM_SHARES:
        raise ApiError("That share name is reserved.", 409)
    sections = _parse_smb_sections()
    if any((section["name"] or "").lower() == name.lower() for section in sections):
        raise ApiError("A share with that name already exists.", 409)
    payload = {"path": str(SMB_SHARES_ROOT / name)}
    payload.update(data)
    payload = _validate_share_data(payload)
    _prepare_share_dir(payload["path"])
    sections.append({"name": name, "lines": _share_section(name, payload)})
    _write_smb_text(_render_smb_sections(sections))
    return {"name": name}


def _prepare_share_dir(path):
    # The share directory lives inside the container. World-writable by default
    # so that SMB share permissions and AD accounts decide access.
    try:
        target = Path(path)
        target.mkdir(parents=True, exist_ok=True)
        target.chmod(0o777)
    except OSError as exc:
        raise ApiError(f"Could not create the share directory: {exc}")


def _find_share_section(sections, name):
    for index, section in enumerate(sections):
        if section["name"] and section["name"].lower() == name.lower():
            return index, section
    return None, None


@api("/api/shares/<name>", methods=("PUT", "PATCH"))
def api_share_update(name):
    data = read_json()
    sections = _parse_smb_sections()
    if name.lower() in SYSTEM_SHARES:
        raise ApiError("Samba system shares cannot be edited here.", 403)
    index, section = _find_share_section(sections, name)
    if not section:
        raise ApiError("Share not found.", 404)
    current = _share_json(section)
    if current["system"]:
        raise ApiError("Samba system shares cannot be edited here.", 403)
    merged = {
        "path": data.get("path") if "path" in data else current["path"],
        "comment": data.get("comment") if "comment" in data else current["comment"],
        "readOnly": data.get("readOnly", current["readOnly"]),
        "browseable": data.get("browseable", current["browseable"]),
        "validUsers": data.get("validUsers") if "validUsers" in data else current["validUsers"],
        "writeList": data.get("writeList") if "writeList" in data else current["writeList"],
        "guestOk": data.get("guestOk", current["guestOk"]),
    }
    payload = _validate_share_data(merged, current["path"])
    _prepare_share_dir(payload["path"])
    sections[index] = {"name": current["name"], "lines": _share_section(current["name"], payload)}
    _write_smb_text(_render_smb_sections(sections))
    return {"name": current["name"]}


@api("/api/shares/<name>", methods=("DELETE",))
def api_share_delete(name):
    if name.lower() in SYSTEM_SHARES:
        raise ApiError("Samba system shares cannot be deleted.", 403)
    sections = _parse_smb_sections()
    index, section = _find_share_section(sections, name)
    if not section:
        raise ApiError("Share not found.", 404)
    if _share_json(section)["system"]:
        raise ApiError("Samba system shares cannot be deleted.", 403)
    sections.pop(index)
    _write_smb_text(_render_smb_sections(sections))
    return {"name": name}


# ---------------------------------------------------------------------------
# Group Policy Objects
# ---------------------------------------------------------------------------
GPO_ATTRS = ["displayName", "cn", "versionNumber", "whenChanged", "distinguishedName"]


def _gpo_guid(dn):
    match = re.search(r"(\{[0-9A-Fa-f-]{36}\})", dn)
    return match.group(1) if match else ""


def _gpo_list(conn):
    gpo_base = f"CN=Policies,CN=System,{BASE_DN}"
    entries = ldap_search(conn, gpo_base, "(objectClass=groupPolicyContainer)", GPO_ATTRS)
    gpos = []
    by_dn = {}
    for entry in entries:
        guid = _gpo_guid(entry["dn"])
        gpo = {
            "dn": entry["dn"],
            "id": enc(entry["dn"]),
            "guid": guid,
            "name": first(entry, "displayName") or first(entry, "cn"),
            "version": number(first(entry, "versionNumber", "0")),
            "whenChanged": to_iso(first(entry, "whenChanged")),
            "links": [],
            "protected": guid.strip("{}").lower() in PROTECTED_GPO_GUIDS,
        }
        gpos.append(gpo)
        by_dn[entry["dn"].lower()] = gpo
    link_entries = ldap_search(conn, BASE_DN, "(gPLink=*)", ["gPLink", "distinguishedName"])
    for entry in link_entries:
        for value in as_list(entry, "gPLink"):
            for target, flags in re.findall(r"\[LDAP://([^;\]]+);(\d+)\]", str(value)):
                target_lower = target.lower()
                gpo = by_dn.get(target_lower)
                if not gpo:
                    continue
                flag_value = int(flags)
                if flag_value == 0:
                    label = "Enabled"
                elif flag_value == 1:
                    label = "User configuration disabled"
                elif flag_value == 2:
                    label = "Computer configuration disabled"
                elif flag_value == 3:
                    label = "Disabled"
                else:
                    label = f"Flags {flag_value}"
                if flag_value & 0x40:
                    label = "Enforced" + ("" if flag_value == 0x40 else f" ({label})")
                container_dn = entry["dn"]
                gpo["links"].append({
                    "container": container_dn,
                    "containerName": container_dn.split(",")[0],
                    "flags": flag_value,
                    "label": label,
                })
    gpos.sort(key=lambda item: item["name"].lower())
    return gpos


@api("/api/gpo")
def api_gpo():
    conn = get_ldap()
    return {"gpos": _gpo_list(conn), "containers": _link_containers(conn)}


def _link_containers(conn):
    containers = [{"dn": BASE_DN, "label": f"{DOMAIN} (domain root)"}, {"dn": COMPUTERS_DN, "label": "Computers container"}]
    ous = ldap_search(conn, BASE_DN, "(objectClass=organizationalUnit)", ["name", "distinguishedName"])
    for ou in sorted(ous, key=lambda item: item["dn"].lower()):
        containers.append({"dn": ou["dn"], "label": f"OU: {first(ou, 'name')}"})
    return containers


@api("/api/gpo", methods=("POST",))
def api_gpo_create():
    data = read_json()
    name = require_str(data, "name", "Policy name", 200)
    if any(ch in name for ch in "\r\n"):
        raise ApiError("Policy name must be a single line.")
    proc = samba_tool(["gpo", "create", name], use_creds=True, timeout=90)
    match = re.search(r"created as (\{[0-9A-Fa-f-]+\})", proc.stdout)
    return {"name": name, "guid": match.group(1) if match else ""}


@api("/api/gpo/<gpo_id>", methods=("DELETE",))
def api_gpo_delete(gpo_id):
    dn = dec(gpo_id)
    guid = _gpo_guid(dn)
    if not guid:
        raise ApiError("Invalid GPO.")
    if guid.strip("{}").lower() in PROTECTED_GPO_GUIDS:
        raise ApiError("Default domain policies are protected and cannot be deleted.", 403)
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("GPO not found.", 404)
    samba_tool(["gpo", "del", guid], use_creds=True, timeout=90)
    return {"dn": dn}


@api("/api/gpo/<gpo_id>/link", methods=("POST",))
def api_gpo_link(gpo_id):
    dn = dec(gpo_id)
    guid = _gpo_guid(dn)
    data = read_json()
    container = require_str(data, "container", "Container")
    enforce = bool(data.get("enforce", False))
    disable = bool(data.get("disabled", False))
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("GPO not found.", 404)
    if not ldap_get(conn, container, ["distinguishedName"]):
        raise ApiError("Target container not found.", 404)
    args = ["gpo", "setlink", container, guid]
    if enforce:
        args.append("--enforce")
    if disable:
        args.append("--disable")
    samba_tool(args, use_creds=True, timeout=90)
    return {"dn": dn, "container": container}


@api("/api/gpo/<gpo_id>/unlink", methods=("POST",))
def api_gpo_unlink(gpo_id):
    dn = dec(gpo_id)
    guid = _gpo_guid(dn)
    data = read_json()
    container = require_str(data, "container", "Container")
    conn = get_ldap()
    if not ldap_get(conn, dn, ["distinguishedName"]):
        raise ApiError("GPO not found.", 404)
    samba_tool(["gpo", "dellink", container, guid], use_creds=True, timeout=90)
    return {"dn": dn, "container": container}


# ---------------------------------------------------------------------------
# Password policy
# ---------------------------------------------------------------------------
POLICY_ATTRS = [
    "minPwdLength",
    "pwdProperties",
    "pwdHistoryLength",
    "minPwdAge",
    "maxPwdAge",
    "lockoutThreshold",
    "lockoutDuration",
    "lockOutObservationWindow",
]


def _seconds(value):
    if isinstance(value, timedelta):
        return abs(value.total_seconds())
    if isinstance(value, (int, float)):
        return abs(value) / 10_000_000
    if isinstance(value, str):
        try:
            return abs(int(value)) / 10_000_000
        except ValueError:
            return 0
    return 0


def _policy_json(entry):
    props = number(first(entry, "pwdProperties", "1"), 1)
    min_age = _seconds(first(entry, "minPwdAge", 0))
    max_age = _seconds(first(entry, "maxPwdAge", 0))
    lockout = _seconds(first(entry, "lockoutDuration", 0))
    observation = _seconds(first(entry, "lockOutObservationWindow", 0))
    return {
        "minLength": number(first(entry, "minPwdLength", "7"), 7),
        "historyLength": number(first(entry, "pwdHistoryLength", "0"), 0),
        "complexity": bool(props & 1),
        "storePlaintext": bool(props & 16),
        "pwdProperties": props,
        "minAgeDays": round(min_age / 86400, 2),
        "maxAgeDays": round(max_age / 86400, 2),
        "maxAgeNever": max_age == 0,
        "lockoutThreshold": number(first(entry, "lockoutThreshold", "0"), 0),
        "lockoutDurationMinutes": round(lockout / 60, 1),
        "observationMinutes": round(observation / 60, 1),
    }


@api("/api/domain/password-policy")
def api_password_policy():
    conn = get_ldap()
    entry = ldap_get(conn, BASE_DN, POLICY_ATTRS)
    if not entry:
        raise ApiError("Domain object not found.", 500)
    return _policy_json(entry)


def _interval_from_days(days):
    # AD interval attributes are signed 64-bit integers in 100 ns units.
    # ldap3 expects an int for the AD interval syntax (it encodes it as a string).
    return 0 if days <= 0 else -int(days * 86400 * 10_000_000)


def _interval_from_minutes(minutes):
    return 0 if minutes <= 0 else -int(minutes * 60 * 10_000_000)


def _int_in_range(data, key, label, low, high, default=None):
    if key not in data:
        return default
    try:
        value = int(float(data[key]))
    except (TypeError, ValueError):
        raise ApiError(f"{label} must be a number.")
    if value < low or value > high:
        raise ApiError(f"{label} must be between {low} and {high}.")
    return value


@api("/api/domain/password-policy", methods=("PUT", "POST"))
def api_password_policy_set():
    data = read_json()
    conn = get_ldap()
    entry = ldap_get(conn, BASE_DN, POLICY_ATTRS)
    if not entry:
        raise ApiError("Domain object not found.", 500)
    current = _policy_json(entry)
    changes = {}
    min_length = _int_in_range(data, "minLength", "Minimum password length", 0, 255)
    if min_length is not None:
        changes["minPwdLength"] = [(MODIFY_REPLACE, [str(min_length)])]
    history = _int_in_range(data, "historyLength", "Password history length", 0, 1024)
    if history is not None:
        changes["pwdHistoryLength"] = [(MODIFY_REPLACE, [str(history)])]
    threshold = _int_in_range(data, "lockoutThreshold", "Lockout threshold", 0, 1000)
    if threshold is not None:
        changes["lockoutThreshold"] = [(MODIFY_REPLACE, [str(threshold)])]
    lockout = _int_in_range(data, "lockoutDurationMinutes", "Lockout duration", 0, 100000)
    if lockout is not None:
        changes["lockoutDuration"] = [(MODIFY_REPLACE, [_interval_from_minutes(lockout)])]
    observation = _int_in_range(data, "observationMinutes", "Lockout observation window", 0, 100000)
    if observation is not None:
        changes["lockOutObservationWindow"] = [(MODIFY_REPLACE, [_interval_from_minutes(observation)])]
    min_age = _int_in_range(data, "minAgeDays", "Minimum password age", 0, 100000)
    if min_age is not None:
        changes["minPwdAge"] = [(MODIFY_REPLACE, [_interval_from_days(min_age)])]
    if "maxAgeDays" in data:
        try:
            max_age = float(data["maxAgeDays"])
        except (TypeError, ValueError):
            raise ApiError("Maximum password age must be a number of days (0 = never expires).")
        if max_age < 0 or max_age > 100000:
            raise ApiError("Maximum password age must be between 0 and 100000 days.")
        changes["maxPwdAge"] = [(MODIFY_REPLACE, [_interval_from_days(int(max_age))])]
    props = current["pwdProperties"]
    if "complexity" in data:
        props = (props | 1) if bool(data["complexity"]) else (props & ~1)
    if "storePlaintext" in data:
        props = (props | 16) if bool(data["storePlaintext"]) else (props & ~16)
    if props != current["pwdProperties"]:
        changes["pwdProperties"] = [(MODIFY_REPLACE, [str(props)])]
    ldap_modify(conn, BASE_DN, changes, "Could not update the password policy.")
    entry = ldap_get(conn, BASE_DN, POLICY_ATTRS)
    return _policy_json(entry)


# ---------------------------------------------------------------------------
# System, logs, backups
# ---------------------------------------------------------------------------
def _restart_service(service):
    if service not in ("samba",):
        raise ApiError("Only the samba service can be restarted from the console.")
    rc, out, err = _run_lite(["supervisorctl", "-c", SUPERVISOR_CONF, "restart", service], timeout=60)
    if rc not in (0, 3):
        raise ApiError(f"Could not restart {service}: {(err or out).strip()[:300]}")
    # Wait for LDAP to accept connections again.
    deadline = time.time() + 40
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", 389), timeout=1):
                pass
            rc2, out2, _ = _run_lite(["samba-tool", "domain", "info", "127.0.0.1"], timeout=15)
            if rc2 == 0:
                return True
        except OSError:
            pass
        time.sleep(1)
    raise ApiError(f"{service} was restarted but did not become ready in time. Check the logs.")


LOG_FILES = {
    "samba": Path("/var/log/samba/samba-process.log"),
    "web": Path("/var/log/web.log"),
    "backup": Path("/var/log/samba-ad-backup-scheduler.log"),
}


@api("/api/system/status")
def api_system_status():
    backups = list_backups()
    return {
        "services": _service_status(),
        "backups": backups,
        "serverTime": datetime.now(timezone.utc).isoformat(),
    }


@api("/api/system/restart", methods=("POST",))
def api_system_restart():
    data = read_json()
    service = require_str(data, "service", "Service")
    _restart_service(service)
    return {"service": service, "services": _service_status()}


@api("/api/system/logs")
def api_system_logs():
    source = (request.args.get("source") or "samba").lower()
    try:
        lines = max(10, min(int(request.args.get("lines", "200")), 2000))
    except ValueError:
        lines = 200
    path = LOG_FILES.get(source)
    if path is None:
        raise ApiError("Unknown log source.")
    text = ""
    if path.exists():
        try:
            with path.open("r", errors="replace") as handle:
                content = handle.readlines()
            text = "".join(content[-lines:])
        except OSError as exc:
            raise ApiError(f"Could not read log file: {exc}")
    # Also include Samba's own log directory file if present.
    extra = ""
    samba_log = Path("/var/log/samba/log.samba")
    if source == "samba" and not text and samba_log.exists():
        try:
            with samba_log.open("r", errors="replace") as handle:
                content = handle.readlines()
            text = "".join(content[-lines:])
        except OSError:
            pass
    return {"source": source, "lines": text, "sources": sorted(LOG_FILES.keys())}


def list_backups():
    if not BACKUP_ROOT.exists():
        return []
    backups = []
    for item in BACKUP_ROOT.iterdir():
        if not item.is_dir() or not re.match(r"^online-[0-9A-Za-z-]+$", item.name):
            continue
        total = 0
        try:
            for child in item.rglob("*"):
                if child.is_file():
                    total += child.stat().st_size
            modified = datetime.fromtimestamp(item.stat().st_mtime, tz=timezone.utc).isoformat()
            archive = next((child.name for child in item.iterdir() if child.is_file()), "")
        except OSError:
            continue
        backups.append({"name": item.name, "size": total, "modified": modified, "archive": archive})
    backups.sort(key=lambda entry: entry["name"], reverse=True)
    return backups


@api("/api/backups")
def api_backups():
    return {"backups": list_backups()}


@api("/api/backups", methods=("POST",))
def api_backup_create():
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    target = BACKUP_ROOT / f"online-{stamp}"
    if target.exists():
        raise ApiError("A backup with this timestamp already exists. Try again in a second.", 409)
    target.mkdir(parents=True, exist_ok=True)
    try:
        samba_tool(
            ["domain", "backup", "online", "--server=127.0.0.1", f"--targetdir={target}"],
            use_creds=True,
            timeout=600,
        )
    except Exception:
        shutil.rmtree(target, ignore_errors=True)
        raise
    try:
        keep = int(os.environ.get("BACKUP_KEEP", "7"))
    except ValueError:
        keep = 7
    all_backups = sorted(BACKUP_ROOT.glob("online-*"), key=lambda p: p.name, reverse=True)
    for old in all_backups[keep:]:
        shutil.rmtree(old, ignore_errors=True)
    return {"backups": list_backups()}


@api("/api/backups/<name>", methods=("DELETE",))
def api_backup_delete(name):
    if not re.match(r"^online-[0-9A-Za-z-]+$", name):
        raise ApiError("Invalid backup name.")
    target = BACKUP_ROOT / name
    if not target.is_dir():
        raise ApiError("Backup not found.", 404)
    shutil.rmtree(target)
    return {"backups": list_backups()}


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8080, debug=False)
