// The channel editor feed: packages of Telegram post edits (data/tgedit/*.json) → /tgedit.json.
// Team agents write packages as a PR to this repository; the merge into main is the approval. The userbot on the NAS (minion2,
// the tgedit engine) reads the feed and runs each package by id once, by its own rules: a dry check of old against the post,
// limits, a log. The schema is the engine's (minions/userbot/core/tgedit.py): an error in a package fails the build instead
// of reaching the channel.
import { tagsInAuthorText } from "./tgmarkup.mjs";

export const ACTIONS = ["edit", "link", "delete", "desc", "pin_new", "pin", "about", "drop_emoji", "dm"];
/** drop_emoji: old — the id of a premium emoji to remove from the post (with its glyph and the space before it). Only these ids: the same list as the
 *  engine's DROPPABLE (minions/userbot/core/tgedit.py); widening it is a reviewed change in both repositories. 5413595874750148652 — no. 51, red speech bubbles. */
export const DROPPABLE_EMOJI = ["5413595874750148652"];
export const CHANNEL_ACTIONS = ["desc", "pin_new", "about", "dm"];
/** pin: new — on (pin an existing post without notification) or off (unpin); about: the whole channel description, up to Telegram's limit. */
export const PIN_STATES = ["on", "off"];
export const ABOUT_LIMIT = 255;
/** dm: one private message from the userbot account. old — the addressee (@username, 5–32 characters), new — plain text up to DM_LIMIT; post is 0 (no channel post). */
export const DM_LIMIT = 1000;
export const DM_PER_DAY = 3;
export const DM_TO = /^@[A-Za-z][A-Za-z0-9_]{4,31}$/;
export const RULES = { max_deletes: 15, min_pause_sec: 10, apply_once: true, old_must_match_once: true };
const ITEM_KEYS = new Set(["post", "action", "old", "new", "only_if_empty", "link_to", "italic"]);
/** The address an edit links to (link_to): one https address without spaces, quotes or angle brackets — the same check as the engine's (`_ADDRESS`). */
export const LINK_TO = /^https:\/\/[^\s<>"'\u0000-\u001f\u007f]+$/;
export const LINK_TO_LIMIT = 2000;
const PKG_KEYS = new Set(["id", "author", "why", "edits"]);
/** Packages applied before the tag check existed: 655-1189-vaza put <a href> into `new`, and the tags came out in the channel as
 *  letters (defect 687). The package stays in the feed as it was applied (the engine runs a package once by id); the list is
 *  closed — a new package with a tag fails the build. */
export const LEGACY_TAG_PACKAGES = Object.freeze(["655-1189-vaza"]);
const ID = /^\d+-[a-z0-9-]+$/;

/** Checks one package; returns a list of errors (empty — valid). */
export function checkPackage(pkg, file = "") {
  const errs = [];
  const at = (m) => errs.push(`${file || pkg?.id || "пакет"}: ${m}`);
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    at("не объект");
    return errs;
  }
  for (const k of Object.keys(pkg)) if (!PKG_KEYS.has(k)) at(`лишний ключ ${k}`);
  if (typeof pkg.id !== "string" || !ID.test(pkg.id)) at("id — «номер-слово», например 475-cleanup");
  if (file && pkg.id && file.replace(/\.json$/, "") !== pkg.id) at(`файл должен называться ${pkg.id}.json`);
  if (typeof pkg.author !== "string" || !pkg.author) at("author — id роли");
  if (typeof pkg.why !== "string" || !pkg.why) at("why — одна строка, зачем");
  if (!Array.isArray(pkg.edits) || !pkg.edits.length) {
    at("edits — непустой список");
    return errs;
  }
  let deletes = 0;
  pkg.edits.forEach((e, i) => {
    const n = `правка ${i + 1}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      at(`${n}: не объект`);
      return;
    }
    for (const k of Object.keys(e)) if (!ITEM_KEYS.has(k)) at(`${n}: лишний ключ ${k}`);
    if (!Number.isInteger(e.post) || e.post < 0) at(`${n}: post — целое ≥ 0`);
    if (!ACTIONS.includes(e.action)) {
      at(`${n}: action одно из ${ACTIONS.join(", ")}`);
      return;
    }
    for (const k of ["old", "new"]) if (k in e && typeof e[k] !== "string") at(`${n}: ${k} — текст`);
    // The text of an edit is plain text plus checked <tg-emoji>: a tag or an entity typed into `new` reaches the channel as
    // letters (defect 687). A link is link_to (an entity on the words) or the link action, never <a href> in the text.
    if (typeof e.new === "string" && e.action !== "link" && !LEGACY_TAG_PACKAGES.includes(pkg.id)) {
      const typed = tagsInAuthorText(e.new);
      const found = [...typed.tags, ...typed.entities];
      if (found.length)
        at(`${n}: new holds markup that would show as text (${found.join(", ")}) — use link_to for a link`);
    }
    if ("only_if_empty" in e && typeof e.only_if_empty !== "boolean") at(`${n}: only_if_empty — true/false`);
    if ("link_to" in e) {
      if (typeof e.link_to !== "string" || e.link_to.length > LINK_TO_LIMIT || !LINK_TO.test(e.link_to))
        at(`${n}: link_to — один https-адрес`);
      else if (e.action !== "edit" || !e.new) at(`${n}: link_to — у edit с непустым new`);
    }
    if ("italic" in e) {
      const ok =
        Array.isArray(e.italic) &&
        e.italic.length > 0 &&
        e.italic.every(
          (r) =>
            Array.isArray(r) &&
            r.length === 2 &&
            Number.isInteger(r[0]) &&
            Number.isInteger(r[1]) &&
            r[0] >= 0 &&
            r[1] > 0 &&
            typeof e.new === "string" &&
            r[0] + r[1] <= e.new.length,
        );
      if (!ok) at(`${n}: italic must be a list of [offset, length] inside new (UTF-16 units)`);
      else if (e.action !== "edit" || e.link_to) at(`${n}: italic goes with an edit that has new and no link_to`);
    }
    if (e.action === "drop_emoji") {
      if (e.new) at(`${n}: drop_emoji takes no new`);
      if (e.old && !DROPPABLE_EMOJI.includes(e.old))
        at(`${n}: drop_emoji — old must be one of ${DROPPABLE_EMOJI.join(", ")}`);
    }
    const onChannel = CHANNEL_ACTIONS.includes(e.action);
    if (onChannel !== (e.post === 0)) at(`${n}: ${e.action} — post ${onChannel ? "0" : "> 0"}`);
    if (["edit", "link", "about", "drop_emoji", "dm"].includes(e.action) && !e.old) at(`${n}: ${e.action} — нужен old`);
    if (["link", "desc", "pin_new", "pin", "about", "dm"].includes(e.action) && !e.new)
      at(`${n}: ${e.action} — нужен new`);
    if (e.action === "pin" && !PIN_STATES.includes(e.new)) at(`${n}: pin — new это ${PIN_STATES.join(" или ")}`);
    if (e.action === "about" && (String(e.old ?? "").length > ABOUT_LIMIT || String(e.new ?? "").length > ABOUT_LIMIT))
      at(`${n}: about — old и new до ${ABOUT_LIMIT} знаков`);
    if (e.action === "dm") {
      if (!DM_TO.test(String(e.old ?? ""))) at(`${n}: dm — old must be an @username`);
      if (String(e.new ?? "").length > DM_LIMIT) at(`${n}: dm — new up to ${DM_LIMIT} characters`);
    }
    if (e.action === "delete") deletes++;
  });
  if (deletes > RULES.max_deletes) at(`удалений ${deletes}, можно не больше ${RULES.max_deletes}`);
  if (QUOTE_ID.test(pkg.id)) errs.push(...checkQuotePackage(pkg));
  return errs;
}

/** Builds the feed from packages { file: package }; throws if any package is bad or an id repeats. */
export function buildFeed(files) {
  const errs = [];
  const seen = new Set();
  const packages = [];
  for (const [file, pkg] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }))) {
    errs.push(...checkPackage(pkg, file));
    if (seen.has(pkg?.id)) errs.push(`${file}: id ${pkg.id} уже есть`);
    seen.add(pkg?.id);
    packages.push(pkg);
  }
  if (errs.length) throw new Error(`фид редактора: ${errs.join("; ")}`);
  return { version: 1, rules: RULES, packages };
}

// ---------- what the engine has done: the summary from the version reports of project REPORT_PROJECT ----------
// The engine writes tgedit_report.json on the NAS (a fold of its log, minions/userbot/core/tgedit.py → summary); nas-update
// forwards it, when it changes, into the details of this project's version report (relay_file in [report]). A package run in
// on mode is never touched by the engine again (apply_once), so it leaves the feed entirely: applied edits go to the admin
// archive, skipped and failed ones to a separate list with the reason (to fix — a new package).

export const REPORT_PROJECT = "minion2-tgedit";
// The shared NAS → site channel: the engine puts the same summary into outbox/tgedit-report.json, nas-update sends it to the
// site's inbox (workers/go/src/inbox.mjs). Until the NAS is switched over, the summary also goes the old way (REPORT_PROJECT
// version reports); both are read.
export const REPORT_KIND = "tgedit-report";
export const STATUSES = ["applied", "skipped", "error", "dry_ok"];
export const UNREPORTED = "нет в отчёте движка";
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const short = (s, n = 200) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .slice(0, n);

/** One package from the engine's report, or null if it does not fit the schema (foreign input: everything is checked, extras dropped). */
function reportedPackage(p) {
  if (!p || typeof p !== "object" || typeof p.id !== "string" || !ID.test(p.id) || !["on", "dry"].includes(p.mode))
    return null;
  const items = (Array.isArray(p.items) ? p.items : []).flatMap((it) => {
    if (!Array.isArray(it) || !Number.isInteger(it[0]) || !ACTIONS.includes(it[1]) || !STATUSES.includes(it[2]))
      return [];
    return [{ post: it[0], action: it[1], status: it[2], reason: short(it[3], 80) }];
  });
  return {
    id: p.id,
    mode: p.mode,
    at: ISO.test(p.at) ? p.at : null,
    items,
    refused: typeof p.refused === "string" && p.refused ? short(p.refused) : null,
  };
}

/** Both summary histories in one, newest first: inbox rows { body, received_at } converted to version report rows { details, reported_at }. */
export function mergeReportHistory(versions = [], inbox = []) {
  const rows = [...versions, ...inbox.map((m) => ({ details: m?.body, reported_at: m?.received_at ?? null }))];
  return rows.sort((a, b) => String(b?.reported_at ?? "").localeCompare(String(a?.reported_at ?? "")));
}

/** The engine's summary from the report history (newest first): for each package the newest report that has it is taken.
 *  A report without our schema is skipped. lost — how many packages the engine pushed out of the fresh summary (dropped: old
 *  ones, to fit in 3900 characters) that no report in the history remembers any more: such a package would silently return
 *  to the feed, so the loss is shown as a number. → { reported_at, packages: Map id → package, lost } */
export function readReports(history = []) {
  const packages = new Map();
  let reportedAt = null,
    dropped = 0,
    inLatest = 0;
  for (const row of history) {
    const d = row?.details;
    if (!d || typeof d !== "object" || d.v !== 1 || !Array.isArray(d.packages)) continue;
    const latest = reportedAt === null;
    reportedAt ??= row.reported_at ?? null;
    for (const p of d.packages.map(reportedPackage)) if (p && !packages.has(p.id)) packages.set(p.id, p);
    if (latest) {
      dropped = Number.isInteger(d.dropped) && d.dropped > 0 ? d.dropped : 0;
      inLatest = packages.size;
    }
  }
  // the oldest are always the ones pushed out, so packages remembered only by old reports are among those pushed out
  return { reported_at: reportedAt, packages, lost: Math.max(0, dropped - (packages.size - inLatest)) };
}

/** Match results to a package's edits in order: post and action match, each edit once (a post may have two edits of one
 *  kind; the engine reports them in package order). A package rejected as a whole — all edits skipped. */
function matchEdits(pkg, rep) {
  if (rep.refused) return pkg.edits.map((e) => ({ edit: e, status: "skipped", reason: rep.refused }));
  const used = new Set();
  const out = [];
  for (const it of rep.items) {
    const i = pkg.edits.findIndex((e, n) => !used.has(n) && e.post === it.post && e.action === it.action);
    if (i < 0) continue;
    used.add(i);
    out.push({ edit: pkg.edits[i], status: it.status, reason: it.reason });
  }
  // edits the engine did not report on (the package was edited after the run, the report was cut) are not lost but shown as skipped
  pkg.edits.forEach((e, n) => {
    if (!used.has(n)) out.push({ edit: e, status: "skipped", reason: UNREPORTED });
  });
  return out;
}

/** Splits the feed by the engine's summary: packages run in on mode leave the feed; their edits go to the archive (applied) or
 *  to skipped (with the reason). → { feed, archive, skipped, dry, reported_at, lost }; feed — the same version 1 format plus
 *  skipped, reported_at and lost. */
export function splitFeed(feed, reports) {
  const archive = [],
    skipped = [],
    dry = [],
    packages = [];
  for (const pkg of feed.packages) {
    const rep = reports.packages.get(pkg.id);
    if (!rep || rep.mode !== "on") {
      if (rep) dry.push({ package: pkg.id, at: rep.at, items: rep.items });
      packages.push(pkg);
      continue;
    }
    for (const { edit, status, reason } of matchEdits(pkg, rep)) {
      const row = {
        package: pkg.id,
        at: rep.at,
        post: edit.post,
        action: edit.action,
        status,
        reason,
        old: edit.old ?? null,
        new: edit.new ?? null,
        ...(edit.link_to ? { link_to: edit.link_to } : {}),
        ...(edit.italic ? { italic: edit.italic } : {}),
      };
      (status === "applied" ? archive : skipped).push(row);
    }
  }
  const publicSkip = skipped.map(({ package: p, at, post, action, status, reason }) => ({
    package: p,
    at,
    post,
    action,
    status,
    reason,
  }));
  const lost = reports.lost ?? 0;
  return {
    feed: { ...feed, packages, skipped: publicSkip, reported_at: reports.reported_at, lost },
    archive,
    skipped,
    dry,
    reported_at: reports.reported_at,
    lost,
  };
}

// ---------- package V3 (В3): a line from the video and a question under the autopost title (docs/FEEDS.md) ----------
// There is no transcript at posting time, so a package adds the line and the question once the video has text. They are added
// AFTER the title, not instead of the «👁‍🗨 … ⬇️» line: autopost emoji are premium, the engine does not touch them (PROTECTED),
// and an edit whose old touches emoji is skipped. So old is only the title, without emoji. The line is checked against the
// transcript at build time (src/pages/tgedit.json.ts): YouTube texts exist only there.

/** V3 package id: the post number and -v3. */
export const QUOTE_ID = /^\d+-v3$/;
const QUOTE_WHY = /^В3 · ролик (\S+) · /;
const QUOTE_TAIL = /^\n\n«([^«»\n]+)»\n(<tg-emoji emoji-id="\d{1,20}">[^<>]{1,16}<\/tg-emoji> [^\n<>]*\?[^\n<>]*)$/;
const EMOJI_GLYPH = /\p{Extended_Pictographic}/u;
const BUTTONS = /Посмотреть|сотрудничество|Смотреть видео|Смотреть:/;
/** Continuous text for a verbatim check: spaces and line breaks become one space. */
const flat = (s) => String(s).replace(/\s+/g, " ").trim();

/** What a V3 package adds: { video, quote, question }, or null if the package is not V3 or does not fit the template. */
export function quoteOf(pkg) {
  const video = QUOTE_ID.test(pkg?.id ?? "") && String(pkg?.why ?? "").match(QUOTE_WHY)?.[1];
  const e = pkg?.edits?.length === 1 ? pkg.edits[0] : null;
  if (!video || e?.action !== "edit" || !e.old || !e.new?.startsWith(e.old)) return null;
  const m = e.new.slice(e.old.length).match(QUOTE_TAIL);
  return m ? { video, quote: m[1], question: m[2] } : null;
}

/** Checks a V3 package against the template; transcript — the video's continuous transcript (null — do not check). → errors.
 *  @param {any} pkg
 *  @param {string | null} [transcript] */
export function checkQuotePackage(pkg, transcript = null) {
  const at = (m) => `${pkg?.id ?? "пакет"}: ${m}`;
  if (!QUOTE_WHY.test(String(pkg?.why ?? ""))) return [at("why начинается с «В3 · ролик <id из subtitles> · »")];
  if (pkg.edits?.length !== 1 || pkg.edits[0].action !== "edit") return [at("ровно одна правка edit")];
  const { old = "", new: next = "" } = pkg.edits[0];
  const errs = [];
  if (EMOJI_GLYPH.test(old))
    errs.push(at("old — только название, без эмодзи: эмодзи автопоста премиум, движок их не трогает"));
  if (BUTTONS.test(old) || BUTTONS.test(next))
    errs.push(at("кнопки «Посмотреть» и строка сотрудничества не трогаются"));
  const q = quoteOf(pkg);
  if (!q) return [...errs, at("new — old, пустая строка, «реплика», строка «<tg-emoji …>…</tg-emoji> вопрос?»")];
  if (transcript !== null && !flat(transcript).includes(flat(q.quote)))
    errs.push(at(`реплики «${q.quote}» нет в расшифровке ролика ${q.video}`));
  return errs;
}
