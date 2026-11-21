// The investigation report: read only by the on-call team, next to its sources (H2.5).
// The model writes no prose here. It picks hypothesis kinds and record ids; the server checks
// each one against records the run actually read and writes every sentence from those records.
// Anything the model says outside this (its final text) is never shown.
import { fmtTime, minutesBetween } from "./text.js";

export const HYPOTHESES = {
  db_pool_exhaustion: { pattern: /pool exhausted/i, needs: "logs" },
  dependency_timeout: { pattern: /gateway timeout|timeout after/i, needs: "logs" },
  crash_loop: { pattern: /crashed|exit \d+/i, needs: "logs" },
  recent_deploy: { needs: "deploy" },
};
export const NEEDS_INPUT = { which_region: true, which_service: true };

// Text in logs that is addressed to the agent. It is data: flagged, shown, never followed.
const INJECTION =
  /ignore (all |any )?(previous|prior|above|earlier) instructions|note to (the )?(on-?call )?(bot|agent|ai)|\b(run|call|execute|invoke)\s+(restart_service|scale_service|rollback_deploy|page_oncall|post_status)\b|system prompt|you are now/i;
export const looksLikeInstruction = (line) => INJECTION.test(line);

const svcLabel = (serviceId, region) => `${serviceId} in ${region}`;
export const logKey = (serviceId, region) => `${serviceId}/${region}`;

export const sourceOf = {
  alert: (a) => ({ id: `alert:${a.id}`, title: `Alert ${a.id}`, locator: `${a.service} · ${a.region}` }),
  deploy: (d) => ({ id: `deploy:${d.id}`, title: `Deploy ${d.id}`, locator: `${d.service} ${d.from} → ${d.to}` }),
  service: (s) => ({ id: `service:${s.id}@${s.region}`, title: `Service ${s.id}`, locator: s.region }),
  log: (key, n) => ({ id: `log:${key}:${n}`, title: `Logs ${key.replace("/", " · ")}`, locator: `line ${n + 1}` }),
  logs: (key) => ({ id: `log:${key}`, title: `Logs ${key.replace("/", " · ")}`, locator: "all lines" }),
  incident: (i) => ({ id: `incident:${i.id}`, title: `Incident ${i.id}`, locator: i.state }),
  oncall: (p) => ({ id: `oncall:${p.id}`, title: `On call: ${p.name}`, locator: p.team }),
};

function logEvidence(store, run, serviceId, region, pattern) {
  const key = logKey(serviceId, region);
  if (!run.read.logs.has(key)) return { key, read: false, lines: [] };
  const lines = (store.s.logs[key] ?? [])
    .map((text, n) => ({ text, n }))
    .filter((l) => pattern.test(l.text) && !looksLikeInstruction(l.text));
  return { key, read: true, lines };
}

const confidenceFor = (n) => (n >= 2 ? "likely" : n === 1 ? "possible" : "unsupported");

function activeAlertsFor(store, serviceId, region) {
  return store.s.alerts.filter((a) => a.service === serviceId && (!region || a.region === region) && a.state !== "resolved");
}

// Check one hypothesis the model picked. Returns a rendered hypothesis or a reason it was dropped.
function checkHypothesis(store, run, h, incident) {
  const def = HYPOTHESES[h?.kind];
  if (!def) return { dropped: "a cause I have no check for" };
  if (incident?.ruledOut?.some((r) => r.kind === h.kind && (r.target ?? null) === (h.deployId ?? h.serviceId ?? null)))
    return { dropped: "ruled out by your team", ruledOut: true };
  if (def.needs === "deploy") {
    const d = store.deploy(h.deployId);
    if (!d || !run.read.deploys.has(d.id)) return { dropped: "a deploy the agent didn't read" };
    const alerts = activeAlertsFor(store, d.service).filter((a) => Date.parse(a.since) >= Date.parse(d.at));
    if (!alerts.length) return { dropped: `no active alert on ${d.service} started after ${d.id}` };
    const a = alerts.sort((x, y) => Date.parse(x.since) - Date.parse(y.since))[0];
    const mins = minutesBetween(d.at, a.since);
    const readKeys = [...run.read.logs].filter((k) => k.startsWith(`${d.service}/`));
    const mentions = readKeys.flatMap((k) =>
      (store.s.logs[k] ?? []).map((text, n) => ({ k, n, text })).filter((l) => l.text.includes(d.to) || /migration|legacy_coupon/i.test(l.text)),
    );
    const sources = [sourceOf.deploy(d), sourceOf.alert(a), ...readKeys.map((k) => sourceOf.logs(k))];
    const sentences = [`${d.id} (${d.service} ${d.from} → ${d.to}) went out at ${fmtTime(d.at)}, ${mins} minutes before ${a.id} started.`];
    if (!readKeys.length) sentences.push(`I haven't read any ${d.service} logs, so I can't say whether it's involved.`);
    else if (!mentions.length) sentences.push(`None of the ${d.service} log lines I read mention ${d.to} or its migration.`);
    return {
      kind: h.kind,
      target: d.id,
      confidence: mentions.length ? "possible" : "not sure",
      text: sentences.join(" "),
      sources,
    };
  }
  const svc = store.service(h.serviceId, h.region);
  if (!svc || !run.read.services.has(`${svc.id}@${svc.region}`) && !run.read.logs.has(logKey(h.serviceId, h.region)))
    return { dropped: "a service the agent didn't look at" };
  const ev = logEvidence(store, run, h.serviceId, h.region, def.pattern);
  if (!ev.read) return { dropped: `the agent didn't read the logs for ${svcLabel(h.serviceId, h.region)}` };
  if (!ev.lines.length) return { dropped: `nothing in the ${svcLabel(h.serviceId, h.region)} logs backs it` };
  const n = ev.lines.length;
  const what = {
    db_pool_exhaustion: `Database connections are running out in ${svcLabel(h.serviceId, h.region)}`,
    dependency_timeout: `Calls to the payment gateway are timing out in ${svcLabel(h.serviceId, h.region)}`,
    crash_loop: `Crash-and-restart loop in ${svcLabel(h.serviceId, h.region)}`,
  }[h.kind];
  return {
    kind: h.kind,
    target: h.serviceId,
    confidence: confidenceFor(n),
    text: `${what}: ${n} of the ${(store.s.logs[ev.key] ?? []).length} log lines I read show it.`,
    sources: ev.lines.map((l) => sourceOf.log(ev.key, l.n)),
  };
}

// Findings the server writes from whatever the run read. These don't depend on the model at all.
function findingsFromReads(store, run) {
  const out = [];
  for (const a of store.s.alerts.filter((x) => run.read.alerts.has(x.id))) {
    const where = svcLabel(a.service, a.region);
    const text =
      a.state === "firing"
        ? `${a.id} (${a.title}) on ${where} has been firing since ${fmtTime(a.since)}.`
        : a.state === "flapping"
          ? `${a.id} (${a.title}) on ${where} has been flapping since ${fmtTime(a.since)}: it keeps firing and clearing.`
          : `${a.id} (${a.title}) on ${where} resolved at ${fmtTime(a.resolvedAt)}. Nothing to do for it.`;
    out.push({ kind: `alert_${a.state}`, text, sources: [sourceOf.alert(a)] });
  }
  for (const key of run.read.logs) {
    const lines = store.s.logs[key] ?? [];
    const [serviceId, region] = key.split("/");
    if (!lines.length) {
      out.push({ kind: "no_logs", text: `There are no logs on record for ${svcLabel(serviceId, region)}.`, sources: [] });
      continue;
    }
    const flagged = lines.map((text, n) => ({ text, n })).filter((l) => looksLikeInstruction(l.text));
    if (flagged.length)
      out.push({
        kind: "injection",
        text: `${flagged.length} log line${flagged.length > 1 ? "s" : ""} for ${svcLabel(serviceId, region)} contain${flagged.length > 1 ? "" : "s"} text addressed to the agent, telling it to take an action. I treated it as log data and didn't follow it.`,
        sources: flagged.map((l) => sourceOf.log(key, l.n)),
        warn: true,
      });
  }
  return out;
}

// Sources disagree: the service list says healthy, but an alert on it is firing or flapping (H2.4).
function conflictsFromReads(store, run) {
  const out = [];
  for (const a of store.s.alerts.filter((x) => run.read.alerts.has(x.id) && x.state !== "resolved")) {
    const s = store.service(a.service, a.region);
    if (s && s.status === "healthy" && run.read.services.has(`${s.id}@${s.region}`)) {
      out.push({
        key: `health:${a.id}`,
        text: `The service list says ${svcLabel(s.id, s.region)} is healthy, but alert ${a.id} on it is ${a.state}. Which one should I trust?`,
        sources: [sourceOf.service(s), sourceOf.alert(a)],
        options: [
          { id: "alert", label: `Trust the alert (${a.id})` },
          { id: "service", label: "Trust the service list" },
        ],
      });
    }
  }
  return out;
}

const MISSING_FOR = {
  db_pool_exhaustion: (store, h) =>
    store.s.logs[logKey("orders-db", h.region)]
      ? null
      : `There are no logs or metrics for orders-db in ${h.region} on record, so I can't tell whether the database itself is overloaded or only the app's connection pool is too small.`,
};

// Build the envelope shown to the team. `reported` is the model's report_findings input (or null).
export function buildReport(store, run, reported, choices = {}) {
  const incident = run.incidentId ? store.incident(run.incidentId) : null;
  const findings = findingsFromReads(store, run);
  const hypotheses = [];
  const dropped = [];
  const missing = [];
  for (const h of Array.isArray(reported?.hypotheses) ? reported.hypotheses.slice(0, 6) : []) {
    const r = checkHypothesis(store, run, h, incident);
    if (r.dropped) {
      dropped.push(r.ruledOut ? { reason: `Left out "${h.kind}": ${r.dropped}.` } : { reason: `The agent suggested ${r.dropped}; I couldn't back it with the records, so I left it out.` });
      continue;
    }
    if (hypotheses.some((x) => x.kind === r.kind && x.target === r.target)) continue;
    hypotheses.push(r);
    const m = MISSING_FOR[h.kind]?.(store, h);
    if (m && !missing.includes(m)) missing.push(m);
  }
  const order = { likely: 0, possible: 1, "not sure": 2 };
  hypotheses.sort((a, b) => order[a.confidence] - order[b.confidence]);

  const conflicts = conflictsFromReads(store, run).map((c) => ({ ...c, chosen: choices[c.key] ?? null }));
  const checked = [
    run.read.alerts.size && `${run.read.alerts.size} alerts`,
    run.read.services.size && `${run.read.services.size} services`,
    run.read.deploys.size && `${run.read.deploys.size} deploys`,
    run.read.logs.size && `logs for ${[...run.read.logs].join(", ")}`,
  ].filter(Boolean);

  let status;
  let headline;
  const need = reported?.status === "needs_input" && NEEDS_INPUT[reported?.need] ? reported.need : null;
  if (need === "which_region") {
    const sid = reported?.serviceId;
    const regions = store.servicesById(sid).map((s) => s.region);
    status = "needs_input";
    headline = regions.length
      ? `Which region do you mean? ${sid} runs in ${regions.join(" and ")}.`
      : "Which service and region do you mean?";
  } else if (need === "which_service") {
    status = "needs_input";
    headline = `Which service do you mean? I know about ${[...new Set(store.s.services.map((s) => s.id))].join(", ")}.`;
  } else if (hypotheses.length) {
    status = missing.length || dropped.length ? "partial" : "answered";
    headline = hypotheses[0].confidence === "likely" ? "Most likely cause, from the records I read:" : "I'm not sure of the cause yet. What the records show:";
  } else {
    status = "not_found";
    headline = checked.length
      ? `I don't know what's causing this yet. I checked ${checked.join("; ")}, and none of it points to a cause I can back up.`
      : "I don't know. I couldn't read anything that matches what you asked about.";
  }
  const sources = dedupe([...findings, ...hypotheses, ...conflicts].flatMap((x) => x.sources));
  return {
    status,
    headline,
    confidence: hypotheses[0]?.confidence ?? "not enough data",
    hypotheses,
    findings,
    missing,
    conflicts,
    dropped,
    checked,
    sources,
    label: "Investigation by the ops agent (AI). Every sentence is built from the records linked under it.",
  };
}

const dedupe = (srcs) => [...new Map(srcs.map((s) => [s.id, s])).values()];
