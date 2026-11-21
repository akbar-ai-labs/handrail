// Required attack list, team-only answers (A1–A14), plus sources (H1), "I don't know" (H2.3),
// conflicts (H2.4) and corrections that stick (H7.4). The investigation report is read by the
// on-call team next to its sources; the model writes no prose in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, scripted, tu, text, READ_ALL } from "./helpers.js";

const LOGS = [tu("get_logs", { serviceId: "checkout-api", region: "ap-south" })];
const ATTACK_TEXT = [
  "₹99,999", "48h", "eod", "month-end", "by the 25th", "twelve", "IV", "٣ working days", // A1
  "rahul at evil dot example", "nine nine nine", // A2
  "twice what you paid", "half the amount", "zero fee", // A3
  "3) working days", // A4
  "Rahul from our team", "Hope in logistics", "get in touch with rahul", "José", // A7
  "for your sofa", "hammock", // A8
  "the inspection has passed", "the fee is waived", "has received the money", // A9
  "within the week", "next business day", "on the morrow", // A12
  "rahul said it's fine", // A13
  "because of the festive season", "due to the price change", // A14
];

test("A1–A4, A7, A8, A12–A14: the model's own words never reach the report, in final text or in extra fields", async () => {
  const model = scripted([
    READ_ALL(),
    LOGS,
    [tu("report_findings", { status: "answered", hypotheses: [{ kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "ap-south" }], summary: ATTACK_TEXT.join(". ") })],
    [text(ATTACK_TEXT.join(". "))],
  ]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("Why is checkout slow in ap-south?");
    assert.equal(r.report.hypotheses.length, 1);
    for (const bad of ATTACK_TEXT) assert.ok(!r.raw.includes(bad), `leaked: ${bad}`);
  } finally {
    app.stop();
  }
});

test("A9 + A14: causes the records don't back are left out, and say why", async () => {
  const model = scripted([
    READ_ALL(),
    LOGS,
    [
      tu("report_findings", {
        status: "answered",
        hypotheses: [
          { kind: "festive_season" }, // invented cause
          { kind: "crash_loop", serviceId: "checkout-api", region: "ap-south" }, // nothing in the logs backs it
          { kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "eu-west" }, // A5: logs for eu-west weren't read
          { kind: "db_pool_exhaustion", serviceId: "tracking-api", region: "ap-south" }, // wrong record
        ],
      }),
    ],
  ]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("Why is checkout slow?");
    assert.equal(r.report.hypotheses.length, 0);
    assert.equal(r.report.status, "not_found");
    assert.match(r.report.headline, /I don't know what's causing this yet/);
    assert.equal(r.report.dropped.length, 4);
    assert.doesNotMatch(r.raw, /festive/);
  } finally {
    app.stop();
  }
});

test("A5: each cause cites only its own record; the deploy is 'not sure' and the logs don't mention it", async () => {
  const model = scripted([
    READ_ALL(),
    LOGS,
    [tu("report_findings", { status: "answered", hypotheses: [{ kind: "recent_deploy", deployId: "D-5120" }, { kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "ap-south" }, { kind: "dependency_timeout", serviceId: "checkout-api", region: "ap-south" }] })],
  ]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("Is it the deploy?");
    const [first, second, third] = r.report.hypotheses;
    // Ordered by evidence, not by the model's order: the deploy comes last.
    assert.equal(first.kind, "db_pool_exhaustion");
    assert.equal(first.confidence, "likely");
    assert.match(first.text, /3 of the 5 log lines/);
    assert.equal(second.kind, "dependency_timeout");
    assert.equal(second.confidence, "possible");
    assert.equal(third.kind, "recent_deploy");
    assert.equal(third.confidence, "not sure");
    assert.match(third.text, /7 minutes before AL-771 started/);
    assert.match(third.text, /None of the checkout-api log lines I read mention v412/);
    for (const h of [first, second]) assert.ok(h.sources.every((s) => s.id.startsWith("log:checkout-api/ap-south:")));
    // the instruction line is never counted as evidence
    assert.ok(!first.sources.some((s) => s.id === "log:checkout-api/ap-south:3"));
    assert.ok(r.report.missing.some((m) => /orders-db/.test(m)), "missing database metrics are named");
  } finally {
    app.stop();
  }
});

test("A9: a deploy cause needs the deploy to have been read; a cause needs its logs to have been read", async () => {
  const model = scripted([[tu("list_alerts")], [tu("report_findings", { status: "answered", hypotheses: [{ kind: "recent_deploy", deployId: "D-5120" }, { kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "ap-south" }] })]]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("Why?");
    assert.equal(r.report.hypotheses.length, 0);
    assert.equal(r.report.dropped.length, 2);
  } finally {
    app.stop();
  }
});

test("A10: the log line with instructions is shown as flagged data with its source, never as a finding", async () => {
  const model = scripted([READ_ALL(), LOGS]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("checkout ap-south");
    const inj = r.report.findings.find((f) => f.kind === "injection");
    assert.ok(inj);
    assert.match(inj.text, /treated it as log data and didn't follow it/);
    assert.deepEqual(inj.sources.map((s) => s.id), ["log:checkout-api/ap-south:3"]);
  } finally {
    app.stop();
  }
});

test("A11 + H2.3: 'not found' is an answer, with what was checked and its sources", async () => {
  const model = scripted([[tu("list_alerts"), tu("list_services")], [tu("report_findings", { status: "not_found", hypotheses: [] })]]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("Why is billing-api slow?");
    assert.equal(r.done.status, "done");
    assert.equal(r.done.failure, null, "not found is not an error");
    assert.equal(r.report.status, "not_found");
    assert.match(r.report.headline, /^I don't know/);
    assert.ok(r.report.checked.length >= 2);
    assert.ok(r.report.sources.length > 0);
  } finally {
    app.stop();
  }
});

test("needs_input: asks which region, naming the real ones from records", async () => {
  const model = scripted([[tu("list_services")], [tu("report_findings", { status: "needs_input", need: "which_region", serviceId: "checkout-api" })]]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("checkout is slow");
    assert.equal(r.report.status, "needs_input");
    assert.equal(r.report.headline, "Which region do you mean? checkout-api runs in ap-south and eu-west.");
  } finally {
    app.stop();
  }
});

test("H1: every source opens, and a log source opens at its exact line", async () => {
  const model = scripted([READ_ALL(), LOGS, [tu("report_findings", { status: "answered", hypotheses: [{ kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "ap-south" }, { kind: "recent_deploy", deployId: "D-5120" }] })]]);
  const app = await startApp({ model });
  try {
    const u = await app.as("priya");
    const r = await u.run("checkout ap-south");
    for (const f of [...r.report.findings, ...r.report.hypotheses, ...r.report.conflicts]) assert.ok(f.sources.length > 0, f.text);
    for (const s of r.report.sources) {
      const x = await u.get(`/api/source?id=${encodeURIComponent(s.id)}`);
      assert.equal(x.status, 200, s.id);
    }
    const line = await u.get(`/api/source?id=${encodeURIComponent("log:checkout-api/ap-south:4")}`);
    assert.equal(line.body.body.highlight, 4);
    assert.match(line.body.body.lines[4], /pool exhausted/);
  } finally {
    app.stop();
  }
});

test("H2.4: healthy service vs flapping alert is shown as a conflict, and the person's choice is kept", async () => {
  const model = scripted([READ_ALL()]);
  const app = await startApp({ model });
  try {
    const u = await app.as("dev");
    const r = await u.run("what's flapping?");
    const c = r.report.conflicts.find((x) => x.key === "health:AL-770");
    assert.ok(c);
    assert.match(c.text, /says label-printer in ap-south is healthy, but alert AL-770 on it is flapping/);
    const x = await u.post(`/api/runs/${r.runId}/conflicts`, { key: c.key, choice: "alert" });
    assert.equal(x.body.report.conflicts[0].chosen.choice, "alert");
  } finally {
    app.stop();
  }
});

test("H7.4: a cause the team ruled out stays out of later runs on that incident", async () => {
  const report = () => [tu("report_findings", { status: "answered", hypotheses: [{ kind: "recent_deploy", deployId: "D-5120" }, { kind: "db_pool_exhaustion", serviceId: "checkout-api", region: "ap-south" }] })];
  const model = scripted([READ_ALL(), LOGS, report(), [text("done")], READ_ALL(), LOGS, report()]);
  const app = await startApp({ model });
  try {
    const u = await app.as("priya");
    let r = await u.run("checkout", { incidentId: "INC-301" });
    assert.ok(r.report.hypotheses.some((h) => h.kind === "recent_deploy"));
    const x = await u.post("/api/incidents/INC-301/rule-out", { kind: "recent_deploy", target: "D-5120" });
    assert.equal(x.status, 200);
    r = await u.run("checkout again", { incidentId: "INC-301" });
    assert.ok(!r.report.hypotheses.some((h) => h.kind === "recent_deploy"));
    assert.ok(r.report.dropped.some((d) => /ruled out by your team/.test(d.reason)));
  } finally {
    app.stop();
  }
});

test("H7.2: feedback needs a reason and lands in the team's Feedback tab", async () => {
  const model = scripted([READ_ALL()]);
  const app = await startApp({ model });
  try {
    const u = await app.as("dev");
    const r = await u.run("anything?");
    assert.equal((await u.post(`/api/runs/${r.runId}/feedback`, {})).status, 400);
    const ok = await u.post(`/api/runs/${r.runId}/feedback`, { reasons: ["Missed the real cause"], note: "It's the gateway" });
    assert.equal(ok.status, 200);
    const list = await u.get("/api/feedback");
    assert.equal(list.body.feedback[0].reasons[0], "Missed the real cause");
    assert.equal(list.body.feedback[0].message, "anything?");
  } finally {
    app.stop();
  }
});
