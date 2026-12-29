// Names for keys the go worker answers with (functions/_lib/labels.mjs): devices as the worker counts them and the goals of
// the behaviour summary (the commands behavior, site and link name them for pages and agents, MCP); the mode, the rights and
// the kind of a role, the actions that can be granted (the staff, the matrix of rights, the command team).
export default {
  devicePhone: "телефон",
  deviceTablet: "планшет",
  deviceDesktop: "компьютер",
  deviceUnknown: "неизвестно",
  goalBrief: "Отправить бриф",
  goalContact: "Написать на почту",
  goalTelegram: "Перейти в Telegram",
  goalTiktok: "Перейти в TikTok",
  goalYoutube: "Перейти на YouTube",
  goalLetterboxd: "Открыть фильм на Letterboxd",
  goalVideo: "Открыть ролик по короткой ссылке",
  goalDonate: "Поддержать через Revolut",
  goalSite: "Со «Ссылок» на сайт",
  modeAgent: "агент",
  modeHuman: "человек",
  modeMixed: "вместе",
  modeAgentShort: "А",
  modeHumanShort: "Ч",
  modeMixedShort: "А+Ч",
  rightsOwner: "владелец: последнее слово, нанимает и увольняет, назначает скиллы любой роли",
  rightsCeo:
    "единственный, кто подчиняется Тёме: под ним все отделы; ставит задачи руководителям и ролям без руководителя, задачи, которые Тёма поставил ceo, ceo принимает сам после сверки с инструментом, вердикт с числами — ответом в треде; Тёма может вернуть любую; назначает скиллы руководителям и работникам (team_skills)",
  rightsLead:
    "руководитель отдела (у отдела он один): ставит задачи ролям отдела и принимает их работу, сам подчиняется ceo",
  rightsWorker:
    "делает работу в своей зоне, отчёт числами; задачу Тёме — заявкой своему руководителю (если начальник не сам Тёма)",
  rightsController:
    "независимая проверка: в графе под руководителем отдела, но ни ceo, ни руководители ей задач не ставят, на паузу ставит только Тёма",
  rightsHuman: "человек без ключа роли: задачи ему ставят, отвечает через Тёму или письмом",
  rightsService:
    "служебная учётка без ИИ (бот, скрипт): читает доску и пишет только вопрос, отчёт или заметку; задач ей не ставят, начальником не бывает; без рейтинга, очереди, будильника, памятки и брифа",
  kindCeo: "ceo",
  kindLead: "руководители отделов",
  kindWorker: "исполнители",
  kindController: "независимая проверка",
  kindService: "служебные учётки",
  actionTgeditEdit: "Править посты канала (движок tgedit)",
  actionTgPin: "Закреплять и откреплять посты канала (движок tgedit)",
  actionTgAbout: "Менять описание канала (движок tgedit)",
  actionTgDmRead:
    "Читать ответы тех, кому писали личным сообщением (команда tg_dm_replies; только их чаты, чужие данные)",
  actionTgDm: "Писать одно личное сообщение площадке или человеку без Тёмы (движок tgedit, до 3 в сутки на роль)",
  actionPostText: "Править строку-анонс ждущего поста",
  actionPostOwn: "Класть личный текстовый пост канала (согласует другая роль)",
  actionPoll: "Ставить опрос в канал (согласует другая роль)",
  actionPostApprove: "Согласовать пост канала",
  actionGrantGive: "Передавать выданные права подчинённым (grant_give)",
  actionDriveRead:
    "Читать документы Диска шире своей папки (drive_read): папки подчинённых или весь Диск, только чтение",
  actionDriveSearch: "Искать по Диску шире своей папки (drive_search): папки подчинённых или весь Диск, только чтение",
};
