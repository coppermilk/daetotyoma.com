// «Версии» → «Страницы сайта» (/admin/pages/): переключатель «показывать страницу» — представление команд site_pages и site_page
// реестра (commands.mjs, задача №323). Скрытая страница отдаёт 404 и пропадает из меню и sitemap (functions/_middleware.js).
import { esc, page } from "./html.mjs";

export function sitePagesPage({ p, msg, error = "" }) {
  const current = "/admin/pages/";
  const intro = `<h1>Страницы сайта</h1><p class="muted">Скрытая страница отдаёт 404, её пункт пропадает из меню, адрес — из sitemap; пересборка не нужна, до всех доходит за минуту. Ссылки на неё в текстах других страниц остаются. JSON — <a href="/admin/api/site_pages">/admin/api/site_pages</a>.</p>`;
  if (!p) return page("Страницы сайта", `${intro}<p class="msg">${esc(error || "Список не получен.")}</p>`, { current, msg });
  const warn = p.storage ? "" : `<p class="msg">У сайта нет привязки KV ADMIN_KV — скрывать некуда (docs/DEPLOY.md).</p>`;
  const rows = p.pages.map((r) => {
    const state = r.hidden ? `<span class="down">скрыта</span>` : `<span class="up">показывается</span>`;
    const act = !r.hideable ? `<span class="muted">всегда</span>` : p.storage
      ? `<form method="post" action="/admin/pages"><input type="hidden" name="path" value="${esc(r.path)}"><input type="hidden" name="show" value="${r.hidden ? "1" : "0"}"><button type="submit" class="light">${r.hidden ? "показать" : "скрыть"}</button></form>`
      : "—";
    const where = /^https?:/.test(r.path) ? r.path.replace(/^https?:\/\//, "").replace(/\/$/, "") : r.path;
    return `<tr><td><b>${esc(r.label)}</b><br><a class="muted" href="${esc(r.path)}">${esc(where)}</a></td><td>${state}</td><td>${act}</td></tr>`;
  }).join("");
  return page("Страницы сайта", `${intro}${warn}<div class="card scroll wide"><table><tr><th>Страница</th><th>Сейчас</th><th></th></tr>${rows}</table></div>`, { current, msg });
}
