// Доска «Команда» (/admin/dashboard): всё, что в артефакте-образце, на живых данных — меню приоритета и исполнителя, окно правки,
// «Отменить» после архива, фильтры, перетаскивание, клавиши — без перезагрузки страницы. Скрипт внешний (CSP админки: script-src 'self',
// ни встроенных скриптов, ни обработчиков в атрибутах); без него всё работает обычными формами. Правила переходов, права и обязательные
// поля плана проверяет воркер go — здесь только отправка на те же адреса, что у форм (/<id>/status/<куда>, /plan, /archive), и обновление
// доски с сервера. Перетаскивание в колонку — цепочка допустимых переходов (например, из «Бэклога» в «Сделано» — через ревью и приёмку).
(() => {
  "use strict";
  // words come from /admin/phrases.<language>.js (loaded before this script); without it a key stands for its phrase
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const root = document.getElementById("kb");
  if (!root) return;
  document.documentElement.classList.add("js");

  let cfg = {};
  try {
    cfg = JSON.parse(root.dataset.cfg || "{}");
  } catch {
    /* без настроек работают только формы */
  }
  const base = cfg.base || root.dataset.base || "/admin/dashboard";
  const roles = new Map((cfg.roles || []).map((r) => [r.id, r]));
  const cols = cfg.cols || [];
  const overlay = document.getElementById("kb-overlay");
  const toastEl = document.getElementById("kb-toast");
  const newBtn = document.querySelector(".kb-new-btn");

  // ---------- мелочи ----------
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
  const urls = {
    status: (id, to) => `${base}/${id}/status/${to}?back=board`,
    plan: (id) => `${base}/${id}/plan?back=board`,
    archive: (id) => `${base}/${id}/archive?back=board`,
    unarchive: (id) => `${base}/${id}/unarchive?back=board`,
    post: `${base}?back=board`,
    reply: (id) => `${base}/${id}/reply`,
    thread: (id) => `${base}/${id}`,
    task: (no) => `/admin/team/board/task/${no}`,
  };
  // номер задачи — свой сквозной ряд №N (#384); без номера — #id, как раньше
  const lbl = (t) => (t && t.no ? `№${t.no}` : `#${t && t.id}`);
  const lblOf = (data) => (data && data.task_no ? `№${data.task_no}` : `#${data && data.id}`);
  const colName = (id) => cols.find((c) => c.id === id)?.name || id;
  const taskOf = (card) => {
    try {
      return JSON.parse(card.dataset.task);
    } catch {
      return null;
    }
  };
  // Аватарка команды — та же, что на сервере (functions/_lib/tchip.mjs): цвет, буквы, состояние и «на связи» приходят готовыми в cfg.roles / cfg.mentions
  const av = (r, size = "xs") =>
    h(
      "span",
      {
        class: ["av", size, r.top && "top", r.state, r.ghost && "ghost", r.live && "on"].filter(Boolean).join(" "),
        style: `--c:${r.color || "#8b949e"}`,
        "aria-hidden": "true",
      },
      size === "xs" ? [...String(r.glyph || "?")][0] : r.glyph || "?",
    );
  // подпись без роли (письмо): серая плитка, буквы по тому же правилу — первые буквы двух слов или первые две буквы слова
  const guestAv = (name, size = "xs") => {
    const w = (String(name || "").match(/\p{L}+/gu) || []).filter(
      (x) => !["по", "и", "на", "в", "с", "к", "у", "о", "а", "за", "для", "из", "от", "до"].includes(x.toLowerCase()),
    );
    const g = (w[1] ? [...w[0]][0] + [...w[1]][0] : w[0] ? [...w[0]].slice(0, 2).join("") : "?").toUpperCase();
    return av({ glyph: g, color: "#8b949e" }, size);
  };

  // ---------- чипы вместо выпадающих списков ----------
  // Выбор одного из немногих — ряд чипов. Под чипом настоящая радиокнопка: Tab, стрелки и экранные читалки работают сами,
  // а значение читается как у <select>: pick.value. toggle: true — повторное нажатие снимает выбор (для необязательных полей).
  let pickSeq = 0;
  function chipPick({ label, options, value = "", toggle = false, onchange = null, cls = "" }) {
    const name = `kb-pick-${++pickSeq}`;
    const box = h("div", { class: `kb-chips${cls ? ` ${cls}` : ""}`, role: "radiogroup", "aria-label": label });
    const inputs = [];
    let wasOn = false;
    const api = {
      el: box,
      get value() {
        return inputs.find((i) => i.checked)?.value ?? "";
      },
      set value(v) {
        for (const i of inputs) i.checked = i.value === String(v ?? "");
      },
      focus() {
        (inputs.find((i) => i.checked) || inputs[0])?.focus({ preventScroll: true });
      },
    };
    const emit = () => onchange?.(api.value);
    for (const o of options) {
      if (o.group) {
        box.append(h("span", { class: "kb-chips-g" }, o.group));
        continue;
      }
      const input = h("input", { type: "radio", name, value: o.value });
      input.addEventListener("change", emit);
      if (toggle) {
        input.addEventListener("pointerdown", () => {
          wasOn = input.checked;
        });
        input.addEventListener("click", () => {
          if (wasOn) {
            input.checked = false;
            wasOn = false;
            emit();
          }
        });
      }
      inputs.push(input);
      box.append(
        h(
          "label",
          { class: "kb-pick", title: o.title || null },
          input,
          h("span", { class: "kb-pc", style: o.color ? `--c:${o.color}` : null }, o.look ? av(o.look) : null, o.text),
        ),
      );
    }
    api.value = value;
    return api;
  }
  // Подпись и чипы одним блоком (не <label>: иначе нажатие по подписи выбрало бы первый чип)
  const fldGroup = (label, el, note) =>
    h("div", { class: "kb-fld", role: "group" }, h("span", null, label), el, note || null);
  // Сдвиг даты ГГГГ-ММ-ДД на n дней: в UTC, чтобы перевод часов не сдвигал сутки
  const shiftDay = (iso, n) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return "";
    const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n));
    return t.toISOString().slice(0, 10);
  };

  // Теги чипами: ввод + Enter, пробел или запятая закрывают тег, Backspace в пустом поле убирает последний; частые теги доски — подсказкой
  function tagInput({ max = 8, suggest = [] }) {
    const tags = [];
    const input = h("input", {
      class: "kb-taginp",
      maxlength: "30",
      placeholder: phrase("clientBoard.tagPlaceholder"),
      "aria-label": phrase("clientBoard.tags"),
    });
    const box = h("div", { class: "kb-tagbox" }, input);
    const sug = h("div", { class: "kb-chips kb-sug", role: "group", "aria-label": phrase("clientBoard.tagsFrequent") });
    const tagEl = (t) =>
      h(
        "span",
        { class: "kb-tg" },
        `#${t}`,
        h(
          "button",
          {
            type: "button",
            "aria-label": phrase("clientBoard.tagRemove", { tag: t }),
            onclick: () => {
              tags.splice(tags.indexOf(t), 1);
              render();
              input.focus({ preventScroll: true });
            },
          },
          "×",
        ),
      );
    function render() {
      for (const n of box.querySelectorAll(".kb-tg")) n.remove();
      for (const t of tags) box.insertBefore(tagEl(t), input);
      const free = suggest.filter((s) => !tags.includes(s));
      sug.replaceChildren(
        ...free.map((s) =>
          h(
            "button",
            {
              class: "kb-sg",
              type: "button",
              onclick: () => {
                add(s);
                input.focus({ preventScroll: true });
              },
            },
            `+ ${s}`,
          ),
        ),
      );
      sug.hidden = !free.length || tags.length >= max;
      input.hidden = tags.length >= max;
    }
    function add(raw) {
      const t = String(raw).replace(/^#/, "").trim();
      if (!t || tags.includes(t) || tags.length >= max) return;
      tags.push(t);
      render();
    }
    const flush = () => {
      for (const p of input.value.split(/[,\s]+/)) add(p);
      input.value = "";
    };
    input.addEventListener("input", () => {
      if (!/[,\s]/.test(input.value)) return;
      const parts = input.value.split(/[,\s]+/);
      input.value = parts.pop();
      for (const p of parts) add(p);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && input.value.trim()) {
        e.preventDefault();
        flush();
      } else if (e.key === "Backspace" && !input.value && tags.length) {
        tags.pop();
        render();
      }
    });
    input.addEventListener("blur", flush);
    box.addEventListener("mousedown", (e) => {
      if (e.target === box) {
        e.preventDefault();
        input.focus();
      }
    });
    render();
    return {
      el: h("div", null, box, sug),
      get value() {
        flush();
        return tags.join(",");
      },
    };
  }

  // Запрос к тем же адресам, что у форм, но с ответом JSON: сервер отдаёт { ok, … } или { ok: false, error }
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
      /* не JSON — ниже ошибка по коду */
    }
    if (!res.ok || !data || data.ok === false)
      throw new Error((data && data.error) || phrase("clientBoard.failed", { status: res.status }));
    return data;
  }

  // ---------- очередь и обновление ----------
  // Действия идут по одному, по порядку; доска перечитывается один раз, когда очередь опустела
  let chain = Promise.resolve();
  let pending = 0;
  let dragged = null;
  let stale = false;
  let last = Date.now();
  function enqueue(job, focusId) {
    pending++;
    const p = chain.then(job);
    chain = p
      .catch(() => {})
      .finally(() => {
        if (--pending === 0) return refresh(focusId);
      });
    return p;
  }
  const go = (job, focusId) => enqueue(job, focusId).catch((err) => toast(err.message, null, true));

  // Свежая доска с сервера: подменяем только содержимое #kb (окна и набранный в них текст остаются)
  async function refresh(focusId) {
    // тащат карточку или набирают поиск — обновим потом, иначе пропадёт набранное
    if (dragged || document.activeElement?.closest?.(".kb-search")) {
      stale = true;
      return;
    }
    try {
      const url = new URL(location.href);
      url.searchParams.delete("msg");
      const res = await fetch(url, { credentials: "same-origin", headers: { Accept: "text/html" } });
      if (!res.ok) throw new Error(String(res.status));
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const next = doc.getElementById("kb");
      if (!next) throw new Error("no board in the answer");
      root.innerHTML = next.innerHTML;
      const tab = doc.querySelector(".kb-arch-btn");
      const mine = document.querySelector(".kb-arch-btn");
      if (tab && mine) mine.textContent = tab.textContent;
      last = Date.now();
      if (focusId) document.getElementById(`t${focusId}`)?.focus({ preventScroll: true });
    } catch {
      toast(phrase("clientBoard.refreshFailed"), null, true);
    }
  }

  // ---------- «Отменить» ----------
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
          phrase("clientBoard.undo"),
        ),
      );
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, bad ? 9000 : 7000);
  }

  // ---------- меню ----------
  let menu = null;
  let menuFrom = null;
  const closeMenu = (back) => {
    if (menu) {
      menu.remove();
      menu = null;
      if (back) menuFrom?.focus?.({ preventScroll: true });
    }
  };
  function openMenu(anchor, items, pick) {
    closeMenu();
    menuFrom = anchor.closest(".kb-card") || anchor;
    const m = h("div", { class: "kb-menu", role: "menu" });
    for (const it of items) {
      m.append(
        h(
          "button",
          {
            class: `kb-mi${it.on ? " on" : ""}`,
            type: "button",
            role: "menuitem",
            style: `--c:${it.color}`,
            onclick: () => {
              closeMenu();
              pick(it.value);
            },
          },
          it.look ? av(it.look) : h("span", { class: "sw" }),
          it.label,
          it.on ? " ✓" : "",
        ),
      );
    }
    m.addEventListener("keydown", (e) => {
      const list = [...m.querySelectorAll(".kb-mi")],
        i = list.indexOf(document.activeElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        list[(i + 1) % list.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        list[(i - 1 + list.length) % list.length].focus();
      }
    });
    document.body.append(m);
    const r = anchor.getBoundingClientRect();
    const below = r.bottom + 4,
      room = innerHeight - m.offsetHeight - 8;
    m.style.top = `${Math.max(8, below > room && r.top - m.offsetHeight - 4 > 8 ? r.top - m.offsetHeight - 4 : Math.min(below, room))}px`;
    m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
    menu = m;
    (m.querySelector(".kb-mi.on") || m.querySelector(".kb-mi"))?.focus({ preventScroll: true });
  }
  document.addEventListener("mousedown", (e) => {
    if (menu && !menu.contains(e.target)) closeMenu();
  });
  window.addEventListener("scroll", () => closeMenu(), true);
  window.addEventListener("resize", () => closeMenu());

  // ---------- переходы между колонками ----------
  // Кратчайшая цепочка статусов по машине переходов воркера; через «отклонена» не ходим
  function route(from, to) {
    if (from === to) return [];
    const seen = new Set([from]);
    const queue = [[from]];
    while (queue.length) {
      const way = queue.shift();
      for (const nx of cfg.next?.[way[way.length - 1]] || []) {
        if (seen.has(nx) || nx === "rejected") continue;
        const next = [...way, nx];
        if (nx === to) return next.slice(1);
        seen.add(nx);
        queue.push(next);
      }
    }
    return null;
  }
  const recount = () =>
    root.querySelectorAll(".kb-col").forEach((col) => {
      const n = col.querySelector(".kb-count");
      if (n) n.textContent = String(col.querySelectorAll(".kb-card").length);
    });
  function showHere(id, colId) {
    const card = root.querySelector(`#t${id}`),
      list = root.querySelector(`.kb-col[data-col="${colId}"] .kb-list`);
    if (!card || !list || card.parentElement === list) return;
    list.querySelector(".kb-empty")?.remove();
    list.append(card);
    recount();
  }
  function moveTo(task, colId, quiet) {
    const col = cols.find((c) => c.id === colId);
    if (!task || !col || task.column === col.id) return Promise.resolve();
    const steps = route(task.status, col.drop);
    if (!steps) {
      toast(phrase("clientBoard.moveForbidden", { from: colName(task.column), to: col.name }), null, true);
      return Promise.resolve();
    }
    if (!quiet) showHere(task.id, col.id);
    const job = async () => {
      for (const s of steps) await send(urls.status(task.id, s));
      if (!quiet) toast(`${lbl(task)} → «${col.name}»`);
    };
    return quiet ? job() : go(job, task.id);
  }

  // ---------- действия над задачей ----------
  function quickPlan(task, patch, okMsg) {
    go(async () => {
      try {
        await send(urls.plan(task.id), form(patch));
        toast(okMsg);
      } catch (err) {
        openEditor(task, { patch, error: err.message });
      } // чаще всего не хватает полей плана — их спросит окно
    }, task.id);
  }
  function pickPriority(task, anchor) {
    openMenu(
      anchor,
      [1, 2, 3, 4].map((n) => ({
        label: `P${n} · ${cfg.prio[n].label}`,
        color: cfg.prio[n].color,
        on: n === task.priority,
        value: n,
      })),
      (n) => {
        if (cfg.prio[n].level === task.level) return;
        quickPlan(
          task,
          { level: cfg.prio[n].level },
          phrase("clientBoard.priorityChanged", { task: lbl(task), priority: `P${n} · ${cfg.prio[n].label}` }),
        );
      },
    );
  }
  function pickAssignee(task, anchor) {
    openMenu(
      anchor,
      [...roles.values()].map((r) => ({
        label: r.name,
        color: r.color,
        look: r,
        on: r.id === task.assignee,
        value: r.id,
      })),
      (id) => {
        if (id === task.assignee) return;
        quickPlan(
          task,
          { assignee: id },
          phrase("clientBoard.assigneeChanged", { task: lbl(task), name: roles.get(id)?.name || id }),
        );
      },
    );
  }
  function archiveTask(task, reason) {
    go(async () => {
      await send(urls.archive(task.id), form({ reason }));
      toast(phrase("clientBoard.archived", { task: lbl(task), reason }), () =>
        go(async () => {
          await send(urls.unarchive(task.id));
          toast(phrase("clientBoard.unarchived", { task: lbl(task) }));
        }, task.id),
      );
    });
  }
  function pickArchive(task, anchor) {
    openMenu(
      anchor,
      (cfg.reasons || []).map((r) => ({
        label: phrase("clientBoard.archiveReason", { reason: r }),
        color: "#8b949e",
        on: false,
        value: r,
      })),
      (r) => archiveTask(task, r),
    );
  }

  // ---------- ссылки и «@id» в тексте: адреса, «№N», «#id» — ссылки, «@id» известной роли — чип «аватарка + имя» ----------
  // Те же правила, что на странице треда (linkify в functions/_lib/board.mjs): только http(s), хвостовая пунктуация и непарная «)» в адрес
  // не входят, «PR #7» не ссылка, адрес почты не упоминание. В тексте остаётся то, что написано (по «@id» воркер будит роль); чужой текст
  // собирается только из DOM-узлов, разметкой не становится. Разбор — чистая функция между маркерами (её проверяет npm test).
  // <tokens>
  const LINK =
    /(?<![\p{L}\p{N}_])(https?:\/\/[^\s<>"]+)|(?<![\p{L}\p{N}_&#])(?<!\b(?:PRs?|pull requests?)\s*(?:#\d+\s*(?:,|;|и|and)\s*)*)#(\d{1,9})(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_.\/@-])@([a-z][a-z0-9_-]{0,30}[a-z0-9])(?![\p{L}\p{N}_-])|(?<![\p{L}\p{N}_])№\s?(\d{1,9})(?![\p{L}\p{N}_])/giu;
  function trimUrl(url) {
    let u = url;
    for (;;) {
      const last = u.slice(-1);
      if (/[.,;:!?»'*]/.test(last)) u = u.slice(0, -1);
      else if (last === ")" && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
      else break;
    }
    return u;
  }
  function tokens(text) {
    const src = String(text),
      out = [];
    let at = 0;
    for (const m of src.matchAll(LINK)) {
      let t,
        v,
        end = m.index + m[0].length;
      if (m[1]) {
        const u = trimUrl(m[1]);
        if (!/^https?:\/\/[^/?#]/i.test(u)) continue;
        t = "url";
        v = u;
        end = m.index + u.length;
      } else if (m[2]) {
        t = "id";
        v = m[2];
      } else if (m[3]) {
        t = "mention";
        v = m[3].toLowerCase();
      } else {
        t = "no";
        v = m[4];
      }
      if (m.index > at) out.push({ t: "text", v: src.slice(at, m.index) });
      out.push({ t, v, raw: src.slice(m.index, end) });
      at = end;
    }
    if (at < src.length) out.push({ t: "text", v: src.slice(at) });
    return out;
  }
  // </tokens>
  const mentionRoles = new Map((cfg.mentions || []).map((r) => [r.id, r]));
  const sameSite = (href) => {
    try {
      const u = new URL(href);
      return u.host === location.host && u.pathname.startsWith("/admin/");
    } catch {
      return false;
    }
  };
  function inline(text) {
    return tokens(text).map((k) => {
      if (k.t === "text") return document.createTextNode(k.v);
      if (k.t === "url")
        return h(
          "a",
          sameSite(k.v) ? { href: k.v } : { href: k.v, target: "_blank", rel: "noopener noreferrer" },
          k.raw,
        );
      if (k.t === "id") return h("a", { href: `${base}/${k.v}`, title: `#${k.v}` }, k.raw);
      if (k.t === "no") return h("a", { href: urls.task(k.v) }, k.raw);
      const r = mentionRoles.get(k.v);
      if (!r) return document.createTextNode(k.raw); // неизвестный id остаётся текстом
      return h(
        "a",
        {
          class: "tc",
          style: `--dc:${r.color || "#8b949e"}`,
          href: `/admin/team/staff/${encodeURIComponent(k.v)}/`,
          title: phrase("clientBoard.roleCardTitle", { id: k.v }),
        },
        av(r),
        h("span", { class: "tc-n" }, r.name || k.v),
      );
    });
  }

  // Аватарка автора ответа: его роль из «Штата» (человек без роли — админ), подпись без роли — серая плитка
  function avatarOf(n) {
    const r = mentionRoles.get(n.role) || (n.human ? mentionRoles.get("admin") : null);
    return r ? av(r) : guestAv(n.author);
  }

  // ---------- текст задачи и ответа: Markdown — разметкой (заголовки, списки, жирный, код, цитаты, ссылки, таблицы) ----------
  // Разбор — общий с сервером (/admin/md.js, window.tyomaMd): из него приходит дерево, а не разметка. Всё собирается из DOM-узлов и
  // textContent — чужой текст ни разу не становится разметкой; адрес ссылки разбор пропускает только http(s). Обычный текст в листах
  // идёт через inline(): адреса, «№N», «#id» и «@роль» работают, как раньше. Файл разбора не загрузился — текст как есть.
  function richText(text) {
    const md = window.tyomaMd;
    if (!md) return inline(text);
    const inl = (nodes, inLink) =>
      nodes.flatMap((n) => {
        if (n.t === "text") return inLink ? [document.createTextNode(n.v)] : inline(n.v);
        if (n.t === "code") return [h("code", { class: "md-c" }, n.v)];
        if (n.t === "a")
          return [
            h(
              "a",
              sameSite(n.href) ? { href: n.href } : { href: n.href, target: "_blank", rel: "noopener noreferrer" },
              inl(n.c, true),
            ),
          ];
        const tag = { b: "strong", i: "em", s: "del" }[n.t];
        return tag ? [h(tag, null, inl(n.c, inLink))] : [];
      });
    const block = (b) => {
      if (b.t === "p") return h("p", { class: "md-p" }, inl(b.c));
      if (b.t === "h") {
        const l = Math.min(Number(b.level) || 1, 6);
        return h(`h${Math.min(l + 2, 6)}`, { class: `md-h md-h${l}` }, inl(b.c));
      }
      if (b.t === "ul" || b.t === "ol")
        return h(
          b.t,
          { class: "md-list", start: b.t === "ol" && b.start !== 1 ? String(Number(b.start) || 1) : null },
          b.items.map((it) => h("li", null, inl(it.c), it.sub.map(block))),
        );
      if (b.t === "code")
        return h("div", { class: "scroll md-pre", tabindex: "0" }, h("pre", null, h("code", null, b.v)));
      if (b.t === "quote") return h("blockquote", { class: "md-quote" }, b.blocks.map(block));
      if (b.t === "table")
        return h(
          "div",
          { class: "scroll" },
          h(
            "table",
            { class: "kb-tbl" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                b.head.map((c) => h("th", null, inl(c))),
              ),
            ),
            h(
              "tbody",
              null,
              b.rows.map((r) =>
                h(
                  "tr",
                  null,
                  r.map((c) => h("td", null, inl(c))),
                ),
              ),
            ),
          ),
        );
      if (b.t === "hr") return h("hr", { class: "md-hr" });
      return null;
    };
    return md.parse(text).map(block);
  }

  // ---------- тред задачи в окне: последние ответы и форма ответа ----------
  // Тред — корень: у задачи, поставленной ответом в треде, это тред, где её поставили (thread в данных карточки). Ответы читаются тем же
  // адресом, что у страницы треда (.json), пишутся туда же, куда форма «Ответить» (/<id>/reply); чужой текст — только textContent.
  // В окне — последние три ответа, остальные по кнопке «Показать все»: тред из 30+ сообщений не должен прятать саму задачу.
  const PREVIEW = 3,
    LONG_REPLY = 700;
  function threadBlock(d) {
    const id = d.thread || d.id;
    // тред на странице: корень-задача — по номеру /task/<№>, иначе /<id>; читаем .json по id — тот же тред
    const threadUrl = d.thread_no ? urls.task(d.thread_no) : urls.thread(id),
      threadName = d.thread_no ? `№${d.thread_no}` : `#${id}`;
    const kinds = cfg.replyKinds || ["note", "report", "question"],
      names = cfg.kindNames || {};
    const list = h("ol", { class: "kb-replies", "aria-live": "polite" });
    const count = h("span", null, d.replies ? phrase("clientBoard.repliesCount", { count: d.replies }) : "");
    const text = h("textarea", {
      rows: "3",
      maxlength: "4000",
      placeholder: phrase("clientBoard.replyPlaceholder"),
      "aria-label": phrase("clientBoard.replyLabel"),
    });
    window.tyomaMention?.attach(text, () => cfg.mentions || []);
    const kind = chipPick({
      label: phrase("clientBoard.replyKind"),
      cls: "kb-kinds",
      value: kinds[0],
      options: kinds.map((k) => ({ value: k, text: names[k] || k })),
    });
    const btn = h("button", { class: "kb-save", type: "button" }, phrase("clientBoard.replySend"));
    const note = h("p", { class: "kb-err", role: "alert" });
    const showAll = h("button", { class: "linkbtn kb-showall", type: "button", hidden: true });
    let all = [],
      expanded = false;
    const when = (iso) => {
      try {
        return new Date(iso).toLocaleString(document.documentElement.lang, {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/Vienna",
        });
      } catch {
        return "";
      }
    };
    const item = (n) => {
      const long = String(n.text || "").length > LONG_REPLY,
        body = h("div", { class: `txt${long ? " clamp" : ""}` }, richText(n.text || ""));
      return h(
        "li",
        { class: n.human ? "me" : null, id: `kb-r${n.id}` },
        // номер — у задачи; ответ, который не задача, — ссылка «ответ» на якорь в треде (#341), тот же адрес, что на странице треда
        h(
          "div",
          { class: "who" },
          avatarOf(n),
          n.kind === "task"
            ? h(
                "a",
                { href: n.task_no ? urls.task(n.task_no) : urls.thread(n.id) },
                n.task_no ? `№${n.task_no}` : `#${n.id}`,
              )
            : h("a", { href: `${threadUrl}#r${n.id}` }, phrase("clientBoard.replyLink")),
          ` · ${names[n.kind] || n.kind} · ${n.author || "—"}${n.human ? ` ${phrase("clientBoard.human")}` : ""} · ${when(n.created_at)}`,
        ),
        body,
        long
          ? h(
              "button",
              {
                class: "linkbtn",
                type: "button",
                onclick: (e) => {
                  const open = body.classList.toggle("clamp");
                  e.currentTarget.textContent = open ? phrase("clientBoard.showFull") : phrase("clientBoard.collapse");
                },
              },
              phrase("clientBoard.showFull"),
            )
          : null,
      );
    };
    function paint(focusId) {
      const items = expanded || all.length <= PREVIEW ? all : all.slice(-PREVIEW);
      list.replaceChildren(...items.map(item));
      showAll.hidden = all.length <= PREVIEW;
      showAll.textContent = expanded
        ? phrase("clientBoard.showLatest")
        : phrase("clientBoard.showAll", { count: all.length });
      count.textContent = all.length
        ? phrase("clientBoard.repliesCount", { count: all.length })
        : phrase("clientBoard.repliesNone");
      if (focusId) list.querySelector(`#kb-r${focusId}`)?.scrollIntoView?.({ block: "nearest" });
    }
    showAll.addEventListener("click", () => {
      expanded = !expanded;
      paint();
    });
    async function load(focusId) {
      try {
        const res = await fetch(`${urls.thread(id)}.json`, {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        const data = await res.json();
        all = Array.isArray(data?.replies) ? data.replies : [];
        paint(focusId);
      } catch {
        count.textContent = phrase("clientBoard.repliesFailed");
      }
    }
    btn.addEventListener("click", async () => {
      note.textContent = "";
      const t = text.value.trim();
      if (t.length < 3) {
        note.textContent = phrase("clientBoard.replyShort");
        text.focus();
        return;
      }
      btn.disabled = true;
      try {
        const r = await send(urls.reply(id), form({ text: t, kind: kind.value }));
        text.value = "";
        toast(phrase("clientBoard.replySaved", { thread: threadName }));
        await load(r.id);
        refresh(d.id); // число ответов на карточке; окно и набранное в нём остаются
      } catch (ex) {
        note.textContent = ex.message || phrase("clientBoard.replyFailed");
      } finally {
        btn.disabled = false;
      }
    });
    load();
    const sec = h(
      "section",
      { class: "kb-thread", "aria-label": phrase("clientBoard.threadOf", { thread: threadName }) },
      h(
        "h3",
        null,
        id === d.id ? phrase("clientBoard.thread") : phrase("clientBoard.threadOf", { thread: threadName }),
        count,
        h("a", { href: threadUrl }, phrase("clientBoard.threadPage")),
      ),
      list,
      showAll,
      h("div", { class: "kb-reply" }, text, kind.el, btn),
      note,
    );
    sec.focusReply = () => text.focus({ preventScroll: true });
    return sec;
  }

  // ---------- окно задачи / новой задачи ----------
  // Одно окно справа: сверху — что за задача и что с ней делать (кнопки следующего шага), ниже — подробности и тред, в самом низу
  // под раскрывашкой — правка плана. Закрывается крестиком, Esc и щелчком по затемнению; всегда открывается сверху.
  let opener = null;
  const NOW_LABELS = cfg.stepLabels || {
    doing: phrase("clientBoard.stepDoing"),
    done: phrase("clientBoard.stepDone"),
    approved: phrase("clientBoard.stepApproved"),
    rejected: phrase("clientBoard.stepRejected"),
    open: phrase("clientBoard.stepOpen"),
  }; // один словарь с сервером (board.mjs → STEP_LABELS)
  const NOW_MAIN = { open: "done", doing: "done", done: "approved", rejected: "open", approved: "open" };
  function closeEditor() {
    overlay.hidden = true;
    overlay.replaceChildren();
    document.documentElement.classList.remove("kb-lock");
    opener?.focus?.({ preventScroll: true });
    opener = null;
  }
  // самые частые теги задач на доске — подсказка чипами в новой задаче
  function popularTags(limit = 8) {
    const n = new Map();
    for (const card of document.querySelectorAll(".kb-card"))
      for (const t of taskOf(card)?.tags || []) n.set(t, (n.get(t) || 0) + 1);
    return [...n]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ru"))
      .slice(0, limit)
      .map(([t]) => t);
  }
  function openEditor(task, hint) {
    closeMenu();
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const isNew = !task;
    // у новой задачи «Кому» по умолчанию — ceo (cfg.assignee считает сервер: defaultAssignee в kanban.mjs), выбор можно сменить
    const d = task || {
      title: "",
      details: "",
      expect: "",
      metric: "",
      estimate: "",
      due: "",
      start: "",
      level: "",
      priority: 3,
      column: "backlog",
      assignee: roles.has(cfg.assignee) ? cfg.assignee : "",
      tags: [],
      type: "",
      parent_no: "",
      related: [],
    };
    const patch = hint?.patch || {};
    const start = {
      assignee: d.assignee,
      level: d.level,
      expect: d.expect,
      due: d.due,
      start: d.start || "",
      metric: d.metric,
      estimate: d.estimate,
      column: d.column,
      type: d.type || "",
      parent_no: d.parent_no ? String(d.parent_no) : "",
      related: (d.related || []).join(", "),
    };
    const H = cfg.hints || {
      maxDueDays: 60,
      expect: 300,
      metric: 160,
      estimate: 20,
      estimatePattern: "\\d{1,2}([.,]\\d)? ?(прогон|прогона|прогонов|ч|мин)",
    };

    const fTitle = isNew
      ? h("input", { maxlength: "140", minlength: "3", placeholder: phrase("clientBoard.titlePlaceholder") })
      : null;
    const fDetails = isNew
      ? h("textarea", { rows: "3", maxlength: "3800", placeholder: phrase("clientBoard.detailsPlaceholder") })
      : null;
    if (fDetails) window.tyomaMention?.attach(fDetails, () => cfg.mentions || []);
    const fExpect = h("input", { maxlength: "300", placeholder: phrase("clientBoard.expectPlaceholder") });
    fExpect.value = patch.expect ?? d.expect;
    const known = roles.has(d.assignee) || !d.assignee;
    // Кому — чипы агентов по отделам: цвет и буква роли те же, что на карточках доски
    const byDept = new Map();
    for (const r of roles.values()) {
      const k = r.role || "";
      if (!byDept.has(k)) byDept.set(k, []);
      byDept.get(k).push(r);
    }
    const whoOptions = [
      ...(!known
        ? [
            { group: phrase("clientBoard.notOnStaff") },
            { value: d.assignee, text: phrase("clientBoard.notOnStaffWho", { id: d.assignee }) },
          ]
        : []),
      ...[...byDept].flatMap(([dept, list]) =>
        [
          dept ? { group: dept } : null,
          ...list.map((r) => ({
            value: r.id,
            text: r.name,
            color: r.color,
            look: r,
            title: `${r.name} · ${r.kind}${r.role ? `, ${r.role}` : ""}`,
          })),
        ].filter(Boolean),
      ),
    ];
    const fWho = chipPick({
      label: phrase("clientBoard.who"),
      options: whoOptions,
      value: patch.assignee ?? d.assignee,
      onchange: () => {
        err.textContent = "";
        planVisible();
      },
    });
    const levels = [1, 2, 3, 4].map((n) => ({
      value: cfg.prio[n].level,
      text: `P${n} · ${cfg.prio[n].label}`,
      color: cfg.prio[n].color,
    }));
    const baseLevel = d.level || (isNew ? "" : cfg.prio[d.priority].level);
    const fPrio = chipPick({
      label: phrase("clientBoard.priority"),
      value: patch.level ?? baseLevel,
      options: [...(isNew ? [{ value: "", text: phrase("clientBoard.priorityDefault") }] : []), ...levels],
    });
    const fCol = chipPick({
      label: phrase("clientBoard.column"),
      value: d.column,
      options: cols.map((c) => ({ value: c.id, text: c.name })),
    });
    // Начало работы, потом срок (решение Тёмы 26.11.2026: «логично начало работы ставить дефолтом сегодня а уже после сроки проверки»).
    // Начало: у новой задачи — сегодня; до этого дня задача не будит исполнителя, пусто или сегодня — будит сразу.
    const today = shiftDay(cfg.tomorrow, -1);
    // просто дата, без быстрых кнопок (Тёма: «начало работы просто число, без кнопок»)
    const fStart = h("input", { type: "date", class: "kb-date" });
    fStart.value = patch.start ?? (isNew ? today : d.start || "");
    // Срок: быстрые чипы считаются от начала работы (без начала или с прошедшим — от сегодня) и своя дата рядом; чипы и поле показывают одно и то же
    const DUE_STEPS = [0, 1, 3, 7, 14];
    const dmy = (day) =>
      String(day || "")
        .split("-")
        .reverse()
        .join("."); // один формат даты админки: 08.12.2026
    const daysFrom = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
    const dueFrom = () => (fStart.value && fStart.value > today ? fStart.value : today);
    const fDue = h("input", { type: "date", class: "kb-date", "aria-label": phrase("clientBoard.dueOwnDate") });
    fDue.value = patch.due ?? (isNew ? cfg.tomorrow || "" : d.due); // у новой задачи срок по умолчанию — завтра
    const dueChips = () => {
      const from = dueFrom(),
        later = from !== today;
      const names = later
        ? [
            phrase("clientBoard.dueAtStart"),
            phrase("clientBoard.dueDayAfter"),
            phrase("clientBoard.due3Days"),
            phrase("clientBoard.dueWeek"),
            phrase("clientBoard.due2Weeks"),
          ]
        : [
            phrase("clientBoard.dueToday"),
            phrase("clientBoard.dueTomorrow"),
            phrase("clientBoard.due3Days"),
            phrase("clientBoard.dueWeek"),
            phrase("clientBoard.due2Weeks"),
          ];
      const options = DUE_STEPS.map((n, i) => ({ value: shiftDay(from, n), text: names[i] })).filter((o) => o.value);
      return chipPick({
        label: phrase("clientBoard.due"),
        toggle: true,
        value: fDue.value,
        options,
        onchange: (v) => {
          fDue.value = v;
        },
      });
    };
    let fDueChips = dueChips();
    const dueRow = h("div", { class: "kb-chiprow" }, fDueChips.el, fDue);
    fDue.addEventListener("input", () => {
      fDueChips.value = fDue.value;
    });
    // сдвинули начало — срок, выбранный чипом («через неделю»), едет вместе с ним; своя дата остаётся как есть
    let lastFrom = dueFrom();
    function startMoved() {
      const from = dueFrom(),
        off = fDue.value ? daysFrom(lastFrom, fDue.value) : null;
      if (from === lastFrom) return;
      if (off != null && DUE_STEPS.includes(off) && fDueChips.value) fDue.value = shiftDay(from, off);
      lastFrom = from;
      const next = dueChips();
      dueRow.replaceChild(next.el, fDueChips.el);
      fDueChips = next;
    }
    fStart.addEventListener("input", startMoved);
    const fTags = isNew ? tagInput({ suggest: popularTags() }) : null;
    // «Что создаём»: задача — кому-то и со сроком; заметка, идея и вопрос — без плана (их принимает та же команда board_post)
    const fKind = isNew
      ? chipPick({
          label: phrase("clientBoard.kind"),
          value: "task",
          options: [
            { value: "task", text: phrase("clientBoard.kindTask") },
            ...(cfg.replyKinds || ["note", "idea", "question"])
              .filter((k) => k !== "report")
              .map((k) => ({ value: k, text: cfg.kindNames?.[k] || k })),
          ],
          onchange: () => planVisible(),
        })
      : null;
    // Структура: тип, родитель (эпик → задачи) и связи; подсказка — номера и названия задач, которые сейчас на доске
    const fType = chipPick({
      label: phrase("clientBoard.type"),
      value: d.type || "",
      options: cfg.types || [
        { value: "", text: phrase("clientBoard.typeTask") },
        { value: "epic", text: phrase("clientBoard.typeEpic") },
        { value: "defect", text: phrase("clientBoard.typeDefect") },
      ],
    });
    const known_tasks = [...root.querySelectorAll(".kb-card[data-task]")]
      .map((el) => {
        try {
          const t = JSON.parse(el.dataset.task);
          return t.no ? { no: t.no, title: t.title } : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    const taskList = h(
      "datalist",
      { id: "kb-tasks" },
      known_tasks.map((t) => h("option", { value: String(t.no) }, `№${t.no} ${t.title}`)),
    );
    const fParent = h("input", {
      inputmode: "numeric",
      maxlength: "9",
      list: "kb-tasks",
      placeholder: phrase("clientBoard.parentPlaceholder"),
    });
    fParent.value = d.parent_no ? String(d.parent_no) : "";
    const fRelated = h("input", { maxlength: "120", list: "kb-tasks", placeholder: "310, 338" });
    fRelated.value = (d.related || []).join(", ");
    const fMetric = h("input", { maxlength: "160", placeholder: phrase("clientBoard.metricPlaceholder") });
    fMetric.value = patch.metric ?? d.metric;
    const fEst = h("input", { maxlength: "20", placeholder: phrase("clientBoard.estimatePlaceholder") });
    fEst.value = patch.estimate ?? d.estimate;
    const estChips = chipPick({
      label: phrase("clientBoard.estimate"),
      toggle: true,
      value: fEst.value,
      options: ["5 мин", "15 мин", "30 мин", "1 ч", "2 ч", "3 ч"].map((v) => ({ value: v, text: v })),
      onchange: (v) => {
        fEst.value = v;
      },
    });
    fEst.addEventListener("input", () => {
      estChips.value = fEst.value.trim();
    });
    const err = h("p", { class: "kb-err", role: "alert" }, hint?.error || "");
    const thread = isNew ? null : threadBlock(d);
    const save = h(
      "button",
      { class: "kb-save", type: "submit" },
      isNew ? phrase("clientBoard.create") : phrase("clientBoard.save"),
    );
    const fld = (label, el, note) => h("label", { class: "kb-fld" }, h("span", null, label), el, note || null);
    const req = (text) => [text, " ", h("b", { class: "req", title: phrase("clientBoard.required") }, "*")];
    // ошибка — словами рядом с полем, до отправки: поле помечается, прежняя ошибка убирается
    const clearErrors = () => {
      for (const x of frm.querySelectorAll(".kb-ferr")) x.remove();
      for (const x of frm.querySelectorAll("[aria-invalid=true]")) x.removeAttribute("aria-invalid");
    };
    const fieldError = (el, msg) => {
      const box = el.closest(".kb-fld") || el.parentElement;
      el.setAttribute?.("aria-invalid", "true");
      box?.append(h("small", { class: "kb-ferr", role: "alert" }, msg));
      frm.querySelector(".kb-plan")?.setAttribute("open", "");
      frm
        .querySelector(".kb-struct")
        ?.toggleAttribute(
          "open",
          box?.closest(".kb-struct") != null || frm.querySelector(".kb-struct")?.hasAttribute("open"),
        );
      (el.focus ? el : box?.querySelector("input,button"))?.focus();
      return false;
    };

    // поля плана: у новой задачи — прямо в окне, у существующей — под раскрывашкой «Изменить»
    let wExpect, wWho, wPrio, wCol, wStart, wDue, wMetric, wEst, wOwner, wStruct;
    const planFields = [
      isNew ? fldGroup(phrase("clientBoard.kind"), fKind.el) : null,
      isNew ? fld(req(phrase("clientBoard.titleLabel")), fTitle) : null,
      isNew ? fld(phrase("clientBoard.detailsLabel"), fDetails) : null,
      (wExpect = fld(
        req(phrase("clientBoard.expect")),
        fExpect,
        h("small", { class: "kb-hint-n" }, phrase("clientBoard.expectMax", { max: H.expect })),
      )),
      (wWho = fldGroup(
        req(phrase("clientBoard.who")),
        fWho.el,
        !d.assignee && !isNew ? h("small", null, phrase("clientBoard.whoUnset")) : null,
      )),
      (wPrio = fldGroup(phrase("clientBoard.priority"), fPrio.el)),
      (wCol = fldGroup(phrase("clientBoard.column"), fCol.el)),
      (wStart = fld(
        phrase("clientBoard.start"),
        fStart,
        h("small", { class: "kb-hint-n" }, phrase("clientBoard.startHint")),
      )),
      (wDue = fldGroup(
        req(phrase("clientBoard.due")),
        dueRow,
        h("small", { class: "kb-hint-n" }, phrase("clientBoard.dueHint", { days: H.maxDueDays })),
      )),
      (wMetric = fld(
        phrase("clientBoard.metric"),
        fMetric,
        h("small", { class: "kb-hint-n" }, phrase("clientBoard.metricHint", { max: H.metric })),
      )),
      (wEst = fldGroup(
        phrase("clientBoard.estimate"),
        h("div", { class: "kb-chiprow" }, estChips.el, fEst),
        h("small", { class: "kb-hint-n" }, phrase("clientBoard.estimateHint")),
      )),
      (wOwner = h("small", { class: "muted" }, phrase("clientBoard.ownerHint"))),
      (wStruct = h(
        "details",
        { class: "kb-struct", open: !!(d.type || d.parent_no || (d.related || []).length) },
        h("summary", null, phrase("clientBoard.structure")),
        fldGroup(phrase("clientBoard.type"), fType.el),
        fld(
          phrase("clientBoard.parent"),
          fParent,
          h("small", { class: "kb-hint-n" }, phrase("clientBoard.parentHint")),
        ),
        fld(
          phrase("clientBoard.related"),
          fRelated,
          h("small", { class: "kb-hint-n" }, phrase("clientBoard.relatedHint")),
        ),
        taskList,
      )),
      isNew
        ? fldGroup(phrase("clientBoard.tags"), fTags.el)
        : d.tags.length
          ? h(
              "div",
              { class: "kb-fld" },
              h("span", null, phrase("clientBoard.tags")),
              h(
                "div",
                { class: "kb-chips" },
                d.tags.map((t) => h("span", { class: "kb-tg ro-tg" }, `#${t}`)),
              ),
            )
          : null,
    ];
    // что видно: у заметки, идеи и вопроса плана нет; задаче Тёме (владельцу) не нужны срок работнику, метрика и оценка
    const isOwner = (id) => roles.get(id)?.owner === true;
    function planVisible() {
      const isTask = !fKind || fKind.value === "task",
        own = isTask && isOwner(fWho.value);
      for (const w of [wExpect, wWho, wPrio, wCol, wStart, wDue, wStruct]) if (w) w.hidden = !isTask;
      for (const w of [wMetric, wEst]) if (w) w.hidden = !isTask || own;
      if (wOwner) wOwner.hidden = !own;
      save.textContent = !isNew
        ? phrase("clientBoard.save")
        : isTask
          ? phrase("clientBoard.create")
          : phrase("clientBoard.post");
    }

    // что делать дальше: кнопки переходов из машины воркера (cfg.moves), главный шаг — первым и цветным
    const steps = isNew
      ? []
      : (cfg.moves?.[d.status] || []).slice().sort((a, b) => (b === NOW_MAIN[d.status]) - (a === NOW_MAIN[d.status]));
    const nowBtns = steps.map((s, i) =>
      h(
        "button",
        {
          class: i === 0 ? "kb-save" : "kb-btn",
          type: "button",
          onclick: () => {
            closeEditor();
            go(async () => {
              await send(urls.status(d.id, s));
              toast(`${lbl(d)}: ${NOW_LABELS[s] || s}`);
            }, d.id);
          },
        },
        NOW_LABELS[s] || s,
      ),
    );
    const role = roles.get(d.assignee);
    const facts = isNew
      ? null
      : h(
          "div",
          { class: "kb-facts" },
          h("span", { class: "kb-st" }, `${colName(d.column)}`),
          role
            ? h(
                "span",
                { class: "tc kb-chip", style: `--dc:${role.color || "#8b949e"}` },
                av(role),
                h("span", { class: "tc-n" }, role.name),
              )
            : h("span", { class: "tc bad kb-chip" }, phrase("clientBoard.whoMissing")),
          h("span", { class: "kb-st mute" }, `P${d.priority} · ${cfg.prio[d.priority].label}`),
          d.start && d.start > today
            ? h(
                "span",
                {
                  class: "kb-st kb-sched",
                  title: phrase("clientBoard.startTitle"),
                },
                phrase("clientBoard.scheduled", { date: dmy(d.start) }),
              )
            : null,
          d.due ? h("span", { class: "kb-st mute" }, phrase("clientBoard.dueOn", { date: dmy(d.due) })) : null,
        );
    const longDetails = !isNew && d.details && d.details.length > 900;
    const detailsBox =
      !isNew && d.details ? h("div", { class: `ro${longDetails ? " kb-clamp" : ""}` }, richText(d.details)) : null;
    const body = h(
      "div",
      { class: "kb-mb" },
      isNew
        ? planFields
        : [
            h("p", { class: "kb-ttl" }, d.title),
            facts,
            d.expect
              ? h("div", { class: "kb-expect" }, h("b", null, phrase("clientBoard.expect")), inline(d.expect))
              : null,
            nowBtns.length
              ? h("div", { class: "kb-now", role: "group", "aria-label": phrase("clientBoard.nextStep") }, nowBtns)
              : null,
            detailsBox
              ? h(
                  "div",
                  { class: "kb-sec" },
                  h("h3", null, phrase("clientBoard.details")),
                  detailsBox,
                  longDetails
                    ? h(
                        "button",
                        {
                          class: "linkbtn",
                          type: "button",
                          onclick: (e) => {
                            const open = detailsBox.classList.toggle("kb-clamp");
                            e.currentTarget.textContent = open
                              ? phrase("clientBoard.showFull")
                              : phrase("clientBoard.collapse");
                          },
                        },
                        phrase("clientBoard.showFull"),
                      )
                    : null,
                )
              : null,
            thread,
            h(
              "details",
              { class: "kb-plan", open: !!hint?.error || !d.assignee || !known },
              h("summary", null, phrase("clientBoard.planEdit")),
              h("p", { class: "muted" }, phrase("clientBoard.planNote")),
              planFields,
            ),
          ],
    );
    const foot = h(
      "div",
      { class: "kb-mf" },
      err,
      h(
        "div",
        { class: "kb-mbtns" },
        isNew
          ? null
          : h(
              "button",
              {
                class: "linkbtn",
                type: "button",
                onclick: (e) =>
                  openMenu(
                    e.currentTarget,
                    (cfg.reasons || []).map((r) => ({
                      label: phrase("clientBoard.archiveReason", { reason: r }),
                      color: "#8b949e",
                      on: false,
                      value: r,
                    })),
                    (r) => {
                      closeEditor();
                      archiveTask(d, r);
                    },
                  ),
              },
              phrase("clientBoard.archive"),
            ),
        h(
          "button",
          { class: "kb-btn", type: "button", onclick: closeEditor },
          isNew ? phrase("clientBoard.cancel") : phrase("clientBoard.close"),
        ),
        save,
      ),
    );
    const closeX = h(
      "button",
      {
        class: "kb-x",
        type: "button",
        "aria-label": phrase("clientBoard.close"),
        title: phrase("clientBoard.closeEsc"),
        onclick: closeEditor,
      },
      "×",
    );

    const frm = h(
      "form",
      {
        class: "kb-modal",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": isNew ? phrase("clientBoard.newTask") : phrase("clientBoard.taskOf", { task: lbl(d) }),
        novalidate: true,
      },
      h(
        "div",
        { class: "kb-mh" },
        h(
          "div",
          null,
          h("h2", null, isNew ? phrase("clientBoard.newTask") : phrase("clientBoard.taskOf", { task: lbl(d) })),
          isNew
            ? null
            : h(
                "p",
                { class: "sub" },
                [
                  d.from ? phrase("clientBoard.from", { name: d.from }) : "",
                  d.thread_no && d.thread_no !== d.no ? phrase("clientBoard.inThread", { no: d.thread_no }) : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || null,
              ),
        ),
        closeX,
      ),
      body,
      foot,
    );

    frm.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return;
      const f = [...frm.querySelectorAll("input,select,textarea,button,a[href],summary")].filter(
        (x) => !x.disabled && x.offsetParent !== null,
      );
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) {
        e.preventDefault();
        f[f.length - 1].focus();
      } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
        e.preventDefault();
        f[0].focus();
      }
    });
    frm.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.textContent = "";
      const who = fWho.value;
      clearErrors();
      const isTask = !fKind || fKind.value === "task";
      if (isNew && fTitle.value.trim().length < 3) return fieldError(fTitle, phrase("clientBoard.titleShort"));
      if (isNew && !isTask) {
        // заметка, идея или вопрос: текст и теги, без плана
        save.disabled = true;
        try {
          const data = await enqueue(() =>
            send(
              urls.post,
              form({
                kind: fKind.value,
                title: fTitle.value.trim(),
                details: fDetails.value.trim() || null,
                tags: fTags.value || null,
              }),
            ),
          );
          toast(phrase("clientBoard.saved", { task: lblOf(data) }));
          closeEditor();
        } catch (ex) {
          err.textContent = ex.message || phrase("clientBoard.saveFailed");
          save.disabled = false;
        }
        return;
      }
      // правила плана — те же, что проверит сервер (cfg.hints), но словами у поля и до отправки
      const own = isOwner(who),
        maxDay = shiftDay(today, H.maxDueDays),
        touched = (k, v) => isNew || v !== (start[k] ?? "");
      if (!who) return fieldError(fWho, phrase("clientBoard.whoRequired"));
      if (!fExpect.value.trim()) return fieldError(fExpect, phrase("clientBoard.expectRequired"));
      if (fStart.value && fDue.value && fStart.value > fDue.value)
        return fieldError(fStart, phrase("clientBoard.startAfterDue"));
      if (!own && !fDue.value) return fieldError(fDue, phrase("clientBoard.dueRequired"));
      if (fDue.value && touched("due", fDue.value) && fDue.value < today)
        return fieldError(fDue, phrase("clientBoard.duePast"));
      if (fDue.value && touched("due", fDue.value) && maxDay && fDue.value > maxDay)
        return fieldError(
          fDue,
          phrase("clientBoard.dueTooFar", { days: H.maxDueDays, day: maxDay.slice(8, 10), month: maxDay.slice(5, 7) }),
        );
      if (!own && !fMetric.value.trim()) return fieldError(fMetric, phrase("clientBoard.metricRequired"));
      if (!own && !fEst.value.trim()) return fieldError(fEst, phrase("clientBoard.estimateRequired"));
      if (fEst.value.trim() && !new RegExp(`^${H.estimatePattern}$`).test(fEst.value.trim()))
        return fieldError(fEst, phrase("clientBoard.estimateFormat"));
      if (fParent.value.trim() && !/^\d{1,9}$/.test(fParent.value.trim()))
        return fieldError(fParent, phrase("clientBoard.parentFormat"));
      if (fRelated.value.trim() && !/^\d{1,9}(\s*,\s*\d{1,9})*$/.test(fRelated.value.trim()))
        return fieldError(fRelated, phrase("clientBoard.relatedFormat"));
      save.disabled = true;
      try {
        const col = cols.find((c) => c.id === fCol.value);
        if (isNew) {
          const data = await enqueue(async () => {
            const r = await send(
              urls.post,
              form({
                kind: "task",
                title: fTitle.value.trim(),
                details: fDetails.value.trim() || null,
                assignee: who,
                level: fPrio.value || null,
                due: fDue.value || null,
                start: fStart.value || null,
                expect: fExpect.value.trim() || null,
                metric: fMetric.value.trim() || null,
                estimate: fEst.value.trim() || null,
                tags: fTags.value || null,
                type: fType.value || null,
                parent_no: fParent.value.trim() || null,
                related: fRelated.value.trim() || null,
              }),
            );
            if (col && col.id !== "backlog")
              await moveTo({ id: r.id, status: "open", column: "backlog" }, col.id, true);
            return r;
          });
          toast(phrase("clientBoard.created", { task: lblOf(data) }));
        } else {
          const next = {
            assignee: who,
            level: fPrio.value,
            expect: fExpect.value.trim(),
            due: fDue.value,
            start: fStart.value,
            metric: fMetric.value.trim(),
            estimate: fEst.value.trim(),
            type: fType.value,
            parent_no: fParent.value.trim(),
            related: fRelated.value
              .trim()
              .split(/\s*,\s*/)
              .filter(Boolean)
              .join(", "),
          };
          const was = { ...start, level: baseLevel };
          const body = {};
          for (const [k, v] of Object.entries(next)) if (v !== (was[k] ?? "")) body[k] = v;
          await enqueue(async () => {
            if (Object.keys(body).length) await send(urls.plan(d.id), form(body));
            if (col && col.id !== d.column) await moveTo(d, col.id, true);
          }, d.id);
          toast(phrase("clientBoard.taskSaved", { task: lbl(d) }));
        }
        closeEditor();
      } catch (ex) {
        err.textContent = ex.message || phrase("clientBoard.saveFailed");
        save.disabled = false;
      }
    });
    overlay.replaceChildren(frm);
    planVisible();
    overlay.hidden = false;
    document.documentElement.classList.add("kb-lock");
    body.scrollTop = 0;
    // фокус — на главный шаг (или на поле, которое надо заполнить), без прокрутки: окно всегда открывается сверху
    const first = isNew
      ? fTitle
      : !d.assignee || !known
        ? fWho
        : hint?.thread
          ? null
          : frm.querySelector(".kb-now button") || closeX;
    first?.focus({ preventScroll: true });
    if (hint?.thread && thread) {
      thread.scrollIntoView({ block: "start" });
      thread.focusReply();
    }
  }
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) closeEditor();
  });
  if (newBtn) {
    newBtn.hidden = false;
    newBtn.addEventListener("click", () => openEditor(null));
  }
  // «+ Создать → Задача» из шапки админки ведёт сюда с ?new=1: окно открывается сразу, параметр из адреса убирается
  if (new URLSearchParams(location.search).get("new") === "1") {
    const u = new URL(location.href);
    u.searchParams.delete("new");
    history.replaceState(null, "", u.pathname + u.search);
    document.querySelector("details.kb-new")?.removeAttribute("open");
    openEditor(null);
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (menu) closeMenu(true);
    else if (!overlay.hidden) closeEditor();
  });

  // ---------- клики по доске ----------
  root.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    const f = el.closest(".kb-f");
    if (f) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      e.preventDefault();
      history.replaceState(null, "", f.getAttribute("href"));
      refresh();
      return;
    }
    const card = el.closest(".kb-card");
    const task = card && taskOf(card);
    if (!task) return;
    if (el.closest(".kb-more-btn")) {
      e.preventDefault();
      const anchor = el.closest(".kb-more-btn");
      openMenu(
        anchor,
        [
          ["edit", phrase("clientBoard.menuEdit")],
          ["prio", phrase("clientBoard.menuPriority")],
          ["who", phrase("clientBoard.menuWho")],
          ["arch", phrase("clientBoard.menuArchive")],
        ].map(([value, label]) => ({ label, color: "#8b949e", on: false, value })),
        (v) => {
          if (v === "edit") openEditor(task);
          else if (v === "prio") pickPriority(task, anchor);
          else if (v === "who") pickAssignee(task, anchor);
          else pickArchive(task, anchor);
        },
      );
    } else if (el.closest('[data-open="thread"]')) {
      e.preventDefault();
      openEditor(task, { thread: true });
    } else if (el.closest(".kb-prio")) {
      e.preventDefault();
      pickPriority(task, el.closest(".kb-prio"));
    } else if (el.closest(".kb-who > summary")) {
      e.preventDefault();
      pickAssignee(task, el.closest("summary"));
    } else if (el.closest(".kb-arch > summary")) {
      e.preventDefault();
      pickArchive(task, el.closest("summary"));
    } else if (el.closest(".kb-title")) openEditor(task);
  });

  // ---------- перетаскивание ----------
  let over = null;
  const clearOver = () => {
    over?.classList.remove("over");
    over = null;
  };
  root.addEventListener("dragstart", (e) => {
    const card = e.target instanceof Element ? e.target.closest(".kb-card") : null;
    if (!card) return;
    closeMenu();
    dragged = card;
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData("text/plain", card.dataset.id);
    } catch {
      /* не страшно */
    }
    requestAnimationFrame(() => card.classList.add("drag"));
  });
  root.addEventListener("dragend", () => {
    dragged = null;
    clearOver();
    root.querySelectorAll(".kb-card.drag").forEach((x) => x.classList.remove("drag"));
    if (stale) {
      stale = false;
      refresh();
    }
  });
  root.addEventListener("dragover", (e) => {
    const col = dragged && e.target instanceof Element ? e.target.closest(".kb-col") : null;
    if (!col) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (over !== col) {
      clearOver();
      col.classList.add("over");
      over = col;
    }
  });
  root.addEventListener("focusout", (e) => {
    const from = e.target instanceof Element ? e.target.closest(".kb-search") : null;
    if (stale && from && !(e.relatedTarget instanceof Element && from.contains(e.relatedTarget))) {
      stale = false;
      refresh();
    }
  });
  root.addEventListener("dragleave", (e) => {
    if (!root.contains(e.relatedTarget)) clearOver();
  });
  root.addEventListener("drop", (e) => {
    const col = dragged && e.target instanceof Element ? e.target.closest(".kb-col") : null;
    if (!col) return;
    e.preventDefault();
    const card = dragged;
    dragged = null;
    clearOver();
    card.classList.remove("drag");
    moveTo(taskOf(card), col.dataset.col);
    if (stale) {
      stale = false;
      refresh();
    }
  });

  // ---------- клавиши: Enter/e — править, a — в архив, стрелки — навигация, Shift+← → — в соседнюю колонку ----------
  root.addEventListener("keydown", (e) => {
    const card = e.target;
    if (!(card instanceof HTMLElement) || !card.classList.contains("kb-card")) return;
    const task = taskOf(card);
    if (!task) return;
    const k = e.key;
    if (k === "Enter" || k === "e") {
      e.preventDefault();
      openEditor(task);
    } else if (k === "a") {
      e.preventDefault();
      // the first reason is «done» in the page's language (ARCHIVE_REASONS of functions/_lib/board.mjs)
      if (task.status === "approved") archiveTask(task, (cfg.reasons || [])[0]);
      else pickArchive(task, card);
    } else if (k === "ArrowUp" || k === "ArrowDown") {
      e.preventDefault();
      const sib = k === "ArrowUp" ? card.previousElementSibling : card.nextElementSibling;
      if (sib?.classList.contains("kb-card")) sib.focus();
    } else if (k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault();
      const dir = k === "ArrowRight" ? 1 : -1;
      if (e.shiftKey) {
        const next = cols[cols.findIndex((c) => c.id === task.column) + dir];
        if (next) moveTo(task, next.id);
        return;
      }
      const all = [...root.querySelectorAll(".kb-col")];
      for (let j = all.indexOf(card.closest(".kb-col")) + dir; j >= 0 && j < all.length; j += dir) {
        const c = all[j].querySelector(".kb-card");
        if (c) {
          c.focus();
          break;
        }
      }
    }
  });

  // ---------- формы доски (кнопки на карточках, всё принятое в архив, форма новой задачи без окна) ----------
  document.addEventListener("submit", (e) => {
    const f = e.target;
    if (!(f instanceof HTMLFormElement) || !f.hasAttribute("data-kb")) return;
    e.preventDefault();
    const action = f.action,
      body = new URLSearchParams(new FormData(f)).toString();
    go(async () => {
      const data = await send(action, body);
      if (/\/archive-done/.test(action)) {
        const ids = data.ids || [];
        toast(
          phrase("clientBoard.archivedDone", { archived: data.archived, total: data.total }),
          ids.length
            ? () =>
                go(async () => {
                  for (const id of ids) await send(urls.unarchive(id));
                  toast(phrase("clientBoard.restored", { count: ids.length }));
                })
            : null,
        );
      } else if (/\/status\//.test(action)) toast(phrase("clientBoard.moved", { task: lblOf(data) }));
      else if (/\/unarchive/.test(action)) toast(phrase("clientBoard.unarchivedFrom", { task: lblOf(data) }));
      else if (/\/archive/.test(action)) toast(phrase("clientBoard.inArchive", { task: lblOf(data) }));
      else if (/\/plan/.test(action)) toast(phrase("clientBoard.planUpdated", { task: lblOf(data) }));
      else toast(phrase("clientBoard.saved", { task: lblOf(data) }));
      if (f.hasAttribute("data-reset")) {
        f.reset();
        f.closest("details")?.removeAttribute("open");
      }
    });
  });

  // Агенты работают, пока страница открыта: при возвращении на вкладку подтягиваем свежее, если давно не обновляли
  const wake = () => {
    if (!document.hidden && Date.now() - last > 30_000 && !pending && !dragged && !menu && overlay.hidden) refresh();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
})();
