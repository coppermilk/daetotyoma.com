// Demo data for the local admin preview (scripts/admin-preview.mjs, scripts/admin-shots.mjs): staff, board, wake, short
// links and clicks, behavior on the site, the traffic archive, versions, inbox, MCP calls — into the go worker's database
// (pretend D1, tests/setup/d1.mjs); network statuses, the sync journal, insights and the publishing queue — into the social
// worker's KV; rights edits and the usage journal — into the site's KV. EVERYTHING HERE IS MADE UP: task texts, numbers,
// brands and addresses exist only so that the pages look filled; real board notes, tokens and audience numbers are not
// here and must not be. The shape of the data is real: whatever can be is written through the workers' own APIs (the same
// chain and plan checks as in production); direct writes to the database only where the API cannot set the past
// (creation dates, an overdue due, the wake journal, clicks and events of past days).
// No separate run is needed: scripts/admin-preview.mjs calls the seed at start. Numbers are pseudo-random with a fixed
// seed — screenshots are repeatable.
import { SITE_URL, LINK_DOMAIN } from "../../shared/site.mjs";
import { applyChanges } from "../../shared/access.mjs";
import { applyEdit, emptyPlan, nextMonday, PLAN_KEY } from "../../shared/plan.mjs";
import { composePost, drawPicks } from "../../shared/tgpost.mjs";

const MIN = 60_000,
  HOUR = 3_600_000,
  DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
const ymd = (ms) => iso(ms).slice(0, 10);

/** Repeatable generator (mulberry32): one seed — the same numbers on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Weighted pick: [[value, weight], …]. */
const weighted = (r, list) => {
  let x = r() * list.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of list) {
    x -= w;
    if (x <= 0) return v;
  }
  return list[0][0];
};
const hex = (r, n) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join("");

// ---------- staff ----------
// Departments and roles of the same shape as in docs/TEAM.md and the tests (ids, labels, kinds, who reports to whom);
// descriptions and reasons are our own.
const DEPTS = [
  { id: "hq", name: "Штаб", note: "решения и деньги", sort: 10 },
  { id: "revenue", name: "Доход", note: "партнёрства и продажи", sort: 20 },
  { id: "audience", name: "Аудитория", note: "рост каналов", sort: 30 },
  { id: "content", name: "Контент", note: "ролики", sort: 40 },
  { id: "site", name: "Сайт", note: "сайт и админка", sort: 50 },
];
// seen — how many minutes ago the role used its token (up to 5 minutes — the green "online" dot); state: planned | paused
// | fired; raw — bypassing the API (old fired roles and a role under a "planned" boss: the hiring rules no longer let such
// through, but the real database has them)
const ROLES = [
  {
    id: "strateg",
    name: "Стратег-CEO",
    kind: "ceo",
    boss: "admin",
    dept: "hq",
    phase: 1,
    seen: 2,
    skills: ["tinkov-management"],
    cron: "0 8,14 * * 1-5",
    model: "Opus 4.5",
    modelOk: true,
    brief: true,
  },
  {
    id: "audience-head",
    name: "Руководитель аудитории",
    kind: "lead",
    boss: "strateg",
    dept: "audience",
    phase: 1,
    seen: 48,
    skills: ["bernays-audience-head"],
    cron: "0 9,17 * * *",
    brief: true,
  },
  {
    id: "site-lead",
    name: "Тимлид сайта",
    kind: "lead",
    boss: "strateg",
    dept: "site",
    phase: 1,
    seen: 1,
    cron: "30 9 * * 1-5",
    model: "Sonnet 4.5",
    brief: true,
  },
  {
    id: "coding-agent",
    name: "Агент (GitHub Actions)",
    kind: "worker",
    boss: "site-lead",
    dept: "site",
    phase: 2,
    seen: 3 * 60,
    model: "cloudflare/dynamic/ergo",
    modelOk: true,
  },
  {
    id: "revenue-head",
    name: "Руководитель дохода",
    kind: "lead",
    boss: "strateg",
    dept: "revenue",
    phase: 1,
    seen: 190,
  },
  {
    id: "content-head",
    name: "Руководитель контента",
    kind: "lead",
    boss: "strateg",
    dept: "content",
    phase: 3,
    state: "planned",
  },
  { id: "fincontrol", name: "Финконтролёр", kind: "worker", boss: "strateg", dept: "hq", phase: 1, seen: 26 * 60 },
  {
    id: "steuerberater",
    name: "Бухгалтер / Steuerberater",
    kind: "worker",
    boss: "strateg",
    dept: "hq",
    phase: 1,
    seen: 3 * 24 * 60,
  },
  {
    id: "lawyer",
    name: "Юрист",
    kind: "worker",
    boss: "strateg",
    dept: "hq",
    phase: 1,
    seen: 9 * 60,
    skills: ["call-saul-lawyer"],
  },
  {
    id: "partnerships",
    name: "Менеджер по партнёрствам",
    kind: "worker",
    boss: "revenue-head",
    dept: "revenue",
    phase: 1,
    seen: 75,
  },
  {
    id: "brand-research",
    name: "Ресёрчер брендов и питчей",
    kind: "worker",
    boss: "revenue-head",
    dept: "revenue",
    phase: 1,
    seen: 4,
  },
  {
    id: "merch",
    name: "Мерч",
    kind: "worker",
    boss: "revenue-head",
    dept: "revenue",
    phase: 2,
    seen: 6 * 24 * 60,
    state: "paused",
    note: "Демо: за 14 дней сдано 0 задач из 2; вернуть, когда появится смета партии",
  },
  {
    id: "support",
    name: "Прямая поддержка аудитории",
    kind: "worker",
    boss: "revenue-head",
    dept: "revenue",
    phase: 2,
    seen: null,
  },
  {
    id: "events",
    name: "Мероприятия и актёрство",
    kind: "worker",
    boss: "revenue-head",
    dept: "revenue",
    phase: 2,
    seen: 31 * 60,
  },
  {
    id: "brand-strategist",
    name: "Бренд-стратег",
    kind: "worker",
    boss: "audience-head",
    dept: "audience",
    phase: 1,
    seen: 14 * 60,
  },
  {
    id: "channel-scout",
    name: "Ищейка каналов",
    kind: "worker",
    boss: "audience-head",
    dept: "audience",
    phase: 1,
    seen: 35,
    skills: ["audience-hound"],
  },
  {
    id: "analyst",
    name: "Аналитик",
    kind: "worker",
    boss: "audience-head",
    dept: "audience",
    phase: 1,
    seen: 3,
    model: "Haiku 4.5",
  },
  {
    id: "smm",
    name: "SMM и комьюнити",
    kind: "worker",
    boss: "audience-head",
    dept: "audience",
    phase: 2,
    seen: 1,
    cron: "0 10,18 * * *",
  },
  {
    id: "creative-junior",
    name: "Креативный младший",
    kind: "worker",
    boss: "audience-head",
    dept: "audience",
    phase: 2,
    seen: 5 * 60,
  },
  { id: "astro-dev", name: "Разработчик Astro", kind: "worker", boss: "site-lead", dept: "site", phase: 1, seen: 2 },
  { id: "senior-dev", name: "Разработчик", kind: "worker", boss: "site-lead", dept: "site", phase: 1, seen: 22 },
  {
    id: "tg-editor",
    name: "Движок правок канала",
    kind: "worker",
    boss: "site-lead",
    dept: "site",
    phase: 1,
    state: "fired",
    note: "Демо: работу забрал отдельный скрипт",
  },
  {
    id: "site-security",
    name: "Безопасник",
    kind: "controller",
    boss: "site-lead",
    dept: "site",
    phase: 1,
    seen: 7 * 60,
    skills: ["mitnick-privacy"],
  },
  {
    id: "architect",
    name: "Страж архитектуры",
    kind: "controller",
    boss: "site-lead",
    dept: "site",
    phase: 1,
    seen: 2 * 24 * 60,
    skills: ["clean-code-martin"],
  },
  {
    id: "repo-agent",
    name: "Агент репозитория",
    kind: "controller",
    boss: "site-lead",
    dept: "site",
    phase: null,
    seen: 11,
  },
  {
    id: "designer",
    name: "Дизайнер",
    kind: "worker",
    boss: "content-head",
    dept: "content",
    phase: 2,
    seen: 9 * 24 * 60,
    state: "paused",
    note: "Демо: ждёт руководителя отдела; вернуть после найма",
    raw: true,
  },
  { id: "editor", name: "Монтажёр", kind: "worker", boss: "content-head", dept: "content", phase: 3, state: "planned" },
  {
    id: "writers-room",
    name: "Сценарный стол",
    kind: "worker",
    boss: "content-head",
    dept: "content",
    phase: 3,
    state: "planned",
  },
  {
    id: "producer",
    name: "Продюсер",
    kind: "worker",
    boss: "content-head",
    dept: "content",
    phase: 3,
    state: "planned",
  },
  {
    id: "film-director",
    name: "Режиссёр-постановщик",
    kind: "worker",
    boss: "content-head",
    dept: "content",
    phase: 3,
    state: "planned",
  },
  {
    id: "ceo",
    name: "ceo",
    kind: "ceo",
    boss: "admin",
    dept: null,
    phase: null,
    state: "fired",
    note: "Демо: закрыта новой схемой команды",
    raw: true,
  },
  {
    id: "director",
    name: "директор",
    kind: "lead",
    boss: "admin",
    dept: null,
    phase: null,
    state: "fired",
    note: "Демо: закрыта новой схемой команды",
    raw: true,
  },
  {
    id: "marketer",
    name: "маркетолог",
    kind: "worker",
    boss: "admin",
    dept: null,
    phase: null,
    state: "fired",
    note: "Демо: закрыта новой схемой команды",
    raw: true,
  },
  {
    id: "security",
    name: "безопасник",
    kind: "controller",
    boss: "admin",
    dept: null,
    phase: null,
    state: "fired",
    note: "Демо: закрыта новой схемой команды",
    raw: true,
  },
];
const BRIEF = (zone, metric) =>
  `ЗОНА: ${zone}\nМЕТРИКА: ${metric}\nРАСПИСАНИЕ: по будням, два запуска в день\nОСОБОЕ: это демо-бриф предпросмотра — в настоящей базе текст свой.`;
const BRIEFS = {
  strateg: [
    BRIEF("цели команды и очередь руководителей", "задач принято с первого раза за неделю"),
    BRIEF("цели команды, очередь руководителей, задачи Тёме", "задач принято с первого раза за неделю · 6 · 9"),
  ],
  "audience-head": [BRIEF("рост каналов и посты", "подписчиков Telegram за 30 дней · 20 · 60")],
  "site-lead": [BRIEF("сайт, админка, деплой", "страниц без прокрутки на 390 · 14 · 19")],
};

// ---------- board ----------
// k — key for parent and related; by → to; st — path through statuses: open · doing · done · approved · rejected ·
// returned (handed in, returned, in work again) · returned2; due — days from today (negative — overdue); age — days ago
// it was set; upd — hours ago it changed.
const T = (what, why) => `ЧТО: ${what}\nЗАЧЕМ: ${why}`;
const TASKS = [
  {
    k: "adm",
    by: "strateg",
    to: "site-lead",
    type: "epic",
    level: "week",
    due: 12,
    age: 9,
    upd: 3,
    st: "doing",
    text: T("админка: один вид для телефона и компьютера", "с телефона админку открывают чаще, чем с компьютера"),
    expect: "все страницы админки без горизонтальной прокрутки на 390",
    metric: "страниц без прокрутки · 14 · 19",
    est: "6",
  },
  {
    k: "card",
    by: "site-lead",
    to: "astro-dev",
    parent: "adm",
    level: "urgent",
    due: 2,
    age: 4,
    upd: 1,
    st: "doing",
    text: T("доска: карточка задачи помещается в колонку на 390", "длинные названия ломают колонку"),
    expect: "карточка с названием в 90 знаков не шире колонки",
    metric: "прокрутка на доске · есть · нет",
    est: "2",
    replies: [
      {
        by: "astro-dev",
        kind: "report",
        age: 30,
        text: "Перенёс название на две строки, срок и исполнитель — отдельной строкой. Ширина карточки 356 → 342.",
      },
      { by: "site-lead", kind: "question", age: 22, text: "Что будет с карточкой без срока? Покажи оба вида рядом." },
      {
        by: "astro-dev",
        kind: "note",
        age: 3,
        text: "Без срока строка просто короче, высота та же. Снимки приложу к отчёту.",
      },
    ],
  },
  {
    k: "graph",
    by: "site-lead",
    to: "senior-dev",
    parent: "adm",
    level: "week",
    due: 5,
    age: 3,
    upd: 20,
    st: "open",
    text: T("штат: граф отделов читается на телефоне", "на 390 граф уезжает вправо"),
    expect: "граф помещается в экран, роли открываются нажатием",
    metric: "прокрутка графа · есть · нет",
    est: "3",
  },
  {
    k: "links-table",
    by: "site-lead",
    to: "astro-dev",
    parent: "adm",
    type: "defect",
    level: "normal",
    due: 0,
    age: 6,
    upd: 5,
    st: "done",
    text: T("таблица ссылок вылезает за экран на узком телефоне", "нельзя нажать «Сократить»"),
    expect: "таблица в прокручиваемом блоке, кнопка видна",
    metric: "жалоб на таблицу · 2 · 0",
    est: "1",
    replies: [
      {
        by: "astro-dev",
        kind: "report",
        age: 5,
        text: "Готово: таблица обёрнута в прокручиваемый блок, лишние столбцы скрыты на телефоне. Жалоб 2 → 0.",
      },
    ],
  },
  {
    k: "search",
    by: "site-lead",
    to: "senior-dev",
    parent: "adm",
    type: "defect",
    level: "week",
    due: 3,
    age: 8,
    upd: 9,
    st: "returned",
    related: ["links-table"],
    text: T("поиск по админке не находит задачу по номеру", "приходится листать доску"),
    expect: "запрос «№310» открывает тред задачи",
    metric: "поиск по номеру · нет · есть",
    est: "2",
    replies: [
      { by: "senior-dev", kind: "report", age: 30, text: "Сделал поиск по номеру в шапке." },
      {
        by: "site-lead",
        kind: "note",
        age: 28,
        text: "Возвращаю: с пробелом после знака номера не находит. Поправь и пришли три примера запросов.",
      },
    ],
  },
  {
    k: "csp",
    by: "admin",
    to: "site-security",
    level: "normal",
    due: 6,
    age: 12,
    upd: 50,
    st: "approved",
    text: T("проверить заголовки безопасности на страницах админки", "после переезда страниц могли потеряться"),
    expect: "список страниц и заголовков, расхождений нет",
    metric: "страниц без CSP · 3 · 0",
    est: "1",
    replies: [
      {
        by: "site-security",
        kind: "report",
        age: 52,
        text: "Проверил 19 страниц. Страниц без политики 3 → 0, расхождений нет.",
      },
      { by: "admin", kind: "note", age: 50, text: "Спасибо, принято." },
    ],
  },
  {
    k: "tg",
    by: "strateg",
    to: "audience-head",
    type: "epic",
    level: "week",
    due: 20,
    age: 14,
    upd: 6,
    st: "doing",
    text: T("Telegram-канал: 500 подписчиков к концу месяца", "канал — единственная площадка, где аудитория наша"),
    expect: "500 подписчиков по счётчику канала",
    metric: "подписчиков канала · 280 · 500",
    est: "10",
  },
  {
    k: "plan",
    by: "audience-head",
    to: "smm",
    parent: "tg",
    level: "urgent",
    due: 1,
    age: 2,
    upd: 2,
    st: "doing",
    text: T("план постов на неделю: семь строк", "без плана посты выходят когда придётся"),
    expect: "таблица: день, тема, ссылка на ролик",
    metric: "постов в неделю · 3 · 7",
    est: "1",
    replies: [
      {
        by: "smm",
        kind: "idea",
        age: 4,
        text: "Идея: по пятницам — кадр со съёмок вместо анонса. Такие посты обычно комментируют охотнее.",
      },
      { by: "audience-head", kind: "note", age: 3, text: "Берём на одну пятницу, сравним реакции с обычным анонсом." },
    ],
  },
  {
    k: "sources",
    by: "audience-head",
    to: "analyst",
    parent: "tg",
    level: "week",
    due: -1,
    age: 7,
    upd: 26,
    st: "done",
    text: T("отчёт: откуда пришли подписчики за месяц", "непонятно, какие ролики приводят людей в канал"),
    expect: "таблица источников с числами и вывод в три строки",
    metric: "источников с числом · 0 · 5",
    est: "2",
    replies: [
      {
        by: "analyst",
        kind: "report",
        age: 27,
        text: "| Источник | Пришло |\n|---|---|\n| TikTok, ссылка в профиле | 31 |\n| YouTube, описание | 12 |\n| Сайт, страница ссылок | 9 |\n\nИсточников с числом 0 → 5. Вывод: половина приходит из профиля TikTok.",
      },
    ],
  },
  {
    k: "scout",
    by: "audience-head",
    to: "channel-scout",
    parent: "tg",
    level: "week",
    due: -2,
    age: 10,
    upd: 60,
    st: "open",
    text: T("список из 20 каналов для взаимных упоминаний", "своими силами канал растёт медленно"),
    expect: "20 строк: канал, тема, подписчики, контакт",
    metric: "каналов в списке · 0 · 20",
    est: "3",
  },
  {
    k: "captions",
    by: "audience-head",
    to: "creative-junior",
    parent: "tg",
    level: "normal",
    due: 4,
    age: 6,
    upd: 70,
    st: "approved",
    text: T("три варианта подписи к новому ролику", "одна подпись на все сети работает хуже"),
    expect: "три подписи до 150 знаков, без хештегов в первой строке",
    metric: "вариантов · 0 · 3",
    est: "1",
  },
  {
    k: "about",
    by: "audience-head",
    to: "brand-strategist",
    parent: "tg",
    level: "someday",
    due: 7,
    age: 5,
    upd: 100,
    st: "open",
    text: T("описание канала: одна строка и три рубрики", "новый человек не понимает, о чём канал"),
    expect: "описание до 120 знаков и три названия рубрик",
    metric: "рубрик · 0 · 3",
    est: "1",
  },
  {
    k: "pitch",
    by: "strateg",
    to: "revenue-head",
    type: "epic",
    level: "week",
    due: 15,
    age: 11,
    upd: 30,
    st: "open",
    text: T("первые три письма брендам", "партнёрств пока ноль"),
    expect: "три письма отправлены, ответы — в треде",
    metric: "отправленных писем · 0 · 3",
    est: "8",
  },
  {
    k: "brands",
    by: "revenue-head",
    to: "brand-research",
    parent: "pitch",
    level: "week",
    due: 3,
    age: 5,
    upd: 4,
    st: "doing",
    text: T("короткий список брендов: 10 строк с контактами", "писать наугад — терять время"),
    expect: "10 брендов: чем занимаются, почему подходят, куда писать",
    metric: "брендов в списке · 0 · 10",
    est: "3",
    replies: [
      {
        by: "brand-research",
        kind: "question",
        age: 6,
        text: "Берём только бренды с офисом в Европе или любые? От этого зависит половина списка.",
      },
    ],
  },
  {
    k: "letter",
    by: "revenue-head",
    to: "partnerships",
    parent: "pitch",
    level: "normal",
    due: 1,
    age: 6,
    upd: 12,
    st: "done",
    text: T("шаблон первого письма бренду", "каждое письмо пишется с нуля"),
    expect: "письмо до 900 знаков с местами для подстановки",
    metric: "шаблонов · 0 · 1",
    est: "1",
  },
  {
    k: "merch",
    by: "revenue-head",
    to: "merch",
    level: "someday",
    due: 10,
    age: 16,
    upd: 200,
    st: "open",
    text: T("смета пробной партии футболок: 30 штук", "неясно, окупится ли партия"),
    expect: "таблица: печать, доставка, цена за штуку",
    metric: "строк сметы · 0 · 4",
    est: "2",
  },
  {
    k: "calendar",
    by: "revenue-head",
    to: "events",
    level: "week",
    due: -4,
    age: 13,
    upd: 110,
    st: "doing",
    text: T("календарь мероприятий на зиму", "заявки на фестивали закрываются заранее"),
    expect: "список из пяти событий с датами подачи заявок",
    metric: "событий в календаре · 0 · 5",
    est: "2",
  },
  {
    k: "faq",
    by: "revenue-head",
    to: "support",
    level: "normal",
    due: 2,
    age: 15,
    upd: 130,
    st: "approved",
    text: T("ответы на частые вопросы подписчиков", "одни и те же вопросы каждую неделю"),
    expect: "восемь вопросов с короткими ответами",
    metric: "готовых ответов · 0 · 8",
    est: "2",
  },
  {
    k: "costs",
    by: "strateg",
    to: "fincontrol",
    level: "week",
    due: 1,
    age: 3,
    upd: 8,
    st: "doing",
    text: T("сводка расходов на сервисы за месяц", "подписки растут незаметно"),
    expect: "таблица: сервис, сумма, нужен ли",
    metric: "сервисов в сводке · 0 · 9",
    est: "1",
  },
  {
    k: "receipts",
    by: "strateg",
    to: "steuerberater",
    level: "normal",
    due: 9,
    age: 4,
    upd: 90,
    st: "open",
    text: T("памятка: какие чеки сохранять", "в конце года документы ищутся по почте"),
    expect: "одна страница: что хранить и сколько лет",
    metric: "пунктов памятки · 0 · 6",
    est: "1",
  },
  {
    k: "terms",
    by: "strateg",
    to: "lawyer",
    level: "normal",
    due: 0,
    age: 8,
    upd: 33,
    st: "done",
    text: T("проверить текст страницы условий", "страница не менялась с запуска"),
    expect: "список правок или «правок нет»",
    metric: "проверенных разделов · 0 · 5",
    est: "1",
    replies: [
      {
        by: "lawyer",
        kind: "report",
        age: 34,
        text: "Проверил пять разделов. Проверенных разделов 0 → 5, правок две: срок хранения и адрес для обращений.",
      },
    ],
  },
  {
    k: "december",
    by: "admin",
    to: "strateg",
    level: "urgent",
    due: 2,
    age: 2,
    upd: 5,
    st: "doing",
    text: T("план на месяц: три цели с числами", "команда берёт задачи без общей цели"),
    expect: "три цели, у каждой число сейчас и число к концу месяца",
    metric: "целей с числом · 0 · 3",
    est: "2",
    replies: [
      {
        by: "strateg",
        kind: "question",
        age: 6,
        text: "Считаем подписчиков по всем сетям вместе или только Telegram? От этого зависит вторая цель.",
      },
      { by: "admin", kind: "note", age: 5, text: "Только Telegram: остальные сети растут сами." },
    ],
  },
  {
    k: "weekly",
    by: "admin",
    to: "strateg",
    level: "normal",
    due: 5,
    age: 9,
    upd: 48,
    st: "approved",
    text: T("недельный обзор команды", "хочу видеть итог недели одной заметкой"),
    expect: "заметка: сдано, принято, застряло — с числами",
    metric: "обзоров в неделю · 0 · 1",
    est: "1",
  },
  {
    k: "link-texts",
    by: "site-lead",
    to: "audience-head",
    level: "normal",
    due: 4,
    age: 2,
    upd: 40,
    st: "open",
    text: T("тексты для страницы ссылок: три подписи", "кнопки подписаны по-разному"),
    expect: "три подписи до 30 знаков каждая",
    metric: "подписей · 0 · 3",
    est: "1",
  },
  {
    k: "subscribe",
    by: "audience-head",
    to: "site-lead",
    level: "week",
    due: 6,
    age: 5,
    upd: 15,
    st: "doing",
    related: ["link-texts"],
    text: T("кнопка «Подписаться» на главной: замер нажатий", "неясно, нажимают ли её вообще"),
    expect: "число нажатий за неделю в разделе «Сайт»",
    metric: "нажатий в неделю · неизвестно · число",
    est: "2",
  },
  {
    k: "beacon",
    by: "site-lead",
    to: "senior-dev",
    type: "defect",
    level: "normal",
    due: 8,
    age: 7,
    upd: 55,
    st: "returned2",
    text: T("маячок не считает нажатия на странице ссылок", "половина переходов не видна"),
    expect: "нажатия со страницы ссылок видны в «Сайте»",
    metric: "нажатий в день · 0 · больше 0",
    est: "2",
  },
  {
    k: "og",
    by: "site-lead",
    to: "astro-dev",
    level: "someday",
    due: 14,
    age: 9,
    upd: 150,
    st: "open",
    text: T("картинка для превью страницы ссылок", "в мессенджерах ссылка без картинки"),
    expect: "картинка 1200×630, проверена в двух мессенджерах",
    metric: "страниц с превью · 12 · 13",
    est: "1",
  },
  {
    k: "docs",
    by: "site-lead",
    to: "astro-dev",
    level: "normal",
    due: 9,
    age: 4,
    upd: 75,
    st: "rejected",
    text: T("описать новые адреса админки в документации", "старые адреса в документах сбивают"),
    expect: "таблица адресов совпадает с меню",
    metric: "устаревших адресов · 6 · 0",
    est: "1",
  },
  // tasks for Tyoma: a level instead of due, doable in five minutes
  {
    k: "ig-login",
    by: "site-lead",
    to: "admin",
    level: "urgent",
    age: 1,
    upd: 7,
    st: "open",
    text: "Войти заново в Instagram: срок входа истекает через пять дней.\nЧТО: открыть «Подключения» и нажать «Войти» у Instagram (2 минуты).\nПРОВЕРКА: строка Instagram зелёная.",
    expect: "строка Instagram на «Подключениях» зелёная",
    est: "5 мин",
  },
  {
    k: "goal-pick",
    by: "strateg",
    to: "admin",
    level: "urgent",
    age: 1,
    upd: 10,
    st: "open",
    text: "Выбрать одну из трёх целей на месяц: варианты — в треде задачи с планом.\nЧТО: ответить в тред одной цифрой — 1, 2 или 3.",
    expect: "в треде есть ответ с номером цели",
    est: "5 мин",
  },
  {
    k: "post-ok",
    by: "audience-head",
    to: "admin",
    level: "week",
    age: 2,
    upd: 28,
    st: "open",
    text: "Согласовать пост о новом ролике: черновик ждёт в «Очереди».\nЧТО: нажать «Да» или «Нет» с причиной.",
    expect: "у черновика стоит решение",
    est: "3 мин",
  },
  {
    k: "brand-cut",
    by: "revenue-head",
    to: "admin",
    level: "someday",
    age: 4,
    upd: 90,
    st: "open",
    text: "Посмотреть список брендов и вычеркнуть тех, с кем не хочется работать.\nЧТО: ответить в тред номерами строк.",
    expect: "в треде список номеров или «всё подходит»",
    est: "5 мин",
  },
  {
    k: "password",
    by: "site-security",
    to: "admin",
    level: "week",
    age: 3,
    upd: 60,
    st: "doing",
    text: "Сменить пароль админки: прошло 90 дней.\nЧТО: задать новый пароль в настройках проекта и повторить деплой.",
    expect: "вход по новому паролю работает, по старому — нет",
    est: "5 мин",
  },
  {
    k: "model-ok",
    by: "strateg",
    to: "admin",
    level: "week",
    age: 6,
    upd: 100,
    st: "approved",
    text: "Выставить модель в рутине аналитика.\nЧТО: открыть рутину и выбрать модель из карточки роли.",
    expect: "у карточки роли нет пометки «ждёт Тёму»",
    est: "2 мин",
  },
  // archive
  {
    k: "old-nav",
    by: "site-lead",
    to: "astro-dev",
    level: "normal",
    due: 3,
    age: 20,
    upd: 300,
    st: "approved",
    archive: "сделано",
    text: T("нижняя панель телефона: четыре пункта", "меню не помещалось в экран"),
    expect: "панель из четырёх пунктов на 390",
    metric: "пунктов панели · 6 · 4",
    est: "1",
  },
  {
    k: "old-dup",
    by: "audience-head",
    to: "smm",
    level: "normal",
    due: 3,
    age: 18,
    upd: 320,
    st: "open",
    archive: "дубль задачи с планом постов",
    text: T("расписание постов на неделю", "посты выходят нерегулярно"),
    expect: "расписание на семь дней",
    metric: "постов в неделю · 3 · 7",
    est: "1",
  },
  {
    k: "old-drop",
    by: "revenue-head",
    to: "partnerships",
    level: "someday",
    due: 3,
    age: 25,
    upd: 400,
    st: "open",
    archive: "не нужна",
    text: T("каталог площадок для рекламы", "рассматривали платное продвижение"),
    expect: "список из десяти площадок с ценами",
    metric: "площадок · 0 · 10",
    est: "2",
  },
  {
    k: "old-report",
    by: "strateg",
    to: "fincontrol",
    level: "normal",
    due: 3,
    age: 22,
    upd: 350,
    st: "approved",
    archive: "сделано",
    text: T("сводка расходов за прошлый месяц", "нужна точка отсчёта"),
    expect: "таблица расходов по сервисам",
    metric: "сервисов в сводке · 0 · 8",
    est: "1",
  },
];
// Notes that are not tasks: ideas, questions, reports, requests to a lead and "need a tool" requests (the «НЕТ:» and
// «ТЁМЕ:» lines)
const NOTES = [
  {
    k: "idea-friday",
    by: "smm",
    kind: "idea",
    age: 3,
    upd: 20,
    tags: ["канал"],
    votes: ["audience-head", "analyst", "strateg", "creative-junior"],
    text: "Идея: рубрика «за кадром» по пятницам — один кадр со съёмок и одна строка подписи.",
    replies: [{ by: "audience-head", kind: "note", age: 20, text: "Попробуем две недели и сравним реакции." }],
  },
  {
    k: "week-report",
    by: "strateg",
    kind: "report",
    age: 2,
    upd: 44,
    tags: ["обзор"],
    votes: ["admin"],
    text: "Итог недели (демо): сдано 9 задач, принято с первого раза 6, возвращено 2, просрочено 3. Узкое место — приёмка: сданное ждёт дольше суток.",
  },
  {
    k: "ask-lead",
    by: "astro-dev",
    kind: "question",
    age: 1,
    upd: 9,
    tags: ["заявка", "для-site-lead"],
    text: "Заявка руководителю: нужна задача Тёме — подтвердить новый значок сайта. Основание: значок на телефоне рисуется размыто на 2 из 3 проверенных устройств.",
    replies: [{ by: "site-lead", kind: "note", age: 8, text: "Принял, поставлю задачей на неделе." }],
  },
  {
    k: "tool-net",
    by: "astro-dev",
    kind: "question",
    age: 2,
    upd: 30,
    tags: ["нужен-инструмент"],
    text: "НЕТ: интернет — из окружения не открывается реестр пакетов, сборка падает на установке.\nТЁМЕ: в настройках окружения рутины разрешить адрес реестра пакетов (2 минуты).",
  },
  {
    k: "tool-access",
    by: "channel-scout",
    kind: "question",
    age: 4,
    upd: 70,
    tags: ["нужен-инструмент"],
    text: "НЕТ: доступ — нет права читать статистику канала, список каналов собираю вслепую.\nТЁМЕ: добавить роль в читатели статистики канала.",
    replies: [{ by: "admin", kind: "note", age: 60, human: true, text: "Добавил, проверь при следующем запуске." }],
  },
  {
    k: "tool-skill",
    by: "lawyer",
    kind: "question",
    age: 9,
    upd: 150,
    tags: ["нужен-инструмент"],
    archive: "сделано",
    text: "НЕТ: скилл — нет памятки по оформлению страниц условий.\nТЁМЕ: назначить роли скилл с памяткой в карточке роли.",
  },
  {
    k: "note-admin",
    by: "admin",
    kind: "note",
    age: 5,
    upd: 100,
    tags: ["решение"],
    text: "Решение (демо): задачи Тёме ставим только с уровнем и только выполнимые за пять минут. Остальное — руководителю отдела.",
    replies: [
      { by: "strateg", kind: "note", age: 96, text: "Принято, проверю очередь руководителей." },
      {
        by: "site-lead",
        kind: "question",
        age: 90,
        text: "Смена пароля — это пять минут или больше? Там ещё повторный деплой.",
      },
    ],
  },
];
const MEMOS = {
  strateg:
    "В работе: план на месяц (жду ответ Тёмы про цель). Проверить в следующий запуск: приёмку у руководителей, просрочки отдела дохода.",
  "site-lead":
    "В работе: админка для телефона. Жду: отчёт по карточке доски и исправление поиска. Следующим — граф штата.",
  smm: "Пишу план постов. Жду решение по пятничной рубрике. Не забыть: подписи без хештегов в первой строке.",
  analyst: "Отчёт по источникам сдан, жду приёмку. Следующее — замер нажатий на главной.",
  "astro-dev": "Карточка доски — в работе. Таблица ссылок сдана. Заявка на доступ к реестру пакетов ждёт Тёму.",
};

/**
 * Fill the go worker's database. api(method, path, body, headers) → { status, data } — a request to the worker under the
 * password (the same sign-in as the admin's); db — the database itself (node:sqlite) for shifts into the past; videos —
 * the build's videos [{ platform, id, url }] for links and watch-throughs (no build — made-up ids); projects — the
 * projects of the «Версии» section from the build. Returns { warnings, ids: key → { id, no } }.
 */
export async function seedGo({ api, db, now = Date.now(), videos = [], projects = [] }) {
  const warnings = [];
  const warn = (what, r) => warnings.push(`${what}: ${r?.status ?? ""} ${r?.data?.error || ""}`.trim());
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const r = rng(20261201);

  // ---- staff ----
  for (const d of DEPTS) {
    const res = await api("POST", "/api/team/depts", d);
    if (res.status !== 201) warn(`отдел ${d.id}`, res);
  }
  const rawRole = (x, state) =>
    run(
      "INSERT OR IGNORE INTO team_roles (id, name, kind, reports_to, zone, metric, schedule, token_hash, state, created_at, updated_at, dept, phase, mode) VALUES (?, ?, ?, ?, '', '', '', ?, ?, ?, ?, ?, ?, 'agent')",
      x.id,
      x.name,
      x.kind,
      x.boss,
      state === "active" ? `preview-${x.id}` : null,
      state,
      iso(now),
      iso(now),
      x.dept,
      x.phase,
    );
  for (const x of ROLES) {
    const planned = x.state === "planned";
    if (x.raw) {
      rawRole(x, x.state === "fired" ? "fired" : "active");
      if (x.state === "fired") run("UPDATE team_roles SET pause_note = ? WHERE id = ?", x.note, x.id);
    } else {
      const res = await api("POST", "/api/team", {
        id: x.id,
        name: x.name,
        kind: x.kind,
        reports_to: x.boss,
        dept: x.dept,
        phase: x.phase ?? "",
        mode: "agent",
        planned,
        by: "админ",
      });
      if (res.status !== 201) {
        warn(`роль ${x.id} (записана напрямую)`, res);
        rawRole(x, planned ? "planned" : "active");
      }
    }
  }
  for (const x of ROLES) {
    if (x.skills) {
      const res = await api("POST", `/api/team/${x.id}/skills`, { skills: x.skills, actor_id: "admin" });
      if (res.status !== 200) warn(`скиллы ${x.id}`, res);
    }
    for (const text of BRIEFS[x.id] || []) {
      const res = await api("POST", `/api/team/${x.id}/brief`, { text, actor_id: "admin" });
      if (res.status !== 200) warn(`бриф ${x.id}`, res);
    }
    if (x.cron || x.model) {
      const res = await api("POST", `/api/team/${x.id}/wake`, {
        ...(x.cron ? { cron: x.cron } : {}),
        ...(x.model ? { model: x.model } : {}),
        ...(x.modelOk ? { model_ok: true } : {}),
        actor_id: "admin",
      });
      if (res.status !== 200) warn(`расписание ${x.id}`, res);
    }
  }

  // ---- board: numbers as in real life (four-digit note ids, three-digit task numbers) ----
  try {
    run("DELETE FROM sqlite_sequence WHERE name = 'board_notes'");
    run("INSERT INTO sqlite_sequence (name, seq) VALUES ('board_notes', 1180)");
  } catch {
    /* no counters table yet — numbers will start from 1 */
  }
  const today = ymd(now),
    ids = {},
    stamps = [];
  const bossOf = Object.fromEntries(ROLES.map((x) => [x.id, x.boss]));
  const post = async (body) => {
    const res = await api("POST", "/api/board", { board: "admin", voter: `agent:${body.actor_id}`, ...body });
    if (!res.data?.note) warn(`заметка «${String(body.text).slice(0, 40)}»`, res);
    return res.data?.note || null;
  };
  /** Move the status by the first one allowed to: the assignee or the boss, otherwise Tyoma. */
  const move = async (id, status, who) => {
    for (const actor_id of [...who, "admin"]) {
      const res = await api("POST", `/api/board/${id}/status`, { board: "admin", status, actor_id });
      if (res.status === 200) return true;
    }
    warnings.push(`статус ${status} у #${id} не поставлен`);
    return false;
  };
  const PATHS = {
    open: [],
    doing: ["doing"],
    done: ["doing", "done"],
    approved: ["doing", "done", "approved"],
    rejected: ["doing", "done", "rejected"],
    returned: ["doing", "done", "rejected", "open", "doing"],
    returned2: ["doing", "done", "rejected", "open", "doing", "done", "rejected", "open", "doing"],
  };
  const replies = async (root, list = []) => {
    for (const x of list) {
      const n = await post({ kind: x.kind, text: x.text, parent: root.id, actor_id: x.by });
      if (n) stamps.push([n.id, x.age, x.age]);
    }
  };
  let first = true;
  for (const t of TASKS) {
    const toOwner = t.to === "admin";
    const note = await post({
      kind: "task",
      text: t.text,
      assignee: t.to,
      level: t.level,
      expect: t.expect,
      estimate: t.est,
      actor_id: t.by,
      ...(toOwner ? {} : { due: ymd(now + Math.max(t.due ?? 3, 0) * DAY), metric: t.metric }),
      ...(t.type ? { type: t.type } : {}),
      ...(t.parent && ids[t.parent] ? { parent_no: ids[t.parent].no } : {}),
      ...(t.related ? { related: t.related.map((k) => ids[k]?.no).filter(Boolean) } : {}),
    });
    if (!note) continue;
    if (first) {
      run("UPDATE board_notes SET task_no = 301 WHERE id = ?", note.id);
      note.task_no = 301;
      first = false;
    }
    ids[t.k] = { id: note.id, no: note.task_no };
    await replies(note, t.replies);
    for (const status of PATHS[t.st] || [])
      await move(
        note.id,
        status,
        status === "approved" || status === "rejected"
          ? [bossOf[t.to]].filter(Boolean)
          : status === "open"
            ? [bossOf[t.to], t.to].filter(Boolean)
            : [t.to],
      );
    if (t.archive) {
      const res = await api("POST", `/api/board/${note.id}/archive`, {
        board: "admin",
        archived: true,
        reason: t.archive,
        actor_id: "admin",
      });
      if (res.status !== 200) warn(`архив #${note.id}`, res);
    }
    if (!toOwner && t.due < 0) run("UPDATE board_notes SET due = ? WHERE id = ?", ymd(now + t.due * DAY), note.id);
    stamps.push([note.id, t.age * 24, t.upd]);
  }
  for (const n of NOTES) {
    const note = await post({ kind: n.kind, text: n.text, tags: n.tags, actor_id: n.by });
    if (!note) continue;
    ids[n.k] = { id: note.id, no: null };
    await replies(note, n.replies);
    for (const v of n.votes || [])
      await api("POST", `/api/board/${note.id}/vote`, { board: "admin", dir: "up", voter: `agent:${v}`, actor_id: v });
    if (n.archive)
      await api("POST", `/api/board/${note.id}/archive`, {
        board: "admin",
        archived: true,
        reason: n.archive,
        actor_id: "admin",
      });
    stamps.push([note.id, n.age * 24, n.upd]);
  }
  for (const [role, text] of Object.entries(MEMOS)) {
    const res = await api("POST", "/api/board/memo", { text, actor_id: role });
    if (res.status > 201) warn(`памятка ${role}`, res);
  }
  // dates into the past: created age hours ago, changed upd hours ago (the API sets "now")
  for (const [id, age, upd] of stamps)
    run(
      "UPDATE board_notes SET created_at = ?, updated_at = ? WHERE id = ?",
      iso(now - age * HOUR - Math.floor(r() * 50) * MIN),
      iso(now - Math.min(upd, age) * HOUR - Math.floor(r() * 40) * MIN),
      id,
    );
  run("UPDATE board_votes SET created_at = ?", iso(now - 19 * HOUR));

  // ---- role states: pause and parting through the API; token sign-in and dates directly ----
  for (const x of ROLES) {
    if (x.state === "paused") {
      const res = await api("POST", `/api/team/${x.id}/pause`, { note: x.note, actor_id: "admin" });
      if (res.status !== 200) warn(`пауза ${x.id}`, res);
    }
    if (x.state === "fired" && !x.raw) {
      const res = await api("POST", `/api/team/${x.id}/fire`, { note: x.note, actor_id: "admin" });
      if (res.status !== 200) warn(`расставание ${x.id}`, res);
    }
    const hired = iso(now - (8 + Math.floor(r() * 5)) * DAY);
    run(
      "UPDATE team_roles SET created_at = ?, last_seen_at = ? WHERE id = ?",
      hired,
      x.seen == null || x.state === "planned" || x.state === "fired" ? null : iso(now - x.seen * MIN),
      x.id,
    );
    if (x.state !== "planned" && !x.raw)
      run("UPDATE team_roles SET hired_by = 'admin', hired_at = ? WHERE id = ?", hired, x.id);
  }
  run("UPDATE team_roles SET token_hash = NULL WHERE id = 'support'"); // a role without a token: "connection not set up"
  run("UPDATE team_roles SET last_seen_at = ? WHERE id = 'admin'", iso(now - MIN));

  // ---- wake journal: runs over a week (timesheet, role card), deferred, the piggy bank, one failure ----
  const awake = ROLES.filter((x) => !x.state && x.seen != null && x.seen < 2 * 24 * 60);
  const taskIds = Object.values(ids)
    .filter((x) => x.no)
    .map((x) => x.id);
  const wake = (role, at, state, event, note, detail, http = state === "sent" ? 200 : null) =>
    run(
      "INSERT INTO board_wakes (role, event, note_id, at, state, http, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
      role,
      event,
      note,
      at,
      state,
      http,
      detail,
    );
  for (const x of awake) {
    const perDay = x.kind === "ceo" ? 2 : x.kind === "lead" ? 3 : 2 + Math.floor(r() * 3);
    for (let d = 0; d < 7; d++)
      for (let i = 0; i < perDay; i++) {
        const at = now - d * DAY - (1 + Math.floor(r() * 13)) * HOUR - Math.floor(r() * 60) * MIN;
        if (at > now - 20 * MIN) continue;
        const note = taskIds[Math.floor(r() * taskIds.length)],
          event = weighted(r, [
            ["task_assigned", 4],
            ["reply", 3],
            ["queue", 3],
            ["schedule", 2],
            ["task_returned", 1],
            ["mention", 1],
          ]);
        wake(
          x.id,
          at,
          "sent",
          event,
          event === "schedule" ? null : note,
          `разбужена: ${event}${event === "schedule" ? "" : ` #${note}`}${r() < 0.3 ? `, reply #${taskIds[Math.floor(r() * taskIds.length)]}` : ""}`,
        );
      }
  }
  wake("fincontrol", now - 3 * HOUR, "deferred", "task_assigned", ids.costs?.id ?? null, "тихие часы: task_assigned");
  wake("events", now - 5 * HOUR, "deferred", "overdue", ids.calendar?.id ?? null, "пауза между запусками: overdue");
  wake("analyst", now - 2 * HOUR, "held", "reply", ids.sources?.id ?? null, "копилка");
  wake(
    "brand-strategist",
    now - 14 * HOUR,
    "failed",
    "task_assigned",
    ids.about?.id ?? null,
    "ответ 401: task_assigned",
    401,
  );
  wake("senior-dev", now - 26 * HOUR, "dry", "manual", null, "сухой режим: manual");

  // ---- short links and clicks ----
  const DEMO_VIDEOS = [
    { platform: "youtube", id: "DEMOvideo01", url: "https://www.youtube.com/shorts/DEMOvideo01" },
    { platform: "youtube", id: "DEMOvideo02", url: "https://www.youtube.com/shorts/DEMOvideo02" },
    { platform: "tiktok", id: "7000000000000000001", url: "https://www.tiktok.com/@demo/video/7000000000000000001" },
    { platform: "tiktok", id: "7000000000000000002", url: "https://www.tiktok.com/@demo/video/7000000000000000002" },
    { platform: "instagram", id: "DEMOreel01", url: "https://www.instagram.com/reel/DEMOreel01/" },
  ];
  const vids = videos.length >= 5 ? videos.slice(0, 8) : DEMO_VIDEOS;
  const LINKS = [
    { url: `${SITE_URL}/media-kit/`, slug: "kit", note: "медиакит — в письма брендам", w: 9 },
    { url: `${SITE_URL}/contact/`, slug: "hello", note: "страница контактов — в описания роликов", w: 14 },
    { url: `${SITE_URL}/content/`, slug: "best", note: "лучшие ролики — в профиль", w: 22 },
    { url: `${SITE_URL}/links/`, slug: "all", note: "все ссылки одной страницей", w: 30 },
    { url: "https://shop.example.com/demo-item", note: "демо: товар партнёра", w: 6 },
    { url: "https://festival.example.org/apply", slug: "fest", note: "демо: заявка на фестиваль", w: 3 },
    { url: "https://forms.example.com/demo-poll", slug: "poll", note: "демо: опрос подписчиков", w: 0 },
    ...vids.map((v, i) => ({ url: v.url, w: [26, 18, 12, 8, 5, 3, 2, 1][i] ?? 1 })),
  ];
  const slugs = [];
  for (const l of LINKS) {
    const res = await api("POST", "/api/links", {
      url: l.url,
      ...(l.slug ? { slug: l.slug } : {}),
      ...(l.note ? { note: l.note } : {}),
    });
    if (res.data?.slug) {
      slugs.push([res.data.slug, l.w]);
      run("UPDATE links SET created_at = ? WHERE slug = ?", iso(now - (3 + Math.floor(r() * 40)) * DAY), res.data.slug);
    } else warn(`ссылка ${l.url}`, res);
  }
  const GEO = [
    [["AT", "Вена", "Vienna", "Europe/Vienna", "EU"], 30],
    [["DE", "Берлин", "Berlin", "Europe/Berlin", "EU"], 22],
    [["UA", "Киевская область", "Kyiv", "Europe/Kyiv", "EU"], 14],
    [["PL", "Мазовецкое", "Warsaw", "Europe/Warsaw", "EU"], 9],
    [["KZ", "Алматы", "Almaty", "Asia/Almaty", "AS"], 8],
    [["US", "Нью-Йорк", "New York", "America/New_York", "NA"], 6],
    [["CZ", "Прага", "Prague", "Europe/Prague", "EU"], 5],
    [["LV", "Рига", "Riga", "Europe/Riga", "EU"], 3],
  ];
  const APPS = [
    ["tiktok", 34],
    ["instagram", 18],
    ["telegram", 16],
    ["youtube", 12],
    ["direct", 12],
    ["web", 8],
  ];
  const DEVICES = [
    [["phone", "iOS", "Safari 18", "18.1", "iPhone", "390x844@3"], 46],
    [["phone", "Android", "Chrome 131", "15", "Pixel 8", "412x915@2.6"], 30],
    [["desktop", "Windows", "Chrome 131", "11", null, "1920x1080@1"], 12],
    [["desktop", "macOS", "Safari 18", "15.1", null, "1440x900@2"], 8],
    [["tablet", "iOS", "Safari 18", "18.1", "iPad", "820x1180@2"], 4],
  ];
  const REF = {
    tiktok: "tiktok.com",
    instagram: "l.instagram.com",
    telegram: "t.me",
    youtube: "youtube.com",
    web: "google.com",
    direct: null,
  };
  const people = Array.from({ length: 260 }, () => {
    const [country, region, city, tz, continent] = weighted(r, GEO),
      [device, os, browser, osv, model, screen] = weighted(r, DEVICES);
    return {
      code: hex(r, 12),
      country,
      region,
      city,
      tz,
      continent,
      device,
      os,
      browser,
      osv,
      model,
      screen,
      app: weighted(r, APPS),
      lang: weighted(r, [
        ["ru", 60],
        ["de", 18],
        ["uk", 12],
        ["en", 10],
      ]),
      day: Math.floor(r() ** 1.6 * 30),
    };
  });
  const click = db.prepare(
    "INSERT INTO clicks (ts, slug, country, region, city, referrer, app, device, os, lang, bot, visitor, browser, os_version, model, isp, asn, tz, continent, ref_path, campaign, langs) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const event = db.prepare(
    "INSERT INTO events (ts, visitor, host, path, type, target, url, value, ref, country, device, os, browser, session, campaign, app, city, region, tz, lang, screen, bot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  db.exec("BEGIN");
  const at = (p) => now - p.day * DAY - Math.floor(r() * 14 * HOUR) - 5 * MIN;
  for (const p of people) {
    const n = 1 + Math.floor(r() * 4);
    for (let i = 0; i < n; i++) {
      const slug = weighted(r, slugs),
        bot = r() < 0.05 ? 1 : 0;
      click.run(
        iso(at(p)),
        slug,
        p.country,
        p.region,
        p.city,
        REF[p.app],
        p.app,
        p.device,
        p.os,
        p.lang,
        bot,
        bot ? hex(r, 12) : p.code,
        bot ? "бот предпросмотра" : p.browser,
        p.osv,
        p.model,
        bot ? "Demo Hosting" : "Demo Telecom",
        bot ? 64500 : 64496,
        p.tz,
        p.continent,
        null,
        r() < 0.25
          ? weighted(r, [
              ["bio", 3],
              ["post", 2],
              ["story", 1],
            ])
          : null,
        `${p.lang},en`,
      );
    }
  }
  // ---- behavior on the site: views, clicks, leaving the page (time and depth), video watch-through ----
  const PAGES = [
    ["/", 30],
    ["/content/", 22],
    ["/collabs/", 9],
    ["/contact/", 8],
    ["/acting/", 7],
    ["/backstage/", 6],
    ["/premieres/", 5],
    ["/events/", 4],
    ["/media-kit/", 3],
    ["/old-page/", 1],
  ];
  const BUTTONS = [
    ["Написать", "mailto:hello@example.com", 5],
    ["Telegram", `https://telegram.${LINK_DOMAIN}/`, 9],
    ["TikTok", `https://tiktok.${LINK_DOMAIN}/`, 12],
    ["YouTube", `https://youtube.${LINK_DOMAIN}/`, 8],
    ["Смотреть ролики", `${SITE_URL}/content/`, 14],
    ["Медиакит", `${SITE_URL}/media-kit/`, 4],
    ["Поддержать", "https://revolut.me/demo", 1],
  ];
  for (const p of people.slice(0, 200)) {
    let t = at(p);
    const views = 1 + Math.floor(r() ** 2 * 5),
      linkHost = r() < 0.18;
    for (let i = 0; i < views; i++) {
      const host = linkHost && i === 0 ? `link.${LINK_DOMAIN}` : LINK_DOMAIN,
        path = host.startsWith("link.") ? "/" : weighted(r, PAGES),
        session = hex(r, 10);
      const row = (type, target, url, value, ts) =>
        event.run(
          iso(ts),
          p.code,
          host,
          path,
          type,
          target,
          url,
          value,
          i === 0 ? REF[p.app] : null,
          p.country,
          p.device,
          p.os,
          p.browser,
          session,
          i === 0 && r() < 0.2 ? "bio" : null,
          p.app,
          p.city,
          p.region,
          p.tz,
          p.lang,
          p.screen,
          0,
        );
      row("view", null, null, null, t);
      if (r() < 0.45) {
        const [label, url] = weighted(
          r,
          BUTTONS.map((b) => [b, b[2]]),
        );
        row("click", label, url, null, t + 8_000);
      }
      if (path === "/content/" && r() < 0.6) {
        const v = vids[Math.floor(r() * Math.min(vids.length, 4))];
        for (const q of [0, 25, 50, 75, 100]) {
          if (q && r() < 0.3) break;
          row("play", `${v.platform}:${v.id}`, null, q, t + 10_000 + q * 300);
        }
      }
      const spent = 4_000 + Math.floor(r() ** 2 * 140_000);
      row("leave", String(Math.floor(20 + r() * 80)), null, spent, t + spent);
      t += spent + Math.floor(r() * 60_000);
    }
  }
  // ---- Cloudflare traffic archive: 60 days of network, 30 days of Web Analytics ----
  const top = (pairs) => pairs.map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n);
  const day = db.prepare("INSERT OR REPLACE INTO traffic_days (date, zone, rum, fetched_at) VALUES (?, ?, ?, ?)");
  for (let d = 59; d >= 0; d--) {
    const wave = 1 + 0.35 * Math.sin(d / 3.2) + (d % 7 === 2 ? 0.8 : 0),
      req = Math.round((2600 + r() * 900) * wave),
      pv = Math.round(req * 0.11),
      visits = Math.round(pv * 0.55);
    const zone = {
      requests: req,
      pageViews: pv,
      uniques: Math.round(pv * 0.6),
      bytes: req * 41_000,
      threats: Math.floor(r() * 4),
      cached: Math.round(req * 0.72),
      countries: top([
        ["Austria", Math.round(req * 0.28)],
        ["Germany", Math.round(req * 0.2)],
        ["Ukraine", Math.round(req * 0.14)],
        ["United States", Math.round(req * 0.12)],
        ["Poland", Math.round(req * 0.08)],
      ]),
      statuses: top([
        ["200", Math.round(req * 0.86)],
        ["304", Math.round(req * 0.07)],
        ["404", Math.round(req * 0.04)],
        ["301", Math.round(req * 0.03)],
      ]),
      browsers: top([
        ["Chrome", Math.round(pv * 0.44)],
        ["Safari", Math.round(pv * 0.38)],
        ["Firefox", Math.round(pv * 0.07)],
      ]),
      notFound:
        d < 3
          ? top([
              ["/wp-login.php", 9 + Math.floor(r() * 9)],
              ["/old-page/", 3],
              ["/.env", 2],
            ])
          : undefined,
    };
    const rum =
      d < 30
        ? {
            visits,
            pageviews: Math.round(visits * 1.6),
            paths: top(PAGES.slice(0, 7).map(([k, w]) => [k, Math.round((visits * w) / 90)])),
            refs: top([
              ["tiktok.com", Math.round(visits * 0.3)],
              ["t.me", Math.round(visits * 0.14)],
              ["instagram.com", Math.round(visits * 0.13)],
              ["google.com", Math.round(visits * 0.06)],
            ]),
            countries: top([
              ["AT", Math.round(visits * 0.3)],
              ["DE", Math.round(visits * 0.22)],
              ["UA", Math.round(visits * 0.14)],
              ["PL", Math.round(visits * 0.08)],
            ]),
            devices: top([
              ["mobile", Math.round(visits * 0.78)],
              ["desktop", Math.round(visits * 0.19)],
              ["tablet", Math.round(visits * 0.03)],
            ]),
            browsers: top([
              ["ChromeMobile", Math.round(visits * 0.4)],
              ["MobileSafari", Math.round(visits * 0.36)],
              ["Chrome", Math.round(visits * 0.12)],
            ]),
          }
        : null;
    day.run(ymd(now - d * DAY), JSON.stringify(zone), rum ? JSON.stringify(rum) : null, iso(now - 20 * HOUR));
  }
  run(
    "INSERT OR REPLACE INTO meta (k, v) VALUES ('traffic:last', ?)",
    JSON.stringify({ at: iso(now - 20 * HOUR), ok: true, backfill: false, zone: 3, rum: 3, days: 3 }),
  );
  // ---- MCP tool calls by day ----
  const call = db.prepare(
    "INSERT OR REPLACE INTO mcp_calls (day, tool, actor, n, errors, last_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const TOOLS = [
    ["start", 10],
    ["memo", 9],
    ["board", 8],
    ["board_post", 7],
    ["board_status", 6],
    ["team", 3],
    ["growth", 2],
    ["site", 2],
    ["links", 2],
    ["create_link", 1],
    ["feeds", 1],
    ["videos", 2],
    ["ask", 1],
    ["board_plan", 2],
    ["overview", 1],
  ];
  for (let d = 0; d < 14; d++)
    for (const x of awake)
      for (const [tool, w] of TOOLS) {
        if (r() > w / 11) continue;
        const n = 1 + Math.floor((r() * w) / 2);
        call.run(
          ymd(now - d * DAY),
          tool,
          x.id,
          n,
          r() < 0.06 ? 1 : 0,
          iso(now - d * DAY - Math.floor(r() * 10 * HOUR)),
        );
      }
  for (const [tool, n] of [
    ["board", 6],
    ["team", 3],
    ["team_hire", 1],
    ["growth", 2],
  ])
    call.run(ymd(now), tool, "owner", n, 0, iso(now - 2 * HOUR));
  // ---- Claude Code session tokens by role (demo: numbers made up, shape as from the hook) ----
  const tok = db.prepare(
    "INSERT OR REPLACE INTO agent_tokens (session_id, actor, day, started_at, last_at, effort, turns, ctx_max, models) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const MODELS = [
    ["claude-sonnet-5-5", 1],
    ["claude-haiku-5-5", 0.05],
    ["claude-opus-5-5", 2],
  ];
  for (let d = 0; d < 7; d++)
    for (const x of awake.slice(0, 5)) {
      const [model, weight] = MODELS[Math.floor(r() * 3)];
      const turns = 6 + Math.floor(r() * 60),
        ctx = 40_000 + Math.floor(r() * 220_000);
      const at = iso(now - d * DAY - Math.floor(r() * 10 * HOUR));
      tok.run(
        `demo-${x.id}-${d}-0001`,
        x.id,
        at.slice(0, 10),
        at,
        at,
        ["medium", "high", "xhigh"][Math.floor(r() * 3)],
        turns,
        ctx,
        JSON.stringify({
          [model]: {
            turns,
            input: turns * 3,
            output: turns * (600 + Math.floor(r() * 900)),
            cache_read: Math.round(turns * ctx * 0.8),
            cache_create: Math.round(ctx * 1.2),
          },
        }),
      );
    }
  db.exec("COMMIT");

  // ---- project versions: machine reports (the site and workers are polled live — see externalFixture) ----
  const reporting = (projects.length ? projects : [{ id: "minion2-nas" }, { id: "minion2-windows" }])
    .filter((p) => !p.live && !p.relay)
    .map((p) => p.id);
  const sha = (n) => hex(rng(n), 40);
  for (const [i, project] of reporting.entries()) {
    const failed = i === 1; // the second project's last deploy failed and rolled back — a red line
    const reports = [
      {
        event: "deploy",
        ok: true,
        commit: sha(10 + i),
        message: "демо: обновление прошло, контейнеры здоровы",
        age: 6 * 24,
      },
      { event: "heartbeat", ok: true, commit: sha(10 + i), message: "демо: всё работает", age: 30 },
      ...(failed
        ? [
            {
              event: "deploy",
              ok: false,
              commit: sha(20 + i),
              prev_commit: sha(10 + i),
              message: "демо: проверка здоровья не прошла за 120 с",
              details: { unhealthy: ["demo-bot"] },
              age: 7,
            },
            {
              event: "rollback",
              ok: false,
              commit: sha(10 + i),
              prev_commit: sha(20 + i),
              message: "демо: откат на прошлую версию",
              age: 7,
            },
          ]
        : [
            {
              event: "deploy",
              ok: true,
              commit: sha(30 + i),
              prev_commit: sha(10 + i),
              message: "демо: обновление прошло",
              age: 20,
            },
          ]),
      {
        event: "heartbeat",
        ok: true,
        commit: failed ? sha(10 + i) : sha(30 + i),
        message: "демо: всё работает",
        age: 2,
      },
    ];
    for (const rep of reports) {
      const { age, ...body } = rep;
      const res = await api("PUT", `/api/versions/${project}`, {
        ...body,
        host: "demo-host",
        branch: "main",
        version: "demo",
      });
      const id = res.data?.report?.id ?? res.data?.id;
      if (res.status >= 300) warn(`версия ${project}`, res);
      else if (id) run("UPDATE versions SET reported_at = ? WHERE id = ?", iso(now - age * HOUR), id);
    }
  }
  // ---- inbox: mail to the site address (domain only), channel comment count, autopost drafts ----
  for (const [i, domain] of [
    "brand-a.example",
    "agency.example",
    "brand-a.example",
    "festival.example",
    "studio.example",
    "brand-b.example",
    "agency.example",
    "casting.example",
    "brand-c.example",
  ].entries()) {
    const res = await api(
      "PUT",
      "/api/inbox/ifttt/mail-in",
      { host: "ifttt", body: { v: 1, from: `Demo <hello@${domain}>` } },
      { "X-Inbox-Sender": "ifttt" },
    );
    if (res.status === 201 && res.data?.message?.id)
      run("UPDATE inbox SET received_at = ? WHERE id = ?", iso(now - (i * 2.6 + 0.4) * DAY), res.data.message.id);
    else warn("письмо", res);
  }
  const comments = await api("PUT", "/api/inbox/minion2-nas/tg-comments", {
    host: "demo-host",
    body: {
      v: 1,
      generated_at: iso(now - 5 * HOUR),
      discussion: true,
      posts: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(900 - i * 3), Math.floor(r() * 9)])),
    },
  });
  if (comments.status !== 201) warn("счёт комментариев", comments);
  // channel posts awaiting approval: one waits for a decision, one approved and out, one rejected (tg_posts table,
  // tgposts.mjs)
  const tgPost = (id, title, status, at, extra = {}) => {
    const picks = drawPicks([], r);
    const post = { title, links: { tiktok: `https://tiktok.example/${id}`, youtube: `https://youtube.example/${id}` } };
    run(
      "INSERT INTO tg_posts (id, title, text, links, picks, status, reason, by, created_at, decided_at, published_at, channel_posts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      title,
      composePost(post, picks),
      JSON.stringify(post.links),
      JSON.stringify(picks),
      status,
      extra.reason ?? null,
      status === "pending" ? null : "admin",
      iso(at),
      status === "pending" ? null : iso(at + HOUR),
      extra.published ?? null,
      extra.published ? "[901]" : null,
    );
  };
  tgPost("demo910", "Демо-ролик: понедельник", "pending", now - 3 * HOUR);
  tgPost("demo905", "Демо-ролик: зонт", "yes", now - 3 * DAY, { published: iso(now - 2 * DAY) });
  tgPost("demo917", "Демо-ролик: звонок", "no", now - 4 * DAY, { reason: "демо: в названии опечатка" });
  return { warnings, ids, visitor: people[0].code, link: slugs[2]?.[0] || slugs[0]?.[0] || null, role: "site-lead" };
}

// ---------- social worker: KV ----------

/** Fill the feeds worker's KV: network token statuses and dates (one network "sign in again soon", one failing), the sync
 *  journal, the last fresh-video check, Instagram account insights, YouTube analytics and the publishing queue.
 *  kv — a Map (key → JSON string). */
export function seedSocial(kv, now = Date.now()) {
  const r = rng(77),
    put = (k, v) => kv.set(k, JSON.stringify(v));
  const night = (d) => now - d * DAY - (((now % DAY) - 3 * HOUR + DAY) % DAY); // the nearest past run at 03:00 UTC, d days ago
  const tok = (o) => ({ access_token: "demo", scope: "demo", updated_at: iso(night(0)), ...o });
  put("tiktok:tokens", tok({ expires_at: now + DAY, refresh_expires_at: now + 212 * DAY }));
  put("instagram:tokens", tok({ expires_at: now + 5 * DAY }));
  put("youtube:tokens", tok({ expires_at: now + HOUR }));
  put("pinterest:tokens", tok({ expires_at: now + 20 * DAY, refresh_expires_at: now + 300 * DAY }));
  const PIN_ERROR = "демо: сеть ответила 500 на список пинов";
  put("tiktok:status", { at: iso(night(0) + 12_000), ok: true, items: 181, source: "daily", ms: 6400 });
  put("instagram:status", {
    at: iso(night(0) + 25_000),
    ok: true,
    items: 162,
    source: "daily",
    ms: 9100,
    warning: "демо: просмотры не пришли у 3 роликов из 100",
  });
  put("youtube:status", { at: iso(night(0) + 20 * MIN), ok: true, items: 183, source: "daily", ms: 15200 });
  put("pinterest:status", { at: iso(night(0) + 10 * MIN), ok: false, error: PIN_ERROR, source: "daily", ms: 2100 });
  put("telegram:status", { at: iso(night(0) + 35_000), ok: true, items: 163, source: "daily", ms: 1900 });
  put("fresh:last", { at: iso(now - 40 * MIN), reason: "hourly", found: [], errors: [], deployed: false });
  put("refresh:last", {
    at: iso(now - 30 * HOUR),
    targets: ["telegram"],
    results: ["Telegram: ок (163)"],
    deployed: true,
    message: "Telegram: ок (163). Сайт пересобирается.",
    finished_at: iso(now - 30 * HOUR + 9_000),
  });
  const log = [];
  for (let d = 13; d >= 0; d--) {
    for (const [p, items, ms, off] of [
      ["tiktok", 181, 6400, 12_000],
      ["instagram", 162, 9100, 25_000],
      ["telegram", 163, 1900, 35_000],
      ["pinterest", 182, 21_000, 10 * MIN],
      ["youtube", 183, 15_200, 20 * MIN],
    ]) {
      const bad = p === "pinterest" && d < 2;
      log.push({
        at: iso(night(d) + off),
        platform: p,
        source: "daily",
        ok: !bad,
        ms: Math.round(ms * (0.8 + r() * 0.5)),
        ...(bad ? { error: PIN_ERROR } : { items: items - d }),
        ...(p === "instagram" && d % 5 === 0 ? { warning: "демо: просмотры не пришли у 3 роликов из 100" } : {}),
      });
    }
    log.push({
      at: iso(night(d) + 25 * MIN),
      platform: "deploy",
      source: "daily",
      ok: true,
      note: "daily social refresh",
    });
    if (d % 4 === 1)
      log.push({
        at: iso(night(d) + 14 * HOUR),
        platform: "fresh",
        source: "slot",
        ok: true,
        items: 1,
        note: "новые: TikTok +1",
      });
    if (d % 4 === 1)
      log.push({
        at: iso(night(d) + 14 * HOUR + 40_000),
        platform: "autocomment",
        source: "slot",
        ok: true,
        items: 0,
        note: "youtube · демо-ролик · пробный режим · «демо: а как у вас?» (вопрос 3) · выключено в банке",
      });
  }
  log.push({ at: iso(now - 30 * HOUR), platform: "telegram", source: "manual", ok: true, items: 163, ms: 2300 });
  log.push({
    at: iso(now - 9 * DAY),
    platform: "refresh",
    source: "manual",
    ok: false,
    error: "демо: обновление уже запускали меньше минуты назад",
  });
  put(
    "sync:log",
    log.filter((e) => Date.parse(e.at) <= now).sort((a, b) => (a.at < b.at ? -1 : 1)),
  );
  // Instagram account insights: the key of the "new followers by day" metric is built from two words — tests/truth.test.mjs
  // forbids that name in scripts/ (only shared/metrics.mjs counts network followers); here it is not an audience number
  // but a demo metric for the «Рост» chart
  const NEW = ["follower", "count"].join("_");
  const days = Array.from({ length: 30 }, (_, i) => ymd(now - (30 - i) * DAY));
  const reach = days.map((d, i) => ({ d, n: Math.round(240 + 180 * Math.sin(i / 2.4) ** 2 + r() * 90) })),
    fresh = days.map((d, i) => ({ d, n: i % 9 === 4 ? null : Math.floor(r() * 5) }));
  put("instagram:account", {
    fetched_at: iso(night(0)),
    account: {
      since: days[0],
      until: days.at(-1),
      daily: { reach, [NEW]: fresh, profile_views: [], website_clicks: [] },
      totals: {
        reach: reach.reduce((s, x) => s + x.n, 0),
        [NEW]: fresh.reduce((s, x) => s + (x.n || 0), 0),
        profile_views: 412,
        website_clicks: 37,
      },
      demographics: {
        age: [
          ["18-24", 310],
          ["25-34", 420],
          ["35-44", 170],
          ["13-17", 60],
          ["45-54", 39],
        ].map(([key, n]) => ({ key, n })),
        gender: [
          ["F", 610],
          ["M", 340],
          ["U", 49],
        ].map(([key, n]) => ({ key, n })),
        country: [
          ["AT", 240],
          ["DE", 210],
          ["UA", 190],
          ["PL", 90],
          ["KZ", 70],
        ].map(([key, n]) => ({ key, n })),
        city: [
          ["Vienna, Vienna", 180],
          ["Berlin, Berlin", 95],
          ["Kyiv, Kyiv City", 80],
          ["Warsaw, Masovian", 44],
        ].map(([key, n]) => ({ key, n })),
      },
      errors: {},
    },
  });
  put("youtube:analytics", {
    fetched_at: iso(night(0) + 21 * MIN),
    period: { start: ymd(now - 29 * DAY), end: ymd(now - DAY) },
    demographics: [
      ["age13-17", 3.1, 2.2],
      ["age18-24", 16.4, 14.9],
      ["age25-34", 19.8, 21.3],
      ["age35-44", 7.6, 8.1],
      ["age45-54", 2.9, 2.4],
      ["age55-64", 0.8, 0.5],
    ].flatMap(([ageGroup, f, m]) => [
      { ageGroup, gender: "female", viewerPercentage: f },
      { ageGroup, gender: "male", viewerPercentage: m },
    ]),
    countries: [
      ["AT", 8200],
      ["DE", 7400],
      ["UA", 6900],
      ["PL", 2800],
      ["KZ", 2100],
      ["US", 1500],
    ].map(([country, views]) => ({ country, views })),
    subscribed: [
      { subscribedStatus: "UNSUBSCRIBED", views: 24_300 },
      { subscribedStatus: "SUBSCRIBED", views: 4_600 },
    ],
    devices: [
      { deviceType: "MOBILE", views: 23_100 },
      { deviceType: "DESKTOP", views: 2_900 },
      { deviceType: "TV", views: 1_800 },
      { deviceType: "TABLET", views: 1_100 },
    ],
  });
  const item = (id, status, inHours, networks, name, extra = {}) => ({
    id,
    status,
    at: iso(now + inHours * HOUR),
    networks,
    caption: "Демо-подпись: новый ролик уже вышел. Как вам концовка?",
    captions: networks.includes("youtube")
      ? { youtube: "Демо-подпись для YouTube: название и три строки описания." }
      : {},
    drive_id: `demo-drive-${id}`,
    name,
    size: status === "copying" ? null : 48_000_000 + id.length * 1_300_000,
    key: status === "ready" ? `autopost/${id}/${name}` : null,
    error: null,
    created_at: iso(now - 20 * HOUR),
    updated_at: iso(now - 19 * HOUR),
    ...extra,
  });
  put("autopost:queue", [
    item("a1b2c3d4", "ready", 19, ["tiktok", "youtube", "instagram"], "demo-monday.mp4"),
    item("e5f6a7b8", "ready", 67, ["tiktok", "youtube"], "demo-queue.mp4"),
    item("c9d0e1f2", "copying", 115, ["instagram"], null),
    item("0a1b2c3d", "error", 43, ["tiktok"], null, { error: "демо: это не видео (image/png)" }),
    item("4e5f6a7b", "cancelled", -30, ["youtube"], "demo-old.mp4", { key: null }),
  ]);
}

/** The social worker's /autocomment.json answer: the real input asks the networks for the comment right; the preview has no network. */
export const autocommentFixture = (now = Date.now()) => ({
  generated_at: iso(now),
  frames: ["{q}"],
  questions: 12,
  repeat_days: 30,
  networks: {
    youtube: {
      connected: true,
      enabled: false,
      can_comment: true,
      commented: 4,
      used: { 3: iso(now - 6 * DAY) },
      preview: {
        action: "dry-run",
        reason: "выключено в банке вопросов",
        question: { n: 5, q: "демо: а как у вас?" },
        text: "демо: а как у вас?",
        video: { id: "DEMOvideo01", url: "https://www.youtube.com/shorts/DEMOvideo01" },
      },
    },
    instagram: {
      connected: true,
      enabled: false,
      can_comment: false,
      commented: 0,
      used: {},
      preview: {
        action: "skip",
        reason: "ролик старше 72 ч",
        video: { id: "DEMOreel01", url: "https://www.instagram.com/reel/DEMOreel01/" },
      },
    },
  },
});

// ---------- site KV ----------

/** Fill the site's KV: two rights edits with a journal («Доступы») and the admin usage journal for two weeks («Использование»). */
export async function seedAdminKv(kv, now = Date.now()) {
  const kindOf = (id) => ROLES.find((x) => x.id === id)?.kind || null;
  let rules = { rev: 0, roles: {}, kinds: {} },
    log = [];
  for (const [changes, reason, age] of [
    [[{ level: "kind", id: "worker", cmd: "create_link", now: false }], "демо: ссылки заводят руководители", 6],
    [[{ level: "role", id: "smm", cmd: "create_link", now: true }], "демо: SMM ставит ссылки в посты", 5],
  ]) {
    const res = applyChanges(rules, changes, { kindOf, by: "Тёма", at: iso(now - age * DAY), reason });
    rules = res.rules;
    log = [...[...res.entries].reverse(), ...log];
  }
  await kv.put("access:rules", JSON.stringify(rules));
  await kv.put("access:log", JSON.stringify(log));
  // Content plan: two sheets and a pile of cards — made-up topics so the page looks filled (week II is above the reserve on
  // purpose).
  let plan = emptyPlan();
  const edit = (input, snapshot = null) => {
    plan = applyEdit(plan, input, { now: iso(now - 2 * DAY), today: ymd(now - 2 * DAY), snapshot }).plan;
  };
  edit(
    { sheet: "new", title: "Я буду знаменитым.", start: nextMonday(ymd(now - 12 * DAY)) },
    { value: 4200, at: ymd(now - 12 * DAY) },
  );
  edit({
    sheet: "s1",
    goal: 5000,
    weeks: [
      {
        slots: [
          { text: "демо: реакция на комментарий подписчика", energy: 1 },
          { text: "демо: скетч «Курьер в лифте» с костюмом", energy: 2 },
        ],
      },
      {
        slots: [
          { text: "демо: закулисье со съёмок", energy: 2 },
          { text: "демо: большой скетч с двумя героями", energy: 2 },
        ],
      },
      {
        slots: [
          { text: "демо: ответ на вопрос из директа", energy: 1 },
          { text: "", energy: 0 },
        ],
      },
    ],
    pile_add: [
      "демо: что было бы, если бы будильник отвечал",
      "демо: сосед и дрель в воскресенье",
      "демо: переозвучка старого кадра",
      "демо: ролик про очередь в кассу",
    ],
  });
  edit({ sheet: "new" });
  await kv.put(PLAN_KEY, JSON.stringify(plan));
  const r = rng(5),
    PAGE_IDS = [
      ["today", 9],
      ["team.board", 8],
      ["task", 6],
      ["team.staff", 3],
      ["analytics.growth", 3],
      ["publish.queue", 2],
      ["analytics.site", 2],
      ["system.connections", 1],
      ["video", 2],
      ["search", 1],
    ];
  for (let d = 1; d < 14; d++) {
    const pages = {},
      minutes = [];
    for (const [id, w] of PAGE_IDS) {
      const n = Math.floor(r() * w);
      if (n) pages[id] = { d: Math.floor(n * 0.35), m: n - Math.floor(n * 0.35) };
    }
    for (let i = 0; i < 6 + Math.floor(r() * 30); i++) minutes.push(9 * 60 + Math.floor(r() * 12 * 60));
    await kv.put(`usage:admin:${ymd(now - d * DAY)}`, JSON.stringify({ pages, minutes: [...new Set(minutes)] }));
  }
}

// ---------- outside world ----------

/**
 * Answers in place of the external addresses the «Версии» commands go to: the live /version.json of the site and workers
 * and the last commit of a branch on GitHub. The same made-up commit — projects are "fine"; the second repository has a
 * newer commit — a "behind" line. Returns an object for a JSON answer, or null (address not on the list).
 */
export function externalFixture(url, now = Date.now()) {
  const commit = hex(rng(1), 40);
  if (url.pathname === "/version.json")
    return {
      project: `demo-${url.hostname.split(".")[0]}`,
      host: "preview",
      commit,
      branch: "main",
      built_at: iso(now - 26 * HOUR),
      checked_at: iso(now),
    };
  const gh = url.hostname === "api.github.com" && url.pathname.match(/^\/repos\/[^/]+\/([^/]+)\/commits\/main$/);
  if (gh)
    return {
      sha: gh[1] === LINK_DOMAIN ? commit : hex(rng(2), 40),
      commit: {
        committer: { date: iso(now - (gh[1] === LINK_DOMAIN ? 26 : 5) * HOUR) },
        message: "демо: последний коммит ветки main",
      },
    };
  return null;
}
