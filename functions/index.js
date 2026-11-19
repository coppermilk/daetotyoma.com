// Корень сайта. На link.daetotyoma.com (домен для профиля TikTok, решение Тёмы «чтобы пользователю было понятно») корень отдаёт
// страницу «Ссылки» как есть, без редиректа: человек видит короткий адрес, а получает ту же страницу /links/. На основном
// домене корень отдаётся из сборки без изменений. Поддомен подключается к проекту Pages как Custom domain (docs/DEPLOY.md);
// канонический адрес страницы остаётся daetotyoma.com/links/ (тег canonical в разметке), так что дублей для поисковиков нет.
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (/^link\./i.test(url.hostname)) return env.ASSETS.fetch(new Request(new URL("/links/", url), request));
  return env.ASSETS.fetch(request);
}
