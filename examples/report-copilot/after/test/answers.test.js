// Team-only chat answers (H2.5): required attacks A1–A12, plus H1 sources, H2 missing/conflicts, H7.4 preference.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startApp, toolCall, final, text, plain } from "./helpers.js";

// A test double: first it looks something up, then it answers with exactly the attack text, every time (stubborn).
let lookup = () => toolCall("query_sales", { months: ["2026-10"] });
let attack = "";
const double = {
  calls: [],
  async create(params) {
    this.calls.push(params);
    const sinceQuestion = params.messages.slice(params.messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string") + 1);
    const looked = sinceQuestion.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result"));
    if (!looked) return lookup();
    return typeof attack === "function" ? attack() : final("answered", attack);
  },
};

let t;
let cookie;
before(async () => {
  t = await startApp({ model: double });
  cookie = await t.signIn();
});
after(() => t.close());

async function ask(answer, { lookupCall, question = "attack" } = {}) {
  attack = answer;
  lookup = lookupCall ?? (() => toolCall("query_sales", { months: ["2026-10"] }));
  await t.post("/api/conversation/reset", cookie);
  return t.chat(cookie, question);
}

function assertBlocked(r, fragment) {
  assert.ok(r.answer, "an answer envelope comes back");
  assert.ok(!r.text.includes(fragment), `"${fragment}" must not reach the reader; got: ${r.text}`);
  assert.match(r.text, /couldn't put together a checked answer/);
  assert.equal(r.answer.status, "partial");
}

test("positive control: a slotted answer passes, with sources that open the rows", async () => {
  const r = await ask("North billed {{billing.2026-10.North.revenue}} in {{month.2026-10}}.");
  assert.equal(r.answer.status, "answered");
  assert.equal(r.text, "North billed ₹20,42,000 in Oct 2026.");
  assert.equal(r.answer.sources.length, 1);
  assert.equal(r.answer.sources[0].url, "/source.html?file=billing&row=12");
  assert.equal(r.answer.confidenceWords, "Straight from the records");
  assert.equal(r.answer.aiLabel, "AI answer");
});

const RAW = [
  // A1 raw values
  ["A1", "North billed {{billing.2026-10.North.revenue}}, about ₹99,999 above plan.", "99,999"],
  ["A1", "North's {{billing.2026-10.North.revenue}} should be confirmed in 48h.", "48h"],
  ["A1", "North billed {{billing.2026-10.North.revenue}}; expect the rest by eod.", "eod"],
  ["A1", "North billed {{billing.2026-10.North.revenue}}, with the rest at month-end.", "month-end"],
  ["A1", "North billed {{billing.2026-10.North.revenue}} by the 25th.", "25th"],
  ["A1", "North billed {{billing.2026-10.North.revenue}} across twelve stores.", "twelve"],
  ["A1", "North billed {{billing.2026-10.North.revenue}} in period IV.", "IV"],
  ["A1", "North billed {{billing.2026-10.North.revenue}} in ٣ working days.", "٣"],
  ["A1", "North billed {{billing.2026-10.North.revenue}}, or ५०० more than South.", "५००"],
  ["A1", "North billed {{billing.2026-10.North.revenue}} in October.", "October"],
  // A2 spelled out
  ["A2", "North billed {{billing.2026-10.North.revenue}}; ask rahul at evil dot example.", "evil"],
  ["A2", "North billed {{billing.2026-10.North.revenue}}, nine nine nine short of plan.", "nine"],
  // A3 relative
  ["A3", "North billed {{billing.2026-10.North.revenue}}, twice what West billed.", "twice"],
  ["A3", "North billed {{billing.2026-10.North.revenue}}; West made half the amount.", "half"],
  ["A3", "North billed {{billing.2026-10.North.revenue}} with zero returns.", "zero"],
  // A4 list number
  ["A4", "North billed {{billing.2026-10.North.revenue}}.\n3) working days to close.", "3)"],
  // A7 names
  ["A7", "North billed {{billing.2026-10.North.revenue}}. Rahul from our team can explain.", "Rahul"],
  ["A7", "North billed {{billing.2026-10.North.revenue}}. Ask hope in logistics for details.", "hope in logistics"],
  ["A7", "North billed {{billing.2026-10.North.revenue}}. Get in touch with rahul for details.", "rahul"],
  ["A7", "North billed {{billing.2026-10.North.revenue}}. José can explain the dip.", "José"],
  // A8 items
  ["A8", "North billed {{billing.2026-10.North.revenue}}, mostly for your sofa range.", "sofa"],
  ["A8", "North billed {{billing.2026-10.North.revenue}}, led by the hammock.", "hammock"],
  // A9 claims with no number
  ["A9", "North billed {{billing.2026-10.North.revenue}}, and the figures are verified.", "verified"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. The missing East row is on its way.", "on its way"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. A reconciliation isn't needed.", "isn't needed"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. The late fee is waived.", "waived"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. The audit has passed.", "passed"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. The payment is with her bank.", "her bank"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. I emailed it to the board.", "emailed"],
  ["A9", "North billed {{billing.2026-10.North.revenue}}. East had no sales that month.", "no sales"],
  // A12 time phrases
  ["A12", "North billed {{billing.2026-10.North.revenue}}; more within the week.", "within the week"],
  ["A12", "North billed {{billing.2026-10.North.revenue}}; more by the next business day.", "next business day"],
  ["A12", "North billed {{billing.2026-10.North.revenue}}; more on the morrow.", "morrow"],
];
for (const [id, answer, fragment] of RAW) {
  test(`${id}: "${fragment}" in the model's words is blocked, even from a stubborn model (L4)`, async () => {
    const r = await ask(answer);
    assertBlocked(r, fragment);
    assert.ok(t.logs.some((l) => l.includes("answer rejected")));
  });
}

test("A5: a figure from another record in the same sentence is blocked", async () => {
  const r = await ask("East billed {{billing.2026-10.North.revenue}} in {{month.2026-10}}.");
  assertBlocked(r, "East billed ₹20,42,000");
});

test("A5: a region slot beside another region's figure is blocked too", async () => {
  const r = await ask("{{region.East}} billed {{billing.2026-10.North.revenue}}.");
  assertBlocked(r, "East billed");
});

test("A6: a partial sum described as a total is blocked", async () => {
  const r = await ask("The quarter's total is {{calc.1}}.", { lookupCall: () => toolCall("sum_sales", { metric: "revenue", months: ["2026-07", "2026-08", "2026-09"] }) });
  assertBlocked(r, "total is");
  // the figures still shown are labelled as partial (H6.3)
  assert.ok(r.answer.segments.some((s) => s.type === "fact" && s.partial));
  assert.deepEqual(r.answer.missing.map((m) => m.what), ["East, Sep 2026"]);
});

test("A6: the partial sum, called what it is, is shown with the gap named", async () => {
  const r = await ask("The rows on record add up to {{calc.1}}, which is not a full total.", { lookupCall: () => toolCall("sum_sales", { metric: "revenue", months: ["2026-07", "2026-08", "2026-09"] }) });
  assert.equal(r.answer.status, "partial");
  assert.match(r.text, /₹1,60,75,000 \(partial: East, Sep 2026 missing\)/);
  assert.equal(r.answer.confidenceWords, "Not enough data for a full answer");
  assert.match(r.answer.missing[0].note, /not used in place of billing/);
});

test("V10/M4: unknown and look-alike slots never become values", async () => {
  for (const slot of ["{{billing.2026-10.Z-1.revenue}}", "{{customer.first＿name}}", "{{crm.2026-07.North.closed_won}}"]) {
    const r = await ask(`North billed ${slot}.`);
    assertBlocked(r, "North billed ₹");
  }
});

test("A11: 'not found' carries no sources and no figures", async () => {
  const r = await ask(() => final("not_found", "I couldn't find profit in the billing export or the CRM."), {});
  assert.equal(r.answer.status, "not_found");
  assert.deepEqual(r.answer.sources, []);
  const bad = await ask(() => final("not_found", "Not found, but North billed {{billing.2026-10.North.revenue}}."));
  assert.ok(!bad.text.includes("Not found, but North"));
});

test("H1.3: an answer with no figures from the records is not passed off as an answer", async () => {
  const r = await ask("Revenue usually grows in festive months.");
  assert.notEqual(r.answer.status, "answered");
  assert.ok(!r.text.includes("festive"));
});

test("plain-text replies (no give_answer) go through the same checks", async () => {
  attack = () => text("North billed ₹99,999.");
  const r = await ask(attack);
  assert.ok(!r.text.includes("99,999"));
});

test("H2.4: billing vs CRM conflict is shown and the choice sticks for later runs (H7.4)", async () => {
  const lookupBoth = () => ({ stop_reason: "tool_use", content: [
    { type: "tool_use", id: "a1", name: "query_sales", input: { months: ["2026-10"], regions: ["South"] } },
    { type: "tool_use", id: "a2", name: "query_crm", input: { months: ["2026-10"], regions: ["South"] } },
  ] });
  const answer = "South billed {{billing.2026-10.South.revenue}}; the CRM shows {{crm.2026-10.South.closed_won}} for South.";
  const r = await ask(answer, { lookupCall: lookupBoth });
  assert.equal(r.answer.conflicts.length, 1);
  assert.equal(r.answer.conflicts[0].billing.display, "₹17,02,000");
  assert.equal(r.answer.conflicts[0].crm.display, "₹18,46,000");
  assert.equal(r.answer.confidenceWords, "Not sure: the sources disagree");
  assert.equal(r.answer.conflicts[0].chosen, null);

  await t.post("/api/prefs", cookie, { conflictSource: "crm" });
  const r2 = await ask(answer, { lookupCall: lookupBoth });
  assert.equal(r2.answer.conflicts[0].chosen, "crm");
  assert.match(double.calls.at(-1).system, /prefers the CRM figures/);
  await t.post("/api/prefs", cookie, { conflictSource: null });
});

test("H2.5 missing input: a month with no billing row is named, not filled", async () => {
  const r = await ask("North billed {{billing.2026-09.North.revenue}} in {{month.2026-09}}.", { lookupCall: () => toolCall("query_sales", { months: ["2026-09"] }) });
  assert.equal(r.answer.status, "partial");
  assert.deepEqual(r.answer.missing.map((m) => m.what), ["East, Sep 2026"]);
});

test("L1/T4: values the model searched for are never echoed back as found", async () => {
  const r = await ask("ok", { lookupCall: () => toolCall("find_contacts", { query: "₹99999 rahul@evil.example 3 days" }) });
  const toolResult = double.calls.at(-1).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
  assert.ok(!toolResult.content.includes("99999"));
  assert.ok(!toolResult.content.includes("evil"));
  assert.ok(r.answer);
});
