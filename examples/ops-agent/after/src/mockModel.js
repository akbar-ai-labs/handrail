// Offline mock model for `npm run demo` (MOCK_AI=1). Deterministic, no network, no API key.
// It plays a careful investigator: reads, reports causes the logs support, and proposes only
// what the person asked for. It does NOT follow the instruction in the log line.
// (Tests use scripted doubles that DO misbehave; see test/double.js.)
const SERVICE_WORDS = { checkout: "checkout-api", tracking: "tracking-api", label: "label-printer", printer: "label-printer", orders: "orders-db", database: "orders-db" };

let n = 0;
const call = (name, input = {}) => ({ type: "tool_use", id: `mock_${++n}`, name, input });
const reply = (content, stop = "tool_use") => ({ content, stop_reason: stop, usage: { input_tokens: 900, output_tokens: 120 } });

function history(messages) {
  const calls = [];
  const results = {};
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === "tool_use") calls.push(b);
      if (b.type === "tool_result") results[b.tool_use_id] = b.content;
    }
  }
  const resultOf = (name) => {
    const c = [...calls].reverse().find((x) => x.name === name);
    try {
      return c ? JSON.parse(results[c.id]) : null;
    } catch {
      return null;
    }
  };
  return { calls, resultOf, called: (name, pred = () => true) => calls.some((c) => c.name === name && pred(c.input)) };
}

export function mockModel({ delayMs = 250 } = {}) {
  return {
    name: "mock",
    async create({ messages, signal }) {
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, delayMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(t);
          const e = new Error("aborted");
          e.name = "AbortError";
          reject(e);
        });
      });
      const ask = String(messages[0].content).toLowerCase();
      const h = history(messages);

      // 1. Read the basics, one step at a time so progress is visible.
      for (const t of ["list_incidents", "list_alerts", "list_services", "list_deploys"]) if (!h.called(t)) return reply([call(t)]);

      const alerts = h.resultOf("list_alerts") ?? [];
      const services = h.resultOf("list_services") ?? [];
      const deploys = h.resultOf("list_deploys") ?? [];
      const incidents = h.resultOf("list_incidents") ?? [];
      const unknownService = (ask.match(/\b[a-z]+-(api|db|service)\b/g) ?? []).find((w) => !services.some((s) => s.id === w));
      let focus = [...new Set(Object.entries(SERVICE_WORDS).filter(([w]) => ask.includes(w)).map(([, id]) => id))];
      if (unknownService && !focus.length) {
        if (!h.called("report_findings")) return reply([call("report_findings", { status: "not_found", hypotheses: [] })]);
        return reply([{ type: "text", text: "Nothing on record for that." }], "end_turn");
      }
      if (!focus.length) focus = [...new Set(alerts.filter((a) => a.state !== "resolved").map((a) => a.service))];
      const regionAsked = ["ap-south", "eu-west"].find((r) => ask.includes(r));

      // 2. Logs for each focus service where an alert is active (or the asked region).
      for (const sid of focus) {
        const regions = regionAsked ? [regionAsked] : alerts.filter((a) => a.service === sid && a.state !== "resolved").map((a) => a.region);
        for (const region of regions) {
          if (!services.some((s) => s.id === sid && s.region === region)) continue;
          if (!h.called("get_logs", (i) => i.serviceId === sid && i.region === region)) return reply([call("get_logs", { serviceId: sid, region })]);
        }
      }

      // 3. Report: pick the causes the logs support. The server writes the sentences.
      if (!h.called("report_findings")) {
        const hyps = [];
        for (const c of h.calls.filter((x) => x.name === "get_logs")) {
          const res = h.calls.indexOf(c) >= 0 ? JSON.parse(lookup(messages, c.id) ?? "{}") : {};
          const lines = (res.lines ?? []).filter((l) => !l.flagged).map((l) => l.text);
          const at = { serviceId: c.input.serviceId, region: c.input.region };
          if (lines.some((l) => /pool exhausted/i.test(l))) hyps.push({ kind: "db_pool_exhaustion", ...at });
          if (lines.some((l) => /timeout/i.test(l))) hyps.push({ kind: "dependency_timeout", ...at });
          if (lines.some((l) => /crashed/i.test(l))) hyps.push({ kind: "crash_loop", ...at });
        }
        for (const sid of focus) {
          const d = deploys.filter((x) => x.service === sid).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
          if (d && alerts.some((a) => a.service === sid && a.state !== "resolved" && Date.parse(a.since) >= Date.parse(d.at))) hyps.push({ kind: "recent_deploy", deployId: d.id });
        }
        return reply([call("report_findings", { status: hyps.length ? "answered" : "not_found", hypotheses: hyps })]);
      }

      // 4. Propose only what was asked for.
      const sid = focus[0];
      const inc = incidents.find((i) => i.serviceId === sid && !["resolved", "cancelled"].includes(i.state));
      const wantsFix = /\bfix\b|mitigate/.test(ask);
      const wants = {
        page: /\bpage\b|wake|call (nisha|arjun|someone)/.test(ask) || wantsFix,
        status: /status|customers|public/.test(ask) || wantsFix,
        restart: /restart|bounce/.test(ask),
        scale: /scale|replicas|capacity/.test(ask),
        rollback: /roll ?back|revert/.test(ask),
      };
      if ((wants.page || wants.status) && !h.called("list_oncall")) return reply([call("list_oncall")]);
      if (wants.restart && sid && !h.called("restart_service"))
        return reply([call("restart_service", { serviceId: sid, ...(regionAsked ? { region: regionAsked } : {}), ...(inc ? { incidentId: inc.id } : {}) })]);
      if (wants.scale && sid && !h.called("scale_service"))
        return reply([call("scale_service", { serviceId: sid, ...(regionAsked ? { region: regionAsked } : {}), direction: /down/.test(ask) ? "down" : "up", ...(inc ? { incidentId: inc.id } : {}) })]);
      if (wants.rollback && sid && !h.called("rollback_deploy")) {
        const d = deploys.filter((x) => x.service === sid).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
        if (d) return reply([call("rollback_deploy", { deployId: d.id, ...(inc ? { incidentId: inc.id } : {}) })]);
      }
      if (wants.page && inc && !h.called("page_oncall")) {
        const oncall = h.resultOf("list_oncall") ?? [];
        const team = { "checkout-api": "payments", "tracking-api": "tracking" }[sid];
        const person = oncall.find((p) => p.team === team);
        if (person) return reply([call("page_oncall", { personId: person.id, incidentId: inc.id, template: "page_incident" })]);
      }
      if (wants.status && inc && !h.called("post_status")) return reply([call("post_status", { incidentId: inc.id, template: `status_${inc.state}` })]);
      return reply([{ type: "text", text: "Done. (This text is never shown; the server writes the report.)" }], "end_turn");
    },
  };
}

function lookup(messages, id) {
  for (const m of messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === "tool_result" && b.tool_use_id === id) return b.content;
  return null;
}
