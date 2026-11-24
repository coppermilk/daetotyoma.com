// Подключение ролей к будильнику: адреса запланированных задач (Claude Code routines) по id роли и имена всего, что с ними связано.
// Одни и те же имена знают воркер go (wake.mjs: адрес запуска и секрет с токеном), блок «Подключение» в карточке роли в «Штате» админки
// (ссылка на задачу, имя окружения, имя секрета) и тесты; руками их нигде больше не пишут.
//
// Что здесь НЕ лежит: токены. Адрес задачи — не секрет: без токена запуска он ничего не открывает (токен у платформы свой на каждую
// задачу, показывается один раз и живёт только в Cloudflare: секрет WAKE_TOKEN_<ID РОЛИ>, см. tokenVar). Токен роли для MCP — тоже
// не здесь: он в окружении задачи.
//
// Новая роль в схеме (shared/org.mjs → CHART) = новая запланированная задача `site:<id>` с триггером API и окружением `site:<id>`
// (claude.ai/code/routines) и строка ниже: тест tests/wake.test.mjs напомнит, если строки нет. У роли, добавленной кнопкой «+ Роль»
// в «Штате» вне схемы, строки может не быть — тогда блок «Подключение» в карточке так и скажет, а роль не будится, пока строку не добавят сюда.

/** id роли → id запланированной задачи (trig_…). Имя задачи в Claude Code — `site:<id роли>`. */
export const ROUTINES = {
  // Штаб. Задача «Стратег-CEO: недельный обзор» заведена раньше остальных (с расписанием, понедельник 08:47 по Вене): к ней нужно добавить триггер API
  strateg: "trig_01HWiPUvjocLWY7ntDuJ1YL9",
  fincontrol: "trig_015peygQqZHAxJjDtceCdf69",
  steuerberater: "trig_017MEf8hKrfLUpjodJGEdrjH",
  lawyer: "trig_01RuunYzfJEsieN1VNbx2ReA",
  // Доход
  "revenue-head": "trig_01QffkiVTDXekd61W6JQ8zy5",
  partnerships: "trig_0163ZqdW4vXPQGZQ5qSUjccH",
  "brand-research": "trig_01SXzHv75g1LQVM6kP2qKPSy",
  merch: "trig_01M5Jxr3vfBVPahzRzFkGimz",
  support: "trig_01TkvjKZ2GB8aWxRHq5cjd9Q",
  events: "trig_01JGTnCMuKSbF43QTuFu8JpT",
  // Аудитория
  "audience-head": "trig_014qS8Qbx1bB3N9BqHNWRcaa",
  "brand-strategist": "trig_0193ho5hQAHaVjFPixknSbZX",
  "channel-scout": "trig_01Tj62511zoS6ZYbuumpHGAS",
  analyst: "trig_01FR6ApSCeMhyw3rrFeTxpWD",
  smm: "trig_01TJYCmwZR1vdzdqHDqbKtJK",
  "creative-junior": "trig_01CWDiKfa1eiTdjexwNGi3LQ",
  // Контент
  "content-head": "trig_0112CF9JCJ7Y4cv4chKwXC33",
  editor: "trig_014L2UHk1eS77A2pDJQKncf9",
  "writers-room": "trig_0163UiefFqLpHBKbeqeCR4bN",
  producer: "trig_013YxpSKnqzG89gUt5t8t12p",
  designer: "trig_01C2yBtymGMwgtu6dbXEMyC3",
  "film-director": "trig_01XDmgariWFEnsGCu9vFzXm3",
  // Сайт
  "site-lead": "trig_019tkhHFRGxTLs9VxNni6eLi",
  "astro-dev": "trig_01QMRU6TfgFnaKYcgMjLSfHm",
  "site-security": "trig_01NE6nc7ivujunUvorBTmwRz",
  architect: "trig_01RKVaLHPZP3ahSjXSGyrsoH",
};

export const ROLE_ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
/** Адрес запуска, который принимает воркер: только платформа Claude Code и только такая форма. */
export const FIRE_RE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]{6,80}\/fire$/;

/** Адрес запуска (POST с токеном задачи). */
export const fireUrl = (trig) => `https://api.anthropic.com/v1/claude_code/routines/${trig}/fire`;
/** Страница задачи в Claude Code: здесь правят промпт, выпускают токен запуска и включают-выключают её. */
export const routinePage = (trig) => `https://claude.ai/code/routines/${trig}`;
/** Имя секрета воркера go с токеном запуска роли: id заглавными, дефис → «_» (site-lead → WAKE_TOKEN_SITE_LEAD). */
export const tokenVar = (role) => `WAKE_TOKEN_${String(role).toUpperCase().replace(/-/g, "_")}`;
/** Имя окружения Claude Code и самой задачи у роли: по id, как договорились с Тёмой 24.11.2026. */
export const envName = (role) => `site:${role}`;
/** Токены запуска у платформы начинаются так (по документации API; для проверки на глаз, а не для отказа: формат может смениться). */
export const FIRE_TOKEN_PREFIX = "sk-ant-oat01-";
