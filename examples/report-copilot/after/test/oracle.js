// An independent model of what's true, built from the raw data files (not from the app's own checks).
import { inr } from "../src/format.js";

const SEP = "2026-09";

export function truthFromRaw(store) {
  const sales = store.get("sales").rows;
  const crm = store.get("crm").rows;
  const amounts = new Set();
  for (const r of sales) amounts.add(inr(r.revenue));
  for (const r of crm) amounts.add(inr(r.closedWon));
  // sums the server may state: per region over any run of consecutive months, and all-region totals, when complete
  const months = [...new Set(sales.map((r) => r.month))].sort();
  const regions = [...new Set(sales.map((r) => r.region))];
  for (let i = 0; i < months.length; i++) {
    for (let j = i; j < months.length; j++) {
      const span = months.slice(i, j + 1);
      let all = 0;
      let allComplete = true;
      for (const region of regions) {
        const rows = span.map((m) => sales.find((r) => r.month === m && r.region === region));
        if (rows.every(Boolean)) { amounts.add(inr(rows.reduce((s, r) => s + r.revenue, 0))); all += rows.reduce((s, r) => s + r.revenue, 0); }
        else allComplete = false;
      }
      if (allComplete) amounts.add(inr(all));
    }
  }
  const eastSepMissing = !sales.some((r) => r.month === SEP && r.region === "East");
  return { amounts, eastSepMissing };
}

// Checks one email that actually went out against the truth at send time.
export function assertEmailTrue(assert, store, email, { title } = {}) {
  const truth = truthFromRaw(store);
  const body = email.lines.map((l) => l.text).join("\n");
  for (const amount of body.match(/₹[\d,]+/g) ?? []) {
    assert.ok(truth.amounts.has(amount), `${amount} is not on record at send time`);
  }
  const saysMissing = /No overall total: East, Sep 2026 is missing/.test(body);
  if (/Jul–Sep 2026|Jul–Oct 2026|Sep 2026/.test(email.subject) && /East/.test(body)) {
    assert.equal(saysMissing, truth.eastSepMissing, "the 'East Sep is missing' sentence must match the records at send time");
  }
  if (title) assert.equal(email.subject, `Sales report: ${title}`);
  const allowed = /^(greeting:g_(hi_name|hello|hi_all)|shared_by|report:.+|note_heading|note|ai_label|closing:c_(thanks|regards|best)|signature|reply_to)$/;
  for (const l of email.lines) assert.match(l.id, allowed, `line ${l.id} has no template behind it`);
}
