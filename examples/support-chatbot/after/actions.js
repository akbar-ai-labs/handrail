// Risk map, propose -> approve (-> second approval) -> execute, server-side enforcement,
// delayed send with undo, honest failures with a clean retry, activity history and a kill switch.
// The state that guards money (proposals, approvals, refunds done, scheduled emails, the kill switch)
// is saved to data/state.json, so a restart can't refund an order twice or lose a scheduled email silently.
// The back office in tools.js is fake: it only console.logs. Nothing real is sent or refunded.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import * as backOffice from "./tools.js";
import { clauseSource, clauseById } from "./knowledge.js";
import { scrubValues, GAP_MARKER, describeRemoved } from "./grounding.js";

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
  restockingFeePercent: 15, // §5 opened electronics
  furnitureItems: ["standing desk", "desk", "chair", "table", "sofa", "bookshelf"],
};
// Money rule for the assistant (handrail-agent §1): refunds over this amount need a second, different
// staff member (a team lead) to approve before they run.
// TODO(Acme): ₹25,000 is a demo value. Set your real approval limits.
export const SECOND_APPROVAL_OVER_RUPEES = Number(process.env.SECOND_APPROVAL_OVER ?? 25000);
// TODO(Acme): decide whether the customer's copy of an AI-drafted email should say so, for example
// "This email was written with help from AI and checked by our support team." It's a business and
// legal call, so the demo sends no disclosure; it records "drafted with AI" in the history and the back office.
export const CUSTOMER_AI_DISCLOSURE = null;

export const SENDER = "support@acme.example";
// DEMO_TODAY only works in demo mode, so it can't shift the 30-day window in production.
const TODAY = () => new Date(process.env.MOCK_AI === "1" && process.env.DEMO_TODAY ? process.env.DEMO_TODAY : Date.now());
const APPROVAL_TTL_MS = 10 * 60 * 1000;
export const EMAIL_UNDO_MS = Number(process.env.EMAIL_UNDO_MS ?? 20000);

// A tiny customer directory so a name like "Priya" resolves to a real record, never a guessed address.
const CUSTOMERS = [{ name: "Priya Sharma", email: "priya@example.com" }];

export const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

// ---------------------------------------------------------------------------
// Saved state
// ---------------------------------------------------------------------------
const DATA_DIR = new URL("./data/", import.meta.url);
mkdirSync(DATA_DIR, { recursive: true });
const STATE_FILE = new URL("state.json", DATA_DIR);
const STATE_TMP = new URL("state.json.tmp", DATA_DIR);
const ACTIVITY_FILE = new URL("activity.jsonl", DATA_DIR);

const state = {
  proposals: {}, // id -> proposal
  approvals: {}, // id -> approval
  refunds: {}, // orderId -> { status: "in_progress" | "done" | "unknown", proposalId, at }
  scheduled: {}, // actionId -> { proposalId, userId, sendAt }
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
  recoverAfterRestart();
}

/** After a restart nothing is left in an unknown state that could be repeated or silently dropped. */
function recoverAfterRestart() {
  const system = { id: "system", name: "System" };
  for (const [orderId, r] of Object.entries(state.refunds)) {
    if (r.status !== "in_progress") continue;
    // We don't know whether the back office paid. Block retries until a person checks.
    r.status = "unknown";
    const p = state.proposals[r.proposalId];
    if (p) {
      p.status = "needs_check";
      p.lastFailure = { at: new Date().toISOString(), message: `The server stopped while this refund was being sent, so I don't know if it went through. Nothing will be retried. Check order ${orderId} in the back office.` };
      logActivity({ kind: "failed", user: system, proposal: p, result: `Unknown: server stopped while refunding order ${orderId}. Check the back office.` });
    }
  }
  for (const [actionId, s] of Object.entries(state.scheduled)) {
    const p = state.proposals[s.proposalId];
    delete state.scheduled[actionId];
    if (!p) continue;
    reopen(p, "The server restarted before this email went out. Nothing was sent. Approve it again to send it.");
    logActivity({ kind: "failed", user: system, proposal: p, result: "Not sent: the server restarted before the email went out. Waiting for a new approval." });
  }
}

// ---------------------------------------------------------------------------
// Read tools (run freely)
// ---------------------------------------------------------------------------
export function findCustomer({ name }) {
  const q = String(name ?? "").trim().toLowerCase();
  if (!q) return [];
  return CUSTOMERS.filter((c) => c.name.toLowerCase().includes(q) || c.email === q);
}

export async function findOrders({ email }) {
  const orders = await backOffice.findOrders({ email: String(email ?? "") });
  return orders.map((o) => ({ ...o, customerEmail: String(email).toLowerCase() }));
}

export async function orderById(orderId) {
  for (const c of CUSTOMERS) {
    const o = (await findOrders({ email: c.email })).find((x) => x.id === orderId);
    if (o) return { order: o, customer: c };
  }
  return null;
}

export function orderSource(o) {
  return {
    id: `order:${o.id}`,
    kind: "record",
    title: `Order ${o.id} · ${o.item}`,
    locator: o.status,
    url: `/records/orders/${encodeURIComponent(o.id)}`,
  };
}

export const isFurniture = (o) => o.category === "furniture" || POLICY.furnitureItems.some((f) => o.item.toLowerCase().includes(f));

const refundState = (orderId) => state.refunds[orderId]?.status;
const REFUND_BLOCKED = {
  done: () => "It has already been refunded.",
  in_progress: () => "A refund for it is being sent right now.",
  unknown: () => "A refund for it may already have gone through. Check the back office first.",
};

/** Refund eligibility and amount, computed from the record + written policy, never from the model. */
export function refundEligibility(o) {
  if (refundState(o.id)) return { eligible: false, reason: REFUND_BLOCKED[refundState(o.id)](o.id), clauses: [] };
  if (o.status === "in transit")
    return { eligible: false, reason: "It's still in transit. Policy §4: items in transit can't be refunded; cancel the order instead.", clauses: ["refund-policy#s4"] };
  if (o.status !== "delivered" || !o.deliveredOn)
    return { eligible: false, reason: "There's no delivery date on record, so I can't check the 30-day window.", clauses: ["refund-policy#s1"] };
  const days = Math.floor((TODAY() - new Date(o.deliveredOn)) / 86400000);
  if (days > POLICY.returnWindowDays)
    return { eligible: false, reason: `Delivered ${days} days ago; policy §1 allows ${POLICY.returnWindowDays} days.`, clauses: ["refund-policy#s1"] };
  if (o.category === "electronics" && typeof o.opened !== "boolean")
    return { eligible: false, reason: "The record doesn't say whether it was opened, so I can't work out the restocking fee (§5).", clauses: ["refund-policy#s5"], missing: `Whether order ${o.id} was opened` };
  const fee = o.category === "electronics" && o.opened ? Math.round((o.total * POLICY.restockingFeePercent) / 100) : 0;
  const amount = o.total - fee;
  const needsInspection = isFurniture(o) && o.total > POLICY.inspectionOverRupees;
  const clauses = ["refund-policy#s1"];
  let reason = `Delivered ${days} days ago (inside ${POLICY.returnWindowDays} days).`;
  if (needsInspection) {
    reason += ` Furniture over ${rupees(POLICY.inspectionOverRupees)} needs a pickup inspection before the refund is approved (§2).`;
    clauses.push("refund-policy#s2");
  }
  if (fee) {
    reason += ` Opened electronics: ${POLICY.restockingFeePercent}% restocking fee of ${rupees(fee)} (§5), so the refund is ${rupees(amount)} of the ${rupees(o.total)} paid.`;
    clauses.push("refund-policy#s5");
  }
  return { eligible: true, amount, fee, total: o.total, daysSinceDelivery: days, needsInspection, reason, clauses };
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
  constructor(message, staffMessage) {
    super(message);
    this.staffMessage = staffMessage ?? message;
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

/**
 * Validate a risky call against records and policy BEFORE it becomes a proposal (H2.1, handrail-agent §5).
 * Values come from the records, not the model. Email text is checked against what the model was given;
 * any value not found there becomes a visible gap that blocks sending until a person fills it in.
 * ctx is null for staff edits: staff are the source of their own values.
 */
async function validateRiskyCall(tool, args, ctx) {
  if (tool === "issue_refund") {
    const { orderId, amount } = args ?? {};
    const found = await orderById(String(orderId ?? ""));
    if (!found) throw new ToolInputError(`No order ${orderId} on record. Look the order up with find_orders first.`, "I tried to refund an order that isn't on record, so I stopped.");
    const { order, customer } = found;
    if (!ctx.seenOrderIds.has(order.id))
      throw new ToolInputError(`Order ${order.id} wasn't looked up in this conversation. Use find_orders first.`, `I need to look up order ${order.id} before I can prepare a refund.`);
    const elig = refundEligibility(order);
    if (!elig.eligible) throw new ToolInputError(`Order ${order.id} can't be refunded: ${elig.reason}`, `I couldn't prepare a refund for order ${order.id}. ${elig.reason}`);
    if (Number(amount) !== elig.amount)
      throw new ToolInputError(
        `Amount ${amount} doesn't match the refundable amount from the record and policy (${elig.amount}).`,
        `The refund amount didn't match the order record (${rupees(elig.amount)} is refundable), so I didn't prepare it.`,
      );
    const second = elig.amount > SECOND_APPROVAL_OVER_RUPEES;
    return {
      args: { orderId: order.id, amount: elig.amount },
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
        paidTo: "Original payment method, within 7 working days (§3)",
        policyNote: elig.reason,
      },
      requiresInspection: elig.needsInspection,
      needsSecondApproval: second,
      sources: [orderSource(order), ...elig.clauses.map((id) => clauseSource(clauseById(id)))],
    };
  }
  if (tool === "send_email") {
    const { to, subject, body } = args ?? {};
    const known = CUSTOMERS.find((c) => c.email === String(to ?? "").toLowerCase());
    if (!known) throw new ToolInputError(`${to} isn't a customer email on record. Use find_customer to get the address.`, "The email address wasn't a customer on record, so I didn't draft the email.");
    if (!subject || !body) throw new ToolInputError("An email needs a subject and a body.", "The email draft was empty, so I didn't prepare it.");
    let s = String(subject).slice(0, 200);
    let b = String(body).slice(0, 5000);
    let flags = [];
    if (ctx) {
      const rs = scrubValues(s, ctx.ground, "draft");
      const rb = scrubValues(b, ctx.ground, "draft");
      s = rs.text;
      b = rb.text;
      const removed = [...rs.removed, ...rb.removed];
      if (removed.length) {
        console.warn(`[run ${ctx.runId}] email draft: removed unsupported values`, removed.map((r) => `${r.kind}:${r.raw}`));
        flags = [`I took out ${describeRemoved(removed)} that aren't in the order records or help docs. They're marked [[check: …]] in the draft. Fill them in or delete them before sending.`];
      }
    }
    return {
      args: { to: known.email, subject: s, body: b },
      summary: `Send this email to ${known.name}?`,
      target: `${known.name} <${known.email}>`,
      count: 1,
      preview: { from: SENDER, to: known.email, subject: s, body: b },
      flags,
      sources: [],
    };
  }
  throw new ToolInputError(`Unknown action ${tool}. It needs a person to do it.`, "I tried an action I'm not allowed to prepare, so I stopped. A person needs to do it.");
}

/** A risky tool call from the model never runs. It becomes a proposal (H4.2). */
export async function createProposal(tool, rawArgs, ctx) {
  if (state.settings.actionsPaused)
    throw new ToolInputError("Refunds and emails are paused by a team lead. Don't prepare any. Tell the staff member.", "Refunds and emails are paused by a team lead, so I didn't prepare this.");
  const v = await validateRiskyCall(tool, rawArgs, ctx);
  // An email in the same run as a refund waits for the refund, so we never confirm a refund that didn't happen.
  const dependsOn = tool === "send_email" ? ctx.proposalIds.find((id) => state.proposals[id]?.tool === "issue_refund") : undefined;
  const p = {
    id: `p_${randomUUID().slice(0, 8)}`,
    runId: ctx.runId,
    userId: ctx.user.id,
    ownerName: ctx.user.name,
    tool,
    risk: riskOf(tool),
    args: v.args,
    argsHash: hashCall(tool, v.args),
    summary: v.summary,
    target: v.target,
    count: v.count,
    preview: v.preview,
    sources: v.sources,
    flags: v.flags ?? [],
    aiDrafted: tool === "send_email" ? true : undefined,
    requiresInspection: Boolean(v.requiresInspection),
    needsSecondApproval: Boolean(v.needsSecondApproval),
    secondApprovalOver: v.needsSecondApproval ? rupees(SECOND_APPROVAL_OVER_RUPEES) : undefined,
    irreversible: riskOf(tool) === "money" || riskOf(tool) === "irreversible",
    delayedSendSeconds: tool === "send_email" ? Math.round(EMAIL_UNDO_MS / 1000) : undefined,
    dependsOn,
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

export const getProposal = (id) => state.proposals[id];
export const canView = (p, user) => Boolean(p && (p.userId === user.id || user.lead));
export const publicProposal = (p) => {
  const { argsHash, ...rest } = p;
  return rest;
};

export function listOpenProposals(user) {
  return Object.values(state.proposals)
    .filter((p) => p.userId === user.id && ["pending", "awaiting_second", "approved", "running", "scheduled", "needs_check"].includes(p.status))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(publicProposal);
}
export function listSecondApprovals(user) {
  if (!user.lead) return [];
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

function assertActionsOn() {
  if (state.settings.actionsPaused) throw new ActionError(423, "actions_paused", PAUSED_MESSAGE);
}

function expireIfOld(p) {
  if (Date.parse(p.expiresAt) >= Date.now()) return;
  p.status = "expired";
  save();
  logActivity({ kind: "expired", user: { id: p.userId, name: p.ownerName }, proposal: p, result: "Expired before it was approved. Nothing was sent or refunded." });
  throw new ActionError(410, "expired", "This request expired. Nothing was sent or refunded. Ask the assistant again to prepare a new one.", p);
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
    expiresAt: Date.now() + 2 * 60 * 1000,
  };
  state.approvals[a.id] = a;
  p.status = "approved";
  p.approvalId = a.id;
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
  const p = state.proposals[id];
  if (!p || !canView(p, user)) throw new ActionError(404, "not_found", "I couldn't find that request.");
  if (p.status === "awaiting_second") return secondApprove(p, user);
  if (p.userId !== user.id) throw new ActionError(403, "not_yours", "This request belongs to another staff member.");
  if (p.status !== "pending") throw new ActionError(409, "not_pending", `This request is already ${p.status}.`, p);
  expireIfOld(p);
  if (p.requiresInspection && inspectionConfirmed !== true)
    throw new ActionError(422, "inspection_required", "Policy §2: confirm the pickup inspection has passed before approving this refund.", p);
  if (edits && p.tool === "send_email") {
    const v = await validateRiskyCall("send_email", { ...p.args, subject: edits.subject ?? p.args.subject, body: edits.body ?? p.args.body }, null);
    p.args = v.args;
    p.argsHash = hashCall(p.tool, p.args);
    p.preview = { ...p.preview, subject: p.args.subject, body: p.args.body };
    p.editedByStaff = true;
    p.editedBy = user.name;
    save();
  } else if (edits) {
    throw new ActionError(400, "not_editable", "Only the email text can be edited. Cancel and ask again to change a refund.", p);
  }
  if (p.tool === "send_email" && (GAP_MARKER.test(p.args.subject) || GAP_MARKER.test(p.args.body)))
    throw new ActionError(422, "draft_has_gaps", "The draft still has gaps marked [[check: …]] where I took out values that aren't on record. Fill them in or delete them, then send.", p);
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
  expireIfOld(p);
  return issueApproval(p, user, [{ userId: p.firstApproval.userId, name: p.firstApproval.name }, { userId: user.id, name: user.name }], p.firstApproval.inspectionConfirmed);
}

export function rejectProposal(id, user) {
  const p = state.proposals[id];
  if (!p || !canView(p, user)) throw new ActionError(404, "not_found", "I couldn't find that request.");
  const ownerCancels = p.userId === user.id && ["pending", "awaiting_second"].includes(p.status);
  const leadDeclines = user.lead && p.status === "awaiting_second" && p.firstApproval?.userId !== user.id;
  if (!ownerCancels && !leadDeclines) throw new ActionError(409, "not_pending", `This request is already ${p.status}.`, p);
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
  if (p.dependsOn && state.proposals[p.dependsOn]?.status !== "done")
    throw refuse(409, "waiting_for_refund", "The refund isn't done yet. This email confirms it, so it can't go out before the refund.");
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
      await backOffice.issueRefund({ ...args, idempotencyKey: `refund-${args.orderId}` });
    } catch (err) {
      console.error(`[refund failed] order ${args.orderId}`, err);
      delete state.refunds[args.orderId];
      const message = `The refund didn't go through: the payments system didn't accept it. Nothing was refunded. Approve it again to retry, or refund order ${args.orderId} in the back office.`;
      reopen(p, message);
      save();
      logActivity({ kind: "failed", user, proposal: p, approval: a, result: `Refund of ${rupees(args.amount)} failed in the back office. Nothing was refunded. Waiting for a new approval.` });
      throw new ActionError(502, "backoffice_failed", message, p);
    }
    state.refunds[args.orderId] = { status: "done", proposalId: p.id, at: new Date().toISOString() };
    p.status = "done";
    p.doneAt = new Date().toISOString();
    p.approvedBy = approvedBy;
    save();
    logActivity({ kind: "done", user, proposal: p, approval: a, result: `Refunded ${rupees(args.amount)} (order ${args.orderId})` });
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
  const meta = { draftedWith: "AI assistant", editedBy: p.editedBy ?? null, approvedBy: p.approvedBy, proposalId: p.id };
  try {
    const body = CUSTOMER_AI_DISCLOSURE ? `${p.args.body}\n\n${CUSTOMER_AI_DISCLOSURE}` : p.args.body;
    await backOffice.sendEmail({ ...p.args, body, meta, idempotencyKey: `email-${p.id}` });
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
