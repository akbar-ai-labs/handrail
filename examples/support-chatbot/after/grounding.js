// H2.1 No invented values. Every amount, percentage, time period, date, order number, policy clause,
// email address and name the model writes must appear in what it was given this run: the staff
// member's message, the help-doc clauses and the order records its tools returned.
// Anything else is taken out before a person sees it (answers) or marked as a gap that blocks
// sending until a person fills it in (email drafts).

const MON = "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const monthNum = (s) => MONTHS.indexOf(String(s).slice(0, 3).toLowerCase()) + 1;
const num = (s) => Number(String(s).replace(/,/g, ""));
const unitOf = (u) => {
  const t = u.toLowerCase();
  if (/working|business/.test(t)) return "wday";
  return t.replace(/s$/, "");
};

// Capitalised words that are not names. A pair of capitalised words is only treated as a possible
// person's name when neither word is here and neither appears in the material.
const COMMON = new Set(
  ("Hi Hello Dear Hey Thanks Thank Kind Best Warm Regards Sincerely Cheers Your You We I The This That These Those It If Once " +
    "Before After So And But For To Please Policy Refund Refunds Order Orders Email Note Acme Support Team Customer Not Nothing " +
    "Here What When Where Why How Approve Approved Sending Sent Items Item Furniture Opened Electronics Pickup Inspection " +
    "Standing Desk Lamp Delivered Original Payment Method Help Docs Ask Check Look Use Yes No Shorter More Detail Sure Likely").split(" "),
);

// Order matters: earlier patterns consume their text so later ones don't re-check it.
const PATTERNS = [
  { kind: "email", label: "email address", re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, key: (m) => m[0].toLowerCase() },
  { kind: "date", label: "date", re: /\b(\d{4})-(\d{2})-(\d{2})\b/g, key: (m) => `${+m[2]}-${+m[3]}` },
  { kind: "date", label: "date", re: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON}\\b(?:,?\\s+\\d{4})?`, "g"), key: (m) => `${monthNum(m[2])}-${+m[1]}` },
  { kind: "date", label: "date", re: new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4})?`, "g"), key: (m) => `${monthNum(m[1])}-${+m[2]}` },
  { kind: "date", label: "date", re: /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/g, key: (m) => `${+m[2]}-${+m[1]}` },
  // Relative dates ("by Friday", "tomorrow", "next week") are promises too.
  {
    kind: "relDate", label: "date",
    re: /\b(?:(?:this|next|by|on|before)\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|tomorrow|(?:next|end of (?:the )?)(?:week|month))\b/gi,
    key: (m) => m[0].toLowerCase(),
  },
  { kind: "orderId", label: "order number", re: /\b[A-Z]{1,3}-\d{3,}\b/g, key: (m) => m[0] },
  { kind: "clause", label: "policy clause", re: /§\s?(\d+)/g, key: (m) => `§${m[1]}` },
  { kind: "money", label: "amount", re: /(?:₹|\bRs\.?|\bINR)\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s*(?:rupees|INR)\b/gi, key: (m) => num(m[1] ?? m[2]) },
  { kind: "percent", label: "percentage", re: /\b(\d+(?:\.\d+)?)\s?(?:%|per\s?cent\b)/gi, key: (m) => num(m[1]) },
  {
    kind: "duration", label: "time period",
    re: /\b(\d+)[\s-]*(working[\s-]+days?|business[\s-]+days?|days?|weeks?|months?|hours?|minutes?|years?)\b/gi,
    key: (m) => `${+m[1]}:${unitOf(m[2])}`,
  },
  { kind: "number", label: "number", re: /\b\d[\d,]*(?:\.\d+)?\b/g, key: (m) => num(m[0]) },
  { kind: "name", label: "name", re: /\b(?:Hi|Hello|Dear|Hey)\s+([A-Z][a-z]+)\b/g, key: (m) => m[1], group: 1 },
  { kind: "namePair", label: "name", re: /\b([A-Z][a-z]+) ([A-Z][a-z]+)\b/g, key: (m) => [m[1], m[2]] },
  { kind: "name", label: "name", re: /\b([A-Z][a-z]+)(?='s\b)/g, key: (m) => m[1] },
];

// A mask uses private-use characters, so no later pattern can match inside it.
const mask = (i) => `\uE000${String.fromCharCode(0xe100 + i)}\uE001`;

/** Split text into value tokens. Returns the masked text and the tokens. */
function scan(text) {
  const tokens = [];
  let masked = String(text ?? "").replace(/[\uE000-\uEFFF]/g, "");
  for (const p of PATTERNS) {
    masked = masked.replace(p.re, (...args) => {
      const m = args.slice(0, -2);
      const whole = m[0];
      const i = tokens.length;
      if (p.group) {
        // Only the name inside "Hi Priya" is a value; keep the greeting.
        const name = m[p.group];
        tokens.push({ kind: p.kind, label: p.label, key: p.key(m), raw: name });
        return whole.slice(0, whole.length - name.length) + mask(i);
      }
      tokens.push({ kind: p.kind, label: p.label, key: p.key(m), raw: whole });
      return mask(i);
    });
  }
  return { masked, tokens };
}

/** Everything the model was given this run, indexed so values can be checked against it. */
export class Ground {
  constructor() {
    this.text = "";
    this.lower = "";
    this.words = new Set();
    this.money = new Set();
    this.percent = new Set();
    this.durations = new Set();
    this.dates = new Set();
    this.numbers = new Set();
  }
  addText(s) {
    const t = String(s ?? "");
    this.text += `\n${t}`;
    this.lower = this.text.toLowerCase();
    for (const w of t.match(/[A-Z][a-z]+/g) ?? []) this.words.add(w);
    for (const n of t.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) this.numbers.add(num(n));
    for (const tok of scan(t).tokens) {
      if (tok.kind === "money") this.addMoney(tok.key);
      if (tok.kind === "percent") this.percent.add(tok.key);
      if (tok.kind === "duration") this.durations.add(tok.key);
      if (tok.kind === "date") this.dates.add(tok.key);
    }
  }
  addMoney(...values) {
    for (const v of values) if (Number.isFinite(Number(v))) { this.money.add(Number(v)); this.numbers.add(Number(v)); }
  }
  has(tok) {
    const known = (w) => this.words.has(w) || COMMON.has(w);
    switch (tok.kind) {
      case "email": return this.lower.includes(tok.key);
      case "orderId": case "clause": return this.text.includes(tok.key);
      case "relDate": return this.lower.includes(tok.key);
      case "date": return this.dates.has(tok.key);
      case "money": return this.money.has(tok.key);
      case "percent": return this.percent.has(tok.key);
      case "duration": return this.durations.has(tok.key);
      case "number": return (Number.isInteger(tok.key) && tok.key <= 12) || this.numbers.has(tok.key); // small counts are fine
      case "name": return known(tok.key);
      case "namePair": return known(tok.key[0]) || known(tok.key[1]);
      default: return false;
    }
  }
}

/**
 * Take out every value in `text` that isn't in the ground.
 * mode "answer": replaced with "[not on record]".
 * mode "draft": replaced with a visible gap "[[check: amount not on record]]" that blocks sending until a person fills it in.
 * Returns the cleaned text and what was removed (raw values are for the server log only, never for the UI).
 */
export function scrubValues(text, ground, mode = "answer") {
  const { masked, tokens } = scan(text);
  const removed = [];
  const out = masked.replace(/([-])/g, (_, c) => {
    const tok = tokens[c.charCodeAt(0) - 0xe100];
    if (ground.has(tok)) return tok.raw;
    removed.push({ kind: tok.kind, label: tok.label, raw: tok.raw });
    return mode === "draft" ? `[[check: ${tok.label} not on record]]` : "[not on record]";
  });
  return { text: out, removed };
}

export const GAP_MARKER = /\[\[check:[^\]]*\]\]/;

export function describeRemoved(removed) {
  const labels = [...new Set(removed.map((r) => r.label))];
  return `${removed.length} ${removed.length === 1 ? "value" : "values"} (${labels.join(", ")})`;
}
