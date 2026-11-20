// State walk (E2, S1–S6). The record is a saved report plus the data under it. Its states:
//   saved -> East Sep row arrives | South Oct corrected | renamed by staff | deleted | deleted then restored
// and the email's own states: proposed, expired, cancelled, approved/scheduled, undone, sent, failed, held (paused).
// What was actually sent is checked against oracle.js (raw data), not against the app's own checks.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startApp, planned } from "./helpers.js";
import { draftShare as draft, approve, preview, sendDue, outbox, CHANGES, ALL } from "./flows.js";

// The walked report covers Jul–Oct, so both traps (East Sep missing, South Oct billing vs CRM) are inside it.
const SPEC = { metric: "revenue", months: ["2026-07", "2026-08", "2026-09", "2026-10"], regions: ALL };
const draftShare = (t, cookie, model, opts = {}) => draft(t, cookie, model, { spec: SPEC, ...opts });
import { assertEmailTrue } from "./oracle.js";
import { normaliseSentence } from "../src/scan.js";

const model = planned();
let BASE_SALES;
let t;
let asha;
before(async () => {
  t = await startApp({ model });
  asha = await t.signIn("u-asha");
  BASE_SALES = structuredClone(t.ctx.store.get("sales"));
});
after(() => t.close());
beforeEach(() => {
  // fresh data for every case
  t.ctx.store.set("sales", structuredClone(BASE_SALES));
  t.ctx.store.set("control", { paused: false });
});


// Content-changing transitions. Each returns after the record has changed.
const CONTENT_CHANGES = {
  east_sep_arrives: async (reportId) => CHANGES.eastSepArrives(t),
  south_oct_corrected: async (reportId) => CHANGES.southOctCorrected(t),
  renamed: async (reportId) => CHANGES.renamed(t, asha, reportId),
};
const sentFor = (shareId) => outbox(t).filter((o) => o.shareId === shareId);
const titleOf = (reportId) => t.ctx.store.get("reports")[reportId].titleOverride ?? "Billed revenue by region, Jul–Oct 2026";

// ---------- S1: drafted at a state, then sent there ----------
for (const [state, change] of Object.entries({ saved: null, ...CONTENT_CHANGES })) {
  test(`S1 [${state}]: drafted and sent in the same state, the email is true at send`, async () => {
    const base = await draftShare(t, asha, model);
    if (change) await change(base.reportId);
    const d = await draftShare(t, asha, model, { reportId: base.reportId });
    const r = await approve(t, asha, d.proposalId, d.preview.hash);
    assert.equal(r.status, 200);
    sendDue(t);
    const sent = sentFor(r.body.id);
    assert.equal(sent.length, 2);
    for (const e of sent) assertEmailTrue(assert, t.ctx.store, e, { title: titleOf(base.reportId) });
  });
}

test("S1 [deleted]: a deleted report can't be drafted into an email", async () => {
  const base = await draftShare(t, asha, model);
  await CHANGES.trashed(t, asha, base.reportId);
  const d = await draftShare(t, asha, model, { reportId: base.reportId });
  assert.equal(d.proposalId, undefined);
});

test("S1 [deleted then restored]: the restored report can be sent, and it's true", async () => {
  const base = await draftShare(t, asha, model);
  await CHANGES.trashed(t, asha, base.reportId);
  await t.post(`/api/reports/${base.reportId}/restore`, asha);
  const d = await draftShare(t, asha, model, { reportId: base.reportId });
  const r = await approve(t, asha, d.proposalId, d.preview.hash);
  sendDue(t);
  for (const e of sentFor(r.body.id)) assertEmailTrue(assert, t.ctx.store, e);
});

// ---------- S2: drafted earlier, the record changes, then approved ----------
for (const [state, change] of Object.entries(CONTENT_CHANGES)) {
  test(`S2 [${state}]: approving what you saw before the change is refused; the fresh version can be approved`, async () => {
    const d = await draftShare(t, asha, model);
    await change(d.reportId);
    const stale = await approve(t, asha, d.proposalId, d.preview.hash);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, "changed_since_preview");
    const fresh = await preview(t, asha, d.proposalId);
    assert.equal(fresh.changedSinceDraft, state !== "renamed");
    const ok = await approve(t, asha, d.proposalId, fresh.hash);
    assert.equal(ok.status, 200);
    sendDue(t);
    for (const e of sentFor(ok.body.id)) assertEmailTrue(assert, t.ctx.store, e, { title: titleOf(d.reportId) });
  });
}
test("S2 [deleted]: approving after the report was deleted is refused", async () => {
  const d = await draftShare(t, asha, model);
  await CHANGES.trashed(t, asha, d.reportId);
  const r = await approve(t, asha, d.proposalId, d.preview.hash);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "report_deleted");
});
test("S2 [expired]: approving after the request expired is refused", async () => {
  const d = await draftShare(t, asha, model);
  t.clock.advance(16 * 60_000);
  assert.equal((await approve(t, asha, d.proposalId, d.preview.hash)).status, 410);
});

// ---------- S3: approved and scheduled, then the record changes inside the undo window ----------
for (const [state, change] of Object.entries({ ...CONTENT_CHANGES, deleted: (id) => CHANGES.trashed(t, asha, id) })) {
  test(`S3 [${state}]: a change inside the undo window stops the send`, async () => {
    const d = await draftShare(t, asha, model);
    const r = await approve(t, asha, d.proposalId, d.preview.hash);
    t.clock.advance(5_000);
    await change(d.reportId);
    sendDue(t);
    assert.equal(sentFor(r.body.id).length, 0);
    const s = (await t.get(`/api/shares/${r.body.id}`, asha)).body;
    assert.equal(s.status, "blocked");
    assert.match(s.message, /^Not sent: /);
    assert.ok(t.ctx.store.readActivity().some((a) => a.result.startsWith("not sent")));
  });
}
test("S3 [paused]: a kill switch inside the undo window holds the email", async () => {
  const d = await draftShare(t, asha, model);
  const r = await approve(t, asha, d.proposalId, d.preview.hash);
  await t.post("/api/admin/pause", asha, { paused: true });
  sendDue(t);
  assert.equal(sentFor(r.body.id).length, 0);
  assert.equal((await t.get(`/api/shares/${r.body.id}`, asha)).body.status, "held");
  await t.post("/api/admin/pause", asha, { paused: false });
});
test("S3 [deleted then restored inside the window]: the same content goes out, and it's true", async () => {
  const d = await draftShare(t, asha, model);
  const r = await approve(t, asha, d.proposalId, d.preview.hash);
  await CHANGES.trashed(t, asha, d.reportId);
  await t.post(`/api/reports/${d.reportId}/restore`, asha);
  sendDue(t);
  const sent = sentFor(r.body.id);
  assert.equal(sent.length, 2);
  for (const e of sent) assertEmailTrue(assert, t.ctx.store, e);
});

// ---------- S4: drafted, the record changes, staff change one word and approve ----------
for (const [state, change] of Object.entries(CONTENT_CHANGES)) {
  test(`S4 [${state}]: editing the note doesn't launder the old figures`, async () => {
    const d = await draftShare(t, asha, model);
    await change(d.reportId);
    // the person edits the note, but approves against the version they saw before the change
    const r = await approve(t, asha, d.proposalId, d.preview.hash, { note: "Thanks all, see below." });
    assert.equal(r.status, 409);
    assert.equal(sentFor(r.body?.id).length, 0);
  });
}

// ---------- S5: staff edit first and approve, then the record changes before it goes out ----------
for (const [state, change] of Object.entries({ ...CONTENT_CHANGES, deleted: (id) => CHANGES.trashed(t, asha, id) })) {
  test(`S5 [${state}]: an edited, approved email is stopped if the record changes before it goes out`, async () => {
    const d = await draftShare(t, asha, model);
    const edited = await preview(t, asha, d.proposalId, { note: "For Monday's board call.", contactIds: ["c-lena-fischer"], greeting: "g_hello" });
    const r = await approve(t, asha, d.proposalId, edited.hash, { note: "For Monday's board call.", contactIds: ["c-lena-fischer"], greeting: "g_hello" });
    assert.equal(r.status, 200);
    await change(d.reportId);
    sendDue(t);
    assert.equal(sentFor(r.body.id).length, 0);
  });
}

// ---------- S6: like S4, but the "edit" only changes spacing, punctuation or capitals of a template sentence ----------
test("S6: a template sentence pasted into the note with new spacing/capitals is still the template's, and must still be true", async () => {
  const d = await draftShare(t, asha, model);
  const old = d.preview.emails[0].lines.find((l) => l.id === "report:no_total").text;
  assert.match(old, /No overall total: East, Sep 2026 is missing/);
  const variants = [old.toUpperCase(), old.replace(/ /g, "  "), old.replace(/[,:.]/g, ""), ` ${old.toLowerCase()} `];

  // While it's still true, keeping it is fine.
  const stillTrue = await preview(t, asha, d.proposalId, { note: variants[0] });
  assert.deepEqual(stillTrue.problems, []);

  // The record changes: East Sep arrives, so "no overall total" is no longer true.
  CHANGES.eastSepArrives(t);
  for (const v of variants) {
    const p = await preview(t, asha, d.proposalId, { note: v });
    assert.equal(p.problems[0]?.type, "stale", `variant ${JSON.stringify(v)}`);
    const r = await approve(t, asha, d.proposalId, p.hash, { note: v });
    assert.equal(r.status, 422);
  }
  // A note in the person's own words is fine, and what goes out matches the records now.
  const own = await preview(t, asha, d.proposalId, { note: "East's September invoices are in now." });
  const r = await approve(t, asha, d.proposalId, own.hash, { note: "East's September invoices are in now." });
  assert.equal(r.status, 200);
  sendDue(t);
  for (const e of sentFor(r.body.id)) {
    assertEmailTrue(assert, t.ctx.store, e);
    assert.ok(!e.lines.some((l) => normaliseSentence(l.text) === normaliseSentence(old)));
  }
});

test("S6 at send time: a still-true pasted sentence that turns false inside the window is stopped", async () => {
  const d = await draftShare(t, asha, model);
  const old = d.preview.emails[0].lines.find((l) => l.id === "report:no_total").text;
  const p = await preview(t, asha, d.proposalId, { note: old.toUpperCase() });
  const r = await approve(t, asha, d.proposalId, p.hash, { note: old.toUpperCase() });
  assert.equal(r.status, 200);
  CHANGES.eastSepArrives(t);
  sendDue(t);
  assert.equal(sentFor(r.body.id).length, 0);
});
