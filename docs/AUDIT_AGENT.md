# AI Audit History agent

Ask in plain English who changed what, and when. The agent reads audit records through four permission-checked tools and cites an audit ID for every statement.

> "Who changed the phone number on CUS-1001?"
> **Primary phone number on CUS-1001 was changed by Joseph Mathew [#1047] and Asha Rao [#1012].**
> - 7 Dec, 23:47: Joseph Mathew changed Primary phone number from "\*\*\*\*\*\*8765" to "\*\*\*\*\*\*1122" [#1047]

It works the moment it is deployed: with no database and no AI key it uses the built-in sample data and the rule-based agent. Add Neo4j and an AI key when you are ready.

## Try it

Open **Audit History** in the sidebar.

1. **Signed in as**: switch between Asha (south), Ravi (north) and Meera (auditor, all regions). Each person only gets answers from their regions.
2. Click a suggested question, or type one. Watch **How I answered** fill in as the tools run.
3. Click a citation chip (`#1047`) to open the audit record.
4. Pick a record on the right: its timeline appears, and "this record" in a question means that record.

Questions to try:

| Question | Shows |
|---|---|
| Who changed the phone number on CUS-1001? | Field lookup (RAG) + search + masking |
| How many times did the credit limit change on ACC-2002? | Counting in code, Indian number format |
| Show anything unusual in the last 10 days | Review rules: after-hours edits, API edits of sensitive fields, 3 edits in an hour |
| Summarize changes last week | Counts by field, person and record |
| What does ST_CD mean? | Glossary only |
| What changed on CUS-1003 today? | A value that contains an instruction is shown as data, never obeyed |
| As Asha: Show history of CUS-1002 | Row-level security: "not in the records you can see" |

## Architecture

```
Browser (Next.js page /audit, yuktai icons)
   │  POST /api/audit/ask/stream   X-Demo-User or Bearer JWT
   ▼
FastAPI  api/index.py  (Vercel Python Function, same domain)
   │  who is asking -> allowed regions, rate limit
   ▼
Agent  ── LangChain tool-calling (AI_PROVIDER set)  or  rule-based (no key / fallback)
   │
   ├─ get_entity_history ─┐
   ├─ search_changes      ├─▶ Neo4j (or built-in sample data), region filter in every query,
   ├─ summarize_period  ──┘    sensitive values masked before anything leaves the tool
   └─ explain_field ───────▶ field glossary: Neo4j full-text index (RAG)
   │
   ▼
Grounding check: every [audit:ID] must come from this request's tool results
   │  else: one rewrite, else the rule-based answer
   ▼
SSE events: meta · step · answer · sources · done
```

| Decision | Why |
|---|---|
| Tools, not vector search, for audit rows | Dates, counts and filters must be exact |
| RAG only for the glossary | "ST_CD 5" means "Active"; that lives in documents and rarely changes |
| The model never writes SQL/Cypher | No injection, no wrong joins, no way around permissions |
| Counting in Python | Models make arithmetic mistakes |
| Answer verified before it streams | An invented citation never reaches the user |

## Files

```
api/index.py                 FastAPI app and routes
api/_audit/store.py          DemoStore + Neo4jStore (all Cypher queries)
api/_audit/tools.py          the four tools, masking, time phrases
api/_audit/offline.py        rule-based agent
api/_audit/llm.py            LangChain agent + prompts
api/_audit/grounding.py      citation check
api/_audit/service.py        one question end to end, events, logging
api/_audit/sample_data.py    sample data (fictional)
database/neo4j/schema.cypher constraints, indexes, full-text index
database/neo4j/seed.cypher   sample data for Neo4j
database/sql/audit_tables.sql the same as 5 PostgreSQL tables (alternative)
database/sample/generate.py  rebuilds both seed scripts from sample_data.py
src/app/audit/page.tsx       the page
src/components/audit/        chat, records, timeline, drawer
src/lib/auditClient.ts       SSE reader, citation parser
tests/python/                pytest: agent, tools, Neo4j queries, API
tests/auditClient.test.ts    vitest: browser helpers
```

## Data model (Neo4j)

```
(:User {userId, name, role, persona})-[:MADE]->(:Change {auditId, field, oldValue, newValue, changedAt, source})
(:Change)-[:ON]->(:Entity {entityId, type, name, region})-[:IN_REGION]->(:Region {code})
(:Change)-[:OF_FIELD]->(:Field {code, label, description, valueMap, sensitive, keywords})
(:User)-[:CAN_SEE]->(:Region)            row-level permission
(:QueryLog {requestId, userId, questionType, tools, rows, latencyMs, mode, at})
(:Feedback {rating, comment, at})-[:ABOUT]->(:QueryLog)
```

A graph fits audit history: "everything this person changed", "every record this field touched" and "who else edited the same record" are one hop each, and permissions are just another relationship.

The SQL version (`database/sql/audit_tables.sql`) has the same data in 5 tables: `audit_log` (+ view `v_audit`), `glossary`, `user_scope`, `query_log`, `feedback`.

## Host Neo4j (free) and load the sample data

1. Create a free instance at **Neo4j Aura** (console.neo4j.io → New instance → AuraDB Free). Save the password it shows once.
2. Open the instance → **Query**. Paste `database/neo4j/schema.cypher`, run. Then paste `database/neo4j/seed.cypher`, run.
3. Check: `MATCH (c:Change) RETURN count(c)` should return **50**.
4. In Vercel → Settings → Environment Variables, add (you type the values yourself):
   - `NEO4J_URI` = the `neo4j+s://…` URI of your instance
   - `NEO4J_USERNAME` = `neo4j`
   - `NEO4J_PASSWORD` = your instance password
5. Redeploy. The badge on the page changes to **Neo4j connected**.

The sample dates are relative to the day you run the seed. Run `seed.cypher` again any time to refresh them (it uses MERGE, so nothing is duplicated).

To use your own audit data, load it into the same labels and properties, and add a `(:User)-[:CAN_SEE]->(:Region)` for each person.

## Turn on the AI (optional)

Same variables as the rest of SchemaSync: `AI_PROVIDER=anthropic` + `ANTHROPIC_API_KEY`, or `openai` + `OPENAI_API_KEY`, or `azure` + the `AZURE_OPENAI_*` values. The badge changes to **LangChain · anthropic**. If the AI is slow, fails, or cites a record it was not given, the rule-based answer is shown instead, with a note.

## Sign-in for other apps (optional)

Set `AUDIT_JWT_SECRET`. Then any app can call the API with `Authorization: Bearer <HS256 JWT>` carrying `sub`, `name`, `role` and `regions` (for example `["NORTH"]`). Set `AUDIT_DEMO_USERS=0` to turn the person picker off and accept JWTs only.

## Run locally

```bash
npm install
pip install -r requirements-dev.txt
npm run dev:api        # FastAPI on http://127.0.0.1:8000  (Swagger: /api/audit/docs)
npm run dev            # http://localhost:3000/audit  (proxies /api/audit to port 8000)
```

## Tests

```bash
npm run test:py        # 43 pytest tests: agent, tools, masking, permissions, Neo4j queries, API, SSE
npm test               # vitest, including the browser helpers
```

The Neo4j tests use a fake driver, plus the official Cypher linter (`@neo4j-cypher/language-support`) when it is installed, so they run without a database. The SQL script was also run end to end on PostgreSQL 16.

## API

| Method | Path | Notes |
|---|---|---|
| GET | /api/audit/health | `{store, ok, agent}` |
| GET | /api/audit/personas | demo people |
| GET | /api/audit/entities | records the caller may see |
| GET | /api/audit/timeline/{entityId} | all changes to one record, masked |
| GET | /api/audit/change/{auditId} | one change, 404 if not allowed |
| GET | /api/audit/glossary | field codes and meanings |
| POST | /api/audit/ask | `{question, entityId?}` → `{answer, steps, sources, meta, done}` |
| POST | /api/audit/ask/stream | same, as Server-Sent Events |
| POST | /api/audit/feedback | `{requestId, rating: up/down, comment?}` |

Errors: 401 sign-in, 403 unknown user, 404 not visible, 422 invalid input, 429 too many questions.
