// Placement tags from the address: utm_* or short s/src/from/c/p — where exactly the link or landing page was placed.
// The value is cleaned: letters, digits and "_ . - + :" remain. Junk from a message template (a backtick at the end of ?s=tg-dm`, a space,
// a quote, a bracket) otherwise made two tags out of one ("tg-dm" and "tg-dm`"), and the per-source sum diverged. A space is the separator
// between tags in a string, so it has no place in a value.
const KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "s", "src", "from", "c", "p"];
export const cleanTag = (v) =>
  String(v ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}_.+:-]/gu, "")
    .slice(0, 40);

export function campaignOf(url) {
  const parts = [];
  for (const k of KEYS) {
    const v = cleanTag(url.searchParams.get(k));
    if (v) parts.push(k === "s" ? v : `${k.replace(/^utm_/, "")}=${v}`);
  }
  return parts.join(" ").slice(0, 120) || null;
}
