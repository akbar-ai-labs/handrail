export const fmtTime = (iso) => (iso ? `${iso.slice(11, 16)} UTC` : "[not on record]");

export const minutesBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);

// Sentences count as "the same" when they differ only in spacing, punctuation or capitals.
export const norm = (s) =>
  String(s)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();

export const splitSentences = (text) =>
  String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

// Exact tokens the person typed. "nisha.old" stays "nisha.old"; a trailing full stop is dropped.
export function userTokens(text) {
  return new Set(
    String(text || "")
      .split(/\s+/)
      .map((t) => t.replace(/^[("'`[]+/, "").replace(/[)"'`,;:!?\]]+$/, "").replace(/\.$/, ""))
      .filter(Boolean),
  );
}

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
