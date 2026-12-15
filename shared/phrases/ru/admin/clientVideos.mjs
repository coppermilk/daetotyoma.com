// Words of the table script of «Видео» (the <script> of src/pages/admin/content/video/index.astro): the count line under the
// filters — the page renders it first with the same phrase, the script rewrites it after a filter — and what the script says
// while it loads the whole list.
export default {
  shown: "Показано {shown} из {of} · просмотров {views}",
  shownOfAll: "Показано {shown} из {of} (всего {total}) · просмотров {views}",
  loading: "Загружаю весь список…",
  loadFailed: "Список не загрузился целиком — фильтр работает по загруженным строкам.",
};
