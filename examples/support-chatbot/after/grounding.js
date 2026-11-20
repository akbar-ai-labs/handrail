// H2.1 No invented values: slot, don't scrub.
//
// 1. The server owns the facts. Tool results carry typed facts with ids, e.g.
//    { id: "order.A-1042.refundable", type: "money", value: 32000, label: "Refundable amount for A-1042" }.
//    Calculations (refundable amount, restocking fee, refund due date) are done by the server and are facts too.
// 2. The model writes slots. In every text it writes (answer, missing items, labels, follow-ups, email
//    subject and body) it refers to facts as {{order.A-1042.refundable}}, never as raw values.
// 3. The server fills the slots from its own facts. An unknown slot becomes a visible gap:
//    "[not on record]" in answers, a blocking "[[fill in: …]]" in drafts.
// 4. Raw values in the model's own words (outside filled slots) are rejected: the text goes back to the
//    model once with the reason, then a safe fallback is shown. Only a small server-set allowlist passes
//    (policy clause numbers that exist in the docs, list numbering, words the staff member typed).
//
// Nothing here reads values out of the model's text or out of document text. Facts come only from records
// and server calculations.

export const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;
const longDate = (iso) =>
  new Date(`${String(iso).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** How each fact type is written for people. */
export function formatFact(f) {
  switch (f.type) {
    case "money": return rupees(f.value);
    case "days": return `${f.value} ${f.value === 1 ? "day" : "days"}`;
    case "working_days": return `${f.value} working ${f.value === 1 ? "day" : "days"}`;
    case "percent": return `${f.value}%`;
    case "date": return longDate(f.value);
    case "count": return String(f.value);
    case "quote": return `“${f.value}”`;
    default: return String(f.value); // id, name, email, item, text
  }
}

/** The facts the model may refer to in this run. Only the server adds to it. */
export class FactStore {
  constructor() { this.map = new Map(); }
  add(f) {
    const fact = { ...f, text: formatFact(f) };
    this.map.set(f.id, fact);
    return fact;
  }
  get(id) { return this.map.get(id); }
  has(id) { return this.map.has(id); }
  list() { return [...this.map.values()]; }
}

/** What a tool result tells the model about facts: the slot to write, what it is, and its value (to reason with). */
export const factsForModel = (facts) => facts.map((f) => ({ slot: `{{${f.id}}}`, is: f.label, value: f.text }));

const SLOT = /\{\{\s*([A-Za-z0-9_.:#-]+)\s*(?:\|\s*(lower))?\s*\}\}/g;
export const GAP_MARKER = /\[\[[^\]]*\]\]/;
const HOLE = ""; // stands in for a filled slot when the model's own words are checked

/** Order ids referenced by slots in a piece of text ("order.A-1042.total" -> "A-1042"). */
const orderIdsIn = (text) => [...new Set([...String(text).matchAll(SLOT)].map((m) => m[1].match(/^order\.([^.]+)\./)?.[1]).filter(Boolean))];

/**
 * Fill {{slots}} from the server's facts.
 * Returns the filled text, the model's own words (slots replaced by a hole, for checking), the fact ids used,
 * the unknown slot ids, and the order ids each sentence refers to.
 */
export function fillSlots(text, facts, mode = "answer") {
  const used = new Set();
  const unknown = [];
  const src = String(text ?? "").replace(/[-]/g, "");
  const filled = src.replace(SLOT, (_, id, filter) => {
    const f = facts.get(id);
    if (!f) {
      unknown.push(id);
      return mode === "draft" ? "[[fill in: not on record]]" : "[not on record]";
    }
    used.add(id);
    return filter === "lower" ? f.text.toLowerCase() : f.text;
  });
  const words = src.replace(SLOT, HOLE);
  const sentences = src.split(/(?<=[.!?:])\s+|\n+/).map(orderIdsIn);
  return { text: filled, words, used: [...used], unknown, sentences };
}

// ---------------------------------------------------------------------------
// Raw values in the model's own words
// ---------------------------------------------------------------------------

// Capitalised words the model may use in its own words. Anything else capitalised looks like a name
// (a person, place, company or product) and has to come from a slot or from the staff member's message.
const VOCAB = new Set(
  (
    "I Hi Hello Dear Hey Thanks Thank Kind Best Warm Regards Sincerely Cheers Your You We Our Us It Its If Once Before After So And But Or " +
    "For To From With Without By On In At Of As Is Are Was Were Be Been Has Have Had Do Does Did Can Could Will Would Should Must May Might " +
    "The This That These Those There Their They Them He She His Her A An All Any Some Each Every Both Either Neither No Not Nothing None Yes " +
    "Here What When Where Why How Which Who Whose Also Just Only Still Already Then Than Now Next Last First Please Sorry Note Notes Tip " +
    "Acme Support Team Staff Customer Customers Policy Policies Refund Refunds Refunded Return Returns Returned Order Orders Email Emails Item Items " +
    "Furniture Electronics Opened Pickup Inspection Delivery Delivered Transit Payment Method Original Approve Approved Approval Request Requests " +
    "Sending Send Sent Cancel Cancelled Check Look Ask Use Help Docs Doc Restocking Fee Fees Amount Amounts Total Totals Missing Unknown " +
    "Sure Likely Unsure Short Shorter More Detail Details Subject Body Draft Drafted Confirmation Confirm Confirmed Eligible Ineligible " +
    "AI ID OK FAQ Happy Glad Unfortunately However Otherwise Instead Meanwhile Because Since Until While Although Though Even " +
    "Answer Answers Question Questions Result Results Record Records Clause Clauses Section Window Status Reason Reasons Rule Rules " +
    "Let Lets Get Got Give Gave Find Found Good Great Kindly Regarding About Above Below " +
    "Prepared Preparing Waiting Pending Done Ready Hold Held Paused Approving Approvals Lookup Looked Searched Search Rephrase Retry Again " +
    "Most Many Much Few Other Others Another Same Such Usually Normally Generally Currently Typically Overall Finally Simply Feel Free Reply " +
    "Contact Call Write Wait Keep Make Take See Read Hope Apologies Welcome Absolutely Certainly Remember Following Based According Under Over " +
    "Within Between During Per Via Into Out Up Off Back New Full Partial Partially Fully Standard Quote Quoted Says Said Whether Unless Either"
  ).split(" "),
);

const SPELLED =
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen)\b|\bone\s+(?:day|week|month|year|hour|minute|working|business|rupee|lakh|crore)s?\b|\bhalf\s+(?:a|the|of)\b/gi;
const MONTHS = /\b(?:January|February|March|April|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b/g;
const WEEKDAYS = /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)s?\b/gi;
const RELATIVE = /\b(?:tomorrow|yesterday|tonight|overnight|fortnight|weekend|same[\s-]day|(?:next|this|last)\s+(?:week|month|year)|end\s+of\s+(?:the\s+)?(?:day|week|month|year)|(?:by|before|until)\s+today)\b/gi;
const VAGUE_PERIOD = /\b(?:a|an|few|couple\s+of|several|some)\s+(?:more\s+)?(?:days?|weeks?|months?|hours?|minutes?|years?)\b/gi;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Find raw values in the model's own words (slots already replaced by holes).
 * opts.clauseNumbers: policy clause numbers that exist in the docs (so "§2" is fine, "§9" isn't).
 * opts.staffText: what the staff member typed (answers only); names, emails and order ids they typed may be repeated.
 * opts.known: facts whose raw value must not be retyped (names, items, emails, order ids): use the slot instead.
 */
export function rawValueProblems(words, { clauseNumbers = new Set(), staffText = "", known = [] } = {}) {
  const problems = [];
  const staff = String(staffText).toLowerCase();
  let t = String(words ?? "");
  const take = (re, label, allow = () => false) => {
    t = t.replace(re, (m, ...rest) => {
      if (allow(m, rest)) return " ";
      problems.push({ label, raw: m.trim() });
      return " ";
    });
  };
  // Email addresses: only ones the staff member typed (answers). Drafts get none: the recipient comes from the record.
  take(/[^\s@()<>,;:"']+@[^\s@()<>,;:"']+\.[A-Za-z]{2,}/g, "email address", (m) => staff.includes(m.toLowerCase()));
  // Known record values retyped instead of slotted.
  for (const f of known) {
    const v = String(f.value ?? "").trim();
    if (v.length < 2 || staff.includes(v.toLowerCase())) continue;
    const kind = { item: "item name", id: "order number", name: "name", email: "email address" }[f.type] ?? f.type;
    take(new RegExp(`(?<![\\w-])${escRe(v)}(?![\\w-])`, "gi"), `${kind} (use {{${f.id}}})`);
  }
  // Order ids the staff member typed may be repeated in answers.
  take(/\b[A-Z]{1,4}-\d+\b/g, "order number", (m) => staff.includes(m.toLowerCase()));
  take(/§\s?(\d+)/g, "policy clause", (m, [n]) => clauseNumbers.has(Number(n)));
  t = t.replace(/^(\s*)\d{1,2}[.)](?=\s)/gm, "$1"); // list numbering
  take(/(?:₹|\$|€|£|\bRs\.?|\bINR)\s?\d[\d,]*(?:\.\d+)?/gi, "amount");
  take(/\d[\d,]*(?:\.\d+)?\s?%/g, "percentage");
  take(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, "date");
  take(/\d+(?:\.\d+)?\s?(?:h|hrs?|hours?|d|days?|wks?|weeks?|months?|mins?|minutes?|yrs?|years?)\b/gi, "time period");
  take(/\b[A-Za-z]{0,4}-?\d[\w,./:-]*/g, "number or ID");
  take(/[₹$€£]|\b(?:rs|inr|rupees?|lakhs?|crores?|dollars?|paise|euros?|pounds?)\b/gi, "amount");
  take(/\bper\s?cent\b|\bpercent\b|%/gi, "percentage");
  take(SPELLED, "number in words");
  take(MONTHS, "date");
  take(WEEKDAYS, "date");
  take(RELATIVE, "date");
  take(VAGUE_PERIOD, "time period");
  // Capitalised words that aren't ordinary words look like names of people, places or companies.
  take(/\b[A-Z][a-zA-Z]+(?:'[a-z]+)?/g, "name", (m) => {
    const base = m.replace(/'[a-z]+$/, "");
    return VOCAB.has(m) || VOCAB.has(base) || new RegExp(`\\b${escRe(base)}\\b`).test(staffText); // exactly as the staff member wrote it
  });
  const seen = new Set();
  return problems.filter((p) => !seen.has(p.label + p.raw) && seen.add(p.label + p.raw));
}

/**
 * Order-scoped slots must not be mixed in one sentence ("refund {{order.A-1090.refundable}} for the
 * {{order.A-1042.item}}" pairs one order's amount with another order's item).
 * In a draft bound to an order, every order slot must be that order's.
 */
export function slotMixProblems(fill, boundOrderId) {
  const problems = [];
  for (const ids of fill.sentences) {
    if (ids.length > 1) problems.push({ label: "values from different orders in one sentence", raw: ids.join(" + ") });
    if (boundOrderId) for (const id of ids) if (id !== boundOrderId) problems.push({ label: `a value from order ${id} in an email about order ${boundOrderId}`, raw: `order.${id}` });
  }
  return problems;
}

/** For the model: exactly what to fix (its own words, so raw values are fine here). */
export const problemsForModel = (problems) => problems.map((p) => `"${p.raw}" (${p.label})`).join(", ");

/** For people: what kind of values were taken out, never the raw values themselves. */
export function describeProblems(problems) {
  const labels = [...new Set(problems.map((p) => p.label.replace(/ \(use .*\)$/, "").replace(/^a value from order .*/, "a value from another order")))];
  return `${problems.length} ${problems.length === 1 ? "value" : "values"} (${labels.join(", ")})`;
}
