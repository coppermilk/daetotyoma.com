// «Версии» → «Страницы сайта» (/admin/settings/site-pages/): переключатель «показывать страницу» — представление команд site_pages и site_page
// реестра (commands.mjs, задача №323). Скрытая страница отдаёт 404 и пропадает из меню и sitemap (functions/_middleware.js).
import { esc, page } from "./html.mjs";
import { navName } from "./nav.mjs";
import { t } from "../../shared/phrases/admin.mjs";
import { pageHead, jsonLink, alertBox, devNote, st } from "./components.mjs";

export function sitePagesPage({ p, msg, error = "" }) {
  const current = "/admin/settings/site-pages/";
  const title = navName("settings.site-pages");
  const intro = pageHead({
    title,
    lead: t("sitePages.lead"),
    dev: t("sitePages.dev", { json: jsonLink("site_pages") }),
  });
  if (!p) return page(title, `${intro}<p class="msg">${esc(error || t("sitePages.noList"))}</p>`, { current, msg });
  const warn = p.storage
    ? ""
    : `${alertBox("warn", t("sitePages.noStorage"), t("sitePages.noStorageText"))}${devNote(t("sitePages.noStorageDevHtml"))}`;
  const rows = p.pages
    .map((r) => {
      const state = r.hidden ? st(t("sitePages.hidden"), "off") : st(t("sitePages.shown"), "ok");
      const act = !r.hideable
        ? `<span class="muted">${t("sitePages.always")}</span>`
        : p.storage
          ? `<form method="post" action="/admin/pages"><input type="hidden" name="path" value="${esc(r.path)}"><input type="hidden" name="show" value="${r.hidden ? "1" : "0"}"><button type="submit" class="light">${r.hidden ? t("sitePages.show") : t("sitePages.hide")}</button></form>`
          : "—";
      const where = /^https?:/.test(r.path) ? r.path.replace(/^https?:\/\//, "").replace(/\/$/, "") : r.path;
      return `<tr><td><b>${esc(r.label)}</b><br><a class="muted" href="${esc(r.path)}">${esc(where)}</a></td><td>${state}</td><td>${act}</td></tr>`;
    })
    .join("");
  return page(
    title,
    `${intro}${warn}<div class="card scroll wide"><table><tr><th>${t("sitePages.colPage")}</th><th>${t("sitePages.colNow")}</th><th></th></tr>${rows}</table></div>`,
    { current, msg },
  );
}
