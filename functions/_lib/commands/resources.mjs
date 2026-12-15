// MCP resources, prompts and skills: what the server returns besides commands (functions/mcp.js). The registry ../commands.mjs assembles them.
import ROLE_SKILLS from "../../../shared/skills.gen.mjs";
import { COMPETITORS_URI, competitorsMarkdown } from "../competitors.mjs";
import { DEFAULT_LOCALE } from "../../../shared/i18n.mjs";
import { inLocale, t } from "../../../shared/phrases/admin.mjs";

/** MCP server instructions: every agent gets them at initialize (functions/mcp.js; the server appends the token's role). Here, in the
 *  registry, so the admin shows them as is (src/pages/admin/team/docs/start.astro). */
// Words for MCP only, so it is read once, in the default language MCP speaks.
export const MCP_INSTRUCTIONS = inLocale(DEFAULT_LOCALE, () => t("registry.mcp.instructions"));
// ---------- MCP resources and prompts (functions/mcp.js). Documents go into the site build as /admin/docs.json (src/pages/admin/docs.json.ts)
// and are rendered in this order on /developers/ (src/pages/developers.astro): markdown is the only source, the page is a mirror ----------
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
  // subtitles — internal: describes the NAS and a task on Tyoma's computer, not published on /developers/ (AGENTS.md, rule 9)
  {
    uri: "docs://subtitles",
    name: "subtitles",
    key: "subtitles",
    file: "docs/SUBTITLES.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // the «where things are» reference: internal, links to the NAS, Drive and drafts are of no use to brands on /developers/; start returns the hash (map_hash)
  {
    uri: "docs://map",
    name: "map",
    key: "map",
    file: "docs/MAP.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // The team rules are team://rules (not by the docs://<key> scheme): role prompts (functions/_lib/team.mjs), the rules and board hints call it that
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
  // premium emoji reference — for channel roles: internal, brands do not need it on /developers/
  {
    uri: "docs://tg-emoji",
    name: "tg-emoji",
    key: "tg-emoji",
    file: "docs/TG-EMOJI.md",
    mimeType: "text/markdown",
    internal: true,
  },
  // live text — voice rules against «нейропочерк» for channel and page roles: internal, brands do not need it on /developers/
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

/** MCP resources whose text comes from the database, not from a build document: they have no file and are not on /developers/ (the
 *  cards are internal). read(ctx) → markdown. functions/_lib/mcp-server.mjs registers them next to RESOURCES. */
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
 * MCP skills (extension io.modelcontextprotocol/skills): the same texts as prompts and resources, as skills — the agent sees the name
 * and description and loads the text only when needed. No new texts here: SKILL.md = frontmatter (name — the skill name, description
 * — the description of the prompt or resource) + the text of the prompt or document; refs — references/<key>.md from RESOURCES. Files
 * are built by functions/_lib/skills.mjs, served by functions/mcp.js.
 * Role skills: file — SKILL.md from the repository's skills/ folder as is (doctrines). Their list is not kept by hand here: ROLE_SKILLS
 * is built by scripts/skills-gen.mjs from the skills/ folder (shared/skills.gen.mjs, npm run skills; also in prebuild) — a new role
 * skill = a new folder. Who sees which role skill is not here but in the role card in the database (assigned by Tyoma and ceo with
 * the team_skills command): others do not see it in skills/list, skills/get or resources/read. Tyoma (owner) sees all. Without file —
 * a shared skill, everyone sees it.
 */
export const SKILLS = [
  { name: "weekly-report", prompt: "weekly_report", refs: ["analytics"] },
  { name: "video-review", prompt: "video_review", refs: ["analytics", "announce"] },
  { name: "telegram-relink", prompt: "telegram_relink", refs: ["golinks"] },
  { name: "tg-emoji", resource: "tg-emoji" },
  { name: "team-rules", resource: "team" },
  ...ROLE_SKILLS,
];
/** Role skills that can be assigned (team_skills): names of SKILLS records with file. */
export const roleSkillPool = () => SKILLS.filter((s) => s.file).map((s) => s.name);
/** Skills assigned to a role in its card (field skills from the go worker's whois). */
export const roleSkillsOf = (who) => (Array.isArray(who?.skills) ? who.skills : []);
