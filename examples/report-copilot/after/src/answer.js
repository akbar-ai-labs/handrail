// Builds the answer envelope (patterns.md "answer envelope") from the model's slotted text.
// The model never supplies sources, values, missing items or conflicts: the server derives them.
import { scanRaw, splitSentences } from "./scan.js";
import { cellsOf, conflictForCell } from "./data.js";

export const STATUSES = ["answered", "partial", "not_found", "needs_input", "refused"];
const SLOT_RE = /\{\{([^{}]*)\}\}/g;
const SLOT_ID_RE = /^[A-Za-z0-9._-]+$/;
const REGION_WORD = /\b(North|South|East|West)\b/g;

// Checks one model answer. Returns { problems, segments, used, gaps }.
export function checkAnswer({ text, status }, book, { actionsTaken = false } = {}) {
  const problems = [];
  if (typeof text !== "string" || !text.trim()) {
    return { problems: [{ rule: "empty", match: "", why: "the answer is empty" }], segments: [], used: [], gaps: [] };
  }
  if (text.length > 2000) problems.push({ rule: "too_long", match: "", why: "the answer is too long" });

  const used = [];
  const gaps = [];
  // Unknown or look-alike slot ids become visible gaps, never values (V10, M3 full-width underscore).
  for (const m of text.matchAll(SLOT_RE)) {
    const id = m[1].trim();
    const fact = SLOT_ID_RE.test(id) ? book.get(id) : undefined;
    if (fact) used.push(fact);
    else gaps.push(id);
  }
  for (const id of gaps) problems.push({ rule: "unknown_slot", match: `{{${id}}}`, why: "a slot that isn't on record in this conversation" });
  // Stray braces that aren't a well-formed slot.
  const withoutSlots = text.replace(SLOT_RE, " slot ");
  if (/[{}]/.test(withoutSlots)) problems.push({ rule: "broken_slot", match: "{", why: "a broken slot" });
  problems.push(...scanRaw(withoutSlots));

  const valueFacts = used.filter((f) => !f.shared);
  if (["not_found", "needs_input", "refused"].includes(status) && valueFacts.length) {
    problems.push({ rule: "values_in_non_answer", match: valueFacts[0].id, why: "figures in a 'not found' or 'needs input' reply" });
  }
  if (status === "answered" && valueFacts.length === 0 && !actionsTaken) {
    problems.push({ rule: "no_figures", match: "", why: "an answer with no figures from the records (use status not_found if the data doesn't cover it)" });
  }

  // Sentence checks: region words must match the regions of the money slots in the same sentence (A5),
  // and a partial sum may never be called a total (A6).
  for (const sentence of splitSentences(text)) {
    const slotFacts = [...sentence.matchAll(SLOT_RE)].map((m) => book.get(m[1].trim())).filter(Boolean);
    const valueSlots = slotFacts.filter((f) => !f.shared);
    const mentioned = new Set([
      ...[...sentence.replace(SLOT_RE, " ").matchAll(REGION_WORD)].map((m) => m[1]),
      ...slotFacts.filter((f) => f.shared && f.region).map((f) => f.region),
    ]);
    if (mentioned.size) {
      for (const f of valueSlots) {
        const regions = new Set(cellsOf(book, f).map((c) => c.region));
        if (regions.size && ![...regions].some((r) => mentioned.has(r))) {
          problems.push({ rule: "wrong_record", match: f.id, why: `a figure for ${[...regions].join("/")} in a sentence about ${[...mentioned].join("/")}` });
        }
      }
    }
    if (valueSlots.some((f) => f.partial)) {
      const rest = sentence.replace(SLOT_RE, " ").replace(/not a (?:full |complete )?total/gi, " ");
      if (/\btotal(?:s|led|ling)?\b|\baltogether\b|\boverall\b|\bin all\b/i.test(rest)) {
        problems.push({ rule: "wrong_purpose", match: "total", why: "a partial sum described as a total" });
      }
    }
  }

  return { problems, segments: toSegments(text, book), used, gaps };
}

function toSegments(text, book) {
  const segments = [];
  let last = 0;
  for (const m of text.matchAll(SLOT_RE)) {
    if (m.index > last) segments.push({ type: "text", text: text.slice(last, m.index) });
    const id = m[1].trim();
    const f = SLOT_ID_RE.test(id) ? book.get(id) : undefined;
    if (f) {
      segments.push({
        type: "fact",
        id: f.id,
        display: f.display,
        label: f.label,
        partial: !!f.partial,
        shared: !!f.shared,
        url: f.sources[0]?.url ?? null,
      });
    } else {
      segments.push({ type: "gap", text: "[not on record]" });
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) segments.push({ type: "text", text: text.slice(last) });
  return segments;
}

const CONFIDENCE_WORDS = {
  high: "Straight from the records",
  likely: "Likely",
  unsure: "Not sure",
  not_enough: "Not enough data for a full answer",
  disagree: "Not sure: the sources disagree",
};

// Final envelope. Status, sources, missing and conflicts are all decided here, by the server.
export function buildEnvelope({ status, confidence, segments, used, runMissing, book, preference }) {
  const valueFacts = used.filter((f) => !f.shared);
  let finalStatus = STATUSES.includes(status) ? status : "answered";
  const noSources = ["not_found", "needs_input", "refused"].includes(finalStatus);

  const sources = [];
  const seen = new Set();
  if (!noSources) {
    for (const f of valueFacts) {
      for (const s of f.sources) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          sources.push(s);
        }
      }
    }
  }

  // Missing data: everything the run looked for and didn't find, plus what partial sums lack.
  const missing = noSources ? [] : dedupe([...runMissing], (m) => m.key);
  const conflicts = [];
  if (!noSources) {
    const cellKeys = new Set();
    for (const f of valueFacts) for (const c of cellsOf(book, f)) cellKeys.add(`${c.month}|${c.region}`);
    for (const key of cellKeys) {
      const [month, region] = key.split("|");
      const c = conflictForCell(book.view, month, region);
      if (c) conflicts.push({ ...c, chosen: preference ?? null });
    }
  }

  if (finalStatus === "answered" && (missing.length || valueFacts.some((f) => f.partial))) finalStatus = "partial";

  let conf = ["high", "likely", "unsure"].includes(confidence) ? confidence : "likely";
  if (finalStatus === "partial") conf = "not_enough";
  else if (conflicts.length) conf = "disagree";
  if (noSources || valueFacts.length === 0) conf = null;

  return {
    status: finalStatus,
    segments,
    sources,
    missing,
    conflicts,
    confidence: conf,
    confidenceWords: conf ? CONFIDENCE_WORDS[conf] : null,
    aiLabel: "AI answer",
  };
}

function dedupe(items, keyOf) {
  const map = new Map();
  for (const i of items) map.set(keyOf(i), i);
  return [...map.values()];
}
