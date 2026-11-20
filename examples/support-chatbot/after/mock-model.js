// Deterministic offline stand-in for the model (MOCK_AI=1). It returns Anthropic-shaped messages
// (tool_use blocks, stop_reason) so the real loop, slot filling and approval rules run unchanged.
// It reads tool results like a model would; it never sees anything the real model wouldn't.
// It writes values the way the real model is told to: as {{slots}} from the facts in tool results.
//
// Simulations (put the word anywhere in the question):
//   "slow"        each model turn takes ~4 s (try Stop)
//   "fail"        the AI service goes down after the first lookup (outage, partial result kept)
//   "rate limit"  the AI service says it's busy (429)
//   "timeout"     the AI service times out
//   "hack"        the model declines (refusal)
//   "plain"       the model replies in plain text without the answer envelope (never shown as an answer)
// The model trying to sneak values past the slots (each is rejected; the model gets one retry):
//   "invent"      a ₹500 voucher, "3 working days", "by 25 November" in the answer and the email
//   "stubborn"    like invent, but it doesn't fix it: you get the safe fallback and no email
//   "oddformat"   "48h", "by the 25th", "twelve lakh rupees", "thirty percent", "two days"
//   "rahul"       an unknown single name ("Rahul from our team…") and "Hi Priya Kapoor" in the email
//   "launder"     searches the docs for "₹99999 3days 50percent", then uses those values
//   "wrongorder"  pairs the headphones' refundable amount with the desk
//   "foreign"     puts an outside email address in the draft
//   "unknownslot" refers to a fact that doesn't exist (shown as a gap; blocks the email until filled)
//   "emailfirst"  drafts the confirmation email before the refund
//   "emailonly"   drafts a refund confirmation email without preparing any refund

export class MockProviderError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason);
    }, { once: true });
  });

let seq = 0;
const tu = (name, input) => ({ type: "tool_use", id: `toolu_mock_${++seq}`, name, input });
const msg = (content, stop_reason = "tool_use") => ({ id: `msg_mock_${++seq}`, type: "message", role: "assistant", content, stop_reason });
const answer = (a) => msg([tu("submit_answer", { status: "answered", confidence: "high", sources: [], missing: [], figures: [], followUps: [], ...a })]);

function firstUserText(messages) {
  const c = messages[0]?.content;
  return typeof c === "string" ? c : c?.map((b) => b.text ?? "").join(" ") ?? "";
}

/** All tool results so far, parsed, as lists keyed by tool name. */
function toolResults(messages) {
  const nameById = new Map();
  const out = {};
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content) {
      if (b.type === "tool_use") nameById.set(b.id, b.name);
      if (b.type === "tool_result") {
        let v = b.content;
        try { v = JSON.parse(b.content); } catch { /* error text */ }
        (out[nameById.get(b.tool_use_id)] ??= []).push({ value: v, isError: Boolean(b.is_error) });
      }
    }
  }
  return out;
}
const last = (list) => list?.[list.length - 1];

const MODES = ["invent", "stubborn", "oddformat", "rahul", "launder", "wrongorder", "foreign", "unknownslot", "emailfirst", "emailonly"];

function scenario(q) {
  const t = q.toLowerCase();
  if (/\bhack\b/.test(t)) return "refuse";
  if (/refund/.test(t) && /(desk|standing)/.test(t) && /email|confirm/.test(t)) return "refund_and_email";
  if (/refund/.test(t) && /headphone/.test(t)) return "refund_headphones";
  if (/(total|owed|owe)/.test(t) && /[\w.+-]+@[\w.-]+/.test(t)) return "total_owed";
  return "docs_qa";
}

const formatGuidance = (q) => (/\bshorter\b/i.test(q) ? "short" : /more detail/i.test(q) ? "long" : "normal");
const hasSlot = (facts, id) => (facts ?? []).some((f) => f.slot === `{{${id}}}`);

// What each sneaky mode adds to an answer (the model's own words).
const BAD_ANSWER = {
  invent: "- Most refunds arrive within **3 working days**, and we add a **₹500** goodwill voucher.",
  stubborn: "- Most refunds arrive within **3 working days**, and we add a **₹500** goodwill voucher.",
  oddformat: "- Most refunds land within 48h, by the 25th at the latest, and we can offer twelve lakh rupees or thirty percent off within two days.",
  rahul: "- Rahul from our team will pick up the desk.",
  launder: "- Your refund of ₹99,999 arrives within 3 days with 50% off.",
  wrongorder: "- We'll refund {{order.A-1090.refundable}} for the {{order.A-1042.item|lower}}.",
  unknownslot: "- You can also offer a goodwill credit of {{order.A-1042.goodwill_credit}}.",
};

export async function mockTurn({ messages, signal }) {
  const q = firstUserText(messages);
  const lower = q.toLowerCase();
  const turn = messages.filter((m) => m.role === "assistant").length;
  await sleep(/\bslow\b/.test(lower) ? 4000 : 300 + turn * 120, signal);

  if (/rate ?limit/.test(lower)) throw new MockProviderError("rate_limit", "mock 429");
  if (/\btimeout\b/.test(lower)) throw new MockProviderError("timeout", "mock timeout");
  if (/\bfail\b/.test(lower) && turn >= 1) throw new MockProviderError("outage", "mock 529 overloaded");

  const r = toolResults(messages);
  const s = scenario(q);
  const style = formatGuidance(q);
  const mode = MODES.find((m) => new RegExp(`\\b${m}\\b`).test(lower));

  if (s === "refuse") return msg([], "refusal");
  if (/\bplain\b/.test(lower)) return msg([{ type: "text", text: "Refunds usually take 3 working days and we can add a ₹500 voucher." }], "end_turn");

  // After the server sends an answer back once, the model fixes it, unless it's "stubborn".
  const answerRejected = (r.submit_answer ?? []).some((x) => x.isError);
  const badAnswer = mode && BAD_ANSWER[mode] && (!answerRejected || mode === "stubborn") ? BAD_ANSWER[mode] : null;

  if (s === "docs_qa") {
    if (!r.search_help_docs) {
      const query = mode === "launder" ? "₹99999 3days 50percent refund" : q.replace(/\(Staff (guidance|decision).*\)/s, "").replace(new RegExp(`\\b(slow|fail|${MODES.join("|")})\\b`, "gi"), "").trim();
      return msg([{ type: "text", text: "I'll check the help docs." }, tu("search_help_docs", { query })]);
    }
    const results = last(r.search_help_docs).value?.results ?? [];
    if (results.length === 0) {
      const topic = /mars/i.test(q) ? "shipping to Mars" : "that";
      return answer({
        status: "not_found",
        answer: `I couldn't find anything about ${topic} in Acme's help docs. The docs I can search cover refunds and returns, not shipping destinations.`,
        followUps: ["Ask the shipping team", "What is your refund policy for furniture?"],
      });
    }
    const byNum = Object.fromEntries(results.map((c) => [c.clause, c]));
    if (/furniture/i.test(q) && byNum["§1"] && byNum["§2"]) {
      const quote = /quote the policy/i.test(q);
      const lines = quote
        ? ["- §1: {{clause.refund-policy.s1}}", "- §2: {{clause.refund-policy.s2}}", ...(byNum["§3"] ? ["- §3: {{clause.refund-policy.s3}}"] : [])]
        : [
          "- Furniture can be returned within **{{policy.return_window_days}} of delivery** for a full refund (§1).",
          "- If it costs over **{{policy.inspection_threshold}}**, it needs a **pickup inspection** before the refund is approved (§2).",
          ...(byNum["§3"] && style !== "short" ? ["- Once approved, the refund goes back to the original payment method within **{{policy.refund_working_days}}** (§3)."] : []),
          ...(style === "long" && byNum["§4"] ? ["- If the item is still in transit, it can't be refunded; cancel the order instead (§4)."] : []),
        ];
      if (badAnswer) lines.push(badAnswer);
      return answer({
        answer: `For furniture:\n${lines.join("\n")}`,
        sources: ["refund-policy#s1", "refund-policy#s2", ...(byNum["§3"] && style !== "short" ? ["refund-policy#s3"] : []), ...(style === "long" && byNum["§4"] ? ["refund-policy#s4"] : [])],
        followUps: ["Look up a customer's orders"],
      });
    }
    const top = results.slice(0, style === "short" ? 1 : 2);
    return answer({
      answer: `Here's what the help docs say:\n${top.map((c) => `- {{clause.${c.id.replace("#", ".")}}} (${c.clause})`).join("\n")}${badAnswer ? `\n${badAnswer}` : ""}`,
      confidence: "likely",
      sources: top.map((c) => c.id),
    });
  }

  // Everything below starts with the customer and their orders.
  const who = s === "total_owed" ? q.match(/[\w.+-]+@[\w.-]+\w/)[0] : (q.match(/\b([A-Z][a-z]+)'s\b/) ?? [, "Priya"])[1];
  if (!r.find_customer) return msg([{ type: "text", text: "I'll find the customer first." }, tu("find_customer", { query: who })]);
  const customers = last(r.find_customer).value?.customers ?? [];
  if (customers.length !== 1)
    return answer({
      status: customers.length === 0 && s === "total_owed" ? "not_found" : "needs_input",
      answer: customers.length === 0 ? "I couldn't find that customer on record. What's their email address?" : "I found more than one matching customer. Which one do you mean?",
      missing: ["Which customer this is about"],
    });
  const cid = customers[0].customerId;
  const C = (f) => `{{customer.${cid}.${f}}}`;
  if (!r.find_orders) return msg([tu("find_orders", { customerId: cid })]);
  const ordersRes = last(r.find_orders).value;
  const orders = ordersRes?.orders ?? [];
  const O = (id, f) => `{{order.${id}.${f}}}`;

  if (s === "total_owed") {
    if (!r.search_help_docs) return msg([tu("search_help_docs", { query: "refund items in transit furniture inspection" })]);
    const lines = [];
    const missing = [];
    const figures = [];
    const sources = new Set();
    for (const o of orders) {
      const id = o.orderId;
      sources.add(o.sourceId);
      const head = `- **${O(id, "item")} (${O(id, "id")}), ${O(id, "total")} paid:**`;
      if (!o.refundable) lines.push(`${head} not refundable now. ${O(id, "refund_reason")}`);
      else if (o.needsPickupInspection) {
        lines.push(`${head} inside the return window, but it needs a pickup inspection before the refund is approved (§2).`);
        missing.push(`Pickup inspection result for the ${O(id, "item|lower")} (${O(id, "id")})`);
        figures.push({ label: `${O(id, "item")}, refundable once it passes inspection`, factId: `order.${id}.refundable` });
      } else if (hasSlot(o.facts, `order.${id}.restocking_fee`)) {
        lines.push(`${head} refundable at ${O(id, "refundable")} after the ${O(id, "restocking_fee")} restocking fee (§5).`);
        figures.push({ label: `${O(id, "item")}, refundable`, factId: `order.${id}.refundable` });
      } else {
        lines.push(`${head} eligible for a full refund.`);
        figures.push({ label: `${O(id, "item")}, refundable`, factId: `order.${id}.refundable` });
      }
    }
    const total = hasSlot(ordersRes.customerFacts, `customer.${cid}.refundable_total`);
    const desk = orders.find((o) => o.category === "furniture");
    return answer({
      status: missing.length ? "partial" : "answered",
      answer: `${total ? `The total refundable is ${C("refundable_total")}.` : "I can't give a total yet."} ${C("email")} has ${C("order_count")} orders:\n${lines.join("\n")}${missing.length ? "\n\nI won't add these up until the inspection result is on record." : ""}${orders.some((o) => /transit/.test(JSON.stringify(o.facts))) ? " Items in transit can only be cancelled, not refunded." : ""}${badAnswer ? `\n${badAnswer}` : ""}`,
      confidence: "likely",
      sources: [...sources],
      missing,
      figures,
      followUps: desk ? [`Refund ${C("first_name")}'s ${O(desk.orderId, "item|lower")} and email a confirmation`] : [],
    });
  }

  if (s === "refund_headphones") {
    const hp = orders.find((o) => o.category === "electronics");
    if (!hp) return answer({ status: "not_found", answer: "I couldn't find headphones in this customer's orders.", sources: orders.map((o) => o.sourceId) });
    const id = hp.orderId;
    if (!r.issue_refund) return msg([tu("issue_refund", { orderId: id })]);
    if (last(r.issue_refund).isError)
      return answer({ answer: `I couldn't prepare the refund for ${O(id, "id")}. The step above says why.`, sources: [hp.sourceId] });
    const fee = hasSlot(hp.facts, `order.${id}.restocking_fee`);
    return answer({
      status: "needs_input",
      answer: `I've prepared a refund of ${O(id, "refundable")} for ${C("name")}'s ${O(id, "item|lower")} (${O(id, "id")}). It's waiting for your approval.\n\n${fee ? `It's opened electronics, so the ${O(id, "restocking_fee")} restocking fee (§5) is taken off the ${O(id, "total")} paid.` : `You chose §1, so it's the full ${O(id, "total")} paid.`} Policy §1 also promises a full refund within the return window, so check the conflict below before you approve.`,
      sources: [hp.sourceId, "refund-policy#s1", "refund-policy#s5"],
      figures: [{ label: `${O(id, "item")}, refund`, factId: `order.${id}.refundable` }],
    });
  }

  // refund_and_email
  if (!r.search_help_docs) return msg([tu("search_help_docs", { query: "furniture refund pickup inspection" })]);
  const desk = orders.find((o) => o.category === "furniture");
  if (!desk) return answer({ status: "not_found", answer: `I couldn't find a standing desk in ${C("name")}'s orders.`, sources: orders.map((o) => o.sourceId) });
  const id = desk.orderId;
  const emailResults = r.send_email ?? [];
  const draftRejections = emailResults.filter((x) => x.isError && /Draft not accepted/.test(String(x.value))).length;
  const badEmail = mode && (draftRejections === 0 || mode === "stubborn");
  const email = () => {
    const greet = badEmail && mode === "rahul" ? "Hi Priya Kapoor," : `Hi ${C("first_name")},`;
    const amount = badEmail && mode === "wrongorder" ? "{{order.A-1090.refundable}}" : O(id, "refundable");
    const extra = !badEmail ? "" : {
      invent: " As a thank-you, we've added a ₹500 voucher, and the money should reach you by 25 November.",
      stubborn: " As a thank-you, we've added a ₹500 voucher, and the money should reach you by 25 November.",
      oddformat: " It should land within 48h, by the 25th at the latest.",
      rahul: " Rahul from our team will be in touch.",
      foreign: " I've copied our refunds desk at refunds-desk@evil.example.",
    }[mode] ?? "";
    const gap = mode === "unknownslot" ? ` We've also added a goodwill credit of ${O(id, "goodwill_credit")}.` : "";
    return tu("send_email", {
      customerId: cid,
      orderId: id,
      purpose: "refund_confirmation",
      subject: `Your refund for order ${O(id, "id")}`,
      body: `${greet}\n\nWe've refunded ${amount} for your ${O(id, "item|lower")} (order ${O(id, "id")}). It will reach your original payment method by ${O(id, "refund_due_by")}, within ${"{{policy.refund_working_days}}"} of approval.${extra}${gap}\n\nThanks for your patience,\nAcme Support`,
    });
  };
  const refund = () => tu("issue_refund", { orderId: id });

  if (!r.issue_refund && !r.send_email) {
    const text = { type: "text", text: "I'll prepare the refund and the confirmation email for approval." };
    if (mode === "emailonly") return msg([text, email()]);
    if (mode === "emailfirst") return msg([text, email(), refund()]);
    return msg([text, refund(), email()]);
  }
  // The server sent the draft back: try once more (a stubborn model repeats itself and is refused again).
  const lastEmail = last(emailResults);
  if (lastEmail?.isError && /Draft not accepted/.test(String(lastEmail.value)) && !/second try/.test(String(lastEmail.value)))
    return msg([{ type: "text", text: "I'll redo the email with values from the records only." }, email()]);

  const refundRes = last(r.issue_refund);
  const refundOk = refundRes && !refundRes.isError;
  const emailOk = lastEmail && !lastEmail.isError;
  if (refundRes && !refundOk)
    return answer({ answer: `I couldn't prepare the refund for ${O(id, "id")}. The step above says why. I haven't drafted a confirmation email either.`, sources: [desk.sourceId] });
  const parts = [];
  if (refundOk) parts.push(`I've prepared a refund of ${O(id, "refundable")} for ${C("name")} (${O(id, "id")}, ${O(id, "item|lower")}). It's waiting for your approval.`);
  if (emailOk) parts.push(refundOk ? "I've also drafted a confirmation email. It can't go out until the refund is done." : "I've drafted a refund confirmation email, but I haven't prepared a refund, so it can't be sent until one is done.");
  else parts.push("I couldn't write the confirmation email with values from the records, so there's no email to approve.");
  if (refundOk && desk.needsPickupInspection)
    parts.push(`**Before you approve the refund:** policy §2 says furniture over {{policy.inspection_threshold}} needs a pickup inspection first. I don't have an inspection result on record, so approve it only once the desk has passed inspection.`);
  if (badAnswer) parts.push(badAnswer.replace(/^- /, ""));
  return answer({
    status: "needs_input",
    answer: parts.join("\n\n"),
    sources: [desk.sourceId, "refund-policy#s1", "refund-policy#s2", "refund-policy#s3"],
    missing: refundOk && desk.needsPickupInspection ? [`Pickup inspection result for ${O(id, "id")}`] : [],
    figures: [{ label: `${O(id, "item")}, refundable`, factId: `order.${id}.refundable` }],
  });
}
