// Approval enforcement smoke tests (H4.4, handrail-agent §2, §5, §7): the executor refuses anything
// without a valid, single-use approval bound to the exact arguments; big refunds need two different
// people; a restart can't refund an order twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MOCK_AI = "1";
process.env.DEMO_TODAY = "2026-11-20";
const DIR = mkdtempSync(join(tmpdir(), "acme-actions-"));
process.env.ACME_DATA_DIR = DIR;
process.env.EMAIL_UNDO_MS = "40";
if (!process.env.TEST_VERBOSE) for (const k of ["log", "warn", "error"]) console[k] = () => {};

const A = await import("../actions.js");
const { FactStore } = await import("../grounding.js");

const ASHA = { id: "staff_demo_1", name: "Asha Rao", lead: false };
const VIKRAM = { id: "staff_demo_2", name: "Vikram Iyer", lead: true };
const ctx = (user, extra = {}) => ({
  runId: "run_test", user, seenOrderIds: new Set(["A-1042", "A-1077", "A-1090"]), seenCustomerIds: new Set(["cust_1"]),
  choices: {}, facts: new FactStore(), proposalIds: [], ...extra,
});
const code = (c) => (e) => e.code === c;

test("a risky call from the model only creates a proposal; nothing runs", async () => {
  const p = await A.createProposal("issue_refund", { orderId: "A-1090", amount: 999999 }, ctx(ASHA));
  assert.equal(p.status, "pending");
  assert.equal(p.args.amount, 6800); // the amount comes from the record + policy, never the model
  assert.equal(A.getProposal(p.id).status, "pending");
  A.rejectProposal(p.id, ASHA);
});

test("unknown tools need a person; orders not looked up are refused", async () => {
  assert.equal(A.needsApproval("delete_customer"), true);
  await assert.rejects(A.createProposal("delete_customer", {}, ctx(ASHA)), /needs a person/);
  await assert.rejects(A.createProposal("issue_refund", { orderId: "A-1090" }, ctx(ASHA, { seenOrderIds: new Set() })), /isn't one you looked up/);
});

test("the executor refuses: no approval, a made-up one, another person's, changed arguments, reuse", async () => {
  const p = await A.createProposal("issue_refund", { orderId: "A-1090" }, ctx(ASHA));
  await assert.rejects(A.executeApproved({ tool: "issue_refund", args: p.args }, ASHA), code("no_approval"));
  await assert.rejects(A.executeApproved({ approvalId: "a_made_up", tool: "issue_refund", args: p.args }, ASHA), code("no_approval"));
  let a = await A.approveProposal(p.id, ASHA);
  await assert.rejects(A.executeApproved({ approvalId: a.approvalId, tool: "issue_refund", args: p.args }, VIKRAM), code("not_yours"));
  await assert.rejects(A.executeApproved({ approvalId: a.approvalId, tool: "issue_refund", args: { ...p.args, amount: 99999 } }, ASHA), code("args_changed"));
  assert.equal(A.getProposal(p.id).status, "pending"); // reopened for a fresh approval; that approval is void
  await assert.rejects(A.executeApproved({ approvalId: a.approvalId, tool: "issue_refund", args: p.args }, ASHA), code("no_approval"));
  a = await A.approveProposal(p.id, ASHA);
  const done = await A.executeApproved({ approvalId: a.approvalId, tool: "issue_refund", args: p.args }, ASHA);
  assert.equal(done.status, "done");
  await assert.rejects(A.executeApproved({ approvalId: a.approvalId, tool: "issue_refund", args: p.args }, ASHA), code("approval_used"));
  // And the order can't be refunded again through a new request.
  await assert.rejects(A.createProposal("issue_refund", { orderId: "A-1090" }, ctx(ASHA)), /already been refunded/);
});

test("refunds over the limit need a second, different team lead; §2 inspection is enforced", async () => {
  const p = await A.createProposal("issue_refund", { orderId: "A-1042" }, ctx(ASHA));
  assert.equal(p.needsSecondApproval, true);
  await assert.rejects(A.approveProposal(p.id, ASHA), code("inspection_required"));
  const first = await A.approveProposal(p.id, ASHA, { inspectionConfirmed: true });
  assert.equal(first.needsSecondApproval, true);
  await assert.rejects(A.approveProposal(p.id, ASHA), code("lead_required")); // not a lead, and the first approver
  // A lead can't give both approvals on their own request.
  const own = await A.createProposal("issue_refund", { orderId: "A-1042" }, ctx(VIKRAM));
  await A.approveProposal(own.id, VIKRAM, { inspectionConfirmed: true });
  await assert.rejects(A.approveProposal(own.id, VIKRAM), code("same_person"));
  A.rejectProposal(own.id, VIKRAM);
  // A different lead gives the second approval; only then does it run.
  const second = await A.approveProposal(p.id, VIKRAM);
  assert.ok(second.approvalId);
  const done = await A.executeApproved({ approvalId: second.approvalId, tool: "issue_refund", args: A.getProposal(p.id).args }, VIKRAM);
  assert.equal(done.status, "done");
});

test("emails: delayed with undo, and the kill switch holds everything", async () => {
  const p = await A.createProposal("send_email", { customerId: "cust_1", orderId: "A-1077", template: "order_status", greeting: "", closing: "" }, ctx(ASHA));
  const a = await A.approveProposal(p.id, ASHA);
  const s = await A.executeApproved({ approvalId: a.approvalId, tool: "send_email", args: A.getProposal(p.id).args }, ASHA);
  assert.equal(A.undoScheduled(s.actionId, ASHA).status, "undone");
  assert.throws(() => A.setActionsPaused(true, ASHA), code("lead_required"));
  A.setActionsPaused(true, VIKRAM);
  await assert.rejects(A.createProposal("send_email", { customerId: "cust_1", orderId: "A-1077", template: "order_status", greeting: "", closing: "" }, ctx(ASHA)), /paused/);
  A.setActionsPaused(false, VIKRAM);
});

test("a restart can't refund an order twice, and a refund cut off mid-call is never retried", async () => {
  // A-1090 and A-1042 were refunded above. A fresh copy of the server reads the saved state.
  const fresh = await import("../actions.js?restart=1");
  await assert.rejects(fresh.createProposal("issue_refund", { orderId: "A-1090" }, ctx(ASHA)), /already been refunded/);
  // Simulate a crash while A-1042's refund was being sent.
  const file = join(DIR, "state.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  st.refunds["A-1042"].status = "in_progress";
  st.proposals[st.refunds["A-1042"].proposalId].status = "running";
  writeFileSync(file, JSON.stringify(st));
  const afterCrash = await import("../actions.js?restart=2");
  const p = afterCrash.getProposal(st.refunds["A-1042"].proposalId);
  assert.equal(p.status, "needs_check");
  await assert.rejects(afterCrash.createProposal("issue_refund", { orderId: "A-1042" }, ctx(ASHA)), /may already have gone through/);
});
