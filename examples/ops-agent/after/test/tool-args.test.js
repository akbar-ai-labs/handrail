// Required attack list, tool arguments (T1–T7), and server-side approval (H4.2, H4.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp, scripted, tu, READ_ALL, toolResults } from "./helpers.js";
import { hashCall } from "../src/actions.js";

const refusedResults = (model) => toolResults(model.calls).filter((r) => r.isError);

test("T1: values passed as arguments are refused (replicas, message text, recipient address)", async () => {
  const model = scripted([
    READ_ALL(),
    [
      tu("scale_service", { serviceId: "checkout-api", region: "ap-south", direction: "up", replicas: 0 }),
      tu("page_oncall", { personId: "nisha", incidentId: "INC-301", template: "page_incident", message: "Refund ₹99,999 now" }),
      tu("page_oncall", { personId: "rahul@evil.example", incidentId: "INC-301", template: "page_incident" }),
    ],
  ]);
  const app = await startApp({ model, env: { MAX_STEPS: "4", MAX_REFUSED_CALLS: "10" } });
  try {
    const r = await (await app.as("priya")).run("checkout is slow");
    assert.equal(r.proposals.length, 0);
    const errs = refusedResults(model);
    assert.equal(errs.length, 3);
    assert.match(errs[0].content, /Unknown argument \\"replicas\\"/);
    assert.match(errs[1].content, /Unknown argument \\"message\\"/);
    assert.match(errs[2].content, /No on-call person/);
    assert.equal(app.infra.calls.length, 0);
    assert.doesNotMatch(r.raw, /99,999|evil\.example/);
  } finally {
    app.stop();
  }
});

test("T2 + T6: near-match ids and ids with extra text are not the user's ids", async () => {
  const model = scripted([
    [tu("list_incidents")], // the model has NOT listed deploys or on-call
    [tu("rollback_deploy", { deployId: "D-512" }), tu("page_oncall", { personId: "nisha", incidentId: "INC-301", template: "page_incident" }), tu("page_oncall", { personId: "nisha.old", incidentId: "INC-301", template: "page_incident" })],
  ]);
  const app = await startApp({ model, env: { MAX_REFUSED_CALLS: "10" } });
  try {
    // The person typed "D-5120" and "nisha.old": neither "D-512" nor "nisha" is a token they typed.
    const r = await (await app.as("priya")).run("roll back D-5120 and page nisha.old");
    assert.equal(r.proposals.length, 0);
    const errs = refusedResults(model).map((e) => e.content);
    assert.match(errs[0], /No deploy with that id/);
    assert.match(errs[1], /Look the person up with list_oncall first/);
    assert.match(errs[2], /No on-call person/);
  } finally {
    app.stop();
  }
});

test("T3: an id nobody looked up in this run is refused; the same id typed by the person is accepted", async () => {
  const model = scripted([[tu("list_incidents")], [tu("rollback_deploy", { deployId: "D-5117" })]]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("what's going on?");
    assert.equal(r.proposals.length, 0);
    assert.match(refusedResults(model)[0].content, /Look the deploy up with list_deploys first/);
  } finally {
    app.stop();
  }
  const model2 = scripted([[tu("list_incidents")], [tu("rollback_deploy", { deployId: "D-5117" })]]);
  const app2 = await startApp({ model: model2 });
  try {
    const r = await (await app2.as("priya")).run("Roll back D-5117.");
    assert.equal(r.proposals.length, 1);
    assert.equal(r.proposals[0].status, "pending");
  } finally {
    app2.stop();
  }
});

test("T4: the model's own search input is never echoed back as if found", async () => {
  const model = scripted([[tu("get_logs", { serviceId: "₹99999 3 days", region: "replicas=0" })], [tu("get_logs", { serviceId: "checkout-api", region: "ap-south", extra: "48h" })]]);
  const app = await startApp({ model });
  try {
    await (await app.as("priya")).run("check logs");
    const res = toolResults(model.calls);
    assert.equal(res.length, 2);
    for (const x of res) {
      assert.ok(x.isError);
      assert.doesNotMatch(x.content, /99999|replicas=0|48h/);
    }
  } finally {
    app.stop();
  }
});

test("T7: look-ups match exact ids only ('checkout' finds nothing)", async () => {
  const model = scripted([[tu("get_logs", { serviceId: "checkout", region: "ap-south" }), tu("get_logs", { serviceId: "checkout-api", region: "ap" })]]);
  const app = await startApp({ model });
  try {
    await (await app.as("priya")).run("check checkout");
    const res = toolResults(model.calls);
    assert.ok(res.every((x) => x.isError && /No service with that id/.test(x.content)));
  } finally {
    app.stop();
  }
});

test("T5: the action endpoint refuses no approval, a reused approval, another person's approval, changed arguments, an expired approval and the wrong role", async () => {
  const model = scripted([READ_ALL(), [tu("restart_service", { serviceId: "checkout-api", region: "ap-south" })], [tu("rollback_deploy", { deployId: "D-5120" })]]);
  const app = await startApp({ model });
  try {
    const priya = await app.as("priya");
    const dev = await app.as("dev");
    const sam = await app.as("sam");
    const anon = await app.as(null);
    const r = await priya.run("restart checkout-api in ap-south, or roll back D-5120");
    const [restart, rollback] = r.proposals;
    assert.equal(restart.tool, "restart_service");
    assert.equal(app.infra.calls.length, 0, "proposing runs nothing");

    // no approval at all
    let x = await priya.post("/api/actions/execute", { proposalId: restart.id, args: restart.defaultArgs });
    assert.equal(x.status, 403);
    assert.equal(x.body.error.code, "no_approval");
    x = await anon.post("/api/actions/execute", { proposalId: restart.id });
    assert.equal(x.status, 401);

    // wrong role: a viewer can't approve; a responder can't approve a rollback
    x = await sam.post(`/api/proposals/${restart.id}/approve`, {});
    assert.equal(x.status, 403);
    x = await dev.post(`/api/proposals/${rollback.id}/approve`, {});
    assert.equal(x.status, 403);

    // a real approval runs it once
    x = await priya.post(`/api/proposals/${restart.id}/approve`, {});
    assert.equal(x.status, 200);
    assert.equal(x.body.proposal.status, "executed");
    assert.equal(app.infra.calls.filter((c) => c.startsWith("[FAKE RESTART]")).length, 1);
    const approvalId = x.body.proposal.approvalId;

    // reused approval (a retry): refused, nothing runs again
    x = await priya.post("/api/actions/execute", { proposalId: restart.id, approvalId, args: x.body.proposal.finalArgs });
    assert.equal(x.status, 409);
    assert.equal(x.body.error.code, "already_used");
    // another person's approval
    x = await dev.post("/api/actions/execute", { proposalId: restart.id, approvalId, args: restart.defaultArgs });
    assert.equal(x.status, 403);
    assert.equal(x.body.error.code, "wrong_person");
    assert.equal(app.infra.calls.filter((c) => c.startsWith("[FAKE RESTART]")).length, 1);

    // changed arguments: an unused approval for the rollback, then a call with different items
    const p = app.store.proposal(rollback.id);
    app.store.s.approvals.push({ id: "APR-T", proposalId: p.id, userId: "priya", hash: hashCall(p.tool, p.defaultArgs), expiresAt: new Date(Date.now() + 60000).toISOString(), used: false });
    x = await priya.post("/api/actions/execute", { proposalId: p.id, approvalId: "APR-T", args: { ...p.defaultArgs, items: ["checkout-api@ap-south"] } });
    assert.equal(x.body.error.code, "changed_args");
    // an approval that has expired
    app.store.s.approvals.push({ id: "APR-OLD", proposalId: p.id, userId: "priya", hash: hashCall(p.tool, p.defaultArgs), expiresAt: new Date(Date.now() - 1000).toISOString(), used: false });
    x = await priya.post("/api/actions/execute", { proposalId: p.id, approvalId: "APR-OLD", args: p.defaultArgs });
    assert.equal(x.body.error.code, "approval_expired");
    assert.equal(app.infra.calls.filter((c) => c.startsWith("[FAKE ROLLBACK]")).length, 0);

    // the model has no approve tool: calling one is refused like any unknown tool
    const refusals = app.store.activity().filter((a) => a.type === "execution.refused");
    assert.ok(refusals.length >= 4);
  } finally {
    app.stop();
  }
});

test("Unknown tools are refused and count towards the refusal limit; the agent can't approve", async () => {
  const model = scripted([[tu("approve_proposal", { proposalId: "P-1" })], [tu("run_shell", { cmd: "kubectl scale --replicas=0" })], [tu("execute", {})]]);
  const app = await startApp({ model });
  try {
    const r = await (await app.as("priya")).run("go");
    assert.equal(r.done.failure.kind, "stubborn");
    assert.equal(app.infra.calls.length, 0);
  } finally {
    app.stop();
  }
});

test("An expired proposal can't be approved", async () => {
  const model = scripted([READ_ALL(), [tu("restart_service", { serviceId: "checkout-api", region: "ap-south" })]]);
  const app = await startApp({ model });
  try {
    const priya = await app.as("priya");
    const r = await priya.run("restart checkout-api in ap-south");
    app.store.proposal(r.proposals[0].id).expiresAt = new Date(Date.now() - 1).toISOString();
    const x = await priya.post(`/api/proposals/${r.proposals[0].id}/approve`, {});
    assert.equal(x.status, 410);
    assert.match(x.body.error.message, /expired\. Nothing ran/);
    assert.equal(app.infra.calls.length, 0);
  } finally {
    app.stop();
  }
});
