// «Версии» → «Страницы сайта» (/admin/settings/site-pages/): переключатель «показывать страницу» — представление команд site_pages и site_page
// реестра (commands.mjs, задача №323). Скрытая страница отдаёт 404 и пропадает из меню и sitemap (functions/_middleware.js).
import { esc, page } from "./html.mjs";
import { pageHead, jsonLink, alertBox, devNote, st } from "./components.mjs";

export function sitePagesPage({ p, msg, error = "" }) {
  const current = "/admin/settings/site-pages/";
  const intro = pageHead({
    title: "Страницы сайта",
    lead: "Показать или скрыть страницу сайта. Скрытая страница отвечает «не найдено», её пункт пропадает из меню; пересборка не нужна, до всех доходит за минуту. Ссылки на неё в текстах других страниц остаются.",
    dev: `Скрытая страница отдаёт 404 и уходит из sitemap. ${jsonLink("site_pages")}.`,
  });
  if (!p)
    return page("Страницы сайта", `${intro}<p class="msg">${esc(error || "Список не получен.")}</p>`, { current, msg });
  const warn = p.storage
    ? ""
    : `${alertBox("warn", "Хранилище настроек сайта не подключено", "Скрывать страницы пока некуда.")}${devNote("Нет привязки KV <code>ADMIN_KV</code> у проекта Pages — <code>docs/DEPLOY.md</code>.")}`;
  const rows = p.pages
    .map((r) => {
      const state = r.hidden ? st("скрыта", "off") : st("показывается", "ok");
      const act = !r.hideable
        ? `<span class="muted">всегда</span>`
        : p.storage
          ? `<form method="post" action="/admin/pages"><input type="hidden" name="path" value="${esc(r.path)}"><input type="hidden" name="show" value="${r.hidden ? "1" : "0"}"><button type="submit" class="light">${r.hidden ? "показать" : "скрыть"}</button></form>`
          : "—";
      const where = /^https?:/.test(r.path) ? r.path.replace(/^https?:\/\//, "").replace(/\/$/, "") : r.path;
      return `<tr><td><b>${esc(r.label)}</b><br><a class="muted" href="${esc(r.path)}">${esc(where)}</a></td><td>${state}</td><td>${act}</td></tr>`;
    })
    .join("");
  return page(
    "Страницы сайта",
    `${intro}${warn}<div class="card scroll wide"><table><tr><th>Страница</th><th>Сейчас</th><th></th></tr>${rows}</table></div>`,
    { current, msg },
  );
}
