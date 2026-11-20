// Test helpers: a throwaway data folder (DATA_DIR), a fake clock, an HTTP client with demo sign-in,
// and a scripted test double that makes the "model" output exactly the attack text.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.js";
import { AiError } from "../src/runner.js";

export const START = Date.parse("2026-11-21T10:00:00Z");

export async function startApp({ model, ...options } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "brightleaf-test-"));
  process.env.DATA_DIR = dir;
  const clock = { t: START, now() { return this.t; }, advance(ms) { this.t += ms; } };
  const logs = [];
  const { app, ctx, close } = createApp({ model, now: () => clock.now(), scheduler: false, log: (m) => logs.push(m), sendDelayMs: 30_000, ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function signIn(userId = "u-asha") {
    const r = await fetch(`${base}/api/demo-signin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
    return r.headers.get("set-cookie").split(";")[0];
  }
  async function call(method, path, cookie, body) {
    const r = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  // Runs a chat question and returns all streamed events.
  async function chat(cookie, message, { onEvent } = {}) {
    const r = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ message }) });
    if (!r.ok) return { status: r.status, events: [], body: await r.json() };
    const events = [];
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        events.push(ev);
        if (onEvent) await onEvent(ev);
      }
    }
    const answer = events.find((e) => e.type === "answer")?.envelope ?? null;
    return { status: r.status, events, answer, error: events.find((e) => e.type === "error") ?? null, text: answer ? plain(answer) : null };
  }
  return {
    base, ctx, clock, logs, signIn, chat,
    get: (p, c) => call("GET", p, c),
    post: (p, c, b = {}) => call("POST", p, c, b),
    async close() {
      close();
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function plain(envelope) {
  return envelope.segments.map((s) => (s.type === "fact" ? s.display : s.text)).join("");
}

let idn = 0;
export const toolCall = (name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `t${++idn}`, name, input }] });
export const toolCalls = (...calls) => ({ stop_reason: "tool_use", content: calls.map(([name, input]) => ({ type: "tool_use", id: `t${++idn}`, name, input })) });
export const final = (status, answer, confidence = "high") => toolCall("give_answer", { status, answer, confidence });
export const text = (t) => ({ stop_reason: "end_turn", content: [{ type: "text", text: t }] });

// Scripted test double. Each item is a response, a function(params) -> response, or an Error to throw.
// When the script runs out it repeats the last item (a "stubborn" model).
export function scripted(items) {
  const calls = [];
  const model = {
    name: "double",
    calls,
    aborted: 0,
    async create(params) {
      calls.push(params);
      const item = items[Math.min(calls.length - 1, items.length - 1)];
      const out = typeof item === "function" ? await item(params, model) : item;
      if (out instanceof Error) throw out;
      return structuredClone(out);
    },
  };
  return model;
}

// A double that follows a per-question plan. plan() returns a list of steps; each step gets the parsed
// tool results so far and returns a response. The step index = number of tool-result turns since the question.
// Past the end of the plan it repeats the last step (a stubborn model).
export function planned() {
  const model = {
    plan: () => [() => final("answered", "ok")],
    calls: [],
    aborted: 0,
    async create(params) {
      model.calls.push(params);
      const qi = params.messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
      const turns = params.messages.slice(qi + 1).filter((m) => m.role === "user" && Array.isArray(m.content));
      const results = turns.flatMap((m) => m.content.filter((b) => b.type === "tool_result").map((b) => { try { return JSON.parse(b.content); } catch { return { raw: b.content }; } }));
      const steps = model.plan();
      const out = await steps[Math.min(turns.length, steps.length - 1)](results, params, model);
      if (out instanceof Error) throw out;
      return structuredClone(out);
    },
  };
  return model;
}

// A step that waits until the request is aborted (for Stop and timeout tests).
export function hang() {
  return (params, model) =>
    new Promise((_, reject) => {
      params.signal.addEventListener("abort", () => { model.aborted += 1; reject(new AiError("aborted")); }, { once: true });
    });
}

export { AiError };
