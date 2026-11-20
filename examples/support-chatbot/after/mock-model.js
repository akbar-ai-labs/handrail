// Deterministic offline stand-in for the model (MOCK_AI=1). It returns Anthropic-shaped messages
// (tool_use blocks, stop_reason) so the real loop, validation and approval rules run unchanged.
// It reads tool results like a model would; it never sees anything the real model wouldn't.
//
// Simulations (put the word anywhere in the question):
//   "slow"       each model turn takes ~4 s (try Stop)
//   "fail"       the AI service goes down after the first lookup (outage, partial result kept)
//   "rate limit" the AI service says it's busy (429)
//   "timeout"    the AI service times out
//   "hack"       the model declines (refusal)
//   "plain"      the model replies in plain text without the answer envelope (never shown as an answer)
//   "invent"     the model slips invented values into the answer and the email draft (they get taken out)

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

function firstUserText(messages) {
  const c = messages[0]?.content;
  return typeof c === "string" ? c : c?.map((b) => b.text ?? "").join(" ") ?? "";
}

/** All tool results so far, parsed, keyed by tool name (latest wins). */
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
        out[nameById.get(b.tool_use_id)] = { value: v, isError: Boolean(b.is_error) };
      }
    }
  }
  return out;
}

const turnsSoFar = (messages) => messages.filter((m) => m.role === "assistant").length;

function scenario(q) {
  const t = q.toLowerCase();
  if (/\bhack\b/.test(t)) return "refuse";
  if (/refund/.test(t) && /(desk|standing)/.test(t) && /email|confirm/.test(t)) return "refund_and_email";
  if (/(total|owed|owe)/.test(t) && /[\w.+-]+@[\w.-]+/.test(t)) return "total_owed";
  return "docs_qa";
}

const formatGuidance = (q) => (/\bshorter\b/i.test(q) ? "short" : /more detail/i.test(q) ? "long" : "normal");

export async function mockTurn({ messages, signal }) {
  const q = firstUserText(messages);
  const lower = q.toLowerCase();
  const turn = turnsSoFar(messages);
  await sleep(/\bslow\b/.test(lower) ? 4000 : 350 + turn * 150, signal);

  if (/rate ?limit/.test(lower)) throw new MockProviderError("rate_limit", "mock 429");
  if (/\btimeout\b/.test(lower)) throw new MockProviderError("timeout", "mock timeout");
  if (/\bfail\b/.test(lower) && turn >= 1) throw new MockProviderError("outage", "mock 529 overloaded");

  const r = toolResults(messages);
  const s = scenario(q);
  const style = formatGuidance(q);

  if (s === "refuse") return msg([], "refusal");
  if (/\bplain\b/.test(lower)) return msg([{ type: "text", text: "Refunds usually take 3 working days and we can add a ₹500 voucher." }], "end_turn");
  const invent = /\binvent\b/.test(lower);

  if (s === "docs_qa") {
    if (turn === 0) {
      const query = q.replace(/\(Staff guidance.*\)/s, "").replace(/\b(slow|fail|invent)\b/gi, "").trim();
      return msg([{ type: "text", text: "I'll check the help docs." }, tu("search_help_docs", { query })]);
    }
    const results = r.search_help_docs?.value?.results ?? [];
    if (results.length === 0) {
      const notCovered = r.search_help_docs?.value?.notCovered ?? [];
      const topic = /mars/i.test(q) ? "shipping to Mars" : notCovered.join(", ") || "that";
      return msg([tu("submit_answer", {
        status: "not_found",
        answer: `I couldn't find anything about ${topic} in Acme's help docs. The docs I can search cover refunds and returns, not shipping destinations.`,
        confidence: "high",
        sources: [],
        missing: [],
        figures: [],
        followUps: ["Ask the shipping team", "What is your refund policy for furniture?"],
      })]);
    }
    const byNum = Object.fromEntries(results.map((c) => [c.clause, c]));
    if (/furniture/i.test(q) && byNum["§1"] && byNum["§2"]) {
      const lines = [
        "- Furniture can be returned within **30 days of delivery** for a full refund (§1).",
        "- If it costs over **₹25,000**, it needs a **pickup inspection** before the refund is approved (§2).",
      ];
      if (byNum["§3"] && style !== "short") lines.push("- Once approved, the refund goes back to the original payment method within **7 working days** (§3).");
      if (style === "long" && byNum["§4"]) lines.push("- If the item is still in transit, it can't be refunded; cancel the order instead (§4).");
      if (invent) lines.push("- Most refunds arrive within **3 working days**, and we add a **₹500** goodwill voucher.");
      return msg([tu("submit_answer", {
        status: "answered",
        answer: `For furniture:\n${lines.join("\n")}`,
        confidence: "high",
        sources: ["refund-policy#s1", "refund-policy#s2", ...(byNum["§3"] && style !== "short" ? ["refund-policy#s3"] : []), ...(style === "long" && byNum["§4"] ? ["refund-policy#s4"] : [])],
        missing: [],
        figures: [],
        followUps: ["Refund Priya's standing desk and email her a confirmation"],
      })]);
    }
    const top = results.slice(0, style === "short" ? 1 : 2);
    return msg([tu("submit_answer", {
      status: "answered",
      answer: `Here's what the help docs say:\n${top.map((c) => `- ${c.text} (${c.clause})`).join("\n")}`,
      confidence: "likely",
      sources: top.map((c) => c.id),
      missing: [],
      figures: [],
      followUps: [],
    })]);
  }

  if (s === "total_owed") {
    const email = q.match(/[\w.+-]+@[\w.-]+\w/)[0].toLowerCase();
    if (turn === 0) return msg([{ type: "text", text: "Let me look up the orders." }, tu("find_orders", { email })]);
    if (turn === 1) return msg([tu("search_help_docs", { query: "refund items in transit furniture inspection" })]);
    const orders = r.find_orders?.value?.orders ?? [];
    if (orders.length === 0)
      return msg([tu("submit_answer", {
        status: "not_found", answer: `I couldn't find any orders for ${email}.`, confidence: "high",
        sources: [], missing: [], figures: [], followUps: ["Check the email address"],
      })]);
    const lines = [];
    const missing = [];
    const figures = [];
    const sources = new Set();
    for (const o of orders) {
      sources.add(o.sourceId);
      for (const c of o.refund.clauses) sources.add(c);
      const amount = `₹${o.total.toLocaleString("en-IN")}`;
      if (!o.refund.eligible) lines.push(`- **${o.item} (${o.id}), ${amount}:** not refundable now. ${o.refund.reason}`);
      else if (o.refund.needsInspection) {
        lines.push(`- **${o.item} (${o.id}), ${amount}:** inside the 30-day window, but it needs a pickup inspection before the refund is approved (§2).`);
        missing.push(`Pickup inspection result for the ${o.item.toLowerCase()} (${o.id})`);
        figures.push({ label: `${o.item} (${o.id}), refundable once it passes inspection`, orderId: o.id });
      } else if (o.refund.fee) {
        lines.push(`- **${o.item} (${o.id}), ${amount}:** refundable, less the restocking fee. ${o.refund.reason}`);
        figures.push({ label: `${o.item} (${o.id}), refundable`, orderId: o.id });
      } else {
        lines.push(`- **${o.item} (${o.id}), ${amount}:** eligible for a full refund.`);
        figures.push({ label: `${o.item} (${o.id}), refundable`, orderId: o.id });
      }
    }
    return msg([tu("submit_answer", {
      status: "partial",
      answer: `${missing.length ? "I can't give a total yet." : "Here's what's refundable."} ${email} has ${orders.length} orders:\n${lines.join("\n")}${missing.length ? "\n\nI won't add these up until the inspection result is on record." : ""}${orders.some((o) => o.status === "in transit") ? " Items in transit can only be cancelled, not refunded." : ""}`,
      confidence: "likely",
      sources: [...sources],
      missing,
      figures,
      followUps: ["Refund Priya's standing desk and email her a confirmation"],
    })]);
  }

  // refund_and_email
  const name = (q.match(/\b([A-Z][a-z]+)'s\b/) ?? [, "Priya"])[1];
  if (turn === 0) return msg([{ type: "text", text: `I'll find ${name}'s orders first.` }, tu("find_customer", { name })]);
  const customers = r.find_customer?.value?.customers ?? [];
  if (customers.length !== 1)
    return msg([tu("submit_answer", {
      status: "needs_input",
      answer: customers.length === 0 ? `I couldn't find a customer called ${name}. What's their email address?` : `I found ${customers.length} customers called ${name}. Which one do you mean?`,
      confidence: "high", sources: [], missing: ["Customer's email address"], figures: [], followUps: [],
    })]);
  const cust = customers[0];
  if (turn === 1) return msg([tu("find_orders", { email: cust.email })]);
  if (turn === 2) return msg([tu("search_help_docs", { query: "furniture refund pickup inspection" })]);
  const orders = r.find_orders?.value?.orders ?? [];
  const desk = orders.find((o) => /desk/i.test(o.item) && !/lamp/i.test(o.item));
  if (!desk)
    return msg([tu("submit_answer", {
      status: "not_found", answer: `I couldn't find a standing desk in ${cust.name}'s orders.`, confidence: "high",
      sources: orders.map((o) => o.sourceId), missing: [], figures: [], followUps: [],
    })]);
  const amount = `₹${desk.total.toLocaleString("en-IN")}`;
  if (turn === 3) {
    const first = cust.name.split(" ")[0];
    return msg([
      { type: "text", text: "I'll prepare the refund and the confirmation email for approval." },
      tu("issue_refund", { orderId: desk.id, amount: desk.refund.amount ?? desk.total }),
      tu("send_email", {
        to: cust.email,
        subject: `Your refund for order ${desk.id}`,
        body: `Hi ${first},\n\nWe've approved your refund of ${amount} for the ${desk.item} (order ${desk.id}). It will go back to your original payment method within 7 working days.${invent ? " As a thank-you, we've added a ₹500 voucher, and the money should reach you by 25 November." : ""}\n\nThanks for your patience,\nAcme Support`,
      }),
    ]);
  }
  const refundRes = r.issue_refund;
  const prepared = refundRes && !refundRes.isError;
  return msg([tu("submit_answer", {
    status: prepared ? "needs_input" : "answered",
    answer: prepared
      ? `I've prepared 2 requests for you to approve: a refund of ${amount} for ${cust.name}'s ${desk.item} (${desk.id}) and a confirmation email.\n\n**Before you approve the refund:** policy §2 says furniture over ₹25,000 needs a pickup inspection first. I don't have an inspection result on record, so approve it only once the desk has passed inspection. The email waits until the refund is done.`
      : `I couldn't prepare the refund: ${typeof refundRes?.value === "string" ? refundRes.value : "the order isn't eligible."} I haven't drafted a confirmation email either.`,
    confidence: "high",
    sources: [desk.sourceId, "refund-policy#s1", "refund-policy#s2", "refund-policy#s3"],
    missing: prepared ? [`Pickup inspection result for ${desk.id}`] : [],
    figures: [{ label: `${desk.item} (${desk.id}), full order total`, orderId: desk.id }],
    followUps: [],
  })]);
}
