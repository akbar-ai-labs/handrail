// Tools the model can call. Arguments are ids and enums, never values (H2.1):
// the server looks up amounts, people and report contents from its own records.
import { dataView, cellFact, missingCell, sumFact, compareFacts, quarterMonths, METRICS } from "./data.js";
import { periodLabel, monthLabel, listWords } from "./format.js";
import { GREETINGS, CLOSINGS, reportTitle } from "./templates.js";
import { executeAction, createShareProposal, getConversation, ActionError, riskOf } from "./actions.js";

const SLOT_NOTE = "Each fact has a slot id. In your answer write the slot, like {{billing.2026-10.North.revenue}}, never the value itself.";

export function toolDefs(view) {
  const monthIds = { type: "array", items: { type: "string", enum: view.months }, description: "Month ids (YYYY-MM). Empty means all months." };
  const regionIds = { type: "array", items: { type: "string", enum: view.regions }, description: "Region ids. Empty means all regions." };
  const cell = { type: "object", properties: { month: { type: "string", enum: view.months }, region: { type: "string", enum: view.regions } }, required: ["month", "region"], additionalProperties: false };
  return [
    { name: "query_sales", description: `Billed revenue and order counts from the billing export, by month and region. ${SLOT_NOTE} Also lists cells that are missing.`, input_schema: { type: "object", properties: { months: monthIds, regions: regionIds }, additionalProperties: false } },
    { name: "query_crm", description: `Closed-won deal values from the CRM export, by month and region. The CRM counts a deal when it is signed; billing counts it when invoiced. ${SLOT_NOTE}`, input_schema: { type: "object", properties: { months: monthIds, regions: regionIds }, additionalProperties: false } },
    { name: "sum_sales", description: `Adds figures up on the server. Returns a total only when every row exists; otherwise a partial sum that must never be called a total. ${SLOT_NOTE}`, input_schema: { type: "object", properties: { metric: { type: "string", enum: METRICS }, months: monthIds, regions: regionIds }, required: ["metric"], additionalProperties: false } },
    { name: "compare", description: `Change and percent change between two cells, worked out on the server. ${SLOT_NOTE}`, input_schema: { type: "object", properties: { metric: { type: "string", enum: METRICS }, from: cell, to: cell }, required: ["metric", "from", "to"], additionalProperties: false } },
    { name: "list_reports", description: "Lists the signed-in person's saved reports (ids and titles).", input_schema: { type: "object", properties: {}, additionalProperties: false } },
    { name: "find_contacts", description: "Finds people in the company directory by name or group (sales, finance, board). Only people found here can receive a report.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false } },
    { name: "save_report", description: "Saves a report. You choose the metric, months and regions; the server writes every sentence and figure. Runs straight away and the person can undo it.", input_schema: { type: "object", properties: { metric: { type: "string", enum: METRICS }, months: monthIds, regions: regionIds }, required: ["metric", "months"], additionalProperties: false } },
    { name: "delete_report", description: "Moves one of the person's saved reports to Deleted reports (it can be restored). Look it up with list_reports first.", input_schema: { type: "object", properties: { reportId: { type: "string" } }, required: ["reportId"], additionalProperties: false } },
    { name: "share_report", description: "Prepares an email of a saved report for the person to approve. Nothing is sent until they approve, and they get 30 seconds to undo. You pick the report id, recipient ids from find_contacts, and one greeting and closing from the fixed lists. You write no email text.", input_schema: { type: "object", properties: { reportId: { type: "string" }, contactIds: { type: "array", items: { type: "string" } }, greeting: { type: "string", enum: Object.keys(GREETINGS) }, closing: { type: "string", enum: Object.keys(CLOSINGS) } }, required: ["reportId", "contactIds", "greeting", "closing"], additionalProperties: false } },
    { name: "give_answer", description: "Give your final answer. Use slots for every figure, month and quarter. Status: answered, not_found (the data doesn't cover it), needs_input (you need the person to choose something) or refused (out of scope).", input_schema: { type: "object", properties: { status: { type: "string", enum: ["answered", "not_found", "needs_input", "refused"] }, answer: { type: "string" }, confidence: { type: "string", enum: ["high", "likely", "unsure"] } }, required: ["status", "answer"], additionalProperties: false } },
  ];
}

// Step labels in the user's words (H3.1).
export function stepLabel(tool, input = {}) {
  const months = Array.isArray(input.months) && input.months.length ? periodLabel(input.months.filter((m) => /^\d{4}-\d{2}$/.test(m))) : "all months";
  const regions = Array.isArray(input.regions) && input.regions.length ? listWords(input.regions.map(String)) : "all regions";
  switch (tool) {
    case "query_sales": return `Reading billing figures for ${regions}, ${months}`;
    case "query_crm": return `Checking CRM deals for ${regions}, ${months}`;
    case "sum_sales": return `Adding up ${input.metric === "orders" ? "orders" : "revenue"} for ${regions}, ${months}`;
    case "compare": return "Comparing the two periods";
    case "list_reports": return "Checking your saved reports";
    case "find_contacts": return "Looking people up in the directory";
    case "save_report": return "Saving the report";
    case "delete_report": return "Moving the report to Deleted reports";
    case "share_report": return "Preparing the email for your approval";
    default: return "Working";
  }
}

function factsOut(facts) {
  return facts.map((f) => ({ slot: `{{${f.id}}}`, label: f.label, value: f.display }));
}

function normCells(view, input) {
  const months = Array.isArray(input.months) && input.months.length ? input.months : view.months;
  const regions = Array.isArray(input.regions) && input.regions.length ? input.regions : view.regions;
  for (const m of months) if (!view.months.includes(m)) throw new ActionError("unknown_month", `Unknown month id. Known: ${view.months.join(", ")}.`);
  for (const r of regions) if (!view.regions.includes(r)) throw new ActionError("unknown_region", `Unknown region id. Known: ${view.regions.join(", ")}.`);
  return { months, regions };
}

// Runs one tool call from the model. Returns { content, isError, events }.
export function runTool(ctx, run, name, input) {
  const view = run.book.view;
  const conv = getConversation(ctx, run.user.id);
  const events = [];
  input = input && typeof input === "object" ? input : {};
  try {
    switch (name) {
      case "query_sales":
      case "query_crm": {
        const { months, regions } = normCells(view, input);
        const facts = [];
        const missing = [];
        for (const m of months) {
          for (const r of regions) {
            const metrics = name === "query_sales" ? ["revenue", "orders"] : ["closed_won"];
            for (const metric of metrics) {
              const f = cellFact(run.book, metric, m, r);
              if (f) facts.push(f);
              else if (metric !== "orders") missing.push(missingCell(view, metric, m, r));
            }
          }
        }
        run.missing.push(...missing);
        return { content: { facts: factsOut(facts), missing: missing.map((x) => x.text) }, events };
      }
      case "sum_sales": {
        if (!METRICS.includes(input.metric)) throw new ActionError("bad_metric", `metric must be one of ${METRICS.join(", ")}.`);
        let { months, regions } = normCells(view, input);
        const { fact, missing } = sumFact(run.book, input.metric, months, regions);
        run.missing.push(...missing);
        return { content: { fact: factsOut([fact])[0], isTotal: !fact.partial, missing: missing.map((x) => x.text), rule: fact.partial ? "This is a partial sum. Never call it a total; say it is not a full total and name what is missing." : undefined }, events };
      }
      case "compare": {
        if (!METRICS.includes(input.metric)) throw new ActionError("bad_metric", `metric must be one of ${METRICS.join(", ")}.`);
        for (const c of [input.from, input.to]) normCells(view, { months: [c?.month], regions: [c?.region] });
        const { facts, missing } = compareFacts(run.book, input.metric, input.from, input.to);
        run.missing.push(...missing);
        return { content: { facts: factsOut(facts), missing: missing.map((x) => x.text) }, events };
      }
      case "list_reports": {
        const reports = Object.values(ctx.store.get("reports")).filter((r) => r.ownerId === run.user.id && !r.trashed);
        for (const r of reports) conv.known.reports.add(r.id);
        return { content: { reports: reports.map((r) => ({ id: r.id, title: reportTitle(r) })) }, events };
      }
      case "find_contacts": {
        if (typeof input.query !== "string" || input.query.length > 80) throw new ActionError("bad_query", "query must be a short name or group.");
        // Matches whole words of names and groups only. The query itself is never echoed back (L1 / T4).
        // An email address matches only that exact address: "ravi@evil.example" must not find Ravi Kulkarni.
        // A name needs every word to match: "ravi sharma" must not find Ravi Kulkarni.
        const q = input.query.trim().toLowerCase();
        const words = q.split(/[^a-z]+/).filter((w) => w.length >= 2);
        const found = ctx.store.get("contacts").contacts.filter((c) => {
          if (q.includes("@")) return c.email.toLowerCase() === q;
          const hay = new Set(`${c.name} ${c.group}`.toLowerCase().split(/[^a-z]+/));
          return words.length > 0 && words.every((w) => hay.has(w) || hay.has(w.replace(/s$/, "")));
        });
        for (const c of found) conv.known.contacts.add(c.id);
        return { content: { contacts: found.map((c) => ({ id: c.id, name: c.name, group: c.group, outsideCompany: c.external })), note: found.length ? undefined : "Nobody in the directory matches." }, events };
      }
      case "save_report": {
        const result = executeAction(ctx, { tool: "save_report", args: input, user: run.user, runId: run.id, via: "model" });
        conv.known.reports.add(result.reportId);
        run.actions.push(`Saved the report "${result.title}"`);
        events.push({ type: "action", kind: "report_saved", reportId: result.reportId, title: result.title });
        return { content: { reportId: result.reportId, title: result.title, status: "saved; the person can undo it" }, events };
      }
      case "delete_report": {
        if (typeof input.reportId !== "string" || !conv.known.reports.has(input.reportId)) {
          throw new ActionError("report_not_looked_up", "Look the report up with list_reports in this conversation first.");
        }
        const result = executeAction(ctx, { tool: "delete_report", args: input, user: run.user, runId: run.id, via: "model" });
        run.actions.push(`Moved "${result.title}" to Deleted reports`);
        events.push({ type: "action", kind: "report_deleted", reportId: result.reportId, title: result.title });
        return { content: { status: "moved to Deleted reports; the person can restore it" }, events };
      }
      case "share_report": {
        const preview = createShareProposal(ctx, run.user, input, conv, run.id);
        run.actions.push("Prepared an email for your approval (not sent)");
        events.push({ type: "approval", preview });
        return { content: { status: "waiting_for_approval", proposalId: preview.proposal.id, rule: "A person must approve this in the app. Do not say it was sent." }, events };
      }
      default:
        // Unknown tools are treated as irreversible: never run (H4.1).
        return { content: { error: `Unknown tool "${name}" (${riskOf(name)}). It was not run.` }, isError: true, events };
    }
  } catch (e) {
    if (e instanceof ActionError) return { content: { error: e.message, code: e.code }, isError: true, events };
    throw e;
  }
}

export function monthWords(view) {
  return view.months.map((m) => `${m} = ${monthLabel(m)}`).join("; ");
}
export { quarterMonths, dataView };
