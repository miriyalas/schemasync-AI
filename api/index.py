"""AI Audit History agent: FastAPI service (a Vercel Python Function).

Routes (all under /api/audit):
  GET  /health            store and agent in use
  GET  /personas          demo users you can switch between
  GET  /entities          records the viewer may see
  GET  /timeline/{id}     every change to one record (masked)
  GET  /change/{auditId}  one audit row (masked), 404 if not allowed
  GET  /glossary          field codes and their meaning
  POST /ask               question -> answer + sources + steps (JSON)
  POST /ask/stream        same, as Server-Sent Events
  POST /feedback          thumbs up / down
  GET  /docs              Swagger UI

Local:  python -m uvicorn api.index:app --port 8000 --reload   (next dev proxies /api/audit to it)
"""

from __future__ import annotations

import json
import os
import sys
import time
from collections import defaultdict, deque
from typing import Literal, Optional

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi import Depends, FastAPI, Header, HTTPException, Request  # noqa: E402
from fastapi.responses import JSONResponse, StreamingResponse  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

from _audit import service  # noqa: E402
from _audit.store import Viewer, get_store  # noqa: E402
from _audit.tools import mask_row  # noqa: E402

app = FastAPI(
    title="AI Audit History agent",
    version="1.0.0",
    docs_url="/api/audit/docs",
    openapi_url="/api/audit/openapi.json",
    redoc_url=None,
)


# ------------------------------------------------------------------ who is asking
def current_viewer(
    authorization: Optional[str] = Header(None),
    x_demo_user: Optional[str] = Header(None),
) -> Viewer:
    """JWT when AUDIT_JWT_SECRET is set (claims: sub, name, role, regions);
    otherwise the demo persona picked in the UI (X-Demo-User)."""
    secret = os.environ.get("AUDIT_JWT_SECRET")
    if secret and authorization and authorization.lower().startswith("bearer "):
        import jwt
        try:
            c = jwt.decode(authorization[7:], secret, algorithms=["HS256"])
        except jwt.PyJWTError:
            raise HTTPException(401, "Invalid or expired token")
        return Viewer(str(c["sub"]), str(c.get("name") or c["sub"]), str(c.get("role") or "User"), list(c.get("regions") or []))
    if secret and os.environ.get("AUDIT_DEMO_USERS", "1") == "0":
        raise HTTPException(401, "Sign in required")
    store = get_store()
    personas = store.personas()
    uid = x_demo_user or (personas[0]["userId"] if personas else "")
    v = store.viewer(uid)
    if not v:
        raise HTTPException(403, "Unknown user")
    return v


# ------------------------------------------------------------------ small rate limit (per instance)
_hits: dict = defaultdict(deque)
RATE = int(os.environ.get("AUDIT_RATE_PER_MIN", "30"))


def rate_limit(request: Request, viewer: Viewer = Depends(current_viewer)) -> Viewer:
    key = f"{request.client.host if request.client else '-'}:{viewer.userId}"
    now = time.time()
    q = _hits[key]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE:
        raise HTTPException(429, "Too many questions; wait a minute")
    q.append(now)
    return viewer


# ------------------------------------------------------------------ models
class AskIn(BaseModel):
    question: str = Field(min_length=3, max_length=500, examples=["Who changed the phone number on CUS-1001?"])
    entityId: Optional[str] = Field(None, max_length=20, description="Record open in the UI; 'this record' means this one")


class FeedbackIn(BaseModel):
    requestId: str = Field(min_length=6, max_length=40)
    rating: Literal["up", "down"]
    comment: Optional[str] = Field(None, max_length=500)


# ------------------------------------------------------------------ routes
@app.get("/api/audit/health")
def health():
    store = get_store()
    return {**store.health(), "agent": service.agent_name()}


@app.get("/api/audit/personas")
def personas():
    return {"personas": get_store().personas()}


@app.get("/api/audit/entities")
def entities(viewer: Viewer = Depends(current_viewer)):
    return {"viewer": viewer.public(), "entities": get_store().entities(viewer.regions)}


@app.get("/api/audit/timeline/{entity_id}")
def timeline(entity_id: str, viewer: Viewer = Depends(current_viewer)):
    rows = get_store().search(viewer.regions, entity_id=entity_id.upper(), limit=200)
    if not rows:
        raise HTTPException(404, "No changes you can see for this record")
    return {"entityId": entity_id.upper(), "rows": [mask_row(r) for r in rows]}


@app.get("/api/audit/change/{audit_id}")
def change(audit_id: int, viewer: Viewer = Depends(current_viewer)):
    row = get_store().change(audit_id, viewer.regions)
    if not row:
        raise HTTPException(404, "Not found, or not in the records you can see")
    return mask_row(row)


@app.get("/api/audit/glossary")
def glossary():
    return {"fields": get_store().fields()}


@app.post("/api/audit/ask")
def ask(body: AskIn, viewer: Viewer = Depends(rate_limit)):
    out = service.collect(service.run(body.question, viewer, get_store(), selected=(body.entityId or "").upper() or None))
    return out


@app.post("/api/audit/ask/stream")
def ask_stream(body: AskIn, viewer: Viewer = Depends(rate_limit)):
    def sse():
        try:
            for ev in service.run(body.question, viewer, get_store(), selected=(body.entityId or "").upper() or None):
                yield f"event: {ev['type']}\ndata: {json.dumps(ev, ensure_ascii=False, default=str)}\n\n"
        except Exception as e:  # keep the stream well-formed
            yield f"event: error\ndata: {json.dumps({'type': 'error', 'message': 'The agent failed: ' + type(e).__name__})}\n\n"

    return StreamingResponse(sse(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.post("/api/audit/feedback")
def feedback(body: FeedbackIn, viewer: Viewer = Depends(current_viewer)):
    get_store().save_feedback({**body.model_dump(), "userId": viewer.userId})
    return {"ok": True}


@app.exception_handler(Exception)
async def unexpected(_req: Request, exc: Exception):
    print(json.dumps({"event": "audit.error", "error": type(exc).__name__}))
    return JSONResponse({"detail": "Something went wrong on the server"}, status_code=500)
