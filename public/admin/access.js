// «Команда» → «Команды» → «Матрица прав» (бывш. «Доступы»): удобства поверх формы матрицы (functions/_lib/access.mjs). Без скрипта страница работает: флажки
// отправляются формой, сервер меняет только то, что отличается от показанного. Скрипт добавляет: стрелки между клетками, общий
// переключатель вида (сразу для всех его ролей без исключений), отметку изменённых клеток, пересчёт «может, из N», поиск команды,
// вопрос «Дать роли X право на Y?» с обязательной причиной при включении записи и переход по выбору колонки.
(() => {
  "use strict";
  const phrase = typeof self.phrase === "function" ? self.phrase : (key) => key;
  const form = document.querySelector("form[data-ac]"),
    grid = document.querySelector("[data-ac-grid]");
  if (!grid) return;
  const boxes = () => [...grid.querySelectorAll('input[type="checkbox"][name="c"]')];
  const cellOf = (el) => el.closest("td");
  const colOf = (el) => cellOf(el).cellIndex;

  // ---------- стрелки: вверх, вниз, влево, вправо по клеткам с флажками; Home и End — по строке ----------
  grid.addEventListener("keydown", (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || el.name !== "c") return;
    const row = el.closest("tr");
    const inRow = (tr) => [...tr.querySelectorAll('input[name="c"]')];
    const visibleRow = (tr, step) => {
      let r = tr;
      do {
        r = step > 0 ? r.nextElementSibling : r.previousElementSibling;
      } while (r && (r.hidden || !r.querySelector('input[name="c"]')));
      return r;
    };
    const nextBody = (tr, step) => {
      let b = tr.parentElement;
      do {
        b = step > 0 ? b.nextElementSibling : b.previousElementSibling;
      } while (b && !b.querySelector('tr:not([hidden]) input[name="c"]'));
      if (!b) return null;
      const rows = [...b.querySelectorAll("tr")].filter((r) => !r.hidden && r.querySelector('input[name="c"]'));
      return step > 0 ? rows[0] : rows[rows.length - 1];
    };
    let to = null;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const list = inRow(row),
        i = list.indexOf(el);
      to = list[i + (e.key === "ArrowRight" ? 1 : -1)];
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1,
        tr = visibleRow(row, step) || nextBody(row, step);
      if (tr) {
        const col = colOf(el);
        to =
          inRow(tr).find((x) => colOf(x) === col) ||
          inRow(tr).reduce(
            (best, x) => (!best || Math.abs(colOf(x) - col) < Math.abs(colOf(best) - col) ? x : best),
            null,
          );
      }
    } else if (e.key === "Home") to = inRow(row)[0];
    else if (e.key === "End") {
      const list = inRow(row);
      to = list[list.length - 1];
    }
    if (to) {
      e.preventDefault();
      to.focus();
      to.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  // ---------- подсказка клетки: «роль · команда · разрешено» ----------
  const say = (el) => {
    el.title = `${el.getAttribute("aria-label")} · ${phrase(el.checked ? "clientAccess.allowed" : "clientAccess.denied")}`;
  };
  grid.addEventListener("focusin", (e) => {
    if (e.target.name === "c") say(e.target);
  });
  grid.addEventListener("mouseover", (e) => {
    if (e.target.name === "c") say(e.target);
  });

  // ---------- поиск команды: строки, где нет совпадения, прячутся ----------
  const find = document.querySelector("[data-ac-find]");
  if (find)
    find.addEventListener("input", () => {
      const q = find.value.trim().toLowerCase();
      for (const tr of grid.querySelectorAll("tr[data-ac-row]")) tr.hidden = !!q && !tr.dataset.acRow.includes(q);
    });
  // ---------- выбор колонки: переход сразу, без кнопки ----------
  const pick = document.querySelector("[data-ac-pick]");
  if (pick) {
    pick.form.querySelector("button")?.setAttribute("hidden", "");
    pick.addEventListener("change", () => pick.form.submit());
  }

  if (!form) return;
  const reason = form.querySelector("[data-ac-reason]"),
    ask = form.querySelector("[data-ac-ask]"),
    what = form.querySelector(".savebar .what");
  const changed = () => boxes().filter((el) => el.checked !== el.defaultChecked);
  const nameOf = (el) => el.getAttribute("aria-label").split(" · ")[0];
  const cmdOf = (el) => el.value.split(":").slice(2).join(":");

  function refresh() {
    const list = changed();
    for (const el of boxes()) cellOf(el).classList.toggle("ac-ch", el.checked !== el.defaultChecked);
    // «может, из N»: «да» вне флажков страницы (data-rest) плюс отмеченные в колонке
    for (const td of grid.querySelectorAll(".ac-count td[data-rest]")) {
      const col = td.cellIndex;
      td.textContent = String(Number(td.dataset.rest) + boxes().filter((el) => colOf(el) === col && el.checked).length);
    }
    // включение записи спрашивает и требует причину
    const grants = list.filter((el) => el.checked && el.dataset.scope === "write");
    if (reason) reason.required = grants.length > 0;
    if (ask) {
      ask.hidden = !grants.length;
      ask.textContent = grants.length
        ? `${grants
            .slice(0, 3)
            .map((el) => phrase("clientAccess.grantAsk", { role: nameOf(el), command: cmdOf(el) }))
            .join(
              " ",
            )}${grants.length > 3 ? ` ${phrase("clientAccess.grantMore", { more: grants.length - 3 })}` : ""} ${phrase("clientAccess.reasonNeeded")}`
        : "";
    }
    // подпись панели — после общей (admin.js называет поля): здесь счёт прав
    const n = list.length;
    if (what && n)
      setTimeout(() => {
        what.textContent = phrase("clientAccess.changed", { n });
      }, 0);
  }

  form.addEventListener("change", (e) => {
    const el = e.target;
    // переключатель вида ведёт за собой роли этого вида в той же строке, кроме исключений
    if (el.name === "c" && el.dataset.kind)
      for (const x of el.closest("tr").querySelectorAll(`input[data-of="${el.dataset.kind}"]`))
        if (!("exc" in x.dataset)) x.checked = el.checked;
    refresh();
  });
  form.addEventListener("reset", () => setTimeout(refresh, 0));
  form.addEventListener("submit", () => {
    form.dataset.sent = "1";
  });
  refresh();
})();
