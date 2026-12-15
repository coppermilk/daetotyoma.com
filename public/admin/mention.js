// Suggestions when typing «@» in board fields: a list of roles with avatars, inserts «@id » (the worker wakes the role by it).
// Works on the thread page (the «Reply» form) and in the task window on the board; the role list is in the field's
// data-mentions (JSON) or passed to window.tyomaMention.attach(field, list). External script (admin CSP: script-src 'self');
// without it one just types «@id». Everything is built from DOM nodes and textContent — a role name never becomes markup.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  // «@» at line start or after a space/bracket/quote; then what was typed (a Latin id or part of a name)
  const TOKEN = /(^|[\s(\[«"'—-])@([^\s@]{0,32})$/u;
  const MAX = 8;
  let seq = 0;

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  // the same avatar as on the server (functions/_lib/tchip.mjs): color, letters, state and "online" come ready in the role list
  const avatar = (r) => {
    const a = el(
      "span",
      ["av", "md", r.top && "top", ["planned", "paused"].includes(r.state) && r.state, r.live && "on"]
        .filter(Boolean)
        .join(" "),
      r.glyph || "?",
    );
    a.style.setProperty("--c", r.color || "#8b949e");
    a.setAttribute("aria-hidden", "true");
    return a;
  };

  // Match rank: 0 — id prefix, 1 — start of a word in the name, 2 — somewhere inside; null — no match. Only active roles can be called.
  function rank(r, q) {
    if (!q) return 1;
    const id = r.id.toLowerCase(),
      name = String(r.name || "").toLowerCase();
    if (id.startsWith(q)) return 0;
    if (name.split(/[\s,.\-/]+/).some((w) => w.startsWith(q))) return 1;
    if (id.includes(q) || name.includes(q)) return 2;
    return null;
  }

  function attach(ta, source) {
    if (!ta || ta.dataset.mentionOn) return;
    ta.dataset.mentionOn = "1";
    const roles = () => (typeof source === "function" ? source() : source) || [];
    const uid = `mn-pop-${++seq}`;
    let pop = null,
      shown = [],
      active = 0,
      token = null;

    ta.setAttribute("aria-autocomplete", "list");
    ta.setAttribute("aria-haspopup", "listbox");
    ta.setAttribute("aria-controls", uid);

    function find() {
      if (ta.selectionStart !== ta.selectionEnd) return null;
      const caret = ta.selectionStart,
        m = TOKEN.exec(ta.value.slice(0, caret));
      return m ? { start: caret - m[2].length - 1, end: caret, query: m[2].toLowerCase() } : null;
    }

    function place() {
      if (!pop) return;
      const r = ta.getBoundingClientRect(),
        width = Math.min(Math.max(r.width, 240), 380);
      pop.style.width = `${width}px`;
      pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px`;
      const h = pop.offsetHeight,
        below = innerHeight - r.bottom,
        above = r.top;
      // below the field if there is room, otherwise above it
      if (below >= h + 8 || below >= above) {
        pop.style.top = `${r.bottom + 4}px`;
        pop.style.bottom = "";
      } else {
        pop.style.top = `${Math.max(8, r.top - h - 4)}px`;
        pop.style.bottom = "";
      }
    }

    function close() {
      if (pop) {
        pop.remove();
        pop = null;
      }
      shown = [];
      token = null;
      ta.removeAttribute("aria-activedescendant");
    }

    function paintActive() {
      if (!pop) return;
      [...pop.children].forEach((li, i) => {
        const on = i === active;
        li.setAttribute("aria-selected", on ? "true" : "false");
        li.classList.toggle("on", on);
        if (on) {
          ta.setAttribute("aria-activedescendant", li.id);
          li.scrollIntoView?.({ block: "nearest" });
        }
      });
    }

    function pick(i) {
      const r = shown[i],
        t = token;
      if (!r || !t) return;
      ta.setRangeText(`@${r.id} `, t.start, t.end, "end");
      close();
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      ta.focus();
    }

    function update() {
      token = find();
      if (!token) {
        close();
        return;
      }
      shown = roles()
        .filter((r) => r && r.id && (r.state == null || r.state === "active"))
        .map((r) => [rank(r, token.query), r])
        .filter(([k]) => k !== null)
        .sort((a, b) => a[0] - b[0] || String(a[1].name).localeCompare(String(b[1].name), "ru"))
        .slice(0, MAX)
        .map(([, r]) => r);
      if (!shown.length) {
        close();
        return;
      }
      if (!pop) {
        pop = el("ul", "mention-pop");
        pop.id = uid;
        pop.setAttribute("role", "listbox");
        pop.setAttribute("aria-label", phrase("client.mentionLabel"));
        // focus stays in the field: a click on a row must not take it
        pop.addEventListener("mousedown", (e) => e.preventDefault());
        document.body.append(pop);
      }
      pop.replaceChildren(
        ...shown.map((r, i) => {
          const li = el("li", "mn-item");
          li.id = `${uid}-${i}`;
          li.setAttribute("role", "option");
          li.append(
            avatar(r),
            el("span", "mn-name", r.name || r.id),
            el("span", "mn-id", `@${r.id}`),
            el("span", "mn-kind", phrase(r.human ? "client.roleHuman" : "client.roleAgent")),
          );
          li.addEventListener("click", () => pick(i));
          return li;
        }),
      );
      active = Math.min(active, shown.length - 1);
      if (active < 0) active = 0;
      paintActive();
      place();
    }

    ta.addEventListener("input", () => {
      active = 0;
      update();
    });
    ta.addEventListener("click", update);
    ta.addEventListener("keyup", (e) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) update();
    });
    ta.addEventListener("blur", () => setTimeout(close, 120));
    ta.addEventListener("keydown", (e) => {
      if (!pop || e.isComposing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        active = (active + 1) % shown.length;
        paintActive();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        active = (active - 1 + shown.length) % shown.length;
        paintActive();
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        pick(active);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    });
    // the list is anchored to the field, not the page edge: scrolling and phone rotation move it with the field
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
  }

  window.tyomaMention = { attach };
  document.querySelectorAll("textarea[data-mentions]").forEach((ta) => {
    let list = [];
    try {
      list = JSON.parse(ta.dataset.mentions || "[]");
    } catch {
      /* no list, no suggestions: the field works as usual */
    }
    attach(ta, list);
  });
})();
