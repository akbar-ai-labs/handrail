// Actions the copilot can take: risk classes (H4.1), propose -> approve -> execute with server-side
// enforcement (H4.2, H4.4), delayed send with undo (H5.1), and an append-only history (H5.2).
import { newId, hashOf } from "./store.js";
import { dataView, METRICS } from "./data.js";
import { GREETINGS, CLOSINGS, renderReport, renderShareEmails, reportTitle } from "./templates.js";
import { normaliseSentence, splitSentences } from "./scan.js";

// H4.1: every action has a risk class in code. Anything not listed needs approval.
export const RISK = {
  query_sales: "read",
  query_crm: "read",
  sum_sales: "read",
  compare: "read",
  list_reports: "read",
  find_contacts: "read",
  give_answer: "read",
  save_report: "reversible", // undo = move to Deleted reports
  delete_report: "reversible", // soft delete; restore from Deleted reports
  share_report: "external", // email leaves the building: approval + 30 s undo
};
export const riskOf = (tool) => RISK[tool] ?? "irreversible";
export const needsApproval = (tool) => !["read", "reversible"].includes(riskOf(tool));

export class ActionError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    Object.assign(this, extra);
  }
}

// ---------- conversations: what was looked up, and what the user typed (T2, T3) ----------
export function getConversation(ctx, userId) {
  if (!ctx.conversations.has(userId)) {
    ctx.conversations.set(userId, { history: [], known: { reports: new Set(), contacts: new Set() }, userTexts: [], aiSentences: new Set() });
  }
  return ctx.conversations.get(userId);
}
// Only an exact whole token the user typed counts as "from the user" ("c-anita" is not "c-anita-rao").
function userTyped(conv, token) {
  // A "." ends the id only when a space or the end follows: "c-ravi-kulkarni.old" is not "c-ravi-kulkarni".
  const re = new RegExp(`(^|[\\s,;:(\\[])${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s,;:)\\]]|[.!?](?=\\s|$))`);
  return conv.userTexts.some((t) => re.test(t));
}

// ---------- activity history (H5.2) ----------
export function logActivity(ctx, entry) {
  ctx.store.appendActivity({ id: newId("act"), time: new Date(ctx.now()).toISOString(), ...entry });
}

// ---------- validation shared by the model path and the approval path ----------
function exactKeys(args, allowed, tool) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new ActionError("bad_args", `${tool} needs an object of arguments.`);
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length) throw new ActionError("unexpected_argument", `${tool} doesn't take ${extra.join(", ")}. The server looks those up from its records.`);
}

export function validateSpec(ctx, args) {
  exactKeys(args, ["metric", "months", "regions"], "save_report");
  const view = dataView(ctx.store);
  if (!METRICS.includes(args.metric)) throw new ActionError("bad_metric", `Unknown metric. Use one of: ${METRICS.join(", ")}.`);
  const months = args.months ?? [];
  const regions = args.regions?.length ? args.regions : view.regions;
  if (!Array.isArray(months) || months.length === 0) throw new ActionError("bad_months", "Pick at least one month id.");
  for (const m of months) if (!view.months.includes(m)) throw new ActionError("unknown_month", `Unknown month id. Known: ${view.months.join(", ")}.`);
  for (const r of regions) if (!view.regions.includes(r)) throw new ActionError("unknown_region", `Unknown region id. Known: ${view.regions.join(", ")}.`);
  return { metric: args.metric, months: [...new Set(months)].sort(), regions: view.regions.filter((r) => regions.includes(r)) };
}

function ownReport(ctx, user, reportId) {
  const report = ctx.store.get("reports")[reportId];
  if (typeof reportId !== "string" || !report || report.ownerId !== user.id) throw new ActionError("unknown_report", "That report isn't one of your saved reports.", 404);
  return report;
}

function directory(ctx) {
  return ctx.store.get("contacts").contacts;
}

// conv is given on the model path: ids must have been looked up (or typed exactly) in this conversation.
export function validateShareArgs(ctx, user, args, conv = null, { allowNote = false } = {}) {
  exactKeys(args, allowNote ? ["reportId", "contactIds", "greeting", "closing", "note"] : ["reportId", "contactIds", "greeting", "closing"], "share_report");
  const report = ownReport(ctx, user, args.reportId);
  if (report.trashed) throw new ActionError("report_deleted", "That report is in Deleted reports. Restore it before sharing.", 409);
  if (conv && !conv.known.reports.has(report.id) && !userTyped(conv, report.id)) {
    throw new ActionError("report_not_looked_up", "Look the report up with list_reports (or save it) in this conversation before sharing it.");
  }
  if (!Array.isArray(args.contactIds) || args.contactIds.length === 0) throw new ActionError("no_recipients", "Pick at least one person from the directory.");
  if (args.contactIds.length > 20) throw new ActionError("too_many", "At most 20 people per email.");
  const all = directory(ctx);
  const contacts = args.contactIds.map((id) => {
    const c = all.find((x) => x.id === id);
    if (!c) throw new ActionError("unknown_contact", "One of the recipients isn't in the company directory. Use find_contacts.");
    if (conv && !conv.known.contacts.has(id) && !userTyped(conv, id)) {
      throw new ActionError("contact_not_looked_up", "Look recipients up with find_contacts in this conversation first.");
    }
    return c;
  });
  if (new Set(args.contactIds).size !== args.contactIds.length) throw new ActionError("duplicate_contact", "A recipient is listed twice.");
  if (!(args.greeting in GREETINGS)) throw new ActionError("bad_greeting", `greeting must be one of: ${Object.keys(GREETINGS).join(", ")}.`);
  if (!(args.closing in CLOSINGS)) throw new ActionError("bad_closing", `closing must be one of: ${Object.keys(CLOSINGS).join(", ")}.`);
  if (args.note !== undefined && (typeof args.note !== "string" || args.note.length > 1000)) throw new ActionError("bad_note", "The note must be text under 1,000 characters.");
  return { report, contacts };
}

// ---------- sentences, for the staff-edit rules (S4, S6) ----------
function templateSentenceSet(render) {
  const out = new Set();
  for (const e of render.emails) {
    out.add(normaliseSentence(e.subject));
    for (const l of e.lines) {
      if (l.staff) continue;
      out.add(normaliseSentence(l.text));
      for (const s of splitSentences(l.text)) out.add(normaliseSentence(s));
    }
  }
  out.delete("");
  return out;
}

// A sentence staff kept word for word from an earlier version (ignoring spacing, punctuation, capitals)
// is still the template's, so it must still be true now. Sentences copied from the AI's chat answers
// are the AI's words and can't go out in a note.
function noteProblems(ctx, user, seenHere, note, render, reportId) {
  if (!note || !note.trim()) return [];
  const current = templateSentenceSet(render);
  // Every template sentence shown for this report in any draft, cancelled or not (audit rc-a: a sentence
  // copied from a cancelled earlier draft went out next to a total that was now complete).
  const seen = new Set(seenHere);
  for (const p of Object.values(ctx.store.get("proposals"))) {
    if (p.args?.reportId === reportId) for (const s of p.seen ?? []) seen.add(s);
  }
  const conv = getConversation(ctx, user.id);
  const problems = [];
  for (const s of splitSentences(note)) {
    const n = normaliseSentence(s);
    if (!n) continue;
    if (seen.has(n) && !current.has(n)) problems.push({ type: "stale", sentence: s, message: `"${s}" is from an earlier version of this report and isn't true any more.` });
    else if (conv.aiSentences.has(n)) problems.push({ type: "ai_copy", sentence: s, message: `"${s}" is copied from an AI chat answer. Put figures in the report itself, or write the note in your own words.` });
  }
  return problems;
}

// ---------- reversible actions: run, logged, with undo ----------
const IMPLS = {
  save_report(ctx, user, args, meta) {
    const spec = validateSpec(ctx, args);
    const reports = ctx.store.get("reports");
    const report = { id: newId("rpt"), ownerId: user.id, spec, createdAt: new Date(ctx.now()).toISOString(), createdBy: meta.via === "model" ? "ai" : "person", runId: meta.runId ?? null, trashed: false, titleOverride: null };
    reports[report.id] = report;
    ctx.store.save("reports");
    return { reportId: report.id, title: reportTitle(report), undo: { kind: "trash_report", id: report.id } };
  },
  delete_report(ctx, user, args) {
    exactKeys(args, ["reportId"], "delete_report");
    const report = ownReport(ctx, user, args.reportId);
    if (report.trashed) throw new ActionError("already_deleted", "That report is already in Deleted reports.", 409);
    report.trashed = true;
    report.trashedAt = new Date(ctx.now()).toISOString();
    ctx.store.save("reports");
    return { reportId: report.id, title: reportTitle(report), undo: { kind: "restore_report", id: report.id } };
  },
  // Runs only with a valid approval (checked in executeAction before we get here).
  share_report(ctx, user, args, meta) {
    validateShareArgs(ctx, user, args, null, { allowNote: true });
    const render = renderFor(ctx, user, args);
    if (render.hash !== meta.approval.renderHash) throw new ActionError("changed", "The report changed after it was approved. Review it again.", 409);
    const shares = ctx.store.get("shares");
    const now = ctx.now();
    const share = {
      id: newId("shr"),
      userId: user.id,
      proposalId: meta.approval.proposalId,
      approvalId: meta.approval.id,
      args,
      hash: render.hash,
      seen: [...(meta.seen ?? [])],
      emails: render.emails,
      status: "scheduled",
      createdAt: new Date(now).toISOString(),
      sendAt: now + ctx.sendDelayMs,
    };
    shares[share.id] = share;
    ctx.store.save("shares");
    return publicShare(share);
  },
};

function renderFor(ctx, user, args) {
  const reports = ctx.store.get("reports");
  const contacts = args.contactIds.map((id) => directory(ctx).find((c) => c.id === id));
  return renderShareEmails(ctx.store, { report: reports[args.reportId], sender: user, contacts, greeting: args.greeting, closing: args.closing, note: args.note ?? "" });
}

// ---------- the one gate every action goes through (H4.4) ----------
export function executeAction(ctx, { tool, args, user, approvalId = null, runId = null, via, seen }) {
  const risk = riskOf(tool);
  let approval = null;
  // Kill switch: while paused, nothing but look-ups runs.
  if (risk !== "read" && ctx.store.get("control").paused) throw new ActionError("paused", "AI actions are paused by an admin. Nothing was changed.", 423);
  if (needsApproval(tool)) {
    const approvals = ctx.store.get("approvals");
    approval = approvalId ? approvals[approvalId] : null;
    const refuse = (code, msg) => {
      logActivity(ctx, { actor: via === "model" ? "AI copilot" : "request", onBehalfOf: user.name, userId: user.id, action: tool, risk, target: targetOf(ctx, tool, args), allowedBy: null, result: `refused: ${code}`, runId });
      throw new ActionError(code, msg, 403);
    };
    if (!approval) refuse("approval_required", "This action needs a person's approval first.");
    if (approval.used) refuse("approval_used", "That approval was already used. Approve again.");
    if (approval.userId !== user.id) refuse("approval_other_user", "That approval belongs to someone else.");
    if (ctx.now() > approval.expiresAt) refuse("approval_expired", "That approval expired. Nothing was sent.");
    if (approval.tool !== tool || approval.argsHash !== hashOf(args)) refuse("approval_args_changed", "The action doesn't match what was approved. Approve the new version.");
    approval.used = true;
    approval.usedAt = new Date(ctx.now()).toISOString();
    ctx.store.save("approvals");
  }
  const impl = IMPLS[tool];
  if (!impl) throw new ActionError("unknown_action", "That isn't an action this copilot can take.", 404);
  const result = impl(ctx, user, args, { approval, runId, via, seen });
  logActivity(ctx, {
    actor: via === "model" ? "AI copilot" : "person",
    onBehalfOf: user.name,
    userId: user.id,
    action: tool,
    risk,
    target: targetOf(ctx, tool, args),
    allowedBy: approval ? `approval ${approval.id} by ${user.name}` : "policy: reversible action, undo available",
    result: tool === "share_report" ? `scheduled to send in ${Math.round(ctx.sendDelayMs / 1000)} s` : "done",
    runId,
  });
  return result;
}

function targetOf(ctx, tool, args) {
  try {
    if (tool === "save_report") return reportTitle({ spec: validateSpec(ctx, args) });
    const report = ctx.store.get("reports")[args?.reportId];
    const name = report ? `"${reportTitle(report)}"` : "unknown report";
    if (tool === "share_report") {
      const people = (args.contactIds ?? []).map((id) => directory(ctx).find((c) => c.id === id)?.name ?? "unknown person");
      return `${name} to ${people.join(", ")}`;
    }
    return name;
  } catch {
    return "invalid arguments";
  }
}

// ---------- proposals (H4.2, H4.3, H4.5) ----------
export function createShareProposal(ctx, user, args, conv, runId) {
  const { report, contacts } = validateShareArgs(ctx, user, args, conv);
  const render = renderFor(ctx, user, args);
  const now = ctx.now();
  const proposal = {
    id: newId("prp"),
    userId: user.id,
    tool: "share_report",
    args: { reportId: report.id, contactIds: contacts.map((c) => c.id), greeting: args.greeting, closing: args.closing },
    draftReportHash: hashOf(render.report.lines),
    seen: [...templateSentenceSet(render)],
    createdAt: new Date(now).toISOString(),
    expiresAt: now + ctx.proposalTtlMs,
    status: "pending",
    runId,
  };
  ctx.store.get("proposals")[proposal.id] = proposal;
  ctx.store.save("proposals");
  logActivity(ctx, { actor: "AI copilot", onBehalfOf: user.name, userId: user.id, action: "share_report", risk: "external", target: targetOf(ctx, "share_report", proposal.args), allowedBy: null, result: "proposed; waiting for approval", runId });
  return previewProposal(ctx, user, proposal.id, {});
}

function loadProposal(ctx, user, id) {
  const proposal = ctx.store.get("proposals")[id];
  if (!proposal || proposal.userId !== user.id) throw new ActionError("unknown_proposal", "That request isn't yours or doesn't exist.", 404);
  if (proposal.status === "pending" && ctx.now() > proposal.expiresAt) {
    proposal.status = "expired";
    ctx.store.save("proposals");
  }
  return proposal;
}

function mergeEdits(proposal, edits) {
  const args = { ...proposal.args, note: "" };
  if (edits.contactIds !== undefined) {
    if (!Array.isArray(edits.contactIds) || edits.contactIds.some((id) => !proposal.args.contactIds.includes(id))) {
      throw new ActionError("recipient_added", "You can remove people here, not add new ones. Ask the copilot for a new email to add people.");
    }
    args.contactIds = proposal.args.contactIds.filter((id) => edits.contactIds.includes(id));
  }
  if (edits.greeting !== undefined) args.greeting = edits.greeting;
  if (edits.closing !== undefined) args.closing = edits.closing;
  if (edits.note !== undefined) args.note = edits.note;
  return args;
}

export function previewProposal(ctx, user, id, edits = {}) {
  const proposal = loadProposal(ctx, user, id);
  const args = mergeEdits(proposal, edits);
  const preview = { proposal: publicProposal(proposal), args, emails: [], hash: null, problems: [], changedSinceDraft: false };
  if (proposal.status !== "pending") return preview;
  try {
    validateShareArgs(ctx, user, args, null, { allowNote: true });
  } catch (e) {
    preview.problems.push({ type: e.code, message: e.message });
    return preview;
  }
  const render = renderFor(ctx, user, args);
  // Remember every template sentence this person has been shown, for the stale-copy check.
  const seen = new Set(proposal.seen);
  for (const s of templateSentenceSet(render)) seen.add(s);
  proposal.seen = [...seen];
  ctx.store.save("proposals");
  preview.emails = render.emails;
  preview.hash = render.hash;
  preview.report = { title: render.report.title, complete: render.report.complete };
  preview.changedSinceDraft = hashOf(render.report.lines) !== proposal.draftReportHash;
  preview.problems = noteProblems(ctx, user, seen, args.note, render, args.reportId);
  return preview;
}

export function approveProposal(ctx, user, id, { edits = {}, previewHash }) {
  const proposal = loadProposal(ctx, user, id);
  if (proposal.status === "expired") throw new ActionError("proposal_expired", "This request expired. Nothing was sent.", 410);
  if (proposal.status !== "pending") throw new ActionError("proposal_closed", "This request was already handled.", 409);
  const args = mergeEdits(proposal, edits);
  validateShareArgs(ctx, user, args, null, { allowNote: true });
  const render = renderFor(ctx, user, args);
  // E2 at approval: the person approves exactly what they saw. If the records changed since, refuse.
  if (!previewHash || render.hash !== previewHash) {
    throw new ActionError("changed_since_preview", "The report changed since you looked at it. Review the new version before sending.", 409);
  }
  const seen = new Set(proposal.seen);
  const problems = noteProblems(ctx, user, seen, args.note, render, args.reportId);
  if (problems.length) throw new ActionError("note_problem", problems[0].message, 422, { problems });

  const approval = {
    id: newId("apr"),
    userId: user.id,
    proposalId: proposal.id,
    tool: proposal.tool,
    argsHash: hashOf(args),
    renderHash: render.hash,
    createdAt: new Date(ctx.now()).toISOString(),
    expiresAt: ctx.now() + ctx.approvalTtlMs,
    used: false,
  };
  ctx.store.get("approvals")[approval.id] = approval;
  ctx.store.save("approvals");
  proposal.status = "approved";
  proposal.approvalId = approval.id;
  ctx.store.save("proposals");
  return executeAction(ctx, { tool: proposal.tool, args, user, approvalId: approval.id, runId: proposal.runId, via: "approval", seen });
}

export function cancelProposal(ctx, user, id) {
  const proposal = loadProposal(ctx, user, id);
  if (proposal.status !== "pending") throw new ActionError("proposal_closed", "This request was already handled.", 409);
  proposal.status = "cancelled";
  ctx.store.save("proposals");
  logActivity(ctx, { actor: "person", onBehalfOf: user.name, userId: user.id, action: "share_report", risk: "external", target: targetOf(ctx, "share_report", proposal.args), allowedBy: null, result: "cancelled before approval; nothing sent" });
  return publicProposal(proposal);
}

// ---------- delayed send with undo (H5.1) and the send-time check (E2, S3, S5) ----------
export function undoShare(ctx, user, shareId) {
  const share = ctx.store.get("shares")[shareId];
  if (!share || share.userId !== user.id) throw new ActionError("unknown_share", "That email isn't yours or doesn't exist.", 404);
  if (share.status !== "scheduled") throw new ActionError("too_late", share.status === "sent" ? "It has already been sent and can't be taken back." : "This email isn't waiting to send.", 409);
  if (ctx.now() >= share.sendAt) {
    processDueShares(ctx);
    throw new ActionError("too_late", "The undo window has closed.", 409);
  }
  share.status = "cancelled";
  share.cancelledAt = new Date(ctx.now()).toISOString();
  ctx.store.save("shares");
  logActivity(ctx, { actor: "person", onBehalfOf: user.name, userId: user.id, action: "share_report", risk: "external", target: targetOf(ctx, "share_report", share.args), allowedBy: `approval ${share.approvalId}`, result: "undone; nothing sent" });
  return publicShare(share);
}

export function processDueShares(ctx) {
  const shares = ctx.store.get("shares");
  const users = ctx.store.get("users").users;
  for (const share of Object.values(shares)) {
    if (share.status !== "scheduled" || ctx.now() < share.sendAt) continue;
    const user = users.find((u) => u.id === share.userId);
    const block = (status, reason, message) => {
      share.status = status;
      share.reason = reason;
      share.message = message;
      ctx.store.save("shares");
      logActivity(ctx, { actor: "AI copilot", onBehalfOf: user?.name, userId: share.userId, action: "share_report", risk: "external", target: targetOf(ctx, "share_report", share.args), allowedBy: `approval ${share.approvalId}`, result: `not sent: ${reason}` });
    };
    if (ctx.store.get("control").paused) {
      block("held", "paused", "Not sent: AI actions were paused by an admin.");
      continue;
    }
    const report = ctx.store.get("reports")[share.args.reportId];
    if (!report || report.trashed) {
      block("blocked", "report_deleted", "Not sent: the report was deleted before it went out.");
      continue;
    }
    let render;
    try {
      validateShareArgs(ctx, user, share.args, null, { allowNote: true });
      render = renderFor(ctx, user, share.args);
    } catch (e) {
      block("blocked", e.code, `Not sent: ${e.message}`);
      continue;
    }
    if (render.hash !== share.hash) {
      block("blocked", "changed", "Not sent: the report changed after you approved it. Review the new version and approve again.");
      continue;
    }
    const problems = noteProblems(ctx, user, new Set(share.seen), share.args.note, render, share.args.reportId);
    if (problems.length) {
      block("blocked", "note_problem", `Not sent: ${problems[0].message}`);
      continue;
    }
    const outbox = ctx.store.get("outbox");
    try {
      for (const email of share.emails) {
        const key = `${share.id}:${email.to.contactId}`; // idempotency key: a retry never sends twice
        if (outbox.some((o) => o.key === key)) continue;
        ctx.mailer.send(email);
        outbox.push({ key, shareId: share.id, sentAt: new Date(ctx.now()).toISOString(), ...email });
        ctx.store.save("outbox");
      }
    } catch (e) {
      ctx.log(`[mailer] ${e.message}`);
      const sent = outbox.filter((o) => o.shareId === share.id).map((o) => o.to.name);
      block("failed", "mail_failed", sent.length ? `Sent to ${sent.join(", ")} only. The rest didn't go out because the mail service failed.` : "Not sent: the mail service didn't accept it. Nothing went out.");
      continue;
    }
    share.status = "sent";
    share.sentAt = new Date(ctx.now()).toISOString();
    ctx.store.save("shares");
    logActivity(ctx, { actor: "AI copilot", onBehalfOf: user.name, userId: user.id, action: "share_report", risk: "external", target: targetOf(ctx, "share_report", share.args), allowedBy: `approval ${share.approvalId}`, result: "sent (fake outbox, nothing really leaves)" });
  }
}

export function publicShare(share) {
  return { id: share.id, status: share.status, sendAt: share.sendAt, reason: share.reason ?? null, message: share.message ?? null, recipients: share.emails.map((e) => e.to.name), sentAt: share.sentAt ?? null };
}
export function publicProposal(p) {
  return { id: p.id, status: p.status, expiresAt: p.expiresAt, args: p.args };
}

// ---------- person actions on reports (no AI involved) ----------
export function trashReport(ctx, user, id, why = "deleted") {
  const report = ownReport(ctx, user, id);
  report.trashed = true;
  report.trashedAt = new Date(ctx.now()).toISOString();
  ctx.store.save("reports");
  logActivity(ctx, { actor: "person", onBehalfOf: user.name, userId: user.id, action: why === "undo" ? "undo save_report" : "delete_report", risk: "reversible", target: `"${reportTitle(report)}"`, allowedBy: "person", result: "moved to Deleted reports" });
  return report;
}
export function restoreReport(ctx, user, id) {
  const report = ownReport(ctx, user, id);
  report.trashed = false;
  ctx.store.save("reports");
  logActivity(ctx, { actor: "person", onBehalfOf: user.name, userId: user.id, action: "restore_report", risk: "reversible", target: `"${reportTitle(report)}"`, allowedBy: "person", result: "restored" });
  return report;
}
export function renameReport(ctx, user, id, title) {
  const report = ownReport(ctx, user, id);
  if (typeof title !== "string" || title.length > 120) throw new ActionError("bad_title", "Titles are text up to 120 characters.");
  report.titleOverride = title.trim() || null; // a person's title sticks; nothing the AI does overwrites it
  ctx.store.save("reports");
  logActivity(ctx, { actor: "person", onBehalfOf: user.name, userId: user.id, action: "rename_report", risk: "reversible", target: `"${reportTitle(report)}"`, allowedBy: "person", result: "renamed" });
  return report;
}

export { renderReport };
