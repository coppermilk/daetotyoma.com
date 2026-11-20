// Корень сайта. На link.daetotyoma.com (единственный адрес страницы «Ссылки», решение Тёмы) корень отдаёт страницу /links/ как есть:
// человек видит короткий адрес для профиля TikTok. На основном домене корень отдаётся из сборки без изменений, а /links/ туда
// редиректит functions/links/index.js. Поддомен подключён к проекту Pages как Custom domain (docs/DEPLOY.md); canonical страницы —
// link.daetotyoma.com/, так что дублей для поисковиков нет.
export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  if (/^link\./i.test(url.hostname)) return env.ASSETS.fetch(new Request(new URL("/links/", url), request));
  return env.ASSETS.fetch(request);
}
