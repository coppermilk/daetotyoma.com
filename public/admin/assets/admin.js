// Скрипт оболочки админки (подключён на каждой странице, functions/_lib/html.mjs → HEAD_ASSETS). Без него всё работает:
// поиск — обычная форма, меню — <details>. Он добавляет клавиши (⌘K или Ctrl+K — поиск, «/» — тоже, «?» — список клавиш),
// закрывает меню по Esc и нажатию мимо, показывает «Сохранено в ЧЧ:ММ» после действия и спрашивает про несохранённую форму.
(() => {
  "use strict";
  const $ = (sel, root = document) => root.querySelector(sel);
  const typing = (el) => !!el && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
  const search = $("#adm-q");
  const LANG = document.documentElement.lang; // the page's language (<html lang>): dates and numbers follow it
  // words come from /admin/phrases.<language>.js (loaded before this script); without it a key stands for its phrase
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  // the hint over a wide table on a phone (admin.css, .scroll.wide::before) is a word of the catalog, not of the style file
  if (typeof self.phrase === "function") document.documentElement.style.setProperty("--wide-hint", `"${String(phrase("client.wideHint")).replace(/["\\]/g, "\\$&")}"`);

  // ---------- клавиши ----------
  let help = null;
  function showKeys() {
    if (!help) {
      help = document.createElement("dialog");
      help.className = "pop";
      help.setAttribute("aria-label", phrase("client.keysLabel"));
      const rows = [["⌘K · Ctrl+K · /", phrase("client.keysSearch")], ["?", phrase("client.keysList")], ["Esc", phrase("client.keysEsc")], ...[...document.querySelectorAll("[data-keys]")].flatMap((el) => { try { return JSON.parse(el.dataset.keys); } catch { return []; } })];
      const dl = document.createElement("dl");
      dl.className = "keys";
      for (const [k, what] of rows) { const dt = document.createElement("dt"), dd = document.createElement("dd"), kbd = document.createElement("kbd"); kbd.textContent = k; dt.append(kbd); dd.textContent = what; dl.append(dt, dd); }
      const h = document.createElement("h2"); h.className = "first"; h.textContent = phrase("client.keysTitle");
      const close = document.createElement("form"); close.method = "dialog"; const b = document.createElement("button"); b.className = "ghost"; b.textContent = phrase("client.close"); close.append(b);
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
    t.textContent = ` · ${new Intl.DateTimeFormat(LANG, { hour: "2-digit", minute: "2-digit" }).format(new Date())}`;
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
  const STATE = { planned: "client.rolePlanned", paused: "client.rolePaused", fired: "client.roleFired" };
  const whenOf = (iso) => (iso ? new Date(iso).toLocaleString(LANG, { timeZone: "Europe/Vienna", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "") : "—");
  const jsonOf = (path) => fetch(path, { credentials: "same-origin", headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
  let teamOnce = null, quick = null;
  const chipOf = (t) => { const c = t instanceof Element ? t.closest(".tc[data-role]") : null; return c && !c.parentElement.closest("a,button,summary,label,[role=button]") && c.tagName !== "SUMMARY" ? c : null; };
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  function openRole(chip) {
    const id = chip.dataset.role;
    quick?.remove();
    quick = mk("dialog", "pop rq");
    quick.setAttribute("aria-label", phrase("client.roleLabel", { name: chip.textContent.trim() }));
    const head = mk("div", "rq-h"), av = chip.querySelector(".av")?.cloneNode(true), name = mk("b", "", chip.querySelector(".tc-n")?.textContent || id);
    if (av) { av.classList.remove("xs"); av.classList.add("md"); head.append(av); }
    head.append(name, mk("code", "rq-id", id));
    const facts = mk("dl", "rq-f"), fact = (k, v) => { const dt = mk("dt", "", k), dd = mk("dd", "", v); facts.append(dt, dd); return dd; };
    const st = fact(phrase("client.roleStatus"), "…"), queue = fact(phrase("client.roleQueue"), "…"), run = fact(phrase("client.roleLastRun"), "…"), seen = fact(phrase("client.roleSeen"), "…");
    const acts = mk("div", "rq-a"), open = mk("a", "btn", phrase("client.roleOpen")), tasks = mk("a", "btn ghost", phrase("client.roleTasks")), close = mk("button", "ghost", phrase("client.close"));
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
      if (!role) { st.textContent = phrase("client.roleMissing"); queue.textContent = run.textContent = seen.textContent = "—"; return; }
      name.textContent = role.name;
      st.textContent = `${phrase(STATE[role.state] || "client.roleWorking")}${role.dept_name ? ` · ${role.dept_name}` : ""}${role.mode === "human" || role.kind === "human" ? ` · ${phrase("client.roleHuman")}` : role.kind === "owner" ? "" : ` · ${phrase("client.roleAgent")}`}${role.state === "paused" && role.pause_note ? ` — ${role.pause_note}` : ""}`;
      queue.textContent = role.stats?.queue != null ? String(role.stats.queue) : "—";
      seen.textContent = whenOf(role.last_seen_at);
    }, () => { st.textContent = phrase("client.roleFailed"); queue.textContent = seen.textContent = "—"; });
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

  // ---------- счётчик кнопок и ссылок ----------
  // Каждая ссылка, кнопка и раскрытие (<summary>) считаются сами, без разметки: через секунду после загрузки скрипт сообщает,
  // какие элементы были видны на странице (показы), при нажатии — какой нажали. Сообщение — «вид|место|цель|подпись»: вид —
  // a, b или s; место — шапка (top), страницы раздела (sub), нижняя панель (bar), окно (pop) или сама страница (main); цель —
  // адрес ссылки или формы; подпись — у кнопок и раскрытий. Номера и имена внутри адресов к маршруту приводит сервер
  // (functions/_lib/admin-usage.mjs). Своё имя элементу или целой группе даёт атрибут data-u. Итог — «Система» → «Использование».
  const HIT = "/admin/usage/hit", HIT_SEL = "a[href], button, summary, input[type=submit], [role=button]", HIT_MAX = 300;
  const HIT_DROP = new Set(["q", "msg", "url", "rev", "id", "code", "state", "access_token"]);
  const flat = (s, n) => String(s || "").replace(/[|\s]+/g, " ").trim().slice(0, n);
  const zoneOf = (el) => (el.closest("dialog") ? "pop" : el.closest("nav.bar") ? "bar" : el.closest("nav.sub") ? "sub" : el.closest("header.top") ? "top" : "main");
  function targetOf(link) {
    let u;
    try { u = new URL(link, location.href); } catch { return ""; }
    if (!/^https?:$/.test(u.protocol)) return `ext:${u.protocol.replace(":", "")}`;
    if (u.origin !== location.origin) return `ext:${u.host}`;
    const q = [...u.searchParams].filter(([k]) => !HIT_DROP.has(k)).map(([k, v]) => `${k}=${/\d{4}/.test(v) || v.length > 16 ? "*" : v}`).join("&");
    return `${u.pathname.replace(/\/\d+(?=\/|$)/g, "/*")}${q && q.length <= 40 ? `?${q}` : ""}${u.hash.length > 1 && u.hash.length <= 24 ? u.hash : ""}`;
  }
  const captionOf = (el) => { const t = flat(el.textContent, 40); return (t.length > 1 ? t : flat(el.getAttribute("aria-label") || el.getAttribute("title") || el.value || t, 40)).replace(/\d+/g, "N").replace(/^#\S+$/, "#хештег"); };
  function hitKey(el) {
    const named = flat(el.closest("[data-u]")?.dataset.u, 40), zone = zoneOf(el);
    if (el.tagName === "A") return `a|${zone}|${targetOf(el.getAttribute("href"))}|${named}`;
    if (el.matches(".tc[data-role]")) return `b|${zone}||${named || "чип роли"}`;
    if (el.tagName === "SUMMARY") return `s|${zone}||${named || captionOf(el)}`;
    const action = el.form?.getAttribute("action");
    return `b|${zone}|${action ? targetOf(action).split(/[?#]/)[0] : ""}|${named || captionOf(el)}`;
  }
  const hit = (body) => { try { fetch(HIT, { method: "POST", body: JSON.stringify(body), keepalive: true, credentials: "same-origin" }).catch(() => {}); } catch { /* the counter never gets in the way of the page */ } };
  // Список из сотен строк (188 скетчей, у каждого свои адреса ссылок) шлёт по одному представителю на группу «вид, место, начало
  // адреса до страницы раздела, подпись»: сервер всё равно сведёт их к одному маршруту, а сообщение остаётся коротким.
  const groupOf = (key) => {
    const [kind, zone, target, label] = key.split("|"), segs = target.split(/[?#]/)[0].replace(/\/+$/, "").split("/");
    return target.startsWith("/") && segs.length > 4 ? `${kind}|${zone}|${segs.slice(0, 4).join("/")}+|${label}` : key;
  };
  const shown = () => {
    const groups = new Set(), keys = [];
    for (const el of document.querySelectorAll(HIT_SEL)) {
      if (!el.getClientRects().length) continue; // только то, что нарисовано: закрытые меню и панель другого экрана — нет
      const key = hitKey(el), group = groupOf(key);
      if (groups.has(group)) continue;
      groups.add(group); keys.push(key);
      if (keys.length >= HIT_MAX) break;
    }
    if (keys.length) hit({ t: "s", p: location.pathname, keys });
  };
  if (document.readyState === "complete") setTimeout(shown, 1000); else window.addEventListener("load", () => setTimeout(shown, 1000), { once: true });
  // на этапе перехвата: нажатие считается, даже если обработчик страницы остановит событие; Enter на ссылке и в поле формы — тоже нажатие
  document.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target.closest(HIT_SEL) : null;
    if (el && !el.disabled) hit({ t: "c", p: location.pathname, k: hitKey(el) });
  }, true);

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
      if (what && names.length) { const list = names.slice(0, 4).join(", "); what.textContent = phrase("client.changed", { fields: names.length > 4 ? phrase("client.changedMore", { fields: list, more: names.length - 4 }) : list }); }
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
  // пришли по якорю на свёрнутый блок (или внутрь него) — блок раскрывается: на объединённые страницы ведут адреса прежних
  // страниц («/admin/team/limit/» → «Расход»#limit), и цель не должна оказаться под спойлером
  const openTarget = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const el = id ? document.getElementById(id) : null;
    if (!el) return;
    for (let d = el.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
    el.scrollIntoView({ block: "start" });
  };
  window.addEventListener("hashchange", openTarget);
  openTarget();
})();
