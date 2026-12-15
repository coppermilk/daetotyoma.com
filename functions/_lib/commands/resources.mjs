// Ресурсы, промпты и скиллы MCP: что сервер отдаёт кроме команд (functions/mcp.js). Собирает реестр — ../commands.mjs.
import ROLE_SKILLS from "../../../shared/skills.gen.mjs";
import { COMPETITORS_URI, competitorsMarkdown } from "../competitors.mjs";
import { DEFAULT_LOCALE } from "../../../shared/i18n.mjs";
import { inLocale, t } from "../../../shared/phrases/admin.mjs";

/** Инструкция сервера MCP: её получает каждый агент при initialize (functions/mcp.js; к ней сервер дописывает роль токена). Здесь, в реестре,
 *  чтобы «Команда» → «Правила» показывала её как есть (src/pages/admin/team/docs/start.astro). */
// Words for MCP only, so it is read once, in the default language MCP speaks.
export const MCP_INSTRUCTIONS = inLocale(DEFAULT_LOCALE, () => t("registry.mcp.instructions"));
// ---------- ресурсы и промпты MCP (functions/mcp.js). Документы попадают в сборку сайта как /admin/docs.json (src/pages/admin/docs.json.ts)
// и в этом же порядке рендерятся на /developers/ (src/pages/developers.astro): markdown — единственный источник, страница — зеркало ----------
/**
 * What MCP gives besides the commands. title and description are phrases of the catalog registryMcp: the registry
 * (../commands.mjs) adds them to every entry as getters, so the entries below do not write them.
 * @typedef {{ uri: string, name: string, key: string, file: string, mimeType: string, internal?: boolean,
 *   title: string, description: string }} Resource
 * @typedef {{ uri: string, name: string, mimeType: string, internal?: boolean, title: string, description: string,
 *   read: (ctx: any) => Promise<string> }} LiveResource
 * @typedef {{ name: string, title: string, description: string,
 *   arguments: Array<{ name: string, description: string, required: boolean }>,
 *   text: (a?: Record<string, any>) => string }} Prompt
 */
export const RESOURCES = /** @type {Resource[]} */ ([
  {
    uri: "docs://analytics",
    name: "analytics",
    key: "analytics",
    file: "docs/ANALYTICS.md",
    mimeType: "text/markdown",
  },
  {
    uri: "docs://admin",
    name: "admin",
    key: "admin",
    file: "docs/ADMIN.md",
    mimeType: "text/markdown",
  },
  {
    uri: "docs://feeds",
    name: "feeds",
    key: "feeds",
    file: "docs/FEEDS.md",
    mimeType: "text/markdown",
  },
  {
    uri: "docs://announce",
    name: "announce",
    key: "announce",
    file: "docs/ANNOUNCE.md",
    mimeType: "text/markdown",
  },
  // субтитры — внутренний: описывает NAS и задачу на компьютере Тёмы, на /developers/ не публикуется (AGENTS.md, правило 9)
  {
    uri: "docs://subtitles",
    name: "subtitles",
    key: "subtitles",
    file: "docs/SUBTITLES.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // справочник «где что лежит» (№629): внутренний, ссылки на NAS, Диск и черновики на /developers/ брендам не нужны; хеш отдаёт start (map_hash)
  {
    uri: "docs://map",
    name: "map",
    key: "map",
    file: "docs/MAP.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // Регламент — team://rules (не по схеме docs://<ключ>): так его называют промпты ролей (functions/_lib/team.mjs), регламент и подсказки доски
  {
    uri: "team://rules",
    name: "team",
    key: "team",
    file: "docs/TEAM.md",
    mimeType: "text/markdown",
    internal: true,
  },
  {
    uri: "docs://board",
    name: "board",
    key: "board",
    file: "docs/BOARD.md",
    mimeType: "text/markdown",
  },
  {
    uri: "docs://mcp",
    name: "mcp",
    key: "mcp",
    file: "docs/MCP.md",
    mimeType: "text/markdown",
  },
  // справочник премиум-эмодзи — для ролей канала (№174): внутренний, на /developers/ брендам не нужен
  {
    uri: "docs://tg-emoji",
    name: "tg-emoji",
    key: "tg-emoji",
    file: "docs/TG-EMOJI.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // живой текст — правила голоса против «нейропочерка» для ролей канала и страниц (№192): внутренний, на /developers/ брендам не нужен
  {
    uri: "docs://live-text",
    name: "live-text",
    key: "live-text",
    file: "docs/LIVE-TEXT.md",
    mimeType: "text/markdown",
    internal: true,
  },
  {
    uri: "docs://golinks",
    name: "golinks",
    key: "golinks",
    file: "workers/go/README.md",
    mimeType: "text/markdown",
  },
  {
    uri: "docs://social",
    name: "social",
    key: "social",
    file: "workers/social/README.md",
    mimeType: "text/markdown",
  },
]);

/** Ресурсы MCP, текст которых берётся из базы, а не из документа сборки: у них нет file и на /developers/ их нет (карточки — внутренние).
 *  read(ctx) → markdown. Регистрирует их functions/_lib/mcp-server.mjs рядом с RESOURCES. */
export const LIVE_RESOURCES = /** @type {LiveResource[]} */ ([
  {
    uri: COMPETITORS_URI,
    name: "competitors",
    mimeType: "text/markdown",
    internal: true,
    read: async (ctx) => {
      const r = await ctx.callGo("/api/competitors");
      return competitorsMarkdown(Array.isArray(r.data?.cards) ? r.data.cards : []);
    },
  },
]);

const n = (v, d) => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? Math.round(x) : d;
};
export const PROMPTS = /** @type {Prompt[]} */ ([
  {
    name: "weekly_report",
    arguments: [{ name: "days", required: false }],
    text: (a = {}) => {
      const d = n(a.days, 7);
      return t("registry.prompt.weekly_report", { days: d, double: d * 2 });
    },
  },
  {
    name: "video_review",
    arguments: [{ name: "video", required: true }],
    text: (a = {}) => {
      const v = String(a.video || "").trim() || "…";
      return t("registry.prompt.video_review", { lt: "<", gt: ">", quot: '"', video: v });
    },
  },
  {
    name: "telegram_relink",
    arguments: [{ name: "limit", required: false }],
    text: (a = {}) => {
      const l = n(a.limit, 200);
      return t("registry.prompt.telegram_relink", { lt: "<", gt: ">", quot: '"', limit: l });
    },
  },
]);

/**
 * Скиллы MCP (расширение io.modelcontextprotocol/skills, решение Тёмы 28.11.2026 «реализуй современный MCP»): те же тексты, что
 * промпты и ресурсы, в виде скиллов — агент видит название и описание и подгружает текст, только когда он нужен. Новых текстов здесь
 * нет: SKILL.md = фронтматтер (name — имя скилла, description — описание промпта или ресурса) + текст промпта или документа;
 * refs — справочники references/<ключ>.md из RESOURCES. Файлы собирает functions/_lib/skills.mjs, отдаёт functions/mcp.js.
 * Скиллы ролей (решение Тёмы 28.11.2026 «изоляция скиллов по роли, сразу два варианта»): file — SKILL.md из папки skills/ репозитория
 * как есть (доктрины, раньше вклеенные целиком в инструкции рутин). Их список здесь руками не ведётся: ROLE_SKILLS собирает
 * scripts/skills-gen.mjs из папки skills/ (shared/skills.gen.mjs, npm run skills; идёт и в prebuild) — новый скилл роли = новая папка. Кому какой скилл роли виден — не здесь, а в карточке роли в базе
 * (решение Тёмы 28.11.2026 «точно не в коде»; назначают Тёма и ceo командой team_skills): остальным он не виден ни в skills/list,
 * ни в skills/get, ни в resources/read. Тёма (владелец) видит все. Без file — скилл общий, его видят все.
 */
export const SKILLS = [
  { name: "weekly-report", prompt: "weekly_report", refs: ["analytics"] },
  { name: "video-review", prompt: "video_review", refs: ["analytics", "announce"] },
  { name: "telegram-relink", prompt: "telegram_relink", refs: ["golinks"] },
  { name: "tg-emoji", resource: "tg-emoji" },
  { name: "team-rules", resource: "team" },
  ...ROLE_SKILLS,
];
/** Скиллы ролей, которые можно назначить (team_skills): имена записей SKILLS с file. */
export const roleSkillPool = () => SKILLS.filter((s) => s.file).map((s) => s.name);
/** Скиллы, назначенные роли в её карточке (поле skills из whois воркера go). */
export const roleSkillsOf = (who) => (Array.isArray(who?.skills) ? who.skills : []);
