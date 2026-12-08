/**
 * Browser helpers for the Audit History page: types, the SSE reader and citation parsing.
 * The agent itself runs in Python (api/index.py); these calls go to /api/audit/*.
 */

export type Persona = { userId: string; name: string; role: string; regions: string[] };

export type AuditRow = {
  auditId: number;
  entityId: string;
  entityType?: string;
  entityName: string;
  region?: string;
  field: string;
  fieldLabel: string;
  sensitive?: boolean;
  oldValue: string | null;
  newValue: string | null;
  changedBy: string;
  changedByName: string;
  changedAt: string;
  source: string;
};

export type Entity = { entityId: string; type: string; name: string; region: string; changes: number; lastChange: string | null };

export type Step = { tool: string; args: Record<string, unknown>; rows: number; note?: string };

export type AuditEvent =
  | { type: "meta"; requestId: string; mode: string; agent: string; viewer: Persona }
  | ({ type: "step" } & Step)
  | { type: "answer"; text: string }
  | { type: "sources"; rows: AuditRow[] }
  | { type: "done"; requestId: string; latencyMs: number; grounded: boolean; questionType: string; fallback: string | null }
  | { type: "error"; message: string };

/** Splits a Server-Sent Events buffer into complete events; returns the leftover partial text. */
export function parseSSE(buffer: string): { events: AuditEvent[]; rest: string } {
  const events: AuditEvent[] = [];
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? "";
  for (const block of parts) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      events.push(JSON.parse(data) as AuditEvent);
    } catch {
      /* ignore a malformed event */
    }
  }
  return { events, rest };
}

export type Segment = { kind: "text"; text: string } | { kind: "cite"; ids: number[] };

/** "changed it [audit:1001, 1002]." -> text, cite, text segments. */
export function splitCitations(text: string): Segment[] {
  const out: Segment[] = [];
  const re = /\[audit:\s*([0-9][0-9,\s]*)\]/gi;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    const ids = m[1]
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
    out.push({ kind: "cite", ids });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-07T23:47+05:30" -> "7 Dec 2026, 23:47" (the time as recorded, India time). */
export function formatWhen(iso: string | null | undefined, withYear = true): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso ?? "");
  if (!m) return "";
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${withYear ? ` ${m[1]}` : ""}, ${m[4]}:${m[5]}`;
}

export const TOOL_LABEL: Record<string, string> = {
  get_entity_history: "Read record history",
  search_changes: "Searched changes",
  summarize_period: "Counted changes",
  explain_field: "Looked up field meaning",
};

export function describeArgs(args: Record<string, unknown>): string {
  return Object.entries(args)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k.replace(/_/g, " ")}: ${typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? formatWhen(v, false).split(",")[0] : String(v)}`)
    .join(" · ");
}

/** Reads /api/audit/ask/stream and calls onEvent for each event as it arrives. */
export async function askStream(
  question: string,
  opts: { persona: string; entityId?: string | null; signal?: AbortSignal; onEvent: (e: AuditEvent) => void },
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const res = await fetchImpl("/api/audit/ask/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Demo-User": opts.persona },
    body: JSON.stringify({ question, entityId: opts.entityId || null }),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    let msg = `The agent did not answer (HTTP ${res.status}).`;
    try {
      const j = await res.json();
      if (j?.detail) msg = typeof j.detail === "string" ? j.detail : "Check the question and try again.";
    } catch {
      /* not JSON */
    }
    opts.onEvent({ type: "error", message: msg });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const { events, rest } = parseSSE(buf);
    buf = rest;
    events.forEach(opts.onEvent);
  }
  const { events } = parseSSE(buf + "\n\n");
  events.forEach(opts.onEvent);
}

export async function getJSON<T>(path: string, persona?: string, fetchImpl: typeof fetch = fetch): Promise<T> {
  const res = await fetchImpl(path, { headers: persona ? { "X-Demo-User": persona } : {}, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}
