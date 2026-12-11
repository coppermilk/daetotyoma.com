// Поиск короткой ссылки в списке — один на команду links реестра и на страницу «Ссылки» админки (№423).
// Ищет подстроку в имени, заметке, адресе назначения и в коротком адресе, как он стоит в посте: запрос «youtube.daetotyoma.com/ajjd»
// (с https:// и завершающим слэшем — тоже) находит ссылку с именем youtube-ajjd, хотя такой подстроки в имени нет.

const bare = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");

/** l — строка списка ссылок ({ slug, note, url, short }), q — запрос человека. Пустой запрос находит всё. */
export const linkMatches = (l, q) => [l.slug, l.note, l.url, l.short].some((v) => bare(v).includes(bare(q)));
