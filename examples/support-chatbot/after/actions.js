// Risk map, propose -> approve (-> second approval) -> execute, server-side enforcement,
// delayed send with undo, honest failures with a clean retry, activity history and a kill switch.
// The state that guards money (proposals, approvals, refunds done, scheduled emails, the kill switch)
// is saved to data/state.json, so a restart can't refund an order twice or lose a scheduled email silently.
// The back office in tools.js is fake: it only console.logs. Nothing real is sent or refunded.
//
// H2.1: the server owns every value. This file builds the typed facts (customer, order, refund, policy)
// that the model refers to by {{slot}}, and risky tools take ids only: issue_refund({ orderId }),
// send_email({ customerId, orderId, template, greeting, closing }). Customer emails are server templates
// (emails.js): the model picks one, the server checks it fits and fills it from that one record.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as backOffice from "./tools.js";
import { clauseSource, clauseById, ALL_CLAUSES } from "./knowledge.js";
import { FactStore, fillSlots, problemsForModel, describeProblems, GAP_MARKER, rupees } from "./grounding.js";
import { EMAIL_TEMPLATES, TEMPLATE_IDS, shortPartProblems, templateText, heldBody, withAiLine } from "./emails.js";

export { rupees };

// ---------------------------------------------------------------------------
// H4.1 Every tool has a risk class, in code. Unknown tools default to needing approval.
// ---------------------------------------------------------------------------
export const TOOL_RISK = {
  search_help_docs: "read",
  find_customer: "read",
  find_orders: "read",
  send_email: "external",
  issue_refund: "money",
};
export const riskOf = (tool) => TOOL_RISK[tool] ?? "irreversible";
export const needsApproval = (tool) => !["read", "reversible"].includes(riskOf(tool));

// Business facts the server enforces (from docs/refund-policy.md). The model can't change these.
export const POLICY = {
  returnWindowDays: 30, // §1
  inspectionOverRupees: 25000, // §2
  refundWorkingDays: 7, // §3
  restockingFeePercent: 15, // §5 opened electronics
  furnitureItems: ["standing desk", "desk", "chair", "table", "sofa", "bookshelf"],
};
// Money rule for the assistant (handrail-agent §1): refunds over this amount need a second, different
// staff member (a team lead) to approve before they run.
// TODO(Acme): ₹25,000 is a demo value. Set your real approval limits.
export const SECOND_APPROVAL_OVER_RUPEES = Number(process.env.SECOND_APPROVAL_OVER ?? 25000);
// H8.1: customer emails end with AI_LINE (emails.js), shown in the approval card and kept through staff edits.

export const SENDER = "support@acme.example";
const DEMO = process.env.MOCK_AI === "1";
// DEMO_TODAY only works in demo mode, so it can't shift the 30-day window in production.
const TODAY = () => new Date(DEMO && process.env.DEMO_TODAY ? process.env.DEMO_TODAY : Date.now());
const APPROVAL_TTL_MS = 10 * 60 * 1000;
const APPROVAL_RUN_MS = Number(process.env.APPROVAL_RUN_MS ?? 2 * 60 * 1000); // an approval must be used within this, or the request reopens
export const EMAIL_UNDO_MS = Number(process.env.EMAIL_UNDO_MS ?? 20000);

// A tiny customer directory so a name like "Priya" resolves to a real record, never a guessed address.
const CUSTOMERS = [{ id: "cust_1", name: "Priya Sharma", email: "priya@example.com" }];
export const customerById = (id) => CUSTOMERS.find((c) => c.id === id);

// ---------------------------------------------------------------------------
// Saved state
// ---------------------------------------------------------------------------
// ACME_DATA_DIR lets the tests use a throwaway folder; the app uses ./data/.
const DATA_DIR = process.env.ACME_DATA_DIR ? pathToFileURL(`${process.env.ACME_DATA_DIR.replace(/[\\/]+$/, "")}/`) : new URL("./data/", import.meta.url);
mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = new URL("state.json", DATA_DIR);
const STATE_TMP = new URL("state.json.tmp", DATA_DIR);
const ACTIVITY_FILE = new URL("activity.jsonl", DATA_DIR);

const state = {
  proposals: {}, // id -> proposal
  approvals: {}, // id -> approval
  refunds: {}, // orderId -> { status: "in_progress" | "done" | "unknown", proposalId, at, amount, fee }
  scheduled: {}, // actionId -> { proposalId, userId, sendAt }
  // orderId -> { by, at, proposalId }: a pickup inspection a staff member recorded as passed. Kept for good,
  // even if the refund it was ticked on is later cancelled, declined, expires or fails.
  inspections: {},
  settings: { actionsPaused: false, pausedBy: null, pausedAt: null },
};
const timers = new Map(); // actionId -> timeout (not saved)

function save() {
  writeFileSync(STATE_TMP, JSON.stringify(state));
  renameSync(STATE_TMP, STATE_FILE);
}

function loadState() {
  if (!existsSync(STATE_FILE)) return;
  // If the file is unreadable we refuse to start rather than forget which orders were refunded.
  const saved = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  Object.assign(state, saved);
  state.settings ??= { actionsPaused: false };
  state.inspections ??= {};
  recoverAfterRestart();
}

const SYSTEM_USER = { id: "system", name: "System" };

/** After a restart nothing is left in an unknown state that could be repeated or silently dropped. */
function recoverAfterRestart() {
  for (const [orderId, r] of Object.entries(state.refunds)) {
    if (r.status !== "in_progress") continue;
    // We don't know whether the back office paid. Block retries until a person checks.
    r.status = "unknown";
    const p = state.proposals[r.proposalId];
    if (p) {
      p.status = "needs_check";
      p.lastFailure = { at: new Date().toISOString(), message: `The server stopped while this refund was being sent, so I don't know if it went through. Nothing will be retried. Check order ${orderId} in the back office.` };
      logActivity({ kind: "failed", user: SYSTEM_USER, proposal: p, result: `Unknown: server stopped while refunding order ${orderId}. Check the back office.` });
    }
  }
  for (const [actionId, s] of Object.entries(state.scheduled)) {
    const p = state.proposals[s.proposalId];
    delete state.scheduled[actionId];
    if (!p) continue;
    reopen(p, "The server restarted before this email went out. Nothing was sent. Approve it again to send it.");
    logActivity({ kind: "failed", user: SYSTEM_USER, proposal: p, result: "Not sent: the server restarted before the email went out. Waiting for a new approval." });
  }
  // Approved but never run: the approval is void after a restart; the request waits for a fresh one.
  for (const p of Object.values(state.proposals)) {
    if (p.status !== "approved") continue;
    reopen(p, "The server restarted after this was approved but before it ran. Nothing was sent or refunded. Approve it again to go ahead.", state.approvals[p.approvalId]);
    logActivity({ kind: "reopened", user: SYSTEM_USER, proposal: p, result: "Approved but never ran (server restarted). Nothing was sent or refunded. Waiting for a new approval." });
  }
}

// ---------------------------------------------------------------------------
// Records and the facts built from them (the only source of values)
// ---------------------------------------------------------------------------
// Exact matches only: the full email, the full name, or every word of the query being a whole word of the
// name ("Priya", "Sharma", "priya sharma"). "a" or "Pri" finds nobody, so a question about one person can't
// quietly return another person's record.
export function findCustomer({ query }) {
  const q = String(query ?? "").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (q.length < 2) return [];
  const words = q.split(" ");
  return CUSTOMERS.filter((c) => {
    if (c.email.toLowerCase() === q || c.name.toLowerCase() === q) return true;
    const nameWords = c.name.toLowerCase().split(/\s+/);
    return words.every((w) => nameWords.includes(w));
  });
}

export async function ordersOf(customer) {
  return backOffice.findOrders({ email: customer.email });
}

export async function orderById(orderId) {
  for (const c of CUSTOMERS) {
    const o = (await ordersOf(c)).find((x) => x.id === orderId);
    if (o) return { order: o, customer: c };
  }
  return null;
}

export function orderSource(o) {
  return { id: `order:${o.id}`, kind: "record", title: `Order ${o.id} · ${o.item}`, locator: o.status, url: `/records/orders/${encodeURIComponent(o.id)}` };
}
export function customerSource(c) {
  return { id: `customer:${c.id}`, kind: "record", title: `Customer · ${c.name}`, locator: "contact", url: `/records/customers/${encodeURIComponent(c.id)}` };
}

export const isFurniture = (o) => o.category === "furniture" || POLICY.furnitureItems.some((f) => o.item.toLowerCase().includes(f));

const refundState = (orderId) => state.refunds[orderId]?.status;
const REFUND_BLOCKED = {
  done: () => "It has already been refunded.",
  in_progress: () => "A refund for it is being sent right now.",
  unknown: () => "A refund for it may already have gone through. Check the back office first.",
};

const isoDay = (d) => d.toISOString().slice(0, 10);
function addWorkingDays(date, n) {
  const d = new Date(`${isoDay(date)}T00:00:00Z`);
  while (n > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n -= 1;
  }
  return isoDay(d);
}

/**
 * Refund eligibility and amount, computed from the record + written policy, never from the model.
 * choices.feeRule: the staff member's answer to the §1 vs §5 conflict ("s5" default: the more specific rule).
 */
export function refundEligibility(o, choices = {}) {
  if (refundState(o.id)) return { eligible: false, reason: REFUND_BLOCKED[refundState(o.id)](o.id), clauses: [] };
  if (o.status === "in transit")
    return { eligible: false, reason: "It's still in transit. Policy §4: items in transit can't be refunded; cancel the order instead.", clauses: ["refund-policy#s4"] };
  if (o.status !== "delivered" || !o.deliveredOn)
    return { eligible: false, reason: "There's no delivery date on record, so I can't check the return window (§1).", clauses: ["refund-policy#s1"], missing: `Delivery date for order ${o.id}` };
  const days = Math.floor((TODAY() - new Date(o.deliveredOn)) / 86400000);
  if (days > POLICY.returnWindowDays)
    return { eligible: false, reason: `Delivered ${days} days ago; policy §1 allows ${POLICY.returnWindowDays} days.`, clauses: ["refund-policy#s1"] };
  if (o.category === "electronics" && typeof o.opened !== "boolean")
    return { eligible: false, reason: "The record doesn't say whether it was opened, so I can't work out the restocking fee (§5).", clauses: ["refund-policy#s5"], missing: `Whether order ${o.id} was opened` };
  const feeApplies = o.category === "electronics" && o.opened;
  // H2.4 §1 promises "a full refund" within 30 days; §5 charges opened electronics a restocking fee.
  const conflict = feeApplies
    ? { id: `fee:${o.id}`, orderId: o.id, applied: choices.feeRule === "s1" ? "s1" : "s5", chosenByStaff: choices.feeRule === "s1" || choices.feeRule === "s5" }
    : undefined;
  const fee = feeApplies && conflict.applied === "s5" ? Math.round((o.total * POLICY.restockingFeePercent) / 100) : 0;
  const amount = o.total - fee;
  const needsInspection = isFurniture(o) && o.total > POLICY.inspectionOverRupees;
  const clauses = ["refund-policy#s1"];
  let reason = `Delivered ${days} days ago (inside ${POLICY.returnWindowDays} days).`;
  if (needsInspection) {
    reason += ` Furniture over ${rupees(POLICY.inspectionOverRupees)} needs a pickup inspection before the refund is approved (§2).`;
    clauses.push("refund-policy#s2");
  }
  if (feeApplies) {
    clauses.push("refund-policy#s5");
    reason += fee
      ? ` Opened electronics: ${POLICY.restockingFeePercent}% restocking fee of ${rupees(fee)} (§5), so the refund is ${rupees(amount)} of the ${rupees(o.total)} paid.`
      : ` Opened electronics, but staff chose §1 (full refund) over the §5 restocking fee, so the refund is the full ${rupees(o.total)}.`;
  }
  return { eligible: true, amount, fee, total: o.total, daysSinceDelivery: days, needsInspection, reason, clauses, conflict };
}

// H2.4 Clauses of the written policy that disagree, as data. `topic` and `subject` decide when an answer
// touches the conflict from its words; `appliesToOrder` decides it from the records.
export const POLICY_CONFLICTS = [
  {
    id: "fee",
    about: "Refunds for opened electronics",
    sides: [
      { rule: "s1", clause: "refund-policy#s1", says: `Returns within ${POLICY.returnWindowDays} days get a full refund.`, amount: (o) => o.total },
      { rule: "s5", clause: "refund-policy#s5", says: `Opened electronics have a ${POLICY.restockingFeePercent}% restocking fee.`, amount: (o) => o.total - Math.round((o.total * POLICY.restockingFeePercent) / 100) },
    ],
    appliesToOrder: (o) => o.category === "electronics" && o.opened === true,
    topic: /\b(?:electronics?|opened|restocking|headphones?|earphones?|earbuds?|laptops?|phones?|tablets?|cameras?|gadgets?)\b/i,
    subject: /\b(?:refund\w*|returns?|returned|money back)\b/i,
    alwaysWhenCited: ["refund-policy#s5"], // §5 is only about opened electronics, so citing it touches the conflict
  },
];

/** A policy conflict as people see it: both clauses, which one is applied, and (for an order) both amounts. */
function conflictShape(c, { feeRule, order, applied, chosenByStaff }) {
  return {
    id: order ? `${c.id}:${order.id}` : `${c.id}:policy`,
    orderId: order?.id,
    about: order ? `Refund for order ${order.id} (${order.item}, opened)` : c.about,
    sides: c.sides.map((s) => ({ rule: s.rule, source: clauseSource(clauseById(s.clause)), says: s.says, amountText: order ? rupees(s.amount(order)) : undefined })),
    applied: applied ?? feeRule ?? c.sides[c.sides.length - 1].rule,
    chosenByStaff: chosenByStaff ?? Boolean(feeRule),
  };
}

/** The §1 vs §5 conflict for one order (from its eligibility), or undefined if it doesn't apply. */
export function conflictView(o, elig) {
  if (!elig?.conflict) return undefined;
  const c = POLICY_CONFLICTS.find((x) => x.appliesToOrder(o));
  return c && conflictShape(c, { order: o, applied: elig.conflict.applied, chosenByStaff: elig.conflict.chosenByStaff });
}

/** Policy-level conflicts an answer touches by its words or citations (no order involved). */
export function conflictsTouchedBy({ text, sourceIds, feeRule }) {
  return POLICY_CONFLICTS.filter((c) => c.alwaysWhenCited.some((id) => sourceIds.has(id)) || (c.topic.test(text) && c.subject.test(text))).map((c) => conflictShape(c, { feeRule }));
}

const CLAUSE_POLICY_FACTS = {
  "refund-policy#s1": [{ id: "policy.return_window_days", type: "days", value: POLICY.returnWindowDays, label: "Return window after delivery (policy §1)" }],
  "refund-policy#s2": [{ id: "policy.inspection_threshold", type: "money", value: POLICY.inspectionOverRupees, label: "Furniture price above which a pickup inspection is needed (policy §2)" }],
  "refund-policy#s3": [{ id: "policy.refund_working_days", type: "working_days", value: POLICY.refundWorkingDays, label: "Time for a refund to reach the original payment method after approval (policy §3)" }],
  "refund-policy#s5": [{ id: "policy.restocking_fee_percent", type: "percent", value: POLICY.restockingFeePercent, label: "Restocking fee for opened electronics (policy §5)" }],
};

/** Policy facts and a verbatim quote fact for each clause. Values come from POLICY, the quote from the clause list. */
export function clauseFacts(clauseId) {
  const c = clauseById(clauseId);
  if (!c) return [];
  return [
    ...(CLAUSE_POLICY_FACTS[clauseId] ?? []).map((f) => ({ ...f, sourceId: clauseId })),
    { id: `clause.${c.docSlug}.s${c.number}`, type: "quote", value: c.text, label: `Exact wording of ${c.docTitle} §${c.number}`, sourceId: clauseId },
  ];
}
export const CLAUSE_NUMBERS = new Set(ALL_CLAUSES.map((c) => c.number));

/** Customer facts. Each has one purpose. */
export function customerFacts(c, orders) {
  const src = `customer:${c.id}`;
  const facts = [
    { id: `customer.${c.id}.name`, type: "name", value: c.name, label: "Customer's full name", sourceId: src },
    { id: `customer.${c.id}.first_name`, type: "name", value: c.name.split(" ")[0], label: "Customer's first name (for greetings)", sourceId: src },
    { id: `customer.${c.id}.email`, type: "email", value: c.email, label: "Customer's email address on record", sourceId: src },
  ];
  if (orders) {
    facts.push({ id: `customer.${c.id}.order_count`, type: "count", value: orders.length, label: "Number of orders on record", sourceId: src });
  }
  return facts;
}

/** Order, refund and date facts for one order, calculated by the server. Each has one purpose. */
export function orderFacts(o, choices = {}) {
  const src = `order:${o.id}`;
  const p = `order.${o.id}`;
  const facts = [
    { id: `${p}.id`, type: "id", value: o.id, label: "Order number", sourceId: src },
    { id: `${p}.item`, type: "item", value: o.item, label: `Item in order ${o.id}`, sourceId: src },
    { id: `${p}.total`, type: "money", value: o.total, label: `Amount paid for order ${o.id} (before any fee)`, sourceId: src },
    { id: `${p}.status`, type: "text", value: o.status, label: `Delivery status of order ${o.id}`, sourceId: src },
  ];
  if (o.deliveredOn) {
    facts.push({ id: `${p}.delivered_on`, type: "date", value: o.deliveredOn, label: `Delivery date of order ${o.id}`, sourceId: src });
    facts.push({ id: `${p}.days_since_delivery`, type: "days", value: Math.floor((TODAY() - new Date(o.deliveredOn)) / 86400000), label: `Days since order ${o.id} was delivered`, sourceId: src });
  }
  const done = state.refunds[o.id];
  if (done?.status === "done") {
    // After a refund, the facts describe what was actually refunded.
    facts.push({ id: `${p}.refundable`, type: "money", value: done.amount, label: `Amount refunded for order ${o.id}`, sourceId: src });
    facts.push({ id: `${p}.refunded_amount`, type: "money", value: done.amount, label: `Amount refunded for order ${o.id}`, sourceId: src });
    if (done.fee) facts.push({ id: `${p}.restocking_fee`, type: "money", value: done.fee, label: `Restocking fee kept for order ${o.id} (§5)`, sourceId: src });
    facts.push({ id: `${p}.refund_due_by`, type: "date", value: addWorkingDays(DEMO ? TODAY() : new Date(done.at), POLICY.refundWorkingDays), label: `Latest date the refund for order ${o.id} reaches the customer (§3)`, sourceId: "refund-policy#s3" });
    facts.push({ id: `${p}.refund_status`, type: "text", value: "refunded", label: `Refund status of order ${o.id}`, sourceId: src });
    facts.push({ id: `${p}.refund_reason`, type: "text", value: REFUND_BLOCKED.done(), label: `Why order ${o.id} isn't refundable now`, sourceId: src });
    return facts;
  }
  const elig = refundEligibility(o, choices);
  facts.push({ id: `${p}.refund_status`, type: "text", value: elig.eligible ? (elig.needsInspection ? "refundable after a pickup inspection" : "refundable") : "not refundable now", label: `Refund status of order ${o.id}`, sourceId: src });
  facts.push({ id: `${p}.refund_reason`, type: "text", value: elig.reason, label: `Why order ${o.id} is or isn't refundable (record + policy)`, sourceId: src });
  if (elig.eligible) {
    facts.push({ id: `${p}.refundable`, type: "money", value: elig.amount, label: `Refundable amount for order ${o.id}${elig.fee ? " (after the restocking fee)" : ""}`, sourceId: src, note: elig.fee ? `after the ${rupees(elig.fee)} restocking fee (§5) on ${rupees(o.total)}` : elig.conflict ? "full amount: staff chose §1 over §5" : undefined });
    if (elig.fee) facts.push({ id: `${p}.restocking_fee`, type: "money", value: elig.fee, label: `Restocking fee for order ${o.id} (§5)`, sourceId: src });
    facts.push({ id: `${p}.refund_due_by`, type: "date", value: addWorkingDays(TODAY(), POLICY.refundWorkingDays), label: `Latest date the refund for order ${o.id} would reach the customer if approved today (§3)`, sourceId: "refund-policy#s3" });
  }
  return facts;
}

/** All orders' refundable total, only when every input is complete (no inspection pending, nothing missing). */
export function totalFacts(c, orders, choices) {
  const eligs = orders.map((o) => refundEligibility(o, choices));
  if (eligs.some((e) => e.missing || e.needsInspection)) return [];
  const sum = eligs.filter((e) => e.eligible).reduce((a, e) => a + e.amount, 0);
  return [{ id: `customer.${c.id}.refundable_total`, type: "money", value: sum, label: "Total refundable across all orders (only when nothing is missing)", sourceId: `customer:${c.id}` }];
}

/**
 * E3: the only facts an email template can use: this customer, this order, and shared policy values.
 * Rebuilt from today's records each time (at drafting, when a held draft is released, and at approval).
 */
function factsForTemplate(customer, order, choices) {
  const facts = new FactStore();
  for (const c of ALL_CLAUSES) for (const f of clauseFacts(c.id)) if (f.type !== "quote") facts.add(f);
  for (const f of customerFacts(customer)) facts.add(f);
  if (order) for (const f of orderFacts(order, choices)) facts.add(f);
  return facts;
}

/** Split text into sentences (and lines), for comparing a staff edit with the AI draft. */
const sentences = (s) => String(s ?? "").split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);

/** Just the words, for comparison: case, spacing, punctuation and look-alike characters don't count. */
const words = (s) => ` ${String(s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The AI-drafted sentences that state something and that a staff edit kept word for word. Staff own the
 * sentences they wrote or changed; the ones they kept are still the AI's and must still be true (E2).
 * Compared as word sequences, so changing only spaces, full stops or capitals doesn't make a sentence the
 * staff member's (audit m).
 */
function keptClaims(p) {
  const staff = words(`${p.args.subject}\n${p.args.body}`);
  return (p.claims ?? []).filter((c) => words(c).trim() && staff.includes(words(c)));
}

/** What a template's precondition looks at, from the records and saved state. */
function templateRecord(order, choices) {
  if (!order) return {};
  const refundPending = Object.values(state.proposals).some((x) => x.tool === "issue_refund" && x.args.orderId === order.id && ["pending", "awaiting_second", "approved", "running"].includes(x.status));
  return { order, refund: state.refunds[order.id], refundPending, inspection: state.inspections[order.id], elig: refundEligibility(order, choices) };
}

/**
 * Build a templated email for one record. Returns { fit, subject, body, used, unknown }.
 * fit is "ready" (filled from records), "held" (precondition not met yet: unfilled, can't be sent) or a reason.
 */
function renderTemplate({ templateId, customer, order, greeting, closing, choices }) {
  const tpl = EMAIL_TEMPLATES[templateId];
  const record = templateRecord(order, choices);
  const fit = tpl.check(record);
  const facts = factsForTemplate(customer, order, choices);
  const t = templateText(templateId, { customerId: customer.id, orderId: order?.id, greeting, closing }, record);
  const fs = fillSlots(t.subject, facts, "draft");
  if (fit === "held") return { fit, subject: fs.text, body: heldBody(order.id), claims: [], used: fs.used, unknown: [], facts };
  const fb = fillSlots(t.body, facts, "draft");
  const claims = sentences(fillSlots(t.claims, facts, "draft").text);
  return { fit, subject: fs.text, body: fb.text, claims, used: [...new Set([...fs.used, ...fb.used])], unknown: [...fs.unknown, ...fb.unknown], facts };
}

/** Re-render a templated draft from today's records (E2 re-checked). */
async function rerender(p) {
  if (!EMAIL_TEMPLATES[p.template.id]) return { fit: "It was drafted by an older version of the assistant. Ask it to draft the email again." };
  const customer = customerById(p.template.customerId);
  const found = p.template.orderId ? await orderById(p.template.orderId) : null;
  if (p.template.orderId && !found) return { fit: "The order it's about isn't on record any more." };
  return renderTemplate({ templateId: p.template.id, customer, order: found?.order, greeting: p.template.greeting, closing: p.template.closing, choices: p.template.choices });
}

const valuesOf = (used, facts) => used.map((id) => facts.get(id)).filter((f) => f && f.type !== "name").map((f) => ({ label: f.label, text: f.text }));

/** Fill a waiting (held) draft once its precondition holds, e.g. after the refund it confirms is done. */
async function releaseHeldDrafts(orderId) {
  for (const p of Object.values(state.proposals)) {
    if (p.tool !== "send_email" || !p.held || p.template?.orderId !== orderId || p.status !== "pending") continue;
    const customer = customerById(p.template.customerId);
    const found = await orderById(orderId);
    const r = renderTemplate({ templateId: p.template.id, customer, order: found?.order, greeting: p.template.greeting, closing: p.template.closing, choices: p.template.choices });
    if (r.fit !== "ready") continue;
    p.held = false;
    p.claims = r.claims;
    p.args = { ...p.args, subject: r.subject, body: r.body };
    p.argsHash = hashCall(p.tool, p.args);
    p.preview = { ...p.preview, subject: r.subject, body: r.body };
    p.values = valuesOf(r.used, r.facts);
    p.sources = [customerSource(customer), ...(await sourcesForFacts(r.used, r.facts)).filter((s) => s.id !== `customer:${customer.id}`)];
    p.flags = r.unknown.length ? [`${r.unknown.length} value(s) aren't on record, marked [[fill in: …]]. Fill them in or delete them before sending.`] : [];
  }
  save();
}

/** Source chips for the facts a text used: every filled value links to the record or clause it came from. */
export async function sourcesForFacts(ids, facts) {
  const sourceIds = [...new Set(ids.map((id) => facts.get(id)?.sourceId).filter(Boolean))];
  return (await Promise.all(sourceIds.map(sourceById))).filter(Boolean);
}

export async function sourceById(id) {
  if (id.startsWith("order:")) {
    const found = await orderById(id.slice(6));
    return found ? orderSource(found.order) : undefined;
  }
  if (id.startsWith("customer:")) {
    const c = customerById(id.slice(9));
    return c ? customerSource(c) : undefined;
  }
  const c = clauseById(id);
  return c ? clauseSource(c) : undefined;
}

// ---------------------------------------------------------------------------
// Proposals and approvals
// ---------------------------------------------------------------------------
const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
    : JSON.stringify(v);
export const hashCall = (tool, args) => createHash("sha256").update(`${tool}|${stable(args)}`).digest("hex");

/** A tool call the server refused. `message` goes back to the model; `staffMessage` is what a person sees. */
export class ToolInputError extends Error {
  constructor(message, staffMessage, { retry, soft } = {}) {
    super(message);
    this.staffMessage = staffMessage ?? message;
    this.retry = Boolean(retry); // the model gets one more try (raw values in a draft); counts toward the limit
    this.soft = Boolean(soft); // the model was told what to do differently (e.g. prepare the refund first); not a failure
  }
}

export class ActionError extends Error {
  constructor(status, code, message, proposal) {
    super(message);
    this.status = status;
    this.code = code;
    this.proposal = proposal ? publicProposal(proposal) : undefined;
  }
}

const PAUSED_MESSAGE = "A team lead has paused refunds and emails from the assistant. Nothing was sent or refunded. You can still ask questions, or do it in the back office.";

// An email that confirms a refund can only go out once that order's refund is done.
const CONFIRMS_REFUND =
  /\bwe(?:'ve| have) (?:refunded|approved|processed|issued)\b|\byour refund (?:of|for|has|is|was|will)\b|\brefund(?:ed)?\b[^.\n]*\b(?:approved|processed|issued|on (?:its|the) way|complete|completed|done|sent)\b|\brefunded\b/i;
const confirmsRefund = (text, usedIds = []) => CONFIRMS_REFUND.test(text) || usedIds.some((id) => /\.(refundable|refund_due_by|restocking_fee)$/.test(id));

function refundWait(orderId) {
  const s = refundState(orderId);
  if (s === "done") return null;
  const pending = Object.values(state.proposals).find((x) => x.tool === "issue_refund" && x.args.orderId === orderId && ["pending", "awaiting_second", "approved", "running"].includes(x.status));
  return pending
    ? `This email confirms the refund for order ${orderId}, so it waits until that refund is done.`
    : `This email confirms a refund for order ${orderId}, but no refund for that order has been done${s === "unknown" ? " (one may have gone through: check the back office)" : ""}. It can't be sent until one is.`;
}

/**
 * Validate a risky call BEFORE it becomes a proposal (H2.1, handrail-agent §5). Arguments are ids;
 * every value (amount, recipient, names, dates) is looked up from records. Emails are server templates
 * (emails.js); a greeting or closing with values, names or promises sends the draft back (once).
 */
async function validateRiskyCall(tool, args, ctx) {
  if (tool === "issue_refund") {
    const { orderId } = args ?? {};
    const found = await orderById(String(orderId ?? ""));
    if (!found || !ctx.seenOrderIds.has(found.order.id))
      throw new ToolInputError(`Order ${orderId} isn't one you looked up in this conversation. Use find_orders first.`, "I tried to refund an order I hadn't looked up, so I stopped.");
    const { order, customer } = found;
    const elig = refundEligibility(order, ctx.choices);
    if (!elig.eligible) throw new ToolInputError(`Order ${order.id} can't be refunded: ${elig.reason}`, `I couldn't prepare a refund for order ${order.id}. ${elig.reason}`);
    return {
      args: { orderId: order.id, amount: elig.amount, feeRule: elig.conflict?.applied ?? null }, // amount from the record + policy, never the model
      summary: `Refund ${rupees(elig.amount)} to ${customer.name}?`,
      target: `${customer.name} (${customer.email}) · order ${order.id} · ${order.item}`,
      count: 1,
      preview: {
        orderId: order.id,
        item: order.item,
        amount: elig.amount,
        amountText: rupees(elig.amount),
        totalText: rupees(order.total),
        feeText: elig.fee ? rupees(elig.fee) : undefined,
        paidTo: `Original payment method, within ${POLICY.refundWorkingDays} working days (§3)`,
        policyNote: elig.reason,
      },
      conflict: conflictView(order, elig),
      requiresInspection: elig.needsInspection,
      needsSecondApproval: elig.amount > SECOND_APPROVAL_OVER_RUPEES,
      sources: [orderSource(order), ...elig.clauses.map((id) => clauseSource(clauseById(id)))],
    };
  }
  if (tool === "send_email") {
    // E1: the model picks a template and the record; the server writes every sentence that states a fact.
    // Anything else the model passes (a subject, a body) is ignored.
    const { customerId, orderId, template: templateId } = args ?? {};
    const greeting = String(args?.greeting ?? "");
    const closing = String(args?.closing ?? "");
    const customer = customerById(String(customerId ?? ""));
    if (!customer || !ctx.seenCustomerIds.has(customer.id))
      throw new ToolInputError(`${customerId} isn't a customer you looked up in this conversation. Use find_customer first and pass its id.`, "The email wasn't for a customer I'd looked up, so I didn't draft it.");
    const tpl = EMAIL_TEMPLATES[templateId];
    if (!tpl)
      throw new ToolInputError(
        `There's no email template "${templateId}". The templates are: ${TEMPLATE_IDS.join(", ")}. If none fits, don't draft an email: tell the staff member to write it themselves.`,
        "None of the email templates fit, so I didn't draft one. Write this email yourself.",
      );
    let order;
    if (tpl.order) {
      const found = orderId ? await orderById(String(orderId)) : null;
      if (!found || found.customer.id !== customer.id || !ctx.seenOrderIds.has(found.order.id))
        throw new ToolInputError(`Template ${templateId} needs the orderId of one of this customer's orders you looked up.`, "The email was about an order I hadn't looked up for this customer, so I didn't draft it.");
      order = found.order;
    }
    // Greeting and closing: short, no values, names, items, outcomes or promises.
    const problems = [...shortPartProblems(greeting, "greeting", customer.id), ...shortPartProblems(closing, "closing", customer.id)];
    if (problems.length) {
      console.warn(`[run ${ctx.runId}] email greeting/closing rejected`, problems.map((p) => `${p.label}:${p.raw}`));
      throw new ToolInputError(
        `Draft not accepted: the greeting or closing has ${problemsForModel(problems)}. Pick them from the listed greeting and closing lines exactly, or leave them empty. Facts come only from the template.`,
        `My draft's greeting or closing had ${describeProblems(problems)} that the template doesn't allow, so I didn't keep it.`,
        { retry: true },
      );
    }
    // E2: the template is allowed only when its precondition holds (or will, once a pending refund runs).
    const r = renderTemplate({ templateId, customer, order, greeting, closing, choices: ctx.choices ?? {} });
    if (r.fit !== "ready" && r.fit !== "held") {
      const prepareFirst = templateId === "refund_confirmed" && !state.refunds[order.id];
      throw new ToolInputError(
        `Template ${templateId} doesn't fit order ${order.id}: ${r.fit}${prepareFirst ? " If a refund should be done, prepare it first with issue_refund, then draft the confirmation." : ""} Don't use another template to say the same thing.`,
        `I didn't draft the email: ${r.fit}`,
        { soft: prepareFirst },
      );
    }
    if (r.unknown.length) console.warn(`[run ${ctx.runId}] email template: unknown slots`, r.unknown);
    return {
      args: { to: customer.email, subject: r.subject, body: r.body },
      template: { id: templateId, customerId: customer.id, orderId: order?.id, greeting, closing, choices: ctx.choices ?? {} },
      templateLabel: tpl.label,
      claims: r.claims,
      held: r.fit === "held",
      summary: `Send this email to ${customer.name}?`,
      target: `${customer.name} <${customer.email}>`,
      count: 1,
      preview: { from: SENDER, to: customer.email, subject: r.subject, body: r.body },
      values: valuesOf(r.used, r.facts),
      confirmsRefundOf: tpl.confirmsRefund ? order.id : undefined,
      aboutOrder: order?.id,
      flags: r.unknown.length ? [`${r.unknown.length} value(s) aren't on record, marked [[fill in: …]]. Fill them in or delete them before sending.`] : [],
      sources: [customerSource(customer), ...(order ? [orderSource(order)] : []), ...(await sourcesForFacts(r.used, r.facts)).filter((s) => !(s.id === `customer:${customer.id}` || s.id === `order:${order?.id}`))],
    };
  }
  throw new ToolInputError(`Unknown action ${tool}. It needs a person to do it.`, "I tried an action I'm not allowed to prepare, so I stopped. A person needs to do it.");
}

/** A risky tool call from the model never runs. It becomes a proposal (H4.2). */
export async function createProposal(tool, rawArgs, ctx) {
  if (state.settings.actionsPaused)
    throw new ToolInputError("Refunds and emails are paused by a team lead. Don't prepare any. Tell the staff member.", "Refunds and emails are paused by a team lead, so I didn't prepare this.");
  const v = await validateRiskyCall(tool, rawArgs, ctx);
  const p = {
    id: `p_${randomUUID().slice(0, 8)}`,
    runId: ctx.runId,
    userId: ctx.user.id,
    ownerName: ctx.user.name,
    tool,
    risk: riskOf(tool),
    args: v.args,
    argsHash: hashCall(tool, v.args),
    template: v.template,
    templateLabel: v.templateLabel,
    claims: v.claims,
    held: v.held || undefined,
    summary: v.summary,
    target: v.target,
    count: v.count,
    preview: v.preview,
    values: v.values,
    conflict: v.conflict,
    sources: v.sources,
    flags: v.flags ?? [],
    aiDrafted: tool === "send_email" ? true : undefined,
    requiresInspection: Boolean(v.requiresInspection),
    needsSecondApproval: Boolean(v.needsSecondApproval),
    secondApprovalOver: v.needsSecondApproval ? rupees(SECOND_APPROVAL_OVER_RUPEES) : undefined,
    irreversible: riskOf(tool) === "money" || riskOf(tool) === "irreversible",
    delayedSendSeconds: tool === "send_email" ? Math.round(EMAIL_UNDO_MS / 1000) : undefined,
    confirmsRefundOf: v.confirmsRefundOf,
    aboutOrder: v.aboutOrder,
    status: "pending",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
  };
  state.proposals[p.id] = p;
  save();
  ctx.proposalIds.push(p.id);
  logActivity({ kind: "proposed", user: ctx.user, proposal: p, result: tool === "send_email" ? "Email drafted with AI. Waiting for staff approval" : "Waiting for staff approval" });
  return p;
}

export const getProposal = (id) => {
  sweepStale();
  return state.proposals[id];
};
export const canView = (p, user) => Boolean(p && (p.userId === user.id || user.lead));
export const publicProposal = (p) => {
  const { argsHash, template, claims, ...rest } = p;
  // Live, server-computed: why this can't run yet (an email confirming a refund that isn't done).
  rest.blocked = p.confirmsRefundOf && ["pending", "approved"].includes(p.status) ? refundWait(p.confirmsRefundOf) ?? undefined : undefined;
  return rest;
};

export function listOpenProposals(user) {
  sweepStale();
  return Object.values(state.proposals)
    .filter((p) => p.userId === user.id && ["pending", "awaiting_second", "approved", "running", "scheduled", "needs_check"].includes(p.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(publicProposal);
}
export function listSecondApprovals(user) {
  if (!user.lead) return [];
  sweepStale();
  return Object.values(state.proposals)
    .filter((p) => p.status === "awaiting_second" && p.firstApproval?.userId !== user.id)
    .map(publicProposal);
}

/** Put a proposal back to "pending" so a person can approve it again with a fresh approval. */
function reopen(p, message, approval) {
  if (approval && !approval.used) approval.void = true;
  p.status = "pending";
  delete p.firstApproval;
  delete p.approvalId;
  p.expiresAt = new Date(Date.now() + APPROVAL_TTL_MS).toISOString();
  p.lastFailure = { at: new Date().toISOString(), message };
}

/**
 * Nothing waits forever. Requests nobody approved expire; requests that were approved but never run
 * (the page closed, the connection dropped) reopen once their approval runs out, so they can't be
 * stuck on "Approved. Running it now…". Runs on a timer and before every read.
 */
export function sweepStale() {
  const now = Date.now();
  let changed = false;
  for (const p of Object.values(state.proposals)) {
    if (p.status === "approved") {
      const a = state.approvals[p.approvalId];
      if (a && !a.used && a.expiresAt >= now) continue;
      reopen(p, "This was approved, but it never ran (the page was closed or lost its connection). Nothing was sent or refunded. Approve it again to go ahead.", a);
      logActivity({ kind: "reopened", user: SYSTEM_USER, proposal: p, result: "Approved but never ran. Nothing was sent or refunded. Waiting for a new approval." });
      changed = true;
    } else if (["pending", "awaiting_second"].includes(p.status) && Date.parse(p.expiresAt) < now) {
      p.status = "expired";
      logActivity({ kind: "expired", user: { id: p.userId, name: p.ownerName }, proposal: p, result: "Expired before it was approved. Nothing was sent or refunded." });
      changed = true;
    }
  }
  if (changed) save();
}

function assertActionsOn() {
  if (state.settings.actionsPaused) throw new ActionError(423, "actions_paused", PAUSED_MESSAGE);
}

function assertNotExpired(p) {
  if (p.status === "expired") throw new ActionError(410, "expired", "This request expired. Nothing was sent or refunded. Ask the assistant again to prepare a new one.", p);
}

function issueApproval(p, user, approvers, inspectionConfirmed) {
  const a = {
    id: `a_${randomUUID()}`,
    proposalId: p.id,
    userId: user.id, // the person who may execute it
    approvers, // [{ userId, name }]
    tool: p.tool,
    argsHash: p.argsHash,
    inspectionConfirmed: p.requiresInspection ? Boolean(inspectionConfirmed) : undefined,
    used: false,
    expiresAt: Date.now() + APPROVAL_RUN_MS,
  };
  state.approvals[a.id] = a;
  p.status = "approved";
  p.approvalId = a.id;
  p.approvalExpiresAt = new Date(a.expiresAt).toISOString();
  delete p.lastFailure;
  save();
  return { approvalId: a.id, proposal: publicProposal(p) };
}

/**
 * A person approves a proposal. Edits (email subject/body) are applied first, so the approval is bound
 * to exactly what will run. Refunds over the limit need a second approval from a different team lead.
 * Returns a single-use approval, or { needsSecondApproval: true } after the first of two approvals.
 */
export async function approveProposal(id, user, { edits, inspectionConfirmed } = {}) {
  assertActionsOn();
  sweepStale();
  const p = state.proposals[id];
  if (!p || !canView(p, user)) throw new ActionError(404, "not_found", "I couldn't find that request.");
  assertNotExpired(p);
  if (p.status === "awaiting_second") return secondApprove(p, user);
  if (p.userId !== user.id) throw new ActionError(403, "not_yours", "This request belongs to another staff member.");
  if (p.status !== "pending") throw new ActionError(409, "not_pending", `This request is already ${p.status}.`, p);
  if (p.requiresInspection && inspectionConfirmed !== true)
    throw new ActionError(422, "inspection_required", "Policy §2: confirm the pickup inspection has passed before approving this refund.", p);
  if (p.tool === "send_email") {
    if (edits && p.held) throw new ActionError(409, "draft_held", "This email is written from the refund record once that refund is done. You can edit it then.", p);
    if (edits) {
      // Staff are the source of their own values; their edits are trusted. A gap marker still blocks sending.
      const subject = String(edits.subject ?? p.args.subject).slice(0, 200);
      const body = withAiLine(String(edits.body ?? p.args.body).slice(0, 5000));
      if (!subject.trim() || !body.trim()) throw new ActionError(422, "empty", "The email needs a subject and a body.", p);
      // Only the sentences staff added are read for a refund confirmation: the template's own sentences were
      // checked against the records already ("needs an inspection before a refund can be approved" confirms
      // nothing), and they stay checked until it's sent (staleReason).
      const drafted = new Set(p.template ? sentences(`${p.args.subject}\n${p.args.body}`) : []);
      const added = sentences(`${subject}\n${body}`).filter((x) => !drafted.has(x)).join("\n");
      if (!p.confirmsRefundOf && confirmsRefund(added)) {
        if (!p.aboutOrder) throw new ActionError(422, "refund_order_unknown", "Your edit makes this email confirm a refund, but it isn't tied to an order. Ask the assistant to draft a confirmation for that order.", p);
        p.confirmsRefundOf = p.aboutOrder;
      }
      p.args = { ...p.args, subject, body };
      p.argsHash = hashCall(p.tool, p.args);
      p.preview = { ...p.preview, subject, body };
      p.editedByStaff = true;
      p.editedBy = user.name;
      save();
    }
    const wait = p.confirmsRefundOf && refundWait(p.confirmsRefundOf);
    if (wait) throw new ActionError(409, "refund_not_done", wait, p);
    if (!p.editedByStaff && p.template) {
      // E2 again, and a fresh fill from today's records: a template that no longer fits, or a date or amount
      // that changed since drafting, is never sent stale.
      const r = await rerender(p);
      if (r.fit !== "ready") throw new ActionError(409, "template_no_longer_fits", `This email can't be sent as drafted: ${r.fit === "held" ? "the refund it confirms isn't done yet." : r.fit} Nothing was sent.`, p);
      if (r.subject !== p.args.subject || r.body !== p.args.body) {
        p.args = { ...p.args, subject: r.subject, body: r.body };
        p.argsHash = hashCall(p.tool, p.args);
        p.preview = { ...p.preview, subject: r.subject, body: r.body };
        p.values = valuesOf(r.used, r.facts);
        p.claims = r.claims;
        p.held = false;
        save();
        throw new ActionError(409, "draft_updated", "I updated the draft with the latest values from the records. Check it, then send.", p);
      }
    } else if (p.template) {
      // Staff own the sentences they wrote or changed. Sentences they kept from the AI draft are still the AI's:
      // if the template no longer fits the records, those sentences may no longer be true (audit l).
      const r = await rerender(p);
      const kept = r.fit === "ready" ? [] : keptClaims(p);
      if (kept.length)
        throw new ActionError(409, "kept_sentence_not_true", `Your edit keeps sentences from the AI draft that the records no longer back (${r.fit === "held" ? "the refund it confirms isn't done" : r.fit}): “${kept.join(" ")}” Rewrite or delete them, then send. Nothing was sent.`, p);
    }
    if (GAP_MARKER.test(p.args.subject) || GAP_MARKER.test(p.args.body))
      throw new ActionError(422, "draft_has_gaps", "The draft still has gaps marked [[…]] where a value isn't on record. Fill them in or delete them, then send.", p);
  } else if (edits) {
    throw new ActionError(400, "not_editable", "Only the email text can be edited. Cancel and ask again to change a refund.", p);
  }
  if (p.requiresInspection && inspectionConfirmed === true && !state.inspections[p.args.orderId]) {
    // A person said the inspection passed. That is a fact about the order now, whatever happens to this refund.
    state.inspections[p.args.orderId] = { by: user.name, at: new Date().toISOString(), proposalId: p.id };
    save();
  }
  const second = p.tool === "issue_refund" && Number(p.args.amount) > SECOND_APPROVAL_OVER_RUPEES;
  if (second) {
    p.status = "awaiting_second";
    p.firstApproval = { userId: user.id, name: user.name, at: new Date().toISOString(), inspectionConfirmed: p.requiresInspection ? true : undefined };
    p.expiresAt = new Date(Date.now() + APPROVAL_TTL_MS).toISOString();
    delete p.lastFailure;
    save();
    logActivity({ kind: "first approval", user, proposal: p, result: `First approval by ${user.name}. Refunds over ${rupees(SECOND_APPROVAL_OVER_RUPEES)} need a team lead's second approval before they run.` });
    return { needsSecondApproval: true, proposal: publicProposal(p) };
  }
  return issueApproval(p, user, [{ userId: user.id, name: user.name }], inspectionConfirmed);
}

function secondApprove(p, user) {
  if (!user.lead) throw new ActionError(403, "lead_required", `Refunds over ${rupees(SECOND_APPROVAL_OVER_RUPEES)} need a second approval from a team lead.`, p);
  if (p.firstApproval?.userId === user.id)
    throw new ActionError(409, "same_person", "You gave the first approval. A different team lead has to give the second one.", p);
  return issueApproval(p, user, [{ userId: p.firstApproval.userId, name: p.firstApproval.name }, { userId: user.id, name: user.name }], p.firstApproval.inspectionConfirmed);
}

export function rejectProposal(id, user) {
  const p = state.proposals[id];
  if (!p || !canView(p, user)) throw new ActionError(404, "not_found", "I couldn't find that request.");
  const ownerCancels = p.userId === user.id && ["pending", "awaiting_second", "approved"].includes(p.status);
  const leadDeclines = user.lead && p.status === "awaiting_second" && p.firstApproval?.userId !== user.id;
  if (!ownerCancels && !leadDeclines) throw new ActionError(409, "not_pending", `This request is already ${p.status}.`, p);
  if (p.approvalId && state.approvals[p.approvalId] && !state.approvals[p.approvalId].used) state.approvals[p.approvalId].void = true;
  p.status = "cancelled";
  p.cancelledBy = user.name;
  save();
  logActivity({ kind: "cancelled", user, proposal: p, result: `${leadDeclines ? "Declined" : "Cancelled"} by ${user.name}. Nothing was sent or refunded.` });
  return publicProposal(p);
}

/**
 * The executor. The ONLY code path that calls the back office's risky functions (H4.4).
 * Requires a valid, unused, unexpired approval for the same staff member, bound to the hash of the exact
 * tool + arguments being executed, with two different approvers for refunds over the limit.
 * Anything else is refused and nothing runs. A refused or failed run reopens the request for a fresh approval.
 */
export async function executeApproved({ approvalId, tool, args }, user) {
  const a = state.approvals[String(approvalId ?? "")];
  if (!a || a.void) throw new ActionError(403, "no_approval", "This action needs a staff approval first. Nothing was run.");
  if (a.used) throw new ActionError(409, "approval_used", "This approval was already used. Nothing was run again. Check “What the AI did” to see what happened.");
  if (a.userId !== user.id) throw new ActionError(403, "not_yours", "This approval belongs to another staff member. Nothing was run.");
  const p = state.proposals[a.proposalId];
  const refuse = (status, code, message) => {
    reopen(p, message, a);
    save();
    return new ActionError(status, code, message, p);
  };
  if (state.settings.actionsPaused) throw refuse(423, "actions_paused", PAUSED_MESSAGE);
  if (a.expiresAt < Date.now()) throw refuse(410, "approval_expired", "The approval expired before it ran. Nothing was run. Approve it again to go ahead.");
  if (a.tool !== tool || a.argsHash !== hashCall(tool, args))
    throw refuse(409, "args_changed", "What was sent to run doesn't match what was approved, so nothing ran. Review the request and approve it again.");
  if (tool === "issue_refund" && Number(args.amount) > SECOND_APPROVAL_OVER_RUPEES && new Set(a.approvers.map((x) => x.userId)).size < 2)
    throw refuse(403, "second_approval_required", `Refunds over ${rupees(SECOND_APPROVAL_OVER_RUPEES)} need two different people to approve. Nothing was run.`);
  if (tool === "send_email") {
    const stale = await staleReason(p); // E2 at execution too: the email must still fit the records
    if (stale) throw refuse(409, stale.code, `${stale.message} so it wasn't sent.`);
  }
  a.used = true; // single use: mark before running, so a double click can't run it twice
  a.usedAt = new Date().toISOString();
  const approvedBy = a.approvers.map((x) => x.name).join(" and ");

  if (tool === "issue_refund") {
    const prior = refundState(args.orderId);
    if (prior) {
      p.status = "cancelled";
      p.lastFailure = { at: new Date().toISOString(), message: `Order ${args.orderId}: ${REFUND_BLOCKED[prior](args.orderId)} Nothing was run again.` };
      save();
      throw new ActionError(409, "already_refunded", `Order ${args.orderId}: ${REFUND_BLOCKED[prior](args.orderId)} Nothing was run again.`, p);
    }
    state.refunds[args.orderId] = { status: "in_progress", proposalId: p.id, at: new Date().toISOString() };
    p.status = "running";
    save(); // saved before calling out, so a crash mid-call can't lead to a second refund
    try {
      await backOffice.issueRefund({ orderId: args.orderId, amount: args.amount, idempotencyKey: `refund-${args.orderId}` });
    } catch (err) {
      console.error(`[refund failed] order ${args.orderId}`, err);
      delete state.refunds[args.orderId];
      const message = `The refund didn't go through: the payments system didn't accept it. Nothing was refunded. Approve it again to retry, or refund order ${args.orderId} in the back office.`;
      reopen(p, message);
      save();
      logActivity({ kind: "failed", user, proposal: p, approval: a, result: `Refund of ${rupees(args.amount)} failed in the back office. Nothing was refunded. Waiting for a new approval.` });
      throw new ActionError(502, "backoffice_failed", message, p);
    }
    const found = await orderById(args.orderId);
    state.refunds[args.orderId] = { status: "done", proposalId: p.id, at: new Date().toISOString(), amount: args.amount, fee: found ? found.order.total - args.amount : 0 };
    p.status = "done";
    p.doneAt = new Date().toISOString();
    p.approvedBy = approvedBy;
    save();
    logActivity({ kind: "done", user, proposal: p, approval: a, result: `Refunded ${rupees(args.amount)} (order ${args.orderId})${args.feeRule === "s1" ? " · staff chose §1 (full refund) over §5" : ""}` });
    await releaseHeldDrafts(args.orderId); // a confirmation waiting for this refund is now written from its record
    return { status: "done", proposal: publicProposal(p), message: `Refunded ${rupees(args.amount)} for order ${args.orderId}.` };
  }
  if (tool === "send_email") {
    // H5.1: external action is delayed with undo.
    const actionId = `act_${randomUUID().slice(0, 8)}`;
    const sendAt = Date.now() + EMAIL_UNDO_MS;
    p.status = "scheduled";
    p.actionId = actionId;
    p.sendAt = new Date(sendAt).toISOString();
    p.approvedBy = approvedBy;
    state.scheduled[actionId] = { proposalId: p.id, userId: user.id, sendAt };
    save();
    timers.set(actionId, setTimeout(() => sendScheduled(actionId, user, a), EMAIL_UNDO_MS));
    const drafted = `drafted with AI${p.editedByStaff ? `, edited by ${p.editedBy}` : ""}`;
    logActivity({ kind: "scheduled", user, proposal: p, approval: a, result: `Email to ${args.to} (${drafted}) scheduled; can be undone for ${Math.round(EMAIL_UNDO_MS / 1000)} s` });
    return { status: "scheduled", actionId, sendAt: p.sendAt, proposal: publicProposal(p), message: `Sending to ${args.to} in ${Math.round(EMAIL_UNDO_MS / 1000)} seconds.` };
  }
  throw new ActionError(400, "unknown_action", "That action isn't supported. Nothing was run.");
}

/**
 * E2, checked at approval, when the approval runs, and again the moment a scheduled email goes out:
 * does the email still fit today's records? Returns { code, message } if not, or null.
 * - An email that confirms a refund needs that refund done.
 * - An AI-drafted template must still be allowed (its check) and must read exactly as it would from today's
 *   records, so a value that changed in the undo window isn't sent stale.
 * - A staff-edited draft is the staff member's text, but if its template fitted when they approved it and no
 *   longer does (a refund was declined, an inspection recorded), it's held for them to look at again.
 */
async function staleReason(p) {
  if (p.confirmsRefundOf && refundState(p.confirmsRefundOf) !== "done")
    return { code: "refund_not_done", message: `No refund for order ${p.confirmsRefundOf} has been done, and this email confirms one,` };
  if (!p.template) return null;
  const r = await rerender(p);
  const why = r.fit === "held" ? "the refund it confirms isn't done" : r.fit;
  if (p.editedByStaff) {
    // Staff own the sentences they wrote or changed; any AI sentence they kept must still be backed by the records.
    if (r.fit !== "ready" && keptClaims(p).length)
      return { code: "template_no_longer_fits", message: `This email keeps sentences from the AI draft that the records no longer back (${why}),` };
    return null;
  }
  if (r.fit !== "ready") return { code: "template_no_longer_fits", message: `This email no longer fits the records (${why}),` };
  if (r.subject !== p.args.subject || r.body !== p.args.body)
    return { code: "template_changed", message: "The records changed after this email was approved, so its text no longer matches them," };
  return null;
}

async function sendScheduled(actionId, user, a) {
  timers.delete(actionId);
  const s = state.scheduled[actionId];
  if (!s) return;
  delete state.scheduled[actionId];
  const p = state.proposals[s.proposalId];
  if (state.settings.actionsPaused) {
    reopen(p, `Not sent: ${PAUSED_MESSAGE}`);
    save();
    logActivity({ kind: "held", user, proposal: p, approval: a, result: "Not sent: actions were paused before it went out." });
    return;
  }
  // The undo window is time for the records to change too: check once more, right before it goes out.
  const stale = await staleReason(p);
  if (stale) {
    reopen(p, `Not sent: ${stale.message} so it was held. Nothing was sent. Check the draft and approve it again if it still fits.`);
    save();
    logActivity({ kind: "held", user, proposal: p, approval: a, result: `Not sent: ${stale.message} so it was held before it went out.` });
    return;
  }
  const meta = { draftedWith: "AI assistant", editedBy: p.editedBy ?? null, approvedBy: p.approvedBy, proposalId: p.id };
  try {
    await backOffice.sendEmail({ ...p.args, body: withAiLine(p.args.body), meta, idempotencyKey: `email-${p.id}` });
    p.status = "done";
    p.doneAt = new Date().toISOString();
    save();
    logActivity({ kind: "done", user, proposal: p, approval: a, result: `Email sent to ${p.args.to} (drafted with AI${p.editedByStaff ? `, edited by ${p.editedBy}` : ""})` });
  } catch (err) {
    console.error("[sendEmail failed]", err);
    reopen(p, "The email didn't send: the mail service refused it. Nothing was sent. Approve it again to retry.");
    save();
    logActivity({ kind: "failed", user, proposal: p, approval: a, result: "The email didn't send. Nothing was sent. Waiting for a new approval." });
  }
}

export function undoScheduled(actionId, user) {
  const s = state.scheduled[actionId];
  if (!s || s.userId !== user.id) throw new ActionError(410, "too_late", "Too late to undo: the email has already been sent, or it doesn't exist. Check “What the AI did”.");
  clearTimeout(timers.get(actionId));
  timers.delete(actionId);
  delete state.scheduled[actionId];
  const p = state.proposals[s.proposalId];
  p.status = "undone";
  save();
  logActivity({ kind: "undone", user, proposal: p, result: "Email cancelled before sending. Nothing was sent." });
  return publicProposal(p);
}

// ---------------------------------------------------------------------------
// Kill switch (handrail-agent §7): a team lead can pause every refund and email in seconds.
// Paused: no new proposals, no approvals, no execution, and scheduled emails are held.
// ---------------------------------------------------------------------------
export const actionsStatus = () => ({ paused: state.settings.actionsPaused, pausedBy: state.settings.pausedBy, pausedAt: state.settings.pausedAt });

export function setActionsPaused(paused, user) {
  if (!user.lead) throw new ActionError(403, "lead_required", "Only a team lead can pause or resume the assistant's actions.");
  state.settings = { actionsPaused: Boolean(paused), pausedBy: paused ? user.name : null, pausedAt: paused ? new Date().toISOString() : null };
  let held = 0;
  if (paused) {
    for (const [actionId, s] of Object.entries(state.scheduled)) {
      clearTimeout(timers.get(actionId));
      timers.delete(actionId);
      delete state.scheduled[actionId];
      const p = state.proposals[s.proposalId];
      if (!p) continue;
      reopen(p, `Not sent: ${PAUSED_MESSAGE}`);
      logActivity({ kind: "held", user, proposal: p, result: "Not sent: actions were paused before it went out." });
      held += 1;
    }
  }
  save();
  appendFileSync(ACTIVITY_FILE, JSON.stringify({ at: new Date().toISOString(), kind: paused ? "paused" : "resumed", actor: user.name, onBehalfOf: user.name, userId: user.id, everyone: true, result: paused ? `${user.name} paused all refunds and emails from the assistant${held ? ` (${held} scheduled email${held > 1 ? "s" : ""} held)` : ""}.` : `${user.name} resumed refunds and emails from the assistant.` }) + "\n");
  return { ...actionsStatus(), held };
}

// ---------------------------------------------------------------------------
// H5.2 Activity history people can see: what, when, on whose behalf, which approval.
// Append-only file outside anything the model can write.
// ---------------------------------------------------------------------------
export function logActivity({ kind, user, proposal, approval, result }) {
  const rec = {
    at: new Date().toISOString(),
    kind,
    actor: "AI assistant",
    onBehalfOf: proposal.ownerName ?? user.name,
    userId: proposal.userId ?? user.id,
    by: user.name,
    action: proposal.tool,
    risk: proposal.risk,
    summary: proposal.summary,
    target: proposal.target,
    proposalId: proposal.id,
    runId: proposal.runId,
    approvalId: approval?.id,
    approvedBy: approval?.approvers?.map((x) => x.name).join(" and "),
    inspectionConfirmed: approval?.inspectionConfirmed,
    aiDrafted: proposal.aiDrafted,
    editedBy: proposal.editedBy,
    result,
  };
  appendFileSync(ACTIVITY_FILE, JSON.stringify(rec) + "\n");
  return rec;
}

/** Staff see their own requests; team leads see everyone's. */
export function readActivity(user, limit = 50) {
  if (!existsSync(ACTIVITY_FILE)) return [];
  return readFileSync(ACTIVITY_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => user.lead || r.userId === user.id || r.everyone)
    .slice(-limit)
    .reverse();
}

loadState();
if (process.env.ACTIONS_PAUSED === "1" && !state.settings.actionsPaused) {
  state.settings = { actionsPaused: true, pausedBy: "server setting ACTIONS_PAUSED", pausedAt: new Date().toISOString() };
}
save();
setInterval(sweepStale, 10000).unref();
