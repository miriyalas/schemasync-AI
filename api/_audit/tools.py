"""The four tools the agent may call, plus the helpers they share.

Every tool:
  * applies the viewer's region filter (through the store),
  * masks sensitive values before anything leaves the tool,
  * returns at most 50 rows and says when it cut the list,
  * records which audit IDs it returned, so the grounding check can verify citations.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Optional

from .store import IST, MAX_ROWS, AuditStore, Viewer, parse_ts


# ---------------------------------------------------------------- masking
def mask_value(value: Optional[str], sensitive: bool) -> Optional[str]:
    if value is None or not sensitive:
        return value
    v = str(value)
    if "@" in v:
        local, _, domain = v.partition("@")
        return (local[:1] + "***@" + domain) if local else "***@" + domain
    digits = re.sub(r"\D", "", v)
    if len(digits) >= 6:
        return "*" * (len(digits) - 4) + digits[-4:]
    return "****"


def mask_row(r: dict) -> dict:
    s = bool(r.get("sensitive"))
    return {**r, "oldValue": mask_value(r.get("oldValue"), s), "newValue": mask_value(r.get("newValue"), s)}


# ---------------------------------------------------------------- time windows
MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split()


def start_of_day(d: datetime) -> datetime:
    return d.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0)


def parse_window(text: str, now: Optional[datetime] = None) -> tuple[Optional[datetime], Optional[datetime], Optional[str]]:
    """Plain-English time phrase -> (since, until, label). Unknown -> (None, None, None)."""
    now = (now or datetime.now(IST)).astimezone(IST)
    t = (text or "").lower()
    today = start_of_day(now)
    m = re.search(r"(?:last|past)\s+(\d{1,3})\s+days?", t)
    if m:
        n = int(m.group(1))
        return today - timedelta(days=n - 1), None, f"in the last {n} days"
    if "yesterday" in t:
        return today - timedelta(days=1), today, "yesterday"
    if "today" in t:
        return today, None, "today"
    if re.search(r"last\s+week|past\s+week", t):
        start = today - timedelta(days=today.weekday() + 7)
        return start, start + timedelta(days=7), "last week"
    if "this week" in t:
        return today - timedelta(days=today.weekday()), None, "this week"
    if re.search(r"last\s+month|past\s+month", t):
        first = today.replace(day=1)
        prev = (first - timedelta(days=1)).replace(day=1)
        return prev, first, "last month"
    if "this month" in t:
        return today.replace(day=1), None, "this month"
    return None, None, None


# ---------------------------------------------------------------- display helpers
def indian_number(n: str) -> str:
    """150000 -> 1,50,000."""
    if not re.fullmatch(r"-?\d+", n or ""):
        return n
    neg = n.startswith("-")
    s = n.lstrip("-")
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        head = re.sub(r"(\d)(?=(\d{2})+$)", r"\1,", head)
        s = f"{head},{tail}"
    return ("-" if neg else "") + s


def show_value(v: Optional[str], field_code: str, value_map: dict) -> str:
    if v is None or v == "":
        return "(empty)"
    if v in value_map:
        label = value_map[v]
        return label if label.lower() == v.lower() else f"{label} ({v})"
    if field_code == "CR_LMT":
        return indian_number(v)
    return v


def when(iso: str) -> str:
    d = parse_ts(iso).astimezone(IST)
    return f"{d.day} {MONTHS[d.month - 1].title()}, {d:%H:%M}"


# ---------------------------------------------------------------- tool context
@dataclass
class ToolContext:
    store: AuditStore
    viewer: Viewer
    now: datetime = field(default_factory=lambda: datetime.now(IST))
    seen: dict = field(default_factory=dict)      # auditId -> masked row
    steps: list = field(default_factory=list)     # what the agent did, shown in the UI
    _fields: Optional[dict] = None

    @property
    def field_map(self) -> dict:
        if self._fields is None:
            self._fields = {f["code"]: f for f in self.store.fields()}
        return self._fields

    def _record(self, tool: str, args: dict, rows: list[dict], note: str = "") -> None:
        for r in rows:
            self.seen[r["auditId"]] = r
        self.steps.append({"tool": tool, "args": {k: v for k, v in args.items() if v not in (None, "")}, "rows": len(rows), "note": note})

    def _since_until(self, since: Optional[str], until: Optional[str]):
        def p(s):
            if not s:
                return None
            d = datetime.fromisoformat(s)
            return d if d.tzinfo else d.replace(tzinfo=IST)
        return p(since), p(until)

    # ---- the four tools ----------------------------------------------------
    def get_entity_history(self, entity_id: str, since: Optional[str] = None, until: Optional[str] = None) -> dict:
        s, u = self._since_until(since, until)
        rows = self.store.search(self.viewer.regions, entity_id=entity_id.upper(), since=s, until=u, limit=MAX_ROWS + 1)
        return self._result("get_entity_history", {"entity_id": entity_id, "since": since, "until": until}, rows)

    def search_changes(self, field: Optional[str] = None, changed_by: Optional[str] = None, entity_id: Optional[str] = None,
                       since: Optional[str] = None, until: Optional[str] = None) -> dict:
        s, u = self._since_until(since, until)
        rows = self.store.search(self.viewer.regions, entity_id=entity_id.upper() if entity_id else None,
                                 field=field.upper() if field else None, changed_by=changed_by, since=s, until=u, limit=MAX_ROWS + 1)
        return self._result("search_changes", {"field": field, "changed_by": changed_by, "entity_id": entity_id, "since": since, "until": until}, rows)

    def summarize_period(self, entity_id: Optional[str] = None, since: Optional[str] = None, until: Optional[str] = None) -> dict:
        s, u = self._since_until(since, until)
        rows = [mask_row(r) for r in self.store.search(self.viewer.regions, entity_id=entity_id.upper() if entity_id else None,
                                                       since=s, until=u, limit=500)]
        by_field = Counter(r["fieldLabel"] for r in rows)
        by_user = Counter(r["changedByName"] for r in rows)
        by_entity = Counter(r["entityId"] for r in rows)
        examples = rows[:8]
        self._record("summarize_period", {"entity_id": entity_id, "since": since, "until": until}, examples, f"{len(rows)} changes counted")
        return {
            "total": len(rows),
            "by_field": by_field.most_common(),
            "by_user": by_user.most_common(),
            "by_record": by_entity.most_common(),
            "latest": [self._public(r) for r in examples],
        }

    def explain_field(self, query: str) -> dict:
        hits = self.store.glossary_search(query, k=3)
        self.steps.append({"tool": "explain_field", "args": {"query": query}, "rows": len(hits), "note": "glossary search (RAG)"})
        return {"matches": [{k: h[k] for k in ("code", "label", "description", "valueMap", "sensitive")} for h in hits]}

    # ---- shared ------------------------------------------------------------
    def _public(self, r: dict) -> dict:
        return {k: r[k] for k in ("auditId", "entityId", "entityName", "field", "fieldLabel", "oldValue", "newValue",
                                  "changedBy", "changedByName", "changedAt", "source")}

    def _result(self, tool: str, args: dict, rows: list[dict]) -> dict:
        truncated = len(rows) > MAX_ROWS
        rows = [mask_row(r) for r in rows[:MAX_ROWS]]
        self._record(tool, args, rows, "more rows exist; narrow the dates" if truncated else "")
        return {"rows": [self._public(r) for r in rows], "count": len(rows), "truncated": truncated}
