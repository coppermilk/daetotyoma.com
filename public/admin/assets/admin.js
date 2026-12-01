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
  // меню шапки и «Ещё» закрываются нажатием мимо
  document.addEventListener("click", (e) => {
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
