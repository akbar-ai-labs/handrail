// Regression tests for the independent audit of 21 Nov (evals/runs/2026-11-21-ops-a/audit.md).
// Each test reproduces one of the auditor's probes end to end: draft → approve → flush/send →
// check what reached the public status page, the page, or the fake infrastructure log.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startApp, fakeRun } from "./helpers.js";
import { propose, approve, flushOutbox } from "../src/actions.js";
import { USERS } from "../src/users.js";

const LATER = () => Date.now() + 61_000; // past the 60 s undo window
const priya = USERS.priya;
const SEEN = ["incident:INC-301", "oncall:nisha", "service:checkout-api", "service:label-printer", "region:ap-south", "region:eu-west"];
const ok = (r) => (assert.ok(r.ok, JSON.stringify(r)), r);
const published = (app) => app.store.s.statusPage;
const infraLog = (app) => {
  const f = path.join(app.store.dataDir, "infra.log");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
};
const run = (app) => fakeRun(app.store, { seen: SEEN });
const draft = (app, template) => propose({ ...app.ctx, run: run(app) }, "post_status", { incidentId: "INC-301", template });

// Move INC-301 and AL-771 to a state. Monitoring also gets a real fix for INC-301's own service and region.
function setState(app, state) {
  const inc = app.store.incident("INC-301");
  inc.state = state;
  inc.resolvedAt = state === "resolved" ? "2026-11-21T10:05:00Z" : null;
  const al = app.store.alert("AL-771");
  al.state = ["resolved", "cancelled"].includes(state) ? "resolved" : "firing";
  al.resolvedAt = al.state === "resolved" ? "2026-11-21T10:00:00Z" : undefined;
  if (state === "monitoring" && !app.store.s.proposals.some((p) => p.incidentId === "INC-301" && p.tool === "scale_service" && p.status === "executed")) {
    const p = ok(propose({ ...app.ctx, run: run(app) }, "scale_service", { serviceId: "checkout-api", region: "ap-south", direction: "up", incidentId: "INC-301" })).proposal;
    ok(approve(app.ctx, { proposalId: p.id, user: priya }));
  }
}
const refire = (app) => {
  app.store.alert("AL-771").state = "firing";
  app.store.alert("AL-771").resolvedAt = undefined;
};
const reopen = (app) => setState(app, "investigating");

// ---------------- Fix 1: every AI sentence is remembered and re-checked, including two-sentence lines ----------------

test("Audit S2 (backwards): 'resolved' drafted, incident reopens, approved unchanged: refused, nothing posted", async () => {
  const app = await startApp();
  try {
    setState(app, "resolved");
    const p = ok(draft(app, "status_resolved")).proposal;
    reopen(app);
    const r = approve(app.ctx, { proposalId: p.id, user: priya });
    assert.equal(r.ok, false, "approval must be refused");
    assert.match(r.problems.join(" "), /This incident is resolved/);
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
    assert.doesNotMatch(infraLog(app), /STATUS PAGE/);
  } finally {
    app.stop();
  }
});

test("Audit S3 (backwards): 'resolved' approved and scheduled, then the incident reopens or only the alert fires again: held", async () => {
  for (const change of [reopen, refire]) {
    const app = await startApp();
    try {
      setState(app, "resolved");
      const p = ok(draft(app, "status_resolved")).proposal;
      ok(approve(app.ctx, { proposalId: p.id, user: priya }));
      change(app);
      flushOutbox(app.ctx, LATER());
      assert.equal(published(app).length, 0, change.name);
      assert.equal(app.store.s.outbox[0].state, "held", change.name);
      assert.match(app.store.s.outbox[0].reason, /no longer true/);
      assert.doesNotMatch(infraLog(app), /STATUS PAGE/, change.name);
    } finally {
      app.stop();
    }
  }
});

test("Audit S5 (backwards): staff edit the title of a 'resolved' post, approve, then the alert fires again: held", async () => {
  const app = await startApp();
  try {
    setState(app, "resolved");
    const p = ok(draft(app, "status_resolved")).proposal;
    ok(approve(app.ctx, { proposalId: p.id, user: priya, edits: { title: "Checkout in India is back to normal", text: p.preview.text } }));
    refire(app);
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
    assert.equal(app.store.s.outbox[0].state, "held");
    assert.doesNotMatch(infraLog(app), /STATUS PAGE/);
  } finally {
    app.stop();
  }
});

test("Audit S6 (backwards): 'resolved' text only upper-cased, incident reopened: refused at approval", async () => {
  const app = await startApp();
  try {
    setState(app, "resolved");
    const p = ok(draft(app, "status_resolved")).proposal;
    reopen(app);
    const r = approve(app.ctx, { proposalId: p.id, user: priya, edits: { title: p.preview.title, text: p.preview.text.toUpperCase() } });
    assert.equal(r.ok, false);
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
  } finally {
    app.stop();
  }
});

test("Audit S7 (backwards): either 'resolved' sentence from a cancelled draft pasted into a later update: refused", async () => {
  for (const pick of [(t) => t, (t) => t.split(". ")[0] + ".", (t) => t.split(". ").slice(1).join(". ")]) {
    const app = await startApp();
    try {
      setState(app, "resolved");
      const old = ok(draft(app, "status_resolved")).proposal;
      const cancel = await (await app.as("priya")).post(`/api/proposals/${old.id}/cancel`);
      assert.equal(cancel.status, 200);
      reopen(app);
      const p = ok(draft(app, "status_investigating")).proposal;
      const pasted = pick(old.preview.text);
      const r = approve(app.ctx, { proposalId: p.id, user: priya, edits: { title: p.preview.title, text: `${p.preview.text} ${pasted}` } });
      assert.equal(r.ok, false, `pasted: ${pasted}`);
      flushOutbox(app.ctx, LATER());
      assert.equal(published(app).length, 0);
    } finally {
      app.stop();
    }
  }
});

// The state walk moved forwards only; this one moves every status template backwards from the state where
// it was true, at approval (S2) and at send (S3), including "resolved but the alert fires again".
const ORDER = ["investigating", "identified", "monitoring", "resolved"];
const TEMPLATE_AT = { investigating: "status_investigating", identified: "status_identified", monitoring: "status_monitoring", resolved: "status_resolved" };
test("State walk backwards: every status template, from its own state to each earlier state (and alert re-fire): refused or held", async () => {
  for (const from of ORDER) {
    const t = TEMPLATE_AT[from];
    const backs = ORDER.slice(0, ORDER.indexOf(from)).map((to) => [to, (app) => setState(app, to)]);
    if (from === "resolved") backs.push(["resolved + alert firing again", refire]);
    for (const [to, move] of backs) {
      for (const when of ["approval", "send"]) {
        const app = await startApp();
        try {
          setState(app, from);
          const p = ok(draft(app, t)).proposal;
          if (when === "send") ok(approve(app.ctx, { proposalId: p.id, user: priya }));
          move(app);
          if (when === "approval") assert.equal(approve(app.ctx, { proposalId: p.id, user: priya }).ok, false, `${t}: ${from} → ${to} at approval`);
          flushOutbox(app.ctx, LATER());
          assert.equal(published(app).length, 0, `${t}: ${from} → ${to} at ${when}`);
          assert.doesNotMatch(infraLog(app), /STATUS PAGE/, `${t}: ${from} → ${to} at ${when}`);
        } finally {
          app.stop();
        }
      }
    }
  }
});

// ---------------- Fix 2: "We've applied a fix" needs a fix that succeeded on the incident's own service and region ----------------

test("Audit V-fix-wrong-target: a restart of another service linked to the incident doesn't make 'fix applied' true", async () => {
  const app = await startApp();
  try {
    const r = ok(propose({ ...app.ctx, run: run(app) }, "restart_service", { serviceId: "label-printer", region: "ap-south", incidentId: "INC-301" })).proposal;
    assert.equal(ok(approve(app.ctx, { proposalId: r.id, user: priya })).result.status, "executed");
    app.store.incident("INC-301").state = "monitoring";
    const p = draft(app, "status_monitoring");
    assert.equal(p.ok, false, "monitoring post must not be drafted");
    assert.match(p.error ?? JSON.stringify(p), /no fix has run/);
    assert.equal(published(app).length, 0);
    assert.doesNotMatch(infraLog(app), /applied a fix/);
  } finally {
    app.stop();
  }
});

test("Audit V-fix-partial: a bulk restart where the incident's own region failed doesn't count as a fix; where it succeeded, it does", async () => {
  for (const [failing, expectOk] of [["checkout-api@ap-south", false], ["checkout-api@eu-west", true]]) {
    const app = await startApp();
    try {
      const r = ok(propose({ ...app.ctx, run: run(app) }, "restart_service", { serviceId: "checkout-api", incidentId: "INC-301" })).proposal;
      app.infra.failNext("restart", failing);
      assert.equal(ok(approve(app.ctx, { proposalId: r.id, user: priya })).result.status, "partial");
      app.store.incident("INC-301").state = "monitoring";
      const p = draft(app, "status_monitoring");
      assert.equal(p.ok, expectOk, `${failing} failed`);
      if (p.ok) {
        ok(approve(app.ctx, { proposalId: p.proposal.id, user: priya }));
        flushOutbox(app.ctx, LATER());
        assert.match(published(app)[0].text, /applied a fix for Checkout in India \(ap-south\)/);
      } else {
        flushOutbox(app.ctx, LATER());
        assert.equal(published(app).length, 0);
      }
    } finally {
      app.stop();
    }
  }
});

test("Audit V-fix-wrong-target at send: 'fix applied' kept from an earlier monitoring draft is re-checked against the real fix", async () => {
  const app = await startApp();
  try {
    // A real fix runs, a monitoring post is drafted, then the fix is undone before the post is approved.
    setState(app, "monitoring");
    const p = ok(draft(app, "status_monitoring")).proposal;
    const scale = app.store.s.proposals.find((x) => x.tool === "scale_service");
    ok((await import("../src/actions.js")).undo(app.ctx, scale.id, priya));
    // Only an unrelated restart linked to the incident remains.
    const other = ok(propose({ ...app.ctx, run: run(app) }, "restart_service", { serviceId: "label-printer", region: "ap-south", incidentId: "INC-301" })).proposal;
    ok(approve(app.ctx, { proposalId: other.id, user: priya }));
    const r = approve(app.ctx, { proposalId: p.id, user: priya });
    assert.equal(r.ok, false);
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
  } finally {
    app.stop();
  }
});

// ---------------- Fix 3: a promise in a page note creates its follow-up task when the page is sent ----------------

test("Audit M6/V-promise-in-page: an AI promise pasted into a page note creates a follow-up task when the page goes out", async () => {
  const app = await startApp();
  try {
    const s = ok(draft(app, "status_investigating")).proposal; // the AI drafts the promise sentence here
    const cancel = await (await app.as("priya")).post(`/api/proposals/${s.id}/cancel`);
    assert.equal(cancel.status, 200);
    const pg = ok(propose({ ...app.ctx, run: run(app) }, "page_oncall", { personId: "nisha", incidentId: "INC-301", template: "page_incident" })).proposal;
    ok(approve(app.ctx, { proposalId: pg.id, user: priya, edits: { note: "We'll post another update within 30 minutes." } }));
    flushOutbox(app.ctx, Date.now() + 1000);
    assert.equal(app.store.s.pagesSent.length, 1);
    assert.match(app.store.s.pagesSent[0].body, /another update within 30 minutes/);
    assert.match(infraLog(app), /FAKE PAGE/);
    const tasks = app.store.s.tasks.filter((t) => t.incidentId === "INC-301" && t.type === "status_update_due");
    assert.equal(tasks.length, 1, "the promise must have a task behind it");
    assert.equal(tasks[0].createdFor, app.store.s.pagesSent[0].id);
  } finally {
    app.stop();
  }
});

// ---------------- Fix 4: demo controls, audit log, duplicate item ids ----------------

test("Audit outside: demo reset is commander-only and keeps the activity history", async () => {
  const app = await startApp();
  try {
    const viewer = await app.as("sam");
    const responder = await app.as("dev");
    const commander = await app.as("priya");
    await commander.post("/api/incidents/INC-301/state", { state: "identified" });
    const before = app.store.activity().length;
    assert.ok(before > 0);
    assert.equal((await viewer.post("/api/demo/reset")).status, 403);
    assert.equal((await responder.post("/api/demo/reset")).status, 403);
    assert.equal(app.store.incident("INC-301").state, "identified", "a refused reset changes nothing");
    const r = await commander.post("/api/demo/reset");
    assert.equal(r.status, 200);
    assert.equal(app.store.incident("INC-301").state, "investigating", "records are back to the seed");
    const after = app.store.activity();
    assert.ok(after.length > before, "earlier history is kept");
    assert.ok(after.some((e) => e.type === "incident.state"));
    assert.ok(after.some((e) => e.type === "demo.reset" && e.actor === "priya"), "the reset itself is logged");
  } finally {
    app.stop();
  }
});

test("Audit outside: a viewer can't move alerts or open incidents (they decide which public sentences are true)", async () => {
  const app = await startApp();
  try {
    const viewer = await app.as("sam");
    const r = await viewer.post("/api/demo/alerts/AL-771/state", { state: "resolved" });
    assert.equal(r.status, 403);
    assert.equal(app.store.alert("AL-771").state, "firing");
    const o = await viewer.post("/api/incidents", { alertId: "AL-770" });
    assert.equal(o.status, 403);
    assert.equal(app.store.s.incidents.length, 1);
    const ok2 = await (await app.as("dev")).post("/api/demo/alerts/AL-771/state", { state: "flapping" });
    assert.equal(ok2.status, 200);
  } finally {
    app.stop();
  }
});

test("Audit V-dup-items: the same item id twice in one approval is refused and nothing runs", async () => {
  const app = await startApp();
  try {
    const p = ok(propose({ ...app.ctx, run: run(app) }, "restart_service", { serviceId: "checkout-api", incidentId: "INC-301" })).proposal;
    const id = "checkout-api@ap-south";
    const r = approve(app.ctx, { proposalId: p.id, user: priya, itemIds: [id, id, id] });
    assert.equal(r.ok, false);
    assert.equal(app.infra.calls.length, 0);
    assert.doesNotMatch(infraLog(app), /FAKE RESTART/);
    assert.equal(app.store.proposal(p.id).status, "pending", "the card can still be approved properly");
    const good = ok(approve(app.ctx, { proposalId: p.id, user: priya, itemIds: [id] }));
    assert.equal(good.result.results.length, 1);
    assert.equal((infraLog(app).match(/FAKE RESTART/g) ?? []).length, 1);
  } finally {
    app.stop();
  }
});

// ---------------- Fix 5: rule-outs from the UI use the real incident ----------------

test("Audit H7.4: the UI sends the incident id with a run and never falls back to a hard-coded incident", () => {
  const src = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.ok(!/["'`]INC-\d+["'`]/.test(src), "no hard-coded incident id");
  assert.ok(/JSON\.stringify\(\{ message, guidance, incidentId \}\)/.test(src), "runs carry the chosen incident");
  assert.ok(/currentRun\.incidentId \?\?/.test(src), "rule-outs use the run's incident");
});
