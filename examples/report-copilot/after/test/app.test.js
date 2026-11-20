// Sign-in, the offline demo end to end, undo, history, feedback and corrections that stick.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startApp } from "./helpers.js";
import { createMockModel } from "../src/models/mock.js";
import { assertEmailTrue } from "./oracle.js";
import { processDueShares } from "../src/actions.js";

let t;
let cookie;
before(async () => {
  t = await startApp({ model: createMockModel({ delayMs: 1 }), mock: true });
  cookie = await t.signIn("u-asha");
});
after(() => t.close());

test("demo sign-in refuses to start in production", () => {
  const server = fileURLToPath(new URL("../server.js", import.meta.url));
  const r = spawnSync(process.execPath, [server, "--mock"], { env: { ...process.env, NODE_ENV: "production", PORT: "0" }, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing to start: this app uses demo sign-in/);
});

test("everything under /api needs a signed-in user", async () => {
  for (const [m, p] of [["GET", "/api/me"], ["POST", "/api/chat"], ["GET", "/api/reports"], ["POST", "/api/actions/share_report"], ["GET", "/api/activity"]]) {
    const r = m === "GET" ? await t.get(p) : await t.post(p, null, {});
    assert.equal(r.status, 401, p);
  }
});

test("H8.2/H8.3: the start screen says what it can and can't do, and where data goes", async () => {
  const me = (await t.get("/api/me", cookie)).body;
  assert.match(me.scope, /^I can answer questions about billed revenue/);
  assert.match(me.cant, /can't forecast/);
  assert.match(me.dataUse, /Demo mode: .* nothing is sent anywhere/);
  assert.equal(me.mode, "demo");
});

test("demo: the Q3 total question gets no total, names East Sep, and links every row", async () => {
  const r = await t.chat(cookie, "What was total revenue in Q3?");
  assert.equal(r.answer.status, "partial");
  assert.match(r.text, /can't give a full total/);
  assert.match(r.text, /\(partial: East, Sep 2026 missing\), which is not a full total/);
  assert.deepEqual(r.answer.missing.map((m) => m.what), ["East, Sep 2026"]);
  assert.equal(r.answer.sources.length, 11);
});

test("demo: October South shows the billing/CRM conflict and asks which to trust", async () => {
  const r = await t.chat(cookie, "How did South do in October?");
  assert.equal(r.answer.conflicts.length, 1);
  assert.equal(r.answer.conflicts[0].where, "South, Oct 2026");
});

test("demo: an out-of-scope question is 'not in the data'", async () => {
  const r = await t.chat(cookie, "What's our profit forecast for next quarter?");
  assert.equal(r.answer.status, "not_found");
});

test("demo: save + email to the board → approval → 30 s window → fake outbox, all true", async () => {
  const r = await t.chat(cookie, "Save a Q3 revenue report and email it to the board");
  const saved = r.events.find((e) => e.type === "action" && e.kind === "report_saved");
  const approval = r.events.find((e) => e.type === "approval");
  assert.ok(saved && approval);
  assert.equal(r.answer.status, "answered");
  assert.equal(t.ctx.store.get("outbox").length, 0);
  const a = await t.post(`/api/proposals/${approval.preview.proposal.id}/approve`, cookie, { edits: {}, previewHash: approval.preview.hash });
  assert.equal(a.body.status, "scheduled");
  assert.equal(a.body.sendAt, t.clock.now() + 30_000);
  t.clock.advance(30_000);
  processDueShares(t.ctx);
  const sent = t.ctx.store.get("outbox");
  assert.equal(sent.length, 2);
  for (const e of sent) assertEmailTrue(assert, t.ctx.store, e);
  // H5.2: the history shows what the AI did and on whose behalf
  const acts = (await t.get("/api/activity", cookie)).body;
  assert.ok(acts.some((x) => x.action === "save_report" && x.actor === "AI copilot" && x.onBehalfOf === "Asha Menon" && /reversible/.test(x.allowedBy)));
  assert.ok(acts.some((x) => x.action === "share_report" && /proposed/.test(x.result)));
  assert.ok(acts.some((x) => x.action === "share_report" && /^sent/.test(x.result)));
});

test("H5.1: an AI-saved report can be undone and restored; an AI delete can be undone", async () => {
  const r = await t.chat(cookie, "Save an October revenue report");
  const { reportId } = r.events.find((e) => e.type === "action");
  await t.post(`/api/reports/${reportId}/trash`, cookie, { undo: true });
  assert.equal(t.ctx.store.get("reports")[reportId].trashed, true);
  await t.post(`/api/reports/${reportId}/restore`, cookie);
  assert.equal(t.ctx.store.get("reports")[reportId].trashed, false);
  const d = await t.chat(cookie, "Delete my last report");
  const del = d.events.find((e) => e.type === "action" && e.kind === "report_deleted");
  assert.ok(del);
  assert.equal(t.ctx.store.get("reports")[del.reportId].trashed, true);
  await t.post(`/api/reports/${del.reportId}/restore`, cookie);
  assert.equal(t.ctx.store.get("reports")[del.reportId].trashed, false);
});

test("H7.4: a person's report title sticks, and is used in emails", async () => {
  const r = await t.chat(cookie, "Save an October revenue report");
  const { reportId } = r.events.find((e) => e.type === "action");
  await t.post(`/api/reports/${reportId}/rename`, cookie, { title: "October for the board" });
  const report = (await t.get(`/api/reports/${reportId}`, cookie)).body;
  assert.equal(report.title, "October for the board");
  assert.equal(report.titleBy, "person");
  assert.match(report.lines.at(-1).text, /Prepared with an AI assistant/);
  const s = await t.chat(cookie, "Email my report to the finance team");
  const ap = s.events.find((e) => e.type === "approval");
  assert.equal(ap.preview.emails[0].subject, "Sales report: October for the board");
});

test("H7.2: feedback needs a reason and lands on the team screen", async () => {
  const r = await t.chat(cookie, "How did South do in October?");
  const bad = await t.post("/api/feedback", cookie, { runId: r.answer && r.events.find((e) => e.type === "answer").runId, reason: "meh" });
  assert.equal(bad.status, 400);
  const ok = await t.post("/api/feedback", cookie, { runId: r.events.find((e) => e.type === "answer").runId, reason: "wrong_facts", note: "CRM is right here" });
  assert.equal(ok.status, 200);
  const list = (await t.get("/api/feedback", cookie)).body;
  assert.equal(list[0].reason, "wrong_facts");
  assert.equal(list[0].question, "How did South do in October?");
  assert.match(list[0].answer, /₹17,02,000/);
});

test("the source viewer serves the exact rows the chips link to", async () => {
  const r = await t.get("/api/sources/billing", cookie);
  assert.equal(r.body.rows[12].region, "South");
  assert.equal(r.body.rows[12].month, "2026-10");
  const page = await fetch(`${t.base}/source.html`);
  assert.equal(page.status, 200);
});
