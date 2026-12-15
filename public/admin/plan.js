// «Контент-план» (/admin/content/plan/, functions/_lib/plan-page.mjs): удобства поверх формы листа. Без скрипта страница работает
// целиком: радио-кружки, поле «Новая бумажка», «Приклеить в…» отправляются одной кнопкой «Сохранить» (она видна только без скрипта). Скрипт добавляет:
// закрашивание кружков нажатием (нажал на закрашенный последний — снял), счёт энергии недели вживую, бумажку в кучу по Enter;
// карточки (темы) тасуются только перетаскиванием за точки (решение Тёмы 11.12.2026: «переложить — просто перетаскиванием»; мышью —
// родное перетаскивание браузера, пальцем и пером — своё на указателях, с прокруткой у края экрана): бумажку — приклеить в ячейку
// (занятая ячейка отдаёт своё в кучу — тема не пропадает) и переставить в куче; тему ячейки — поменять местами с другой ячейкой или
// отложить в кучу. Кнопки «Приклеить в…», «Переложить в…», «отложить» со скриптом спрятаны с глаз (остаются для клавиатуры и
// программ экрана — открываются в фокусе, а без скрипта работают как были). Кружки остаются на ячейке, как на бумажном листе:
// двигается тема, не стоимость видео. «убрать» — выбросить бумажку. Любая правка остаётся в полях
// формы; сохраняет их сам этот же скрипт — кнопки «Сохранить» нет (решение Тёмы 11.12.2026), см. «Автосохранение» ниже.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const form = document.querySelector("form[data-plan]");
  if (!form) return;
  const BUDGET = 3;
  form.classList.add("plan-dnd"); // со скриптом «Приклеить в…», «Переложить в…» и «отложить» прячутся: тасуем перетаскиванием (admin.css)
  const $ = (sel, root = form) => root.querySelector(sel);
  const $$ = (sel, root = form) => [...root.querySelectorAll(sel)];
  const list = $("[data-plan-notes]"),
    tpl = $("#plan-note-tpl"),
    none = $("[data-plan-none]"),
    count = $("[data-plan-count]"),
    order = $("[name=pile_order]");
  // общий скрипт оболочки следит за полями по событию input: программные правки сообщаем ему сами
  const touch = (el) => el.dispatchEvent(new Event("input", { bubbles: true }));
  const cell = (key) => $(`[data-cell="${key}"]`);
  const textOf = (c) => $("textarea", c);

  // ---------- кружки энергии ----------
  const level = (fs) => Number($("input:checked", fs)?.value || 0);
  function sums() {
    for (const week of $$("[data-week]")) {
      const total = $$(".plan-e", week).reduce((n, fs) => n + level(fs), 0),
        chip = $("[data-plan-sum]", week);
      if (!chip) continue;
      chip.textContent = phrase("clientPlan.energy", { total, budget: BUDGET });
      chip.className = `st ${total > BUDGET ? "warn" : total === 0 ? "off" : "ok"}`;
      chip.title =
        total > BUDGET
          ? phrase("clientPlan.overBudget", { budget: BUDGET })
          : phrase("clientPlan.budget", { budget: BUDGET });
    }
  }
  form.addEventListener("click", (e) => {
    const lab = e.target instanceof Element ? e.target.closest(".plan-e label") : null;
    if (!lab) return;
    // нажатие на кружок k делает энергию k; нажатие на кружок, которым уже закончилась энергия, снимает его
    e.preventDefault();
    const fs = lab.closest(".plan-e"),
      k = Number(lab.dataset.k),
      to = level(fs) === k ? k - 1 : k,
      radio = $(`input[value="${to}"]`, fs);
    if (radio && !radio.checked) {
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  form.addEventListener("change", (e) => {
    if (e.target instanceof Element && e.target.closest(".plan-e")) sums();
  });

  // ---------- куча бумажек ----------
  const notes = () => $$("[data-plan-note]", list).filter((li) => !li.hidden);
  // порядок бумажек — скрытое поле формы: перестановка не меняет ни одного текста, и без него страница не узнала бы о правке
  function syncOrder(announce = true) {
    if (!order) return;
    order.value = notes()
      .map((li) => $("[name=pile_id]", li)?.value || "+")
      .join(",");
    if (announce) touch(order);
  }
  function refreshPile() {
    const n = notes().length;
    if (count) count.textContent = String(n);
    if (none) none.hidden = n > 0;
  }
  // at — куда встать: бумажка (перед ней), "end" (в конец кучи) или по умолчанию наверх
  function addNote(text, at = "top") {
    const li = tpl.content.firstElementChild.cloneNode(true);
    $("textarea", li).value = text;
    $("[data-plan-drop]", li).hidden = false;
    if (at instanceof Element && at.parentNode === list) list.insertBefore(li, at);
    else if (at === "end") list.append(li);
    else list.prepend(li);
    touch($("textarea", li));
    refreshPile();
    syncOrder();
    return li;
  }
  // убранная бумажка остаётся в форме с пустым текстом и спрятана: пустой текст сервер считает «убрать», а форма видит изменение
  function takeOut(li) {
    const ta = $("textarea", li);
    ta.value = "";
    touch(ta);
    li.hidden = true;
    refreshPile();
    syncOrder();
  }
  // бумажка → ячейка: что было в ячейке, возвращается в кучу новой бумажкой
  function stick(li, key) {
    const target = textOf(cell(key) || document.createElement("div")),
      text = $("textarea", li).value.trim();
    if (!target || !text) return;
    const old = target.value.trim();
    target.value = text;
    touch(target);
    takeOut(li);
    if (old) addNote(old);
    syncCells();
    target.focus();
  }
  // ячейка → куча («отложить»)
  function setAside(key, at = "top") {
    const ta = textOf(cell(key) || document.createElement("div")),
      text = ta?.value.trim();
    if (!ta || !text) return;
    ta.value = "";
    touch(ta);
    addNote(text, at);
    syncCells();
  }
  // ячейка ↔ ячейка: темы меняются местами (в пустую — просто переезжает); кружки остаются на своих местах
  function swapCells(a, b) {
    const ta = cell(a) && textOf(cell(a)),
      tb = cell(b) && textOf(cell(b));
    if (!ta || !tb || ta === tb) return;
    [ta.value, tb.value] = [tb.value, ta.value];
    touch(ta);
    touch(tb);
    syncCells();
    tb.focus();
  }
  // у ячейки без темы нет ни «отложить», ни «Переложить в…», ни ручки: двигать нечего
  function syncCells() {
    for (const c of $$("[data-cell]")) {
      const has = !!textOf(c).value.trim();
      for (const el of $$("[data-plan-unstick], [data-plan-moveto], [data-plan-cellgrip]", c)) el.hidden = !has;
    }
  }

  const input = $("#pile-new");
  if (input)
    input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      const text = input.value.trim();
      if (text) {
        addNote(text);
        input.value = "";
      }
    });
  form.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    const drop = el.closest("[data-plan-drop]"),
      un = el.closest("[data-plan-unstick]");
    if (drop) takeOut(drop.closest("[data-plan-note]"));
    if (un) setAside(un.closest("[data-cell]").dataset.cell);
  });
  form.addEventListener("change", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    const sel = el?.closest("select[name=pile_to]"),
      mv = el?.closest("select[data-plan-moveto]");
    if (sel?.value) {
      const li = sel.closest("[data-plan-note]"),
        key = sel.value;
      sel.value = "";
      if (li) stick(li, key);
    }
    if (mv?.value) {
      const from = mv.closest("[data-cell]").dataset.cell,
        to = mv.value;
      mv.value = "";
      swapCells(from, to);
    }
  });
  form.addEventListener("input", (e) => {
    if (e.target instanceof Element && e.target.closest("textarea.plan-lines")) syncCells();
  });

  // ---------- перетаскивание за точки ----------
  // бумажка → ячейка (приклеить) · бумажка → бумажка (переставить) · ячейка → ячейка (поменять темы) · ячейка → куча (отложить)
  let drag = null; // { kind: "note", li } или { kind: "cell", key }
  const marks = () => {
    for (const el of $$(".over, .before, .after")) el.classList.remove("over", "before", "after");
  };
  // что тянут: бумажка или тема ячейки — по ручке, с которой начали
  function grabbed(el) {
    const ng = el?.closest("[data-plan-grip]"),
      cg = el?.closest("[data-plan-cellgrip]");
    if (ng) return { kind: "note", li: ng.closest("[data-plan-note]") };
    if (cg) return { kind: "cell", key: cg.closest("[data-cell]").dataset.cell };
    return null;
  }
  const source = (d) => (d.kind === "note" ? d.li : cell(d.key));
  // куда упадёт: действие и цель по месту под указателем (элемент и высота); null — сюда нельзя
  function aim(target, y) {
    const el = drag && target instanceof Element ? target : null;
    if (!el) return null;
    const c = el.closest("[data-cell]"),
      n = el.closest("[data-plan-note]"),
      pile = el.closest(".plan-pile");
    if (c) return drag.kind === "note" ? { act: "stick", c } : drag.key === c.dataset.cell ? null : { act: "swap", c };
    if (n && !n.hidden) {
      if (drag.kind === "note" && drag.li === n) return null;
      const r = n.getBoundingClientRect(),
        after = y > r.top + r.height / 2;
      return { act: drag.kind === "note" ? "reorder" : "aside", n, after };
    }
    if (pile && drag.kind === "cell") return { act: "aside", pile };
    return null;
  }
  function show(to) {
    marks();
    if (!to) return;
    if (to.c) to.c.classList.add("over");
    else if (to.n) to.n.classList.add(to.after ? "after" : "before");
    else to.pile.classList.add("over");
  }
  function drop(to, from) {
    if (!to || !from) return;
    if (to.act === "stick") stick(from.li, to.c.dataset.cell);
    else if (to.act === "swap") swapCells(from.key, to.c.dataset.cell);
    else if (to.act === "reorder") {
      if (to.after) to.n.after(from.li);
      else to.n.before(from.li);
      syncOrder();
    } else if (to.act === "aside")
      setAside(from.key, to.n ? (to.after ? to.n.nextElementSibling || "end" : to.n) : "top");
  }
  function release() {
    for (const el of $$(".drag")) el.classList.remove("drag");
    marks();
    drag = null;
  }

  // мышью — родное перетаскивание браузера
  let finger = null; // идёт перетаскивание пальцем: { id, grip, x, y, ghost, timer }
  form.addEventListener("dragstart", (e) => {
    const g = !finger && grabbed(e.target instanceof Element ? e.target : null);
    if (!g) {
      if (finger) e.preventDefault();
      return;
    }
    drag = g;
    source(drag).classList.add("drag");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", $("textarea", source(drag)).value);
  });
  form.addEventListener("dragend", release);
  form.addEventListener("dragover", (e) => {
    const to = aim(e.target, e.clientY);
    show(to);
    if (!to) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  });
  form.addEventListener("dragleave", (e) => {
    if (!form.contains(e.relatedTarget)) marks();
  });
  form.addEventListener("drop", (e) => {
    const to = aim(e.target, e.clientY),
      from = drag;
    marks();
    if (!to || !from) return;
    e.preventDefault();
    drop(to, from);
  });

  // пальцем и пером — свои указатели: на телефоне родное перетаскивание начинается долгим нажатием и не прокручивает страницу, а
  // ручка мелкая. Ручка не даёт странице прокручиваться (touch-action), у края экрана страница едет сама
  const EDGE = 72; // у края экрана на такую ширину страница едет сама: чем ближе к краю, тем быстрее
  function over() {
    const el = document.elementFromPoint(finger.x, finger.y);
    show(el && form.contains(el) ? aim(el, finger.y) : null);
  }
  function tick() {
    if (!finger) return;
    const y = finger.y,
      top = EDGE - y,
      bottom = y - (window.innerHeight - EDGE),
      depth = Math.min(1, Math.max(top, bottom) / EDGE);
    if (depth > 0) {
      window.scrollBy(0, (top > 0 ? -1 : 1) * Math.round(6 + 24 * depth));
      over();
    }
    finger.timer = requestAnimationFrame(tick);
  }
  function place() {
    finger.ghost.style.transform = `translate(${finger.x + 12}px, ${finger.y + 12}px)`;
  }
  function finish(ok) {
    if (!finger) return;
    cancelAnimationFrame(finger.timer);
    const f = finger,
      el = document.elementFromPoint(f.x, f.y),
      to = ok && el && form.contains(el) ? aim(el, f.y) : null,
      from = drag;
    finger = null;
    f.ghost.remove();
    f.grip.draggable = true;
    try {
      f.grip.releasePointerCapture(f.id);
    } catch {
      /* ручка уже отпущена */
    }
    marks();
    release();
    if (to && from) drop(to, from);
  }
  form.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || !e.isPrimary || finger) return;
    const el = e.target instanceof Element ? e.target : null,
      g = grabbed(el),
      grip = el?.closest("[data-plan-grip], [data-plan-cellgrip]");
    if (!g || !grip) return;
    drag = g;
    const src = source(g),
      ghost = document.createElement("div");
    src.classList.add("drag");
    ghost.className = "plan-ghost";
    ghost.textContent = ($("textarea", src).value.trim() || "…").slice(0, 60);
    document.body.append(ghost);
    grip.draggable = false; // родное перетаскивание не нужно: мешало бы указателям
    grip.setPointerCapture(e.pointerId);
    finger = { id: e.pointerId, grip, x: e.clientX, y: e.clientY, ghost, timer: 0 };
    place();
    finger.timer = requestAnimationFrame(tick);
    e.preventDefault();
  });
  form.addEventListener("pointermove", (e) => {
    if (!finger || e.pointerId !== finger.id) return;
    finger.x = e.clientX;
    finger.y = e.clientY;
    place();
    over();
    e.preventDefault();
  });
  form.addEventListener("pointerup", (e) => {
    if (finger && e.pointerId === finger.id) finish(true);
  });
  form.addEventListener("pointercancel", (e) => {
    if (finger && e.pointerId === finger.id) finish(false);
  });
  form.addEventListener("lostpointercapture", (e) => {
    if (finger && e.pointerId === finger.id) finish(false);
  });

  // ---------- автосохранение ----------
  // Кнопки «Сохранить» нет: правка уходит на сервер сама — через 0,8 с после паузы в наборе, через 0,2 с после нажатия на кружок, дату или
  // перетаскивания; при уходе со страницы и перед переходом по ссылке или другой форме страницы — сразу. Тело то же, что у кнопки без
  // скрипта (форма целиком, кроме поля «Новая бумажка»: оно уходит по Enter и когда из него ушли), ответ — короткий JSON (?json=1):
  // версия плана и куча с id — следующая правка идёт от них. Одновременно в пути одна правка, остальные ждут и уходят одной.
  // Другое окно успело изменить план (409) — автосохранение останавливается и просит обновить страницу: затереть чужую правку нельзя.
  const status = $("[data-plan-status]"),
    revField = $("[name=rev]");
  let timer = 0,
    dirty = false,
    sending = null,
    stopped = false,
    failed = false,
    hush = 0;
  // fade: a "saved" note hides itself after a moment
  function say(text, tone = "", fade = false) {
    if (!status) return;
    clearTimeout(hush);
    status.textContent = text;
    status.className = `plan-status${tone ? ` ${tone}` : ""}`;
    status.hidden = !text;
    if (text && !tone && fade)
      hush = setTimeout(() => {
        status.hidden = true;
      }, 2500);
  }
  function stop(text) {
    stopped = true;
    status.textContent = "";
    status.append(
      `${text} `,
      Object.assign(document.createElement("button"), {
        type: "button",
        className: "ghost",
        textContent: phrase("clientPlan.reload"),
        onclick: () => location.reload(),
      }),
    );
    status.className = "plan-status bad";
    status.hidden = false;
  }
  function schedule(ms) {
    if (stopped) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(flush, ms);
  }
  // что ушло в этой правке: бумажки с текстом по порядку — им придут id; убранные (скрытые, пустые) — их можно выкинуть из формы
  function sentNotes() {
    return $$("[data-plan-note]", list).filter((li) => !li.hidden && $("textarea", li).value.trim());
  }
  function applyReply(r, sent) {
    if (revField && Number.isInteger(r.rev)) revField.value = String(r.rev);
    if (Array.isArray(r.pile))
      sent.forEach((li, i) => {
        const hid = $("[name=pile_id]", li),
          n = r.pile[i];
        if (hid && n) hid.value = n.id;
      });
    for (const li of $$("[data-plan-note]", list))
      if (li.hidden && !$("textarea", li).value.trim() && !sent.includes(li)) li.remove();
    syncOrder(false);
  }
  async function flush() {
    clearTimeout(timer);
    if (stopped || !dirty) return;
    if (sending) return sending; // ждём ответа; по его приходу, если правки были, уйдёт следующая
    dirty = false;
    say(phrase("clientPlan.saving"), "busy");
    const body = new URLSearchParams(new FormData(form)),
      sent = sentNotes();
    body.delete("pile_new");
    sending = (async () => {
      try {
        const res = await fetch(`${form.action}?json=1`, {
          method: "POST",
          credentials: "same-origin",
          keepalive: true,
          headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
          body,
        });
        let r = null;
        try {
          r = await res.json();
        } catch {
          /* не JSON — ниже ошибка по коду */
        }
        if (res.status === 409 || r?.conflict) return stop(phrase("clientPlan.conflict"));
        if (!res.ok || !r || r.ok === false)
          throw new Error(r?.error || phrase("clientPlan.code", { status: res.status }));
        failed = false;
        applyReply(r, sent);
        say(
          dirty
            ? phrase("clientPlan.saving")
            : phrase("clientPlan.saved", {
                time: new Date().toLocaleTimeString(document.documentElement.lang, {
                  hour: "2-digit",
                  minute: "2-digit",
                }),
              }),
          dirty ? "busy" : "",
          !dirty,
        );
      } catch (e) {
        failed = true;
        dirty = true;
        say(phrase("clientPlan.failed", { error: e.message || phrase("clientPlan.noNet") }), "bad");
        timer = setTimeout(flush, 5000);
      } finally {
        sending = null;
        if (dirty && !stopped && !failed) timer = setTimeout(flush, 200);
      }
    })();
    return sending;
  }
  // что набирают — ждём паузы; что нажали, выбрали или перетащили — почти сразу
  form.addEventListener("input", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el || el.matches("#pile-new")) return;
    schedule(el.matches("textarea, input[type=text]:not([name=pile_order]), input[type=date]") ? 800 : 200);
  });
  form.addEventListener("change", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    if (el.matches("#pile-new")) {
      const t = el.value.trim();
      if (t) {
        addNote(t);
        el.value = "";
      }
      return;
    } // ушли из поля «Новая бумажка» — тема не пропадёт
    if (!el.matches("select[name=pile_to], select[data-plan-moveto]")) schedule(200);
  });
  // Enter в «Надписи» и «Цели» отправил бы форму; вместо этого сохраняем на месте
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    schedule(0);
  });
  // уходим: ссылки и другие формы страницы (новый лист, архив) ждут, пока правка дойдёт
  const settle = () => {
    if (!dirty && !sending) return null;
    return (async () => {
      for (let i = 0; i < 5 && (dirty || sending) && !stopped && !failed; i++) await flush();
    })();
  };
  document.addEventListener("click", (e) => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (
      !a ||
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey ||
      a.target ||
      a.hasAttribute("download") ||
      a.getAttribute("href").startsWith("#")
    )
      return;
    const wait = settle();
    if (!wait) return;
    e.preventDefault();
    wait.finally(() => {
      location.href = a.href;
    });
  });
  document.addEventListener(
    "submit",
    (e) => {
      const f = e.target;
      if (!(f instanceof HTMLFormElement) || f === form || f.dataset.settled) return;
      const wait = settle();
      if (!wait) return;
      e.preventDefault();
      wait.finally(() => {
        f.dataset.settled = "1";
        f.requestSubmit ? f.requestSubmit() : f.submit();
      });
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") settle();
  });
  window.addEventListener("pagehide", settle);
  window.addEventListener("beforeunload", (e) => {
    if (failed || stopped) {
      e.preventDefault();
      e.returnValue = "";
    }
  }); // не сохранилось — спросим, прежде чем уйти
  if (status) {
    status.hidden = true;
  }

  // ---------- якорь «+ Создать → Бумажка» ----------
  if (location.hash === "#pile-new" && input) input.focus();

  // кнопки «убрать» и ручки работают только со скриптом — без него их нет
  for (const b of $$("[data-plan-drop]")) b.hidden = false;
  syncCells();
  sums();
  refreshPile();
  syncOrder(false);
})();
