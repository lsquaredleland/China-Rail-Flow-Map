#!/usr/bin/env python3
"""Fail on em dashes (U+2014) in docs and code comments (AGENTS.md: no em dashes).

Usage: python3 -I scripts/check_em_dashes.py   (from the repo root; CI runs it via `just check`)

Exempt, on purpose:
- docs/history/ and docs/research/: frozen records, not kept in step with the code;
- em dashes inside string literals or alone on a JSX text line: they reach the
  screen or the data (e.g. the "—" placeholder for an empty table cell), so changing
  them is a copy or data decision, not a style fix.
"""
import re
import subprocess
import sys

EXEMPT_DIRS = ("docs/history/", "docs/research/")
TEXT_SUFFIXES = (".md", ".txt", ".toml", ".yml", ".yaml", ".json", ".html")
# "...", '...' and `...` literals on one line (escapes included); good enough for a lint.
STRING = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|`(?:\\.|[^`\\])*`')


def offending(path: str, line: str) -> bool:
    if path.endswith(TEXT_SUFFIXES):
        return True
    if line.strip() == "—":  # a JSX text node, i.e. on-screen copy
        return False
    return "—" in STRING.sub("", line)


def main() -> int:
    out = subprocess.run(
        ["git", "grep", "-n", "-I", "—", "--", "."],
        capture_output=True, text=True, check=False,
    ).stdout
    bad = []
    for row in out.splitlines():
        path, lineno, line = row.split(":", 2)
        if path.startswith(EXEMPT_DIRS):
            continue
        if offending(path, line):
            bad.append(f"{path}:{lineno}: {line.strip()[:120]}")
    if bad:
        print("Em dashes (U+2014) found; use a comma, colon, full stop or brackets (AGENTS.md):")
        print("\n".join(bad))
        return 1
    print("no em dashes outside string literals and frozen history docs")
    return 0


if __name__ == "__main__":
    sys.exit(main())
