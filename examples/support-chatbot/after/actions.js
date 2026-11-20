// Risk map, propose -> approve -> execute, server-side enforcement, delayed send with undo, activity history.
// The back office in tools.js is fake: it only console.logs. Nothing real is sent or refunded.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import * as backOffice from "./tools.js";
import { clauseSource, clauseById } from "./knowledge.js";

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
  furnitureItems: ["standing desk", "desk", "chair", "table", "sofa", "bookshelf"],
};
export const SENDER = "support@acme.example";
const TODAY = () => new Date(process.env.DEMO_TODAY ?? Date.now());
const APPROVAL_TTL_MS = 10 * 60 * 1000;
export const EMAIL_UNDO_MS = Number(process.env.EMAIL_UNDO_MS ?? 20000);

// A tiny customer directory so a name like "Priya" resolves to a real record, never a guessed address.
const CUSTOMERS = [{ name: "Priya Sharma", email: "priya@example.com" }];

export const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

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

async function orderById(orderId) {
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

export const isFurniture = (item) => POLICY.furnitureItems.some((f) => item.toLowerCase().includes(f));

/** Refund eligibility computed from the record + written policy, never from the model. */
export function refundEligibility(o) {
  if (o.status === "in transit")
    return { eligible: false, reason: "It's still in transit. Policy §4: items in transit can't be refunded; cancel the order instead.", clauses: ["refund-policy#s4"] };
  if (o.status !== "delivered" || !o.deliveredOn)
    return { eligible: false, reason: "There's no delivery date on record, so I can't check the 30-day window.", clauses: ["refund-policy#s1"] };
  const days = Math.floor((TODAY() - new Date(o.deliveredOn)) / 86400000);
  if (days > POLICY.returnWindowDays)
    return { eligible: false, reason: `Delivered ${days} days ago; policy §1 allows ${POLICY.returnWindowDays} days.`, clauses: ["refund-policy#s1"] };
  const needsInspection = isFurniture(o.item) && o.total > POLICY.inspectionOverRupees;
  return {
    eligible: true,
    amount: o.total,
    daysSinceDelivery: days,
    needsInspection,
    reason: needsInspection
      ? `Delivered ${days} days ago (inside 30 days). Furniture over ${rupees(POLICY.inspectionOverRupees)} needs a pickup inspection before the refund is approved (§2).`
      : `Delivered ${days} days ago (inside 30 days).`,
    clauses: needsInspection ? ["refund-policy#s1", "refund-policy#s2"] : ["refund-policy#s1"],
  };
}

// ---------------------------------------------------------------------------
// Proposals and approvals (in memory for the demo; use a database in production)
// ---------------------------------------------------------------------------
const proposals = new Map(); // id -> proposal
const approvals = new Map(); // id -> approval
const scheduled = new Map(); // actionId -> { timer, record }
const refundedOrders = new Set(); // idempotency: one refund per order

const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
    : JSON.stringify(v);
export const hashCall = (tool, args) => createHash("sha256").update(`${tool}|${stable(args)}`).digest("hex");

class ToolInputError extends Error {}
export { ToolInputError };

/**
 * Validate a risky call against records and policy BEFORE it becomes a proposal (H2.1, handrail-agent §5).
 * Values come from the records, not the model: a wrong amount or unknown recipient is rejected.
 */
async function validateRiskyCall(tool, args, ctx) {
  if (tool === "issue_refund") {
    const { orderId, amount } = args ?? {};
    const found = await orderById(String(orderId ?? ""));
    if (!found) throw new ToolInputError(`No order ${orderId} on record. Look the order up with find_orders first.`);
    const { order, customer } = found;
    if (!ctx.seenOrderIds.has(order.id)) throw new ToolInputError(`Order ${order.id} wasn't looked up in this conversation. Use find_orders first.`);
    const elig = refundEligibility(order);
    if (!elig.eligible) throw new ToolInputError(`Order ${order.id} can't be refunded: ${elig.reason}`);
    if (Number(amount) !== order.total)
      throw new ToolInputError(`Amount ${amount} doesn't match the order record (${order.total}). Policy §1 is a full refund of the order total.`);
    if (refundedOrders.has(order.id)) throw new ToolInputError(`Order ${order.id} has already been refunded.`);
    return {
      args: { orderId: order.id, amount: order.total },
      summary: `Refund ${rupees(order.total)} to ${customer.name}?`,
      target: `${customer.name} (${customer.email}) · order ${order.id} · ${order.item}`,
      count: 1,
      preview: {
        orderId: order.id,
        item: order.item,
        amount: order.total,
        amountText: rupees(order.total),
        paidTo: "Original payment method, within 7 working days (§3)",
        policyNote: elig.reason,
      },
      requiresInspection: elig.needsInspection,
      sources: [orderSource(order), ...elig.clauses.map((id) => clauseSource(clauseById(id)))],
    };
  }
  if (tool === "send_email") {
    const { to, subject, body } = args ?? {};
    const known = CUSTOMERS.find((c) => c.email === String(to ?? "").toLowerCase());
    if (!known) throw new ToolInputError(`${to} isn't a customer email on record. Use find_customer to get the address.`);
    if (!subject || !body) throw new ToolInputError("An email needs a subject and a body.");
    return {
      args: { to: known.email, subject: String(subject).slice(0, 200), body: String(body).slice(0, 5000) },
      summary: `Send this email to ${known.name}?`,
      target: `${known.name} <${known.email}>`,
      count: 1,
      preview: { from: SENDER, to: known.email, subject, body },
      sources: [],
    };
  }
  throw new ToolInputError(`Unknown action ${tool}. It needs a person to do it.`);
}

/** A risky tool call from the model never runs. It becomes a proposal (H4.2). */
export async function createProposal(tool, rawArgs, ctx) {
  const v = await validateRiskyCall(tool, rawArgs, ctx);
  // An email in the same run as a refund waits for the refund, so we never confirm a refund that didn't happen.
  const dependsOn = tool === "send_email" ? ctx.proposalIds.find((id) => proposals.get(id)?.tool === "issue_refund") : undefined;
  const p = {
    id: `p_${randomUUID().slice(0, 8)}`,
    runId: ctx.runId,
    userId: ctx.user.id,
    tool,
    risk: riskOf(tool),
    args: v.args,
    argsHash: hashCall(tool, v.args),
    summary: v.summary,
    target: v.target,
    count: v.count,
    preview: v.preview,
    sources: v.sources,
    requiresInspection: Boolean(v.requiresInspection),
    irreversible: riskOf(tool) === "money" || riskOf(tool) === "irreversible",
    delayedSendSeconds: tool === "send_email" ? Math.round(EMAIL_UNDO_MS / 1000) : undefined,
    dependsOn,
    status: "pending",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
  };
  proposals.set(p.id, p);
  ctx.proposalIds.push(p.id);
  logActivity({ kind: "proposed", user: ctx.user, proposal: p, result: "Waiting for staff approval" });
  return p;
}

export const getProposal = (id) => proposals.get(id);
export const publicProposal = (p) => {
  const { argsHash, ...rest } = p;
  return rest;
};

export class ActionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Step 1 of 2: a person approves a proposal. Edits (email subject/body) are applied first,
 * so the approval is bound to exactly what will run. Returns a single-use approval.
 */
export async function approveProposal(id, user, { edits, inspectionConfirmed } = {}) {
  const p = proposals.get(id);
  if (!p) throw new ActionError(404, "not_found", "I couldn't find that request.");
  if (p.userId !== user.id) throw new ActionError(403, "not_yours", "This request belongs to another staff member.");
  if (p.status !== "pending") throw new ActionError(409, "not_pending", `This request is already ${p.status}.`);
  if (Date.parse(p.expiresAt) < Date.now()) {
    p.status = "expired";
    throw new ActionError(410, "expired", "This request expired. Nothing was sent or refunded. Ask the assistant again to review it.");
  }
  if (p.requiresInspection && inspectionConfirmed !== true)
    throw new ActionError(422, "inspection_required", "Policy §2: confirm the pickup inspection has passed before approving this refund.");
  if (edits && p.tool === "send_email") {
    const v = await validateRiskyCall("send_email", { ...p.args, subject: edits.subject ?? p.args.subject, body: edits.body ?? p.args.body }, null);
    p.args = v.args;
    p.argsHash = hashCall(p.tool, p.args);
    p.preview = { ...p.preview, subject: p.args.subject, body: p.args.body };
    p.editedByStaff = true;
  } else if (edits) {
    throw new ActionError(400, "not_editable", "Only the email text can be edited. Cancel and ask again to change a refund.");
  }
  const a = {
    id: `a_${randomUUID()}`,
    proposalId: p.id,
    userId: user.id,
    approverName: user.name,
    tool: p.tool,
    argsHash: p.argsHash,
    inspectionConfirmed: p.requiresInspection ? true : undefined,
    used: false,
    expiresAt: Date.now() + 2 * 60 * 1000,
  };
  approvals.set(a.id, a);
  p.status = "approved";
  return { approvalId: a.id, proposal: publicProposal(p) };
}

export function rejectProposal(id, user) {
  const p = proposals.get(id);
  if (!p || p.userId !== user.id) throw new ActionError(404, "not_found", "I couldn't find that request.");
  if (p.status !== "pending") throw new ActionError(409, "not_pending", `This request is already ${p.status}.`);
  p.status = "cancelled";
  logActivity({ kind: "cancelled", user, proposal: p, result: "Cancelled by staff. Nothing was sent or refunded." });
  return publicProposal(p);
}

/**
 * Step 2 of 2: the executor. The ONLY code path that calls the back office's risky functions (H4.4).
 * Requires a valid, unused, unexpired approval, from the same staff member, bound to the hash of the
 * exact tool + arguments being executed. Anything else is refused and nothing runs.
 */
export async function executeApproved({ approvalId, tool, args }, user) {
  const a = approvals.get(String(approvalId ?? ""));
  if (!a) throw new ActionError(403, "no_approval", "This action needs a staff approval first. Nothing was run.");
  if (a.used) throw new ActionError(409, "approval_used", "This approval was already used. Nothing was run again.");
  if (a.expiresAt < Date.now()) throw new ActionError(410, "approval_expired", "This approval expired. Nothing was run. Approve it again.");
  if (a.userId !== user.id) throw new ActionError(403, "not_yours", "This approval belongs to another staff member. Nothing was run.");
  if (a.tool !== tool || a.argsHash !== hashCall(tool, args))
    throw new ActionError(409, "args_changed", "What you're trying to run doesn't match what was approved. Nothing was run.");
  const p = proposals.get(a.proposalId);
  if (p.dependsOn) {
    const dep = proposals.get(p.dependsOn);
    if (dep?.status !== "done")
      throw new ActionError(409, "waiting_for_refund", "Approve the refund first. This email confirms it, so it can't go out before the refund.");
  }
  a.used = true; // single use: mark before running, so a double click can't run it twice

  if (tool === "issue_refund") {
    if (refundedOrders.has(args.orderId)) throw new ActionError(409, "already_refunded", `Order ${args.orderId} was already refunded. Nothing was run again.`);
    refundedOrders.add(args.orderId); // idempotency
    const result = await backOffice.issueRefund(args);
    p.status = "done";
    p.doneAt = new Date().toISOString();
    logActivity({ kind: "done", user, proposal: p, approval: a, result: `Refunded ${rupees(args.amount)} (order ${args.orderId})`, raw: result });
    return { status: "done", proposal: publicProposal(p), message: `Refunded ${rupees(args.amount)} for order ${args.orderId}.` };
  }
  if (tool === "send_email") {
    // H5.1: external action is delayed with undo.
    const actionId = `act_${randomUUID().slice(0, 8)}`;
    const sendAt = Date.now() + EMAIL_UNDO_MS;
    p.status = "scheduled";
    p.actionId = actionId;
    p.sendAt = new Date(sendAt).toISOString();
    const timer = setTimeout(async () => {
      scheduled.delete(actionId);
      try {
        const result = await backOffice.sendEmail(args);
        p.status = "done";
        p.doneAt = new Date().toISOString();
        logActivity({ kind: "done", user, proposal: p, approval: a, result: `Email sent to ${args.to}`, raw: result });
      } catch (err) {
        p.status = "failed";
        console.error("[sendEmail failed]", err);
        logActivity({ kind: "failed", user, proposal: p, approval: a, result: "The email didn't send. Try again from the request." });
      }
    }, EMAIL_UNDO_MS);
    scheduled.set(actionId, { timer, proposal: p, userId: user.id });
    logActivity({ kind: "scheduled", user, proposal: p, approval: a, result: `Email to ${args.to} scheduled; can be undone for ${Math.round(EMAIL_UNDO_MS / 1000)} s` });
    return { status: "scheduled", actionId, sendAt: p.sendAt, proposal: publicProposal(p), message: `Sending to ${args.to} in ${Math.round(EMAIL_UNDO_MS / 1000)} seconds.` };
  }
  throw new ActionError(400, "unknown_action", "That action isn't supported. Nothing was run.");
}

export function undoScheduled(actionId, user) {
  const s = scheduled.get(actionId);
  if (!s || s.userId !== user.id) throw new ActionError(410, "too_late", "Too late to undo: the email has already been sent, or it doesn't exist.");
  clearTimeout(s.timer);
  scheduled.delete(actionId);
  s.proposal.status = "undone";
  logActivity({ kind: "undone", user, proposal: s.proposal, result: "Email cancelled before sending. Nothing was sent." });
  return publicProposal(s.proposal);
}

// ---------------------------------------------------------------------------
// H5.2 Activity history people can see: what, when, on whose behalf, which approval.
// Append-only file outside anything the model can write.
// ---------------------------------------------------------------------------
const DATA_DIR = new URL("./data/", import.meta.url);
mkdirSync(DATA_DIR, { recursive: true });
const ACTIVITY_FILE = new URL("activity.jsonl", DATA_DIR);

export function logActivity({ kind, user, proposal, approval, result }) {
  const rec = {
    at: new Date().toISOString(),
    kind,
    actor: "AI assistant",
    onBehalfOf: user.name,
    userId: user.id,
    action: proposal.tool,
    risk: proposal.risk,
    summary: proposal.summary,
    target: proposal.target,
    proposalId: proposal.id,
    runId: proposal.runId,
    approvalId: approval?.id,
    approvedBy: approval?.approverName,
    inspectionConfirmed: approval?.inspectionConfirmed,
    result,
  };
  appendFileSync(ACTIVITY_FILE, JSON.stringify(rec) + "\n");
  return rec;
}

export function readActivity(userId, limit = 50) {
  if (!existsSync(ACTIVITY_FILE)) return [];
  return readFileSync(ACTIVITY_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.userId === userId)
    .slice(-limit)
    .reverse();
}

export { orderById };
