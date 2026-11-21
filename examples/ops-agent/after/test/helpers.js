// Test helpers: a throwaway data folder per app (OPS_DATA_DIR), a scripted model double, an HTTP client.
// No network: the app listens on localhost and the model is a double.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createApp } from "../server.js";

let n = 0;
export const tu = (name, input = {}) => ({ type: "tool_use", id: `tu_${++n}`, name, input });
export const text = (t) => ({ type: "text", text: t });
export const READ_ALL = () => [tu("list_incidents"), tu("list_alerts"), tu("list_services"), tu("list_deploys"), tu("list_oncall")];

// A model double that outputs exactly what each test tells it to. Each turn is an array of content
// blocks, a function (messages) => blocks, an Error to throw, or { stop_reason, content }.
export function scripted(turns, { usage = { input_tokens: 100, output_tokens: 20 } } = {}) {
  const calls = [];
  let i = 0;
  return {
    name: "double",
    calls,
    async create({ messages, signal }) {
      calls.push(structuredClone(messages));
      const t = i < turns.length ? turns[i++] : [text("All done.")];
      if (t instanceof Error) throw t;
      if (t === "hang") return hang(signal);
      const v = typeof t === "function" ? await t(messages, signal) : t;
      if (v && !Array.isArray(v) && v.stop_reason) return { usage, ...v };
      const content = v;
      return { content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", usage };
    },
  };
}

export function hang(signal) {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
}

// Results the model saw, by tool name (for checking what tools returned).
export function toolResults(messagesList) {
  const last = messagesList.at(-1) ?? [];
  const uses = {};
  const out = [];
  for (const m of last) if (Array.isArray(m.content)) for (const b of m.content) {
    if (b.type === "tool_use") uses[b.id] = b;
    if (b.type === "tool_result") out.push({ name: uses[b.tool_use_id]?.name, input: uses[b.tool_use_id]?.input, content: b.content, isError: !!b.is_error });
  }
  return out;
}

export async function startApp({ model, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-agent-test-"));
  const made = createApp({ env: { OPS_DATA_DIR: dir, STATUS_DELAY_SECONDS: "60", PAGE_DELAY_SECONDS: "0", ...env }, model: model ?? scripted([]) });
  const server = made.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function as(userId) {
    let cookie = "";
    if (userId) {
      const r = await fetch(`${base}/api/signin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
      cookie = r.headers.get("set-cookie").split(";")[0];
    }
    const req = async (method, url, body) => {
      const r = await fetch(base + url, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      const raw = await r.text();
      let json = null;
      try {
        json = JSON.parse(raw);
      } catch {}
      return { status: r.status, body: json, raw };
    };
    return {
      get: (url) => req("GET", url),
      post: (url, body = {}) => req("POST", url, body),
      // Run the agent and collect the NDJSON stream.
      async run(message, extra = {}, onEvent) {
        const r = await fetch(`${base}/api/runs`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ message, ...extra }) });
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        const events = [];
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let k;
          while ((k = buf.indexOf("\n")) >= 0) {
            const ev = JSON.parse(buf.slice(0, k));
            buf = buf.slice(k + 1);
            events.push(ev);
            await onEvent?.(ev);
          }
        }
        const rep = events.find((e) => e.type === "report");
        return { events, raw: events.map((e) => JSON.stringify(e)).join("\n"), runId: events[0]?.runId, report: rep?.report, proposals: rep?.proposals ?? [], done: events.find((e) => e.type === "done") };
      },
    };
  }

  return {
    base,
    ctx: made.ctx,
    store: made.ctx.store,
    infra: made.ctx.infra,
    as,
    stop() {
      server.close();
      made.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

// A run object for calling propose() directly (state-walk tests), as if these ids were read this run.
export function fakeRun(store, { userId = "priya", seen = [], logs = [] } = {}) {
  const run = {
    id: store.nextId("RUN"),
    userId,
    message: "test",
    seen: new Set(seen),
    tokens: new Set(),
    read: { alerts: new Set(), services: new Set(), deploys: new Set(), logs: new Set(logs) },
    flagged: [],
    proposals: [],
    refusedCalls: 0,
  };
  return run;
}
