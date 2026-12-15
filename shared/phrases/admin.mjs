// Phrases of the admin (docs/ARCHITECTURE.md, phase 3, step M5): the words of its pages, menus and client scripts by area and
// language — shared/phrases/<language>/admin/<area>.mjs; a page takes a phrase by its key, t("area.name", params). A catalog
// holds phrases only: a string with {placeholders}, or the forms of a plural chosen by the parameter `n` ({ one, few, many,
// other }); a phrase whose key ends in `Html` carries markup and goes into a page as it is, every other phrase is text.
// Content (notes, titles, names, what people and networks wrote) is not a phrase: it is shown in its author's language.
//
// The language of a request: the admin chooses it once per request (adminLocaleOf: ?lang=, then the cookie, then the
// browser's languages, then Russian) and renders in it (inLocale). Only the languages of ADMIN are offered; the
// pseudo-locale (shared/pseudo.mjs) only where the environment allows it (ADMIN_PSEUDO=1: the preview, the tests).
// The language lives in this module for the time of a request: while every request speaks Russian, two requests in one
// isolate cannot disagree; before a second language goes live (step M6) it moves to AsyncLocalStorage (flag nodejs_als).
import { DEFAULT_LOCALE, fill, fmtNumber, pluralForm } from "../i18n.mjs";
import { PSEUDO, PSEUDO_INTL, PSEUDO_TAG, pseudo, markContent } from "../pseudo.mjs";
import access from "./ru/admin/access.mjs";
import audience from "./ru/admin/audience.mjs";
import board from "./ru/admin/board.mjs";
import buildData from "./ru/admin/buildData.mjs";
import channel from "./ru/admin/channel.mjs";
import client from "./ru/admin/client.mjs";
import clientAccess from "./ru/admin/clientAccess.mjs";
import clientAutopost from "./ru/admin/clientAutopost.mjs";
import clientBoard from "./ru/admin/clientBoard.mjs";
import clientDocs from "./ru/admin/clientDocs.mjs";
import clientFiles from "./ru/admin/clientFiles.mjs";
import clientLimit from "./ru/admin/clientLimit.mjs";
import clientMore from "./ru/admin/clientMore.mjs";
import clientPlan from "./ru/admin/clientPlan.mjs";
import clientStaff from "./ru/admin/clientStaff.mjs";
import clientVideos from "./ru/admin/clientVideos.mjs";
import commands from "./ru/admin/commands.mjs";
import commandsPage from "./ru/admin/commandsPage.mjs";
import competitors from "./ru/admin/competitors.mjs";
import components from "./ru/admin/components.mjs";
import docs from "./ru/admin/docs.mjs";
import connections from "./ru/admin/connections.mjs";
import errors from "./ru/admin/errors.mjs";
import feeds from "./ru/admin/feeds.mjs";
import files from "./ru/admin/files.mjs";
import fields from "./ru/admin/fields.mjs";
import grants from "./ru/admin/grants.mjs";
import growth from "./ru/admin/growth.mjs";
import kanban from "./ru/admin/kanban.mjs";
import labels from "./ru/admin/labels.mjs";
import limit from "./ru/admin/limit.mjs";
import links from "./ru/admin/links.mjs";
import mcp from "./ru/admin/mcp.mjs";
import nav from "./ru/admin/nav.mjs";
import oauth from "./ru/admin/oauth.mjs";
import org from "./ru/admin/org.mjs";
import periods from "./ru/admin/periods.mjs";
import plan from "./ru/admin/plan.mjs";
import publish from "./ru/admin/publish.mjs";
import registry from "./ru/admin/registry.mjs";
import registryMcp from "./ru/admin/registryMcp.mjs";
import role from "./ru/admin/role.mjs";
import router from "./ru/admin/router.mjs";
import search from "./ru/admin/search.mjs";
import shell from "./ru/admin/shell.mjs";
import site from "./ru/admin/site.mjs";
import sitePages from "./ru/admin/sitePages.mjs";
import skills from "./ru/admin/skills.mjs";
import spend from "./ru/admin/spend.mjs";
import start from "./ru/admin/start.mjs";
import status from "./ru/admin/status.mjs";
import team from "./ru/admin/team.mjs";
import timesheet from "./ru/admin/timesheet.mjs";
import today from "./ru/admin/today.mjs";
import tokens from "./ru/admin/tokens.mjs";
import tools from "./ru/admin/tools.mjs";
import triggers from "./ru/admin/triggers.mjs";
import ui from "./ru/admin/ui.mjs";
import usage from "./ru/admin/usage.mjs";
import versions from "./ru/admin/versions.mjs";
import video from "./ru/admin/video.mjs";
import videoCharts from "./ru/admin/videoCharts.mjs";
import videos from "./ru/admin/videos.mjs";
import wake from "./ru/admin/wake.mjs";
import worker from "./ru/admin/worker.mjs";

/** @typedef {string | { one: string, few?: string, many?: string, other: string }} Phrase */
/** Catalogs by language and area. @type {Record<string, Record<string, Record<string, Phrase>>>} */
export const ADMIN = {
  ru: {
    access,
    audience,
    board,
    buildData,
    channel,
    client,
    clientAccess,
    clientAutopost,
    clientBoard,
    clientDocs,
    clientFiles,
    clientLimit,
    clientMore,
    clientPlan,
    clientStaff,
    clientVideos,
    commands,
    commandsPage,
    competitors,
    components,
    docs,
    connections,
    errors,
    feeds,
    fields,
    files,
    grants,
    growth,
    kanban,
    labels,
    limit,
    links,
    mcp,
    nav,
    oauth,
    org,
    periods,
    plan,
    publish,
    registry,
    registryMcp,
    role,
    router,
    search,
    shell,
    site,
    sitePages,
    skills,
    spend,
    start,
    status,
    team,
    timesheet,
    today,
    tokens,
    tools,
    triggers,
    ui,
    usage,
    versions,
    video,
    videoCharts,
    videos,
    wake,
    worker,
  },
};
/** Languages the admin offers (a catalog for each), in the order of the switch. */
export const adminLocales = () => Object.keys(ADMIN);

/** @type {string} */
let current = DEFAULT_LOCALE;
/** The language the admin renders in now. */
export const adminLocale = () => current;
/** Whether the page being rendered is in the pseudo-locale. */
export const inPseudo = () => current === PSEUDO;
/**
 * Words that are not the admin's own but come with data the page shows (the site's own page names, the letters of a role's
 * name): on a pseudo-locale page they are content, as the answers of the workers are (shared/pseudo.mjs); elsewhere as they are.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export const asContent = (value) => (current === PSEUDO ? markContent(value) : value);
/** The tag of <html lang> for the language now: ru stays ru, the pseudo-locale is en-x-qps (scripts read it with Intl). */
export const htmlLang = () => (current === PSEUDO ? PSEUDO_TAG : current);
/** The language numbers, dates, plurals and country names are written in now (shared/i18n.mjs takes it as `locale`). */
export const adminIntl = () => (current === PSEUDO ? PSEUDO_INTL : current);

/**
 * Run fn in a language and come back to the previous one when it is done (a promise: when it settles).
 * @template T
 * @param {string} locale
 * @param {() => T} fn
 * @returns {T}
 */
export function inLocale(locale, fn) {
  const before = current;
  current = locale === PSEUDO || Object.hasOwn(ADMIN, locale) ? locale : DEFAULT_LOCALE;
  let result;
  try {
    result = fn();
  } catch (err) {
    current = before;
    throw err;
  }
  if (result && typeof (/** @type {any} */ (result).then) === "function")
    return /** @type {any} */ (result).finally(() => {
      current = before;
    });
  current = before;
  return result;
}

/**
 * The language of a whole build: the admin pages Astro renders once (src/pages/admin/**) speak the language the build was
 * started in — Russian, the pseudo-locale for the pseudo build (scripts/admin-pseudo-build.mjs). Only src/lib/admin-build.ts
 * calls it (tests/admin-i18n.test.mjs); a request chooses its language with inLocale.
 * @param {string} locale
 */
export function setBuildLocale(locale) {
  current = locale === PSEUDO || Object.hasOwn(ADMIN, locale) ? locale : DEFAULT_LOCALE;
}

/**
 * The language of a request: ?lang= (and the cookie it leaves), then the browser's languages, then Russian. Only languages
 * with a catalog count; the pseudo-locale only when `pseudo` is allowed.
 * @param {{ query?: string | null, cookie?: string | null, accept?: string | null, pseudo?: boolean }} from
 */
export function chooseLocale({ query = null, cookie = null, accept = null, pseudo: allowPseudo = false }) {
  const ok = (l) => (l === PSEUDO ? allowPseudo : Object.hasOwn(ADMIN, l));
  for (const l of [query, cookie]) if (l && ok(l)) return l;
  for (const part of String(accept || "").split(",")) {
    const l = part.split(";")[0].trim().toLowerCase().split("-")[0];
    if (l && l !== PSEUDO && ok(l)) return l;
  }
  return DEFAULT_LOCALE;
}

/** The cookie that keeps the language ?lang= chose. */
export const LANG_COOKIE = "admin_lang";
/**
 * The language of an admin request (chooseLocale over its URL, cookie and Accept-Language).
 * @param {Request} request
 * @param {{ ADMIN_PSEUDO?: string }} [env]
 */
export function adminLocaleOf(request, env = {}) {
  const url = new URL(request.url);
  const cookie = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${LANG_COOKIE}=([a-z]{2,3})`))?.[1];
  return chooseLocale({
    query: url.searchParams.get("lang"),
    cookie,
    accept: request.headers.get("accept-language"),
    pseudo: env.ADMIN_PSEUDO === "1",
  });
}

/**
 * The phrase of a key in the language now; params fill its {placeholders}, `n` chooses the form of a plural and, a number,
 * is written with the separators of the language ({n} in «{n} ролика» reads «1 234»). A key the catalog does not know comes
 * back as it is (tests/admin-i18n.test.mjs keeps that from happening).
 * @param {string} key "area.name"
 * @param {Record<string, unknown>} [params]
 */
export function t(key, params = {}) {
  const at = key.indexOf(".");
  const area = key.slice(0, at),
    name = key.slice(at + 1);
  const catalog = (ADMIN[current] ?? ADMIN[DEFAULT_LOCALE])[area];
  const phrase = catalog && Object.hasOwn(catalog, name) ? catalog[name] : undefined;
  if (phrase === undefined) return key;
  let values = /** @type {Record<string, string | number>} */ (params);
  let form = phrase;
  if (typeof phrase !== "string") {
    form = pluralForm(values.n, phrase, adminIntl());
    // a count in a phrase with forms is written as fmtN writes it: «1 234 ролика»
    if (typeof values.n === "number") values = { ...values, n: fmtNumber(values.n, adminIntl()) };
  }
  // the pseudo-locale changes the phrase, not what fills it: a title or a name in a placeholder stays as it came
  return fill(current === PSEUDO ? pseudo(/** @type {string} */ (form)) : /** @type {string} */ (form), values);
}
/** Whether the catalog has a key: for the names a page looks up by an id it got from data (a section, a status). */
export const hasPhrase = (key) => {
  const at = key.indexOf(".");
  const catalog = ADMIN[DEFAULT_LOCALE][key.slice(0, at)];
  return !!catalog && Object.hasOwn(catalog, key.slice(at + 1));
};
