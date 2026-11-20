// H2.1 Messages that leave the product: server templates, not prose (E1–E3).
//
// The model never writes an email's subject or body. It picks one of these templates and an order, and may
// add a short greeting and closing. The server:
//   E1  writes every sentence that states a fact from the template, filled from records;
//   E2  allows a template only when its precondition holds ("refund confirmed" only once that order's
//       refund has actually run);
//   E3  fills a template only from the facts of the record it's about (this customer, this order, and
//       shared policy values). Template slots are relative ({{order.item}}), so they can't point elsewhere.
// Greeting and closing are picked from fixed server lines (GREETINGS, CLOSINGS). Anything else sends the
// draft back to the model once. Every template sentence needs a record behind it (its check), re-checked at
// approval and when it runs.
// If no template fits, the AI drafts nothing and the staff member writes the email.
// Staff can still edit the draft in the approval card; their edits are trusted.

/**
 * check(record) -> "ready" | "held" | reason it can't be used.
 * record: { order, refund (saved refund state), refundPending (a refund request is open),
 *           inspection (a pickup inspection recorded as passed, kept even if that refund was cancelled), elig (eligibility) }
 * "held": the precondition will hold once a pending action runs; the draft waits, unfilled, until then.
 */
export const EMAIL_TEMPLATES = {
  refund_confirmed: {
    label: "Refund confirmation",
    order: true,
    confirmsRefund: true,
    check: ({ refund, refundPending }) =>
      refund?.status === "done" ? "ready"
        : refundPending ? "held"
        : refund?.status === "unknown" ? "A refund for this order may or may not have gone through (check the back office), so a refund confirmation can't be drafted."
        : "No refund for this order has been done or is waiting for approval, so a refund confirmation can't be used.",
    subject: "Your refund for order {{order.id}}",
    lines: [
      "We've refunded {{order.refunded_amount}} for your {{order.item|lower}} (order {{order.id}}) to your original payment method.",
      { when: ({ refund }) => refund?.fee > 0, text: "That's the {{order.total}} you paid, less the {{order.restocking_fee}} restocking fee for opened electronics (refund policy §5)." },
      "It should reach you by {{order.refund_due_by}}.",
    ],
  },
  refund_pending_inspection: {
    label: "Return received, pickup inspection next",
    order: true,
    // Every sentence needs a record behind it: "Thanks for asking to return" needs a return request on record,
    // and "needs a pickup inspection" is only true while no refund is done or waiting for approval (an approver
    // ticks the inspection as passed when approving, so a waiting refund means it may already be done).
    check: ({ order, refund, refundPending, inspection, elig }) =>
      refund ? "A refund for this order is already done or under way, so this template no longer fits."
        : inspection ? "The pickup inspection for this order is already recorded as passed, so this template no longer fits."
        : refundPending ? "A refund for this order is already waiting for approval, so the pickup inspection may already be done and this template no longer fits."
        : !order?.returnRequestedOn ? "There's no return request on record for this order, so this template doesn't fit."
        : !elig?.eligible ? "This order can't be refunded now, so this template doesn't fit."
        : !elig.needsInspection ? "This order doesn't need a pickup inspection, so this template doesn't fit."
        : "ready",
    subject: "Your return request for order {{order.id}}",
    lines: [
      "Thanks for asking to return your {{order.item|lower}} (order {{order.id}}).",
      // No "we'll contact you to arrange the pickup": nothing here books a pickup, so it would be a promise
      // with no record behind it.
      "Under our refund policy, furniture over {{policy.inspection_threshold}} needs a pickup inspection before a refund can be approved (refund policy §2).",
    ],
  },
  order_status: {
    label: "Order status update",
    order: true,
    check: () => "ready",
    subject: "An update on your order {{order.id}}",
    lines: [
      "Here's the latest on your order {{order.id}} ({{order.item|lower}}): it's {{order.status}}.",
      { when: ({ order }) => Boolean(order?.deliveredOn), text: "It was delivered on {{order.delivered_on}}." },
    ],
  },
  general_reply_no_facts: {
    label: "General reply (you write the message; the AI adds no sentences)",
    order: false,
    check: () => "ready",
    // No sentence here can claim anything ("Your message to Acme Support" and "Thanks for your message" need a
    // message on record), so subject and body are blocking gaps the staff member fills in before it can be sent.
    subject: "[[fill in: subject line]]",
    lines: ["[[fill in: write your message to the customer here]]"],
  },
};
export const TEMPLATE_IDS = Object.keys(EMAIL_TEMPLATES);

const SIGNATURE = "Acme Support";
// H8.1: every customer email says how it was made. It's true for every email here: the assistant drafted it
// (or chose a blank for staff to write) and a staff member approved it before it was sent.
export const AI_LINE = "This email was prepared with an AI assistant and approved by our support team.";
/** The AI line is always the email's last line, even if a staff edit removed or moved it. */
export const withAiLine = (body) => `${String(body).split(AI_LINE).join("").replace(/\s+$/, "")}\n\n${AI_LINE}`;
const DEFAULT_GREETING = "Hi {{customer.first_name}},";
const DEFAULT_CLOSING = "Thanks,";
const MAX = { greeting: 40, closing: 100 };

// E1: the greeting and closing are chosen from these server lists, not written freely. A word list can always
// be gamed ("Hi Hope," passed a lower-cased allow-list), so the model picks one line exactly ("" = default).
export const GREETINGS = ["Hi {{customer.first_name}},", "Hello {{customer.first_name}},", "Dear {{customer.first_name}},", "Hi there,", "Hello there,", "Hello,"];
export const CLOSINGS = [
  "Thanks,",
  "Thank you,",
  "Thanks for your patience,",
  "Thank you for your understanding,",
  "Kind regards,",
  "Best wishes,",
  "If you have any other questions, just reply to this email.",
  "We're here to help if you have any other questions.",
];
const CHOICES = { greeting: GREETINGS, closing: CLOSINGS };
// "{{customer.cust_1.first_name}}" and "{{ customer.first_name }}" count as the same choice.
const canonical = (s, customerId) =>
  String(s ?? "").normalize("NFKC").replace(/\s+/g, " ").trim()
    .replace(/\{\{\s*customer\.(?:[A-Za-z0-9_]+\.)?first_name\s*\}\}/g, (m) => (customerId && !m.includes(`customer.${customerId}.`) && /customer\.[^.}]+\.first_name/.test(m) ? m : "{{customer.first_name}}"));

// Every word a greeting or closing may use. Nothing here states a value, an item, an outcome or a promise.
const ALLOWED_WORDS = new Set(
  (
    "hi hello dear hey there " +
    "thanks thank you for your patience understanding kind regards best wishes warm many with sincerely cheers all the " +
    "take care have a an good great nice lovely day week we are we're here to help happy glad if any other questions " +
    "just reply this email please let us know hope helps that again and appreciate it our team acme support from at " +
    "everyone contacting getting in touch being valued customer reach out me i i'm am do don't hesitate always"
  ).split(" "),
);
// For clearer feedback to the model: outcome and promise words that a template must state instead.
const PROMISE = /\b(?:refund\w*|credit\w*|money|paid|pay\w*|cash|voucher\w*|discount\w*|compensat\w*|goodwill|reimburs\w*|back|soon|today|tomorrow|will|shall|guarantee\w*|promis\w*|arriv\w*|deliver\w*|sent|send|ship\w*|approved|processed|issued|way|free|off|waive\w*|fee\w*)\b/i;

/**
 * Check a model-written greeting or closing. Returns problems (empty = fine).
 * The only slot allowed is the customer's own name, in the greeting.
 */
export function shortPartProblems(text, kind, customerId) {
  const choice = canonical(text, customerId);
  if (choice === "" || CHOICES[kind].includes(choice)) return [];
  const problems = shortPartWordProblems(text, kind, customerId);
  // Anything that isn't exactly one of the server's lines is refused, even if every word looks harmless.
  if (problems.length === 0) problems.push({ label: `a ${kind} that isn't one of the server's choices (${CHOICES[kind].map((c) => JSON.stringify(c)).join(", ")})`, raw: choice.slice(0, 40) });
  return problems;
}

/** Why a free-written greeting or closing isn't allowed, for clearer feedback to the model. */
function shortPartWordProblems(text, kind, customerId) {
  const s = String(text ?? "").normalize("NFKC");
  const problems = [];
  if (s.length > MAX[kind]) problems.push({ label: `${kind} longer than ${MAX[kind]} characters`, raw: `${s.slice(0, 30)}…` });
  if (/[\r\n]/.test(s)) problems.push({ label: `${kind} on more than one line`, raw: s.split(/\r?\n/)[0] });
  const rest = s.replace(/\{\{\s*([^}]*?)\s*\}\}/g, (m, id) => {
    const nameSlot = /^customer\.(?:first_name|name)$/.test(id) || id === `customer.${customerId}.first_name` || id === `customer.${customerId}.name`;
    if (!(kind === "greeting" && nameSlot)) problems.push({ label: `a value slot in the ${kind} (only the customer's name, in the greeting)`, raw: m });
    return " ";
  });
  for (const token of rest.split(/[\s,.!;:]+/).filter(Boolean)) {
    const w = token.toLowerCase().replace(/’/g, "'");
    if (ALLOWED_WORDS.has(w)) continue;
    const label =
      /\p{N}/u.test(token) ? "number"
        : /[₹$€£%٪]/.test(token) ? "amount or percentage"
        : /@/.test(token) ? "email address"
        : /[^\P{L}\p{Script=Latin}]/u.test(token) ? "words in another script"
        : PROMISE.test(w) ? "an outcome or promise (the template states facts)"
        : /^\p{Lu}/u.test(token) ? "name"
        : `a word that isn't allowed in a ${kind}`;
    problems.push({ label, raw: token });
  }
  return problems;
}

/** Turn a template's relative slots into this record's slots: {{order.item}} -> {{order.A-1042.item}}. */
function bindSlots(text, { customerId, orderId }) {
  return String(text).replace(/\{\{\s*(order|customer)\.([a-z_]+)(\s*\|\s*lower)?\s*\}\}/g, (m, kind, field, lower) => {
    const id = kind === "order" ? orderId : customerId;
    return id ? `{{${kind}.${id}.${field}${lower ? "|lower" : ""}}}` : m;
  });
}

/**
 * The text of a templated email, still with slots (filled by the caller from this record's facts only).
 * record is what the template's `when` lines look at.
 */
export function templateText(templateId, { customerId, orderId, greeting, closing }, record) {
  const tpl = EMAIL_TEMPLATES[templateId];
  const lines = tpl.lines.filter((l) => typeof l === "string" || l.when(record)).map((l) => (typeof l === "string" ? l : l.text));
  // Use the server's own line, never the model's raw text: "{{customer.first＿name}}" (a full-width underscore)
  // matches a choice once normalised, but the raw text would not fill.
  const pick = (s, kind, fallback) => {
    const choice = canonical(s, customerId);
    return CHOICES[kind].includes(choice) ? choice : fallback;
  };
  const g = pick(greeting, "greeting", DEFAULT_GREETING);
  const c = pick(closing, "closing", DEFAULT_CLOSING);
  const ids = { customerId, orderId };
  return {
    // The sentences that state something (subject and template lines, not greeting, closing or signature).
    // If staff keep any of these in an edit, they must still be true when it's approved and sent.
    claims: bindSlots(`${tpl.subject}\n${lines.join(" ")}`, ids),
    subject: bindSlots(tpl.subject, ids),
    body: bindSlots(withAiLine(`${g}\n\n${lines.join(" ")}\n\n${c}\n${SIGNATURE}`), ids),
  };
}

/** What a held draft shows until its precondition holds. The [[…]] marker also blocks sending. */
export const heldBody = (orderId) =>
  `[[This email is written from the refund record once the refund for order ${orderId} is done. There's nothing to check yet.]]`;
