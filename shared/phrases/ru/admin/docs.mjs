// The words of «Команда» → «Документы» (src/pages/admin/team/docs/: the list, a document's page, «Что получает агент»), pages
// the build renders (src/lib/admin-build.ts chooses their language).
export default {
  title: "Документы",
  description: "Все документы репозитория сайта: список с поиском, у каждого документа своя страница.",
  lead: "Документы репозитория как есть: {docs} документов, {sections} разделов. Обновляются с каждой сборкой сайта; правятся в самих файлах.",
  toStart: "Что получает агент при запуске",
  toCompetitors: "Конкуренты",
  findLabel: "Фильтр по тексту документов",
  findPlaceholder: "слово или фраза: будильник, секрет, склейка…",
  findNoscript: "Фильтр по тексту работает со скриптами; без них — список документов и их разделов ниже.",
  sections: "разделы · {n}",
};
