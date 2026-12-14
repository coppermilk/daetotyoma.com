// The router of the admin (functions/admin/[[path]].js): its own answers in words — a press from elsewhere, a form that did
// not save, a page that is not there, a key of version reports that is missing or wrong — and the names of the sources a
// page waited for, when one of them did not answer.
export default {
  pressRefused: "Нажатие не принято: {why}. Откройте админку по адресу {origin}/admin/ и нажмите ещё раз.",
  notSaved: "Не удалось сохранить",
  notDeleted: "Не удалилась: {error}",
  planNoStorage: "У сайта нет привязки KV ADMIN_KV: контент-плану негде жить (docs/DEPLOY.md)",
  planUnreadable: "не прочитался: {error}",
  tooSlow: "не успел ответить",
  srcQueue: "очередь роликов",
  srcDrafts: "черновики постов",
  srcAutocomment: "автокомментарий",
  srcEdits: "правки канала",
  srcConnections: "подключения",
  srcPublishQueue: "очередь публикаций",
  audienceBlock: "Аудитория: кто смотрит и подписывается",
  srcAudience: "аудитория",
  archiveFailed: "не удалось получить архив: {error}",
  noPerson: "Нет такого человека",
  toSite: "К сайту",
  noLink: "Такой ссылки нет",
  allLinks: "Ко всем ссылкам",
  noSection: "Нет такого раздела",
  toAdmin: "В админку",
  exportFailed: "не удалось получить выгрузку: {why}",
  reportKeyRejected:
    "Ключ отчётов не принят: проверьте, что на NAS или Windows тот же ключ, что на сайте (без пробелов и переносов); если ключ верный — загляните в «Версии» админки",
  reportKeyMissing: "Отчёт о версии: нужен ключ (заголовок X-Board-Key или Authorization: Bearer) или пароль админки",
  loginNotStarted: "Вход не начат: {why}",
};
