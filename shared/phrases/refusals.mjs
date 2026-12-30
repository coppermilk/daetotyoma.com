// Phrases the services say to a person (docs/ARCHITECTURE.md, phase 3, step M4): refusals first, and also the reasons in a
// journal, the warnings of a status, the notes and pages a worker writes itself. A worker answers { error: code, params }
// (shared/refusal.mjs) — under `error` or under any field of its own (`warning`, `detail`) — and the edge turns the code
// into a phrase here. One catalog per area and language: shared/phrases/<language>/refusals/<area>.mjs, the area being the
// part of the code before the dot. A catalog holds phrases only: a string with {placeholders}, or the forms of a language's
// plural chosen by the parameter `n` ({ one, few, many, other }); what changes the wording beyond a value is a code of its
// own. A worker imports this module only where it writes for a person itself (`say`, `phraseOf`). tests/refusals.test.mjs
// keeps the catalog and the code in step: every code a service names has a phrase, every phrase is named by a service, and
// the parameters are exactly the placeholders.
import { DEFAULT_LOCALE, fill, localeOf, pluralForm } from "../i18n.mjs";
import { PSEUDO, pseudo } from "../pseudo.mjs";
import { isRefusalCode } from "../refusal.mjs";
import ask from "./ru/refusals/ask.mjs";
import autopost from "./ru/refusals/autopost.mjs";
import board from "./ru/refusals/board.mjs";
import brief from "./ru/refusals/brief.mjs";
import catchup from "./ru/refusals/catchup.mjs";
import collab from "./ru/refusals/collab.mjs";
import competitors from "./ru/refusals/competitors.mjs";
import connections from "./ru/refusals/connections.mjs";
import docs from "./ru/refusals/docs.mjs";
import event_rules from "./ru/refusals/event_rules.mjs";
import events from "./ru/refusals/events.mjs";
import files from "./ru/refusals/files.mjs";
import gateway from "./ru/refusals/gateway.mjs";
import go from "./ru/refusals/go.mjs";
import grants from "./ru/refusals/grants.mjs";
import hiring from "./ru/refusals/hiring.mjs";
import inbox from "./ru/refusals/inbox.mjs";
import limit from "./ru/refusals/limit.mjs";
import mcpcalls from "./ru/refusals/mcpcalls.mjs";
import oauth from "./ru/refusals/oauth.mjs";
import org from "./ru/refusals/org.mjs";
import plan from "./ru/refusals/plan.mjs";
import postlinks from "./ru/refusals/postlinks.mjs";
import posts from "./ru/refusals/posts.mjs";
import postreview from "./ru/refusals/postreview.mjs";
import publish from "./ru/refusals/publish.mjs";
import slots from "./ru/refusals/slots.mjs";
import social from "./ru/refusals/social.mjs";
import socialcomment from "./ru/refusals/socialcomment.mjs";
import socialevents from "./ru/refusals/socialevents.mjs";
import tasks from "./ru/refusals/tasks.mjs";
import team from "./ru/refusals/team.mjs";
import tgedits from "./ru/refusals/tgedits.mjs";
import tgpoll from "./ru/refusals/tgpoll.mjs";
import tgposts from "./ru/refusals/tgposts.mjs";
import tgreact from "./ru/refusals/tgreact.mjs";
import tgtext from "./ru/refusals/tgtext.mjs";
import threads from "./ru/refusals/threads.mjs";
import tokens from "./ru/refusals/tokens.mjs";
import traffic from "./ru/refusals/traffic.mjs";
import versions from "./ru/refusals/versions.mjs";
import wake from "./ru/refusals/wake.mjs";

/** @typedef {string | { one: string, few?: string, many?: string, other: string }} Phrase */
/** Catalogs by language and area. @type {Record<string, Record<string, Record<string, Phrase>>>} */
export const REFUSALS = {
  ru: {
    ask,
    autopost,
    board,
    brief,
    catchup,
    collab,
    competitors,
    connections,
    docs,
    event_rules,
    events,
    files,
    gateway,
    go,
    grants,
    hiring,
    inbox,
    limit,
    mcpcalls,
    oauth,
    org,
    plan,
    postlinks,
    posts,
    postreview,
    publish,
    slots,
    social,
    socialcomment,
    socialevents,
    tasks,
    team,
    tgedits,
    tgpoll,
    tgposts,
    tgreact,
    tgtext,
    threads,
    tokens,
    traffic,
    versions,
    wake,
  },
};

/**
 * The phrase of a refusal, or null when the catalog has no such code (a worker newer than the site, an error in plain
 * words from before the codes).
 * @param {unknown} code
 * @param {Record<string, unknown>} [params]
 * @param {unknown} [locale]
 */
export function refusalPhrase(code, params = {}, locale = DEFAULT_LOCALE) {
  if (!isRefusalCode(code)) return null;
  const [area, name] = /** @type {string} */ (code).split(".");
  const catalog = REFUSALS[localeOf(locale)]?.[area];
  const phrase = catalog && Object.hasOwn(catalog, name) ? catalog[name] : undefined;
  if (phrase === undefined) return null;
  const values = /** @type {Record<string, string | number>} */ (params && typeof params === "object" ? params : {});
  try {
    const form = typeof phrase === "string" ? phrase : pluralForm(values.n, phrase, locale);
    // the pseudo-locale of the admin (shared/pseudo.mjs) changes the phrase, not what fills it
    return fill(locale === PSEUDO ? pseudo(form) : form, values);
  } catch {
    return null; // a parameter the phrase needs did not come: the site and the worker are a deploy apart
  }
}

/**
 * The words for a refusal, or for anything else in the place of one: the phrase of a code of the catalog, the text as it
 * came (an older error in plain words, a third party's message), a non-object as it is. For a worker that writes for a
 * person itself (WORKER_EDGES in tests/refusals.test.mjs): a line of a journal, a page, a task.
 * @param {unknown} refusal
 * @param {unknown} [locale]
 */
export function phraseOf(refusal, locale = DEFAULT_LOCALE) {
  if (!refusal || typeof refusal !== "object") return refusal;
  const { error, params } = /** @type {{ error?: unknown, params?: Record<string, unknown> }} */ (refusal);
  return refusalPhrase(error, params, locale) ?? error;
}

/**
 * The phrase of a code, for a worker that writes for a person itself (WORKER_EDGES in tests/refusals.test.mjs): a note it
 * posts on the board, a page it renders, a line of a journal it puts together from several reasons. The code itself when
 * the catalog has no phrase for it — tests/refusals.test.mjs keeps that from happening.
 * @param {string} code
 * @param {Record<string, unknown>} [params]
 * @param {unknown} [locale]
 */
export const say = (code, params = {}, locale = DEFAULT_LOCALE) => refusalPhrase(code, params, locale) ?? code;

/**
 * The parameters of a refusal that lists several problems, each a refusal of its own ({ error, params, problems: [...] },
 * the rules of the text of a post or of a poll): the parameter `problems` becomes their phrases joined by "; " — the
 * worker put their codes there, the person reads the words. Any other refusal keeps its parameters.
 * @param {Record<string, unknown>} refusal — its problems already spoken
 */
function paramsOf(refusal) {
  const params = /** @type {Record<string, unknown> | undefined} */ (refusal.params);
  if (!Array.isArray(refusal.problems) || !params || typeof params !== "object" || !("problems" in params))
    return params;
  const words = refusal.problems.map((/** @type {unknown} */ p) =>
    String(/** @type {{ error?: unknown }} */ (p)?.error ?? p),
  );
  return { ...params, problems: words.join("; ") };
}

/**
 * Coded words and nothing else: { error: code } or { error: code, params } — not a status or a record that carries a code
 * among its own fields.
 * @param {unknown} value
 */
const isWords = (value) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  isRefusalCode(/** @type {{ error?: unknown }} */ (value).error) &&
  Object.keys(value).every((k) => k === "error" || k === "params");

/**
 * A worker's answer as the edge shows it: every refusal in it — an object whose `error` is a code of the catalog — gets its
 * phrase in `error` and keeps the code in `code`; a refusal listing problems reads them in its phrase (paramsOf). Coded words
 * under a field of their own (`warning: { error, params }`) become the line they were before the codes, with the code in
 * `<field>_code`; in a list they stay objects. Anything else stays as it came; an answer that already went through here is
 * left alone.
 * @template T
 * @param {T} data
 * @param {unknown} [locale]
 * @returns {T}
 */
export function spoken(data, locale = DEFAULT_LOCALE) {
  if (!data || typeof data !== "object") return data;
  if (Array.isArray(data)) {
    let changed = false;
    const items = data.map((item) => {
      const next = spoken(item, locale);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? /** @type {T} */ (/** @type {unknown} */ (items)) : data;
  }
  const source = /** @type {Record<string, unknown>} */ (data);
  /** @type {Record<string, unknown> | null} */
  let out = null;
  for (const [key, value] of Object.entries(source)) {
    const next = spoken(value, locale);
    if (next === value) continue;
    out ??= { ...source };
    if (isWords(value) && !(`${key}_code` in source)) {
      // words under a field of their own (a warning, the reason in a journal, a hold) stay words: a line, as before the
      // codes, with the code alongside
      out[key] = /** @type {{ error: string }} */ (next).error;
      out[`${key}_code`] = /** @type {{ error: string }} */ (value).error;
    } else out[key] = next;
  }
  if (source.code === undefined) {
    const phrase = refusalPhrase(source.error, paramsOf(out ?? source), locale);
    if (phrase !== null) out = { ...(out ?? source), code: source.error, error: phrase };
  }
  return /** @type {T} */ (out ?? data);
}
