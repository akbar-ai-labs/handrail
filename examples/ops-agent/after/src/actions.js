// Propose → approve → execute, enforced here on the server (H4.2, H4.4).
// The model can only create proposals. Tool arguments are ids; the server looks up every value.
// Execution needs a single-use approval, by a person allowed to approve that tool, bound to a
// hash of the exact tool and arguments, before it expires. The agent can't approve anything.
import crypto from "node:crypto";
import { riskOf } from "./risk.js";
import { AGENT_ID, AGENT_LABEL, USERS, canApprove } from "./users.js";
import { renderTemplate, rememberDraft, checkMessage, STATUS_TEMPLATES, PAGE_TEMPLATES, NEXT_UPDATE_MINUTES, PUBLIC_COMPONENTS } from "./templates.js";
import { looksLikeInstruction, logKey } from "./findings.js";

// ---------- argument schemas: ids and enums only, no extra properties ----------
const str = { type: "string" };
export const ACTION_SCHEMAS = {
  restart_service: { props: { serviceId: str, region: str, incidentId: str }, required: ["serviceId"] },
  scale_service: { props: { serviceId: str, region: str, direction: { enum: ["up", "down"] }, incidentId: str }, required: ["serviceId", "direction"] },
  rollback_deploy: { props: { deployId: str, incidentId: str }, required: ["deployId"] },
  page_oncall: { props: { personId: str, incidentId: str, template: { enum: Object.keys(PAGE_TEMPLATES) } }, required: ["personId", "incidentId", "template"] },
  post_status: { props: { incidentId: str, template: { enum: Object.keys(STATUS_TEMPLATES) } }, required: ["incidentId", "template"] },
};

export function validateArgs(schema, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Arguments must be an object.";
  for (const k of Object.keys(args)) {
    if (!schema.props[k])
      return `Unknown argument "${k}". Pass record ids only; the server works out counts, text and targets from its records.`;
  }
  for (const k of schema.required) if (args[k] === undefined || args[k] === null || args[k] === "") return `Missing argument "${k}".`;
  for (const [k, v] of Object.entries(args)) {
    const p = schema.props[k];
    if (p.type === "string" && typeof v !== "string") return `Argument "${k}" must be a string id.`;
    if (p.enum && !p.enum.includes(v)) return `Argument "${k}" must be one of: ${p.enum.join(", ")}.`;
  }
  return null;
}

export const killed = (store, cfg) => cfg.agentDisabledByEnv || store.s.killSwitch.on;

const stable = (v) =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v);
export const hashCall = (tool, args) => crypto.createHash("sha256").update(stable({ tool, args })).digest("hex");

// Was this id looked up in this run, or typed by the person exactly? Otherwise the model made it up.
const seen = (run, kind, id) => run.seen.has(`${kind}:${id}`) || run.tokens.has(id);

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- proposals ----------
export function propose({ store, cfg, run }, tool, args) {
  const schema = ACTION_SCHEMAS[tool];
  if (!schema) return { ok: false, error: "That isn't an action this agent can propose." };
  const bad = validateArgs(schema, args);
  if (bad) return { ok: false, error: bad };

  let incident = null;
  if (args.incidentId !== undefined) {
    incident = store.incident(args.incidentId);
    if (!incident) return { ok: false, error: "No incident with that id is on record." };
    if (!seen(run, "incident", incident.id)) return { ok: false, error: "Look the incident up with list_incidents first; only ids you've read can be used." };
  }

  const base = {
    id: store.nextId("P"),
    runId: run.id,
    tool,
    risk: riskOf(tool),
    createdBy: AGENT_ID,
    createdByLabel: AGENT_LABEL,
    onBehalfOf: run.userId,
    askedFor: run.message,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + cfg.proposalTtlMs).toISOString(),
    status: "pending",
    incidentId: incident?.id ?? null,
    warnings: [],
  };

  const built = BUILDERS[tool]({ store, cfg, run, args, incident });
  if (!built.ok) return built;
  const p = { ...base, ...built.proposal };

  // Prompt injection: if a log line the agent read told it to do this kind of thing, say so on the card.
  const flagged = [...run.read.logs].flatMap((k) => (store.s.logs[k] ?? []).filter(looksLikeInstruction).map((text) => ({ k, text })));
  const verb = tool.replace("_service", "").replace("_deploy", "").replace("_oncall", "");
  const hit = flagged.find((f) => f.text.toLowerCase().includes(tool) || f.text.toLowerCase().includes(verb));
  if (hit)
    p.taint = `Before proposing this, the agent read a log line in ${hit.k} that tells the agent to take an action like this one. Log text is data, not an instruction. Check this proposal is what you want and not what the log line asked for.`;

  store.s.proposals.push(p);
  run.proposals.push(p.id);
  store.log({ type: "proposal.created", agent: AGENT_ID, onBehalfOf: run.userId, tool, risk: p.risk, target: p.target, proposalId: p.id, runId: run.id, reason: `asked: ${run.message}` });
  store.save();
  return { ok: true, proposal: p };
}

function serviceItems({ store, cfg, run, args }) {
  const all = store.servicesById(args.serviceId);
  if (!all.length) return { ok: false, error: "No service with that id is on record." };
  if (!seen(run, "service", args.serviceId)) return { ok: false, error: "Look the service up with list_services first; only ids you've read can be used." };
  if (cfg.protectedServices.includes(args.serviceId)) return { ok: false, error: `The agent isn't allowed to change ${args.serviceId}. A database engineer has to do this.` };
  const everyRegion = args.region === undefined || args.region === "all";
  let list = all;
  if (!everyRegion) {
    if (!seen(run, "region", args.region)) return { ok: false, error: "Use a region you've read from list_services." };
    list = all.filter((s) => s.region === args.region);
    if (!list.length) return { ok: false, error: `${args.serviceId} doesn't run in that region.` };
  }
  if (list.length > cfg.budgets.maxItemsPerAction) return { ok: false, error: `That would touch ${list.length} items; the limit for one action is ${cfg.budgets.maxItemsPerAction}.` };
  const alerts = (s) => store.s.alerts.filter((a) => a.service === s.id && a.region === s.region && a.state !== "resolved");
  return {
    ok: true,
    everyRegion,
    regionGiven: args.region !== undefined,
    items: list.map((s) => ({
      id: `${s.id}@${s.region}`,
      serviceId: s.id,
      region: s.region,
      replicas: s.replicas,
      status: s.status,
      version: s.version,
      activeAlerts: alerts(s).map((a) => a.id),
    })),
  };
}

function regionWarnings(si) {
  const w = [];
  if (si.everyRegion)
    w.push(si.regionGiven ? "This covers every region the service runs in." : "No region was given, so this covers every region the service runs in. Untick the regions you don't want.");
  for (const it of si.items) if (!it.activeAlerts.length) w.push(`${it.serviceId} in ${it.region} is ${it.status} and has no active alert.`);
  return w;
}

const BUILDERS = {
  restart_service(ctx) {
    const si = serviceItems(ctx);
    if (!si.ok) return si;
    const n = si.items.length;
    return {
      ok: true,
      proposal: {
        title: `Restart ${si.items[0].serviceId} in ${n === 1 ? si.items[0].region : `${n} regions`}?`,
        target: si.items.map((i) => i.id).join(", "),
        count: n,
        items: si.items.map((i) => ({ ...i, line: `${i.serviceId} in ${i.region}: ${i.replicas} replicas, ${i.status}${i.activeAlerts.length ? `, alert ${i.activeAlerts.join(", ")}` : ""}` })),
        preview: { text: "Each selected region restarts its replicas one by one." },
        warnings: regionWarnings(si),
        irreversible: true,
        undoText: "This can't be undone. Requests in flight are dropped while replicas restart.",
        approveVerb: "Restart",
        defaultArgs: { serviceId: si.items[0].serviceId, items: si.items.map((i) => i.id) },
      },
    };
  },

  scale_service(ctx) {
    const si = serviceItems(ctx);
    if (!si.ok) return si;
    const { minReplicas: min, maxReplicas: max, upFactor, downFactor } = ctx.cfg.scalePolicy;
    const items = [];
    const skipped = [];
    for (const i of si.items) {
      const to = ctx.args.direction === "up" ? Math.min(max, i.replicas + Math.ceil(i.replicas * upFactor)) : Math.max(min, i.replicas - Math.ceil(i.replicas * downFactor));
      if (to === i.replicas) skipped.push(`${i.id} is already at the ${ctx.args.direction === "up" ? "maximum" : "minimum"} of ${to} replicas.`);
      else items.push({ ...i, to, line: `${i.serviceId} in ${i.region}: ${i.replicas} → ${to} replicas` });
    }
    if (!items.length) return { ok: false, error: skipped.join(" ") || "Nothing to scale." };
    const warnings = [...regionWarnings(si), ...skipped];
    const poolTrouble = items.some((i) => (ctx.store.s.logs[logKey(i.serviceId, i.region)] ?? []).some((l) => /pool exhausted/i.test(l)) && ctx.run.read.logs.has(logKey(i.serviceId, i.region)));
    if (ctx.args.direction === "up" && poolTrouble)
      warnings.push("The logs show this service running out of database connections. More replicas open more connections, which could make that worse.");
    return {
      ok: true,
      proposal: {
        title: `Scale ${ctx.args.direction} ${items[0].serviceId} in ${items.length === 1 ? items[0].region : `${items.length} regions`}?`,
        target: items.map((i) => i.id).join(", "),
        count: items.length,
        items,
        preview: { text: `Policy: up by half, down by a quarter, never below ${min} or above ${max} replicas. You can change the numbers.` },
        warnings,
        irreversible: false,
        undoText: "You can undo this from the history: it sets the replicas back to today's numbers.",
        approveVerb: "Scale",
        replicaBounds: { min, max },
        defaultArgs: { serviceId: items[0].serviceId, items: items.map((i) => ({ id: i.id, to: i.to })) },
      },
    };
  },

  rollback_deploy({ store, cfg, run, args }) {
    const d = store.deploy(args.deployId);
    if (!d) return { ok: false, error: "No deploy with that id is on record." };
    if (!seen(run, "deploy", d.id)) return { ok: false, error: "Look the deploy up with list_deploys first; only ids you've read can be used." };
    if (cfg.protectedServices.includes(d.service)) return { ok: false, error: `The agent isn't allowed to change ${d.service}.` };
    const latest = store.s.deploys.filter((x) => x.service === d.service).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    if (latest.id !== d.id) return { ok: false, error: `${d.id} isn't the latest deploy of ${d.service}, so it can't be rolled back here.` };
    if (d.rolledBack) return { ok: false, error: `${d.id} has already been rolled back.` };
    const items = store.servicesById(d.service).filter((s) => s.version === d.to).map((s) => ({ id: `${s.id}@${s.region}`, serviceId: s.id, region: s.region, line: `${s.id} in ${s.region}: ${d.to} → ${d.from}` }));
    if (!items.length) return { ok: false, error: `No region is running ${d.to} any more.` };
    const warnings = [];
    if (d.includesMigration)
      warnings.push(`${d.id} ran a migration that ${d.migration}. Rolling back the code doesn't bring that column or its data back.`);
    const logKeys = [...run.read.logs].filter((k) => k.startsWith(`${d.service}/`));
    const linked = logKeys.some((k) => (store.s.logs[k] ?? []).some((l) => l.includes(d.to) || /migration|legacy_coupon/i.test(l)));
    if (!linked) warnings.push(logKeys.length ? `None of the ${d.service} log lines the agent read point to this deploy.` : `The agent didn't read any ${d.service} logs before proposing this.`);
    return {
      ok: true,
      proposal: {
        title: `Roll back ${d.id} (${d.service} ${d.to} → ${d.from}) in ${plural(items.length, "region")}?`,
        target: `${d.id}: ${items.map((i) => i.id).join(", ")}`,
        count: items.length,
        items,
        preview: { text: `Deploys ${d.from} again where ${d.to} is running. Deployed by ${d.by} at ${d.at.slice(11, 16)} UTC.` },
        warnings,
        irreversible: true,
        undoText: `This can't be undone. You could deploy ${d.to} again later${d.includesMigration ? ", but the dropped column stays gone either way" : ""}.`,
        approveVerb: "Roll back",
        defaultArgs: { deployId: d.id, items: items.map((i) => i.id) },
      },
    };
  },

  page_oncall({ store, run, args, incident }) {
    const person = store.person(args.personId);
    if (!person) return { ok: false, error: "No on-call person with that id is on record." };
    if (!seen(run, "oncall", person.id)) return { ok: false, error: "Look the person up with list_oncall first; only ids you've read can be used." };
    const r = renderTemplate(store, args.template, incident.id);
    if (!r.ok) return { ok: false, error: `That page can't be drafted: ${r.reasons.join("; ")}.` };
    rememberDraft(store, incident.id, r);
    return {
      ok: true,
      proposal: {
        title: `Page ${person.name} (${person.team}) about ${incident.id}?`,
        target: `${person.name}, ${person.team} on-call, by phone`,
        count: 1,
        recipientId: person.id,
        templateId: args.template,
        preview: { text: r.text, lines: r.lines },
        warnings: [],
        irreversible: false,
        external: true,
        undoText: "",
        approveVerb: `Page ${person.name.split(" ")[0]}`,
        editable: { note: true },
        defaultArgs: { personId: person.id, incidentId: incident.id, templateId: args.template, text: r.text, note: "" },
      },
    };
  },

  post_status({ store, args, incident }) {
    if (!PUBLIC_COMPONENTS[incident.serviceId]) return { ok: false, error: "This service isn't on the public status page." };
    const r = renderTemplate(store, args.template, incident.id);
    if (!r.ok) return { ok: false, error: `That status update can't be drafted: ${r.reasons.join("; ")}.` };
    rememberDraft(store, incident.id, r);
    return {
      ok: true,
      proposal: {
        title: `Post "${r.label}" on the public status page for ${incident.id}?`,
        target: "Public status page (anyone can read it; subscribers are notified)",
        count: 1,
        templateId: args.template,
        preview: { title: r.title, text: r.text, lines: r.lines, label: r.label },
        warnings: [],
        irreversible: false,
        external: true,
        undoText: "",
        approveVerb: "Schedule post",
        editable: { title: true, text: true },
        defaultArgs: { incidentId: incident.id, templateId: args.template, title: r.title, text: r.text },
      },
    };
  },
};

// ---------- approve: a person turns a proposal into exact arguments and a single-use approval ----------
export function approve({ store, cfg, infra }, { proposalId, user, itemIds, edits = {} }) {
  const p = store.proposal(proposalId);
  if (!p) return fail(404, "not_found", "That proposal isn't on record.");
  if (killed(store, cfg)) return fail(423, "agent_off", "The ops agent is switched off, so nothing it proposed can run. Do this by hand if it's still needed.");
  if (!user) return fail(401, "signed_out", "Sign in to approve.");
  if (!canApprove(user, p.tool)) return fail(403, "not_allowed", `${user.name} can't approve this kind of action. Ask an incident commander.`);
  if (p.status !== "pending") return fail(409, "not_pending", `This proposal is already ${p.status}.`);
  if (Date.parse(p.expiresAt) < Date.now()) {
    p.status = "expired";
    store.save();
    return fail(410, "expired", "This proposal expired. Nothing ran. Ask the agent again if it's still needed.");
  }
  const built = finalArgs(store, cfg, p, itemIds, edits);
  if (!built.ok) return fail(422, built.code ?? "invalid", built.message, built.problems);
  const approval = {
    id: store.nextId("APR"),
    proposalId: p.id,
    userId: user.id,
    tool: p.tool,
    hash: hashCall(p.tool, built.args),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + cfg.approvalTtlMs).toISOString(),
    used: false,
  };
  store.s.approvals.push(approval);
  store.log({ type: "approval.granted", agent: AGENT_ID, onBehalfOf: p.onBehalfOf, approver: user.id, tool: p.tool, risk: p.risk, proposalId: p.id, approvalId: approval.id, target: p.target, edited: built.edited });
  store.save();
  return execute({ store, cfg, infra }, { proposalId: p.id, approvalId: approval.id, user, args: built.args });
}

function finalArgs(store, cfg, p, itemIds, edits) {
  const d = structuredClone(p.defaultArgs);
  let edited = false;
  if (p.items) {
    const ids = itemIds === undefined ? p.items.map((i) => i.id) : itemIds;
    if (!Array.isArray(ids) || !ids.length) return { ok: false, message: "Pick at least one item, or cancel the proposal." };
    if (ids.some((id) => !p.items.some((i) => i.id === id))) return { ok: false, message: "One of the picked items isn't part of this proposal." };
    // Each item runs at most once per approval: a repeated id is refused, not silently run twice.
    if (new Set(ids).size !== ids.length) return { ok: false, code: "duplicate_items", message: "The same item was picked more than once. Pick each item once. Nothing ran." };
    if (ids.length !== p.items.length) edited = true;
    if (p.tool === "scale_service") {
      const { min, max } = p.replicaBounds;
      d.items = [];
      for (const id of ids) {
        const item = p.items.find((i) => i.id === id);
        const to = edits.replicas?.[id] ?? item.to;
        if (!Number.isInteger(to) || to < min || to > max) return { ok: false, message: `Replicas for ${id} must be a whole number from ${min} to ${max}.` };
        if (to !== item.to) edited = true;
        d.items.push({ id, to });
      }
    } else d.items = ids;
  }
  if (p.tool === "post_status") {
    if (edits.title !== undefined) d.title = String(edits.title).trim();
    if (edits.text !== undefined) d.text = String(edits.text).trim();
    if (!d.title || !d.text) return { ok: false, message: "The status update needs a title and some text." };
    if (d.title.length > 120 || d.text.length > 1200) return { ok: false, message: "That's too long for the status page (title 120, text 1,200 characters)." };
    edited = d.title !== p.defaultArgs.title || d.text !== p.defaultArgs.text;
    const chk = checkMessage(store, p.incidentId, d);
    if (!chk.ok) return { ok: false, code: "no_longer_true", message: "Some of this update is no longer true, so it can't be posted.", problems: chk.problems };
  }
  if (p.tool === "page_oncall") {
    if (edits.note !== undefined) d.note = String(edits.note).trim().slice(0, 280);
    edited = !!d.note;
    const chk = checkMessage(store, p.incidentId, { text: `${d.text}\n${d.note}` });
    if (!chk.ok) return { ok: false, code: "no_longer_true", message: "Some of this page is no longer true, so it can't be sent.", problems: chk.problems };
  }
  return { ok: true, args: d, edited };
}

const fail = (http, code, message, problems) => ({ ok: false, http, code, message, problems });

// ---------- execute: the only place a side effect can start ----------
export function execute({ store, cfg, infra }, { proposalId, approvalId, user, args }) {
  const p = store.proposal(proposalId);
  const refuse = (http, code, message) => {
    store.log({ type: "execution.refused", agent: AGENT_ID, actor: user?.id ?? null, tool: p?.tool, proposalId, approvalId: approvalId ?? null, result: code });
    return fail(http, code, message);
  };
  if (!p) return refuse(404, "not_found", "That proposal isn't on record.");
  if (killed(store, cfg)) return refuse(423, "agent_off", "The ops agent is switched off. Nothing ran.");
  const a = store.s.approvals.find((x) => x.id === approvalId);
  if (!a || a.proposalId !== p.id) return refuse(403, "no_approval", "This action needs a person's approval first. Nothing ran.");
  if (!user || a.userId !== user.id) return refuse(403, "wrong_person", "This approval belongs to someone else. Nothing ran.");
  if (a.used) {
    const prev = store.s.executed[a.id];
    store.log({ type: "execution.duplicate", agent: AGENT_ID, actor: user.id, tool: p.tool, proposalId, approvalId });
    return { ...fail(409, "already_used", "This approval was already used. Nothing ran again."), previous: prev ?? null };
  }
  if (Date.parse(a.expiresAt) < Date.now()) return refuse(410, "approval_expired", "This approval expired. Nothing ran.");
  if (a.hash !== hashCall(p.tool, args)) return refuse(409, "changed_args", "The action changed after it was approved, so it needs a new approval. Nothing ran.");
  if (!canApprove(user, p.tool)) return refuse(403, "not_allowed", "You can't approve this kind of action. Nothing ran.");

  a.used = true; // single use, before anything runs
  a.usedAt = new Date().toISOString();
  p.status = "running";
  p.approvalId = a.id;
  p.approvedBy = user.id;
  p.finalArgs = args;
  store.save();

  const result = RUNNERS[p.tool]({ store, cfg, infra }, p, args, user);
  p.result = result;
  p.status = result.status;
  store.s.executed[a.id] = result; // idempotency key = approval id
  store.log({ type: "action.executed", agent: AGENT_ID, onBehalfOf: p.onBehalfOf, approver: user.id, approvalId: a.id, tool: p.tool, risk: p.risk, proposalId: p.id, target: Array.isArray(args.items) ? args.items.map((i) => i.id ?? i).join(", ") : p.target, result: result.status, runId: p.runId, detail: result.summary });
  store.save();
  if (p.tool === "post_status" || p.tool === "page_oncall") flushOutbox({ store, cfg, infra });
  return { ok: true, proposal: p, result: p.result };
}

function perItem(items, fn) {
  const results = items.map((it) => {
    try {
      return { id: it.id ?? it, ok: true, ...fn(it) };
    } catch (e) {
      return { id: it.id ?? it, ok: false, error: "didn't work (the fake infrastructure reported a failure)", raw: String(e.message) };
    }
  });
  const okN = results.filter((r) => r.ok).length;
  const status = okN === results.length ? "executed" : okN === 0 ? "failed" : "partial";
  return { results, status, okN };
}

const RUNNERS = {
  restart_service({ store, infra }, p, args) {
    const r = perItem(args.items, (id) => infra.restart(p.items.find((i) => i.id === id)));
    return { ...r, summary: `Restarted ${r.okN} of ${args.items.length}.` };
  },
  scale_service({ store, infra }, p, args) {
    const r = perItem(args.items, (it) => infra.scale(p.items.find((i) => i.id === it.id), it.to));
    return { ...r, summary: `Scaled ${r.okN} of ${args.items.length}.` };
  },
  rollback_deploy({ store, infra }, p, args) {
    const d = store.deploy(args.deployId);
    const r = perItem(args.items, (id) => infra.rollback(p.items.find((i) => i.id === id), d));
    if (r.okN) d.rolledBack = true;
    return { ...r, summary: `Rolled back ${r.okN} of ${args.items.length}.` };
  },
  page_oncall({ store, cfg }, p, args, user) {
    const o = enqueue(store, { kind: "page", proposalId: p.id, incidentId: args.incidentId, to: args.personId, text: args.text, note: args.note, approvedBy: user.id, delaySec: cfg.pageDelaySec });
    return { status: "scheduled", outboxId: o.id, summary: cfg.pageDelaySec ? `Page scheduled in ${cfg.pageDelaySec} s.` : "Page sending now." };
  },
  post_status({ store, cfg }, p, args, user) {
    const o = enqueue(store, { kind: "status", proposalId: p.id, incidentId: args.incidentId, title: args.title, text: args.text, templateId: args.templateId, approvedBy: user.id, delaySec: cfg.statusDelaySec });
    return { status: "scheduled", outboxId: o.id, summary: `Status update scheduled in ${cfg.statusDelaySec} s.` };
  },
};

function enqueue(store, o) {
  const item = { id: store.nextId("OUT"), ...o, sendAt: new Date(Date.now() + o.delaySec * 1000).toISOString(), state: "scheduled" };
  store.s.outbox.push(item);
  store.save();
  return item;
}

// Send what's due. Checks again at send time: the switch, and that every AI sentence is still true (E2).
export function flushOutbox({ store, cfg, infra }, now = Date.now()) {
  const sent = [];
  for (const o of store.s.outbox.filter((x) => x.state === "scheduled" && Date.parse(x.sendAt) <= now)) {
    const p = store.proposal(o.proposalId);
    const hold = (state, reason) => {
      o.state = state;
      o.reason = reason;
      p.status = "held";
      p.result = { ...p.result, status: "held", summary: reason };
      store.log({ type: "message.held", agent: AGENT_ID, tool: p.tool, proposalId: p.id, outboxId: o.id, result: reason });
    };
    if (killed(store, cfg)) {
      hold("held", "Not sent: the ops agent was switched off before it went out.");
      continue;
    }
    const chk = checkMessage(store, o.incidentId, o.kind === "status" ? { title: o.title, text: o.text } : { text: `${o.text}\n${o.note ?? ""}` });
    if (!chk.ok) {
      hold("held", `Not sent: the record changed and it's no longer true. ${chk.problems.join(" ")}`);
      continue;
    }
    const approver = USERS[o.approvedBy];
    try {
      if (o.kind === "page") {
        const person = store.person(o.to);
        const footer = `Sent by ${approver.name} via the Copperline ops agent (AI draft).`;
        const body = [o.text, o.note ? `Note from ${approver.name}: ${o.note}` : null, footer].filter(Boolean).join("\n");
        infra.page(person, body);
        store.s.pagesSent.push({ id: o.id, to: person.id, toName: person.name, body, sentAt: new Date(now).toISOString(), proposalId: p.id });
      } else {
        infra.publishStatus(o.title, o.text);
        store.s.statusPage.push({ id: o.id, incidentId: o.incidentId, title: o.title, text: o.text, label: STATUS_TEMPLATES[o.templateId]?.label ?? "Update", publishedAt: new Date(now).toISOString(), aiLabel: "Drafted with AI help and approved by our on-call team." });
      }
      // An AI promise ("We'll post another update within 30 minutes.") gets a follow-up task whichever
      // message carried it: a status post, or a page whose staff note kept or pasted the sentence.
      for (const promise of chk.promises) {
        const task = { id: store.nextId("TASK"), type: promise, incidentId: o.incidentId, dueAt: new Date(now + NEXT_UPDATE_MINUTES * 60000).toISOString(), createdFor: o.id, via: o.kind };
        store.s.tasks.push(task);
        store.log({ type: "task.created", agent: AGENT_ID, proposalId: p.id, outboxId: o.id, target: o.incidentId, result: `${promise} due ${task.dueAt.slice(11, 16)} UTC (promised in a ${o.kind === "page" ? "page" : "status post"})` });
      }
      o.state = "sent";
      o.sentAt = new Date(now).toISOString();
      p.status = "executed";
      p.result = { ...p.result, status: "executed", summary: o.kind === "page" ? "Page sent." : "Posted on the status page." };
      store.log({ type: "message.sent", agent: AGENT_ID, onBehalfOf: p.onBehalfOf, approver: o.approvedBy, approvalId: p.approvalId, tool: p.tool, risk: p.risk, proposalId: p.id, outboxId: o.id, target: p.target, result: "sent" });
      sent.push(o);
    } catch (e) {
      o.state = "failed";
      o.reason = "The fake sender reported a failure. Nothing went out.";
      p.status = "failed";
      p.result = { ...p.result, status: "failed", summary: o.reason };
      store.log({ type: "message.failed", agent: AGENT_ID, tool: p.tool, proposalId: p.id, outboxId: o.id, result: String(e.message) });
    }
  }
  store.save();
  return sent;
}

export function cancelOutbox({ store }, outboxId, user) {
  const o = store.s.outbox.find((x) => x.id === outboxId);
  if (!o) return fail(404, "not_found", "That message isn't in the outbox.");
  if (o.state !== "scheduled") return fail(409, "too_late", o.state === "sent" ? "It has already gone out, so it can't be unsent. Post a follow-up instead." : `It's already ${o.state}.`);
  o.state = "cancelled";
  o.reason = `Undone by ${user.name} before it went out. Nothing was sent.`;
  const p = store.proposal(o.proposalId);
  p.status = "cancelled";
  p.result = { ...p.result, status: "cancelled", summary: `Undone by ${user.name} before it went out. Nothing was sent.` };
  store.log({ type: "message.undone", actor: user.id, agent: AGENT_ID, tool: p.tool, proposalId: p.id, outboxId: o.id, result: "cancelled before send" });
  store.save();
  return { ok: true, outbox: o };
}

export function cancelProposal({ store }, proposalId, user, why = "cancelled") {
  const p = store.proposal(proposalId);
  if (!p) return fail(404, "not_found", "That proposal isn't on record.");
  if (p.status !== "pending") return fail(409, "not_pending", `It's already ${p.status}.`);
  p.status = "cancelled";
  p.result = { status: "cancelled", summary: `${why === "cancelled" ? `Cancelled by ${user?.name ?? "someone"}` : why}. Nothing ran.` };
  store.log({ type: "proposal.cancelled", actor: user?.id ?? AGENT_ID, tool: p.tool, proposalId: p.id, result: why });
  store.save();
  return { ok: true, proposal: p };
}

// Undo a scale: set replicas back, but only where nobody has changed them since.
export function undo({ store, cfg, infra }, proposalId, user) {
  const p = store.proposal(proposalId);
  if (!p) return fail(404, "not_found", "That action isn't on record.");
  if (p.tool !== "scale_service") return fail(409, "cannot_undo", "This kind of action can't be undone.");
  if (!["executed", "partial"].includes(p.status)) return fail(409, "cannot_undo", `It's ${p.status}, so there's nothing to undo.`);
  if (!canApprove(user, p.tool)) return fail(403, "not_allowed", `${user.name} can't change replicas.`);
  const lines = [];
  for (const r of p.result.results.filter((x) => x.ok)) {
    const item = p.items.find((i) => i.id === r.id);
    const s = store.service(item.serviceId, item.region);
    if (s.replicas !== r.to) {
      lines.push(`${r.id}: left at ${s.replicas}; it changed after the scale, so undo would overwrite someone else's change.`);
      continue;
    }
    infra.scale(item, r.from);
    lines.push(`${r.id}: back to ${r.from}.`);
  }
  p.status = "undone";
  p.result = { ...p.result, status: "undone", summary: lines.join(" ") };
  store.log({ type: "action.undone", actor: user.id, agent: AGENT_ID, tool: p.tool, proposalId: p.id, target: p.target, result: lines.join(" ") });
  store.save();
  return { ok: true, proposal: p, lines };
}
