// Ссылки, которые стоят в постах канала Telegram, и сверка ссылок (№423, дефект №418).
// Telegram не отдаёт источник перехода: переход по ссылке из поста приходит без referrer и до правки записывался как direct
// (19.11–01.12.2026: telegram — 2 перехода из 865). Поэтому воркер сам знает, какие ссылки стоят в постах: раз в час (крон будильника,
// своего крона нет) читает фид канала у воркера social (/telegram/feed.json), каждый короткий адрес поста переводит в имя ссылки тем же
// правилом, что и редирект, и запоминает имя в post_links. Переход по такой ссылке без источника и без метки пишется как telegram
// с меткой tg-post (postPlacement). Строка из post_links не удаляется: фид отдаёт только последние посты, а ссылка в старом посте
// остаётся ссылкой поста. Итог обхода — одна строка link_check: её отдают GET /api/links и POST /api/sync, оттуда она идёт в MCP.
import { SOCIAL_URL } from "../../../shared/site.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const POST_LINKS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS post_links (slug TEXT PRIMARY KEY, post INTEGER NOT NULL, seen_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS link_check (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL, result TEXT NOT NULL)",
];

/** Сколько адресов постов разбирается одновременно (каждый — 2–3 коротких запроса к базе). */
export const RESOLVE_AT_ONCE = 20;

/** Метка размещения «ссылка стоит в посте канала» — та же, что ставят руками (?s=tg-post у tg-collabs). */
export const POST_LABEL = "tg-post";

/**
 * Источник и метка перехода с учётом канала. Меняется только переход без источника (direct): метка размещения tg-… (её ставят
 * на ссылки канала: tg-post, tg-pin, tg-desc) или ссылка из поста без метки — это Telegram. Остальное — как было.
 */
export function postPlacement({ app, campaign }, inPost) {
  if (app !== "direct") return { app, campaign };
  if (/(^| )tg-/.test(campaign || "")) return { app: "telegram", campaign };
  if (!campaign && inPost) return { app: "telegram", campaign: POST_LABEL };
  return { app, campaign };
}

/** Стоит ли ссылка с этим именем в посте канала. */
export const inPost = async (env, slug) =>
  Boolean(await env.DB.prepare("SELECT 1 FROM post_links WHERE slug = ?").bind(slug).first());

/** Короткие адреса постов фида: Map(адрес → номер самого свежего поста, где он стоит). Чистая функция. */
export function postHrefs(feed) {
  const out = new Map();
  for (const p of feed?.posts || []) {
    if (!Number.isInteger(p?.id)) continue;
    for (const l of p.links || [])
      if (l?.short && typeof l.href === "string" && (out.get(l.href) ?? 0) < p.id) out.set(l.href, p.id);
  }
  return out;
}

/**
 * Обход постов: адрес → имя ссылки (resolve(href): имя; null — записи в базе нет; undefined — адрес не короткая ссылка, а страница
 * сайта) → post_links. Возвращает { feed, feed_at, posts, post_links, missing: [{ post, href }] }; фид не ответил — feed: false,
 * в базе ничего не меняется. Не бросает на сбое фида: сверка пишет «посты не сверены», а не падает.
 */
export async function syncPostLinks(env, resolve, o = {}) {
  const fetchFn = o.fetchFn || fetch,
    at = new Date(o.now ?? Date.now()).toISOString();
  let feed = null;
  try {
    const res = await fetchFn(`${SOCIAL_URL}/telegram/feed.json`, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) feed = await res.json();
  } catch {
    feed = null;
  }
  if (!Array.isArray(feed?.posts)) return { feed: false, feed_at: null, posts: 0, post_links: 0, missing: [] };
  const found = new Map(),
    missing = [];
  // Адреса разбираются пачками: по одному — 2–3 запроса к базе на адрес подряд, на сотне адресов POST /api/sync не укладывался
  // в 25 секунд ожидания сайта (02.12.2026, сразу после выпуска). Порядок итога — как в фиде.
  const hrefs = [...postHrefs(feed)];
  for (let i = 0; i < hrefs.length; i += RESOLVE_AT_ONCE) {
    const batch = hrefs.slice(i, i + RESOLVE_AT_ONCE);
    const slugs = await Promise.all(batch.map(([href]) => resolve(href)));
    batch.forEach(([href, post], k) => {
      const slug = slugs[k];
      if (slug === undefined) return;
      if (slug === null) missing.push({ post, href });
      else if ((found.get(slug) ?? 0) < post) found.set(slug, post);
    });
  }
  const stmts = [...found].map(([slug, post]) =>
    env.DB.prepare(
      "INSERT INTO post_links (slug, post, seen_at) VALUES (?1, ?2, ?3) ON CONFLICT (slug) DO UPDATE SET post = ?2, seen_at = ?3",
    ).bind(slug, post, at),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return {
    feed: true,
    feed_at: feed.fetched_at ?? null,
    posts: feed.posts.length,
    post_links: found.size + missing.length,
    missing,
  };
}

/** Итог сверки одной строкой — её читают люди и роли в MCP (команды links и sync_links). Только числа обхода. */
export function checkLine(c) {
  // coded words with the numbers as parameters: the edge (call() of the site) turns them into the line under the field of
  // their own (`line`, the code alongside in `line_code`)
  return c.feed
    ? refuse("postlinks.check_line", {
        at: c.at,
        links: c.links,
        broken: c.broken.length,
        posts: c.posts,
        post_links: c.post_links,
        missing: c.missing.length,
      })
    : refuse("postlinks.check_line_no_feed", { at: c.at, links: c.links, broken: c.broken.length });
}

export async function saveCheck(env, check) {
  await env.DB.prepare(
    "INSERT INTO link_check (id, at, result) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET at = ?1, result = ?2",
  )
    .bind(check.at, JSON.stringify(check))
    .run();
}

/** Последняя сверка или null — её ещё не было. */
export async function lastCheck(env) {
  const row = await env.DB.prepare("SELECT result FROM link_check WHERE id = 1").first();
  return row ? JSON.parse(row.result) : null;
}
