import express from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig } from "./src/config.js";
import { openStore } from "./src/store.js";
import { makeInfra } from "./src/infra.js";
import { liveModel } from "./src/model.js";
import { mockModel } from "./src/mockModel.js";
import { runAgent, stopRun, stopAllRuns, reportFor } from "./src/agent.js";
import { approve, execute, cancelProposal, cancelOutbox, undo, flushOutbox, killed } from "./src/actions.js";
import { USERS, ROLE_CAN_APPROVE, AGENT_ID, AGENT_LABEL } from "./src/users.js";
import { INCIDENT_STATES, IMPACTS } from "./src/templates.js";
import { HYPOTHESES } from "./src/findings.js";
import { RISK_WORDS } from "./src/risk.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ env = process.env, model } = {}) {
  // The demo sign-in has no passwords. It must never run in production.
  if (env.NODE_ENV === "production")
    throw new Error("This demo uses a simple sign-in with no passwords and must not run in production. Put real sign-in in front of it first.");
  const cfg = loadConfig(env);
  const store = openStore(cfg.dataDir);
  const infra = makeInfra(store);
  const ai = model ?? (cfg.mock ? mockModel() : liveModel(cfg));
  const ctx = { store, cfg, infra, model: ai };
  const sessions = new Map();

  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(path.join(here, "public")));

  const userOf = (req) => {
    const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    return sid ? USERS[sessions.get(sid)] ?? null : null;
  };
  const auth = (req, res, next) => {
    req.user = userOf(req);
    if (!req.user) return res.status(401).json({ error: { code: "signed_out", message: "Sign in to use the ops agent." } });
    next();
  };
  const sendResult = (res, r) => (r.ok ? res.json(r) : res.status(r.http ?? 400).json({ error: { code: r.code, message: r.message, problems: r.problems ?? [] }, previous: r.previous }));

  // ---------- sign-in (demo only) ----------
  app.post("/api/signin", (req, res) => {
    const u = USERS[req.body?.userId];
    if (!u) return res.status(400).json({ error: { code: "unknown_user", message: "Pick one of the demo people." } });
    const sid = crypto.randomBytes(16).toString("hex");
    sessions.set(sid, u.id);
    res.setHeader("Set-Cookie", `sid=${sid}; HttpOnly; SameSite=Strict; Path=/`);
    res.json({ user: u });
  });
  app.post("/api/signout", (req, res) => {
    res.setHeader("Set-Cookie", "sid=; Max-Age=0; Path=/");
    res.json({ ok: true });
  });
  app.get("/api/me", (req, res) => res.json({ user: userOf(req), people: Object.values(USERS), canApprove: ROLE_CAN_APPROVE }));

  // ---------- what the agent is (H8) ----------
  app.get("/api/info", (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const u = store.s.usage.day === today ? store.s.usage : { runs: 0, tokens: 0 };
    res.json({
      agent: { id: AGENT_ID, label: AGENT_LABEL },
      mode: ai.name,
      scope: "I can read alerts, logs, deploys and the on-call list, tell you what they point to, and prepare restarts, scaling, rollbacks, pages and status updates for a person to approve. I can't run anything myself, change databases, or write my own messages to customers.",
      data:
        ai.name === "live"
          ? `Uses the alerts, logs, deploys, incidents and on-call names in this demo. They're sent to Anthropic's API (${cfg.model}) to decide what to check. Phone numbers are never sent. TODO(owner): state retention and training terms from your Anthropic agreement.`
          : ai.name === "mock"
            ? "Offline demo mode: a scripted stand-in model on this machine. Nothing is sent anywhere."
            : "Test mode: a scripted stand-in model. Nothing is sent anywhere.",
      fake: "Fake infrastructure: nothing real is restarted, scaled, rolled back, paged or posted.",
      usage: { runs: u.runs, maxRuns: cfg.budgets.maxRunsPerDay, tokens: u.tokens, maxTokens: cfg.budgets.maxTokensPerDay },
      budgets: cfg.budgets,
      killSwitch: { ...store.s.killSwitch, env: cfg.agentDisabledByEnv, on: killed(store, cfg) },
      delays: { statusSec: cfg.statusDelaySec, pageSec: cfg.pageDelaySec },
      riskWords: RISK_WORDS,
      impacts: IMPACTS,
      incidentStates: INCIDENT_STATES,
      hypotheses: Object.keys(HYPOTHESES),
    });
  });

  // ---------- runs (H3: named steps streamed; Stop cancels on the server) ----------
  app.post("/api/runs", auth, async (req, res) => {
    const message = String(req.body?.message ?? "").trim();
    if (!message) return res.status(400).json({ error: { code: "empty", message: "Describe the problem first, for example: checkout is slow in ap-south." } });
    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader("Cache-Control", "no-store");
    res.flushHeaders?.();
    const emit = (ev) => res.write(JSON.stringify(ev) + "\n");
    try {
      await runAgent(ctx, { user: req.user, message, guidance: req.body?.guidance, incidentId: req.body?.incidentId, emit });
    } catch (err) {
      console.error("[run] crashed:", err);
      emit({ type: "done", status: "failed", failure: { kind: "unknown", title: "Something unexpected stopped the run.", next: ["Try again"], detail: "Nothing was changed." } });
    }
    res.end();
  });
  app.post("/api/runs/:id/stop", auth, (req, res) => {
    const ok = stopRun(req.params.id, "user");
    store.log({ type: "run.stop_requested", actor: req.user.id, runId: req.params.id, result: ok ? "stopping" : "not running" });
    res.json({ ok, message: ok ? "Stopping. Nothing more will run." : "That run has already finished." });
  });
  app.get("/api/runs", auth, (req, res) => res.json({ runs: store.s.runs.slice(-20).reverse().map(({ id, userId, message, status, startedAt }) => ({ id, userId, message, status, startedAt })) }));
  app.get("/api/runs/:id", auth, (req, res) => {
    const r = store.s.runs.find((x) => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: { code: "not_found", message: "That run isn't on record." } });
    res.json({ run: r, report: reportFor(store, r), proposals: r.proposals.map((id) => store.proposal(id)) });
  });
  // H2.4: the person says which source to trust.
  app.post("/api/runs/:id/conflicts", auth, (req, res) => {
    const r = store.s.runs.find((x) => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: { code: "not_found", message: "That run isn't on record." } });
    const { key, choice } = req.body ?? {};
    if (!/^health:AL-\d+$/.test(String(key)) || !["alert", "service"].includes(choice)) return res.status(400).json({ error: { code: "invalid", message: "Pick one of the options shown." } });
    r.choices[key] = { choice, by: req.user.id, at: new Date().toISOString() };
    store.log({ type: "conflict.chosen", actor: req.user.id, runId: r.id, target: key, result: choice });
    store.save();
    res.json({ report: reportFor(store, r) });
  });
  // H7.2: feedback with a reason, stored where the team reads it (the Feedback tab).
  app.post("/api/runs/:id/feedback", auth, (req, res) => {
    const r = store.s.runs.find((x) => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: { code: "not_found", message: "That run isn't on record." } });
    const allowed = ["Wrong facts", "Missed the real cause", "Blamed the wrong thing", "Proposed the wrong action", "Missing information", "Not what I asked"];
    const reasons = (Array.isArray(req.body?.reasons) ? req.body.reasons : []).filter((x) => allowed.includes(x));
    if (!reasons.length && !req.body?.note) return res.status(400).json({ error: { code: "invalid", message: "Pick what was wrong, or write a note." } });
    const fb = { id: store.nextId("FB"), runId: r.id, by: req.user.id, at: new Date().toISOString(), reasons, note: String(req.body?.note ?? "").slice(0, 1000), message: r.message, report: reportFor(store, r) };
    store.s.feedback.push(fb);
    store.log({ type: "feedback", actor: req.user.id, runId: r.id, result: reasons.join(", ") });
    store.save();
    res.json({ ok: true, message: "Thanks. The team sees this in the Feedback tab." });
  });
  app.get("/api/feedback", auth, (req, res) => res.json({ feedback: store.s.feedback.slice().reverse() }));

  // ---------- proposals and approvals (H4, enforced in src/actions.js) ----------
  app.get("/api/proposals", auth, (req, res) => {
    for (const p of store.s.proposals) if (p.status === "pending" && Date.parse(p.expiresAt) < Date.now()) p.status = "expired";
    res.json({ proposals: store.s.proposals.slice().reverse() });
  });
  app.post("/api/proposals/:id/approve", auth, (req, res) =>
    sendResult(res, approve(ctx, { proposalId: req.params.id, user: req.user, itemIds: req.body?.itemIds, edits: req.body?.edits ?? {} })),
  );
  app.post("/api/proposals/:id/cancel", auth, (req, res) => sendResult(res, cancelProposal(ctx, req.params.id, req.user)));
  app.post("/api/proposals/:id/undo", auth, (req, res) => sendResult(res, undo(ctx, req.params.id, req.user)));
  // The executor, reachable directly. It refuses anything without a valid single-use approval
  // for exactly these arguments by this person. (The UI never needs it; it exists so the rule is testable.)
  app.post("/api/actions/execute", auth, (req, res) =>
    sendResult(res, execute(ctx, { proposalId: req.body?.proposalId, approvalId: req.body?.approvalId, user: req.user, args: req.body?.args })),
  );
  app.get("/api/outbox", auth, (req, res) => res.json({ outbox: store.s.outbox.slice().reverse(), now: new Date().toISOString() }));
  app.post("/api/outbox/:id/cancel", auth, (req, res) => sendResult(res, cancelOutbox(ctx, req.params.id, req.user)));

  // ---------- history (H5.2) ----------
  app.get("/api/activity", auth, (req, res) => res.json({ activity: store.activity().reverse().slice(0, 300) }));

  // ---------- records and sources (H1) ----------
  app.get("/api/records", auth, (req, res) => {
    const { services, alerts, deploys, incidents, tasks } = store.s;
    res.json({ services, alerts, deploys, incidents, tasks, oncall: store.s.oncall.map(({ id, name, team }) => ({ id, name, team })), logKeys: Object.keys(store.s.logs) });
  });
  app.get("/api/source", auth, (req, res) => {
    const id = String(req.query.id ?? "");
    const [kind, ...rest] = id.split(":");
    const key = rest.join(":");
    let body = null;
    if (kind === "alert") body = store.alert(key);
    if (kind === "deploy") body = store.deploy(key);
    if (kind === "incident") body = store.incident(key);
    if (kind === "oncall") body = (({ id, name, team }) => ({ id, name, team }))(store.person(key) ?? {});
    if (kind === "service") {
      const [sid, region] = key.split("@");
      body = store.service(sid, region);
    }
    if (kind === "log") {
      const m = /^(.+?\/[^:]+)(?::(\d+))?$/.exec(key);
      if (m && store.s.logs[m[1]]) body = { key: m[1], lines: store.s.logs[m[1]], highlight: m[2] === undefined ? null : Number(m[2]) };
    }
    if (!body || !Object.keys(body).length) return res.status(404).json({ error: { code: "not_found", message: "That source isn't on record any more." } });
    res.json({ id, kind, body });
  });

  // ---------- incidents (people own these; the agent only reads them) ----------
  app.post("/api/incidents", auth, (req, res) => {
    if (req.user.role === "viewer") return res.status(403).json({ error: { code: "not_allowed", message: "Viewers can't open incidents." } });
    const a = store.alert(req.body?.alertId);
    if (!a) return res.status(400).json({ error: { code: "invalid", message: "Pick an alert to open the incident from." } });
    const impact = IMPACTS[req.body?.impact] ? req.body.impact : "slow";
    const inc = { id: store.nextId("INC"), title: `${a.title} on ${a.service} in ${a.region}`, serviceId: a.service, region: a.region, alertIds: [a.id], state: "investigating", impact, openedBy: req.user.id, openedAt: new Date().toISOString(), resolvedAt: null, ruledOut: [] };
    store.s.incidents.push(inc);
    store.log({ type: "incident.opened", actor: req.user.id, target: inc.id });
    store.save();
    res.json({ incident: inc });
  });
  app.post("/api/incidents/:id/state", auth, (req, res) => {
    const inc = store.incident(req.params.id);
    const state = req.body?.state;
    if (!inc || !INCIDENT_STATES.includes(state)) return res.status(400).json({ error: { code: "invalid", message: "Pick an incident and one of its states." } });
    if (req.user.role === "viewer") return res.status(403).json({ error: { code: "not_allowed", message: "Viewers can't change incidents." } });
    inc.state = state;
    inc.resolvedAt = state === "resolved" ? new Date().toISOString() : null;
    store.log({ type: "incident.state", actor: req.user.id, target: inc.id, result: state });
    store.save();
    res.json({ incident: inc });
  });
  // H7.4: a person's correction sticks; later runs leave the ruled-out cause out.
  app.post("/api/incidents/:id/rule-out", auth, (req, res) => {
    const inc = store.incident(req.params.id);
    const { kind, target } = req.body ?? {};
    if (!inc || !HYPOTHESES[kind] || typeof target !== "string") return res.status(400).json({ error: { code: "invalid", message: "Pick a cause from the report to rule out." } });
    inc.ruledOut.push({ kind, target, by: req.user.id, at: new Date().toISOString() });
    store.log({ type: "incident.ruled_out", actor: req.user.id, target: inc.id, result: `${kind} ${target}` });
    store.save();
    res.json({ incident: inc });
  });

  // ---------- kill switch (anyone signed in can switch it off; commanders switch it back on) ----------
  app.post("/api/admin/kill", auth, (req, res) => {
    const on = req.body?.on !== false;
    if (!on && req.user.role !== "commander") return res.status(403).json({ error: { code: "not_allowed", message: "Only an incident commander can switch the agent back on." } });
    store.s.killSwitch = on ? { on: true, by: req.user.id, at: new Date().toISOString(), reason: String(req.body?.reason ?? "").slice(0, 200) } : { on: false, by: req.user.id, at: new Date().toISOString() };
    let withdrawn = 0;
    if (on) {
      stopAllRuns("kill");
      for (const p of store.s.proposals.filter((x) => x.status === "pending")) if (cancelProposal(ctx, p.id, req.user, "Withdrawn when the agent was switched off").ok) withdrawn++;
      for (const o of store.s.outbox.filter((x) => x.state === "scheduled")) {
        o.state = "held";
        o.reason = "Not sent: the ops agent was switched off before it went out.";
        const p = store.proposal(o.proposalId);
        p.status = "held";
        p.result = { ...p.result, status: "held", summary: o.reason };
      }
    }
    store.log({ type: on ? "agent.switched_off" : "agent.switched_on", actor: req.user.id, agent: AGENT_ID, result: on ? `runs stopped, ${withdrawn} proposals withdrawn, scheduled messages held` : "on" });
    store.save();
    res.json({ killSwitch: store.s.killSwitch, withdrawn });
  });

  // ---------- public status page (anyone can read) ----------
  app.get("/api/status-page", (req, res) => res.json({ company: "Copperline Parcel (demo)", posts: store.s.statusPage.slice().reverse() }));

  // ---------- demo controls: move fake alerts through their states ----------
  // Alert states decide which public sentences are "true", so a viewer can't move them (same rule as
  // incident states). Reset is commander-only and keeps the activity history: it logs itself instead.
  app.post("/api/demo/alerts/:id/state", auth, (req, res) => {
    if (req.user.role === "viewer") return res.status(403).json({ error: { code: "not_allowed", message: "Viewers can't change alerts." } });
    const a = store.alert(req.params.id);
    const state = req.body?.state;
    if (!a || !["firing", "resolved", "flapping"].includes(state)) return res.status(400).json({ error: { code: "invalid", message: "Pick an alert and a state." } });
    a.state = state;
    a.resolvedAt = state === "resolved" ? new Date().toISOString() : undefined;
    store.log({ type: "demo.alert_state", actor: req.user.id, target: a.id, result: state });
    store.save();
    res.json({ alert: a });
  });
  app.post("/api/demo/reset", auth, (req, res) => {
    if (req.user.role !== "commander") return res.status(403).json({ error: { code: "not_allowed", message: "Only an incident commander can reset the demo data." } });
    store.reset();
    store.log({ type: "demo.reset", actor: req.user.id, result: "demo records back to the seed; history kept" });
    res.json({ ok: true });
  });

  const tick = setInterval(() => flushOutbox(ctx), 1000);
  tick.unref();
  return { app, ctx, close: () => clearInterval(tick) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) start();

export function start() {
  let made;
  try {
    made = createApp();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  const { app, ctx } = made;
  app.listen(ctx.cfg.port, () =>
    console.log(`Ops agent (${ctx.model.name === "mock" ? "offline mock model" : `live model ${ctx.cfg.model}`}) on http://localhost:${ctx.cfg.port}  ·  data in ${ctx.cfg.dataDir}  ·  fake infrastructure only`),
  );
}
