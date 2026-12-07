"""Audit the pinned Python dependencies against the OSV vulnerability database (Stage 13 D8).

Standard library only (nothing to install). Reads every exact pin (name==version) from
requirements.txt and requirements-dev.txt, whatever the platform marker, and sends only the
package names and versions to the public OSV API (https://osv.dev). No project data is sent.

Exit codes: 0 = no known advisories, 1 = advisories found, 2 = the audit could not run.

Usage (from analytics/):  .venv/Scripts/python.exe scripts/osv_audit.py
"""

from __future__ import annotations

import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

OSV_BATCH_URL = "https://api.osv.dev/v1/querybatch"
REQUIREMENT_FILES = ("requirements.txt", "requirements-dev.txt")
PIN = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^;\s]+)")


def read_pins(root: Path) -> list[tuple[str, str]]:
    """Every name==version pin in the requirement files, in file order, without duplicates."""
    pins: dict[str, str] = {}
    for filename in REQUIREMENT_FILES:
        for line in (root / filename).read_text(encoding="utf-8").splitlines():
            text = line.split("#", 1)[0].strip()
            if not text or text.startswith("-"):
                continue
            match = PIN.match(text)
            if not match:
                raise ValueError(f"{filename}: not an exact pin: {text!r}")
            pins.setdefault(match.group(1).lower(), match.group(2))
    return sorted(pins.items())


def query_osv(pins: list[tuple[str, str]]) -> list[list[str]]:
    """Advisory ids for each pin, in the same order."""
    body = json.dumps(
        {
            "queries": [
                {"package": {"name": name, "ecosystem": "PyPI"}, "version": version}
                for name, version in pins
            ]
        }
    ).encode()
    request = urllib.request.Request(
        OSV_BATCH_URL,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "eventos-osv-audit"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        results = json.load(response)["results"]
    return [[vuln["id"] for vuln in result.get("vulns", [])] for result in results]


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    try:
        pins = read_pins(root)
        findings = query_osv(pins)
    except (OSError, ValueError, KeyError, urllib.error.URLError) as error:
        print(f"OSV audit could not run: {error}", file=sys.stderr)
        return 2

    affected = 0
    for (name, version), ids in zip(pins, findings, strict=True):
        status = ", ".join(ids) if ids else "no known advisories"
        affected += bool(ids)
        print(f"{name}=={version}: {status}")
    print(f"\n{len(pins)} pinned packages checked; {affected} with advisories.")
    return 1 if affected else 0


if __name__ == "__main__":
    sys.exit(main())
