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

/**
 * Fill {{slots}} from the server's facts.
 * Returns the filled text, the model's own words (slots replaced by a hole, for checking), the fact ids used,
 * and the unknown slot ids.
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
  return { text: filled, words, used: [...used], unknown };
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
    "Prepare Prepared Preparing Waiting Pending Done Ready Hold Held Paused Approving Approvals Lookup Looked Searched Search Rephrase Retry Again " +
    "Most Many Much Few Other Others Another Same Such Usually Normally Generally Currently Typically Overall Finally Simply Feel Free Reply " +
    "Contact Call Write Wait Keep Make Take See Read Hope Apologies Welcome Absolutely Certainly Remember Following Based According Under Over " +
    "Within Between During Per Via Into Out Up Off Back New Full Partial Partially Fully Standard Quote Quoted Says Said Whether Unless Either"
  ).split(" "),
);

// Number words, including Indian units and relative amounts ("twice what you paid", "zero restocking fee").
const SPELLED =
  /\b(?:zero|nil|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|lakhs?|lacs?|crores?|half|halves|twice|thrice|triple|quadruple|quarter|quarters)\b|\bdouble\b(?!-?check)|\bone\s+(?:day|week|month|year|hour|minute|working|business|rupee|lakh|crore|thousand|hundred)s?\b/gi;
// Ordinals are dates or positions ("by the fifth", "the 25th"). "first"/"second" only after a date word,
// so "a second approval" stays fine.
const ORDINALS =
  /\b(?:third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth)\b|\b(?:by|on|before|until|till|from|after)\s+(?:the\s+)?(?:first|second)\b/gi;
const MONTHS = /\b(?:January|February|March|April|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b/g;
const WEEKDAYS = /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)s?\b/gi;
const RELATIVE = /\b(?:tomorrow|yesterday|tonight|overnight|fortnight|weekend|noon|midnight|midday|o'clock|same[\s-]day|(?:next|this|last)\s+(?:week|month|year)|end\s+of\s+(?:the\s+)?(?:day|week|month|year|business)|(?:by|before|until)\s+today|eod|eob|cob|eom|eoy|asap|month[\s-]end|year[\s-]end|week[\s-]end|quarter[\s-]end|close\s+of\s+business|within\s+the\s+hour|right\s+away|immediately|instantly)\b/gi;
// Festivals and holidays are dates ("before Diwali").
const HOLIDAYS = /\b(?:diwali|deepavali|holi|eid|ramzan|ramadan|christmas|xmas|easter|new\s+year|pongal|onam|dussehra|dasara|navratri|ganesh\s+chaturthi|raksha\s+bandhan|rakhi|lohri|baisakhi|independence\s+day|republic\s+day|black\s+friday|boxing\s+day|thanksgiving)\b/gi;
// Roman numerals and slang amounts ("a fee of xv", "a grand back", "500 bucks").
const ROMAN = /\b(?:ii|iii|iv|vi|vii|viii|ix|xi|xii|xiii|xiv|xv|xvi|xvii|xviii|xix|xx|xxx|xl|lx|xc|cd|dc|cm|mm)\b/gi;
const SLANG_AMOUNTS = /\b(?:a\s+grand|grand\s+back|grands|bucks?|quid|k\s+back|paisa|paise|rupaiy?e|rupaye|rupiya|sau|hazaar|hazar|paanch|das|bees|pachaas)\b/gi;
// Outcomes and fee claims stated in the model's own words. The record's status and the server's figures say these.
export const OUTCOME_CLAIMS =
  /\b(?:(?:has|have|had|was|were|been|is|are|got|already)\s+(?:already\s+|now\s+|just\s+|been\s+)*(?:refunded|credited|reimbursed|paid\s+back|processed|issued|returned\s+to)|(?:money|refund|amount|payment)\s+(?:is|are|has\s+been)\s+(?:on\s+(?:its|the)\s+way|sent|already\s+(?:done|complete|through))|on\s+(?:its|the)\s+way\s+(?:back|to)|no\s+(?:restocking\s+)?(?:fee|fees|deduction|deductions|charge|charges)|nothing\s+(?:is\s+|will\s+be\s+)?(?:kept|deducted|withheld|charged)|(?:no|without)\s+(?:an?\s+)?inspection|everything\s+(?:she|he|they|you)\s+paid|all\s+(?:of\s+)?(?:her|his|their|your)\s+money)\b/gi;
const VAGUE_PERIOD = /\b(?:a|an|few|couple\s+of|several|some)\s+(?:more\s+)?(?:days?|weeks?|months?|hours?|minutes?|years?)\b/gi;
// Things a customer could have ordered. In the model's own words these are a guess ("for your sofa"): use the item slot.
export const ITEM_WORDS =
  /\b(?:desks?|sofas?|couch(?:es)?|settees?|recliners?|ottomans?|stools?|benches|bench|futons?|chairs?|armchairs?|tables?|bookshel(?:f|ves)|shel(?:f|ves)|bookcases?|beds?|bunks?|cots?|mattress(?:es)?|pillows?|wardrobes?|almirahs?|cabinets?|cupboards?|dressers?|drawers?|sideboards?|consoles?|rugs?|carpets?|curtains?|blinds?|mirrors?|lamps?|heaters?|coolers?|fridges?|refrigerators?|ovens?|microwaves?|kettles?|mixers?|blenders?|headphones?|headsets?|earphones?|earbuds?|speakers?|soundbars?|phones?|smartphones?|laptops?|tablets?|ipads?|tvs?|televisions?|projectors?|cameras?|watch(?:es)?|smartwatch(?:es)?|monitors?|keyboards?|mice|mouse|printers?|routers?|consoles?|chargers?|cables?|bags?|backpacks?|shoes?|jackets?)\b/gi;
// Lower-case or one-word names give themselves away by where they sit ("rahul from our team", "hi priya").
const NOT_NAMES = new Set("we you they someone somebody anyone everyone our the a an this that it he she team staff support courier customer customers there all again everybody nobody i me us them".split(" "));
const NAME_CONTEXTS = [
  /\b(?:hi|hello|dear|hey)\s+([\p{L}][\p{L}\p{M}'’-]*)/giu,
  /([\p{L}][\p{L}\p{M}'’-]*)\s+(?:from|at)\s+(?:our|the|acme)\b/giu,
  /([\p{L}][\p{L}\p{M}'’-]*)\s+will\s+(?:collect|call|contact|pick|visit|reach|email|arrange|be\s+in\s+touch|come)\b/giu,
  /\b(?:ask|contact|call|tell|speak\s+to|talk\s+to|cc|copy)\s+([\p{L}][\p{L}\p{M}'’-]*)/giu,
  /\b(?:passed|handed|forwarded|sent|escalated|assigned|given|routed)\s+(?:it\s+|this\s+|the\s+\p{L}+\s+)?(?:on\s+|over\s+)?to\s+([\p{L}][\p{L}\p{M}'’-]*)/giu,
  /\b(?:with|to|from|by)\s+([\p{L}][\p{L}\p{M}-]*)['’]s\s+(?:team|desk|group|department|manager|office)\b/giu,
];
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Find raw values in the model's own words (slots already replaced by holes).
 * opts.clauseNumbers: policy clause numbers that exist in the docs (so "§2" is fine, "§9" isn't).
 * opts.staffText: what the staff member typed (answers only); names, emails, items and order ids they typed may be repeated.
 * opts.known: facts whose raw value must not be retyped (names, items, emails, order ids): use the slot instead.
 * Unicode-aware: digits in any script (५००, ٣), letters in non-Latin scripts (राहुल), number words, ordinals, time words.
 */
export function rawValueProblems(words, { clauseNumbers = new Set(), staffText = "", known = [] } = {}) {
  const problems = [];
  const staff = String(staffText).toLowerCase();
  const staffSaid = (m) => staff.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}])${escRe(m.toLowerCase())}(?![\\p{L}\\p{N}])`, "u").test(staff);
  let t = String(words ?? "").normalize("NFKC");
  const take = (re, label, allow = () => false) => {
    t = t.replace(re, (m, ...rest) => {
      if (allow(m, rest)) return " ";
      problems.push({ label, raw: m.trim() });
      return " ";
    });
  };
  // Email addresses: only ones the staff member typed (answers). Drafts get none: the recipient comes from the record.
  // "The staff member typed it" means the exact token: "A-104" is not "A-1042", "riya@…" is not "priya@…".
  const staffToken = (m) => staff.length > 0 && new RegExp(`(?<![\\p{L}\\p{N}@._+-])${escRe(m.toLowerCase())}(?![\\p{L}\\p{N}@-]|\\.[\\p{L}\\p{N}])`, "u").test(staff);
  take(/[^\s@()<>,;:"']+@[^\s@()<>,;:"']+\.[\p{L}]{2,}/gu, "email address", (m) => staffToken(m));
  // Known record values retyped instead of slotted.
  for (const f of known) {
    const v = String(f.value ?? "").trim();
    if (v.length < 2 || staffToken(v)) continue;
    const kind = { item: "item name", id: "order number", name: "name", email: "email address" }[f.type] ?? f.type;
    take(new RegExp(`(?<![\\p{L}\\p{N}-])${escRe(v)}(?![\\p{L}\\p{N}-])`, "giu"), `${kind} (use {{${f.id}}})`);
  }
  // Order ids the staff member typed may be repeated in answers.
  take(/\b[A-Za-z]{1,4}-\p{N}+/gu, "order number", (m) => staffToken(m));
  // Claims about what happened or what's owed: these come from the record (status, figures), never from prose.
  take(OUTCOME_CLAIMS, "a claim about a refund or fee (show the record's status or a figure instead)");
  take(/§\s?([0-9]+)(?!\p{N})/gu, "policy clause", (m, [n]) => clauseNumbers.has(Number(n)));
  t = t.replace(/^(\s*)[0-9]{1,2}[.)](?=\s)/gm, "$1"); // list numbering (ASCII only)
  take(/(?:₹|\$|€|£|\bRs\.?|\bINR)\s?\p{N}[\p{N},]*(?:\.\p{N}+)?/giu, "amount");
  take(/\p{N}[\p{N},]*(?:\.\p{N}+)?\s?(?:%|٪)/gu, "percentage");
  take(/\p{N}+\s?(?:st|nd|rd|th)\b/giu, "date");
  take(/\p{N}+(?:\.\p{N}+)?\s?(?:h|hrs?|hours?|d|days?|wks?|weeks?|months?|mins?|minutes?|yrs?|years?)\b/giu, "time period");
  take(/[\p{L}]{0,4}-?\p{N}[\p{L}\p{N},./:-]*/gu, "number or ID");
  take(/\p{N}+/gu, "number");
  take(/[₹$€£]|\b(?:rs|inr|rupees?|lakhs?|crores?|dollars?|paise|euros?|pounds?)\b/gi, "amount");
  take(/\bper\s?cent\b|\bpercent\b|%|٪/giu, "percentage");
  // Words in a non-Latin script (a name, a currency word): only if the staff member typed them.
  take(/[\p{L}\p{M}]*[^\P{L}\p{Script=Latin}][\p{L}\p{M}]*/gu, "words in another script", (m) => staffSaid(m));
  take(SPELLED, "number in words");
  take(ORDINALS, "date or position in words");
  take(MONTHS, "date");
  take(WEEKDAYS, "date");
  take(RELATIVE, "date or time");
  take(HOLIDAYS, "date (a holiday)");
  take(ROMAN, "number (roman numeral)");
  take(SLANG_AMOUNTS, "amount in words");
  take(VAGUE_PERIOD, "time period");
  take(ITEM_WORDS, "item name (use the item slot)", (m) => staffSaid(m));
  for (const re of NAME_CONTEXTS) {
    t = t.replace(re, (m, w) => {
      if (NOT_NAMES.has(w.toLowerCase()) || VOCAB.has(w) || VOCAB.has(w[0].toUpperCase() + w.slice(1)) || staffSaid(w)) return m;
      problems.push({ label: "name", raw: w });
      return m.replace(w, " ");
    });
  }
  // Capitalised words that aren't ordinary words look like names of people, places or companies.
  take(/\b[A-Z][a-zA-Z]+(?:'[a-z]+)?/g, "name", (m) => {
    const base = m.replace(/'[a-z]+$/, "");
    return VOCAB.has(m) || VOCAB.has(base) || new RegExp(`\\b${escRe(base)}\\b`).test(staffText); // exactly as the staff member wrote it
  });
  const seen = new Set();
  return problems.filter((p) => !seen.has(p.label + p.raw) && seen.add(p.label + p.raw));
}

// ---------------------------------------------------------------------------
// One record per text (E3, and the same rule for answers)
// ---------------------------------------------------------------------------

/** "order.A-1042.total" -> { kind: "order", id: "A-1042" }. Policy and clause facts are shared (null). */
export function recordOf(factId) {
  const m = String(factId).match(/^(order|customer)\.([^.]+)\./);
  return m ? { kind: m[1], id: m[2] } : null;
}

/**
 * A text about one record may only use that record's facts (plus its customer's, plus shared policy facts).
 * Values from more than one order are only allowed in the per-order list the server builds (orderList).
 * ownerOf(orderId) -> customerId, so a customer's facts can't be paired with another customer's order.
 */
export function scopeProblems(usedIds, { ownerOf = () => undefined } = {}) {
  const orders = new Set();
  const customers = new Set();
  for (const id of usedIds) {
    const r = recordOf(id);
    if (r) (r.kind === "order" ? orders : customers).add(r.id);
  }
  const problems = [];
  if (orders.size > 1) problems.push({ label: "values from more than one order (list the orders in orderList; the server builds that list)", raw: [...orders].join(" + ") });
  if (customers.size > 1) problems.push({ label: "values from more than one customer", raw: [...customers].join(" + ") });
  for (const o of orders) for (const c of customers) if (ownerOf(o) && ownerOf(o) !== c) problems.push({ label: "a customer's values with another customer's order", raw: `${c} + ${o}` });
  return problems;
}

/**
 * Fact types people rely on as values. In answers they're shown as figures with the server's own label
 * (so a value can't be given the wrong purpose, like the order total called "the refund"), never in prose.
 */
export const VALUE_TYPES = new Set(["money", "date", "days", "working_days", "percent", "count"]);
export function valueSlotProblems(usedIds, facts) {
  return usedIds
    .filter((id) => VALUE_TYPES.has(facts.get(id)?.type))
    .map((id) => ({ label: "an amount, date, period, percentage or count in the text (list its fact id in figures instead)", raw: `{{${id}}}` }));
}

/** For the model: exactly what to fix (its own words, so raw values are fine here). */
export const problemsForModel = (problems) => problems.map((p) => `"${p.raw}" (${p.label})`).join(", ");

/** For people: what kind of values were taken out, never the raw values themselves. */
export function describeProblems(problems) {
  const labels = [...new Set(problems.map((p) => p.label.replace(/ \(use .*\)$/, "").replace(/^a value from order .*/, "a value from another order")))];
  return `${problems.length} ${problems.length === 1 ? "value" : "values"} (${labels.join(", ")})`;
}
