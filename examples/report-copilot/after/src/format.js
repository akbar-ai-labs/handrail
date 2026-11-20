// Formatting done by the server. The model never formats a value itself.

export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Indian digit grouping: 1702000 -> ₹17,02,000
export function inr(n) {
  const negative = n < 0;
  const digits = String(Math.round(Math.abs(n)));
  let last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  if (rest) last3 = "," + last3;
  rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}₹${rest}${last3}`;
}

export function count(n) {
  return Number(n).toLocaleString("en-IN");
}

export function pct(x) {
  return `${x >= 0 ? "+" : "-"}${Math.abs(x).toFixed(1)}%`;
}

export function monthLabel(id) {
  const [y, m] = id.split("-");
  return `${MONTH_SHORT[Number(m) - 1]} ${y}`;
}

// ["2026-07","2026-08","2026-09"] -> "Jul–Sep 2026"
export function periodLabel(months) {
  const sorted = [...new Set(months)].sort();
  if (sorted.length === 0) return "no months";
  if (sorted.length === 1) return monthLabel(sorted[0]);
  const sameYear = sorted.every((m) => m.slice(0, 4) === sorted[0].slice(0, 4));
  const consecutive = sorted.every((m, i) => {
    if (i === 0) return true;
    const [py, pm] = sorted[i - 1].split("-").map(Number);
    const [y, mm] = m.split("-").map(Number);
    return y * 12 + mm === py * 12 + pm + 1;
  });
  if (sameYear && consecutive) {
    const first = MONTH_SHORT[Number(sorted[0].slice(5)) - 1];
    const last = MONTH_SHORT[Number(sorted.at(-1).slice(5)) - 1];
    return `${first}–${last} ${sorted[0].slice(0, 4)}`;
  }
  return sorted.map(monthLabel).join(", ");
}

export function listWords(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
