// The staff view (/admin/team/staff/): the role graph from the owner down. With the script the role card and hiring open in a window,
// the boss changes by dragging a role onto a new boss («Undo» in the toast), the token is shown in the window once, the graph
// refreshes without a reload. External script (CSP: script-src 'self', no inline scripts or handlers in attributes); without it
// everything works with plain links and forms — the card and hiring appear below the graph. The go worker checks the rules (cycle, fired
// boss, owner on top): here we only send to the forms' addresses (/hire, /team/<id>/<update|pause|…>) with a JSON answer.
(() => {
  "use strict";
  // words come from /admin/phrases.<language>.js (loaded before this script); without it a key stands for its phrase
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const root = document.getElementById("og");
  if (!root) return;
  document.documentElement.classList.add("js");

  let cfg = {};
  try {
    cfg = JSON.parse(root.dataset.cfg || "{}");
  } catch {
    /* without settings only links and forms work */
  }
  const base = cfg.base || "/admin/dashboard";
  const overlay = document.getElementById("kb-overlay");
  const toastEl = document.getElementById("kb-toast");

  // ---------- small helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    const add = (list) => {
      for (const c of list) {
        if (c == null || c === false) continue;
        if (Array.isArray(c)) add(c);
        else el.append(c.nodeType ? c : document.createTextNode(String(c)));
      }
    };
    add(kids);
    return el;
  }
  const form = (obj) => new URLSearchParams(Object.entries(obj).filter(([, v]) => v != null)).toString();
  async function send(action, body) {
    const res = await fetch(action, {
      method: "POST",
      credentials: "same-origin",
      headers: body
        ? { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" }
        : { Accept: "application/json" },
      body: body || undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* not JSON: the error by status code below */
    }
    if (!res.ok || !data || data.ok === false)
      throw new Error((data && data.error) || phrase("clientStaff.failed", { status: res.status }));
    return data;
  }
  const nameOf = (id) => root.querySelector(`.og-node[data-id="${CSS.escape(id)}"] .og-name`)?.textContent || id;

  let toastTimer = 0;
  const hideToast = () => {
    if (toastEl) toastEl.hidden = true;
  };
  function toast(msg, undo, bad) {
    if (!toastEl) return;
    toastEl.className = bad ? "bad" : "";
    toastEl.replaceChildren(h("span", null, msg));
    if (undo)
      toastEl.append(
        h(
          "button",
          {
            class: "linkbtn",
            type: "button",
            onclick: () => {
              hideToast();
              undo();
            },
          },
          phrase("clientStaff.undo"),
        ),
      );
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, bad ? 9000 : 7000);
  }

  // ---------- graph refresh ----------
  let dragged = null;
  let stale = false;
  let last = Date.now();
  async function refresh(quiet = false) {
    if (dragged) {
      stale = true;
      return;
    }
    try {
      const res = await fetch(`${location.pathname}${cfg.query ? `?${cfg.query}` : ""}`, {
        credentials: "same-origin",
        headers: { Accept: "text/html" },
      });
      if (!res.ok) throw new Error(String(res.status));
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const next = doc.getElementById("og");
      if (!next) throw new Error("no graph in the answer");
      root.innerHTML = next.innerHTML;
      last = Date.now();
    } catch {
      if (!quiet) toast(phrase("clientStaff.refreshFailed"), null, true);
    }
  }

  // ---------- window ----------
  let opener = null;
  let locked = false; // the token window closes only with its button: the token is shown once
  function closeModal(force) {
    if (locked && !force) return;
    overlay.hidden = true;
    overlay.replaceChildren();
    locked = false;
    opener?.focus?.({ preventScroll: true });
    opener = null;
  }
  function openModal(content, { lock = false, label = phrase("clientStaff.window") } = {}) {
    if (!opener && document.activeElement instanceof HTMLElement) opener = document.activeElement;
    const box = h(
      "div",
      { class: "kb-modal", role: "dialog", "aria-modal": "true", "aria-label": label, tabindex: "-1" },
      lock
        ? null
        : h(
            "button",
            {
              class: "og-modal-x",
              type: "button",
              "aria-label": phrase("clientStaff.close"),
              onclick: () => closeModal(),
            },
            "×",
          ),
      // .kb-modal is a right panel with overflow:hidden: padding and scrolling come only from the .kb-mb wrapper, as in board.js
      h("div", { class: "kb-mb" }, content),
    );
    overlay.replaceChildren(box);
    overlay.hidden = false;
    locked = lock;
    box.focus({ preventScroll: true });
  }
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !overlay.hidden) closeModal();
  });

  function adopt(panel) {
    panel.removeAttribute("id");
    openModal(panel, { label: panel.querySelector(".og-ph")?.textContent || phrase("clientStaff.roleCard") });
  }
  // The role card, hiring or department card: the same server markup (#og-panel of ?view=staff&role=…, &add=…, &deptcard=… or &deptnew=1), in a window
  async function showFrom(href) {
    try {
      const res = await fetch(href, { credentials: "same-origin", headers: { Accept: "text/html" } });
      if (!res.ok) throw new Error(String(res.status));
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const panel = doc.getElementById("og-panel");
      if (!panel) throw new Error(phrase("clientStaff.noCard"));
      adopt(document.importNode(panel, true));
    } catch (err) {
      toast(phrase("clientStaff.openFailed", { error: err.message }), null, true);
    }
  }
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const el = e.target instanceof Element ? e.target : null;
    const inModal = el?.closest("#kb-overlay");
    if (inModal) {
      const close = el.closest("a[data-close]");
      if (close) {
        e.preventDefault();
        closeModal();
        return;
      }
      const add = el.closest("a[data-add]");
      if (add) {
        e.preventDefault();
        showFrom(add.href);
      }
      return;
    }
    const a = el?.closest("a.og-open, a.og-add, a.og-dlink, a.kb-new-btn");
    if (!a || !/[?&](role|add|deptcard|deptnew)=/.test(a.href)) return;
    e.preventDefault();
    opener = a;
    showFrom(a.href);
  });

  // ---------- token: shown once ----------
  function showToken(data) {
    const role = data.role || {};
    const copy = (el, btn) => {
      const done = () => {
        btn.textContent = phrase("clientStaff.copied");
        setTimeout(() => {
          btn.textContent = phrase("clientStaff.copy");
        }, 1500);
      };
      const sel = () => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(r);
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(el.textContent).then(done, sel);
      else sel();
    };
    const tokenEl = h("pre", { class: "og-tok" }, data.token);
    const promptEl = h("pre", { class: "og-tok" }, data.prompt || "");
    const copyBtn = (el) =>
      h(
        "button",
        { class: "kb-btn", type: "button", onclick: (e) => copy(el, e.currentTarget) },
        phrase("clientStaff.copy"),
      );
    openModal(
      h(
        "div",
        { class: "og-panel" },
        h("h2", { class: "og-ph" }, phrase("clientStaff.keyTitle", { name: role.name })),
        h(
          "p",
          { class: "muted" },
          phrase("clientStaff.keyRoleId"),
          h("span", { class: "og-id" }, role.id),
          phrase("clientStaff.keyRoleIdHint"),
        ),
        h("p", { class: "muted" }, phrase("clientStaff.keyOnce")),
        tokenEl,
        copyBtn(tokenEl),
        h("h3", null, phrase("clientStaff.keyWhere")),
        h(
          "ol",
          { class: "muted" },
          h("li", null, phrase("clientStaff.keyStepRoutine")),
          h("li", null, phrase("clientStaff.keyStepSecret")),
          h("li", null, phrase("clientStaff.keyStepPrompt")),
        ),
        promptEl,
        copyBtn(promptEl),
        h(
          "div",
          { class: "kb-mbtns" },
          h(
            "button",
            { class: "kb-save", type: "button", onclick: () => closeModal(true) },
            phrase("clientStaff.keySaved"),
          ),
        ),
      ),
      { lock: true, label: phrase("clientStaff.keyLabel") },
    );
  }

  // ---------- card and hiring forms ----------
  const sureText = new WeakMap();
  function resetSure(f) {
    delete f.dataset.sure;
    f.querySelector(".og-sure")?.remove();
    const b = f.querySelector('button[type="submit"]');
    if (b && b.dataset.was) {
      b.textContent = b.dataset.was;
      delete b.dataset.was;
    }
    clearTimeout(sureText.get(f));
  }
  function askSure(f) {
    f.dataset.sure = "1";
    const b = f.querySelector('button[type="submit"]');
    if (b) {
      b.dataset.was = b.textContent;
      b.textContent = phrase("clientStaff.sure");
    }
    f.append(h("p", { class: "og-sure" }, f.dataset.confirm));
    sureText.set(
      f,
      setTimeout(() => resetSure(f), 9000),
    );
  }
  async function submit(f) {
    const buttons = [...f.querySelectorAll("button")];
    buttons.forEach((b) => {
      b.disabled = true;
    });
    const err = f.querySelector(".kb-err");
    if (err) err.textContent = "";
    try {
      const data = await send(f.action, new URLSearchParams(new FormData(f)).toString());
      if (data.token) {
        showToken(data);
        refresh();
        return;
      }
      closeModal(true);
      toast(
        data.summary ||
          (data.role ? phrase("clientStaff.roleDone", { name: data.role.name }) : phrase("clientStaff.done")),
      );
      refresh();
    } catch (e) {
      resetSure(f);
      if (err) err.textContent = e.message;
      else toast(e.message, null, true);
    } finally {
      buttons.forEach((b) => {
        b.disabled = false;
      });
    }
  }
  overlay.addEventListener("submit", (e) => {
    const f = e.target;
    if (!(f instanceof HTMLFormElement) || !f.hasAttribute("data-og")) return;
    e.preventDefault();
    if (f.dataset.confirm && f.dataset.sure !== "1") {
      askSure(f);
      return;
    }
    submit(f);
  });

  // ---------- drag and drop: a role onto a new boss ----------
  const parents = () => new Map([...root.querySelectorAll(".og-node")].map((n) => [n.dataset.id, n.dataset.boss]));
  function below(id, pm) {
    const kids = new Map();
    for (const [c, p] of pm) if (p) kids.set(p, [...(kids.get(p) || []), c]);
    const out = new Set(),
      stack = [...(kids.get(id) || [])];
    while (stack.length) {
      const x = stack.pop();
      if (out.has(x) || x === id) continue;
      out.add(x);
      stack.push(...(kids.get(x) || []));
    }
    return out;
  }
  async function move(id, boss, quiet) {
    const prev = root.querySelector(`.og-node[data-id="${CSS.escape(id)}"]`)?.dataset.boss || "";
    try {
      await send(`${base}/team/${encodeURIComponent(id)}/update`, form({ reports_to: boss }));
      toast(
        quiet
          ? phrase("clientStaff.movedBack", { role: nameOf(id), boss: nameOf(boss) })
          : phrase("clientStaff.movedTo", { role: nameOf(id), boss: nameOf(boss) }),
        quiet || !prev ? null : () => move(id, prev, true),
      );
    } catch (e) {
      toast(e.message, null, true);
    }
    await refresh();
  }
  const clearMarks = () =>
    root.querySelectorAll(".og-node").forEach((n) => n.classList.remove("ok", "no", "over", "drag"));
  const endDrag = () => {
    dragged = null;
    clearMarks();
    root.querySelector(".og-tree")?.classList.remove("moving");
    if (stale) {
      stale = false;
      refresh();
    }
  };

  root.addEventListener("dragstart", (e) => {
    const node = e.target instanceof Element ? e.target.closest(".og-node") : null;
    if (!node || node.dataset.kind === "owner") return;
    dragged = node;
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", node.dataset.id);
    } catch {
      /* harmless */
    }
    const gone = below(node.dataset.id, parents());
    root.querySelector(".og-tree")?.classList.add("moving");
    for (const n of root.querySelectorAll(".og-node")) {
      const ok =
        n !== node && !gone.has(n.dataset.id) && n.dataset.kind !== "human" && n.dataset.id !== node.dataset.boss;
      n.classList.toggle("ok", ok);
      n.classList.toggle("no", !ok);
    }
    requestAnimationFrame(() => node.classList.add("drag"));
  });
  root.addEventListener("dragend", endDrag);
  root.addEventListener("dragover", (e) => {
    const t = dragged && e.target instanceof Element ? e.target.closest(".og-node.ok") : null;
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    root.querySelectorAll(".og-node.over").forEach((n) => {
      if (n !== t) n.classList.remove("over");
    });
    t.classList.add("over");
  });
  root.addEventListener("drop", (e) => {
    const t = dragged && e.target instanceof Element ? e.target.closest(".og-node.ok") : null;
    if (!t) return;
    e.preventDefault();
    const id = dragged.dataset.id,
      boss = t.dataset.id;
    endDrag();
    move(id, boss, false);
  });

  // ---------- start and return to the tab ----------
  // The page was opened by a role or «+» link (without the script the card sits below the graph): move it into the window, clean the address
  const pre = document.getElementById("og-panel");
  if (pre) {
    pre.remove();
    adopt(pre);
    history.replaceState(null, "", `${location.pathname}${cfg.query ? `?${cfg.query}` : ""}`);
  }
  const wake = () => {
    if (!document.hidden && Date.now() - last > 30_000 && !dragged && overlay.hidden) refresh();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  // The green "online" dot lasts five minutes: while the tab is visible and nothing is open, the graph quietly refreshes every minute
  setInterval(() => {
    if (!document.hidden && !dragged && overlay.hidden) refresh(true);
  }, 60_000);
})();
