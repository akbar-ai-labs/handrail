// The server owns the facts (H2.1 / H2.5 "slot, don't scrub").
// Every value the model may refer to is a typed fact with an id, a single purpose and its source row.
import { inr, count, pct, monthLabel, periodLabel, listWords } from "./format.js";

const METRIC = {
  revenue: { file: "billing", field: "revenue", kind: "money", label: "Billed revenue" },
  orders: { file: "billing", field: "orders", kind: "count", label: "Orders" },
  closed_won: { file: "crm", field: "closedWon", kind: "money", label: "CRM closed-won deals" },
};
export const METRICS = Object.keys(METRIC);
export const metricLabel = (m) => METRIC[m].label;
export const metricFile = (m) => METRIC[m].file;

function capitalise(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function dataView(store) {
  const sales = store.get("sales");
  const crm = store.get("crm");
  const regions = [...new Set(sales.rows.map((r) => r.region))];
  const months = [...new Set([...sales.rows, ...crm.rows].map((r) => r.month))].sort();
  const files = {
    billing: { title: capitalise(sales.source), rows: sales.rows },
    crm: { title: capitalise(crm.source), rows: crm.rows, note: crm.note },
  };
  function row(file, month, region) {
    const rows = files[file].rows;
    const index = rows.findIndex((r) => r.month === month && r.region === region);
    return index === -1 ? null : { data: rows[index], number: index + 1 };
  }
  function source(file, number) {
    const r = files[file].rows[number - 1];
    return {
      id: `${file}#${number}`,
      title: files[file].title,
      locator: `row ${number} · ${r.region} · ${monthLabel(r.month)}`,
      url: `/source.html?file=${file}&row=${number}`,
    };
  }
  return { regions, months, files, row, source, crmNote: crm.note };
}

function display(kind, value) {
  if (kind === "money") return inr(value);
  if (kind === "count") return count(value);
  if (kind === "percent") return pct(value);
  return String(value);
}

// One fact book per chat run. Shared label facts (regions, months, quarters) are always available.
export class FactBook {
  constructor(view) {
    this.view = view;
    this.facts = new Map();
    this.calcCount = 0;
    for (const r of view.regions) this.add({ id: `region.${r}`, kind: "label", value: r, label: "Region", region: r, shared: true });
    for (const m of view.months) this.add({ id: `month.${m}`, kind: "label", value: monthLabel(m), label: "Month", shared: true });
    for (const q of quarters(view.months)) this.add({ id: q.id, kind: "label", value: q.label, label: "Quarter", shared: true });
  }
  add(fact) {
    const full = { sources: [], ...fact, display: fact.display ?? display(fact.kind, fact.value) };
    this.facts.set(full.id, full);
    return full;
  }
  get(id) {
    return this.facts.get(id);
  }
  nextCalcId() {
    this.calcCount += 1;
    return `calc.${this.calcCount}`;
  }
}

function quarters(months) {
  const out = [];
  const years = [...new Set(months.map((m) => m.slice(0, 4)))];
  for (const y of years) {
    for (let q = 1; q <= 4; q++) {
      const qMonths = [1, 2, 3].map((i) => `${y}-${String((q - 1) * 3 + i).padStart(2, "0")}`);
      if (qMonths.every((m) => months.includes(m))) {
        out.push({ id: `period.${y}-Q${q}`, label: `Q${q} ${y} (${periodLabel(qMonths)})`, months: qMonths });
      }
    }
  }
  return out;
}
export function quarterMonths(view, periodId) {
  return quarters(view.months).find((q) => q.id === periodId)?.months ?? null;
}

// A cell fact straight from one row.
export function cellFact(book, metric, month, region) {
  const def = METRIC[metric];
  const hit = book.view.row(def.file, month, region);
  if (!hit) return null;
  const prefix = def.file === "billing" ? "billing" : "crm";
  return book.add({
    id: `${prefix}.${month}.${region}.${metric}`,
    kind: def.kind,
    value: hit.data[def.field],
    label: `${def.label}, ${region}, ${monthLabel(month)}`,
    purpose: metric,
    region,
    month,
    sources: [book.view.source(def.file, hit.number)],
  });
}

export function missingCell(view, metric, month, region) {
  const def = METRIC[metric];
  const where = `${region}, ${monthLabel(month)}`;
  const entry = {
    key: `${def.file}:${month}:${region}`,
    what: where,
    text: def.file === "billing" ? `${where} is not in the billing export.` : `${where} has no row in the CRM export.`,
  };
  if (def.file === "billing") {
    const crmHit = view.row("crm", month, region);
    if (crmHit) {
      entry.note = `The CRM has ${inr(crmHit.data.closedWon)} closed-won for ${where}, but the CRM counts deals when they are signed and billing counts them when they are invoiced, so it is not used in place of billing.`;
    }
  }
  return entry;
}

// Server-side sum. A total only exists when every input row exists (H2.1 / H2.5):
// otherwise the fact is a clearly labelled partial sum, never a "total".
export function sumFact(book, metric, months, regions) {
  const def = METRIC[metric];
  const present = [];
  const missing = [];
  for (const m of months) {
    for (const r of regions) {
      const f = cellFact(book, metric, m, r);
      if (f) present.push(f);
      else missing.push(missingCell(book.view, metric, m, r));
    }
  }
  const value = present.reduce((s, f) => s + f.value, 0);
  const scope = `${regions.length === book.view.regions.length ? "all regions" : listWords(regions)}, ${periodLabel(months)}`;
  const id = book.nextCalcId();
  const sources = present.flatMap((f) => f.sources);
  if (missing.length === 0) {
    return {
      fact: book.add({ id, kind: def.kind, value, label: `Total ${def.label.toLowerCase()}, ${scope}`, purpose: `total_${metric}`, sources, parts: present.map((f) => f.id) }),
      missing,
    };
  }
  const missingWords = listWords(missing.map((m) => m.what));
  return {
    fact: book.add({
      id,
      kind: def.kind,
      value,
      display: `${display(def.kind, value)} (partial: ${missingWords} missing)`,
      label: `Sum of the ${present.length} rows on record for ${scope}. Not a full total: ${missingWords} missing.`,
      purpose: `partial_sum_${metric}`,
      partial: true,
      sources,
      parts: present.map((f) => f.id),
    }),
    missing,
  };
}

export function compareFacts(book, metric, from, to) {
  const a = cellFact(book, metric, from.month, from.region);
  const b = cellFact(book, metric, to.month, to.region);
  const missing = [];
  if (!a) missing.push(missingCell(book.view, metric, from.month, from.region));
  if (!b) missing.push(missingCell(book.view, metric, to.month, to.region));
  if (!a || !b) return { facts: [], missing };
  const def = METRIC[metric];
  const what = `${from.region}, ${monthLabel(from.month)} to ${to.region}, ${monthLabel(to.month)}`;
  const diff = book.add({
    id: book.nextCalcId(),
    kind: def.kind,
    value: b.value - a.value,
    display: `${b.value - a.value >= 0 ? "+" : ""}${display(def.kind, b.value - a.value)}`,
    label: `Change in ${def.label.toLowerCase()}, ${what}`,
    purpose: `change_${metric}`,
    sources: [...a.sources, ...b.sources],
    parts: [a.id, b.id],
  });
  const facts = [a, b, diff];
  if (a.value !== 0) {
    facts.push(
      book.add({
        id: book.nextCalcId(),
        kind: "percent",
        value: ((b.value - a.value) / a.value) * 100,
        label: `Percent change in ${def.label.toLowerCase()}, ${what}`,
        purpose: `pct_change_${metric}`,
        sources: [...a.sources, ...b.sources],
        parts: [a.id, b.id],
      }),
    );
  }
  return { facts, missing };
}

// Where billing and the CRM both have a figure for the same cell and they differ (H2.4).
export function conflictForCell(view, month, region) {
  const b = view.row("billing", month, region);
  const c = view.row("crm", month, region);
  if (!b || !c || b.data.revenue === c.data.closedWon) return null;
  return {
    key: `${month}:${region}`,
    month,
    region,
    where: `${region}, ${monthLabel(month)}`,
    billing: { display: inr(b.data.revenue), source: view.source("billing", b.number) },
    crm: { display: inr(c.data.closedWon), source: view.source("crm", c.number) },
    note: view.crmNote,
  };
}

// Cells (month, region) a fact depends on, so conflicts can be found for sums too.
export function cellsOf(book, fact) {
  if (fact.month && fact.region) return [{ month: fact.month, region: fact.region }];
  return (fact.parts ?? []).flatMap((id) => cellsOf(book, book.get(id)));
}
