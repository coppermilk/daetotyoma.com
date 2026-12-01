// Скрипт оболочки админки (подключён на каждой странице, functions/_lib/html.mjs → HEAD_ASSETS). Без него всё работает:
// поиск — обычная форма, меню — <details>. Он добавляет клавиши (⌘K или Ctrl+K — поиск, «/» — тоже, «?» — список клавиш),
// закрывает меню по Esc и нажатию мимо, показывает «Сохранено в ЧЧ:ММ» после действия и спрашивает про несохранённую форму.
(() => {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);
  const typing = (el) => !!el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  const search = $("#adm-q");

  // ---------- клавиши ----------
  let help = null;
  function showKeys() {
    if (!help) {
      help = document.createElement("dialog");
      help.className = "pop";
      help.setAttribute("aria-label", "Клавиши админки");
      const rows = [["⌘K · Ctrl+K · /", "поиск по админке"], ["?", "этот список"], ["Esc", "закрыть меню или окно"], ...[...document.querySelectorAll("[data-keys]")].flatMap((el) => { try { return JSON.parse(el.dataset.keys); } catch { return []; } })];
      const dl = document.createElement("dl");
      dl.className = "keys";
      for (const [k, what] of rows) { const dt = document.createElement("dt"), dd = document.createElement("dd"), kbd = document.createElement("kbd"); kbd.textContent = k; dt.append(kbd); dd.textContent = what; dl.append(dt, dd); }
      const h = document.createElement("h2"); h.className = "first"; h.textContent = "Клавиши";
      const close = document.createElement("form"); close.method = "dialog"; const b = document.createElement("button"); b.className = "ghost"; b.textContent = "Закрыть"; close.append(b);
      help.append(h, dl, close);
      document.body.append(help);
    }
    if (typeof help.showModal === "function" && !help.open) help.showModal();
  }
  document.addEventListener("keydown", (e) => {
    const k = e.key;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (k === "k" || k === "K" || k === "л" || k === "Л")) {
      if (!search) return;
      e.preventDefault();
      if (search.offsetParent === null) location.href = search.form.action; // телефон: поле спрятано, поиск — своей страницей
      else { search.focus(); search.select(); }
      return;
    }
    if (k === "Escape") {
      for (const d of document.querySelectorAll("header.top details[open], nav.bar details[open]")) { d.open = false; d.querySelector("summary")?.focus(); }
      return;
    }
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (k === "/" && search && search.offsetParent !== null) { e.preventDefault(); search.focus(); }
    else if (k === "?") { e.preventDefault(); showKeys(); }
  });
  // меню шапки и «Ещё» закрываются нажатием мимо; кнопка «?» на странице (data-keys-open) открывает тот же список клавиш
  document.addEventListener("click", (e) => {
    if (e.target instanceof Element && e.target.closest("[data-keys-open]")) { e.preventDefault(); showKeys(); return; }
    for (const d of document.querySelectorAll("header.top details[open], nav.bar details[open]")) if (!d.contains(e.target)) d.open = false;
  });

  // ---------- ответ на действие ----------
  // итог действия (?msg=) подписывается временем и убирается из адреса: обновление страницы не повторяет сообщение
  const msg = $("main > .msg[role=status]");
  if (msg && new URLSearchParams(location.search).has("msg")) {
    const t = document.createElement("span");
    t.className = "muted";
    t.textContent = ` · ${new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date())}`;
    msg.append(t);
    const u = new URL(location.href); u.searchParams.delete("msg");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }
  // кнопка формы показывает, что нажатие принято (ответ дольше секунды — видно, что идёт)
  document.addEventListener("submit", (e) => {
    const f = e.target, b = e.submitter;
    if (!(f instanceof HTMLFormElement) || f.method.toLowerCase() !== "post" || f.hasAttribute("data-kb") || f.hasAttribute("data-og")) return;
    f.dataset.sent = "1";
    if (b && !b.classList.contains("light")) setTimeout(() => { b.setAttribute("aria-busy", "true"); b.disabled = true; }, 0);
  });

  // ---------- быстрый просмотр роли ----------
  // Чип роли (.tc[data-role]) везде делает одно: открывает панель с именем, статусом, очередью, последним пуском и ссылкой
  // «Открыть карточку». Enter или нажатие открывает, Esc закрывает, фокус возвращается на чип; на телефоне панель — нижний лист.
  // Чип внутри другой кнопки, ссылки или меню (смена исполнителя, фильтр) оставляет действие своему контейнеру.
  const ROLE_PAGE = (id) => `/admin/team/staff/${id}/`;
  const STATE = { planned: "в плане", paused: "на паузе", fired: "расстались" };
  const whenOf = (iso) => (iso ? new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Vienna", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "") : "—");
  const jsonOf = (path) => fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
  let teamOnce = null, quick = null;
  const chipOf = (t) => { const c = t instanceof Element ? t.closest(".tc[data-role]") : null; return c && !c.parentElement.closest("a,button,summary,label,[role=button]") && c.tagName !== "SUMMARY" ? c : null; };
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  function openRole(chip) {
    const id = chip.dataset.role;
    quick?.remove();
    quick = mk("dialog", "pop rq");
    quick.setAttribute("aria-label", `Роль ${chip.textContent.trim()}`);
    const head = mk("div", "rq-h"), av = chip.querySelector(".av")?.cloneNode(true), name = mk("b", "", chip.querySelector(".tc-n")?.textContent || id);
    if (av) { av.classList.remove("xs"); av.classList.add("md"); head.append(av); }
    head.append(name, mk("code", "rq-id", id));
    const facts = mk("dl", "rq-f"), fact = (k, v) => { const dt = mk("dt", "", k), dd = mk("dd", "", v); facts.append(dt, dd); return dd; };
    const st = fact("статус", "…"), queue = fact("в очереди", "…"), run = fact("последний пуск", "…"), seen = fact("вход на сайт", "…");
    const acts = mk("div", "rq-a"), open = mk("a", "btn", "Открыть карточку"), tasks = mk("a", "btn ghost", "Задачи роли"), close = mk("button", "ghost", "Закрыть");
    open.href = ROLE_PAGE(id); tasks.href = `/admin/team/board/?who=${encodeURIComponent(id)}&scope=all`; close.type = "button";
    close.addEventListener("click", () => quick.close());
    acts.append(open, tasks, close);
    quick.append(head, facts, acts);
    document.body.append(quick);
    // рядом с чипом; на телефоне место задаёт CSS (нижний лист)
    const r = chip.getBoundingClientRect(), w = 320;
    quick.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - w - 12))}px`;
    quick.style.top = `${r.bottom + 220 > window.innerHeight ? Math.max(12, r.top - 228) : r.bottom + 6}px`;
    quick.addEventListener("click", (e) => { if (e.target === quick) quick.close(); });
    quick.addEventListener("close", () => { quick?.remove(); quick = null; chip.focus(); });
    quick.showModal();
    open.focus();
    (teamOnce ||= jsonOf("/admin/api/team").catch((e) => { teamOnce = null; throw e; })).then((j) => {
      const role = (j.data?.roles || j.roles || []).find((x) => x.id === id);
      if (!role) { st.textContent = "роли нет в штате"; queue.textContent = run.textContent = seen.textContent = "—"; return; }
      name.textContent = role.name;
      st.textContent = `${STATE[role.state] || "работает"}${role.dept_name ? ` · ${role.dept_name}` : ""}${role.mode === "human" || role.kind === "human" ? " · человек" : role.kind === "owner" ? "" : " · агент"}${role.state === "paused" && role.pause_note ? ` — ${role.pause_note}` : ""}`;
      queue.textContent = role.stats?.queue != null ? String(role.stats.queue) : "—";
      seen.textContent = whenOf(role.last_seen_at);
    }, () => { st.textContent = "не получено — открой карточку"; queue.textContent = seen.textContent = "—"; });
    jsonOf(`/admin/api/runs?role=${encodeURIComponent(id)}`).then((j) => { run.textContent = whenOf((j.data || j).last_run_at); }, () => { run.textContent = "—"; });
  }
  for (const c of document.querySelectorAll(".tc[data-role]")) {
    if (!chipOf(c)) continue;
    c.setAttribute("aria-haspopup", "dialog");
    if (c.tagName !== "A") { c.tabIndex = 0; c.setAttribute("role", "button"); }
  }
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const c = chipOf(e.target);
    if (!c || typeof HTMLDialogElement !== "function") return;
    e.preventDefault();
    openRole(c);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const c = chipOf(e.target);
    if (!c || c.tagName === "A" && e.key === " " || e.target !== c || typeof HTMLDialogElement !== "function") return;
    e.preventDefault();
    openRole(c);
  });

  // ---------- несохранённое ----------
  // форма с data-guard: уход со страницы с изменёнными полями спрашивает; панель .savebar внутри неё видна только при изменениях
  // и называет изменённые поля («Изменено: бриф, расписание»)
  const valueOf = (el) => (el.type === "checkbox" || el.type === "radio" ? String(el.checked) : el.value);
  const fieldsOf = (f) => [...f.elements].filter((el) => el.name && el.type !== "hidden" && el.type !== "submit" && el.type !== "button");
  const labelOf = (el) => el.dataset.label || el.closest("label")?.querySelector("span")?.textContent?.trim() || el.getAttribute("aria-label") || el.name;
  const guarded = [...document.querySelectorAll("form[data-guard]")].map((f) => ({ f, was: new Map(fieldsOf(f).map((el) => [el, valueOf(el)])), bar: $(".savebar", f) }));
  const changed = (g) => fieldsOf(g.f).filter((el) => valueOf(el) !== (g.was.get(el) ?? ""));
  const refresh = (g) => {
    const list = changed(g);
    if (g.bar) {
      g.bar.hidden = !list.length;
      const what = $(".what", g.bar), names = [...new Set(list.map(labelOf))];
      if (what && names.length) what.textContent = `Изменено: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` и ещё ${names.length - 4}` : ""}`;
    }
  };
  for (const g of guarded) {
    refresh(g);
    g.f.addEventListener("input", () => refresh(g));
    g.f.addEventListener("change", () => refresh(g));
    g.f.addEventListener("reset", () => setTimeout(() => refresh(g), 0));
  }
  window.addEventListener("beforeunload", (e) => {
    if (guarded.some((g) => !g.f.dataset.sent && changed(g).length)) { e.preventDefault(); e.returnValue = ""; }
  });
})();
