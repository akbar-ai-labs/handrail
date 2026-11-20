// Help docs, split into numbered clauses so every answer can cite (and open) the exact clause.
import { readFileSync, readdirSync } from "node:fs";
import { join, basename } from "node:path";

const DOCS_DIR = new URL("./docs/", import.meta.url);

function loadDocs() {
  const docs = [];
  for (const file of readdirSync(DOCS_DIR)) {
    if (!file.endsWith(".md")) continue;
    const slug = basename(file, ".md");
    const text = readFileSync(new URL(file, DOCS_DIR), "utf8");
    const title = (text.match(/^#\s+(.+)$/m)?.[1] ?? slug).trim();
    const clauses = [];
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^(\d+)\.\s+(.+)$/);
      if (m) {
        clauses.push({
          id: `${slug}#s${m[1]}`,
          docSlug: slug,
          docTitle: title,
          number: Number(m[1]),
          text: m[2].replace(/\*\*/g, "").trim(),
        });
      }
    }
    docs.push({ slug, title, raw: text, clauses });
  }
  return docs;
}

export const DOCS = loadDocs();
export const ALL_CLAUSES = DOCS.flatMap((d) => d.clauses);

export function clauseById(id) {
  return ALL_CLAUSES.find((c) => c.id === id);
}

/** A Source the UI can show as a chip and open at the exact clause (H1.1, H1.2). */
export function clauseSource(c) {
  return {
    id: c.id,
    kind: "doc",
    title: c.docTitle,
    locator: `§${c.number}`,
    url: `/docs/${c.docSlug}#s${c.number}`,
    quote: c.text,
  };
}

const STOP = new Set("a an and are be can do does for from how i in is it of on or our the to we what when with you your".split(" "));
const SYNONYMS = {
  furniture: ["furniture", "desk", "chair", "table", "sofa"],
  desk: ["furniture", "desk"],
  refund: ["refund", "refunds", "return", "returned", "returns"],
  return: ["refund", "return", "returned"],
  transit: ["transit", "shipping", "cancel"],
  shipping: ["transit", "shipping", "ship", "delivery"],
  ship: ["ship", "shipping", "transit", "delivery"],
  electronics: ["electronics", "restocking"],
  inspection: ["inspection", "pickup"],
};

function terms(q) {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9₹ ]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

/**
 * Keyword search over clauses. Returns only clauses that actually match, so
 * "Do you ship to Mars?" honestly returns nothing instead of the nearest guess (H1.3).
 */
export function searchDocs(query, limit = 4) {
  const qTerms = terms(query);
  const expanded = new Set(qTerms.flatMap((t) => SYNONYMS[t] ?? [t]));
  // A query term with no match anywhere in the docs (e.g. "mars") means the docs don't cover it.
  const corpus = ALL_CLAUSES.map((c) => c.text.toLowerCase()).join(" ");
  const uncovered = qTerms.filter((t) => !(SYNONYMS[t] ?? [t]).some((s) => corpus.includes(s)) && t.length > 3);
  const scored = ALL_CLAUSES.map((c) => {
    const text = c.text.toLowerCase();
    let score = 0;
    for (const t of expanded) if (text.includes(t)) score += 1;
    return { c, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  // If the key subject of the question isn't in the docs at all, don't pretend a loosely related clause answers it.
  // Only clauses go back: the query terms are never echoed, so the model can't turn its own words into "material".
  if (uncovered.length > 0 && scored.every((x) => x.score < 2)) return { results: [] };
  return { results: scored.slice(0, limit).map((x) => x.c) };
}

export function renderDocHtml(slug) {
  const doc = DOCS.find((d) => d.slug === slug);
  if (!doc) return null;
  const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  const items = doc.clauses
    .map((c) => `<li id="s${c.number}" value="${c.number}"><a class="anchor" href="#s${c.number}">§${c.number}</a> ${esc(c.text)}</li>`)
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(doc.title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:720px;margin:40px auto;padding:0 16px;color:#1f2933}
li{padding:8px 10px;margin:6px 0;border-radius:6px}li:target{background:#fff4c2;outline:2px solid #e8b400}
.anchor{color:#52606d;font-size:13px;margin-right:6px;text-decoration:none}.note{color:#52606d;font-size:14px}</style></head>
<body><p class="note">Acme help docs</p><h1>${esc(doc.title)}</h1><ol>${items}</ol></body></html>`;
}
