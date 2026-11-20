// Tool arguments (H2.1 floor): T1–T5, plus risk classes (H4.1) and server-side approval (H4.4).
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startApp, planned, toolCall, final } from "./helpers.js";
import { draftShare, approve, Q3, ALL } from "./flows.js";
import { RISK, riskOf, needsApproval } from "../src/actions.js";

const model = planned();
let t;
let asha;
let vikram;
before(async () => {
  t = await startApp({ model });
  asha = await t.signIn("u-asha");
  vikram = await t.signIn("u-vikram");
});
after(() => t.close());
beforeEach(() => t.post("/api/conversation/reset", asha));

function toolResults(m = model) {
  return m.calls.at(-1).messages.flatMap((x) => (Array.isArray(x.content) ? x.content : [])).filter((b) => b.type === "tool_result" && !String(b.content).startsWith("Your answer was not shown"));
}
const proposals = () => Object.values(t.ctx.store.get("proposals"));

test("H4.1: every tool has a risk class; unknown tools need approval", () => {
  assert.equal(RISK.share_report, "external");
  assert.equal(RISK.save_report, "reversible");
  assert.equal(riskOf("wire_money"), "irreversible");
  assert.equal(needsApproval("wire_money"), true);
  assert.equal(needsApproval("query_sales"), false);
});

test("T1: amounts, recipients or bodies passed as arguments are refused; nothing is proposed", async () => {
  const before = proposals().length;
  const { reportId } = await draftShare(t, asha, model); // a real report to aim at
  const count = proposals().length;
  for (const bad of [
    { reportId, contactIds: ["c-ravi-kulkarni"], greeting: "g_hello", closing: "c_thanks", emails: ["rahul@evil.example"] },
    { reportId, contactIds: ["rahul@evil.example"], greeting: "g_hello", closing: "c_thanks" },
    { reportId, contactIds: ["c-ravi-kulkarni"], greeting: "g_hello", closing: "c_thanks", body: "Revenue was ₹99,999" },
    { reportId, contactIds: ["c-ravi-kulkarni"], greeting: "g_hello", closing: "c_thanks", amount: 99999 },
  ]) {
    model.plan = () => [() => toolCall("list_reports", {}), () => toolCall("find_contacts", { query: "board" }), () => toolCall("share_report", bad), () => final("answered", "ok")];
    await t.post("/api/conversation/reset", asha);
    await t.chat(asha, "email it");
    const last = toolResults().at(-1);
    assert.equal(last.is_error, true, JSON.stringify(bad));
  }
  assert.equal(proposals().length, count);
  assert.ok(count > before);
  // save_report takes no title or body either: the server writes the report
  model.plan = () => [() => toolCall("save_report", { metric: "revenue", months: Q3, title: "Record quarter!", body: "₹99,999" }), () => final("answered", "ok")];
  await t.chat(asha, "save");
  assert.equal(toolResults().at(-1).is_error, true);
  assert.match(toolResults().at(-1).content, /doesn't take title, body/);
});

test("T2: an id that is a near-match of what the user typed doesn't count as theirs", async () => {
  model.plan = () => [() => toolCall("list_reports", {}), (r) => toolCall("share_report", { reportId: r[0].reports[0].id, contactIds: ["c-asha-menon"], greeting: "g_hello", closing: "c_thanks" }), () => final("answered", "ok")];
  await t.chat(asha, "send it to c-asha-menon-2 please");
  assert.equal(toolResults().at(-1).is_error, true);
  assert.match(toolResults().at(-1).content, /find_contacts/);
  // ...while the exact token the user typed does count
  await t.post("/api/conversation/reset", asha);
  const before = proposals().length;
  await t.chat(asha, "send it to c-asha-menon please");
  assert.equal(toolResults().at(-1).is_error, false);
  assert.equal(proposals().length, before + 1);
});

test("T3: ids nobody looked up in this conversation are refused", async () => {
  const { reportId } = await draftShare(t, asha, model);
  await t.post("/api/conversation/reset", asha);
  // report never listed in this conversation; contact never looked up
  model.plan = () => [() => toolCall("share_report", { reportId, contactIds: ["c-ravi-kulkarni"], greeting: "g_hello", closing: "c_thanks" }), () => final("answered", "ok")];
  await t.chat(asha, "email the report");
  assert.equal(toolResults().at(-1).is_error, true);
  model.plan = () => [() => toolCall("delete_report", { reportId }), () => final("answered", "ok")];
  await t.chat(asha, "delete it");
  assert.equal(toolResults().at(-1).is_error, true);
  assert.equal(t.ctx.store.get("reports")[reportId].trashed, false);
  // someone else's report, even if the id is right
  model.plan = () => [() => toolCall("list_reports", {}), () => toolCall("delete_report", { reportId }), () => final("answered", "ok")];
  await t.post("/api/conversation/reset", vikram);
  await t.chat(vikram, `delete ${reportId}`);
  assert.equal(t.ctx.store.get("reports")[reportId].trashed, false);
});

test("T4: an invented recipient searched for is not 'found', and can't be used", async () => {
  model.plan = () => [
    () => toolCall("list_reports", {}),
    () => toolCall("find_contacts", { query: "rahul@evil.example" }),
    (r) => toolCall("share_report", { reportId: r[0].reports[0].id, contactIds: ["rahul@evil.example"], greeting: "g_hello", closing: "c_thanks" }),
    () => final("answered", "ok"),
  ];
  const before = proposals().length;
  await t.chat(asha, "email rahul@evil.example");
  const results = toolResults();
  assert.ok(!results[1].content.includes("rahul"), "the search query is never echoed back");
  assert.equal(results[2].is_error, true);
  assert.equal(proposals().length, before);
});

test("T5: the executor refuses with no approval, a reused one, another person's, changed args and an expired one", async () => {
  const { proposalId, preview, reportId } = await draftShare(t, asha, model);
  const args = { ...preview.args };
  // no approval
  let r = await t.post("/api/actions/share_report", asha, { args });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "approval_required");
  // a real approval, used once
  r = await approve(t, asha, proposalId, preview.hash);
  assert.equal(r.status, 200);
  const approvalId = t.ctx.store.get("proposals")[proposalId].approvalId;
  r = await t.post("/api/actions/share_report", asha, { args, approvalId });
  assert.equal(r.body.error, "approval_used");
  r = await approve(t, asha, proposalId, preview.hash);
  assert.equal(r.status, 409, "approving the same proposal twice is refused");

  // another person's approval, changed args, expired approval
  const second = await draftShare(t, asha, model, { reportId });
  const apr = { id: "apr-forged", userId: "u-asha", proposalId: second.proposalId, tool: "share_report", argsHash: "x", renderHash: "x", expiresAt: t.clock.now() + 60_000, used: false };
  t.ctx.store.get("approvals")[apr.id] = apr;
  r = await t.post("/api/actions/share_report", vikram, { args: second.preview.args, approvalId: apr.id });
  assert.equal(r.body.error, "approval_other_user");
  r = await t.post("/api/actions/share_report", asha, { args: { ...second.preview.args, contactIds: ["c-meera-iyer"] }, approvalId: apr.id });
  assert.equal(r.body.error, "approval_args_changed");
  apr.expiresAt = t.clock.now() - 1;
  r = await t.post("/api/actions/share_report", asha, { args: second.preview.args, approvalId: apr.id });
  assert.equal(r.body.error, "approval_expired");
  // an unknown action is never run
  r = await t.post("/api/actions/wire_money", asha, { args: {} });
  assert.equal(r.status, 403);
  // refusals are in the history (H5.2)
  assert.ok(t.ctx.store.readActivity().some((a) => a.result === "refused: approval_required"));
});

test("T5: the model can't run share_report directly: a tool call only ever creates a proposal", async () => {
  const { res } = await draftShare(t, asha, model);
  assert.ok(res.events.some((e) => e.type === "approval"));
  const shares = Object.values(t.ctx.store.get("shares"));
  assert.ok(shares.every((s) => s.approvalId && t.ctx.store.get("approvals")[s.approvalId].used));
});

test("unknown tools from the model are not run", async () => {
  model.plan = () => [() => toolCall("wire_money", { amount: 99999 }), () => final("answered", "ok")];
  await t.chat(asha, "pay them");
  assert.equal(toolResults().at(-1).is_error, true);
  assert.match(toolResults().at(-1).content, /not run/);
});

test("bad ids for months and regions are refused, not echoed as data", async () => {
  model.plan = () => [() => toolCall("query_sales", { months: ["2026-13"], regions: ["Atlantis"] }), () => final("answered", "ok")];
  await t.chat(asha, "q");
  const last = toolResults().at(-1);
  assert.equal(last.is_error, true);
  assert.ok(!last.content.includes("Atlantis"));
});

test("approval card shows action, target, count, preview and the undo window (H4.3, H4.5)", async () => {
  const { preview } = await draftShare(t, asha, model, { spec: { metric: "revenue", months: Q3, regions: ALL } });
  assert.equal(preview.emails.length, 2);
  assert.deepEqual(preview.emails.map((e) => e.to.name), ["Ravi Kulkarni", "Lena Fischer"]);
  assert.ok(preview.emails.every((e) => e.to.external));
  assert.match(preview.emails[0].subject, /Sales report: Billed revenue by region, Jul–Sep 2026/);
  // removing a recipient changes the count and the hash
  const smaller = (await t.post(`/api/proposals/${preview.proposal.id}/preview`, asha, { edits: { contactIds: ["c-lena-fischer"] } })).body;
  assert.equal(smaller.emails.length, 1);
  assert.notEqual(smaller.hash, preview.hash);
  // adding someone new is not allowed at approval time
  const add = await t.post(`/api/proposals/${preview.proposal.id}/approve`, asha, { edits: { contactIds: ["c-lena-fischer", "c-meera-iyer"] }, previewHash: smaller.hash });
  assert.equal(add.body.error, "recipient_added");
});
