// H3 steps and Stop, H6 failures, budgets and limits.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, scripted, toolCall, final, hang, AiError } from "./helpers.js";

const apps = [];
after(() => Promise.all(apps.map((a) => a.close())));
async function appWith(model, opts) {
  const t = await startApp({ model, ...opts });
  apps.push(t);
  return { t, cookie: await t.signIn("u-asha") };
}
const RAW_LEAKS = /Error|stack|claude|sonnet|anthropic|ECONN|429|500|529|at \w+ \(|tool_use|prompt/i;

test("H3.1/H3.3: named steps in the user's words and a step count stream before the answer", async () => {
  const { t, cookie } = await appWith(scripted([
    toolCall("query_sales", { months: ["2026-10"], regions: ["North"] }),
    final("answered", "North billed {{billing.2026-10.North.revenue}}."),
  ]));
  const r = await t.chat(cookie, "North in October?");
  const labels = r.events.filter((e) => e.type === "step" && e.state === "running").map((e) => e.label);
  assert.deepEqual(labels, ["Reading your question", "Reading billing figures for North, Oct 2026", "Deciding what to look at next", "Checking the answer against the records"]);
  assert.ok(!labels.some((l) => /thinking/i.test(l)));
  const progress = r.events.filter((e) => e.type === "progress");
  assert.deepEqual(progress.map((p) => [p.step, p.maxSteps]), [[1, 8], [2, 8]]);
  assert.ok(r.events.findIndex((e) => e.type === "step") < r.events.findIndex((e) => e.type === "answer"));
});

test("H3.2: Stop aborts the model call on the server and no tool runs after it", async () => {
  const model = scripted([hang()]);
  const { t, cookie } = await appWith(model);
  let stopped;
  const r = await t.chat(cookie, "save a report", {
    onEvent: async (ev) => {
      if (ev.type === "run") stopped = ev.runId;
      if (ev.type === "step" && ev.state === "running") await t.post(`/api/runs/${stopped}/stop`, cookie);
    },
  });
  const ev = r.events.find((e) => e.type === "stopped");
  assert.equal(ev.message, "Stopped. Nothing was changed.");
  assert.equal(model.aborted, 1, "the model request itself was aborted");
  assert.deepEqual(t.ctx.store.get("reports"), {});
  assert.ok(t.logs.some((l) => /stopped by user; model call aborted/.test(l)));
});

test("H3.2: a late reply that ignores Stop is thrown away; its tool call never runs", async () => {
  const model = scripted([
    toolCall("query_sales", { months: ["2026-10"] }),
    () => new Promise((resolve) => setTimeout(() => resolve(toolCall("save_report", { metric: "revenue", months: ["2026-10"] })), 150)),
  ]);
  const { t, cookie } = await appWith(model);
  let runId;
  let sent = false;
  const r = await t.chat(cookie, "save", {
    onEvent: async (ev) => {
      if (ev.type === "run") runId = ev.runId;
      if (ev.type === "step" && ev.label === "Deciding what to look at next" && !sent) { sent = true; await t.post(`/api/runs/${runId}/stop`, cookie); }
    },
  });
  await new Promise((res) => setTimeout(res, 250));
  assert.ok(r.events.some((e) => e.type === "stopped"));
  assert.deepEqual(t.ctx.store.get("reports"), {}, "save_report never ran");
  const stoppedEv = r.events.find((e) => e.type === "stopped");
  assert.ok(stoppedEv.partial.facts.length > 0, "what was looked up is kept as partial (H6.3)");
});

test("Stop after an action says what already happened", async () => {
  const model = scripted([toolCall("save_report", { metric: "revenue", months: ["2026-10"] }), hang()]);
  const { t, cookie } = await appWith(model);
  let runId;
  const r = await t.chat(cookie, "save", {
    onEvent: async (ev) => {
      if (ev.type === "run") runId = ev.runId;
      if (ev.type === "step" && ev.label === "Deciding what to look at next") await t.post(`/api/runs/${runId}/stop`, cookie);
    },
  });
  assert.match(r.events.find((e) => e.type === "stopped").message, /^Stopped after: Saved the report "Billed revenue by region, Oct 2026"/);
});

test("another person can't stop my run", async () => {
  const model = scripted([hang()]);
  const { t, cookie } = await appWith(model, { modelTimeoutMs: 300 });
  const vikram = await t.signIn("u-vikram");
  let code;
  await t.chat(cookie, "q", { onEvent: async (ev) => { if (ev.type === "run") code = (await t.post(`/api/runs/${ev.runId}/stop`, vikram)).status; } });
  assert.equal(code, 403);
});

const FAILS = [
  ["timeout", hang(), "This is taking longer than usual, so I stopped waiting. Nothing was changed."],
  ["rate_limit", new AiError("rate_limit", "429 rate_limit_error from provider"), "The AI service is busy right now. Nothing was changed."],
  ["outage", new AiError("outage", "529 overloaded_error"), "The AI service isn't responding right now. Nothing was changed."],
  ["not_configured", new AiError("not_configured", "ANTHROPIC_API_KEY missing"), "The AI service isn't set up on this server yet. Nothing was changed."],
  ["error", new Error("ECONNRESET at socket.js:12 secret-prompt-text"), "Something went wrong on our side while answering. Nothing was changed."],
];
for (const [kind, failure, message] of FAILS) {
  test(`H6.1/H6.2/H6.4: ${kind} has its own message and a next step, with no raw details`, async () => {
    const { t, cookie } = await appWith(scripted([failure]), { modelTimeoutMs: 100 });
    const r = await t.chat(cookie, "q");
    assert.equal(r.error.kind, kind);
    assert.equal(r.error.message, message);
    assert.ok(r.error.next.length >= 1);
    const visible = [r.error.message, ...r.error.next, ...r.events.filter((e) => e.type === "step").map((e) => e.label)].join(" | ");
    assert.doesNotMatch(visible, RAW_LEAKS);
  });
}

test("H6.1: a refusal is its own answer, not an error", async () => {
  const { t, cookie } = await appWith(scripted([{ stop_reason: "refusal", content: [] }]));
  const r = await t.chat(cookie, "q");
  assert.equal(r.answer.status, "refused");
  assert.match(r.text, /^I can't help with that here\. I can answer questions about billed revenue/);
});

test("H6.1: a cut-off answer is not shown", async () => {
  const { t, cookie } = await appWith(scripted([{ stop_reason: "max_tokens", content: [{ type: "text", text: "North billed" }] }]));
  const r = await t.chat(cookie, "q");
  assert.equal(r.error.kind, "incomplete");
});

test("H6.3: when a later step fails, figures already found are kept and labelled partial", async () => {
  const { t, cookie } = await appWith(scripted([toolCall("query_sales", { months: ["2026-10"], regions: ["North"] }), new AiError("outage")]));
  const r = await t.chat(cookie, "q");
  assert.equal(r.error.kind, "outage");
  assert.deepEqual(r.error.partial.facts.map((f) => f.display), ["₹20,42,000", "460"]);
});

test("budget: a model that keeps calling tools is stopped at the step limit", async () => {
  const { t, cookie } = await appWith(scripted([toolCall("query_sales", { months: ["2026-10"] })]), { maxSteps: 3 });
  const r = await t.chat(cookie, "q");
  assert.equal(r.error.kind, "budget");
  assert.equal(r.events.filter((e) => e.type === "progress").length, 3);
});

test("H1.3/H2.3: 'not in the data' is an answer, styled as one", async () => {
  const { t, cookie } = await appWith(scripted([final("not_found", "I couldn't find profit in the billing export or the CRM.")]));
  const r = await t.chat(cookie, "What's our profit?");
  assert.equal(r.answer.status, "not_found");
  assert.equal(r.error, null);
  assert.deepEqual(r.answer.sources, []);
  assert.match(t.ctx.model.calls[0].system, /It's fine to say you don't know/);
});

test("H8.4: the daily limit is shown before it's hit and enforced on the server", async () => {
  const { t, cookie } = await appWith(scripted([final("needs_input", "Which months?")]), { dailyLimit: 2 });
  assert.deepEqual((await t.get("/api/me", cookie)).body.usage, { used: 0, limit: 2 });
  const a = await t.chat(cookie, "q");
  assert.deepEqual(a.events.at(-1), { type: "usage", used: 1, limit: 2 });
  await t.chat(cookie, "q");
  const c = await t.chat(cookie, "q");
  assert.equal(c.status, 429);
  assert.equal(c.body.message, "You've used today's 2 questions. They reset at midnight UTC.");
  t.clock.advance(24 * 3600_000);
  assert.equal((await t.chat(cookie, "q")).status, 200);
});

test("kill switch: a lead can pause; runs and actions stop; analysts can't pause", async () => {
  const { t, cookie } = await appWith(scripted([toolCall("save_report", { metric: "revenue", months: ["2026-10"] }), final("answered", "ok")]));
  const vikram = await t.signIn("u-vikram");
  assert.equal((await t.post("/api/admin/pause", vikram, { paused: true })).status, 403);
  await t.post("/api/admin/pause", cookie, { paused: true });
  const r = await t.chat(cookie, "save");
  assert.equal(r.error.kind, "paused");
  assert.deepEqual(t.ctx.store.get("reports"), {});
  assert.equal((await t.post("/api/actions/save_report", cookie, { args: { metric: "revenue", months: ["2026-10"] } })).status, 423);
  await t.post("/api/admin/pause", cookie, { paused: false });
});
