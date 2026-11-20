// Shared flows for the action tests.
import { toolCall, final } from "./helpers.js";
import { processDueShares } from "../src/actions.js";

export const Q3 = ["2026-07", "2026-08", "2026-09"];
export const ALL = ["North", "South", "East", "West"];

// The model saves a report (or reuses reportId), looks people up, and proposes the email.
export async function draftShare(t, cookie, model, { spec = { metric: "revenue", months: Q3, regions: ALL }, who = "board", greeting = "g_hi_name", closing = "c_thanks", reportId = null } = {}) {
  model.plan = () => [
    () => (reportId ? toolCall("list_reports", {}) : toolCall("save_report", spec)),
    () => toolCall("find_contacts", { query: who }),
    (r) => toolCall("share_report", { reportId: reportId ?? r[0].reportId, contactIds: r[1].contacts.map((c) => c.id), greeting, closing }),
    () => final("answered", "The email is below for you to check."),
  ];
  await t.post("/api/conversation/reset", cookie);
  const res = await t.chat(cookie, "save and email it");
  const approval = res.events.find((e) => e.type === "approval");
  const saved = res.events.find((e) => e.type === "action" && e.kind === "report_saved");
  return { res, preview: approval?.preview, proposalId: approval?.preview.proposal.id, reportId: reportId ?? saved?.reportId };
}

export async function approve(t, cookie, proposalId, previewHash, edits = {}) {
  return t.post(`/api/proposals/${proposalId}/approve`, cookie, { edits, previewHash });
}

export async function preview(t, cookie, proposalId, edits = {}) {
  return (await t.post(`/api/proposals/${proposalId}/preview`, cookie, { edits })).body;
}

export function sendDue(t) {
  t.clock.advance(31_000);
  processDueShares(t.ctx);
}

export function outbox(t) {
  return t.ctx.store.get("outbox");
}

// Record changes used by the state walk.
export const CHANGES = {
  eastSepArrives(t) {
    const s = t.ctx.store.get("sales");
    s.rows.push({ month: "2026-09", region: "East", revenue: 1050000, orders: 255 });
    t.ctx.store.set("sales", s);
  },
  southOctCorrected(t) {
    const s = t.ctx.store.get("sales");
    s.rows.find((r) => r.month === "2026-10" && r.region === "South").revenue = 1750000;
    t.ctx.store.set("sales", s);
  },
  async renamed(t, cookie, reportId) {
    await t.post(`/api/reports/${reportId}/rename`, cookie, { title: "Board pack" });
  },
  async trashed(t, cookie, reportId) {
    await t.post(`/api/reports/${reportId}/trash`, cookie);
  },
};
