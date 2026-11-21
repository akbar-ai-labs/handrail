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

// Shared look for the pages that sources open (help docs and staff records): the console's "Signal & Ledger" tokens.
export const STAFF_PAGE_CSS = `:root{--bg:#F4F2EE;--surface:#FFFFFF;--sunken:#ECE9E3;--line:#DEDAD2;--ink:#1A1916;--ink-2:#57534B;--ink-3:#6F6A61;--rail:#E8A317;--amber:#8A5A00;--amber-tint:#FBF1DA;--font:"Segoe UI Variable","Segoe UI",Inter,-apple-system,system-ui,sans-serif;--mono:"Cascadia Code","JetBrains Mono",ui-monospace,Consolas,monospace}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.6 var(--font);-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
.top{position:sticky;top:0;z-index:2;background:var(--bg);border-bottom:1px solid var(--line)}
.top div.in{max-width:760px;margin:0 auto;padding:12px 24px;display:flex;align-items:center;gap:10px;font-size:13px;color:var(--ink-2)}
.mark{position:relative;width:28px;height:28px;border-radius:7px;background:var(--ink);color:#fff;font-weight:700;font-size:15px;line-height:1;display:grid;place-items:center;padding-bottom:3px;flex:none}
.mark i{position:absolute;left:8px;right:8px;bottom:5px;height:2px;border-radius:2px;background:var(--rail)}
.top b{color:var(--ink);font-size:14px}.top .kind{margin-left:auto;font:12px/18px var(--mono);color:var(--ink-3)}
.wrap{max-width:760px;margin:0 auto;padding:28px 24px 64px}
.eyebrow{font:600 12px/16px var(--font);letter-spacing:.04em;text-transform:uppercase;color:var(--ink-3);margin:0 0 4px}
h1{font-size:22px;line-height:30px;font-weight:600;letter-spacing:-.01em;margin:0 0 16px}
.card{background:var(--surface);border:1px solid var(--line);border-radius:10px;box-shadow:0 1px 2px rgba(0,0,0,.04);overflow:hidden}
ol.clauses{list-style:none;margin:0;padding:0}
ol.clauses li{position:relative;display:grid;grid-template-columns:44px 1fr;gap:8px;padding:14px 18px;border-top:1px solid var(--line);scroll-margin-top:80px;font-size:15px}
ol.clauses li:first-child{border-top:0}
.anchor{font:600 12px/24px var(--mono);color:var(--ink-3);text-decoration:none}.anchor:hover{color:var(--ink)}
ol.clauses li:target{background:var(--amber-tint);color:#5E3E00}
ol.clauses li:target::before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--rail)}
ol.clauses li:target .anchor{color:var(--amber)}
ol.clauses li:target::after{content:"Cited clause";grid-column:2;justify-self:start;font:600 12px/18px var(--font);color:var(--amber);background:var(--surface);border:1px solid #EFD49A;border-radius:999px;padding:0 8px;margin-top:2px}
.note{color:var(--ink-3);font-size:12px;margin-top:12px}
table{border-collapse:collapse;width:100%;font-size:14px}td{padding:10px 18px;border-top:1px solid var(--line);vertical-align:top}tr:first-child td{border-top:0}
td:first-child{color:var(--ink-3);width:160px;white-space:nowrap}td.v{font-family:var(--mono);font-size:13px}
a{color:var(--ink)}a:focus-visible{outline:none;box-shadow:0 0 0 2px var(--surface),0 0 0 4px var(--ink);border-radius:4px}`;
export const staffPageTop = (kind) => `<div class="top"><div class="in"><div class="mark" aria-hidden="true">A<i></i></div><b>Acme Support</b><span>${kind}</span></div></div>`;

export function renderDocHtml(slug) {
  const doc = DOCS.find((d) => d.slug === slug);
  if (!doc) return null;
  const esc = (s) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  const items = doc.clauses
    .map((c) => `<li id="s${c.number}" value="${c.number}"><a class="anchor" href="#s${c.number}">§${c.number}</a><span>${esc(c.text)}</span></li>`)
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(doc.title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${STAFF_PAGE_CSS}</style></head>
<body>${staffPageTop("Help docs")}<main class="wrap"><p class="eyebrow">Acme help docs</p><h1>${esc(doc.title)}</h1><div class="card"><ol class="clauses">${items}</ol></div></main></body></html>`;
}
