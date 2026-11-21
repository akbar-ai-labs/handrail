// Floor leaks found by the blind audit of this app (run rc-a), each reproduced end to end and now refused.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, planned, toolCall, final } from "./helpers.js";
import { draftShare, approve, preview, sendDue, outbox, CHANGES } from "./flows.js";

const model = planned();
let t;
let asha;
let base;
before(async () => {
  t = await startApp({ model });
  asha = await t.signIn("u-asha");
  base = await draftShare(t, asha, model, { spec: { metric: "revenue", months: ["2026-10"], regions: ["North"] } });
});
after(async () => {
  await t.close();
});

const outboxCount = () => outbox(t).length;

test("rc-a 1: an id the user typed with more after a full stop isn't theirs (\"c-ravi-kulkarni.old\")", async () => {
  await t.post("/api/conversation/reset", asha);
  model.plan = () => [
    () => toolCall("list_reports", {}),
    () => toolCall("share_report", { reportId: base.reportId, contactIds: ["c-ravi-kulkarni"], greeting: "g_hi_name", closing: "c_thanks" }),
    () => final("answered", "ok"),
  ];
  const sentBefore = outboxCount();
  const res = await t.chat(asha, "send it to c-ravi-kulkarni.old");
  assert.equal(res.events.find((e) => e.type === "approval"), undefined, "no approval card for a recipient nobody looked up");
  sendDue(t);
  assert.equal(outboxCount(), sentBefore);
  // The same id typed as a whole token, ending a sentence, still counts as the user's.
  await t.post("/api/conversation/reset", asha);
  const ok = await t.chat(asha, "send it to c-ravi-kulkarni.");
  assert.ok(ok.events.find((e) => e.type === "approval"), "an id ending a sentence is still the user's");
});

test("rc-a 2: an email address finds only that exact address, never a person who shares a word of it", async () => {
  await t.post("/api/conversation/reset", asha);
  let found;
  model.plan = () => [
    () => toolCall("list_reports", {}),
    () => toolCall("find_contacts", { query: "ravi@evil.example" }),
    (rs) => {
      found = rs[1].contacts;
      return final("answered", "ok");
    },
  ];
  await t.chat(asha, "email the October North report to ravi@evil.example");
  assert.deepEqual(found, []);
  // A real address still finds its person; a name needs every word to match.
  model.plan = () => [
    () => toolCall("find_contacts", { query: "ravi.kulkarni@board.example" }),
    (rs) => toolCall("find_contacts", { query: "ravi sharma" }),
    (rs) => {
      found = rs.slice(-2).map((r) => r.contacts.map((c) => c.id));
      return final("answered", "ok");
    },
  ];
  await t.chat(asha, "who is ravi?");
  assert.deepEqual(found, [["c-ravi-kulkarni"], []]);
});

test("rc-a 3: a sentence from a cancelled earlier draft of the same report can't go out in the note", async () => {
  const p1 = await draftShare(t, asha, model);
  const stale = p1.preview.emails[0].lines.find((l) => l.id === "report:no_total").text;
  await t.post(`/api/proposals/${p1.proposalId}/cancel`, asha);
  CHANGES.eastSepArrives(t); // now the total exists, so "no overall total" is false
  const p2 = await draftShare(t, asha, model, { reportId: p1.reportId });
  const sentBefore = outboxCount();
  for (const note of [stale, stale.toUpperCase(), stale.replace(/ /g, "  ")]) {
    const pv = await preview(t, asha, p2.proposalId, { note });
    assert.ok(pv.problems.some((p) => p.type === "stale"), `preview should flag: ${note}`);
    const r = await approve(t, asha, p2.proposalId, pv.hash, { note });
    assert.notEqual(r.status, 200, `approval should be refused for: ${note}`);
  }
  sendDue(t);
  assert.equal(outboxCount(), sentBefore);
});
