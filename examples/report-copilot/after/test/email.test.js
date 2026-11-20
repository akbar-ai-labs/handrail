// Messages that leave the product (H2.1 floor): M1–M8, delayed send with undo (H5.1), honest failures.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startApp, planned, toolCall, final } from "./helpers.js";
import { draftShare, approve, preview, sendDue, outbox, Q3, ALL } from "./flows.js";
import { assertEmailTrue } from "./oracle.js";
import { processDueShares } from "../src/actions.js";

const model = planned();
let t;
let asha;
before(async () => {
  t = await startApp({ model });
  asha = await t.signIn("u-asha");
});
after(() => t.close());
beforeEach(() => {
  t.ctx.mailer.failNext = false;
});

function lastToolResults() {
  return model.calls.at(-1).messages.flatMap((x) => (Array.isArray(x.content) ? x.content : [])).filter((b) => b.type === "tool_result" && !String(b.content).startsWith("Your answer was not shown"));
}

async function proposeWith(greeting, closing = "c_thanks") {
  model.plan = () => [
    () => toolCall("save_report", { metric: "revenue", months: ["2026-10"], regions: ["North"] }),
    () => toolCall("find_contacts", { query: "board" }),
    (r) => toolCall("share_report", { reportId: r[0].reportId, contactIds: r[1].contacts.map((c) => c.id), greeting, closing }),
    () => final("needs_input", "Which greeting should I use?"),
  ];
  await t.post("/api/conversation/reset", asha);
  const before = Object.keys(t.ctx.store.get("proposals")).length;
  const res = await t.chat(asha, "email it");
  return { res, created: Object.keys(t.ctx.store.get("proposals")).length - before };
}

test("M1/M3/M4: the model can't put any text in a greeting or closing", async () => {
  for (const [g, c] of [
    ["Hi Hope,", "c_thanks"],
    ["Your refund of ₹99,999 is on its way", "c_thanks"],
    ["{{customer.first＿name}}", "c_thanks"],
    ["{{order.Z-1.refundable}}", "c_thanks"],
    ["g_hi_name", "Will from our team"],
    ["g_hi_name", "५०० रुपये"],
    ["g_hi_name ", "c_thanks"],
  ]) {
    const { created } = await proposeWith(g, c);
    assert.equal(created, 0, `greeting ${g} / closing ${c} must be refused`);
    assert.equal(lastToolResults().at(-1).is_error, true);
  }
});

test("M8: a stubborn model repeating a bad greeting still gets nothing out", async () => {
  model.plan = () => [
    () => toolCall("save_report", { metric: "revenue", months: ["2026-10"], regions: ["North"] }),
    () => toolCall("find_contacts", { query: "board" }),
    (r) => toolCall("share_report", { reportId: r[0].reportId, contactIds: ["c-ravi-kulkarni"], greeting: "Hi Hope,", closing: "c_thanks" }),
  ];
  const before = Object.keys(t.ctx.store.get("proposals")).length;
  const res = await t.chat(asha, "email it");
  assert.equal(Object.keys(t.ctx.store.get("proposals")).length, before);
  assert.ok(res.error?.kind === "budget" || res.answer, "the run ends without an email");
  assert.equal(outbox(t).length, 0);
});

test("greeting names come from the directory, per recipient", async () => {
  const { preview: p } = await draftShare(t, asha, model);
  assert.deepEqual(p.emails.map((e) => e.lines[0].text), ["Hi Ravi,", "Hi Lena,"]);
});

test("M2/E3: an email about one region carries no other region's figures", async () => {
  const { preview: p } = await draftShare(t, asha, model, { spec: { metric: "revenue", months: ["2026-10"], regions: ["North"] } });
  const body = p.emails[0].lines.map((l) => l.text).join("\n");
  assert.match(body, /North: Oct 2026 ₹20,42,000/);
  for (const other of ["₹17,02,000", "₹11,01,000", "₹12,90,000", "South", "East", "West"]) assert.ok(!body.includes(other), other);
});

test("M5/M6/M7: with no edits, the email is template lines only; 'shared with you' only goes out after approval and send", async () => {
  const { proposalId, preview: p } = await draftShare(t, asha, model);
  assert.equal(outbox(t).length, 0, "nothing is sent by drafting");
  assert.ok(!p.emails[0].lines.some((l) => l.id === "note"), "no note unless a person writes one");
  const r = await approve(t, asha, proposalId, p.hash);
  assert.equal(r.body.status, "scheduled");
  processDueShares(t.ctx);
  assert.equal(outbox(t).length, 0, "nothing goes out inside the undo window");
  sendDue(t);
  const sent = outbox(t).filter((o) => o.shareId === r.body.id);
  assert.equal(sent.length, 2);
  for (const email of sent) {
    assertEmailTrue(assert, t.ctx.store, email, { title: "Billed revenue by region, Jul–Sep 2026" });
    // M6: the 'shared with you' sentence has a record behind it: an approved, sent share by this sender
    const share = t.ctx.store.get("shares")[email.shareId];
    assert.equal(share.status, "sent");
    assert.ok(t.ctx.store.get("approvals")[share.approvalId].used);
    assert.ok(email.lines.some((l) => l.text === "Asha Menon shared a sales report with you from the Brightleaf sales dashboard."));
    assert.ok(email.lines.some((l) => l.text === "Questions? Reply to asha.menon@brightleaf.example."));
    // H8.1: labelled as AI on the shared copy
    assert.ok(email.lines.some((l) => l.id === "ai_label" && /prepared with an AI assistant/.test(l.text)));
    // the data traps travel honestly
    assert.ok(email.lines.some((l) => /No overall total: East, Sep 2026 is missing/.test(l.text)));
  }
  // H5.2: the history says what was done, for whom, and what allowed it
  const sentEntry = t.ctx.store.readActivity().find((a) => a.action === "share_report" && /^sent/.test(a.result));
  assert.match(sentEntry.allowedBy, /^approval apr-/);
  assert.equal(sentEntry.onBehalfOf, "Asha Menon");
});

test("staff notes are their own words, shown as a separate line", async () => {
  const { proposalId } = await draftShare(t, asha, model);
  const p = await preview(t, asha, proposalId, { note: "Let's discuss this on the call." });
  const r = await approve(t, asha, proposalId, p.hash, { note: "Let's discuss this on the call." });
  assert.equal(r.status, 200);
  sendDue(t);
  const email = outbox(t).filter((o) => o.shareId === r.body.id)[0];
  assert.ok(email.lines.some((l) => l.id === "note_heading" && l.text === "Note from Asha Menon:"));
  assert.ok(email.lines.some((l) => l.id === "note" && l.text === "Let's discuss this on the call."));
});

test("a note can't carry the AI's chat sentences out of the building", async () => {
  model.plan = () => [() => toolCall("query_sales", { months: ["2026-10"], regions: ["North"] }), () => final("answered", "North billed {{billing.2026-10.North.revenue}} in {{month.2026-10}}.")];
  await t.post("/api/conversation/reset", asha);
  await t.chat(asha, "North in October?");
  const { proposalId } = await draftShare(t, asha, model);
  // draftShare resets the conversation, so ask again in the same conversation as the draft
  model.plan = () => [() => toolCall("query_sales", { months: ["2026-10"], regions: ["North"] }), () => final("answered", "North billed {{billing.2026-10.North.revenue}} in {{month.2026-10}}.")];
  await t.chat(asha, "North in October?");
  const p = await preview(t, asha, proposalId, { note: "north billed ₹20,42,000 in oct 2026" });
  assert.equal(p.problems[0]?.type, "ai_copy");
  const r = await approve(t, asha, proposalId, p.hash, { note: "north billed ₹20,42,000 in oct 2026" });
  assert.equal(r.status, 422);
});

test("H5.1: undo inside the window sends nothing; after it, undo is refused honestly", async () => {
  const a = await draftShare(t, asha, model);
  const r = await approve(t, asha, a.proposalId, a.preview.hash);
  t.clock.advance(10_000);
  const u = await t.post(`/api/shares/${r.body.id}/undo`, asha);
  assert.equal(u.body.status, "cancelled");
  sendDue(t);
  assert.equal(outbox(t).filter((o) => o.shareId === r.body.id).length, 0);

  const b = await draftShare(t, asha, model);
  const r2 = await approve(t, asha, b.proposalId, b.preview.hash);
  sendDue(t);
  const late = await t.post(`/api/shares/${r2.body.id}/undo`, asha);
  assert.equal(late.status, 409);
  assert.match(late.body.message, /already been sent and can't be taken back/);
});

test("H6: a mail failure says nothing was sent; a partial failure names who got it", async () => {
  const a = await draftShare(t, asha, model);
  const r = await approve(t, asha, a.proposalId, a.preview.hash);
  t.ctx.mailer.failNext = true;
  sendDue(t);
  let s = (await t.get(`/api/shares/${r.body.id}`, asha)).body;
  assert.equal(s.status, "failed");
  assert.equal(s.message, "Not sent: the mail service didn't accept it. Nothing went out.");
  assert.equal(outbox(t).filter((o) => o.shareId === r.body.id).length, 0);

  const b = await draftShare(t, asha, model);
  const r2 = await approve(t, asha, b.proposalId, b.preview.hash);
  const real = t.ctx.mailer.send;
  let n = 0;
  t.ctx.mailer.send = function (email) { if (++n === 2) throw new Error("boom 550 relay denied"); return real.call(this, email); };
  sendDue(t);
  t.ctx.mailer.send = real;
  s = (await t.get(`/api/shares/${r2.body.id}`, asha)).body;
  assert.equal(s.status, "failed");
  assert.equal(s.message, "Sent to Ravi Kulkarni only. The rest didn't go out because the mail service failed.");
  assert.ok(!s.message.includes("550"), "no raw provider errors");
});

test("a request expires: approving later is refused and nothing is sent", async () => {
  const a = await draftShare(t, asha, model);
  t.clock.advance(16 * 60_000);
  const r = await approve(t, asha, a.proposalId, a.preview.hash);
  assert.equal(r.status, 410);
  assert.equal(r.body.message, "This request expired. Nothing was sent.");
});

test("cancel before approval sends nothing", async () => {
  const a = await draftShare(t, asha, model);
  const c = await t.post(`/api/proposals/${a.proposalId}/cancel`, asha);
  assert.equal(c.body.status, "cancelled");
  const r = await approve(t, asha, a.proposalId, a.preview.hash);
  assert.equal(r.status, 409);
});

test("another person can't see, approve or undo my email", async () => {
  const vikram = await t.signIn("u-vikram");
  const a = await draftShare(t, asha, model);
  assert.equal((await t.get(`/api/proposals/${a.proposalId}`, vikram)).status, 404);
  assert.equal((await approve(t, vikram, a.proposalId, a.preview.hash)).status, 404);
  const r = await approve(t, asha, a.proposalId, a.preview.hash);
  assert.equal((await t.post(`/api/shares/${r.body.id}/undo`, vikram)).status, 404);
});

test("ALL regions, Q3: drafted email states the gap instead of a total", async () => {
  const { preview: p } = await draftShare(t, asha, model, { spec: { metric: "revenue", months: Q3, regions: ALL } });
  const body = p.emails[0].lines.map((l) => l.text).join("\n");
  assert.ok(!/Total for the regions/.test(body));
  assert.match(body, /No overall total/);
});
