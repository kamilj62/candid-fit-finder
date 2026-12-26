#!/usr/bin/env python3
"""Print CLI diagnostics while removing common credential formats."""

from __future__ import annotations

import re
import sys
from pathlib import Path


PATTERNS = (
    (
        re.compile(
            r"(?i)([\"']?(?:[a-z0-9_]+_)?(?:anon|service[_ -]?role|publishable|secret)[_ -]*(?:api[_ -]*)?key[\"']?\s*[:=]\s*[\"']?)[^\"',\s}]+"
        ),
        r"\1[redacted]",
    ),
    (
        re.compile(r"(?i)([\"']?\b(?:access[_ -]?token|password)[\"']?\s*[:=]\s*[\"']?)[^\"',\s}]+"),
        r"\1[redacted]",
    ),
    (re.compile(r"(?i)(\bauthorization\s*:\s*bearer\s+)\S+"), r"\1[redacted]"),
    (re.compile(r"(?i)\b(postgres(?:ql)?://)[^@\s]+@"), r"\1[redacted]@"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b"), "[redacted JWT]"),
)


def sanitize(line: str) -> str:
    for pattern, replacement in PATTERNS:
        line = pattern.sub(replacement, line)
    return line


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: print-sanitized-log.py PATH", file=sys.stderr)
        return 2
    path = Path(sys.argv[1])
    if not path.is_file():
        print("Diagnostic log is unavailable.")
        return 0
    for line in path.read_text(errors="replace").splitlines():
        print(sanitize(line))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
