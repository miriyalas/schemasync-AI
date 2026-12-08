"""Grounding check: an answer may only cite audit IDs that the tools returned in this request."""

from __future__ import annotations

import re

CITE_RE = re.compile(r"\[audit:\s*([0-9][0-9,\s]*)\]", re.I)


def cited_ids(text: str) -> list[int]:
    out: list[int] = []
    for m in CITE_RE.finditer(text or ""):
        for part in m.group(1).split(","):
            part = part.strip()
            if part.isdigit() and int(part) not in out:
                out.append(int(part))
    return out


def check(text: str, seen_ids) -> tuple[bool, list[int]]:
    """(ok, unknown_ids). ok is False when any cited ID did not come from a tool."""
    unknown = [i for i in cited_ids(text) if i not in set(seen_ids)]
    return not unknown, unknown
