// Checks for the model's own words in team-only chat answers (H2.5).
// The main protection is slots: values come from server facts. This scan is the backup that
// rejects raw values, names, items and claims the model writes outside a slot.
// It is a word list, so it can't be complete; see README "Known limits".

const NUMBER_WORDS =
  "zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|hundreds|thousand|thousands|million|millions|billion|billions|lakh|lakhs|lac|lacs|crore|crores|dozen|dozens|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|twentieth|thirtieth|once|single|couple|nil|none";

const RULES = [
  { rule: "digit", re: /\p{Nd}/u, why: "a digit" },
  { rule: "currency", re: /[₹$€£¥]|\b(?:rs\.?|inr|rupees?|usd|dollars?|euros?|paise)\b/i, why: "a currency" },
  { rule: "number_word", re: new RegExp(`\\b(?:${NUMBER_WORDS})\\b`, "i"), why: "a number written as a word" },
  { rule: "relative", re: /\b(?:twice|double[ds]?|doubling|triple[ds]?|tripling|thrice|half|halved|halves|quadruple[ds]?|(?:a|three) quarters? of|times (?:as|more|less|bigger|smaller)|fold)\b/i, why: "a relative amount" },
  { rule: "percent", re: /%|\bper ?cent\b|\bpercent(?:age)?\b|\bpct\b|\bbps\b|\bbasis points?\b/i, why: "a percentage" },
  { rule: "roman", re: /\b(?:II|III|IV|VI|VII|VIII|IX|XI|XII)\b/, why: "a roman numeral" },
  { rule: "month_name", re: /\b(?:january|february|march|april|june|july|august|september|october|november|december)\b/i, why: "a month name (use a month slot)" },
  { rule: "month_short", re: /\b(?:Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b\.?/, why: "a month name (use a month slot)" },
  { rule: "month_may", re: /(?<![.!?]\s*|^\s*)\bMay\b/, why: "a month name (use a month slot)" },
  { rule: "weekday", re: /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/i, why: "a day of the week" },
  {
    rule: "time_phrase",
    re: /\b(?:eod|eow|eom|cob|asap|month[- ]end|year[- ]end|quarter[- ]end|week[- ]end|weekend|tomorrow|morrow|tonight|yesterday|today|fortnight|noon|midnight|a\.m\.|p\.m\.|next (?:week|month|quarter|year|business day|working day)|last (?:week|month|quarter|year)|this (?:week|month|quarter|year)|within (?:the|a) (?:week|month|day|quarter)|business days?|working days?|by the end of|end of (?:the )?(?:day|week|month|quarter|year)|in a (?:week|month|few days)|soon|shortly|later this)\b/i,
    why: "a date or time phrase",
  },
  { rule: "contact", re: /@|\b(?:at|\[at\]|\(at\))\s+[a-z0-9-]+\s+(?:dot|\[dot\]|\(dot\))\b|\bdot (?:com|org|net|in|co|io|example)\b|\bwww\b|https?:/i, why: "an email address or link" },
  { rule: "non_latin", re: /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u, why: "non-Latin text" },
  { rule: "accented", re: /[À-ÖØ-öø-ɏ]/u, why: "an accented name or word" },
  {
    rule: "person_ref",
    re: /\b(?:contact|ask|ping|e-?mail|call|message|cc|loop in|reach out to|get in touch with|speak (?:to|with)|talk to|check with|thanks to|according to)\s+(?!the\b|your\b|our\b|a\b|an\b|billing\b|crm\b|finance\b|sales\b|team\b|data\b|records?\b|exports?\b|this\b|that\b|these\b|those\b|it\b|them\b|each\b|all\b|both\b|regions?\b|months?\b|north\b|south\b|east\b|west\b|slot\b|me\b|us\b|you\b|someone\b|anyone\b|is\b|was\b|will\b|goes\b|go\b|below\b|above\b|here\b|draft\b|preview\b|has\b|and\b|or\b|to\b|for\b|of\b|back\b|if\b|when\b|so\b|but\b|before\b|after\b|until\b|now\b|again\b|with\b|in\b|on\b|by\b|as\b|at\b)[a-z]+/i,
    why: "a person",
  },
  { rule: "pronoun_person", re: /\b(?:he|she|him|her|his|hers|himself|herself)\b/i, why: "a person (the data has no people in it)" },
  { rule: "team_person", re: /\b(?:in|from|on) (?:our|the) (?:team|office|logistics|finance team|sales team|accounts team|ops team)\b|\b[a-z]+ (?:in|from) (?:logistics|accounts|marketing|operations|finance|sales ops)\b/i, why: "a person or team" },
  {
    rule: "item",
    re: /\b(?:for your [a-z]+|sofas?|couch(?:es)?|chairs?|tables?|desks?|lamps?|beds?|mattress(?:es)?|hammocks?|rugs?|curtains?|cushions?|pillows?|wardrobes?|shelves|shelf|speakers?|headphones?|skus?|product lines?|products?|items?|categor(?:y|ies)|customers? named)\b/i,
    why: "a product or item (the data has none)",
  },
  {
    rule: "action_claim",
    re: /\b(?:sent|sending|emailed|e-mailed|mailed|shared|forwarded|delivered|scheduled|deleted|removed|trashed|saved|approved|signed off|published|posted|cc'?d)\b/i,
    why: "a claim that an action happened (the app shows actions itself)",
  },
  {
    rule: "data_claim",
    re: /\b(?:verified|audited|confirmed|guaranteed|reconciled|corrected|fixed|resolved|final(?:i[sz]ed)?|official|accurate|complete(?:d)?|will (?:arrive|come|be (?:added|fixed|updated|corrected))|on (?:its|their) way|expected|expects?|forecast\w*|project(?:ed|ion|ions)|predict\w*|waived|received|paid|refunded|passed|approved|cleared|(?:is ?n'?t|is not|not|no longer) (?:needed|required|necessary|an issue|a problem)|late|delayed|lost|outage|glitch|error in|was not recorded|no (?:sales|revenue|orders|deals)|(?:didn'?t|did not|never) (?:sell|make|close|invoice)|nothing (?:was )?(?:sold|invoiced))\b/i,
    why: "a claim the records don't support",
  },
];

const ALLOWED_CAPS = new Set(["I", "AI", "CRM", "North", "South", "East", "West", "Brightleaf"]);

function capsProblems(text) {
  const problems = [];
  const re = /[A-Za-z][A-Za-z'’-]*/g;
  let m;
  while ((m = re.exec(text))) {
    const word = m[0];
    if (!/^[A-Z]/.test(word) || ALLOWED_CAPS.has(word.replace(/['’]s$/, ""))) continue;
    const before = text.slice(0, m.index).replace(/[\s"“'‘(*_-]+$/u, "");
    const atStart = before === "" || /[.!?:;\n•]$/.test(before);
    const allCaps = word.length >= 2 && word === word.toUpperCase();
    if (allCaps || !atStart) problems.push({ rule: "name", match: word, why: "a name or code that isn't on record" });
  }
  return problems;
}

// text: the model's words with every slot already replaced by the word "slot".
export function scanRaw(text) {
  const problems = [];
  for (const { rule, re, why } of RULES) {
    const hit = text.match(re);
    if (hit) problems.push({ rule, match: hit[0], why });
  }
  problems.push(...capsProblems(text));
  return problems;
}

export function normaliseSentence(s) {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}₹]+/gu, " ")
    .trim();
}

export function splitSentences(text) {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
