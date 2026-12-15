// The words of the team (functions/_lib/team.mjs, tchip.mjs): the names of levels, kinds and states of roles, the buckets of the
// timeline, the numbers of a role, the note «шаблон устарел» of start, and the page that shows a new key once.
export default {
  levelUrgent: "срочно",
  levelWeek: "на неделе",
  levelNormal: "обычная",
  levelSomeday: "когда-нибудь",
  kindOwner: "владелец",
  kindHuman: "человек",
  kindLead: "тимлид",
  kindWorker: "работник",
  kindController: "контролёр",
  kindService: "сервис",
  kindUnknown: "без роли",
  kindReader: "только чтение",
  stateActive: "работает",
  statePaused: "пауза",
  stateFired: "расстались",
  bucketOverdue: "Просрочено",
  bucketNow: "Сейчас в работе",
  bucketToday: "Сегодня",
  bucketTomorrow: "Завтра",
  bucketWeek: "На этой неделе",
  bucketLater: "Позже и без срока",
  bucketDone: "Сделано за 14 дней",
  liveSr: "(на связи)",
  seenAt: "вход по ключу: {at}",
  noLoginSinceKey: "после выдачи ключа входа не было",
  ratingHtml:
    "рейтинг: <b>{place}-е место из {of}</b> · балл {score} = с первого раза {firstTime}×3 + сдвиг метрики {moved}×2 − возвраты {returned}×2 − просрочки {overdue}",
  window: "за {days} дн.: сдано {done} · принято {approved}",
  firstTime: "(с первого раза {count})",
  returned: "возвращено {count}",
  returnedTwice: "повторно {count}",
  overdue: "просрочено {count}",
  queue: "очередь {count}",
  queueRuns: {
    one: "(≈ {count} прогон)",
    few: "(≈ {count} прогона)",
    many: "(≈ {count} прогонов)",
    other: "(≈ {count} прогонов)",
  },
  queueHours: "(≈ {h} ч)",
  ownerTasks: "задач Тёме {count}",
  lastReport: "последний отчёт {at}",
  promptOutdated: "шаблон устарел: v{sent} → v{current}",
  tokenTitle: "Роль «{name}»: ключ",
  tokenId: "id роли: {id} — по нему её находят на доске и в тегах «для-…».",
  tokenOnceHtml:
    "<b>Ключ показывается один раз</b> — больше его никто не увидит, в базе только хэш. Если потерян — «новый ключ» в карточке роли.",
  tokenWhere: "Куда его положить",
  tokenRoutine:
    "Запланированная задача роли уже заведена: {link}, окружение у неё {env}. Зона, метрика и расписание — в брифе роли (карточка в «Штате»); инструкция задачи у всех ролей одна.",
  tokenNoRoutine:
    "Создать запланированную задачу для этой роли (cron — её расписание); зона, метрика и расписание словами — в брифе роли (карточка в «Штате»).",
  tokenSecret:
    "В окружении задачи — секрет для хоста daetotyoma.com: заголовок Authorization, Bearer, значение — ключ выше (только ключ, без слова Bearer). Заодно разрешить этому окружению сеть до daetotyoma.com.",
  tokenSetup:
    "В скрипт настройки того же окружения (Setup script) — последней строкой, как есть: она подключает сайт к сессии роли родными инструментами MCP, без неё роль ходит curl'ом и тратит больше токенов.",
  tokenBrief: "Бриф роли — в её карточке в «Штате»: без него роль работает только по задачам доски.",
  tokenInstruction: "Инструкция задачи — одна на все роли, как есть:",
  toStaff: "К штату",
  serviceTitle: "Служебная учётка «{name}»: ключ",
  serviceId: "id: {id} — так подписаны её заметки на доске.",
  serviceOnceHtml:
    "<b>Ключ показывается один раз</b> — больше его никто не увидит, в базе только хэш. Если потерян — «новый ключ» в карточке.",
  serviceSecrets: "В секреты самой программы, на той машине, где она работает; в код и в репозиторий — никогда.",
  serviceMcp: "Программа ходит на сервер MCP {mcp} с заголовком Authorization: Bearer и этим ключом.",
  serviceRights:
    "Ей можно: читать доску (board) и писать заметки kind=question, report или note (board_post). Задач, статусов, памятки и start у неё нет — сервер ответит 403.",
  wakeReasonField:
    "почему меняете модель, до 500 знаков; ceo и руководителю — обязательно, от 10 знаков; уходит заметкой на доску",
};
