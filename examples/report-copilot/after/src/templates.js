// Server templates for everything that can leave the product (H2.1 floor, E1–E3).
// Saved reports can be emailed to people outside the team (the board), so a report is never model prose:
// the model picks a spec (metric, months, regions) and the server writes every sentence from records.
import { dataView, FactBook, cellFact, missingCell, sumFact, conflictForCell, metricLabel, metricFile } from "./data.js";
import { monthLabel, periodLabel, listWords } from "./format.js";
import { hashOf } from "./store.js";

export const GREETINGS = {
  g_hi_name: "Hi {first_name},",
  g_hello: "Hello,",
  g_hi_all: "Hi everyone,",
};
export const CLOSINGS = {
  c_thanks: "Thanks,",
  c_regards: "Kind regards,",
  c_best: "Best,",
};

export const AI_REPORT_LINE = "Prepared with an AI assistant in the Brightleaf sales dashboard. Every figure is copied from the records named in this report.";

export function reportTitle(report) {
  return report.titleOverride || `${metricLabel(report.spec.metric)} by region, ${periodLabel(report.spec.months)}`;
}

// Renders a report from the records as they are now. Each line has an id for tracing (M6).
export function renderReport(store, report) {
  const view = dataView(store);
  const book = new FactBook(view);
  const { metric, months, regions } = report.spec;
  const file = metricFile(metric);
  const lines = [];
  const sources = new Map();
  const addSources = (facts) => facts.forEach((f) => f.sources.forEach((s) => sources.set(s.id, s)));

  lines.push({ id: "intro", text: `${metricLabel(metric)} by region for ${periodLabel(months)}.` });
  const table = { columns: months.map(monthLabel), rows: [] };
  for (const region of regions) {
    const cells = months.map((m) => cellFact(book, metric, m, region));
    addSources(cells.filter(Boolean));
    table.rows.push({ region, cells: cells.map((c) => (c ? c.display : null)) });
    const parts = months.map((m, i) => `${monthLabel(m)} ${cells[i] ? cells[i].display : file === "billing" ? "not in the billing export" : "no CRM row"}`);
    let line = `${region}: ${parts.join("; ")}`;
    if (months.length > 1) {
      const { fact } = sumFact(book, metric, months, [region]);
      line += fact.partial ? "; no total, because a month is missing." : `; total ${fact.display}.`;
    } else line += ".";
    lines.push({ id: `region:${region}`, text: line });
  }

  const overall = sumFact(book, metric, months, regions);
  if (overall.missing.length === 0) {
    if (regions.length > 1 || months.length > 1) lines.push({ id: "total", text: `Total for the regions and months above: ${overall.fact.display}.` });
  } else {
    const missingWords = listWords(overall.missing.map((m) => m.what));
    const verb = overall.missing.length === 1 ? "is" : "are";
    const where = file === "billing" ? "the billing export" : "the CRM export";
    lines.push({ id: "no_total", text: `No overall total: ${missingWords} ${verb} missing from ${where}, so a total would be too low.` });
    for (const m of overall.missing) {
      const full = missingCell(view, metric, m.key.split(":")[1], m.key.split(":")[2]);
      if (full.note) {
        lines.push({ id: `crm_hint:${m.key}`, text: full.note });
        const hit = view.row("crm", m.key.split(":")[1], m.key.split(":")[2]);
        if (hit) sources.set(view.source("crm", hit.number).id, view.source("crm", hit.number));
      }
    }
  }

  if (file === "billing" && metric === "revenue") {
    for (const m of months) {
      for (const r of regions) {
        const c = conflictForCell(view, m, r);
        if (c) {
          lines.push({ id: `conflict:${c.key}`, text: `For ${c.where}, billing shows ${c.billing.display} and the CRM shows ${c.crm.display}. Note from the CRM export: "${c.note}"` });
          sources.set(c.crm.source.id, c.crm.source);
        }
      }
    }
  }

  const sourceTitles = [...new Set([...sources.values()].map((s) => s.title))];
  if (sourceTitles.length) lines.push({ id: "sources", text: `Figures from: ${sourceTitles.join("; ")}.` });
  lines.push({ id: "ai_label", text: AI_REPORT_LINE });

  return {
    id: report.id,
    title: reportTitle(report),
    titleBy: report.titleOverride ? "person" : "template",
    lines,
    table,
    sources: [...sources.values()],
    complete: overall.missing.length === 0,
  };
}

// One email per recipient, filled only from records: the report, the sender, the recipient (E3).
export function renderShareEmails(store, { report, sender, contacts, greeting, closing, note }) {
  const rendered = renderReport(store, report);
  const emails = contacts.map((c) => {
    const lines = [];
    lines.push({ id: `greeting:${greeting}`, text: GREETINGS[greeting].replace("{first_name}", c.firstName) });
    lines.push({ id: "shared_by", text: `${sender.name} shared a sales report with you from the Brightleaf sales dashboard.` });
    for (const l of rendered.lines) if (l.id !== "ai_label") lines.push({ id: `report:${l.id}`, text: l.text });
    if (note && note.trim()) {
      lines.push({ id: "note_heading", text: `Note from ${sender.name}:` });
      lines.push({ id: "note", text: note.trim(), staff: true });
    }
    lines.push({ id: "ai_label", text: "This report was prepared with an AI assistant. Every figure is copied from the records named above, and the figures were checked again just before sending." });
    lines.push({ id: `closing:${closing}`, text: CLOSINGS[closing] });
    lines.push({ id: "signature", text: sender.name });
    lines.push({ id: "reply_to", text: `Questions? Reply to ${sender.email}.` });
    return {
      to: { contactId: c.id, name: c.name, email: c.email, external: !!c.external },
      subject: `Sales report: ${rendered.title}`,
      lines,
    };
  });
  return { emails, hash: hashOf(emails), report: rendered };
}

// All template sentences in a render (staff notes excluded), normalised, for the S4/S6 checks.
export function templateSentences(render, normalise) {
  const out = new Set();
  for (const e of render.emails) {
    out.add(normalise(e.subject));
    for (const l of e.lines) if (!l.staff) out.add(normalise(l.text));
  }
  return out;
}
