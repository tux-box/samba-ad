#!/usr/bin/env python3
"""Patch key=value settings inside the [global] section of smb.conf.

Usage:
  patch-smb-conf.py --global "key=value" [--global "key=value" ...]
  patch-smb-conf.py --list-global
"""
import argparse
import sys
from pathlib import Path

DEFAULT_FILE = "/etc/samba/smb.conf"


def parse_sections(text):
    """Return a list of (section_name_or_None, lines) tuples."""
    sections = [(None, [])]
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            sections.append((stripped[1:-1].strip(), [line]))
        else:
            sections[-1][1].append(line)
    return sections


def render(sections):
    lines = []
    for _, body in sections:
        lines.extend(body)
    return "\n".join(lines).rstrip() + "\n"


def patch_global(text, updates):
    sections = parse_sections(text)
    index = next(
        (i for i, (name, _) in enumerate(sections)
         if name is not None and name.lower() == "global"),
        None,
    )
    if index is None:
        body = ["[global]"]
        sections.insert(1 if sections and sections[0][0] is None and sections[0][1] else len(sections), ("global", body))
        index = next(i for i, (n, _) in enumerate(sections) if n and n.lower() == "global")

    wanted = {}
    order = []
    for key, value in updates.items():
        low = key.lower()
        if low not in wanted:
            order.append(low)
        wanted[low] = (key, value)

    name, body = sections[index]
    header, entries = body[0], body[1:]
    new_entries = []
    seen = set()
    for line in entries:
        stripped = line.strip()
        if stripped and not stripped.startswith(("#", ";")) and "=" in stripped:
            key = stripped.split("=", 1)[0].strip().lower()
            if key in wanted:
                if key in seen:
                    continue
                orig_key, value = wanted[key]
                new_entries.append(f"    {orig_key} = {value}")
                seen.add(key)
                continue
        new_entries.append(line)
    for low in order:
        if low not in seen:
            orig_key, value = wanted[low]
            new_entries.append(f"    {orig_key} = {value}")
    sections[index] = (name, [header] + new_entries)
    return render(sections)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", default=DEFAULT_FILE)
    parser.add_argument("--global", dest="globals", action="append", default=[], metavar="KEY=VALUE")
    parser.add_argument("--list-global", action="store_true")
    args = parser.parse_args()

    path = Path(args.file)
    if not path.exists():
        print(f"File not found: {path}", file=sys.stderr)
        return 1
    text = path.read_text()

    if args.list_global:
        sections = parse_sections(text)
        for name, body in sections:
            if name and name.lower() == "global":
                for line in body[1:]:
                    s = line.strip()
                    if s and not s.startswith(("#", ";")) and "=" in s:
                        print(s)
        return 0

    updates = {}
    for item in args.globals:
        if "=" not in item:
            print(f"Invalid --global value (expected key=value): {item}", file=sys.stderr)
            return 2
        key, value = item.split("=", 1)
        updates[key.strip()] = value.strip()

    new_text = patch_global(text, updates)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(new_text)
    tmp.replace(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
