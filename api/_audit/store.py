"""Where audit records come from.

DemoStore  - the built-in sample data (api/_audit/sample_data.py). Used when NEO4J_URI is
             not set, so the app works the moment it is deployed.
Neo4jStore - your Neo4j database (Neo4j Aura or self-hosted). Same answers, same API.

Both apply the viewer's region filter inside every query: the agent never sees a record
the signed-in user may not see.
"""

from __future__ import annotations

import json
import os
import re
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from . import sample_data

IST = timezone(timedelta(hours=5, minutes=30))
MAX_ROWS = 50


@dataclass
class Viewer:
    userId: str
    name: str
    role: str
    regions: list[str] = field(default_factory=list)

    def public(self) -> dict:
        return {"userId": self.userId, "name": self.name, "role": self.role, "regions": self.regions}


def _iso(dt: datetime) -> str:
    return dt.astimezone(IST).isoformat(timespec="minutes")


def _clean_iso(s: str) -> str:
    """Neo4j prints zoned datetimes as 2026-12-05T14:02:00+05:30[Asia/Kolkata]."""
    return re.sub(r"\[.*\]$", "", s or "")


def parse_ts(s: str) -> datetime:
    return datetime.fromisoformat(_clean_iso(s).replace("Z", "+00:00"))


class AuditStore:
    mode = "base"

    # --- reads -----------------------------------------------------------
    def personas(self) -> list[dict]: ...
    def viewer(self, user_id: str) -> Optional[Viewer]: ...
    def users(self) -> list[dict]: ...
    def entities(self, regions: list[str]) -> list[dict]: ...
    def fields(self) -> list[dict]: ...
    def glossary_search(self, text: str, k: int = 3) -> list[dict]: ...

    def search(self, regions: list[str], *, entity_id: Optional[str] = None, field: Optional[str] = None,
               changed_by: Optional[str] = None, since: Optional[datetime] = None,
               until: Optional[datetime] = None, limit: int = MAX_ROWS) -> list[dict]: ...

    def change(self, audit_id: int, regions: list[str]) -> Optional[dict]: ...

    # --- writes (app tables) ---------------------------------------------
    def log_query(self, rec: dict) -> None: ...
    def save_feedback(self, rec: dict) -> None: ...

    def health(self) -> dict:
        return {"store": self.mode, "ok": True}


# --------------------------------------------------------------------------
# Built-in sample data
# --------------------------------------------------------------------------
class DemoStore(AuditStore):
    mode = "demo"

    def __init__(self, today: Optional[datetime] = None):
        today = (today or datetime.now(IST)).astimezone(IST)
        self._users = {u["userId"]: u for u in sample_data.USERS}
        self._entities = {e["entityId"]: e for e in sample_data.ENTITIES}
        self._fields = {f["code"]: f for f in sample_data.FIELDS}
        self._rows: list[dict] = []
        for c in sample_data.changes():
            hh, mm = (int(x) for x in c["time"].split(":"))
            day = (today - timedelta(days=c["daysAgo"])).date()
            ts = datetime(day.year, day.month, day.day, hh, mm, tzinfo=IST)
            e = self._entities[c["entityId"]]
            f = self._fields[c["field"]]
            self._rows.append({
                "auditId": c["auditId"], "entityId": e["entityId"], "entityType": e["type"], "entityName": e["name"],
                "region": e["region"], "field": f["code"], "fieldLabel": f["label"], "sensitive": f["sensitive"],
                "oldValue": c["oldValue"], "newValue": c["newValue"], "changedBy": c["changedBy"],
                "changedByName": self._users[c["changedBy"]]["name"], "changedAt": _iso(ts), "source": c["source"],
                "_ts": ts,
            })
        self._rows.sort(key=lambda r: r["_ts"], reverse=True)
        self.query_log: deque = deque(maxlen=500)
        self.feedback: deque = deque(maxlen=500)

    def personas(self):
        return [self._viewer(u).public() for u in sample_data.USERS if u["persona"]]

    def _viewer(self, u) -> Viewer:
        return Viewer(u["userId"], u["name"], u["role"], list(u["regions"]))

    def viewer(self, user_id):
        u = self._users.get(user_id)
        return self._viewer(u) if u and u["persona"] else None

    def users(self):
        return [{"userId": u["userId"], "name": u["name"]} for u in sample_data.USERS]

    def entities(self, regions):
        out = []
        for e in sample_data.ENTITIES:
            if e["region"] not in regions:
                continue
            mine = [r for r in self._rows if r["entityId"] == e["entityId"]]
            out.append({**e, "changes": len(mine), "lastChange": mine[0]["changedAt"] if mine else None})
        return out

    def fields(self):
        return [dict(f) for f in sample_data.FIELDS]

    def glossary_search(self, text, k=3):
        return keyword_rank(self.fields(), text, k)

    def search(self, regions, *, entity_id=None, field=None, changed_by=None, since=None, until=None, limit=MAX_ROWS):
        out = []
        for r in self._rows:
            if r["region"] not in regions:
                continue
            if entity_id and r["entityId"] != entity_id:
                continue
            if field and r["field"] != field:
                continue
            if changed_by and r["changedBy"] != changed_by:
                continue
            if since and r["_ts"] < since:
                continue
            if until and r["_ts"] >= until:
                continue
            out.append({k: v for k, v in r.items() if k != "_ts"})
            if len(out) >= limit:
                break
        return out

    def change(self, audit_id, regions):
        for r in self._rows:
            if r["auditId"] == audit_id and r["region"] in regions:
                return {k: v for k, v in r.items() if k != "_ts"}
        return None

    def log_query(self, rec):
        self.query_log.append(rec)

    def save_feedback(self, rec):
        self.feedback.append(rec)


def keyword_rank(fields: list[dict], text: str, k: int = 3) -> list[dict]:
    """Small keyword retriever over the glossary (the demo stand-in for Neo4j's full-text index)."""
    words = [w for w in re.findall(r"[a-z0-9_]+", (text or "").lower()) if len(w) > 1]
    if not words:
        return []
    scored = []
    for f in fields:
        hay_code = f["code"].lower()
        hay_label = f["label"].lower()
        hay_kw = f.get("keywords", "").lower().split()
        hay_desc = f["description"].lower()
        score = 0.0
        for w in words:
            if w == hay_code:
                score += 5
            if w in hay_label.split() or w == hay_label:
                score += 3
            if w in hay_kw:
                score += 2
            elif any(kw.startswith(w) and len(w) >= 4 for kw in hay_kw):
                score += 1
            if len(w) >= 4 and w in hay_desc:
                score += 0.5
        if score > 0:
            scored.append({**f, "score": score})
    scored.sort(key=lambda f: -f["score"])
    return [f for f in scored if f["score"] >= 2][:k]


# --------------------------------------------------------------------------
# Neo4j
# --------------------------------------------------------------------------
ROW_RETURN = """
OPTIONAL MATCH (c)-[:OF_FIELD]->(f:Field)
RETURN c.auditId AS auditId, e.entityId AS entityId, e.type AS entityType, e.name AS entityName,
       e.region AS region, c.field AS field, coalesce(f.label, c.field) AS fieldLabel,
       coalesce(f.sensitive, false) AS sensitive, c.oldValue AS oldValue, c.newValue AS newValue,
       u.userId AS changedBy, u.name AS changedByName, toString(c.changedAt) AS changedAt, c.source AS source
ORDER BY c.changedAt DESC
LIMIT $limit
"""

Q_SEARCH = """
MATCH (u:User)-[:MADE]->(c:Change)-[:ON]->(e:Entity)
WHERE e.region IN $regions
  AND ($entityId IS NULL OR e.entityId = $entityId)
  AND ($field IS NULL OR c.field = $field)
  AND ($changedBy IS NULL OR u.userId = $changedBy)
  AND ($since IS NULL OR c.changedAt >= datetime($since))
  AND ($until IS NULL OR c.changedAt < datetime($until))
""" + ROW_RETURN

Q_CHANGE = """
MATCH (u:User)-[:MADE]->(c:Change {auditId: $auditId})-[:ON]->(e:Entity)
WHERE e.region IN $regions
""" + ROW_RETURN

Q_VIEWER = """
MATCH (u:User {userId: $userId})
WHERE u.persona = true
OPTIONAL MATCH (u)-[:CAN_SEE]->(r:Region)
RETURN u.userId AS userId, u.name AS name, u.role AS role, collect(r.code) AS regions
"""

Q_PERSONAS = """
MATCH (u:User)
WHERE u.persona = true
OPTIONAL MATCH (u)-[:CAN_SEE]->(r:Region)
RETURN u.userId AS userId, u.name AS name, u.role AS role, collect(r.code) AS regions
ORDER BY u.name
"""

Q_USERS = "MATCH (u:User) RETURN u.userId AS userId, u.name AS name ORDER BY u.name"

Q_ENTITIES = """
MATCH (e:Entity)
WHERE e.region IN $regions
OPTIONAL MATCH (c:Change)-[:ON]->(e)
RETURN e.entityId AS entityId, e.type AS type, e.name AS name, e.region AS region,
       count(c) AS changes, toString(max(c.changedAt)) AS lastChange
ORDER BY e.entityId
"""

Q_FIELDS = """
MATCH (f:Field)
RETURN f.code AS code, f.label AS label, f.description AS description, f.valueMap AS valueMap,
       f.sensitive AS sensitive, f.keywords AS keywords
ORDER BY f.code
"""

Q_GLOSSARY = """
CALL db.index.fulltext.queryNodes('field_glossary', $q) YIELD node, score
RETURN node.code AS code, node.label AS label, node.description AS description, node.valueMap AS valueMap,
       node.sensitive AS sensitive, node.keywords AS keywords, score
ORDER BY score DESC
LIMIT $k
"""

Q_LOG = """
CREATE (:QueryLog {requestId: $requestId, userId: $userId, questionType: $questionType, tools: $tools,
                   rows: $rows, latencyMs: $latencyMs, mode: $mode, at: datetime()})
"""

Q_FEEDBACK = """
MERGE (q:QueryLog {requestId: $requestId})
CREATE (:Feedback {rating: $rating, comment: $comment, at: datetime()})-[:ABOUT]->(q)
"""

ALL_QUERIES = {
    "search": Q_SEARCH, "change": Q_CHANGE, "viewer": Q_VIEWER, "personas": Q_PERSONAS, "users": Q_USERS,
    "entities": Q_ENTITIES, "fields": Q_FIELDS, "glossary": Q_GLOSSARY, "log": Q_LOG, "feedback": Q_FEEDBACK,
}

_LUCENE_SPECIAL = re.compile(r'[+\-!(){}\[\]^"~*?:\\/&|]')


def lucene_query(text: str) -> str:
    """User words -> a safe Lucene query ("credit limit" -> "credit~ OR limit~")."""
    stop = {"or", "and", "not", "the", "of", "to"}
    words = [w for w in _LUCENE_SPECIAL.sub(" ", (text or "").lower()).split() if len(w) > 1 and w not in stop]
    return " OR ".join(f"{w}~" if len(w) > 3 else w for w in words[:12])


def _field_row(rec: dict) -> dict:
    vm = rec.get("valueMap") or "{}"
    try:
        vm = json.loads(vm) if isinstance(vm, str) else dict(vm)
    except ValueError:
        vm = {}
    return {"code": rec["code"], "label": rec["label"], "description": rec.get("description") or "", "valueMap": vm,
            "sensitive": bool(rec.get("sensitive")), "keywords": rec.get("keywords") or ""}


class Neo4jStore(AuditStore):
    mode = "neo4j"

    def __init__(self, uri: str, user: str, password: str, database: Optional[str] = None, driver: Any = None):
        if driver is None:
            from neo4j import GraphDatabase  # imported only when Neo4j is configured
            driver = GraphDatabase.driver(uri, auth=(user, password))
        self.driver = driver
        self.database = database or None

    def _read(self, query: str, **params) -> list[dict]:
        from neo4j import RoutingControl
        records, _, _ = self.driver.execute_query(query, params, database_=self.database, routing_=RoutingControl.READ)
        return [r.data() for r in records]

    def _write(self, query: str, **params) -> None:
        self.driver.execute_query(query, params, database_=self.database)

    def _row(self, r: dict) -> dict:
        r = dict(r)
        r["changedAt"] = _iso(parse_ts(r["changedAt"]))
        return r

    def personas(self):
        return [Viewer(**r).public() for r in self._read(Q_PERSONAS)]

    def viewer(self, user_id):
        rows = self._read(Q_VIEWER, userId=user_id)
        return Viewer(**rows[0]) if rows else None

    def users(self):
        return self._read(Q_USERS)

    def entities(self, regions):
        out = []
        for r in self._read(Q_ENTITIES, regions=regions):
            r["lastChange"] = _iso(parse_ts(r["lastChange"])) if r.get("lastChange") else None
            out.append(r)
        return out

    def fields(self):
        return [_field_row(r) for r in self._read(Q_FIELDS)]

    def glossary_search(self, text, k=3):
        q = lucene_query(text)
        if not q:
            return []
        return [{**_field_row(r), "score": r["score"]} for r in self._read(Q_GLOSSARY, q=q, k=k)]

    def search(self, regions, *, entity_id=None, field=None, changed_by=None, since=None, until=None, limit=MAX_ROWS):
        rows = self._read(
            Q_SEARCH, regions=regions, entityId=entity_id, field=field, changedBy=changed_by,
            since=since.isoformat() if since else None, until=until.isoformat() if until else None, limit=int(limit),
        )
        return [self._row(r) for r in rows]

    def change(self, audit_id, regions):
        rows = self._read(Q_CHANGE, auditId=int(audit_id), regions=regions, limit=1)
        return self._row(rows[0]) if rows else None

    def log_query(self, rec):
        try:
            self._write(Q_LOG, **{k: rec.get(k) for k in ("requestId", "userId", "questionType", "tools", "rows", "latencyMs", "mode")})
        except Exception as e:  # logging must never break an answer
            print(json.dumps({"event": "audit.log_failed", "error": str(e)[:200]}))

    def save_feedback(self, rec):
        self._write(Q_FEEDBACK, requestId=rec["requestId"], rating=rec["rating"], comment=rec.get("comment"))

    def health(self):
        try:
            self.driver.verify_connectivity()
            return {"store": self.mode, "ok": True}
        except Exception as e:
            return {"store": self.mode, "ok": False, "error": type(e).__name__}


_store: Optional[AuditStore] = None


def get_store() -> AuditStore:
    global _store
    if _store is None:
        uri = os.environ.get("NEO4J_URI", "").strip()
        if uri:
            _store = Neo4jStore(uri, os.environ.get("NEO4J_USERNAME", "neo4j"), os.environ.get("NEO4J_PASSWORD", ""),
                                os.environ.get("NEO4J_DATABASE") or None)
        else:
            _store = DemoStore()
    return _store


def set_store(store: Optional[AuditStore]) -> None:
    """Tests swap the store."""
    global _store
    _store = store
