// Portions and lazy blocks of the static admin pages (long pages come in portions of 50).
// The page serves the first portion of rows, the rest lies in parts next to it (…/part/<name>-N/) and comes on a button:
//   <tbody id="x" data-more="/admin/…/part/rows-" data-parts="4" data-total="188"> … </tbody>
//   <button data-more-btn="x" hidden>Показать ещё 50</button> <span data-more-left="x"></span>
// A block not needed on the first screen comes whole when the reader reaches it:
//   <div data-src="/admin/…/part/charts/">…</div>            — when it nears the viewport
//   <details data-src="…"><div data-src-into>…</div></details> — when opened
// For the page script (the «Videos» filters): window.adminMore — next(tbody) and all(tbody) return a Promise.
(() => {
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const html = async (url) => {
    const r = await fetch(url, { credentials: "same-origin", headers: { accept: "text/html" } });
    if (!r.ok) throw new Error(phrase("client.answer", { status: r.status }));
    return r.text();
  };
  const loaded = new WeakMap(); // tbody → how many parts are already on the page
  const busy = new WeakMap(); // tbody → Promise of the current load: two clicks in a row do not fetch one part twice
  const partsOf = (tb) => Number(tb.dataset.parts) || 1;
  const done = (tb) => (loaded.get(tb) || 1) >= partsOf(tb);
  const left = (tb) => Math.max(0, (Number(tb.dataset.total) || 0) - tb.rows.length);

  function next(tb) {
    if (done(tb)) return Promise.resolve(false);
    if (busy.has(tb)) return busy.get(tb);
    const k = (loaded.get(tb) || 1) + 1;
    const p = html(`${tb.dataset.more}${k}/`)
      .then((text) => {
        tb.insertAdjacentHTML("beforeend", text);
        loaded.set(tb, k);
        tb.dispatchEvent(new CustomEvent("more:rows", { bubbles: true, detail: { part: k, done: done(tb) } }));
        return true;
      })
      .finally(() => busy.delete(tb));
    busy.set(tb, p);
    return p;
  }
  async function all(tb) {
    while (!done(tb)) await next(tb);
  }

  function wire(root) {
    for (const btn of root.querySelectorAll("[data-more-btn]")) {
      const tb = document.getElementById(btn.dataset.moreBtn);
      if (!tb || btn.dataset.wired) continue;
      btn.dataset.wired = "1";
      const note = document.querySelector(`[data-more-left="${btn.dataset.moreBtn}"]`);
      const paint = () => {
        btn.hidden = done(tb);
        if (note) note.textContent = done(tb) ? "" : phrase("clientMore.left", { rows: left(tb) });
      };
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          await next(tb);
        } catch (e) {
          if (note) note.textContent = phrase("clientMore.partFailed", { error: e.message });
          btn.disabled = false;
          return;
        }
        btn.disabled = false;
        paint();
      });
      paint();
    }
    for (const el of root.querySelectorAll("[data-src]")) {
      if (el.dataset.wired) continue;
      el.dataset.wired = "1";
      const into = el.querySelector("[data-src-into]") || el;
      let started = false;
      const load = async () => {
        if (started) return;
        started = true;
        try {
          into.innerHTML = await html(el.dataset.src);
          wire(into);
          el.dispatchEvent(new CustomEvent("more:block", { bubbles: true }));
        } catch (e) {
          started = false;
          into.innerHTML = "";
          const p = document.createElement("p");
          p.className = "muted";
          p.textContent = `${phrase("clientMore.blockFailed", { error: e.message })} `;
          const b = document.createElement("button");
          b.type = "button";
          b.className = "light";
          b.textContent = phrase("clientMore.retry");
          b.addEventListener("click", load);
          p.append(b);
          into.append(p);
        }
      };
      if (el.tagName === "DETAILS") {
        el.addEventListener("toggle", () => {
          if (el.open) load();
        });
        if (el.open) load();
      } else if ("IntersectionObserver" in window) {
        const io = new IntersectionObserver(
          (list) => {
            if (list.some((x) => x.isIntersecting)) {
              io.disconnect();
              load();
            }
          },
          { rootMargin: "400px" },
        );
        io.observe(el);
      } else load();
    }
  }
  window.adminMore = { next, all, done, left };
  const start = () => wire(document);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
