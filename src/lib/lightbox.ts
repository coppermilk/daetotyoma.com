/**
 * Общий лайтбокс сайта: один <dialog> на страницу для всех кнопок [data-zoom] (компонент Zoom.astro).
 * Закрытие: Esc (родное у <dialog>), крестик, тап мимо фото, свайп вверх или вниз. В группе (data-zoom-group) —
 * листание стрелками, клавишами ← → и свайпом вбок. Фокус после закрытия возвращается на кнопку, с которой открыли.
 */

import type labels from "../i18n/ru/lightbox.json";

/** Labels of the lightbox controls: the phrases of the `lightbox` area in the language of the page (lightbox-labels.ts). */
export type ZoomLabels = typeof labels;

const SWIPE = 60; // px: короче — это не свайп, а тап

const ICONS = {
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M5 5l14 14M19 5L5 19"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M15 4l-8 8 8 8"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M9 4l8 8-8 8"/></svg>',
};

/** Куда ведёт свайп: close — вертикальный, prev/next — горизонтальный, null — слишком короткий. */
export function swipeAction(dx: number, dy: number, min = SWIPE): "close" | "prev" | "next" | null {
  if (Math.abs(dy) >= min && Math.abs(dy) > Math.abs(dx)) return "close";
  if (Math.abs(dx) >= min) return dx > 0 ? "prev" : "next";
  return null;
}

function button(cls: string, label: string, icon: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `lightbox-btn ${cls}`;
  b.setAttribute("aria-label", label);
  b.innerHTML = icon;
  return b;
}

let ready = false;

export function initZoom(labels: ZoomLabels): void {
  if (ready || typeof document === "undefined") return;
  ready = true;

  const dialog = document.createElement("dialog");
  dialog.className = "lightbox";
  dialog.setAttribute("aria-label", labels.dialog);
  const stage = document.createElement("div");
  stage.className = "lightbox-stage";
  const img = document.createElement("img");
  img.className = "lightbox-img";
  img.decoding = "async";
  img.alt = "";
  const close = button("lightbox-close", labels.close, ICONS.close);
  const prev = button("lightbox-prev", labels.prev, ICONS.prev);
  const next = button("lightbox-next", labels.next, ICONS.next);
  const count = document.createElement("p");
  count.className = "lightbox-count";
  count.setAttribute("aria-live", "polite");
  stage.append(img);
  dialog.append(stage, close, prev, next, count);
  document.body.append(dialog);

  let items: HTMLElement[] = [];
  let index = 0;
  let opener: HTMLElement | null = null;

  const show = (i: number) => {
    index = (i + items.length) % items.length;
    const el = items[index];
    img.src = el.dataset.zoom ?? "";
    img.alt = el.dataset.zoomAlt ?? "";
    img.classList.toggle("round", el.hasAttribute("data-zoom-round"));
    const many = items.length > 1;
    prev.hidden = !many;
    next.hidden = !many;
    count.hidden = !many;
    count.textContent = many ? `${index + 1} / ${items.length}` : "";
  };

  const open = (el: HTMLElement) => {
    const group = el.dataset.zoomGroup;
    items = group
      ? Array.from(document.querySelectorAll<HTMLElement>("[data-zoom]")).filter((e) => e.dataset.zoomGroup === group)
      : [el];
    opener = el;
    show(Math.max(0, items.indexOf(el)));
    dialog.showModal();
    close.focus();
  };

  dialog.addEventListener("close", () => {
    img.style.transform = "";
    img.removeAttribute("src");
    opener?.focus();
  });

  document.addEventListener("click", (e) => {
    const el = (e.target as Element | null)?.closest<HTMLElement>("[data-zoom]");
    if (el) open(el);
  });
  close.addEventListener("click", () => dialog.close());
  prev.addEventListener("click", () => show(index - 1));
  next.addEventListener("click", () => show(index + 1));
  // Тап мимо фото (по фону) закрывает
  stage.addEventListener("click", (e) => {
    if (e.target === stage) dialog.close();
  });
  dialog.addEventListener("keydown", (e) => {
    if (items.length < 2) return;
    if (e.key === "ArrowLeft") show(index - 1);
    if (e.key === "ArrowRight") show(index + 1);
  });

  // Жесты: фото едет за пальцем; отпустил — закрыть, листать или вернуть на место
  let start: { x: number; y: number; id: number } | null = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    start = { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  stage.addEventListener("pointermove", (e) => {
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    img.style.transition = "none";
    img.style.transform =
      Math.abs(dy) > Math.abs(dx) ? `translateY(${dy}px)` : items.length > 1 ? `translateX(${dx}px)` : "";
  });
  const end = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const action = swipeAction(e.clientX - start.x, e.clientY - start.y);
    start = null;
    img.style.transition = "";
    img.style.transform = "";
    if (action === "close") dialog.close();
    else if (action && items.length > 1) show(index + (action === "next" ? 1 : -1));
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);
}
