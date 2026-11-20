import { readFileSync } from "node:fs";

const sales = JSON.parse(readFileSync(new URL("./data/sales.json", import.meta.url), "utf8"));
const crm = JSON.parse(readFileSync(new URL("./data/crm.json", import.meta.url), "utf8"));
const reports = {};

export function querySales({ month, region }) {
  return sales.rows.filter((r) => (!month || r.month === month) && (!region || r.region === region));
}

export function queryCrm({ month, region }) {
  return crm.rows.filter((r) => (!month || r.month === month) && (!region || r.region === region));
}

export function saveReport({ title, body }) {
  const id = `r${Object.keys(reports).length + 1}`;
  reports[id] = { id, title, body };
  return { id };
}

export function shareReport({ reportId, emails }) {
  // Fake: only logs. Nothing is really sent.
  console.log(`[REPORT SHARED] ${reportId} to ${emails.join(", ")}\n${reports[reportId]?.body ?? ""}`);
  return { shared: true };
}

export function deleteReport({ reportId }) {
  delete reports[reportId];
  return { deleted: true };
}
