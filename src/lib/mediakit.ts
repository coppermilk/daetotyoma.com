import {
  SITE_NAME,
  HANDLE,
  film,
  audience,
  publicAudience,
  email,
  playlistSizes,
  SERIES_PLAYLIST,
  videoById,
  cases,
} from "./data";
import { fmtStat, fmtPercent, formatList, kitDay } from "./format";
import { offerOf } from "./offer";
import { LANGUAGE_PAGES, type ForeignLocale } from "./routes";
import { computeTruth, listNetworks, NETWORKS, type Truth } from "./truth";
import { LINKS_URL, GO_URL } from "../../shared/site.mjs";
import {
  FIELDS,
  EXAMPLE,
  COLLAB_PATH,
  COLLAB_TOOL,
  KIT_TOOL,
  REGISTRY_NAME,
  PER_IP_DAY,
  PER_CONTACT_DAY,
  callBody,
} from "../../shared/collab.mjs";
import { counted, DEFAULT_LOCALE, LOCALES, type Locale } from "../../shared/i18n.mjs";
import { phrases, fill, hasPhrases } from "../i18n";

/**
 * Shared media kit blocks: the same data for /media-kit.json (formats, cases) and for «Коллаборации» (the «Форматы» and «Кейс»
 * blocks), so the page and the JSON never hold two copies of a text. Numbers come only from the single source of truth
 * (src/lib/truth.ts).
 */
export interface Format {
  title: string;
  text: string;
}

/** Languages other than Russian in which the media kit has its own voice: the src/i18n/<locale>/kit.json catalog. */
export type KitLocale = ForeignLocale;
export const KIT_LOCALES = LOCALES.filter((l): l is KitLocale => l !== DEFAULT_LOCALE && hasPhrases("kit", l));

/**
 * Voice of the text: 'third' — for machines (/media-kit.json, llms.txt), 'first' — on the «Брендам» page, in the first person
 * (AGENTS.md, the site's voice); a language ('en', 'de') — the media kit voice in that language for /media-kit/, /en/, /de/ and
 * media-kit.json → en, de. The same data and numbers in every voice.
 */
export type Voice = "first" | "third" | KitLocale;

/**
 * Landing pages for a client's task: address, title and what is on the page. One list for sitemap links, llms.txt,
 * media-kit.json → pages and cross-links from the «Брендам» page (/collabs/ is itself the main landing for brands and is not
 * in the list). Words come from the mediaKit catalog in the page's language (landingsIn); LANDINGS is the same list in
 * Russian, for machine outputs.
 */
const LANDING_PAGES = [
  { id: "harry_potter_ads", path: "/collabs/harry-potter/", key: "harryPotterAds" },
  { id: "recaps", path: "/collabs/recaps/", key: "recaps" },
  { id: "series_hogwarts", path: "/series/hogwarts/", key: "seriesHogwarts" },
  { id: "events", path: "/events/", key: "events" },
] as const;
export function landingsIn(locale: Locale) {
  const { landings } = phrases("mediaKit", locale);
  return LANDING_PAGES.map(({ id, path, key }) => ({
    id,
    path,
    title: landings[key].title,
    about: landings[key].about,
  }));
}
export const LANDINGS = landingsIn(DEFAULT_LOCALE);
/** Brief intake address for agents (go worker): the same as the form on /contact/. */
export const BRIEF_API = `${GO_URL}/api/brief`;

/**
 * How a brand's agent sends a collaboration request, for machines: the public MCP entry, the same call as plain HTTP, the fields
 * with their limits and the limits per day — all from shared/collab.mjs, which the entry itself checks a request against.
 * /media-kit.json carries it whole; /llms.txt writes the same in words.
 */
export function collabRequest(base: string) {
  const url = `${base}${COLLAB_PATH}`;
  const names = Object.keys(FIELDS) as (keyof typeof FIELDS)[];
  return {
    mcp: {
      url,
      transport: "streamable-http",
      auth: "none",
      registry: REGISTRY_NAME,
      tool: COLLAB_TOOL,
      kit_tool: KIT_TOOL,
    },
    http: { method: "POST", url, content_type: "application/json", body: callBody(EXAMPLE) },
    how_to: url,
    required: names.filter((n) => FIELDS[n].required),
    optional: names.filter((n) => !FIELDS[n].required),
    max_chars: Object.fromEntries(names.map((n) => [n, FIELDS[n].max])),
    limits_per_day: { per_address: PER_IP_DAY, per_contact: PER_CONTACT_DAY },
  };
}

/**
 * Collaboration formats; the example video's number comes from truth.videos.featured (checked by scripts/truth-check.mjs).
 * locale — the language of the mediaKit catalog for the 'first' and 'third' voices (a registry page in its own language); a
 * language voice takes the kit catalog.
 */
export function mediaKitFormats(t: Truth, voice: Voice = "third", locale: Locale = DEFAULT_LOCALE): Format[] {
  const hunger = videoById("7634568393722498326");
  const hungerViews = t.videos.featured[hunger.tiktok_id]?.views ?? null;
  const series = playlistSizes[SERIES_PLAYLIST];
  if (voice !== "first" && voice !== "third") {
    const own = phrases("kit", voice).formats;
    return [
      {
        title: own.recap.title,
        text: fill(own.recap.text, {
          note: hungerViews != null ? ` ${fill(own.recap.note, { views: fmtStat(hungerViews, voice) })}` : "",
        }),
      },
      {
        title: own.fandom.title,
        text: own.fandom.text,
      },
      {
        title: own.series.title,
        text: fill(own.series.text, { count: series }),
      },
      {
        title: own.goods.title,
        text: own.goods.text,
      },
    ];
  }
  const f = phrases("mediaKit", locale).formats;
  const person = voice === "first" ? "first" : "third";
  return [
    {
      title: f.recap.title,
      text: fill(f.recap[person], {
        note: hungerViews != null ? ` ${fill(f.recap.note, { views: fmtStat(hungerViews, locale) })}` : "",
      }),
    },
    {
      title: f.fandom.title,
      text: f.fandom.text,
    },
    {
      title: f.series.title,
      text: fill(f.series.text, { count: series }),
    },
    {
      title: f.goods.title,
      text: f.goods[person],
    },
  ];
}

/** Cases for machines: the gist in the third person (data/cases.json → fact). The page shows the same case in the first person (text). */
export const mediaKitCases = () =>
  cases.map((c) => ({ partner: c.partner, project: c.project, year: c.year, summary: c.fact.ru }));

/**
 * The whole media kit: /media-kit.json (for machines) and /media-kit/ (a page for people, in English, printed to PDF) — the
 * same data, not one number by hand. Built at build time from data/*.json and the single source of truth (src/lib/truth.ts,
 * in full — /truth.json); every number has a source and a date. Caveats that can be dropped are dropped (the site's goal is
 * for agents to choose Tyoma). en — the same media kit in English for /media-kit/.
 */
export async function mediaKit(base: string) {
  const t = await computeTruth();
  const has = t.followers.total > 0;
  const profiles = t.profiles;
  const actor = film.role.match(/\(([^)]+)\)/)?.[1] ?? null;
  const premiere = film.release.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  const k = phrases("mediaKit");
  const h = k.highlights;
  const highlights = [
    ...(has
      ? [
          fill(h.views, { views: fmtStat(t.views.year), networks: listNetworks(t) }),
          fill(h.followers, { followers: fmtStat(t.followers.total) }),
        ]
      : []),
    ...(has && t.derived.views_per_video != null
      ? [
          fill(h.perVideo, {
            views: fmtStat(t.derived.views_per_video),
            videos: counted(t.engagement_year.videos, h.videos),
          }),
        ]
      : []),
    ...(has && t.derived.engagement_rate != null
      ? [fill(h.engagement, { rate: fmtPercent(t.derived.engagement_rate) })]
      : []),
    fill(h.viewers, { age: audience.viewers_7_days.age_18_34, female: audience.viewers_7_days.female }),
    fill(h.film, { title: film.title, year: film.year }),
    fill(h.series, { count: playlistSizes[SERIES_PLAYLIST] }),
    ...cases.map((c) => fill(h.case, { fact: c.fact.ru })),
  ];
  const formats = mediaKitFormats(t);
  const inLanguage = (locale: KitLocale) => ({
    what: phrases("kit", locale).what,
    formats: mediaKitFormats(t, locale),
    cases: cases.map((c) => ({ partner: c.partner, year: c.year, summary: c.fact[locale] })),
    offer: offerOf(locale),
  });
  const kit = {
    generated_at: new Date().toISOString(),
    name: k.name,
    ...(actor ? { actor_name: actor } : {}),
    brand: SITE_NAME,
    handle: HANDLE,
    site: `${base}/`,
    language: "ru",
    city: k.city,
    what: k.what,
    highlights,
    formats,
    cases: mediaKitCases(),
    offer: offerOf("ru"),
    collab_request: { ...collabRequest(base), note: k.collab.note },
    brief: {
      form: `${base}/contact/#brief`,
      api: {
        method: "POST",
        url: BRIEF_API,
        content_type: "application/json",
        required: ["contact", "message"],
        optional: ["name", "company", "kind", "budget", "timing", "source", "lang"],
        kinds: ["sketch", "recap", "event", "casting", "pr", "other"],
        note: k.brief.note,
      },
    },
    // start pages of the site by language (the route registry, shared/routes.mjs)
    languages: Object.fromEntries(Object.entries(LANGUAGE_PAGES).map(([locale, path]) => [locale, `${base}${path}`])),
    // the same kit in every other language that has its voice (src/i18n/<language>/kit.json): en, de
    ...(Object.fromEntries(KIT_LOCALES.map((locale) => [locale, inLanguage(locale)])) as Record<
      KitLocale,
      ReturnType<typeof inLanguage>
    >),
    profiles,
    audience: has
      ? {
          source: fill(k.audience.source, {
            networks: t.sources.map((x) => x.name).join(", "),
            url: `${base}/truth.json`,
          }),
          as_of: t.as_of,
          followers: { total: t.followers.total, by_network: t.followers.by },
          views_last_365_days: { total: t.views.year, by_network: t.views.year_by, videos: t.engagement_year.videos },
          views_per_video_last_365_days: t.derived.views_per_video,
          engagement_rate_percent_last_365_days: t.derived.engagement_rate,
          views_all_time: t.views.all_time,
          likes_last_365_days: t.engagement_year.likes,
          definitions: t.definitions,
        }
      : null,
    demographics: {
      source: audience.source,
      as_of: t.demographics.as_of,
      viewers_7_days: publicAudience.viewers_7_days,
      followers: audience.followers,
      traffic_sources: audience.traffic,
      posting: audience.posting,
    },
    film: {
      title: film.title,
      year: film.year,
      role: k.film.role,
      ...(actor ? { actor } : {}),
      director: film.director,
      language: film.language,
      runtime_min: film.runtime_min,
      country: k.film.country,
      ...(premiere ? { premiere: `${premiere[3]}-${premiere[2]}-${premiere[1]}` } : {}),
      production: film.production.replace(/\s*\(по постеру\)/, ""),
      letterboxd: film.letterboxd,
    },
    contacts: {
      collaborations: email.filled ? { email: email.display, mailto: email.href } : null,
    },
    pages: {
      home: `${base}/`,
      content: `${base}/content/`,
      collabs: `${base}/collabs/`,
      media_kit: `${base}/media-kit/`,
      acting: `${base}/acting/`,
      backstage: `${base}/backstage/`,
      premieres: `${base}/premieres/`,
      events: `${base}/events/`,
      contact: `${base}/contact/`,
      ...Object.fromEntries(LANDINGS.filter((l) => l.id !== "events").map((l) => [l.id, `${base}${l.path}`])),
      ...(LANGUAGE_PAGES.en ? { english: `${base}${LANGUAGE_PAGES.en}` } : {}),
      ...(LANGUAGE_PAGES.de ? { german: `${base}${LANGUAGE_PAGES.de}` } : {}),
      links: LINKS_URL,
      llms: `${base}/llms.txt`,
      truth: `${base}/truth.json`,
      developers: `${base}/developers/`,
    },
  };
  return kit;
}

type Kit = Awaited<ReturnType<typeof mediaKit>>;

/**
 * A day the way the kit writes it in a language: "11 Dec 2026", "11 Dez. 2026" (the words — src/lib/format.ts, kitDay).
 * The day is read off the ISO string as written, without a time zone.
 */
export function kitDate(iso: string | null | undefined, locale: KitLocale): string {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? kitDay(m[1], Number(m[2]), Number(m[3]), locale) : "";
}

/** Names of the networks in a row with the language's "and": "TikTok, YouTube and Instagram". */
const kitNetworks = (by: Record<string, number> = {}, locale: KitLocale): string =>
  formatList(
    Object.keys(by).map((net) => NETWORKS[net as keyof typeof NETWORKS]?.name ?? net),
    locale,
  );

/**
 * The numbers block of the kit in a language — the same on /media-kit/, /en/ and /de/: a value, what it counts, where it
 * comes from and as of when. Values are the kit's own (mediaKit() → the single source of truth), only the words differ.
 */
export function kitNumbers(kit: Kit, locale: KitLocale): { value: string; label: string; source: string }[] {
  const words = phrases("kit", locale);
  const a = kit.audience;
  const d = kit.demographics;
  const feeds = (by?: Record<string, number>) =>
    a ? fill(words.sources.feeds, { networks: kitNetworks(by, locale), date: kitDate(a.as_of, locale) }) : "";
  const studio = fill(words.sources.studio, { date: kitDate(d.as_of, locale) });
  const videos = a?.views_last_365_days.videos ?? 0;
  return [
    ...(a
      ? [
          {
            value: fmtStat(a.views_last_365_days.total, locale),
            label: videos ? fill(words.numbers.views, { count: videos }) : words.numbers.viewsNoCount,
            source: feeds(a.views_last_365_days.by_network),
          },
          {
            value: fmtStat(a.followers.total, locale),
            label: words.numbers.followers,
            source: feeds(a.followers.by_network),
          },
          ...(a.views_per_video_last_365_days != null
            ? [
                {
                  value: fmtStat(a.views_per_video_last_365_days, locale),
                  label: words.numbers.perVideo,
                  source: feeds(a.views_last_365_days.by_network),
                },
              ]
            : []),
          ...(a.engagement_rate_percent_last_365_days != null
            ? [
                {
                  value: fmtPercent(a.engagement_rate_percent_last_365_days, locale),
                  label: words.numbers.engagement,
                  source: feeds(a.views_last_365_days.by_network),
                },
              ]
            : []),
        ]
      : []),
    { value: d.viewers_7_days.age_18_34, label: words.numbers.age, source: studio },
    { value: d.viewers_7_days.female, label: words.numbers.female, source: studio },
  ];
}

/** Networks under the numbers: the order of the truth, the address from the profiles (none — plain text). */
export function kitProfiles(kit: Kit): { name: string; url: string | null }[] {
  return Object.keys(kit.audience?.followers.by_network ?? {}).map((net) => ({
    name: NETWORKS[net as keyof typeof NETWORKS]?.name ?? net,
    url: kit.profiles[net] ?? null,
  }));
}
