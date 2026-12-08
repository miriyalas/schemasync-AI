"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertIcon,
  ArrowRightIcon,
  BookIcon,
  ChatIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  FormIcon,
  HeartIcon,
  HubIcon,
  InfoIcon,
  LoaderIcon,
  LockIcon,
  PersonIcon,
  RobotIcon,
  SendIcon,
  SentimentSadIcon,
  ShieldCheckIcon,
  SparkIcon,
  StorageIcon,
  WalletIcon,
} from "@yuktishaalaa/yuktai/icons";
import { btn, Card, cx, PageHeader } from "@/components/ui";
import {
  askStream,
  describeArgs,
  formatWhen,
  getJSON,
  splitCitations,
  TOOL_LABEL,
  type AuditEvent,
  type AuditRow,
  type Entity,
  type Persona,
  type Step,
} from "@/lib/auditClient";

type Msg = {
  id: number;
  role: "user" | "agent";
  text: string;
  steps: Step[];
  sources: AuditRow[];
  streaming?: boolean;
  error?: string;
  done?: Extract<AuditEvent, { type: "done" }>;
  meta?: Extract<AuditEvent, { type: "meta" }>;
  rated?: "up" | "down";
};

type Health = { store: string; ok: boolean; agent: string; error?: string };
type Field = { code: string; label: string; description: string; valueMap: Record<string, string>; sensitive: boolean };

const SUGGESTIONS: Record<string, string[]> = {
  "u.asha": ["Who changed the phone number on CUS-1001?", "Order status changes on ORD-3002", "Show history of CUS-1002"],
  "u.ravi": ["How many times did the credit limit change on ACC-2002?", "What did Ravi change this month?", "Changes made by the nightly sync"],
  "u.meera": ["Who changed the phone number on CUS-1001?", "How many times did the credit limit change on ACC-2002?", "What changed on CUS-1003 today?"],
};
const COMMON = ["Show anything unusual in the last 10 days", "Summarize changes last week", "What does ST_CD mean?"];

const TYPE_ICON: Record<string, typeof PersonIcon> = { Customer: PersonIcon, Account: WalletIcon, Order: FormIcon };

function store<T>(key: string, value?: T): T | null {
  try {
    if (value !== undefined) localStorage.setItem(key, JSON.stringify(value));
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

export function AuditWorkspace() {
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [persona, setPersona] = useState<string>("");
  const [health, setHealth] = useState<Health | null>(null);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<AuditRow[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<AuditRow | null>(null);
  const [loadError, setLoadError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // first load: personas, health, glossary
  useEffect(() => {
    Promise.all([
      getJSON<{ personas: Persona[] }>("/api/audit/personas"),
      getJSON<Health>("/api/audit/health"),
      getJSON<{ fields: Field[] }>("/api/audit/glossary"),
    ])
      .then(([p, h, g]) => {
        setPersonas(p.personas);
        setHealth(h);
        setFields(g.fields);
        const saved = store<string>("audit.persona");
        setPersona(p.personas.some((x) => x.userId === saved) ? (saved as string) : p.personas.at(-1)?.userId ?? "");
      })
      .catch(() => setLoadError("The audit agent is not reachable. On your computer, start it with: npm run dev:api"));
  }, []);

  // persona change: records they may see
  useEffect(() => {
    if (!persona) return;
    store("audit.persona", persona);
    setSelected(null);
    setTimeline([]);
    getJSON<{ entities: Entity[] }>("/api/audit/entities", persona)
      .then((r) => setEntities(r.entities))
      .catch(() => setEntities([]));
  }, [persona]);

  useEffect(() => {
    if (!selected || !persona) return;
    getJSON<{ rows: AuditRow[] }>(`/api/audit/timeline/${selected}`, persona)
      .then((r) => setTimeline(r.rows))
      .catch(() => setTimeline([]));
  }, [selected, persona]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs]);

  const me = personas.find((p) => p.userId === persona);
  const suggestions = useMemo(() => [...(SUGGESTIONS[persona] ?? []), ...COMMON], [persona]);
  const fieldMap = useMemo(() => Object.fromEntries(fields.map((f) => [f.code, f])), [fields]);

  const send = useCallback(
    async (q: string) => {
      const text = q.trim();
      if (text.length < 3 || busy || !persona) return;
      setQuestion("");
      setBusy(true);
      const uid = Date.now();
      setMsgs((m) => [...m, { id: uid, role: "user", text, steps: [], sources: [] }, { id: uid + 1, role: "agent", text: "", steps: [], sources: [], streaming: true }]);
      const patch = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === uid + 1 ? fn(m) : m)));
      abort.current = new AbortController();
      try {
        await askStream(text, {
          persona,
          entityId: selected,
          signal: abort.current.signal,
          onEvent: (e) => {
            if (e.type === "meta") patch((m) => ({ ...m, meta: e }));
            else if (e.type === "step") patch((m) => ({ ...m, steps: [...m.steps, { tool: e.tool, args: e.args, rows: e.rows, note: e.note }] }));
            else if (e.type === "answer") patch((m) => ({ ...m, text: m.text + e.text }));
            else if (e.type === "sources") patch((m) => ({ ...m, sources: e.rows }));
            else if (e.type === "done") patch((m) => ({ ...m, done: e, streaming: false }));
            else if (e.type === "error") patch((m) => ({ ...m, error: e.message, streaming: false }));
          },
        });
      } catch {
        patch((m) => ({ ...m, error: "Connection lost. Try again.", streaming: false }));
      } finally {
        patch((m) => ({ ...m, streaming: false }));
        setBusy(false);
        inputRef.current?.focus();
      }
    },
    [busy, persona, selected]
  );

  const openAudit = useCallback(
    async (id: number, sources: AuditRow[]) => {
      const hit = sources.find((r) => r.auditId === id) ?? timeline.find((r) => r.auditId === id);
      if (hit) return setDrawer(hit);
      try {
        setDrawer(await getJSON<AuditRow>(`/api/audit/change/${id}`, persona));
      } catch {
        /* not visible to this persona */
      }
    },
    [persona, timeline]
  );

  const rate = async (m: Msg, rating: "up" | "down") => {
    if (!m.done || m.rated) return;
    setMsgs((all) => all.map((x) => (x.id === m.id ? { ...x, rated: rating } : x)));
    fetch("/api/audit/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Demo-User": persona },
      body: JSON.stringify({ requestId: m.done.requestId, rating }),
    }).catch(() => {});
  };

  return (
    <>
      <PageHeader
        crumb="Workspace"
        title="Audit History"
        subtitle="Ask who changed what, and when. Every answer cites the audit records it came from."
        actions={health && <ModeBadge health={health} />}
      />

      {loadError && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertIcon size={18} aria-hidden /> {loadError}
        </div>
      )}

      <PersonaBar personas={personas} active={persona} onPick={(id) => setPersona(id)} disabled={busy} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        {/* ---------------- chat ---------------- */}
        <Card className="flex min-h-[560px] flex-col">
          <div className="flex items-center gap-2 border-b border-line px-5 py-3.5">
            <ChatIcon size={18} className="text-brand" aria-hidden />
            <h2 className="m-0 text-[15px] font-semibold">Ask the agent</h2>
            {me && (
              <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted">
                <LockIcon size={14} aria-hidden /> Sees {me.regions.join(", ").toLowerCase()} records only
              </span>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5" aria-live="polite" aria-busy={busy}>
            {msgs.length === 0 ? (
              <EmptyChat suggestions={suggestions} onAsk={send} disabled={!persona} />
            ) : (
              <ol className="m-0 flex list-none flex-col gap-5 p-0">
                {msgs.map((m) =>
                  m.role === "user" ? (
                    <li key={m.id} className="self-end max-w-[85%] rounded-2xl rounded-br-md bg-brand px-4 py-2.5 text-[14.5px] text-white">
                      {m.text}
                    </li>
                  ) : (
                    <li key={m.id} className="max-w-full">
                      <AgentAnswer msg={m} fieldMap={fieldMap} onCite={(id) => openAudit(id, m.sources)} onRate={(r) => rate(m, r)} />
                    </li>
                  )
                )}
              </ol>
            )}
            <div ref={endRef} />
          </div>

          <form
            className="border-t border-line px-4 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              send(question);
            }}
          >
            {selected && (
              <div className="mb-2 flex items-center gap-2 text-xs text-muted">
                <span>Asking about</span>
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-semibold text-blue-800">
                  {selected}
                  <button type="button" aria-label={`Stop asking about ${selected}`} className="ml-0.5 inline-flex rounded-full p-0.5 hover:bg-blue-100" onClick={() => setSelected(null)}>
                    <CloseIcon size={12} aria-hidden />
                  </button>
                </span>
                <span>· &quot;this record&quot; means {selected}</span>
              </div>
            )}
            <div className="flex items-end gap-2">
              <label htmlFor="audit-q" className="sr-only">
                Your question
              </label>
              <textarea
                id="audit-q"
                ref={inputRef}
                rows={1}
                value={question}
                maxLength={500}
                placeholder={selected ? `What changed on ${selected} last week?` : "Who changed the phone number on CUS-1001?"}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send(question);
                  }
                }}
                className="min-h-11 flex-1 resize-none rounded-lg border border-gray-300 bg-white px-3.5 py-2.5 text-[14.5px] leading-snug outline-none focus:border-brand"
              />
              <button type="submit" className={cx(btn.primary, "px-4")} disabled={busy || question.trim().length < 3} aria-label="Ask">
                {busy ? <LoaderIcon size={18} className="animate-spin" aria-hidden /> : <SendIcon size={18} aria-hidden />}
                <span className="hidden sm:inline">Ask</span>
              </button>
            </div>
          </form>
        </Card>

        {/* ---------------- records + timeline ---------------- */}
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <div className="flex items-center gap-2 border-b border-line px-5 py-3.5">
              <HubIcon size={18} className="text-brand" aria-hidden />
              <h2 className="m-0 text-[15px] font-semibold">Records you can see</h2>
              <span className="ml-auto text-xs text-muted">{entities.length}</span>
            </div>
            <ul className="m-0 grid list-none grid-cols-1 gap-1 p-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              {entities.map((e) => {
                const Icon = TYPE_ICON[e.type] ?? FormIcon;
                const on = selected === e.entityId;
                return (
                  <li key={e.entityId}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSelected(on ? null : e.entityId)}
                      className={cx(
                        "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
                        on ? "bg-blue-50 ring-1 ring-blue-200" : "hover:bg-gray-50"
                      )}
                    >
                      <span className={cx("flex h-9 w-9 flex-none items-center justify-center rounded-lg", on ? "bg-brand text-white" : "bg-gray-100 text-gray-700")}>
                        <Icon size={18} aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13.5px] font-semibold">{e.entityId}</span>
                        <span className="block truncate text-xs text-muted">{e.name}</span>
                      </span>
                      <span className="text-right text-[11px] text-muted">
                        <span className="block font-semibold text-ink">{e.changes}</span>
                        changes
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className="min-w-0">
            <div className="flex items-center gap-2 border-b border-line px-5 py-3.5">
              <ClockIcon size={18} className="text-brand" aria-hidden />
              <h2 className="m-0 text-[15px] font-semibold">{selected ? `Timeline of ${selected}` : "Timeline"}</h2>
            </div>
            {selected ? (
              <Timeline rows={timeline} fieldMap={fieldMap} onOpen={setDrawer} />
            ) : (
              <p className="m-0 px-5 py-6 text-sm text-muted">Pick a record above to see every change to it, newest first. Questions about &quot;this record&quot; will then use it.</p>
            )}
          </Card>

          <Glossary fields={fields} onAsk={(q) => send(q)} />
        </div>
      </div>

      {drawer && (
        <AuditDrawer
          row={drawer}
          field={fieldMap[drawer.field]}
          onClose={() => setDrawer(null)}
          onAsk={(q) => {
            setDrawer(null);
            setSelected(drawer.entityId);
            setQuestion(q);
            setTimeout(() => inputRef.current?.focus(), 0);
          }}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ pieces */

function ModeBadge({ health }: { health: Health }) {
  const neo = health.store === "neo4j";
  const ai = health.agent.startsWith("langchain");
  return (
    <div className="flex flex-wrap gap-2 text-xs font-semibold">
      <span className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5", neo ? (health.ok ? "bg-green-100 text-green-800" : "bg-red-50 text-red-800") : "bg-gray-100 text-gray-700")}>
        <StorageIcon size={14} aria-hidden /> {neo ? (health.ok ? "Neo4j connected" : "Neo4j not reachable") : "Built-in sample data"}
      </span>
      <span className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5", ai ? "bg-violet-100 text-violet-800" : "bg-gray-100 text-gray-700")}>
        <RobotIcon size={14} aria-hidden /> {ai ? `LangChain · ${health.agent.split(":")[1]}` : "Rule-based agent (no AI key)"}
      </span>
    </div>
  );
}

function PersonaBar({ personas, active, onPick, disabled }: { personas: Persona[]; active: string; onPick: (id: string) => void; disabled: boolean }) {
  return (
    <section aria-labelledby="persona-h" className="flex flex-wrap items-center gap-3">
      <h2 id="persona-h" className="m-0 flex items-center gap-1.5 text-[13px] font-semibold text-muted">
        <PersonIcon size={16} aria-hidden /> Signed in as
      </h2>
      <div role="group" aria-labelledby="persona-h" className="flex flex-wrap gap-2">
        {personas.map((p) => {
          const on = p.userId === active;
          return (
            <button
              key={p.userId}
              type="button"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onPick(p.userId)}
              className={cx(
                "flex items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition-colors disabled:opacity-60",
                on ? "border-brand bg-blue-50" : "border-line bg-white hover:bg-gray-50"
              )}
            >
              <span className={cx("flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold", on ? "bg-brand text-white" : "bg-gray-100 text-gray-700")}>
                {p.name
                  .split(" ")
                  .map((w) => w[0])
                  .join("")}
              </span>
              <span>
                <span className="block text-[13.5px] font-semibold leading-tight">{p.name}</span>
                <span className="block text-[11.5px] text-muted">
                  {p.role} · {p.regions.length > 2 ? "all regions" : p.regions.join(", ").toLowerCase()}
                </span>
              </span>
              {on && <CheckIcon size={16} className="text-brand" aria-hidden />}
            </button>
          );
        })}
      </div>
      <p className="m-0 basis-full text-xs text-muted">Switch person to see row-level security: each one only gets answers from the regions they are allowed to see.</p>
    </section>
  );
}

function EmptyChat({ suggestions, onAsk, disabled }: { suggestions: string[]; onAsk: (q: string) => void; disabled: boolean }) {
  return (
    <div className="flex flex-col items-center gap-5 py-6 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-50 text-brand">
        <SparkIcon size={28} aria-hidden />
      </span>
      <div>
        <p className="m-0 text-[17px] font-semibold">Ask about any change</p>
        <p className="mx-auto mt-1.5 mb-0 max-w-md text-sm text-muted">
          The agent reads the audit records through four permission-checked tools and cites every statement. It never writes SQL and never edits data.
        </p>
      </div>
      <div className="flex max-w-2xl flex-wrap justify-center gap-2">
        {suggestions.map((s) => (
          <button key={s} type="button" disabled={disabled} onClick={() => onAsk(s)} className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-white px-3.5 text-[13px] text-ink hover:border-brand hover:bg-blue-50 disabled:opacity-50">
            {s}
            <ArrowRightIcon size={14} className="text-muted" aria-hidden />
          </button>
        ))}
      </div>
    </div>
  );
}

function AgentAnswer({
  msg,
  fieldMap,
  onCite,
  onRate,
}: {
  msg: Msg;
  fieldMap: Record<string, Field>;
  onCite: (id: number) => void;
  onRate: (r: "up" | "down") => void;
}) {
  const lines = msg.text.split("\n");
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 flex h-8 w-8 flex-none items-center justify-center rounded-full bg-gray-900 text-white">
        <RobotIcon size={16} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        {msg.steps.length > 0 && (
          <details className="group mb-2 rounded-lg border border-line bg-gray-50/70 text-[13px]" open={msg.streaming}>
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-muted">
              <SearchSteps n={msg.steps.length} streaming={!!msg.streaming} />
            </summary>
            <ol className="m-0 flex list-none flex-col gap-1.5 border-t border-line px-3 py-2.5">
              {msg.steps.map((s, i) => (
                <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold text-ink">{TOOL_LABEL[s.tool] ?? s.tool}</span>
                  <code className="rounded bg-white px-1.5 py-0.5 text-[11.5px] text-gray-700">{s.tool}</code>
                  <span className="text-muted">{describeArgs(s.args) || "all records you can see"}</span>
                  <span className="ml-auto text-muted">
                    {s.rows} {s.tool === "explain_field" ? "matches" : "rows"}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}

        {msg.error ? (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-900">
            <AlertIcon size={18} aria-hidden /> {msg.error}
          </div>
        ) : !msg.text && msg.streaming ? (
          <p className="m-0 flex items-center gap-2 text-sm text-muted">
            <LoaderIcon size={16} className="animate-spin" aria-hidden /> Checking the records…
          </p>
        ) : (
          <div className="rounded-2xl rounded-tl-md border border-line bg-white px-4 py-3 text-[14.5px] leading-relaxed">
            {lines.map((l, i) => {
              const bullet = l.startsWith("- ");
              const body = bullet ? l.slice(2) : l;
              return (
                <p key={i} className={cx("m-0", bullet ? "relative mt-1.5 pl-4 text-[14px]" : i > 0 && "mt-2", i === 0 && !bullet && "font-medium")}>
                  {bullet && <span aria-hidden className="absolute left-0 top-[0.6em] h-1.5 w-1.5 rounded-full bg-gray-400" />}
                  <Cited text={body} onCite={onCite} />
                </p>
              );
            })}
          </div>
        )}

        {msg.done && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted">
            {msg.done.grounded ? (
              <span className="inline-flex items-center gap-1 font-semibold text-green-700">
                <ShieldCheckIcon size={14} aria-hidden /> Grounded{msg.sources.length ? ` in ${msg.sources.length} record${msg.sources.length > 1 ? "s" : ""}` : ""}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                <AlertIcon size={14} aria-hidden /> Not verified
              </span>
            )}
            <span>{msg.done.latencyMs < 1000 ? `${msg.done.latencyMs} ms` : `${(msg.done.latencyMs / 1000).toFixed(1)} s`}</span>
            {msg.meta && <span>{msg.meta.agent === "rule-based" ? "rule-based" : msg.meta.agent.replace("langchain:", "LangChain · ")}</span>}
            {msg.done.fallback && (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <InfoIcon size={14} aria-hidden /> {msg.done.fallback}
              </span>
            )}
            <span className="ml-auto inline-flex gap-1">
              <RateButton on={msg.rated === "up"} disabled={!!msg.rated} label="Helpful" onClick={() => onRate("up")}>
                <HeartIcon size={14} aria-hidden />
              </RateButton>
              <RateButton on={msg.rated === "down"} disabled={!!msg.rated} label="Not helpful" onClick={() => onRate("down")}>
                <SentimentSadIcon size={14} aria-hidden />
              </RateButton>
            </span>
          </div>
        )}
        {msg.sources.length > 0 && msg.done && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {msg.sources.slice(0, 8).map((r) => (
              <button key={r.auditId} type="button" onClick={() => onCite(r.auditId)} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-white px-2 py-1 text-[11.5px] hover:border-brand">
                <span className="font-semibold text-brand">#{r.auditId}</span>
                <span className="text-muted">
                  {r.entityId} · {fieldMap[r.field]?.label ?? r.fieldLabel}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function SearchSteps({ n, streaming }: { n: number; streaming: boolean }) {
  return (
    <>
      {streaming ? <LoaderIcon size={14} className="animate-spin" aria-hidden /> : <BookIcon size={14} aria-hidden />}
      <span>
        {streaming ? "Working" : "How I answered"} · {n} tool call{n > 1 ? "s" : ""}
      </span>
    </>
  );
}

function RateButton({ on, disabled, label, onClick, children }: { on: boolean; disabled: boolean; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cx("inline-flex h-7 w-7 items-center justify-center rounded-md border", on ? "border-brand bg-blue-50 text-brand" : "border-line bg-white text-muted hover:text-ink disabled:opacity-40")}
    >
      {children}
    </button>
  );
}

function Cited({ text, onCite }: { text: string; onCite: (id: number) => void }) {
  return (
    <>
      {splitCitations(text).map((s, i) =>
        s.kind === "text" ? (
          <span key={i}>{s.text}</span>
        ) : (
          <span key={i} className="whitespace-nowrap">
            {s.ids.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => onCite(id)}
                aria-label={`Open audit record ${id}`}
                className="mx-0.5 inline-flex items-center rounded-md bg-blue-50 px-1.5 py-0.5 align-baseline text-[11.5px] font-semibold text-blue-800 hover:bg-blue-100"
              >
                #{id}
              </button>
            ))}
          </span>
        )
      )}
    </>
  );
}

function show(v: string | null, f?: Field) {
  if (v === null || v === "") return "(empty)";
  const label = f?.valueMap?.[v];
  if (label) return label.toLowerCase() === v.toLowerCase() ? label : `${label} (${v})`;
  if (f?.code === "CR_LMT" && /^\d+$/.test(v)) return Number(v).toLocaleString("en-IN");
  return v;
}

function Timeline({ rows, fieldMap, onOpen }: { rows: AuditRow[]; fieldMap: Record<string, Field>; onOpen: (r: AuditRow) => void }) {
  if (!rows.length) return <p className="m-0 px-5 py-6 text-sm text-muted">Loading…</p>;
  return (
    <ol className="m-0 max-h-[420px] list-none overflow-y-auto px-5 py-4">
      {rows.map((r, i) => {
        const f = fieldMap[r.field];
        return (
          <li key={r.auditId} className="relative pb-4 pl-6 last:pb-0">
            {i < rows.length - 1 && <span aria-hidden className="absolute left-[5px] top-3 bottom-0 w-px bg-line" />}
            <span aria-hidden className={cx("absolute left-0 top-1.5 h-[11px] w-[11px] rounded-full border-2 bg-white", r.source === "batch" ? "border-gray-400" : "border-brand")} />
            <button type="button" onClick={() => onOpen(r)} className="w-full rounded-lg px-2 py-1 -mx-2 text-left hover:bg-gray-50">
              <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted">
                <span>{formatWhen(r.changedAt)}</span>
                <span>· {r.changedByName}</span>
                <span className="ml-auto font-semibold text-brand">#{r.auditId}</span>
              </span>
              <span className="mt-0.5 block text-[13.5px] font-semibold">{f?.label ?? r.fieldLabel}</span>
              <span className="mt-0.5 block text-[13px]">
                <span className="text-muted line-through decoration-gray-300">{show(r.oldValue, f)}</span>
                <span className="mx-1.5 text-muted">→</span>
                <span>{show(r.newValue, f)}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Glossary({ fields, onAsk }: { fields: Field[]; onAsk: (q: string) => void }) {
  return (
    <Card>
      <details>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3.5">
          <BookIcon size={18} className="text-brand" aria-hidden />
          <span className="text-[15px] font-semibold">Field glossary</span>
          <span className="ml-auto text-xs text-muted">{fields.length} fields · what RAG searches</span>
        </summary>
        <ul className="m-0 list-none border-t border-line p-0">
          {fields.map((f) => (
            <li key={f.code} className="flex items-start gap-3 border-b border-line px-5 py-2.5 last:border-0">
              <code className="mt-0.5 rounded bg-gray-100 px-1.5 py-0.5 text-[11.5px]">{f.code}</code>
              <span className="min-w-0 flex-1 text-[13px]">
                <span className="font-semibold">{f.label}</span>
                {f.sensitive && (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 text-[11px] text-amber-800">
                    <LockIcon size={11} aria-hidden /> masked
                  </span>
                )}
                <span className="block text-muted">{f.description}</span>
              </span>
              <button type="button" onClick={() => onAsk(`What does ${f.code} mean?`)} className="text-xs font-semibold text-brand hover:underline">
                Ask
              </button>
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}

function AuditDrawer({ row, field, onClose, onAsk }: { row: AuditRow; field?: Field; onClose: () => void; onAsk: (q: string) => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const items: [string, ReactNode][] = [
    ["Record", `${row.entityId} · ${row.entityName}`],
    ["Field", `${field?.label ?? row.fieldLabel} (${row.field})`],
    ["Changed by", row.changedByName],
    ["When", `${formatWhen(row.changedAt)} IST`],
    ["Through", row.source === "batch" ? "Nightly batch job" : row.source === "api" ? "API" : "Screen"],
  ];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-gray-900/30" onClick={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="drawer-h"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl"
      >
        <header className="flex items-center gap-2 border-b border-line px-5 py-4">
          <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-bold text-blue-800">#{row.auditId}</span>
          <h2 id="drawer-h" className="m-0 text-base font-semibold">
            Audit record
          </h2>
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-gray-100">
            <CloseIcon size={18} aria-hidden />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-5">
          <div className="rounded-xl border border-line p-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Change</div>
            <div className="mt-2 grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm">
              <span className="text-muted">Before</span>
              <span className="break-words text-gray-600 line-through decoration-gray-300">{show(row.oldValue, field)}</span>
              <span className="text-muted">After</span>
              <span className="break-words font-semibold">{show(row.newValue, field)}</span>
            </div>
            {field?.sensitive && (
              <p className="mt-3 mb-0 flex items-center gap-1.5 text-xs text-amber-800">
                <LockIcon size={13} aria-hidden /> Sensitive field: values are masked for everyone, including the AI.
              </p>
            )}
          </div>
          <dl className="mt-5 grid grid-cols-[110px_1fr] gap-y-2.5 text-sm">
            {items.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted">{k}</dt>
                <dd className="m-0">{v}</dd>
              </div>
            ))}
          </dl>
          {field && (
            <div className="mt-6 rounded-xl bg-gray-50 p-4 text-[13px]">
              <div className="mb-1 flex items-center gap-1.5 font-semibold">
                <BookIcon size={14} aria-hidden /> What this field means
              </div>
              <p className="m-0 text-muted">{field.description}</p>
              {Object.keys(field.valueMap).length > 0 && (
                <p className="mt-2 mb-0 text-muted">
                  {Object.entries(field.valueMap)
                    .map(([k, v]) => `${k} = ${v}`)
                    .join(" · ")}
                </p>
              )}
            </div>
          )}
        </div>
        <footer className="border-t border-line px-5 py-4">
          <button type="button" className={cx(btn.secondary, "w-full")} onClick={() => onAsk(`Who else changed the ${(field?.label ?? row.fieldLabel).toLowerCase()} on ${row.entityId}?`)}>
            <ChatIcon size={16} aria-hidden /> Ask about this field on {row.entityId}
          </button>
        </footer>
      </aside>
    </div>
  );
}
