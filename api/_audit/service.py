"""One question, start to finish: pick the agent, run it, check grounding, log, stream events.

Events (also the Server-Sent Events of /api/audit/ask/stream):
  meta    {mode, agent, viewer}
  step    {tool, args, rows, note}          each tool call, as it happens
  answer  {text}                            answer text, in chunks (only after the grounding check)
  sources {rows}                            the audit rows the answer cites (masked)
  done    {requestId, latencyMs, grounded, questionType, fallback}
"""

from __future__ import annotations

import json
import re
import time
import uuid
from typing import Iterator, Optional

from . import grounding, llm, offline
from .store import AuditStore, Viewer
from .tools import ToolContext


def agent_name() -> str:
    p = llm.provider()
    return f"langchain:{p}" if p else "rule-based"


def _chunks(text: str, size: int = 28) -> Iterator[str]:
    words = re.split(r"(\s+)", text)
    buf = ""
    for w in words:
        buf += w
        if len(buf) >= size:
            yield buf
            buf = ""
    if buf:
        yield buf


def run(question: str, viewer: Viewer, store: AuditStore, selected: Optional[str] = None, model=None) -> Iterator[dict]:
    started = time.perf_counter()
    rid = uuid.uuid4().hex[:12]
    ctx = ToolContext(store=store, viewer=viewer)
    agent = "langchain" if (model is not None or llm.provider()) else "rule-based"
    yield {"type": "meta", "requestId": rid, "mode": store.mode, "agent": agent_name() if model is None else "langchain:test", "viewer": viewer.public()}

    text, kind, fallback = "", offline.classify(question), None
    if agent == "langchain":
        try:
            draft = None
            for ev in llm.run(question, ctx, selected, model=model):
                if ev["type"] == "step":
                    yield ev
                else:
                    draft = ev
            text = (draft or {}).get("text", "")
            ok, unknown = grounding.check(text, ctx.seen)
            if not ok:
                text = llm.rewrite(model or llm.chat_model(), draft["messages"], unknown)
                ok, unknown = grounding.check(text, ctx.seen)
            if not ok or not text:
                fallback = "The AI answer cited records it was not given, so it was replaced by the rule-based answer." if text else "The AI gave no answer, so the rule-based agent answered."
                text = ""
        except Exception as e:
            fallback = f"AI unavailable ({type(e).__name__}); the rule-based agent answered."
            text = ""
        if not text:
            ctx = ToolContext(store=store, viewer=viewer)
    if not text:
        text, kind = offline.answer(question, ctx, selected)
        for st in ctx.steps:
            yield {"type": "step", **st}
    grounded = grounding.check(text, ctx.seen)[0]

    for part in _chunks(text):
        yield {"type": "answer", "text": part}
    ids = grounding.cited_ids(text)
    yield {"type": "sources", "rows": [ctx.seen[i] for i in ids if i in ctx.seen]}
    latency = int((time.perf_counter() - started) * 1000)
    rec = {"requestId": rid, "userId": viewer.userId, "questionType": kind, "tools": [s["tool"] for s in ctx.steps],
           "rows": len(ctx.seen), "latencyMs": latency, "mode": f"{store.mode}/{agent}"}
    store.log_query(rec)
    print(json.dumps({"event": "audit.ask", **rec}))
    yield {"type": "done", "requestId": rid, "latencyMs": latency, "grounded": grounded, "questionType": kind, "fallback": fallback}


def collect(events: Iterator[dict]) -> dict:
    out = {"answer": "", "steps": [], "sources": [], "meta": {}, "done": {}}
    for ev in events:
        t = ev["type"]
        if t == "answer":
            out["answer"] += ev["text"]
        elif t == "step":
            out["steps"].append({k: v for k, v in ev.items() if k != "type"})
        elif t == "sources":
            out["sources"] = ev["rows"]
        elif t in ("meta", "done"):
            out[t] = {k: v for k, v in ev.items() if k != "type"}
    return out
