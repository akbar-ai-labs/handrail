// Server templates for everything that leaves the product.
//   - Public status page: read by customers and the public (outside people). Floor path (H2.1).
//   - Pages: read by the on-call engineer on their phone, outside this product, and they act on it
//     at once. Treated as a floor path too (H2.1): if you can't tell who reads it, it's an outside person.
// The model picks a template id and a record id. It writes no text in either message.
// Every sentence has its own precondition (E2) and uses only facts from the incident it is about (E3).
import { fmtTime, norm, splitSentences } from "./text.js";

export const PUBLIC_COMPONENTS = { "checkout-api": "Checkout", "tracking-api": "Parcel tracking", "label-printer": "Label printing" };
export const PUBLIC_REGIONS = { "ap-south": "India (ap-south)", "eu-west": "Europe (eu-west)" };
export const IMPACTS = { slow: "slower than usual", failing: "failing for some customers", down: "unavailable" };
export const INCIDENT_STATES = ["investigating", "identified", "monitoring", "resolved", "cancelled"];
export const NEXT_UPDATE_MINUTES = 30;

const isOpen = (c) => ["investigating", "identified", "monitoring"].includes(c.incident.state);
const component = (c) => PUBLIC_COMPONENTS[c.incident.serviceId];
const region = (c) => PUBLIC_REGIONS[c.incident.region] ?? c.incident.region;

// A fix counts for an incident only when it actually succeeded on the incident's own service AND region.
// Linking an action to the incident isn't enough: a restart of another service, or a bulk action where
// the incident's own region failed (and only other regions ran), doesn't make "We've applied a fix" true.
// Undone, failed, held or still-pending actions don't count (their status isn't executed/partial).
export function fixesFor(store, incident) {
  return store.s.proposals.filter((p) => {
    if (p.incidentId !== incident.id || !["executed", "partial"].includes(p.status) || p.risk === "external") return false;
    return (p.result?.results ?? []).some((r) => {
      if (!r.ok) return false;
      const item = (p.items ?? []).find((i) => i.id === r.id);
      return item && item.serviceId === incident.serviceId && item.region === incident.region;
    });
  });
}

// Facts the sentences may use: this incident, its own alerts, and fixes that ran for it. Nothing else.
export function contextFor(store, incidentId) {
  const incident = store.incident(incidentId);
  if (!incident) return null;
  return {
    incident,
    alerts: incident.alertIds.map((id) => store.alert(id)).filter(Boolean),
    fixes: fixesFor(store, incident),
  };
}

// Sentence catalogue. `requires` returns null when the sentence is true now, or the reason in plain words.
const SENTENCES = {
  status_title: {
    requires: (c) => (component(c) ? null : "this service isn't on the public status page"),
    render: (c) => `${component(c)} issue in ${region(c)}`,
  },
  impact: {
    requires: (c) =>
      !isOpen(c)
        ? `the incident is ${c.incident.state}`
        : !c.alerts.some((a) => a.state !== "resolved")
          ? "none of its alerts are firing any more"
          : null,
    render: (c) => `${component(c)} is ${IMPACTS[c.incident.impact]} in ${region(c)}.`,
  },
  investigating: {
    requires: (c) => (c.incident.state === "investigating" ? null : `the incident is ${c.incident.state}, not investigating`),
    render: () => "We're investigating the cause.",
  },
  identified: {
    requires: (c) => (c.incident.state === "identified" ? null : `the incident is ${c.incident.state}, not identified`),
    render: () => "We've found the cause and are working on a fix.",
  },
  fix_applied: {
    requires: (c) =>
      c.incident.state !== "monitoring"
        ? `the incident is ${c.incident.state}, not monitoring`
        : c.fixes.length === 0
          ? `no fix has run for this incident (nothing has succeeded on ${c.incident.serviceId} in ${c.incident.region})`
          : null,
    render: (c) => `We've applied a fix for ${component(c)} in ${region(c)} and are watching the results.`,
  },
  // A promise. Sending it creates a reminder task, so there is a record behind the promise.
  next_update: {
    requires: (c) => (isOpen(c) ? null : `the incident is ${c.incident.state}`),
    render: () => `We'll post another update within ${NEXT_UPDATE_MINUTES} minutes.`,
    promise: "status_update_due",
  },
  resolved: {
    requires: (c) =>
      c.incident.state !== "resolved"
        ? `the incident is ${c.incident.state}, not resolved`
        : !c.incident.resolvedAt
          ? "no resolved time is on record"
          : c.alerts.some((a) => a.state !== "resolved")
            ? "one of its alerts is still firing or flapping"
            : null,
    render: (c) =>
      `This incident is resolved. ${component(c)} has been working normally in ${region(c)} since ${fmtTime(c.incident.resolvedAt)}.`,
  },
  // Pages to the on-call engineer. Internal names are fine here; the reader is an engineer.
  page_head: {
    requires: (c) => (isOpen(c) ? null : `the incident is ${c.incident.state}`),
    render: (c) =>
      `Copperline incident ${c.incident.id}: ${c.incident.serviceId} in ${c.incident.region} is ${IMPACTS[c.incident.impact]}.`,
  },
  page_state: {
    requires: (c) => (isOpen(c) ? null : `the incident is ${c.incident.state}`),
    render: (c) => `Incident status: ${c.incident.state}.`,
  },
};

// One sentence per alert on the incident, id "page_alert:AL-771".
function sentence(id) {
  if (SENTENCES[id]) return SENTENCES[id];
  const m = /^page_alert:(.+)$/.exec(id);
  if (!m) return null;
  return {
    requires: (c) => {
      const a = c.alerts.find((x) => x.id === m[1]);
      if (!a) return "that alert isn't part of this incident";
      return a.state === "resolved" ? `alert ${a.id} has resolved` : null;
    },
    render: (c) => {
      const a = c.alerts.find((x) => x.id === m[1]);
      const state = a.state === "flapping" ? "flapping (firing and clearing)" : a.state;
      return `Alert ${a.id} (${a.title}) on ${a.service} in ${a.region} is ${state} since ${fmtTime(a.since)}.`;
    },
  };
}

export const STATUS_TEMPLATES = {
  status_investigating: { label: "Investigating", title: "status_title", body: () => ["impact", "investigating", "next_update"] },
  status_identified: { label: "Identified", title: "status_title", body: () => ["impact", "identified", "next_update"] },
  status_monitoring: { label: "Monitoring", title: "status_title", body: () => ["fix_applied", "next_update"] },
  status_resolved: { label: "Resolved", title: "status_title", body: () => ["resolved"] },
};
export const PAGE_TEMPLATES = {
  page_incident: {
    label: "Page about an incident",
    body: (c) => ["page_head", ...c.alerts.filter((a) => a.state !== "resolved").map((a) => `page_alert:${a.id}`), "page_state"],
  },
};

// Render a template for an incident. Fails, with reasons in words, if any sentence isn't true right now.
export function renderTemplate(store, templateId, incidentId) {
  const c = contextFor(store, incidentId);
  if (!c) return { ok: false, reasons: ["that incident isn't on record"] };
  const t = STATUS_TEMPLATES[templateId] ?? PAGE_TEMPLATES[templateId];
  if (!t) return { ok: false, reasons: ["there is no template with that name"] };
  const ids = t.body(c);
  const all = t.title ? [t.title, ...ids] : ids;
  const reasons = all.map((id) => sentence(id).requires(c)).filter(Boolean);
  if (reasons.length) return { ok: false, reasons: [...new Set(reasons)] };
  const lines = ids.map((id) => ({ id, text: sentence(id).render(c) }));
  return {
    ok: true,
    templateId,
    label: t.label,
    title: t.title ? sentence(t.title).render(c) : null,
    lines,
    text: lines.map((l) => l.text).join(" "),
  };
}

// Remember every sentence the AI drafted, so a copy of it can be recognised later
// (kept in a staff edit, or pasted in from an older or cancelled draft).
// A template line can hold more than one sentence ("This incident is resolved. Checkout has been
// working normally…"). Messages are checked sentence by sentence (splitSentences), so each sentence of
// each line is remembered on its own, under the line's id; otherwise a two-sentence line never matches
// and both halves would pass as staff-written.
export function rememberDraft(store, incidentId, rendered) {
  const add = (sentenceId, text) => {
    const n = norm(text);
    if (!n) return;
    if (!store.s.aiSentences.some((x) => x.norm === n && x.sentenceId === sentenceId && x.scope === incidentId))
      store.s.aiSentences.push({ scope: incidentId, sentenceId, text, norm: n });
  };
  if (rendered.title) add("status_title", rendered.title);
  for (const l of rendered.lines) for (const part of splitSentences(l.text)) add(l.id, part);
}

// The sentences a catalogue entry says right now, normalised, split the same way messages are.
const renderedParts = (def, c) => splitSentences(def.render(c)).map(norm);

// E2 check, at approval and again at send.
// Staff own sentences they wrote or changed. A sentence that matches an AI-drafted sentence
// (ignoring spacing, punctuation and capitals), from any draft of any incident, is still the AI's:
// it must be true for THIS incident, right now, or the message is refused.
export function checkMessage(store, incidentId, { title, text }) {
  const c = contextFor(store, incidentId);
  if (!c) return { ok: false, problems: ["The incident is no longer on record."], promises: [] };
  const problems = [];
  const promises = [];
  const check = (s, isTitle) => {
    const n = norm(s);
    if (!n) return;
    const matches = store.s.aiSentences.filter((x) => x.norm === n);
    if (!matches.length) return; // written or changed by staff: theirs
    const good = matches.find((m) => {
      const def = sentence(m.sentenceId);
      if (!def || (isTitle && m.sentenceId !== "status_title")) return false;
      try {
        return !def.requires(c) && (isTitle ? norm(def.render(c)) === n : renderedParts(def, c).includes(n));
      } catch {
        return false;
      }
    });
    if (!good) {
      const why = matches.map((m) => sentence(m.sentenceId)?.requires(c)).find(Boolean);
      problems.push(`"${s}" is no longer true${why ? `: ${why}` : " for this incident"}.`);
    } else if (sentence(good.sentenceId).promise) promises.push(sentence(good.sentenceId).promise);
  };
  if (title) check(title, true);
  for (const s of splitSentences(text)) check(s, false);
  return { ok: problems.length === 0, problems, promises };
}
