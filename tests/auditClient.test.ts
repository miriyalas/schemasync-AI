import { describe, expect, it, vi } from "vitest";
import { askStream, describeArgs, formatWhen, getJSON, parseSSE, splitCitations, type AuditEvent } from "@/lib/auditClient";

describe("parseSSE", () => {
  it("returns complete events and keeps the partial rest", () => {
    const buf = 'event: step\ndata: {"type":"step","tool":"search_changes","args":{},"rows":2}\n\nevent: answer\ndata: {"type":"answer","text":"Hi"}\n\nevent: done\ndata: {"type":"do';
    const { events, rest } = parseSSE(buf);
    expect(events.map((e) => e.type)).toEqual(["step", "answer"]);
    expect(rest).toBe('event: done\ndata: {"type":"do');
  });
  it("skips blocks without data and malformed JSON", () => {
    expect(parseSSE(": ping\n\ndata: {bad\n\n").events).toEqual([]);
  });
  it("handles CRLF", () => {
    expect(parseSSE('data: {"type":"answer","text":"x"}\r\n\r\n').events).toHaveLength(1);
  });
});

describe("splitCitations", () => {
  it("splits text and citation chips", () => {
    expect(splitCitations("Changed by Asha [audit:1012] and Joseph [audit: 1047, 1048].")).toEqual([
      { kind: "text", text: "Changed by Asha " },
      { kind: "cite", ids: [1012] },
      { kind: "text", text: " and Joseph " },
      { kind: "cite", ids: [1047, 1048] },
      { kind: "text", text: "." },
    ]);
  });
  it("plain text stays one segment", () => {
    expect(splitCitations("No changes.")).toEqual([{ kind: "text", text: "No changes." }]);
    expect(splitCitations("")).toEqual([]);
  });
});

describe("formatting", () => {
  it("formatWhen keeps the recorded India time", () => {
    expect(formatWhen("2026-12-07T23:47+05:30")).toBe("7 Dec 2026, 23:47");
    expect(formatWhen("2026-12-07T23:47+05:30", false)).toBe("7 Dec, 23:47");
    expect(formatWhen(null)).toBe("");
  });
  it("describeArgs drops empty values and shortens dates", () => {
    expect(describeArgs({ field: "PH_NO", entity_id: "CUS-1001", since: "2026-12-01T00:00:00+05:30", until: null })).toBe("field: PH_NO · entity id: CUS-1001 · since: 1 Dec");
  });
});

function streamOf(chunks: string[]) {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      chunks.forEach((x) => c.enqueue(enc.encode(x)));
      c.close();
    },
  });
}

describe("askStream", () => {
  it("emits events across chunk boundaries and sends persona + record", async () => {
    const fetchImpl = vi.fn(async () => new Response(streamOf(['data: {"type":"answer","te', 'xt":"Hello"}\n\ndata: {"type":"done","requestId":"r1","latencyMs":5,"grounded":true,"questionType":"who","fallback":null}'])));
    const got: AuditEvent[] = [];
    await askStream("who?", { persona: "u.asha", entityId: "ACC-2001", onEvent: (e) => got.push(e) }, fetchImpl as unknown as typeof fetch);
    expect(got.map((e) => e.type)).toEqual(["answer", "done"]);
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-Demo-User"]).toBe("u.asha");
    expect(JSON.parse(init.body as string)).toEqual({ question: "who?", entityId: "ACC-2001" });
  });
  it("turns an HTTP error into an error event", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ detail: "Too many questions; wait a minute" }), { status: 429 }));
    const got: AuditEvent[] = [];
    await askStream("q??", { persona: "u.asha", onEvent: (e) => got.push(e) }, fetchImpl as unknown as typeof fetch);
    expect(got).toEqual([{ type: "error", message: "Too many questions; wait a minute" }]);
  });
  it("falls back to a generic message when the error body is not JSON", async () => {
    const fetchImpl = vi.fn(async () => new Response("oops", { status: 502 }));
    const got: AuditEvent[] = [];
    await askStream("q??", { persona: "u.asha", onEvent: (e) => got.push(e) }, fetchImpl as unknown as typeof fetch);
    expect(got[0]).toEqual({ type: "error", message: "The agent did not answer (HTTP 502)." });
  });
  it("validation errors get a friendly message", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ detail: [{ msg: "too short" }] }), { status: 422 }));
    const got: AuditEvent[] = [];
    await askStream("q", { persona: "u.asha", onEvent: (e) => got.push(e) }, fetchImpl as unknown as typeof fetch);
    expect(got[0]).toEqual({ type: "error", message: "Check the question and try again." });
  });
});

describe("getJSON", () => {
  it("sends the persona and throws on HTTP errors", async () => {
    const ok = vi.fn(async () => new Response('{"a":1}'));
    expect(await getJSON("/x", "u.meera", ok as unknown as typeof fetch)).toEqual({ a: 1 });
    expect((ok.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toEqual({ "X-Demo-User": "u.meera" });
    const bad = vi.fn(async () => new Response("", { status: 404 }));
    await expect(getJSON("/x", undefined, bad as unknown as typeof fetch)).rejects.toThrow("HTTP 404");
  });
});
