// Words of the staff script (public/admin/staff.js): the window, the key of a role shown once, moving a role to a new boss,
// toasts. The script reads them with phrase("clientStaff.key") from /admin/phrases.<language>.js
// (functions/_lib/client-phrases.mjs). The key window repeats part of the server's page after hiring (team.token*,
// tokenHtml in functions/_lib/team.mjs).
export default {
  failed: "Не получилось (код {status})",
  undo: "Отменить",
  refreshFailed: "Граф не обновить — перезагрузи страницу.",
  window: "Окно",
  close: "Закрыть",
  roleCard: "Карточка роли",
  noCard: "нет карточки в ответе",
  openFailed: "Не открыть: {error}",
  // the key of a role, shown once
  copy: "скопировать",
  copied: "скопировано",
  keyTitle: "Роль «{name}»: ключ",
  keyRoleId: "id роли: ",
  keyRoleIdHint: " — по нему её находят на доске и в тегах «для-…».",
  keyOnce:
    "Ключ показывается один раз — больше его никто не увидит, в базе только хэш. Потерян — «новый ключ» в карточке роли.",
  keyWhere: "Куда его положить",
  keyStepRoutine:
    "Создать запланированную задачу для этой роли (cron — её расписание); зона, метрика и расписание словами — в брифе роли в её карточке.",
  keyStepSecret:
    "В окружении задачи — секрет для хоста daetotyoma.com: заголовок Authorization, Bearer, значение — ключ выше.",
  keyStepPrompt: "Промпт задачи — ниже, можно как есть.",
  keySaved: "Сохранил, закрыть",
  keyLabel: "Ключ роли",
  // forms of the card and of hiring
  sure: "Да, точно",
  roleDone: "«{name}»: готово",
  done: "Готово",
  // a role on a new boss
  movedTo: "«{role}» теперь подчиняется «{boss}»",
  movedBack: "«{role}» вернулась к «{boss}»",
};
