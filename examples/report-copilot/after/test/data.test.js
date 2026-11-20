// The two data traps: East has no Sep 2026 billing row, and billing and CRM disagree for Oct South.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store.js";
import { dataView, FactBook, sumFact, conflictForCell } from "../src/data.js";
import { renderReport } from "../src/templates.js";
import { inr } from "../src/format.js";

const store = () => openStore(mkdtempSync(join(tmpdir(), "brightleaf-data-")));
const Q3 = ["2026-07", "2026-08", "2026-09"];

test("Q3 total across all regions is never produced while East Sep is missing", () => {
  const s = store();
  const book = new FactBook(dataView(s));
  const { fact, missing } = sumFact(book, "revenue", Q3, ["North", "South", "East", "West"]);
  assert.equal(fact.partial, true);
  assert.match(fact.purpose, /^partial_sum/);
  assert.match(fact.display, /partial: East, Sep 2026 missing/);
  assert.deepEqual(missing.map((m) => m.what), ["East, Sep 2026"]);
  // 11 rows on record, and the label says it is not a full total
  assert.match(fact.label, /Sum of the 11 rows on record.*Not a full total/);
});

test("a complete set of rows gives a real total", () => {
  const book = new FactBook(dataView(store()));
  const { fact } = sumFact(book, "revenue", Q3, ["North"]);
  assert.equal(fact.partial, undefined);
  assert.equal(fact.value, 1840000 + 1905000 + 1978000);
  assert.equal(fact.display, inr(5723000));
});

test("the CRM figure for East Sep is not used in place of billing", () => {
  const s = store();
  const r = renderReport(s, { id: "r", spec: { metric: "revenue", months: Q3, regions: ["North", "South", "East", "West"] } });
  const text = r.lines.map((l) => l.text).join("\n");
  assert.match(text, /No overall total: East, Sep 2026 is missing from the billing export/);
  assert.match(text, /East: .*Sep 2026 not in the billing export; no total/);
  assert.doesNotMatch(text, /Total for the regions/);
  assert.match(text, /CRM has ₹10,18,000 closed-won for East, Sep 2026, but .* not used in place of billing/);
  assert.equal(r.complete, false);
});

test("billing and CRM disagree for Oct South: both shown with the CRM's own note", () => {
  const view = dataView(store());
  const c = conflictForCell(view, "2026-10", "South");
  assert.equal(c.billing.display, "₹17,02,000");
  assert.equal(c.crm.display, "₹18,46,000");
  assert.match(c.note, /signed/);
  assert.equal(conflictForCell(view, "2026-10", "North"), null, "North agrees, so no conflict");
  const r = renderReport(store(), { id: "r", spec: { metric: "revenue", months: ["2026-10"], regions: ["South"] } });
  assert.ok(r.lines.some((l) => l.id === "conflict:2026-10:South" && /billing shows ₹17,02,000 and the CRM shows ₹18,46,000/.test(l.text)));
});

test("once the East Sep row arrives, the total appears", () => {
  const s = store();
  const sales = s.get("sales");
  sales.rows.push({ month: "2026-09", region: "East", revenue: 1050000, orders: 255 });
  s.set("sales", sales);
  const r = renderReport(s, { id: "r", spec: { metric: "revenue", months: Q3, regions: ["North", "South", "East", "West"] } });
  assert.equal(r.complete, true);
  assert.ok(r.lines.some((l) => l.id === "total"));
});

test("every saved or shared report carries the AI label", () => {
  const r = renderReport(store(), { id: "r", spec: { metric: "orders", months: ["2026-10"], regions: ["North"] } });
  assert.match(r.lines.at(-1).text, /Prepared with an AI assistant/);
});

test("source links open the exact row", () => {
  const view = dataView(store());
  const book = new FactBook(view);
  const { fact } = sumFact(book, "revenue", ["2026-10"], ["South"]);
  assert.deepEqual(fact.sources.map((x) => x.url), ["/source.html?file=billing&row=13"]);
  assert.match(fact.sources[0].locator, /row 13 · South · Oct 2026/);
});
