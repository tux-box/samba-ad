#!/usr/bin/env python3
"""Read or change the "user cannot change password" ACL on an AD object.

Runs with the system Python because the Samba Python modules are installed
there (not in the web console virtual environment). Input is one JSON object on
stdin:

    {"action": "get"|"set", "dn": "...", "username": "...", "password": "...",
     "cannotChange": true|false}

Output is one JSON object on stdout.

The option is stored as two deny ACEs on the object for the "Change Password"
extended right: one for Everyone (WD) and one for SELF (PS). This is the same
method Windows ADUC and RSAT use.
"""
import json
import re
import sys

GUID = "ab721a53-1e2f-11d0-9819-00aa0040529b"
ACE_RE = re.compile(
    r"\(OD;[^()]*?;" + GUID + r";[^()]*?;(?:WD|PS|S-1-1-0|S-1-5-10)\)", re.I
)
DENY_ACE_SELF = f"(OD;;CR;{GUID};;PS)"
DENY_ACE_EVERYONE = f"(OD;;CR;{GUID};;WD)"


def fail(message):
    print(json.dumps({"ok": False, "error": message}))
    return 1


def trustees(aces):
    result = set()
    for ace in aces:
        result.add(ace.rsplit(";", 1)[-1].rstrip(")").upper())
    return result


def denied(aces):
    found = trustees(aces)
    return bool({"WD", "S-1-1-0"} & found and {"PS", "S-1-5-10"} & found)


def main():
    try:
        payload = json.load(sys.stdin)
    except Exception as exc:  # noqa: BLE001
        return fail(f"Invalid input: {exc}")
    action = payload.get("action")
    dn = payload.get("dn")
    username = payload.get("username")
    password = payload.get("password")
    if action not in ("get", "set") or not dn or not username or password is None:
        return fail("Invalid ACL request.")
    try:
        from samba.credentials import Credentials, DONT_USE_KERBEROS
        from samba.param import LoadParm
        from samba.samdb import SamDB
        from samba.sd_utils import SDUtils
    except Exception as exc:  # noqa: BLE001
        return fail(f"The Samba Python modules are not available: {exc}")
    try:
        lp = LoadParm()
        try:
            lp.load("/etc/samba/smb.conf")
        except Exception:  # noqa: BLE001
            pass
        creds = Credentials()
        creds.set_username(username)
        creds.set_password(password)
        domain = lp.get("workgroup") or ""
        realm = lp.get("realm") or ""
        if domain:
            creds.set_domain(domain)
        if realm:
            creds.set_realm(realm)
        creds.set_kerberos_state(DONT_USE_KERBEROS)
        samdb = SamDB(url="ldap://127.0.0.1", credentials=creds, lp=lp)
        sd_helper = SDUtils(samdb)
        sddl = sd_helper.get_sd_as_sddl(dn)
        deny_aces = ACE_RE.findall(sddl)
        if action == "get":
            print(json.dumps({"ok": True, "cannotChange": denied(deny_aces), "denyAces": deny_aces}))
            return 0
        desired = bool(payload.get("cannotChange"))
        if desired:
            found = trustees(deny_aces)
            add = []
            if not ({"WD", "S-1-1-0"} & found):
                add.append(DENY_ACE_EVERYONE)
            if not ({"PS", "S-1-5-10"} & found):
                add.append(DENY_ACE_SELF)
            if add:
                sd_helper.dacl_prepend_aces(dn, "".join(add))
        elif deny_aces:
            sd_helper.dacl_delete_aces(dn, "".join(deny_aces))
        new_sddl = sd_helper.get_sd_as_sddl(dn)
        new_aces = ACE_RE.findall(new_sddl)
        print(json.dumps({"ok": True, "cannotChange": denied(new_aces), "denyAces": new_aces}))
        return 0
    except Exception as exc:  # noqa: BLE001
        return fail(str(exc)[:500])


if __name__ == "__main__":
    sys.exit(main())
