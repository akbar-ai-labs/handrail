// Offline mock model (MOCK_AI=1 or `npm run demo`). It behaves like a well-behaved model would:
// it calls the same tools, answers with slots and goes through the same server checks.
// It understands a handful of question shapes; anything else gets a "which months/regions?" reply.
import { AiError } from "../runner.js";

const MONTHS = {
  jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03", apr: "04", april: "04", may: "05",
  jun: "06", june: "06", jul: "07", july: "07", aug: "08", august: "08", sep: "09", sept: "09", september: "09",
  oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12",
};
const REGIONS = ["North", "South", "East", "West"];

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AiError("aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(new AiError("aborted")); }, { once: true });
  });
}

function parse(question) {
  const q = question.toLowerCase();
  const months = new Set();
  for (const [word, mm] of Object.entries(MONTHS)) if (new RegExp(`\\b${word}\\b`).test(q) && word !== "may") months.add(`2026-${mm}`);
  if (/\bq3\b|third quarter|jul\w*\s*(?:-|–|to)\s*sep/.test(q)) ["2026-07", "2026-08", "2026-09"].forEach((m) => months.add(m));
  const regions = REGIONS.filter((r) => new RegExp(`\\b${r.toLowerCase()}\\b`).test(q));
  const metric = /\borders?\b/.test(q) ? "orders" : /\bcrm\b|closed|deals?\b/.test(q) && !/billing|revenue/.test(q) ? "closed_won" : "revenue";
  return { q, months: [...months].sort(), regions, metric };
}

function lastQuestion(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && typeof messages[i].content === "string") return { text: messages[i].content, index: i };
  }
  return { text: "", index: 0 };
}

function toolResults(messages, from) {
  const out = [];
  for (const m of messages.slice(from)) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === "tool_result") out.push(safeJson(b.content));
  }
  return out;
}
function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
const slotOf = (r) => r?.fact?.slot;

export function createMockModel({ delayMs = 600 } = {}) {
  let n = 0;
  return {
    name: "mock",
    async create({ messages, signal }) {
      await sleep(delayMs, signal);
      const { text, index } = lastQuestion(messages);
      const { q, months, regions, metric } = parse(text);
      const results = toolResults(messages, index + 1);
      const step = results.length;
      const call = (name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: `mock_${++n}`, name, input }] });
      const answer = (status, answerText, confidence = "high") => call("give_answer", { status, answer: answerText, confidence });

      if (/forecast|predict|next (?:quarter|year|month)|profit|margin|marketing|spend|customer|product|churn|salar|employee|weather/.test(q)) {
        return answer("not_found", "I couldn't find that in the billing export or the CRM. I can answer questions about billed revenue, orders and CRM closed-won deals by region and month.");
      }

      const wantsShare = /\b(?:email|e-mail|mail|send|share)\b/.test(q);
      const wantsSave = /\bsave\b|\b(?:make|create|build)\b.*\breport\b/.test(q) && !/\bdelete\b/.test(q);
      const wantsDelete = /\b(?:delete|remove|trash)\b/.test(q);

      if (wantsDelete) {
        if (step === 0) return call("list_reports", {});
        const listed = results[0]?.reports ?? [];
        if (step === 1) {
          if (!listed.length) return answer("needs_input", "You don't have any reports to delete.");
          return call("delete_report", { reportId: listed.at(-1).id });
        }
        return answer("answered", "You can bring it back from the bin under your reports list.");
      }

      if (wantsSave || wantsShare) {
        const plan = [];
        if (wantsSave) plan.push(["save_report", { metric, months: months.length ? months : ["2026-07", "2026-08", "2026-09"], regions }]);
        if (wantsShare) {
          if (!wantsSave) plan.push(["list_reports", {}]);
          const who = /\bboard\b/.test(q) ? "board" : /\bfinance\b/.test(q) ? "finance" : /\bsales team\b/.test(q) ? "sales" : (text.match(/\b[A-Z][a-z]+\b/g) ?? []).filter((w) => !["Email", "Send", "Share", "Save", "Mail", "Q", ...REGIONS].includes(w)).join(" ");
          plan.push(["find_contacts", { query: who || "board" }]);
          plan.push(["share_report", null]);
        }
        if (step < plan.length) {
          const [name, input] = plan[step];
          if (name !== "share_report") return call(name, input);
          const reportId = results.find((r) => r.reportId)?.reportId ?? results.find((r) => r.reports)?.reports?.at(-1)?.id;
          const contacts = results.find((r) => r.contacts)?.contacts ?? [];
          if (!reportId) return answer("needs_input", "Which report should go out? You don't have any reports yet, so ask me to make one first.");
          if (!contacts.length) return answer("needs_input", "I couldn't find those people in the directory. Who should get it? You can pick people from the sales, finance or board groups.");
          return call("share_report", { reportId, contactIds: contacts.map((c) => c.id), greeting: "g_hi_name", closing: "c_thanks" });
        }
        if (wantsShare) return answer("answered", "The email is below for you to check. Nothing goes out until you approve it, and you can still undo it for a short while after.");
        return answer("answered", "The report is in your reports list. You can open it, rename it or undo it below.");
      }

      const wantsTotal = months.length > 1 && (/\btotal|sum|overall|altogether|whole\b/.test(q) || /\bq3\b|quarter/.test(q));
      if (wantsTotal) {
        if (step === 0) return call("sum_sales", { metric, months, regions });
        const r = results[0];
        const scope = regions.length ? regions.join(" and ") : "all regions";
        const period = months.join() === "2026-07,2026-08,2026-09" ? "{{period.2026-Q3}}" : `{{month.${months[0]}}} to {{month.${months.at(-1)}}}`;
        if (r.isTotal) return answer("answered", `${capital(metric)} for ${scope} in ${period}: ${slotOf(r)}.`);
        return answer("answered", `I can't give a full total for ${scope} in ${period}, because a month is missing from the billing export. The rows on record add up to ${slotOf(r)}, which is not a full total.`, "unsure");
      }

      if (/\bcompare|change|grow|grew|growth|versus|\bvs\b/.test(q) && (months.length >= 2 || regions.length >= 2)) {
        const from = { month: months[0] ?? "2026-10", region: regions[0] ?? "North" };
        const to = { month: months.at(-1) ?? "2026-10", region: regions.at(-1) ?? "North" };
        if (step === 0) return call("compare", { metric: metric === "closed_won" ? "revenue" : metric, from, to });
        const facts = results[0].facts ?? [];
        if (facts.length < 3) return answer("not_found", "I can't compare these, because a figure is missing from the billing export.");
        const [a, b, diff, pctF] = facts;
        return answer("answered", `${from.region} went from ${a.slot} in {{month.${from.month}}} to ${b.slot} in {{month.${to.month}}}${to.region !== from.region ? ` for ${to.region}` : ""}: a change of ${diff.slot}${pctF ? ` (${pctF.slot})` : ""}.`);
      }

      if (months.length || regions.length) {
        const wantCrm = /\bcrm\b|deal|closed|disagree|conflict/.test(q) || (months.includes("2026-10") && regions.includes("South"));
        if (step === 0) return call("query_sales", { months, regions });
        if (step === 1 && wantCrm) return call("query_crm", { months, regions });
        const sales = results[0];
        const crm = wantCrm ? results[1] : null;
        const sentences = [];
        const useMonths = months.length ? months : ["2026-07", "2026-08", "2026-09", "2026-10"];
        const useRegions = regions.length ? regions : REGIONS;
        for (const r of useRegions) {
          for (const m of useMonths) {
            const f = (sales.facts ?? []).find((x) => x.slot === `{{billing.${m}.${r}.${metric === "orders" ? "orders" : "revenue"}}}`);
            if (f) sentences.push(`${r} ${metric === "orders" ? "had" : "billed"} ${f.slot}${metric === "orders" ? " orders" : ""} in {{month.${m}}}.`);
            else sentences.push(`${r} has no billing row for {{month.${m}}}, so I can't give its figure.`);
            const c = (crm?.facts ?? []).find((x) => x.slot === `{{crm.${m}.${r}.closed_won}}`);
            if (c) sentences.push(`The CRM shows ${c.slot} closed-won for ${r} in {{month.${m}}}.`);
          }
        }
        return answer("answered", sentences.join(" "), "high");
      }

      return answer("needs_input", "Which months and regions should I look at? I have billing figures from {{month.2026-07}} to {{month.2026-10}} for North, South, East and West.");
    },
  };
}

function capital(metric) {
  return metric === "orders" ? "Orders" : metric === "closed_won" ? "CRM closed-won deals" : "Billed revenue";
}
