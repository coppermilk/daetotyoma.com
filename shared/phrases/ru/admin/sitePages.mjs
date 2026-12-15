// «Настройки» → «Страницы сайта» (functions/_lib/site-pages.mjs): show or hide a page of the site.
export default {
  lead: "Показать или скрыть страницу сайта. Скрытая страница отвечает «не найдено», её пункт пропадает из меню; пересборка не нужна, до всех доходит за минуту. Ссылки на неё в текстах других страниц остаются.",
  dev: "Скрытая страница отдаёт 404 и уходит из sitemap. {json}.",
  noList: "Список не получен.",
  noStorage: "Хранилище настроек сайта не подключено",
  noStorageText: "Скрывать страницы пока некуда.",
  noStorageDevHtml: "Нет привязки KV <code>ADMIN_KV</code> у проекта Pages — <code>docs/DEPLOY.md</code>.",
  hidden: "скрыта",
  shown: "показывается",
  always: "всегда",
  show: "показать",
  hide: "скрыть",
  colPage: "Страница",
  colNow: "Сейчас",
};
