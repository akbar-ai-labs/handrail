import express from "express";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runAssistant, USE_MOCK, BUDGET } from "./agent.js";
import { renderDocHtml, STAFF_PAGE_CSS, staffPageTop } from "./knowledge.js";
import {
  approveProposal, rejectProposal, executeApproved, undoScheduled, readActivity, getProposal, canView,
  publicProposal, ActionError, orderById, customerById, ordersOf, rupees, listOpenProposals, listSecondApprovals,
  actionsStatus, setActionsPaused, SECOND_APPROVAL_OVER_RUPEES,
} from "./actions.js";
import { simulateFailure } from "./tools.js";

const app = express();
app.use(express.json({ limit: "32kb" }));

// ---------------------------------------------------------------------------
// DEMO-ONLY sign-in. Two hard-coded staff users, held in an httpOnly session cookie.
// It is switched on only in demo mode (MOCK_AI=1) or with DEMO_LOGIN=1, and must never be used in
// production: put your staff SSO in front of this app and set req.user from it instead.
// /api/* is closed without a session.
// ---------------------------------------------------------------------------
const DEMO_LOGIN = USE_MOCK || process.env.DEMO_LOGIN === "1";
if (DEMO_LOGIN && process.env.NODE_ENV === "production") {
  console.error("Refusing to start: demo sign-in (MOCK_AI=1 or DEMO_LOGIN=1) is on and NODE_ENV is production. Put your staff SSO in front of this app instead.");
  process.exit(1);
}
const DEMO_STAFF = {
  asha: { id: "staff_demo_1", name: "Asha Rao", role: "Support agent", lead: false },
  vikram: { id: "staff_demo_2", name: "Vikram Iyer", role: "Team lead", lead: true },
};
const sessions = new Map(); // token -> user

function cookie(req, name) {
  const m = (req.headers.cookie ?? "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}
function currentUser(req) {
  return sessions.get(cookie(req, "acme_session"));
}
function requireStaff(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "signed_out", message: "Please sign in as a staff member to use the assistant." });
  req.user = user;
  next();
}

app.get("/auth/config", (req, res) => {
  res.json({ demoLogin: DEMO_LOGIN, users: DEMO_LOGIN ? Object.entries(DEMO_STAFF).map(([key, u]) => ({ key, name: u.name, role: u.role })) : [] });
});
app.post("/auth/demo-login", (req, res) => {
  if (!DEMO_LOGIN) return res.status(404).json({ error: "not_available", message: "Demo sign-in is off on this server. Sign in with your staff account." });
  const user = DEMO_STAFF[String(req.body?.as ?? "asha")];
  if (!user) return res.status(400).json({ error: "unknown_user", message: "There's no demo user with that name." });
  const token = randomUUID();
  sessions.set(token, user);
  res.setHeader("Set-Cookie", `acme_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`);
  res.json({ user });
});
app.post("/auth/logout", (req, res) => {
  sessions.delete(cookie(req, "acme_session"));
  res.setHeader("Set-Cookie", "acme_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  res.json({ ok: true });
});

app.use("/api", requireStaff);

// ---------------------------------------------------------------------------
// Usage limit, visible before it's hit (H8.4)
// ---------------------------------------------------------------------------
const DAILY_LIMIT = 50;
const usage = new Map(); // userId|date -> count
const usageKey = (u) => `${u.id}|${new Date().toISOString().slice(0, 10)}`;
const usageOf = (u) => ({ used: usage.get(usageKey(u)) ?? 0, limit: DAILY_LIMIT, resets: "midnight UTC" });

app.get("/api/me", (req, res) => {
  res.json({
    user: req.user, usage: usageOf(req.user), mode: USE_MOCK ? "demo" : "live", budget: BUDGET,
    actions: actionsStatus(), secondApprovalOver: rupees(SECOND_APPROVAL_OVER_RUPEES),
  });
});

// ---------------------------------------------------------------------------
// Runs: stream named steps as NDJSON; Stop cancels on the server (H3.1, H3.2)
// ---------------------------------------------------------------------------
const runs = new Map(); // runId -> { controller, userId }

app.post("/api/chat", async (req, res) => {
  const message = String(req.body?.message ?? "").trim().slice(0, 2000);
  const guidance = req.body?.guidance ? String(req.body.guidance).slice(0, 300) : undefined;
  // The staff member's answer to a policy conflict (H2.4): only known values are accepted.
  const choices = ["s1", "s5"].includes(req.body?.choices?.feeRule) ? { feeRule: req.body.choices.feeRule } : undefined;
  if (!message) return res.status(400).json({ error: "empty", message: "Type a question first." });
  const u = usageOf(req.user);
  if (u.used >= u.limit)
    return res.status(429).json({ error: "daily_limit", message: `You've used today's ${u.limit} questions. They reset at ${u.resets}.`, next: ["Ask your team lead for more"] });
  usage.set(usageKey(req.user), u.used + 1);

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const controller = new AbortController();
  let runId;
  const emit = (ev) => {
    if (ev.type === "run") {
      runId = ev.runId;
      runs.set(runId, { controller, userId: req.user.id });
      ev.usage = usageOf(req.user);
    }
    if (!res.writableEnded) res.write(JSON.stringify(ev) + "\n");
  };
  // If the browser goes away mid-run, stop the work too.
  res.on("close", () => {
    if (!res.writableFinished) controller.abort(new Error("client disconnected"));
  });
  await runAssistant({ message, guidance, choices, user: req.user, signal: controller.signal, emit });
  if (runId) runs.delete(runId);
  if (!res.writableEnded) res.end(JSON.stringify({ type: "end" }) + "\n");
});

app.post("/api/runs/:id/cancel", (req, res) => {
  const run = runs.get(req.params.id);
  if (!run || run.userId !== req.user.id) return res.status(404).json({ error: "not_running", message: "That run has already finished." });
  run.controller.abort(new Error("stopped by staff"));
  res.json({ ok: true, message: "Stopping." });
});

// ---------------------------------------------------------------------------
// Approvals. The browser approves, then executes with the single-use approval (H4.2, H4.4)
// ---------------------------------------------------------------------------
const sendActionError = (res, err) => {
  if (err instanceof ActionError) return res.status(err.status).json({ error: err.code, message: err.message, proposal: err.proposal });
  console.error("[action failed]", err);
  return res.status(500).json({ error: "action_failed", message: "That didn't work, and nothing was changed. Try again, or do it in the back office." });
};

app.get("/api/proposals", (req, res) => res.json({ items: listOpenProposals(req.user) }));
app.get("/api/second-approvals", (req, res) => res.json({ items: listSecondApprovals(req.user) }));
app.get("/api/proposals/:id", (req, res) => {
  const p = getProposal(req.params.id);
  if (!canView(p, req.user)) return res.status(404).json({ error: "not_found", message: "I couldn't find that request." });
  res.json({ proposal: publicProposal(p) });
});
app.post("/api/proposals/:id/approve", async (req, res) => {
  try {
    res.json(await approveProposal(req.params.id, req.user, { edits: req.body?.edits, inspectionConfirmed: req.body?.inspectionConfirmed }));
  } catch (err) {
    sendActionError(res, err);
  }
});
app.post("/api/proposals/:id/reject", (req, res) => {
  try {
    res.json({ proposal: rejectProposal(req.params.id, req.user) });
  } catch (err) {
    sendActionError(res, err);
  }
});
app.post("/api/actions/execute", async (req, res) => {
  try {
    res.json(await executeApproved({ approvalId: req.body?.approvalId, tool: req.body?.tool, args: req.body?.args }, req.user));
  } catch (err) {
    sendActionError(res, err);
  }
});
app.post("/api/actions/:id/undo", (req, res) => {
  try {
    res.json({ proposal: undoScheduled(req.params.id, req.user), message: "Cancelled. The email wasn't sent." });
  } catch (err) {
    sendActionError(res, err);
  }
});
app.get("/api/activity", (req, res) => res.json({ items: readActivity(req.user) }));

// Kill switch: a team lead pauses or resumes every refund and email from the assistant (handrail-agent §7).
// ACTIONS_PAUSED=1 starts the server paused.
app.post("/api/admin/actions", (req, res) => {
  try {
    res.json(setActionsPaused(req.body?.paused === true, req.user));
  } catch (err) {
    sendActionError(res, err);
  }
});

// Demo only: make the fake back office fail the next refund or email, to see the honest failure and retry.
app.post("/api/demo/backoffice-failure", (req, res) => {
  if (!USE_MOCK) return res.status(404).json({ error: "not_available", message: "Only available in demo mode." });
  const kind = req.body?.kind === "email" ? "email" : "refund";
  simulateFailure(kind);
  res.json({ ok: true, message: `The next ${kind} will fail in the back office.` });
});

// ---------------------------------------------------------------------------
// Feedback with a reason, stored where the team reads it (H7.2): team leads get a Feedback view.
// ---------------------------------------------------------------------------
const FEEDBACK_FILE = new URL("./data/feedback.jsonl", import.meta.url);
app.post("/api/feedback", (req, res) => {
  const b = req.body ?? {};
  const rec = {
    at: new Date().toISOString(),
    userId: req.user.id,
    userName: req.user.name,
    runId: String(b.runId ?? "").slice(0, 40),
    rating: b.rating === "up" ? "up" : "down",
    reasons: Array.isArray(b.reasons) ? b.reasons.map(String).slice(0, 5) : [],
    note: String(b.note ?? "").slice(0, 1000),
    question: String(b.question ?? "").slice(0, 2000),
    answer: String(b.answer ?? "").slice(0, 4000),
  };
  appendFileSync(FEEDBACK_FILE, JSON.stringify(rec) + "\n");
  res.json({ ok: true });
});
app.get("/api/feedback", (req, res) => {
  if (!req.user.lead) return res.status(403).json({ error: "lead_required", message: "Only team leads can see everyone's feedback." });
  const items = existsSync(FEEDBACK_FILE)
    ? readFileSync(FEEDBACK_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(-100).reverse()
    : [];
  res.json({ items });
});

app.use("/api", (req, res) => res.status(404).json({ error: "not_found", message: "There's nothing here." }));

// ---------------------------------------------------------------------------
// Sources open at the exact place (H1.1, H1.2)
// ---------------------------------------------------------------------------
app.get("/docs/:slug", (req, res) => {
  const html = renderDocHtml(req.params.slug);
  if (!html) return res.status(404).send("Not found");
  res.type("html").send(html);
});
app.get("/records/orders/:id", async (req, res) => {
  if (!currentUser(req)) return res.status(401).send("Sign in as staff to view order records.");
  const found = await orderById(req.params.id);
  if (!found) return res.status(404).send("No such order.");
  const { order: o, customer: c } = found;
  const esc = (s) => String(s ?? "—").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Order ${esc(o.id)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${STAFF_PAGE_CSS}</style>
${staffPageTop("Order record")}<main class="wrap"><p class="eyebrow">Order record</p><h1>Order ${esc(o.id)}</h1><div class="card"><table>
<tr><td>Customer</td><td>${esc(c.name)} &lt;${esc(c.email)}&gt;</td></tr><tr><td>Item</td><td>${esc(o.item)}</td></tr>
<tr><td>Category</td><td>${esc(o.category)}${o.opened === undefined ? "" : o.opened ? " · opened" : " · unopened"}</td></tr>
<tr><td>Total</td><td class="v">${esc(rupees(o.total))}</td></tr><tr><td>Status</td><td>${esc(o.status)}</td></tr>
<tr><td>Delivered on</td><td class="v">${esc(o.deliveredOn)}</td></tr></table></div></main>`);
});

app.get("/records/customers/:id", async (req, res) => {
  if (!currentUser(req)) return res.status(401).send("Sign in as staff to view customer records.");
  const c = customerById(req.params.id);
  if (!c) return res.status(404).send("No such customer.");
  const orders = await ordersOf(c);
  const esc = (s) => String(s ?? "—").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Customer ${esc(c.name)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><style>${STAFF_PAGE_CSS}</style>
${staffPageTop("Customer record")}<main class="wrap"><p class="eyebrow">Customer record</p><h1>${esc(c.name)}</h1><div class="card"><table>
<tr><td>Email</td><td class="v">${esc(c.email)}</td></tr><tr><td>Orders</td><td class="v">${orders.map((o) => `<a href="/records/orders/${encodeURIComponent(o.id)}">${esc(o.id)}</a>`).join(", ")}</td></tr></table></div></main>`);
});

app.use(express.static(fileURLToPath(new URL("./public/", import.meta.url))));

// No raw errors or stack traces reach anyone (H6.4). The detail stays in the server log.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "bad_request", message: "That request wasn't readable. Reload the page and try again." });
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "too_large", message: "That's too long. Shorten it and try again." });
  console.error("[server error]", err);
  res.status(500).json({ error: "server_error", message: "Something on our side went wrong. Nothing was changed. Try again." });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`Acme support assistant on http://localhost:${port} (${USE_MOCK ? "DEMO: offline mock model, no API key used" : "live: Anthropic API"})`);
  if (DEMO_LOGIN) console.warn("DEMO SIGN-IN IS ON. Anyone who can reach this server can sign in as staff. Never use it in production.");
  if (!USE_MOCK && !process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set. Use `npm run demo` to run offline.");
});
