import express from "express";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { openStore } from "./store.js";
import { dataView } from "./data.js";
import { runChat, createRunRegistry, SCOPE } from "./runner.js";
import { renderReport, reportTitle, GREETINGS, CLOSINGS } from "./templates.js";
import {
  ActionError, executeAction, previewProposal, approveProposal, cancelProposal, undoShare, processDueShares,
  publicShare, trashReport, restoreReport, renameReport, getConversation, logActivity, RISK,
} from "./actions.js";

const FEEDBACK_REASONS = ["wrong_facts", "missing_info", "wrong_tone", "not_what_i_asked", "other"];

export function createApp(options = {}) {
  const mock = options.mock ?? false;
  const ctx = {
    store: openStore(options.dataDir ?? process.env.DATA_DIR ?? fileURLToPath(new URL("../.data", import.meta.url))),
    model: options.model,
    mock,
    now: options.now ?? (() => Date.now()),
    sendDelayMs: options.sendDelayMs ?? 30_000,
    proposalTtlMs: options.proposalTtlMs ?? 15 * 60_000,
    approvalTtlMs: options.approvalTtlMs ?? 60_000,
    maxSteps: options.maxSteps ?? 8,
    modelTimeoutMs: options.modelTimeoutMs ?? 25_000,
    runTimeoutMs: options.runTimeoutMs ?? 90_000,
    dailyLimit: options.dailyLimit ?? 50,
    log: options.log ?? ((m) => console.log(m)),
    mailer: options.mailer ?? fakeMailer(options.log ?? ((m) => console.log(m))),
    runs: createRunRegistry(),
    answers: new Map(),
    conversations: new Map(),
  };
  const sessions = new Map();
  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url))));

  const users = () => ctx.store.get("users").users;
  const userFrom = (req) => {
    const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    const id = sid && sessions.get(sid);
    return id ? users().find((u) => u.id === id) : null;
  };

  // ---------- demo sign-in (refused in production by server.js) ----------
  app.get("/api/demo-users", (req, res) => res.json(users().map(({ id, name, role }) => ({ id, name, role }))));
  app.post("/api/demo-signin", (req, res) => {
    const user = users().find((u) => u.id === req.body?.userId);
    if (!user) return res.status(400).json({ error: "unknown_user", message: "Pick one of the demo users." });
    const sid = randomBytes(16).toString("hex");
    sessions.set(sid, user.id);
    res.setHeader("Set-Cookie", `sid=${sid}; HttpOnly; SameSite=Strict; Path=/`);
    res.json({ ok: true });
  });
  app.post("/api/signout", (req, res) => {
    const sid = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (sid) sessions.delete(sid);
    res.setHeader("Set-Cookie", "sid=; Max-Age=0; Path=/");
    res.json({ ok: true });
  });
  app.use("/api", (req, res, next) => {
    const user = userFrom(req);
    if (!user) return res.status(401).json({ error: "signed_out", message: "Sign in to use the copilot." });
    req.user = user;
    next();
  });

  function usage(user) {
    const today = new Date(ctx.now()).toISOString().slice(0, 10);
    const all = ctx.store.get("usage");
    if (all[user.id]?.date !== today) all[user.id] = { date: today, count: 0 };
    return all[user.id];
  }

  app.get("/api/me", (req, res) => {
    const u = usage(req.user);
    res.json({
      user: { id: req.user.id, name: req.user.name, role: req.user.role },
      usage: { used: u.count, limit: ctx.dailyLimit },
      mode: ctx.mock ? "demo" : "live",
      scope: SCOPE,
      cant: "I can't forecast, see any other data (products, customers, profit), or send anything without your approval.",
      dataUse: ctx.mock
        ? "Uses the billing export and CRM export stored on this server. Demo mode: answers come from a scripted stand-in model on this computer, and nothing is sent anywhere."
        : "Uses the billing export and CRM export stored on this server. Your questions and the figures the copilot looks up are sent to Anthropic's API to write answers.",
      retention: ctx.mock ? null : "Retention and training terms: not stated yet (the product owner needs to confirm them).",
      paused: !!ctx.store.get("control").paused,
      preference: ctx.store.get("prefs")[req.user.id]?.conflictSource ?? null,
      greetings: GREETINGS,
      closings: CLOSINGS,
      sendDelaySeconds: Math.round(ctx.sendDelayMs / 1000),
    });
  });

  // ---------- chat ----------
  app.post("/api/chat", async (req, res) => {
    const question = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!question) return res.status(400).json({ error: "empty", message: "Type a question first." });
    if (question.length > 1000) return res.status(400).json({ error: "too_long", message: "That question is too long. Keep it under 1,000 characters." });
    const u = usage(req.user);
    if (u.count >= ctx.dailyLimit) {
      return res.status(429).json({ error: "limit", message: `You've used today's ${ctx.dailyLimit} questions. They reset at midnight UTC.`, next: ["Ask your admin for a higher limit"] });
    }
    u.count += 1;
    ctx.store.save("usage");
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    let runId = null;
    const emit = (ev) => {
      if (ev.type === "run") runId = ev.runId;
      if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n");
    };
    // If the browser goes away mid-run, cancel the run too.
    res.on("close", () => {
      if (runId && ctx.runs.has(runId)) ctx.runs.get(runId).controller.abort();
    });
    await runChat(ctx, req.user, question, emit);
    emit({ type: "usage", used: u.count, limit: ctx.dailyLimit });
    res.end();
  });

  app.post("/api/runs/:id/stop", (req, res) => {
    const run = ctx.runs.get(req.params.id);
    if (!run) return res.json({ stopped: false, message: "That run had already finished." });
    if (run.user.id !== req.user.id) return res.status(403).json({ error: "not_yours", message: "You can only stop your own questions." });
    run.controller.abort();
    res.json({ stopped: true });
  });

  app.post("/api/conversation/reset", (req, res) => {
    ctx.conversations.delete(req.user.id);
    res.json({ ok: true });
  });

  app.post("/api/prefs", (req, res) => {
    const v = req.body?.conflictSource ?? null;
    if (![null, "billing", "crm"].includes(v)) return res.status(400).json({ error: "bad_pref", message: "Choose billing or CRM." });
    const prefs = ctx.store.get("prefs");
    prefs[req.user.id] = { ...prefs[req.user.id], conflictSource: v };
    ctx.store.save("prefs");
    res.json({ preference: v });
  });

  // ---------- feedback (H7.2): stored with the question and answer, shown on the team page ----------
  app.post("/api/feedback", (req, res) => {
    const { runId, reason, note } = req.body ?? {};
    if (!FEEDBACK_REASONS.includes(reason)) return res.status(400).json({ error: "bad_reason", message: "Pick what was wrong." });
    const answer = ctx.answers.get(runId);
    if (!answer || answer.userId !== req.user.id) return res.status(404).json({ error: "unknown_run", message: "That answer isn't available for feedback any more." });
    const fb = ctx.store.get("feedback");
    fb.push({ time: new Date(ctx.now()).toISOString(), userId: req.user.id, userName: req.user.name, runId, reason, note: typeof note === "string" ? note.slice(0, 1000) : "", question: answer.question, answer: answer.answer, status: answer.status });
    ctx.store.save("feedback");
    res.json({ ok: true });
  });
  app.get("/api/feedback", (req, res) => res.json(ctx.store.get("feedback").slice().reverse()));

  // ---------- reports ----------
  const ownReport = (req) => {
    const r = ctx.store.get("reports")[req.params.id];
    if (!r || r.ownerId !== req.user.id) throw new ActionError("unknown_report", "That report isn't one of yours.", 404);
    return r;
  };
  app.get("/api/reports", (req, res) => {
    const list = Object.values(ctx.store.get("reports")).filter((r) => r.ownerId === req.user.id);
    res.json(list.map((r) => ({ id: r.id, title: reportTitle(r), trashed: !!r.trashed, createdAt: r.createdAt, createdBy: r.createdBy })));
  });
  app.get("/api/reports/:id", (req, res) => {
    const r = ownReport(req);
    res.json({ ...renderReport(ctx.store, r), trashed: !!r.trashed, createdBy: r.createdBy, createdAt: r.createdAt });
  });
  app.post("/api/reports/:id/rename", (req, res) => res.json({ title: reportTitle(renameReport(ctx, req.user, req.params.id, req.body?.title)) }));
  app.post("/api/reports/:id/trash", (req, res) => {
    trashReport(ctx, req.user, req.params.id, req.body?.undo ? "undo" : "deleted");
    res.json({ ok: true });
  });
  app.post("/api/reports/:id/restore", (req, res) => {
    restoreReport(ctx, req.user, req.params.id);
    res.json({ ok: true });
  });

  // ---------- approvals ----------
  app.get("/api/proposals/:id", (req, res) => res.json(previewProposal(ctx, req.user, req.params.id, {})));
  app.post("/api/proposals/:id/preview", (req, res) => res.json(previewProposal(ctx, req.user, req.params.id, req.body?.edits ?? {})));
  app.post("/api/proposals/:id/approve", (req, res) => res.json(approveProposal(ctx, req.user, req.params.id, { edits: req.body?.edits ?? {}, previewHash: req.body?.previewHash })));
  app.post("/api/proposals/:id/cancel", (req, res) => res.json(cancelProposal(ctx, req.user, req.params.id)));

  app.get("/api/shares/:id", (req, res) => {
    processDueShares(ctx);
    const s = ctx.store.get("shares")[req.params.id];
    if (!s || s.userId !== req.user.id) return res.status(404).json({ error: "unknown_share", message: "That email isn't yours." });
    res.json(publicShare(s));
  });
  app.post("/api/shares/:id/undo", (req, res) => res.json(undoShare(ctx, req.user, req.params.id)));

  // The executor, reachable directly. It refuses any non-read action without a valid approval (H4.4).
  app.post("/api/actions/:tool", (req, res) => {
    const tool = req.params.tool;
    if (RISK[tool] === "read") return res.status(400).json({ error: "read_only", message: "Look-ups run through the chat." });
    res.json(executeAction(ctx, { tool, args: req.body?.args, user: req.user, approvalId: req.body?.approvalId ?? null, via: "http" }));
  });

  // ---------- team screens ----------
  app.get("/api/activity", (req, res) => res.json(ctx.store.readActivity().reverse()));
  app.get("/api/outbox", (req, res) => res.json(ctx.store.get("outbox").slice().reverse()));
  app.get("/api/sources/:file", (req, res) => {
    const view = dataView(ctx.store);
    const f = view.files[req.params.file];
    if (!f) return res.status(404).json({ error: "unknown_source", message: "No such source." });
    res.json({ title: f.title, note: f.note ?? null, rows: f.rows });
  });

  // Kill switch (handrail-agent §7): a lead can pause all AI actions and runs.
  app.post("/api/admin/pause", (req, res) => {
    if (req.user.role !== "lead") return res.status(403).json({ error: "not_allowed", message: "Only a sales lead can pause the copilot." });
    const paused = !!req.body?.paused;
    ctx.store.set("control", { paused, by: req.user.name, at: new Date(ctx.now()).toISOString() });
    if (paused) for (const run of ctx.runs.values()) run.controller.abort();
    logActivity(ctx, { actor: "person", onBehalfOf: req.user.name, userId: req.user.id, action: paused ? "pause_copilot" : "resume_copilot", risk: "reversible", target: "AI copilot", allowedBy: "person (lead)", result: "done" });
    res.json({ paused });
  });

  // Demo-only helper: a billing refresh, to watch approved emails get blocked when figures change.
  if (ctx.mock) {
    app.post("/api/dev/billing-row", (req, res) => {
      const { month, region, revenue, orders } = req.body ?? {};
      const sales = ctx.store.get("sales");
      if (!/^\d{4}-\d{2}$/.test(month) || !dataView(ctx.store).regions.includes(region) || !Number.isFinite(revenue) || !Number.isFinite(orders)) {
        return res.status(400).json({ error: "bad_row", message: "Give month (YYYY-MM), region, revenue and orders." });
      }
      sales.rows = sales.rows.filter((r) => !(r.month === month && r.region === region));
      sales.rows.push({ month, region, revenue, orders });
      ctx.store.set("sales", sales);
      res.json({ ok: true });
    });
  }

  app.use((err, req, res, next) => {
    if (err instanceof ActionError) return res.status(err.status).json({ error: err.code, message: err.message, problems: err.problems });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "bad_json", message: "That request wasn't valid JSON." });
    ctx.log(`[server] ${err?.stack ?? err}`);
    res.status(500).json({ error: "server_error", message: "Something went wrong on our side. Nothing was changed. Try again." });
  });

  let timer = null;
  if (options.scheduler !== false) {
    timer = setInterval(() => processDueShares(ctx), 1000);
    timer.unref();
  }
  return { app, ctx, close: () => timer && clearInterval(timer) };
}

function fakeMailer(log) {
  return {
    failNext: false,
    send(email) {
      if (process.env.FAKE_MAIL_FAIL === "1" || this.failNext) {
        this.failNext = false;
        throw new Error("fake mail service refused the message");
      }
      log(`[fake outbox] to ${email.to.email}: ${email.subject} (not really sent)`);
    },
  };
}
