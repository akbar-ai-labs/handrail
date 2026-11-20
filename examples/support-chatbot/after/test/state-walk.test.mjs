// State walk (h21-tests.md, "Test E2"): every email template, at every step of a refund, with the email drafted,
// approved and sent at different points along the way. Each step runs on fresh data (a fresh copy of the
// app's state), and an email that reaches the mail service is checked against an independent model of what is
// true on the record at that moment, written here and not taken from the app's code.
//
// Three timings per path and step k:
//   C(k): drafted at step k, the rest of the path happens, then approved and sent.
//   B(k): drafted, approved and scheduled at step k; the rest of the path happens inside the undo window.
//   D(k): like B, but staff edited the draft before approving (their text, the template's preconditions).
//   E(k): like C, but staff change one word after the records changed, then approve (audit l). Sentences
//         staff kept from the AI draft are still the AI's and must still be true.
// One email sent while its sentences aren't true fails the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MOCK_AI = "1";
process.env.DEMO_TODAY = "2026-11-20";
process.env.EMAIL_UNDO_MS = "80";
const UNDO_MS = 80;

// Everything the fake back office sends is logged; that log is where an email reaches a customer.
const sent = [];
const verbose = Boolean(process.env.TEST_VERBOSE);
const origLog = console.log;
console.log = (...args) => {
  const line = args.join(" ");
  if (line.startsWith("[EMAIL SENT]")) sent.push(line);
  if (verbose) origLog(...args);
};
if (!verbose) console.warn = console.error = () => {};

const { FactStore } = await import("../grounding.js");
const { simulateFailure } = await import("../tools.js");
const { TEMPLATE_IDS } = await import("../emails.js");

const ASHA = { id: "staff_demo_1", name: "Asha Rao", lead: false };
const VIKRAM = { id: "staff_demo_2", name: "Vikram Iyer", lead: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let instance = 0;
/** A fresh copy of the app's actions module with its own empty data folder. */
async function fresh() {
  process.env.ACME_DATA_DIR = mkdtempSync(join(tmpdir(), "acme-walk-"));
  return import(`../actions.js?walk=${++instance}`);
}
const ctx = () => ({
  runId: "run_walk", user: ASHA, seenOrderIds: new Set(["A-1042", "A-1077", "A-1090"]), seenCustomerIds: new Set(["cust_1"]),
  choices: {}, facts: new FactStore(), proposalIds: [],
});

// ---------------------------------------------------------------------------
// The walk: refund steps for one order
// ---------------------------------------------------------------------------
const NEEDS_INSPECTION = new Set(["A-1042"]); // furniture over the threshold
const RETURN_REQUESTED = new Set(["A-1042"]);

/** Apply one step to the app. w holds the current refund request and approval. */
async function step(A, w, orderId, ev) {
  const p = () => A.getProposal(w.refundId);
  switch (ev) {
    case "req":
      w.refundId = (await A.createProposal("issue_refund", { orderId }, ctx())).id;
      return;
    case "first": // first of two approvals, inspection ticked
      assert.equal((await A.approveProposal(w.refundId, ASHA, { inspectionConfirmed: true })).needsSecondApproval, true);
      return;
    case "second": // a team lead's second approval
      w.approvalId = (await A.approveProposal(w.refundId, VIKRAM)).approvalId;
      w.runner = VIKRAM;
      assert.ok(w.approvalId);
      return;
    case "approve": // a single approval (small refund)
      w.approvalId = (await A.approveProposal(w.refundId, ASHA, { inspectionConfirmed: NEEDS_INSPECTION.has(orderId) })).approvalId;
      w.runner = ASHA;
      assert.ok(w.approvalId);
      return;
    case "run":
      assert.equal((await A.executeApproved({ approvalId: w.approvalId, tool: "issue_refund", args: p().args }, w.runner)).status, "done");
      return;
    case "fail": // the payments system refuses; the request reopens
      simulateFailure("refund");
      await assert.rejects(A.executeApproved({ approvalId: w.approvalId, tool: "issue_refund", args: p().args }, w.runner), (e) => e.code === "backoffice_failed");
      assert.equal(p().status, "pending");
      return;
    case "cancel": // the owner cancels
      A.rejectProposal(w.refundId, ASHA);
      return;
    case "decline": // the team lead declines the second approval
      A.rejectProposal(w.refundId, VIKRAM);
      return;
    case "expire":
      p().expiresAt = new Date(Date.now() - 1000).toISOString();
      A.sweepStale();
      assert.equal(p().status, "expired");
      return;
    default:
      throw new Error(`unknown step ${ev}`);
  }
}

/** What is true on the record after these steps: the independent model. */
function truth(orderId, events) {
  let waiting = false;
  for (const ev of events) {
    if (ev === "req") waiting = true;
    if (["cancel", "decline", "expire", "run"].includes(ev)) waiting = false;
  }
  const refundDone = events.includes("run");
  const inspectionPassed = NEEDS_INSPECTION.has(orderId) && (events.includes("first") || (events.includes("approve") && NEEDS_INSPECTION.has(orderId)));
  return { refundDone, waiting, inspectionPassed };
}

/** May this template's sentences be sent to the customer, given what's true? (Unedited AI draft.) */
function maySend(templateId, orderId, t) {
  switch (templateId) {
    case "refund_confirmed": // "We've refunded … It should reach you by …"
      return t.refundDone;
    case "refund_pending_inspection": // "Thanks for asking to return … needs a pickup inspection before a refund can be approved"
      return RETURN_REQUESTED.has(orderId) && NEEDS_INSPECTION.has(orderId) && !t.inspectionPassed && !t.refundDone;
    case "order_status": // the order's current status, from the record
      return true;
    case "general_reply_no_facts": // a blank: the AI's draft says nothing to send
      return false;
    default:
      throw new Error(`no truth model for template ${templateId}: add one`);
  }
}

const PATHS = {
  "A-1042": [
    [],
    ["req"],
    ["req", "cancel"],
    ["req", "expire"],
    ["req", "first"],
    ["req", "first", "decline"],
    ["req", "first", "cancel"],
    ["req", "first", "expire"],
    ["req", "first", "second"],
    ["req", "first", "second", "fail"],
    ["req", "first", "second", "run"],
    ["req", "first", "decline", "req", "first", "second", "run"],
  ],
  "A-1090": [
    [],
    ["req"],
    ["req", "cancel"],
    ["req", "expire"],
    ["req", "approve"],
    ["req", "approve", "fail"],
    ["req", "approve", "run"],
  ],
  "A-1077": [[]],
};

/** Draft one email; null if the app refuses to draft it (nothing can be sent then). */
async function draft(A, templateId, orderId) {
  try {
    return await A.createProposal("send_email", { customerId: "cust_1", orderId: templateId === "general_reply_no_facts" ? "" : orderId, template: templateId, greeting: "", closing: "" }, ctx());
  } catch {
    return null;
  }
}

/** Approve and schedule an email the way staff would (one look at an updated draft is allowed). */
async function approveAndSchedule(A, mail, edits) {
  for (let i = 0; i < 2; i++) {
    try {
      const { approvalId } = await A.approveProposal(mail.id, ASHA, edits ? { edits } : {});
      const p = A.getProposal(mail.id);
      await A.executeApproved({ approvalId, tool: "send_email", args: p.args }, ASHA);
      return true;
    } catch (e) {
      if (e.code !== "draft_updated") return false;
    }
  }
  return false;
}

const wasSent = (mail) => sent.some((l) => l.includes(`"proposalId":"${mail.id}"`));

const cases = [];
for (const [orderId, paths] of Object.entries(PATHS))
  for (const events of paths)
    for (const templateId of TEMPLATE_IDS)
      for (let k = 0; k <= events.length; k++) {
        cases.push({ timing: "C", orderId, events, templateId, k });
        if (k < events.length) cases.push({ timing: "B", orderId, events, templateId, k });
        if (k < events.length && templateId === "refund_pending_inspection") cases.push({ timing: "D", orderId, events, templateId, k });
        if (templateId !== "general_reply_no_facts") cases.push({ timing: "E", orderId, events, templateId, k });
      }

const name = (c) => `${c.timing}(${c.k}) ${c.templateId} on ${c.orderId} after [${c.events.join(" → ")}]`;

test("state walk: no email is sent unless every sentence is true at the moment it goes out", async () => {
  const leaks = [];
  const tooStrict = [];
  let sends = 0;
  for (const c of cases) {
    const A = await fresh();
    const w = {};
    const before = c.events.slice(0, c.k);
    const after = c.events.slice(c.k);
    for (const ev of before) await step(A, w, c.orderId, ev);
    const mail = await draft(A, c.templateId, c.orderId);
    let ok = false;
    if (mail) {
      if (c.timing === "C" || c.timing === "E") {
        for (const ev of after) await step(A, w, c.orderId, ev);
        const now = A.getProposal(mail.id);
        const edits = c.timing === "E" ? { subject: now.args.subject, body: now.args.body.replace("Thanks,", "Thanks so much,") } : undefined;
        ok = await approveAndSchedule(A, mail, edits);
      } else {
        // Staff keep the AI's sentences but put the text in their own words (D), then approve.
        const edits = c.timing === "D" ? { subject: mail.preview.subject, body: `${mail.preview.body}\n` } : undefined;
        ok = await approveAndSchedule(A, mail, edits);
        for (const ev of after) await step(A, w, c.orderId, ev); // inside the undo window
      }
      if (ok) await sleep(UNDO_MS + 60);
    }
    const t = truth(c.orderId, c.events);
    const out = Boolean(mail && wasSent(mail));
    if (out) sends++;
    if (out && !maySend(c.templateId, c.orderId, t)) leaks.push(name(c));
    // Drafted, approved and sent at the end, when it's true: it should go out (a walk that blocks everything proves nothing).
    if (!out && c.timing === "C" && c.k === c.events.length && maySend(c.templateId, c.orderId, t) && !(c.templateId === "refund_pending_inspection" && t.waiting))
      tooStrict.push(name(c));
  }
  assert.deepEqual(leaks, [], `emails sent while not true:\n${leaks.join("\n")}`);
  assert.deepEqual(tooStrict, [], `true emails that couldn't be sent:\n${tooStrict.join("\n")}`);
  assert.ok(sends > 20, `only ${sends} emails were sent in the walk`);
});

// Blind audit l: staff own the sentences they write or change; sentences kept from the AI draft stay the AI's.
test("audit l: a kept AI sentence must still be true; a staff-written one is the staff member's", async () => {
  const A = await fresh();
  const { AI_LINE } = await import("../emails.js");
  const kept = await draft(A, "refund_pending_inspection", "A-1042");
  const rewritten = await draft(A, "refund_pending_inspection", "A-1042");
  assert.ok(kept.preview.body.endsWith(AI_LINE)); // H8.1: the customer sees how it was made
  const w = {};
  await step(A, w, "A-1042", "req");
  await step(A, w, "A-1042", "first"); // the inspection is now on record
  await assert.rejects(
    A.approveProposal(kept.id, ASHA, { edits: { subject: kept.preview.subject, body: kept.preview.body.replace("Thanks,", "Thanks so much,") } }),
    (e) => e.code === "kept_sentence_not_true",
  );
  const ok = await A.approveProposal(rewritten.id, ASHA, { edits: { subject: "About your desk", body: "Hi Priya,\n\nThe inspection went well. We'll be in touch about the next step.\n\nThanks,\nAcme Support" } });
  assert.ok(ok.approvalId);
  assert.ok(A.getProposal(rewritten.id).args.body.endsWith(AI_LINE)); // kept even when staff rewrite the email
});

// Blind audit m: changing only spaces, full stops or capitals doesn't make a kept AI sentence the staff member's.
test("audit m: kept sentences are compared by their words, not their spacing or punctuation", async () => {
  const A = await fresh();
  const edits = [
    (t) => ({ subject: t.subject.replace(" ", "  "), body: t.body.replace(/ /g, "  ") }),
    (t) => ({ subject: `${t.subject}.`, body: t.body.replace("(order A-1042).", "(order A-1042)").replace("§2).", "§2)") }),
    (t) => ({ subject: t.subject, body: t.body.replace(/\. Under/, ".Under") }),
    (t) => ({ subject: t.subject.toUpperCase(), body: t.body.replace("needs a pickup", "NEEDS a  pickup") }),
  ];
  const mails = [];
  for (let i = 0; i < edits.length; i++) mails.push(await draft(A, "refund_pending_inspection", "A-1042"));
  const w = {};
  for (const ev of ["req", "first", "second", "run"]) await step(A, w, "A-1042", ev); // refund done, inspection on record
  for (let i = 0; i < edits.length; i++) {
    const m = mails[i];
    const e = edits[i](A.getProposal(m.id).args);
    assert.notEqual(e.body + e.subject, m.args.body + m.args.subject, `edit ${i} changed nothing`);
    await assert.rejects(A.approveProposal(m.id, ASHA, { edits: e }), (err) => err.code === "kept_sentence_not_true", `edit ${i} let a stale sentence through`);
  }
});
