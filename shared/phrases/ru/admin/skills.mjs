// The words of the server's skills (functions/_lib/skills.mjs): the parts of a SKILL.md built from a prompt and the line about
// skills in the server's instructions. An MCP request is not an admin page: it speaks the default language. A key ending in
// Html is a raw text with angle brackets («skill://<имя>/SKILL.md»), never put into a page.
export default {
  params: "Параметры: {list}.",
  required: "(обязательный)",
  references: "Справочники",
  serverHtml:
    "Скиллы сервера (расширение MCP skills: skills/list; без него — resources/read адреса skill://<имя>/SKILL.md): {names}.",
  ownOneHtml:
    "Скилл твоей роли: {names}. Прочитай его до первого решения в запуске (resources/read skill://<имя>/SKILL.md): его назначили тебе в карточке роли; список — skills в ответе catchup.",
  ownManyHtml:
    "Скилл твоей роли: {names}. Прочитай каждый до первого решения в запуске (resources/read skill://<имя>/SKILL.md): их назначили тебе в карточке роли; список — skills в ответе catchup.",
  accountSkills:
    "Скиллы аккаунта Claude (anthropic-skills:…) общие на все рутины и ролям команды не предназначены — не загружай их; твои скиллы — только эти.",
};
