// Доска «Команда» (/admin/dashboard): перетаскивание карточек, клавиши и действия без перезагрузки страницы.
// Скрипт внешний (CSP админки: script-src 'self'); без него всё работает обычными формами. Правила переходов и права проверяет
// воркер go — здесь только отправка на те же адреса, что у форм (/<id>/status/<куда>, /plan, /archive), и обновление доски.
(() => {
  "use strict";
  const root = document.getElementById("kb");
  if (!root) return;
  const base = root.dataset.base || "/admin/dashboard";
  const toast = document.getElementById("kb-toast");
  let busy = false;
  let dragged = null;

  const say = (text, bad) => {
    if (!toast) return;
    const p = document.createElement("p");
    p.className = bad ? "msg bad" : "msg";
    p.textContent = text;
    toast.replaceChildren(p);
    clearTimeout(say.timer);
    say.timer = setTimeout(() => toast.replaceChildren(), 6000);
  };

  // Запрос к тем же адресам, что у форм, но с ответом JSON: сервер отдаёт { ok, … } или { ok: false, error }
  async function send(action, body) {
    const res = await fetch(action, {
      method: "POST",
      credentials: "same-origin",
      headers: body ? { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" } : { Accept: "application/json" },
      body: body || undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* не JSON — ниже ошибка по коду */ }
    if (!res.ok || !data || data.ok === false) throw new Error((data && data.error) || `Не получилось (код ${res.status})`);
    return data;
  }

  // Свежая доска с сервера: подменяем только содержимое #kb (форма «Новая задача» и набранный в ней текст остаются)
  async function refresh(focusId) {
    try {
      const url = new URL(location.href);
      url.searchParams.delete("msg");
      const res = await fetch(url, { credentials: "same-origin", headers: { Accept: "text/html" } });
      if (!res.ok) throw new Error(String(res.status));
      const next = new DOMParser().parseFromString(await res.text(), "text/html").getElementById("kb");
      if (!next) throw new Error("нет доски в ответе");
      root.innerHTML = next.innerHTML;
      if (focusId) document.getElementById(`t${focusId}`)?.focus({ preventScroll: true });
    } catch {
      say("Доску не обновить — перезагрузи страницу.", true);
    }
  }

  async function move(id, to, label) {
    if (busy) return;
    busy = true;
    try {
      await send(`${base}/${id}/status/${to}?back=board`);
      say(`#${id}: ${label}`);
    } catch (err) {
      say(err.message, true);
    } finally {
      await refresh(id);
      busy = false;
    }
  }

  const accepts = (card, col) => !!card && !!col && card.dataset.to.split(" ").includes(col.dataset.drop);
  const nameOf = (col) => col.querySelector(".col-h span")?.textContent || "";
  const clearMarks = () => root.querySelectorAll(".kb-col.over, .kb-col.nope, .kb-card.drag").forEach((el) => el.classList.remove("over", "nope", "drag"));

  // ---------- перетаскивание мышью ----------
  root.addEventListener("dragstart", (e) => {
    const card = e.target.closest?.(".kb-card");
    if (!card || busy) return e.preventDefault();
    dragged = card;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", card.dataset.id);
    card.classList.add("drag");
    const own = card.closest(".kb-col");
    root.querySelectorAll(".kb-col").forEach((col) => { if (col !== own && !accepts(card, col)) col.classList.add("nope"); });
  });
  root.addEventListener("dragend", () => { dragged = null; clearMarks(); });
  root.addEventListener("dragover", (e) => {
    const col = e.target.closest?.(".kb-col");
    if (!dragged || !accepts(dragged, col)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    root.querySelectorAll(".kb-col.over").forEach((el) => { if (el !== col) el.classList.remove("over"); });
    col.classList.add("over");
  });
  root.addEventListener("drop", (e) => {
    const col = e.target.closest?.(".kb-col");
    const card = dragged;
    clearMarks();
    dragged = null;
    if (!card || !col) return;
    if (col === card.closest(".kb-col")) return;
    e.preventDefault();
    if (!accepts(card, col)) return say(`Так нельзя: в «${nameOf(col)}» эту задачу сразу не перевести — кнопки на карточке покажут доступные шаги.`, true);
    move(card.dataset.id, col.dataset.drop, `в «${nameOf(col)}»`);
  });

  // ---------- клавиши: стрелки — выбор, Shift + ← → — в соседнюю колонку, Enter — открыть задачу ----------
  root.addEventListener("keydown", (e) => {
    const card = e.target;
    if (!(card instanceof HTMLElement) || !card.classList.contains("kb-card")) return;
    const cols = [...root.querySelectorAll(".kb-col")];
    const col = card.closest(".kb-col");
    const ci = cols.indexOf(col);
    const cards = [...col.querySelectorAll(".kb-card")];
    const i = cards.indexOf(card);
    if (e.key === "Enter") {
      e.preventDefault();
      location.href = card.querySelector(".kb-id").href;
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      cards[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      const target = cols[ci + dir];
      if (!target) return;
      if (e.shiftKey) {
        if (!accepts(card, target)) return say(`Так нельзя: из «${nameOf(col)}» в «${nameOf(target)}» сразу не переводят.`, true);
        return move(card.dataset.id, target.dataset.drop, `в «${nameOf(target)}»`);
      }
      const near = target.querySelectorAll(".kb-card");
      near[Math.min(i, near.length - 1)]?.focus();
    }
  });

  // ---------- формы доски (кнопки на карточках, архив, смена исполнителя, новая задача) без перезагрузки ----------
  const done = (action, data) => {
    if (/\/status\//.test(action)) return `#${data.id}: переведена`;
    if (/\/archive-done/.test(action)) return `В архив: ${data.archived} из ${data.total}`;
    if (/\/unarchive/.test(action)) return `#${data.id}: вернулась из архива`;
    if (/\/archive/.test(action)) return `#${data.id}: в архиве`;
    if (/\/plan/.test(action)) return `#${data.id}: план обновлён`;
    return `Записано: #${data.id}`;
  };
  document.addEventListener("submit", async (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute("data-kb")) return;
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const data = await send(form.action, new URLSearchParams(new FormData(form)).toString());
      say(done(form.action, data));
      if (form.hasAttribute("data-reset")) {
        form.reset();
        form.closest("details")?.removeAttribute("open");
      }
    } catch (err) {
      say(err.message, true);
    } finally {
      await refresh();
      busy = false;
    }
  });
})();
