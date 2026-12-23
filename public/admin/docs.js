// «Team» → «Documents»: full-text search over all documents (src/pages/admin/team/docs/index.astro). The index,
// /admin/docs-index.json, loads on the first search, not with the page. Without the script the document list and sections remain.
// Old anchor links to the former single long page (/admin/team/docs/#deploy-…) are redirected to the document's page.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const input = document.querySelector("[data-docs-find]"),
    out = document.querySelector("[data-docs-results]"),
    list = document.querySelector("[data-docs-list]");
  if (!input || !out || !list) return;
  const keys = [...list.querySelectorAll("[data-doc]")].map((li) => li.dataset.doc).sort((a, b) => b.length - a.length);
  const pageOf = (key) => `/admin/team/docs/${key}/`;

  // old anchor: «#<key>» opened a document, «#<key>-<section>» its section
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash && !new URLSearchParams(location.search).get("q")) {
    const key = keys.find((k) => hash === k || hash.startsWith(`${k}-`));
    if (key && hash !== key) {
      location.replace(`${pageOf(key)}#${encodeURIComponent(hash)}`);
      return;
    }
  }

  let index = null,
    loading = null;
  const load = () =>
    (loading ||= fetch("/admin/docs-index.json", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(phrase("client.answer", { status: r.status })))))
      .then((j) => {
        index = j.docs || [];
        return index;
      }));
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const norm = (s) => String(s).toLowerCase().replace(/ё/g, "е");

  /** A piece of text around the first match, the match in <mark>. */
  function snippet(text, q) {
    const p = el("p", "dc-s"),
      at = norm(text).indexOf(q);
    if (at < 0) {
      p.textContent = text.slice(0, 160) + (text.length > 160 ? "…" : "");
      return p;
    }
    const from = Math.max(0, at - 70),
      to = Math.min(text.length, at + q.length + 110);
    p.append(
      document.createTextNode((from ? "…" : "") + text.slice(from, at)),
      el("mark", "", text.slice(at, at + q.length)),
      document.createTextNode(text.slice(at + q.length, to) + (to < text.length ? "…" : "")),
    );
    return p;
  }

  function show(raw) {
    const q = norm(raw.trim());
    out.replaceChildren();
    if (q.length < 2) {
      out.hidden = true;
      list.hidden = false;
      return;
    }
    list.hidden = true;
    out.hidden = false;
    if (!index) {
      out.append(el("p", "muted", phrase("clientDocs.searching")));
      return;
    }
    const hits = [];
    for (const d of index)
      for (const s of d.sections) {
        const inTitle = norm(s.title).includes(q) || (norm(d.title).includes(q) && !s.id),
          inText = norm(s.text).includes(q);
        if (inTitle || inText) hits.push({ d, s, rank: inTitle ? 0 : 1 });
      }
    hits.sort((a, b) => a.rank - b.rank);
    const head = el(
      "h2",
      "",
      hits.length
        ? phrase(hits.length > 40 ? "clientDocs.foundFirst" : "clientDocs.found", { count: hits.length })
        : phrase("clientDocs.nothing"),
    );
    out.append(head);
    if (!hits.length) {
      out.append(el("p", "muted", phrase("clientDocs.tryOther")));
      return;
    }
    const ul = el("ul", "dc-hits");
    for (const { d, s } of hits.slice(0, 40)) {
      const li = el("li"),
        a = el("a", "dc-t", s.id ? `${d.title} → ${s.title}` : d.title);
      a.href = `${pageOf(d.key)}${s.id ? `#${encodeURIComponent(s.id)}` : ""}`;
      li.append(a, el("span", "muted dc-f", d.file), snippet(s.text, q));
      ul.append(li);
    }
    out.append(ul);
  }

  let timer = 0;
  const run = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const v = input.value;
      if (v.trim().length >= 2 && !index)
        load().then(
          () => show(input.value),
          (e) => {
            out.replaceChildren(el("p", "msg", phrase("clientDocs.indexFailed", { error: e.message })));
            out.hidden = false;
          },
        );
      show(v);
    }, 150);
  };
  input.addEventListener("input", run);
  input.form?.addEventListener("submit", (e) => {
    e.preventDefault();
    run();
  });
  // the query from the address (?q=…): that is how the admin's global search arrives here
  const asked = new URLSearchParams(location.search).get("q");
  if (asked) {
    input.value = asked;
    run();
  }
})();
