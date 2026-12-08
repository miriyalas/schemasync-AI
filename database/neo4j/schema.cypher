// AI Audit History agent: Neo4j schema. Run once, before seed.cypher.
//
// Graph:
//   (:User)-[:MADE]->(:Change)-[:ON]->(:Entity)-[:IN_REGION]->(:Region)
//   (:Change)-[:OF_FIELD]->(:Field)            Field = glossary entry (what a code means)
//   (:User)-[:CAN_SEE]->(:Region)              row-level permission
//   (:QueryLog {requestId})  (:Feedback {requestId})

CREATE CONSTRAINT change_audit_id IF NOT EXISTS FOR (c:Change) REQUIRE c.auditId IS UNIQUE;
CREATE CONSTRAINT entity_id IF NOT EXISTS FOR (e:Entity) REQUIRE e.entityId IS UNIQUE;
CREATE CONSTRAINT user_id IF NOT EXISTS FOR (u:User) REQUIRE u.userId IS UNIQUE;
CREATE CONSTRAINT field_code IF NOT EXISTS FOR (f:Field) REQUIRE f.code IS UNIQUE;
CREATE CONSTRAINT region_code IF NOT EXISTS FOR (r:Region) REQUIRE r.code IS UNIQUE;
CREATE CONSTRAINT query_log_id IF NOT EXISTS FOR (q:QueryLog) REQUIRE q.requestId IS UNIQUE;

CREATE INDEX change_changed_at IF NOT EXISTS FOR (c:Change) ON (c.changedAt);
CREATE INDEX change_field IF NOT EXISTS FOR (c:Change) ON (c.field);
CREATE INDEX entity_region IF NOT EXISTS FOR (e:Entity) ON (e.region);

// Optional: semantic search with embeddings (set f.embedding first, 1536 = OpenAI text-embedding-3-small).
// CREATE VECTOR INDEX field_embedding IF NOT EXISTS FOR (f:Field) ON f.embedding
//   OPTIONS {indexConfig: {`vector.dimensions`: 1536, `vector.similarity_function`: 'cosine'}};

// Glossary retrieval (RAG) uses this full-text index.
CREATE FULLTEXT INDEX field_glossary IF NOT EXISTS FOR (f:Field) ON EACH [f.code, f.label, f.description, f.keywords];
