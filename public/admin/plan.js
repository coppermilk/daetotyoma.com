// «Контент-план» (/admin/content/plan/, functions/_lib/plan-page.mjs): удобства поверх формы листа. Без скрипта страница работает
// целиком: радио-кружки, поле «Новая бумажка», «Приклеить в…» отправляются одной кнопкой «Сохранить». Скрипт добавляет:
// закрашивание кружков нажатием (нажал на закрашенный последний — снял), счёт энергии недели вживую, бумажку в кучу по Enter;
// карточки (темы) можно тасовать: бумажку — приклеить в ячейку (перетаскиванием за точки или «Приклеить в…»; занятая ячейка отдаёт
// своё в кучу — тема не пропадает) и переставить в куче; тему ячейки — поменять местами с другой ячейкой (перетаскиванием за точки
// или «Переложить в…»), отложить в кучу («отложить» или перетаскиванием на кучу). Кружки остаются на ячейке, как на бумажном листе:
// двигается тема, не стоимость видео. «убрать» — выбросить бумажку. Скрипт ничего не сохраняет сам: все правки остаются в полях
// формы, их сохраняет «Сохранить» (панель и вопрос при уходе — общий скрипт оболочки по data-guard).
(() => {
  "use strict";
  const form = document.querySelector("form[data-plan]");
  if (!form) return;
  const BUDGET = 3;
  const $ = (sel, root = form) => root.querySelector(sel);
  const $$ = (sel, root = form) => [...root.querySelectorAll(sel)];
  const list = $("[data-plan-notes]"), tpl = $("#plan-note-tpl"), none = $("[data-plan-none]"), count = $("[data-plan-count]"), order = $("[name=pile_order]");
  // общий скрипт оболочки следит за полями по событию input: программные правки сообщаем ему сами
  const touch = (el) => el.dispatchEvent(new Event("input", { bubbles: true }));
  const cell = (key) => $(`[data-cell="${key}"]`);
  const textOf = (c) => $("textarea", c);

  // ---------- кружки энергии ----------
  const level = (fs) => Number($("input:checked", fs)?.value || 0);
  function sums() {
    for (const week of $$("[data-week]")) {
      const total = $$(".plan-e", week).reduce((n, fs) => n + level(fs), 0), chip = $("[data-plan-sum]", week);
      if (!chip) continue;
      chip.textContent = `энергия ${total} из ${BUDGET}`;
      chip.className = `st ${total > BUDGET ? "warn" : total === 0 ? "off" : "ok"}`;
      chip.title = total > BUDGET ? `Больше запаса на неделю (${BUDGET}): не запрет, просто тяжёлая неделя` : `Запас на неделю — ${BUDGET}: одно простое видео (1) и одно сложное (2)`;
    }
  }
  form.addEventListener("click", (e) => {
    const lab = e.target instanceof Element ? e.target.closest(".plan-e label") : null;
    if (!lab) return;
    // нажатие на кружок k делает энергию k; нажатие на кружок, которым уже закончилась энергия, снимает его
    e.preventDefault();
    const fs = lab.closest(".plan-e"), k = Number(lab.dataset.k), to = level(fs) === k ? k - 1 : k, radio = $(`input[value="${to}"]`, fs);
    if (radio && !radio.checked) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
  });
  form.addEventListener("change", (e) => { if (e.target instanceof Element && e.target.closest(".plan-e")) sums(); });

  // ---------- куча бумажек ----------
  const notes = () => $$("[data-plan-note]", list).filter((li) => !li.hidden);
  // порядок бумажек — скрытое поле формы: перестановка не меняет ни одного текста, и без него страница не узнала бы о правке
  function syncOrder(announce = true) {
    if (!order) return;
    order.value = notes().map((li) => $("[name=pile_id]", li)?.value || "+").join(",");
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
    const target = textOf(cell(key) || document.createElement("div")), text = $("textarea", li).value.trim();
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
    const ta = textOf(cell(key) || document.createElement("div")), text = ta?.value.trim();
    if (!ta || !text) return;
    ta.value = "";
    touch(ta);
    addNote(text, at);
    syncCells();
  }
  // ячейка ↔ ячейка: темы меняются местами (в пустую — просто переезжает); кружки остаются на своих местах
  function swapCells(a, b) {
    const ta = cell(a) && textOf(cell(a)), tb = cell(b) && textOf(cell(b));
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
  if (input) input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const text = input.value.trim();
    if (text) { addNote(text); input.value = ""; }
  });
  form.addEventListener("click", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el) return;
    const drop = el.closest("[data-plan-drop]"), un = el.closest("[data-plan-unstick]");
    if (drop) takeOut(drop.closest("[data-plan-note]"));
    if (un) setAside(un.closest("[data-cell]").dataset.cell);
  });
  form.addEventListener("change", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    const sel = el?.closest("select[name=pile_to]"), mv = el?.closest("select[data-plan-moveto]");
    if (sel?.value) {
      const li = sel.closest("[data-plan-note]"), key = sel.value;
      sel.value = "";
      if (li) stick(li, key);
    }
    if (mv?.value) {
      const from = mv.closest("[data-cell]").dataset.cell, to = mv.value;
      mv.value = "";
      swapCells(from, to);
    }
  });
  form.addEventListener("input", (e) => { if (e.target instanceof Element && e.target.closest("textarea.plan-lines")) syncCells(); });

  // ---------- перетаскивание за точки ----------
  // бумажка → ячейка (приклеить) · бумажка → бумажка (переставить) · ячейка → ячейка (поменять темы) · ячейка → куча (отложить)
  let drag = null; // { kind: "note", li } или { kind: "cell", key }
  const marks = () => { for (const el of $$(".over, .before, .after")) el.classList.remove("over", "before", "after"); };
  // куда упадёт: действие и цель по месту под указателем; null — сюда нельзя
  function aim(e) {
    const el = drag && e.target instanceof Element ? e.target : null;
    if (!el) return null;
    const c = el.closest("[data-cell]"), n = el.closest("[data-plan-note]"), pile = el.closest(".plan-pile");
    if (c) return drag.kind === "note" ? { act: "stick", c } : drag.key === c.dataset.cell ? null : { act: "swap", c };
    if (n && !n.hidden) {
      if (drag.kind === "note" && drag.li === n) return null;
      const r = n.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
      return { act: drag.kind === "note" ? "reorder" : "aside", n, after };
    }
    if (pile && drag.kind === "cell") return { act: "aside", pile };
    return null;
  }
  form.addEventListener("dragstart", (e) => {
    const el = e.target instanceof Element ? e.target : null;
    const ng = el?.closest("[data-plan-grip]"), cg = el?.closest("[data-plan-cellgrip]");
    if (ng) drag = { kind: "note", li: ng.closest("[data-plan-note]") };
    else if (cg) drag = { kind: "cell", key: cg.closest("[data-cell]").dataset.cell };
    else return;
    const src = drag.kind === "note" ? drag.li : cell(drag.key);
    src.classList.add("drag");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", $("textarea", src).value);
  });
  form.addEventListener("dragend", () => {
    for (const el of $$(".drag")) el.classList.remove("drag");
    marks();
    drag = null;
  });
  form.addEventListener("dragover", (e) => {
    const to = aim(e);
    marks();
    if (!to) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (to.c) to.c.classList.add("over");
    else if (to.n) to.n.classList.add(to.after ? "after" : "before");
    else to.pile.classList.add("over");
  });
  form.addEventListener("dragleave", (e) => { if (!form.contains(e.relatedTarget)) marks(); });
  form.addEventListener("drop", (e) => {
    const to = aim(e), from = drag;
    marks();
    if (!to || !from) return;
    e.preventDefault();
    if (to.act === "stick") stick(from.li, to.c.dataset.cell);
    else if (to.act === "swap") swapCells(from.key, to.c.dataset.cell);
    else if (to.act === "reorder") { if (to.after) to.n.after(from.li); else to.n.before(from.li); syncOrder(); }
    else if (to.act === "aside") setAside(from.key, to.n ? (to.after ? to.n.nextElementSibling || "end" : to.n) : "top");
  });

  // ---------- «Отменить» и якорь «+ Создать → Бумажка» ----------
  const cancel = $("[data-plan-cancel]");
  if (cancel) cancel.addEventListener("click", () => { form.dataset.sent = "1"; location.reload(); });
  form.addEventListener("submit", () => { form.dataset.sent = "1"; });
  if (location.hash === "#pile-new" && input) input.focus();

  // кнопки «убрать», «отложить», «Переложить в…» и ручки работают только со скриптом — без него их нет
  for (const b of $$("[data-plan-drop]")) b.hidden = false;
  syncCells();
  sums();
  refreshPile();
  syncOrder(false);
})();
