"""Rule-based agent: answers without any AI key, so the demo works for free and instantly.

It follows the same path as the LLM agent (classify -> call tools -> write a cited answer),
just with rules instead of a model. It is also the fallback when the AI provider fails.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import timedelta
from typing import Optional

from .store import parse_ts
from .tools import ToolContext, parse_window, show_value, when

ENTITY_RE = re.compile(r"\b(CUS|ACC|ORD)-?\s?(\d{4})\b", re.I)
THIS_RECORD = re.compile(r"\b(this|the selected|current)\s+(record|customer|account|order|one)\b", re.I)


def classify(q: str) -> str:
    t = q.lower()
    if re.search(r"\b(unusual|suspicious|risky|anomal|odd|strange|after hours|night)\b", t):
        return "unusual"
    if re.search(r"\bwhat (does|is|do)\b.*\b(mean|means|stand|code|field)\b|\bmeaning of\b|\bexplain\b|\bdefine\b", t):
        return "explain"
    if re.search(r"\bhow (many|often)\b|\bcount\b|\bnumber of (times|changes)\b", t):
        return "count"
    if re.search(r"\bsummar|\boverview\b|\bwhat happened\b|\bactivity\b|\bbusiest\b", t):
        return "summary"
    if re.search(r"\bwho\b", t):
        return "who"
    return "history"


def find_entity(q: str, ctx: ToolContext, selected: Optional[str]) -> Optional[str]:
    m = ENTITY_RE.search(q)
    if m:
        return f"{m.group(1).upper()}-{m.group(2)}"
    t = q.lower()
    for e in ctx.store.entities(ctx.viewer.regions):
        # whole customer name, e.g. "Green Leaf Foods"
        base = e["name"].split(",")[0].lower()
        if base and base in t:
            if e["type"] == "Account" and "account" in t or e["type"] == "Order" and "order" in t or e["type"] == "Customer":
                return e["entityId"]
    if selected and (THIS_RECORD.search(q) or not m):
        return selected
    return None


def find_user(q: str, ctx: ToolContext) -> Optional[dict]:
    t = q.lower()
    for u in ctx.store.users():
        first = u["name"].split()[0].lower()
        if re.search(rf"\b{re.escape(u['name'].lower())}\b", t) or re.search(rf"\b{re.escape(first)}\b", t):
            return u
    if re.search(r"\b(batch|nightly|system)\b", t):
        return {"userId": "sys.batch", "name": "Nightly sync"}
    return None


GENERIC = {"who", "what", "when", "changed", "change", "changes", "record", "this", "the", "did", "how", "many", "times",
           "last", "week", "month", "today", "yesterday", "show", "list", "all", "for", "on", "of", "in", "and", "was",
           "were", "is", "are", "does", "mean", "means", "code", "field", "value", "values", "history", "made", "by",
           "me", "any", "anything", "unusual", "suspicious", "summary", "summarize",
           "happened", "days", "past", "explain", "this", "month", "week", "a", "an", "to", "from", "with", "it",
           "there", "please", "can", "you", "tell", "give", "has", "have", "been", "updated", "update", "edits",
           "edited", "modified", "who's", "whom", "often", "count", "number", "since", "recent", "recently",
           "nightly", "sync", "batch", "system", "selected", "current", "one"}


TYPE_WORDS = {"customer", "customers", "account", "accounts", "order", "orders", "record", "records"}


def find_field(q: str, ctx: ToolContext) -> Optional[dict]:
    """Field words left after removing record IDs, people, dates and common words -> glossary search (RAG)."""
    t = ENTITY_RE.sub(" ", q.lower())
    names = set()
    for u in ctx.store.users():
        names.update(u["name"].lower().split())
    for e in ctx.store.entities(ctx.viewer.regions):
        if e["type"] == "Customer":  # business names only, not "credit line" / "order for"
            names.update(re.findall(r"[a-z]+", e["name"].lower()))
    words = [w for w in re.findall(r"[a-z_]+", t) if w not in GENERIC and w not in names and len(w) > 1]
    if not words or all(w in TYPE_WORDS for w in words):
        return None
    hits = ctx.explain_field(" ".join(words))["matches"]
    return hits[0] if hits else None


def cite(ids) -> str:
    return "[audit:" + ", ".join(str(i) for i in ids) + "]"


def line(r: dict, fmap: dict, with_record: bool) -> str:
    vm = fmap.get(r["field"], {}).get("valueMap", {})
    rec = f" on {r['entityId']} ({r['entityName']})" if with_record else ""
    return (f"- {when(r['changedAt'])}: {r['changedByName']} changed {r['fieldLabel']}{rec} from "
            f"\"{show_value(r['oldValue'], r['field'], vm)}\" to \"{show_value(r['newValue'], r['field'], vm)}\" {cite([r['auditId']])}")


def flags(rows: list[dict]) -> list[tuple[str, list[int]]]:
    """Simple review rules: after-hours edits, API edits of sensitive fields, bursts on one field."""
    out = []
    for r in rows:
        h = parse_ts(r["changedAt"]).hour
        if r["changedBy"] != "sys.batch" and (h >= 21 or h < 7):
            out.append((f"{r['fieldLabel']} on {r['entityId']} changed at {when(r['changedAt'])}, outside business hours", [r["auditId"]]))
        if r.get("sensitive") and r["source"] == "api":
            out.append((f"{r['fieldLabel']} on {r['entityId']} changed through the API, not the screen", [r["auditId"]]))
    groups = defaultdict(list)
    for r in rows:
        groups[(r["entityId"], r["field"], r["changedBy"])].append(r)
    for (eid, _f, _u), rs in groups.items():
        rs = sorted(rs, key=lambda r: r["changedAt"])
        for i in range(len(rs) - 2):
            a, c = parse_ts(rs[i]["changedAt"]), parse_ts(rs[i + 2]["changedAt"])
            if c - a <= timedelta(hours=1):
                out.append((f"{rs[i]['fieldLabel']} on {eid} changed {len(rs)} times within an hour by {rs[i]['changedByName']}",
                            [x["auditId"] for x in rs[i:i + 3]]))
                break
    seen, uniq = set(), []
    for text, ids in out:
        if text not in seen:
            seen.add(text)
            uniq.append((text, ids))
    return uniq


def answer(question: str, ctx: ToolContext, selected: Optional[str] = None) -> tuple[str, str]:
    """Returns (answer_text, question_type)."""
    kind = classify(question)
    since, until, label = parse_window(question, ctx.now)
    s = since.isoformat() if since else None
    u = until.isoformat() if until else None
    period = f" {label}" if label else ""
    fmap = ctx.field_map

    if kind == "explain":
        f = find_field(question, ctx)
        if not f:
            return "I couldn't find that field in the glossary. Try the field's name or code, for example \"ST_CD\" or \"credit limit\".", kind
        vm = f.get("valueMap") or {}
        codes = "; ".join(f"{k} = {v}" for k, v in vm.items())
        txt = f"{f['label']} ({f['code']}): {f['description']}"
        if codes:
            txt += f" Codes: {codes}."
        if f.get("sensitive"):
            txt += " This field is sensitive, so its values are masked."
        return txt, kind

    entity = find_entity(question, ctx, selected)
    user = find_user(question, ctx)
    f = find_field(question, ctx) if kind != "summary" else None

    if kind == "summary":
        res = ctx.summarize_period(entity_id=entity, since=s, until=u)
        if res["total"] == 0:
            return f"No changes{period} in the records you can see.", kind
        where = f" on {entity}" if entity else ""
        top_fields = ", ".join(f"{name} ({n})" for name, n in res["by_field"][:4])
        top_users = ", ".join(f"{name} ({n})" for name, n in res["by_user"][:4])
        ids = [r["auditId"] for r in res["latest"][:3]]
        parts = [f"{res['total']} changes{where}{period}.",
                 f"- Most changed fields: {top_fields}.",
                 f"- Made by: {top_users}."]
        if not entity:
            parts.append("- Busiest records: " + ", ".join(f"{e} ({n})" for e, n in res["by_record"][:3]) + ".")
        parts.append(f"- Latest: {line(res['latest'][0], fmap, not entity)[2:]}")
        if len(ids) > 1:
            parts.append(f"- Also recent: {cite(ids[1:])}")
        return "\n".join(parts), kind

    if entity and not user and not f:
        res = ctx.get_entity_history(entity, since=s, until=u)
    else:
        res = ctx.search_changes(field=f["code"] if f else None, changed_by=user["userId"] if user else None,
                                 entity_id=entity, since=s, until=u)
    rows = res["rows"]
    full = [ctx.seen[r["auditId"]] for r in rows]

    what = f["label"] if f else "changes"
    scope = f" on {entity}" if entity else ""
    by = f" by {user['name']}" if user else ""

    if kind == "unusual":
        found = flags(full)
        if not found:
            return f"Nothing unusual{scope}{period} by the simple review rules (after-hours edits, API edits of sensitive fields, 3 edits of one field within an hour). Checked {len(rows)} changes.", kind
        out = [f"{len(found)} thing{'s' if len(found) > 1 else ''} worth a look{scope}{period}:"]
        out += [f"- {t} {cite(ids)}" for t, ids in found[:6]]
        return "\n".join(out), kind

    if not rows:
        if entity and entity not in {e["entityId"] for e in ctx.store.entities(ctx.viewer.regions)}:
            # same words whether the record does not exist or belongs to another region: no leak
            return f"{entity} is not in the records you can see.", kind
        return f"No changes{' to ' + f['label'] if f else ''}{scope}{by}{period} in the records you can see.", kind

    more = " (showing the latest 50; narrow the dates to see the rest)" if res["truncated"] else ""
    many = len({r["entityId"] for r in rows}) > 1

    if kind == "count":
        head = f"{what if f else 'Changes'}{scope}{by}{period}: {len(rows)} time{'s' if len(rows) != 1 else ''}{more}."
    elif kind == "who":
        people = defaultdict(list)
        for r in rows:
            people[r["changedByName"]].append(r["auditId"])
        parts = [f"{n} {cite(ids)}" for n, ids in people.items()]
        names = parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]
        subject = f"{f['label']}{scope}" if f else f"The changes{scope}"
        head = f"{subject}{period} {'was' if f else 'were'} changed by {names}." if f else f"{subject}{period} were made by {names}."
    else:
        plural = "s" if len(rows) != 1 else ""
        if f or entity or user or period:
            head = f"{len(rows)} change{plural}{' to ' + f['label'] if f else ''}{scope}{by}{period}, newest first{more}:"
        else:
            head = f"Latest {len(rows)} changes you can see{more}:"
    body = [line(r, fmap, many or not entity) for r in full[:12]]
    if len(rows) > 12:
        body.append(f"- …and {len(rows) - 12} more {cite([r['auditId'] for r in rows[12:20]])}")
    return "\n".join([head, *body]), kind
