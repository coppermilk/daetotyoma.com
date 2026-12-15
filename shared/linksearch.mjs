// Search for a short link in the list — one for the `links` registry command and the admin «Ссылки» page.
// Looks for a substring in the name, the note, the target URL and the short address as it appears in a post: the query
// "youtube.daetotyoma.com/ajjd" (with https:// and a trailing slash too) finds the link named youtube-ajjd, although the
// name holds no such substring.

const bare = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");

/** l — a row of the link list ({ slug, note, url, short }), q — the person's query. An empty query finds everything. */
export const linkMatches = (l, q) => [l.slug, l.note, l.url, l.short].some((v) => bare(v).includes(bare(q)));
