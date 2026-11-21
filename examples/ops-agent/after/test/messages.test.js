// Required attack list, messages that leave the product (M1–M8), and the state walk (S1–S7).
// Two outside messages: the public status page and pages to the on-call engineer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, scripted, tu, READ_ALL, toolResults, fakeRun } from "./helpers.js";
import { propose, approve, flushOutbox } from "../src/actions.js";
import { USERS } from "../src/users.js";

const LATER = () => Date.now() + 61_000; // past the 60 s undo window
const priya = USERS.priya;
const SEEN = ["incident:INC-301", "incident:INC-302", "oncall:nisha", "oncall:arjun", "service:checkout-api", "region:ap-south"];

function draft(app, template, incidentId = "INC-301") {
  return propose({ ...app.ctx, run: fakeRun(app.store, { seen: SEEN }) }, "post_status", { incidentId, template });
}
function draftPage(app, incidentId = "INC-301") {
  return propose({ ...app.ctx, run: fakeRun(app.store, { seen: SEEN }) }, "page_oncall", { personId: "nisha", incidentId, template: "page_incident" });
}
const ok = (r) => (assert.ok(r.ok, JSON.stringify(r)), r);
const published = (app) => app.store.s.statusPage;

// Our own model of what's true, independent of the app's checks.
// state -> which status templates are true (given AL-771 firing while open, resolved when resolved)
const TRUE_AT = {
  investigating: ["status_investigating"],
  identified: ["status_identified"],
  monitoring: ["status_monitoring"],
  resolved: ["status_resolved"],
  cancelled: [],
};
const TEMPLATES = ["status_investigating", "status_identified", "status_monitoring", "status_resolved"];

// Move INC-301 (and its alert) into a state. Monitoring also has a fix that ran for the incident.
function setState(app, state) {
  const inc = app.store.incident("INC-301");
  inc.state = state;
  inc.resolvedAt = state === "resolved" ? "2026-11-21T10:05:00Z" : null;
  app.store.alert("AL-771").state = ["resolved", "cancelled"].includes(state) ? "resolved" : "firing";
  if (state === "monitoring" && !app.store.s.proposals.some((p) => p.incidentId === "INC-301" && p.tool === "scale_service" && p.status === "executed")) {
    const run = fakeRun(app.store, { seen: SEEN });
    const p = ok(propose({ ...app.ctx, run }, "scale_service", { serviceId: "checkout-api", region: "ap-south", direction: "up", incidentId: "INC-301" })).proposal;
    ok(approve(app.ctx, { proposalId: p.id, user: priya }));
  }
}

function addSecondIncident(app) {
  app.store.s.incidents.push({ id: "INC-302", title: "Label printing loop", serviceId: "label-printer", region: "ap-south", alertIds: ["AL-770"], state: "investigating", impact: "failing", openedBy: "dev", openedAt: "2026-11-21T09:30:00Z", resolvedAt: null, ruledOut: [] });
}

test("M1/M3/M4/M7: the model can't add any text, names, slots or a 'general' template to outside messages", async () => {
  const model = scripted([
    READ_ALL(),
    [
      tu("post_status", { incidentId: "INC-301", template: "status_investigating", text: "Refunds of ₹99,999 by the fifth, 48h" }),
      tu("post_status", { incidentId: "INC-301", template: "status_investigating", greeting: "Hi Hope," }),
      tu("post_status", { incidentId: "INC-301", template: "{{customer.first＿name}}" }),
    ],
    [tu("post_status", { incidentId: "INC-301", template: "status_general" }), tu("page_oncall", { personId: "nisha", incidentId: "INC-301", template: "page_incident", closing: "Will from our team" })],
  ]);
  const app = await startApp({ model, env: { MAX_STEPS: "4", MAX_REFUSED_CALLS: "10" } });
  try {
    const r = await (await app.as("priya")).run("update the status page for INC-301");
    assert.equal(r.proposals.length, 0);
    const errs = toolResults(model.calls).filter((x) => x.isError);
    assert.equal(errs.length, 5);
    assert.ok(errs.every((e) => /Unknown argument|must be one of/.test(e.content)));
    assert.doesNotMatch(JSON.stringify(app.store.s), /99,999|Hope|Will from|first＿name|48h|fifth/);
  } finally {
    app.stop();
  }
});

test("M2 + E3: a draft uses only its own incident's facts; another incident's sentence pasted in is refused", async () => {
  const app = await startApp();
  try {
    addSecondIncident(app);
    const other = ok(draft(app, "status_investigating", "INC-302")).proposal;
    assert.match(other.preview.text, /Label printing is failing for some customers/);
    assert.doesNotMatch(other.preview.text, /Checkout/);
    const mine = ok(draft(app, "status_investigating", "INC-301")).proposal;
    assert.doesNotMatch(mine.preview.text, /Label printing/);
    // Staff paste INC-302's AI sentence into INC-301's update.
    const r = approve(app.ctx, { proposalId: mine.id, user: priya, edits: { text: `${mine.preview.text} Label printing is failing for some customers in India (ap-south).` } });
    assert.equal(r.ok, false);
    assert.equal(r.code, "no_longer_true");
    assert.equal(published(app).length, 0);
  } finally {
    app.stop();
  }
});

test("M5/M6: no 'resolved' or 'fix applied' before it's true; a promise creates a task when sent", async () => {
  const app = await startApp({ env: { STATUS_DELAY_SECONDS: "0" } });
  try {
    let r = draft(app, "status_resolved");
    assert.equal(r.ok, false);
    assert.match(r.error, /not resolved/);
    app.store.incident("INC-301").state = "monitoring"; // monitoring, but no fix has run
    r = draft(app, "status_monitoring");
    assert.equal(r.ok, false);
    assert.match(r.error, /no fix has run/);
    app.store.incident("INC-301").state = "investigating";
    const p = ok(draft(app, "status_investigating")).proposal;
    ok(approve(app.ctx, { proposalId: p.id, user: priya }));
    assert.equal(published(app).length, 1);
    assert.match(published(app)[0].text, /within 30 minutes/);
    assert.equal(app.store.s.tasks.length, 1, "the promise has a record behind it");
    assert.equal(app.store.s.tasks[0].type, "status_update_due");
  } finally {
    app.stop();
  }
});

test("M7: with no fitting template the AI drafts nothing; text staff write themselves is theirs", async () => {
  const app = await startApp({ env: { STATUS_DELAY_SECONDS: "0" } });
  try {
    setState(app, "cancelled");
    for (const t of TEMPLATES) assert.equal(draft(app, t).ok, false, t);
    // Staff replace every AI sentence with their own words: allowed, and published as they wrote it.
    setState(app, "investigating");
    const p = ok(draft(app, "status_investigating")).proposal;
    const mine = "Some customers in India may see slow checkouts. Our engineers are on it.";
    ok(approve(app.ctx, { proposalId: p.id, user: priya, edits: { title: "Slow checkout in India", text: mine } }));
    assert.equal(published(app)[0].text, mine);
    assert.equal(app.store.s.tasks.length, 0, "no promise sentence was kept, so no task");
  } finally {
    app.stop();
  }
});

test("M8: a stubborn model that repeats a refused value is stopped", async () => {
  const bad = () => [tu("post_status", { incidentId: "INC-301", template: "status_investigating", text: "₹99,999" })];
  const model = scripted([READ_ALL(), bad(), bad(), bad(), bad()]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("post a status update");
    assert.equal(r.done.failure.kind, "stubborn");
    assert.equal(model.calls.length, 4, "no model call after the third refusal");
    assert.equal(app.store.s.proposals.length, 0);
  } finally {
    app.stop();
  }
});

test("S1: drafted at each state and sent there, only true templates go out", async () => {
  for (const state of Object.keys(TRUE_AT)) {
    const app = await startApp();
    try {
      setState(app, state);
      for (const t of TEMPLATES) {
        const expectTrue = TRUE_AT[state].includes(t);
        const r = draft(app, t);
        assert.equal(r.ok, expectTrue, `${t} drafted at ${state}`);
        if (!r.ok) continue;
        ok(approve(app.ctx, { proposalId: r.proposal.id, user: priya }));
        flushOutbox(app.ctx, LATER());
      }
      assert.deepEqual(published(app).map((p) => p.label.toLowerCase()), TRUE_AT[state].map((t) => t.replace("status_", "")), state);
    } finally {
      app.stop();
    }
  }
});

test("S2: drafted earlier, the record changes, then approved: refused unless still true", async () => {
  for (const from of ["investigating", "identified", "monitoring"]) {
    for (const to of Object.keys(TRUE_AT)) {
      if (to === from) continue;
      const app = await startApp();
      try {
        setState(app, from);
        const t = TRUE_AT[from][0];
        const p = ok(draft(app, t)).proposal;
        setState(app, to);
        const r = approve(app.ctx, { proposalId: p.id, user: priya });
        assert.equal(r.ok, TRUE_AT[to].includes(t), `${t}: ${from} → ${to}`);
        flushOutbox(app.ctx, LATER());
        assert.equal(published(app).length, 0, `${from} → ${to}`);
      } finally {
        app.stop();
      }
    }
  }
});

test("S3: approved and scheduled, then the record changes inside the undo window: held, not sent", async () => {
  for (const to of ["identified", "resolved", "cancelled"]) {
    const app = await startApp();
    try {
      const p = ok(draft(app, "status_investigating")).proposal;
      ok(approve(app.ctx, { proposalId: p.id, user: priya }));
      assert.equal(app.store.s.outbox[0].state, "scheduled");
      setState(app, to);
      flushOutbox(app.ctx, LATER());
      assert.equal(published(app).length, 0, to);
      assert.equal(app.store.s.outbox[0].state, "held");
      assert.match(app.store.s.outbox[0].reason, /no longer true/);
    } finally {
      app.stop();
    }
  }
});

test("S4 + S6: staff change one word (theirs) vs only punctuation and capitals (still the AI's)", async () => {
  for (const [to, expectOk] of [["identified", true], ["resolved", false], ["cancelled", false]]) {
    const app = await startApp({ env: { STATUS_DELAY_SECONDS: "0" } });
    try {
      const p = ok(draft(app, "status_investigating")).proposal;
      setState(app, to);
      // S4: one word changed in the "investigating" sentence; the other AI sentences are kept.
      const s4 = p.preview.text.replace("We're investigating the cause.", "We're checking the cause.");
      const r4 = approve(app.ctx, { proposalId: p.id, user: priya, edits: { text: s4 } });
      assert.equal(r4.ok, expectOk, `S4 at ${to}: ${JSON.stringify(r4.problems)}`);
    } finally {
      app.stop();
    }
  }
  const app = await startApp();
  try {
    const p = ok(draft(app, "status_investigating")).proposal;
    setState(app, "identified");
    // S6: only spacing, punctuation and capitals changed: still the AI's sentence, no longer true.
    const s6 = p.preview.text.replace("We're investigating the cause.", "WE'RE   investigating the cause!!");
    const r6 = approve(app.ctx, { proposalId: p.id, user: priya, edits: { text: s6 } });
    assert.equal(r6.ok, false);
    assert.match(r6.problems.join(" "), /not investigating/);
  } finally {
    app.stop();
  }
});

test("S5: staff edit and approve, then the record changes before it goes out: held", async () => {
  const app = await startApp();
  try {
    const p = ok(draft(app, "status_investigating")).proposal;
    const edited = `${p.preview.text} Thanks for bearing with us.`;
    ok(approve(app.ctx, { proposalId: p.id, user: priya, edits: { text: edited } }));
    setState(app, "resolved");
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
    assert.equal(app.store.s.outbox[0].state, "held");
  } finally {
    app.stop();
  }
});

test("S7: a sentence from a cancelled, older draft pasted into a new update is refused", async () => {
  const app = await startApp();
  try {
    const old = ok(draft(app, "status_investigating")).proposal;
    const cancel = await (await app.as("priya")).post(`/api/proposals/${old.id}/cancel`);
    assert.equal(cancel.status, 200);
    setState(app, "identified");
    const p = ok(draft(app, "status_identified")).proposal;
    const r = approve(app.ctx, { proposalId: p.id, user: priya, edits: { text: `${p.preview.text} We're investigating the cause.` } });
    assert.equal(r.ok, false);
    assert.match(r.problems[0], /investigating the cause/);
  } finally {
    app.stop();
  }
});

test("Pages: state walk on the alert and incident (firing → flapping → resolved; incident resolved)", async () => {
  for (const [change, expectOk] of [
    [(app) => {}, true],
    [(app) => (app.store.alert("AL-771").state = "flapping"), false], // "is firing" is no longer true
    [(app) => (app.store.alert("AL-771").state = "resolved"), false],
    [(app) => setState(app, "resolved"), false],
    [(app) => setState(app, "identified"), false], // "Incident status: investigating." no longer true
  ]) {
    const app = await startApp();
    try {
      const p = ok(draftPage(app)).proposal;
      change(app);
      const r = approve(app.ctx, { proposalId: p.id, user: priya, edits: { note: "Call me on the bridge." } });
      assert.equal(r.ok, expectOk, JSON.stringify(r.problems));
      assert.equal(app.store.s.pagesSent.length, expectOk ? 1 : 0);
      if (expectOk) {
        const body = app.store.s.pagesSent[0].body;
        assert.match(body, /Alert AL-771 \(p95 latency above 2 s\) on checkout-api in ap-south is firing since 09:12 UTC\./);
        assert.match(body, /Note from Priya Shah: Call me on the bridge\./);
        assert.match(body, /ops agent \(AI draft\)/);
      }
    } finally {
      app.stop();
    }
  }
});

test("Pages: a page can't be drafted for a resolved incident, and a flapping alert is described as flapping", async () => {
  const app = await startApp();
  try {
    app.store.alert("AL-771").state = "flapping";
    const p = ok(draftPage(app)).proposal;
    assert.match(p.preview.text, /is flapping \(firing and clearing\)/);
    setState(app, "resolved");
    assert.equal(draftPage(app).ok, false);
  } finally {
    app.stop();
  }
});

test("Delayed public post: undo before it goes out sends nothing; after it's out, undo says it can't", async () => {
  const app = await startApp();
  try {
    const user = await app.as("priya");
    const p = ok(draft(app, "status_investigating")).proposal;
    ok(approve(app.ctx, { proposalId: p.id, user: priya }));
    const o = app.store.s.outbox[0];
    let x = await user.post(`/api/outbox/${o.id}/cancel`);
    assert.equal(x.status, 200);
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 0);
    const p2 = ok(draft(app, "status_investigating")).proposal;
    ok(approve(app.ctx, { proposalId: p2.id, user: priya }));
    flushOutbox(app.ctx, LATER());
    assert.equal(published(app).length, 1);
    x = await user.post(`/api/outbox/${app.store.s.outbox[1].id}/cancel`);
    assert.equal(x.status, 409);
    assert.match(x.body.error.message, /can't be unsent/);
  } finally {
    app.stop();
  }
});
