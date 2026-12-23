// The words of «Контент» → «Видео» and «Посты канала» (src/pages/admin/content/video/: the pages, the parts they load later,
// the rows of src/components/admin/VideoRows.astro, PinRows.astro and PostRows.astro), pages the build renders
// (src/lib/admin-build.ts chooses their language). The words inside the charts are videoCharts; the count line the table
// script rewrites is clientVideos.
export default {
  // «Видео»
  title: "Видео",
  description: "Все ролики из TikTok, YouTube и Instagram: один скетч — одна строка, цифры по каждой сети и суммарно.",
  leadHtml:
    'Все ролики из TikTok, YouTube и Instagram в одном месте: один скетч — одна строка, копии в разных сетях склеены, цифры по каждой сети и суммарно. Данные на момент сборки сайта от {built} (Вена); обновить их — кнопка «Обновить» в <a href="/admin/settings/connections/">«Подключениях»</a>, через 1–3 минуты страница пересоберётся.',
  happening: "Что происходит",
  kpiSketches: "Разных скетчей",
  kpiInAll: "во всех трёх сетях: {count}",
  kpiViews: "Просмотров всего",
  kpiViewsAll: "{count} по всем сетям",
  kpiMedian: "Медиана за год",
  kpiMedianOf: {
    one: "просмотров у {n} скетча за 365 дней",
    few: "просмотров у {n} скетчей за 365 дней",
    many: "просмотров у {n} скетчей за 365 дней",
    other: "просмотров у {n} скетчей за 365 дней",
  },
  kpiMissing: "Нет в сетях",
  kpiMissingNote: "коротких без Instagram · без YouTube",
  chartsLoading: "Графики загружаются…",
  chartsNoscript:
    "Графики и остальные строки таблицы страница догружает скриптом; без скриптов — выгрузка videos.csv ниже.",
  allTitle: "Все видео",
  allNoteHtml:
    'Копией считается ролик с тем же названием, вышедший в пределах двух недель, с той же длительностью или теми же хештегами. Рубрика — название, которое повторяется у нескольких выпусков. Выгрузка: <a href="/admin/videos.csv">videos.csv</a> для Excel и Google Таблиц (разделитель «;»), <a href="/admin/videos.json">videos.json</a> для скриптов.',

  // filters of the table
  filterPlaceholder: "Фильтр: название или хештег",
  filterLabel: "Фильтр по названию и хештегам",
  whereLabel: "Где выложен",
  whereAny: "Где угодно",
  whereAll: "Есть во всех сетях",
  missingInstagram: "Нет в Instagram",
  missingYoutube: "Нет на YouTube",
  missingTiktok: "Нет в TikTok",
  onlyNet: "Только {net}",
  tagLabel: "Хештег",
  tagAny: "Все хештеги",
  seriesLabel: "Рубрика",
  seriesAny: "Все рубрики",
  yearLabel: "Год",
  yearAny: "Все годы",
  kindLabel: "Формат",
  kindAny: "Короткие и длинные",
  kindShort: "Короткие",
  kindLong: "Длинные",
  sortLabel: "Сортировка",
  sortViews: "Просмотры всего ↓",
  sortLikes: "Лайки ↓",
  sortEr: "Вовлечённость ↓",
  sortNew: "Сначала новые",
  sortOld: "Сначала старые",
  sortTitle: "По названию",
  apply: "Показать",
  reset: "Сбросить",
  legendNote: "— гантель: где ролик смотрели больше (маркер правее = больше просмотров относительно лучшей сети)",

  // the table and its rows
  colVideo: "Видео",
  colByNet: "По сетям",
  colTotal: "Всего",
  colLikes: "Лайки",
  colEr: "Вовл.",
  colErTitle: "лайки / просмотры",
  showMore: "Показать ещё {count}",
  seconds: "{s} с",
  long: "длинное",
  linkStats: "накопленная статистика ссылки",
  clicks: { one: "{n} переход", few: "{n} перехода", many: "{n} переходов", other: "{n} переходов" },
  byNet: "по сетям",
  statViews: "{count} просмотров",
  statLikes: "{count} лайков",
  statComments: "{count} комм.",
  statShares: "{count} репостов",
  statSaved: "{count} сохранений",
  noData: "нет данных",

  // the charts part: captions (the charts themselves — videoCharts)
  pointCaptionHtml:
    "<b>Свежие ролики против медианы.</b> Шестнадцать последних скетчей: серое — просмотры до медианы за год, зелёное — сверх неё, красное — сколько не хватило. Свежим роликам нужно время, так что последние недели смотрите с поправкой.",
  timelineCaptionHtml:
    "<b>Просмотры по месяцу выхода.</b> Сумма просмотров во всех сетях у роликов, вышедших в этом месяце, с причинами: розовая зона — месяцы, за которые Instagram не отдаёт просмотры (insights есть только у свежих рилсов), подпись у пика — ролик, который его сделал.",
  seasonsCaptionHtml:
    "<b>Сезоны, год к году.</b> Те же месяцы, но годы наложены друг на друга: текущий год красным, прошлые серым — видно, в какие месяцы ролики заходят лучше.",

  // Pinterest: the block and its part
  pinsTitle: "Pinterest: пины",
  pinsLoading: "Пины загружаются…",
  pinNoteHtml:
    "Другая величина, поэтому отдельно: Pinterest считает <strong>показы</strong> пина (impressions) в ленте и поиске, а не просмотры ролика, — показы, сохранения и клики в просмотры на сайте не входят; видео-просмотры пинов входят в просмотры скетча и в «Просмотров всего».",
  pinNumbers:
    "Цифры за {days} дней есть у {pins} пинов из {total}, видео-просмотры — у {video} (по {asked} пинов за прогон, дата замера — у пина); подписчиков {followers} (из истины), показов профиля за 30 дней {views}.",
  pinErrors: "Ошибки Pinterest: {errors}.",
  pinsImpressions: {
    one: "показов у {count} пина",
    few: "показов у {count} пинов",
    many: "показов у {count} пинов",
    other: "показов у {count} пинов",
  },
  pinsSaves: "сохранений",
  pinsClicks: "кликов по пину",
  pinsOutbound: "переходов по ссылке",
  pinsVideoViews: "видео-просмотров (видеопины)",
  colPin: "Пин",
  colBoard: "Доска",
  colCreated: "Создан",
  colImpressions: "Показы",
  colSaves: "Сохр.",
  colClicks: "Клики",
  colOutbound: "Переходы",
  pinVideo: "видео",
  pinsNone:
    "Аналитика пинов ещё не пришла: её спросят при следующем обновлении данных Pinterest (кнопка «Обновить» в «Подключениях»).",

  // «Посты канала»
  postsTitle: "Посты канала",
  postsDescription: "Фид готовых постов о роликах для Telegram: один скетч — один пост.",
  postsBack: "← Видео",
  postsLeadHtml:
    'Готовые посты о роликах для Telegram-канала: один скетч — один пост, склейка по сетям та же, что в «Видео». Согласование черновиков и всё, что стоит в очереди, — в <a href="/admin/content/queue/">Очереди</a>. Имя ссылки — слово сети и семь знаков кода от id ролика: по слову сразу видно, куда ведёт, а важен только код, он не зависит ни от названия, ни от базы и при любой пересборке выходит тем же. Клик по имени открывает накопленную статистику ссылки, стрелка рядом — сам переход. Постер читает <a href="/admin/posts.json">posts.json</a> (только готовые посты, без служебных полей) и публикует те id, которых ещё не постил. Как это устроено — docs/ANNOUNCE.md.',
  postsInFeed: "Постов в фиде",
  postsReady: "готовых {ready}, ждут сети {waiting}",
  postsHas: "Есть в {net}",
  postsWithout: "без {net}: {count}",
  postsRules:
    "Правила из data/announce.json: сети {nets}; пост собирается, когда вышли {core} и прошло {minutes} мин с первой публикации, иначе остальные сети ждём {hours} ч; {kinds} до {seconds} с; обложка по порядку: {cover}. Тот же ролик с разными подписями в разных сетях склеивается по дате и длительности (data/platforms.json, same_video_hours).",
  postsShortsOnly: "только короткие",
  postsAllKinds: "короткие и длинные",
  reportTitle: "Отчёт склейки",
  reportNote:
    "Что общий модуль склейки (src/lib/cluster.ts) решил не решать сам. Правится вручную в data/merge_overrides.json: имена — как в колонке «Пост», списки merge и split.",
  reportDuplicatesHtml:
    "<b>Дубли в канале</b> — постер уже опубликовал больше одного участника группы, лишние посты удалить руками:",
  reportAmbiguousHtml: "<b>Два кандидата на одно место</b> — не склеено, выберите сами:",
  reportCutsHtml:
    "<b>Другая нарезка</b> — та же подпись в той же сети, но длительность другая; осталось отдельным постом:",
  reportMergedHtml:
    "<b>Склеено не по тексту</b> — длинное окно, слабая склейка по хештегам или ручная правка; проверьте глазами:",
  reportNone: "нет",
  idsAnd: "{a} и {b}",
  postsAll: "Все посты",
  colDate: "Дата",
  colPost: "Пост",
  colLinks: "Ссылки",
  colReady: "Готов",
  postsNoscript: "Остальные посты страница догружает скриптом; без скриптов весь фид — в posts.json.",
  linkGo: "перейти по ссылке",
  go: "перейти",
  netNone: "{net}: нет",
  ready: "да",
  readyLabel: "готов",
  waiting: "ждём: {nets}",
};
