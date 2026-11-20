// The chat run: named steps (H3.1), real Stop (H3.2), progress (H3.3), budgets, answer checks (H2.5),
// and one message per failure type with a next step (H6).
import { newId } from "./store.js";
import { dataView, FactBook } from "./data.js";
import { toolDefs, runTool, stepLabel } from "./tools.js";
import { checkAnswer, buildEnvelope } from "./answer.js";
import { getConversation } from "./actions.js";
import { normaliseSentence, splitSentences } from "./scan.js";
import { monthLabel } from "./format.js";

export class AiError extends Error {
  constructor(kind, detail = "") {
    super(`${kind}${detail ? `: ${detail}` : ""}`);
    this.kind = kind;
  }
}

export const SCOPE = "I can answer questions about billed revenue and orders by region and month, and CRM closed-won deals; save reports; and prepare report emails that you approve before anything is sent.";

// H6.1 / H6.2: each failure has its own words and a next step. No raw errors, codes or model names (H6.4).
export const FAILURES = {
  timeout: { message: "This is taking longer than usual, so I stopped waiting. Nothing was changed.", next: ["Try again", "Ask about one region or month"] },
  rate_limit: { message: "The AI service is busy right now. Nothing was changed.", next: ["Try again in a minute"] },
  outage: { message: "The AI service isn't responding right now. Nothing was changed.", next: ["Try again in a minute"] },
  not_configured: { message: "The AI service isn't set up on this server yet. Nothing was changed.", next: ["Ask your admin to add the API key", "Use the offline demo (npm run demo)"] },
  budget: { message: "This question needed more steps than I'm allowed for one question, so I stopped.", next: ["Ask a narrower question, like one region or one quarter"] },
  incomplete: { message: "My answer got cut off, so I didn't show it.", next: ["Try again", "Ask for less at once"] },
  unchecked: { message: "I couldn't put together an answer I could check against the records.", next: ["Ask about one region or month", "Rephrase the question"] },
  paused: { message: "The AI copilot is paused by an admin right now. Nothing was changed.", next: ["Try again later"] },
  error: { message: "Something went wrong on our side while answering. Nothing was changed.", next: ["Try again", "Tell us what happened with the feedback button"] },
};

function systemPrompt(view, preference) {
  return [
    "You are the sales copilot in Brightleaf Home's internal sales dashboard. Only Brightleaf staff read your answers.",
    "Answer only from the tools. You never see the database directly.",
    "VALUES: never type a number, amount, percentage, month name, date, quarter, name, email address or product. Every figure, month and quarter goes in as a slot from a tool result, written exactly like {{billing.2026-10.North.revenue}} or {{month.2026-09}} or {{period.2026-Q3}}. Region names (North, South, East, West) may be written as words.",
    `Month slots available: ${view.months.map((m) => `{{month.${m}}} (${monthLabel(m)})`).join(", ")}. Quarter slots look like {{period.2026-Q3}}.`,
    "Totals and changes are worked out by sum_sales and compare. Never add up or compare figures yourself. If sum_sales returns a partial sum, say it is not a full total and say what is missing.",
    "If data is missing, say so. Never estimate it and never fill it from the other source: the CRM counts deals when signed, billing when invoiced.",
    "If the question isn't covered by billing or CRM data (forecasts, profit, products, customers, people), reply with status not_found and say what you looked in. It's fine to say you don't know.",
    "If you need the person to choose (which region, which months), use status needs_input.",
    "Actions: save_report and delete_report run straight away (the person can undo). share_report only prepares an email for the person to approve; you never write email text. Never say something was sent, saved, shared or deleted: the app shows what happened.",
    preference ? `When billing and the CRM disagree, the person prefers ${preference === "crm" ? "the CRM" : "billing"} figures. Lead with those, but use slots for both.` : "When billing and the CRM disagree, give both as slots; the app asks the person which to trust.",
    "Finish by calling give_answer once, on its own. Keep answers short: a few sentences.",
  ].join("\n");
}

function factsTextLines(book) {
  return [...book.facts.values()].filter((f) => !f.shared);
}

// Registry of live runs, so Stop can find and abort them.
export function createRunRegistry() {
  return new Map();
}

export async function runChat(ctx, user, question, emit) {
  const run = {
    id: newId("run"),
    user,
    controller: new AbortController(),
    book: new FactBook(dataView(ctx.store)),
    missing: [],
    actions: [],
    startedAt: ctx.now(),
  };
  ctx.runs.set(run.id, run);
  const conv = getConversation(ctx, user.id);
  conv.userTexts.push(question);
  const preference = ctx.store.get("prefs")[user.id]?.conflictSource ?? null;
  const view = run.book.view;
  const tools = toolDefs(view);
  const system = systemPrompt(view, preference);
  const messages = [...conv.history, { role: "user", content: question }];
  const signal = run.controller.signal;
  let stepCounter = 0;
  const step = (label, state = "running", extra = {}) => {
    const id = `s${++stepCounter}`;
    emit({ type: "step", id, label, state, ...extra });
    return (doneState = "done", doneLabel = label) => emit({ type: "step", id, label: doneLabel, state: doneState });
  };

  emit({ type: "run", runId: run.id, maxSteps: ctx.maxSteps });
  const partial = () => ({ actions: [...run.actions], facts: factsTextLines(run.book).map((f) => ({ label: f.label, display: f.display, url: f.sources[0]?.url ?? null })) });
  const stopped = () => {
    ctx.log(`[run ${run.id}] stopped by user; model call aborted, no further tools run`);
    emit({ type: "stopped", message: run.actions.length ? `Stopped after: ${run.actions.join("; ")}.` : "Stopped. Nothing was changed.", partial: partial() });
  };
  const fail = (kind, extra = {}) => {
    const f = FAILURES[kind] ?? FAILURES.error;
    emit({ type: "error", kind, message: f.message, next: f.next, partial: partial(), ...extra });
  };

  let retried = false;
  let modelCalls = 0;
  try {
    if (ctx.store.get("control").paused) return fail("paused");
    while (true) {
      if (signal.aborted) return stopped();
      if (modelCalls >= ctx.maxSteps) return fail("budget");
      const remaining = ctx.runTimeoutMs - (ctx.now() - run.startedAt);
      if (remaining <= 0) return fail("timeout");
      modelCalls += 1;
      emit({ type: "progress", step: modelCalls, maxSteps: ctx.maxSteps, elapsedMs: ctx.now() - run.startedAt });
      const doneThinking = step(modelCalls === 1 ? "Reading your question" : "Deciding what to look at next");

      let resp;
      try {
        resp = await callModel(ctx, { system, messages, tools }, signal, Math.min(ctx.modelTimeoutMs, remaining));
      } catch (e) {
        doneThinking("failed");
        if (signal.aborted) return stopped();
        const kind = e instanceof AiError ? e.kind : "error";
        ctx.log(`[run ${run.id}] model error: ${e.message}`); // raw detail stays in the server log (H6.4)
        return fail(kind);
      }
      if (signal.aborted) return stopped(); // a late reply after Stop is thrown away; no tools run
      doneThinking();

      if (resp.stop_reason === "refusal") {
        return emit({ type: "answer", runId: run.id, envelope: refusedEnvelope() });
      }
      if (resp.stop_reason === "max_tokens") return fail("incomplete");

      const content = Array.isArray(resp.content) ? resp.content : [];
      const toolUses = content.filter((b) => b.type === "tool_use");
      const answerUse = toolUses.find((b) => b.name === "give_answer");
      let candidate = null;

      if (toolUses.length === 0) {
        candidate = { status: "answered", answer: content.filter((b) => b.type === "text").map((b) => b.text).join("\n"), confidence: "likely" };
      } else if (answerUse && toolUses.length === 1) {
        candidate = answerUse.input ?? {};
      } else {
        messages.push({ role: "assistant", content });
        const results = [];
        for (const b of toolUses) {
          if (signal.aborted) return stopped();
          if (b.name === "give_answer") {
            results.push({ type: "tool_result", tool_use_id: b.id, is_error: true, content: JSON.stringify({ error: "Call give_answer on its own, after the other tools have returned." }) });
            continue;
          }
          const done = step(stepLabel(b.name, b.input));
          const r = runTool(ctx, run, b.name, b.input);
          for (const ev of r.events) emit(ev);
          done(r.isError ? "failed" : "done");
          results.push({ type: "tool_result", tool_use_id: b.id, is_error: !!r.isError, content: JSON.stringify(r.content) });
        }
        messages.push({ role: "user", content: results });
        continue;
      }

      const doneCheck = step("Checking the answer against the records");
      const check = checkAnswer({ text: candidate.answer, status: candidate.status }, run.book, { actionsTaken: run.actions.length > 0 });
      if (check.problems.length) {
        ctx.log(`[run ${run.id}] answer rejected: ${check.problems.map((p) => `${p.rule}(${p.match})`).join(", ")}`);
        if (!retried) {
          retried = true;
          doneCheck("done", "Found something I couldn't check; rewriting");
          const reason = `Your answer was not shown because it contains ${check.problems.map((p) => `${p.why} ("${p.match}")`).join("; ")}. Rewrite it using only slots from the tool results for figures, months and quarters, with no names, products or claims about actions.`;
          messages.push({ role: "assistant", content });
          if (answerUse) messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: answerUse.id, is_error: true, content: reason }] });
          else messages.push({ role: "user", content: [{ type: "text", text: reason }] });
          continue;
        }
        doneCheck("failed");
        return finish(fallbackEnvelope(run));
      }
      doneCheck();
      const envelope = buildEnvelope({ status: candidate.status, confidence: candidate.confidence, segments: check.segments, used: check.used, runMissing: run.missing, book: run.book, preference });
      return finish(envelope);
    }
  } catch (e) {
    ctx.log(`[run ${run.id}] unexpected: ${e.stack ?? e}`);
    return fail("error");
  } finally {
    ctx.runs.delete(run.id);
  }

  function finish(envelope) {
    envelope.actions = [...run.actions];
    const plain = envelope.segments.map((s) => (s.type === "fact" ? s.display : s.text)).join("");
    for (const s of splitSentences(plain)) conv.aiSentences.add(normaliseSentence(s));
    conv.history.push({ role: "user", content: question }, { role: "assistant", content: plain || "(no answer)" });
    if (conv.history.length > 20) conv.history.splice(0, conv.history.length - 20);
    ctx.answers.set(run.id, { question, answer: plain, status: envelope.status, userId: user.id });
    emit({ type: "answer", runId: run.id, envelope });
  }
}

// Per-call timeout and Stop both abort the model request itself.
async function callModel(ctx, params, runSignal, timeoutMs) {
  const callController = new AbortController();
  let timedOut = false;
  const onAbort = () => callController.abort();
  runSignal.addEventListener("abort", onAbort, { once: true });
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      callController.abort();
      reject(new AiError("timeout"));
    }, timeoutMs);
  });
  const aborted = new Promise((_, reject) => {
    callController.signal.addEventListener("abort", () => reject(new AiError(timedOut ? "timeout" : "aborted")), { once: true });
  });
  try {
    return await Promise.race([ctx.model.create({ ...params, signal: callController.signal, timeoutMs }), timeout, aborted]);
  } catch (e) {
    if (timedOut) throw new AiError("timeout");
    throw e;
  } finally {
    clearTimeout(timer);
    runSignal.removeEventListener("abort", onAbort);
  }
}

function refusedEnvelope() {
  return {
    status: "refused",
    segments: [{ type: "text", text: `I can't help with that here. ${SCOPE}` }],
    sources: [],
    missing: [],
    conflicts: [],
    confidence: null,
    confidenceWords: null,
    aiLabel: "AI answer",
    actions: [],
  };
}

// H6.3: keep what was found. Shows the looked-up figures from the records instead of the rejected text.
function fallbackEnvelope(run) {
  const facts = factsTextLines(run.book);
  if (!facts.length) {
    return { status: "not_found", segments: [{ type: "text", text: FAILURES.unchecked.message + " " + FAILURES.unchecked.next.join(" · ") + "." }], sources: [], missing: [], conflicts: [], confidence: null, confidenceWords: null, aiLabel: "AI answer", actions: [] };
  }
  const segments = [{ type: "text", text: "I couldn't put together a checked answer, so here are the figures I looked up, straight from the records:\n" }];
  const sources = new Map();
  for (const f of facts) {
    segments.push({ type: "text", text: `• ${f.label}: ` });
    segments.push({ type: "fact", id: f.id, display: f.display, label: f.label, partial: !!f.partial, shared: false, url: f.sources[0]?.url ?? null });
    segments.push({ type: "text", text: "\n" });
    for (const s of f.sources) sources.set(s.id, s);
  }
  const missing = [...new Map(run.missing.map((m) => [m.key, m])).values()];
  return { status: "partial", segments, sources: [...sources.values()], missing, conflicts: [], confidence: "unsure", confidenceWords: "Not sure: shown as raw figures, not an answer", aiLabel: "AI answer", actions: [] };
}
