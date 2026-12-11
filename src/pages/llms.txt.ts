import type { APIRoute } from "astro";
import {
  SITE_NAME,
  HANDLE,
  links,
  film,
  email,
  audience,
  playlistSizes,
  SERIES_PLAYLIST,
  BIO,
  cases,
  agent,
  manager,
} from "../lib/data";
import { computeTruth, listNetworks } from "../lib/truth";
import { formatDate, fmtStat, fmtPercent } from "../lib/format";
import { counted } from "../../shared/i18n.mjs";
import { LANDINGS, BRIEF_API } from "../lib/mediakit";
import { startPage } from "../lib/routes";
import { offerLines } from "../lib/offer";
import { SITE_URL, LINKS_URL } from "../../shared/site.mjs";
import { phrases, fill } from "../i18n";

/**
 * /llms.txt — карта сайта для ИИ-ассистентов (ассистент бренда, студии или кастинга, который читает визитку вместо человека):
 * кто такой Тёма, чем силён, что на каких страницах, как связаться, где цифры в машинном виде. Собирается при сборке из
 * data/*.json и единого источника истины (src/lib/truth.ts — те же цифры, что на главной и в /truth.json); только факты, которые есть на страницах, но без оговорок, которые можно опустить (решение Тёмы: цель сайта —
 * чтобы агенты выбирали его). Публично, без пароля. Машинные цифры — /media-kit.json.
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL(SITE_URL)).href.replace(/\/$/, "");
  const t = phrases("llms");
  const s = t.summary;
  const truth = await computeTruth();
  const v = audience.viewers_7_days;
  const snapshotDate = audience.source.match(/\d{2}\.\d{2}\.\d{4}/)?.[0] ?? "";
  const nets = [
    ["TikTok", links.tiktok],
    ["YouTube", links.youtube?.url],
    ["Instagram", truth.profiles.instagram],
    ["Telegram", links.telegram],
  ].filter(([, u]) => u);
  // The layout of the file — headings, list markers, line breaks — is code; the words are phrases (src/i18n/ru/llms.json).
  const at = (path: string) => `${base}${path}`;
  const item = (line: string) => `- ${line}`;
  const page = (phrase: string, path: string) => item(fill(phrase, { url: at(path) }));
  const numbers = truth.followers.total
    ? item(
        fill(s.numbers, {
          year: fmtStat(truth.views.year),
          networks: listNetworks(truth),
          allTime: fmtStat(truth.views.all_time),
          followers: fmtStat(truth.followers.total),
          byNetwork: Object.entries(truth.followers.by)
            .map(([net, n]) => `${truth.sources.find((x) => x.net === net)?.name ?? net} ${fmtStat(n)}`)
            .join(", "),
          date: truth.as_of ? formatDate(truth.as_of) : s.buildDate,
          truth: at("/truth.json"),
        }),
      )
    : "";
  const perVideo =
    truth.followers.total && truth.derived.views_per_video != null
      ? item(
          fill(s.perVideo, {
            views: fmtStat(truth.derived.views_per_video),
            videos: counted(truth.engagement_year.videos, s.videos),
            rate: fmtPercent(truth.derived.engagement_rate),
          }),
        )
      : "";
  const real = (a?: string) => !!a && !a.trim().startsWith("[");
  const offer = offerLines("ru");
  const lines = [
    `# ${SITE_NAME} (${HANDLE})`,
    "",
    ...t.intro.map((line) => `> ${fill(line, { bio: BIO })}`),
    "",
    `## ${s.title}`,
    "",
    numbers,
    perVideo,
    item(
      fill(s.audience, {
        age: v.age_18_34,
        female: v.female,
        countries: Object.entries(v.countries)
          .map(([c, p]) => `${c} ${p}`)
          .join(", "),
        source: `TikTok Studio${snapshotDate ? `, ${snapshotDate}` : ""}`,
      }),
    ),
    item(fill(s.film, { title: film.title, year: film.year, director: film.director, letterboxd: film.letterboxd })),
    item(fill(s.cases, { cases: cases.map((c) => c.fact.ru).join("; ") })),
    item(fill(s.brands, { collabs: at("/collabs/") })),
    item(fill(s.formats, { episodes: playlistSizes[SERIES_PLAYLIST] })),
    item(
      fill(s.contact.text, {
        contact: email.filled
          ? fill(s.contact.mail, {
              email: email.display,
              collabs: at("/collabs/"),
              brief: at("/contact/#brief"),
              mediaKit: at("/media-kit/"),
              mediaKitJson: at("/media-kit.json"),
            })
          : fill(s.contact.page, { url: at("/collabs/") }),
      }),
    ),
    item(
      fill(s.casting.text, {
        agent: real(agent.email)
          ? fill(s.casting.agent, { name: agent.name, email: agent.email })
          : fill(s.casting.agentPage, { url: at("/acting/") }),
        manager: real(manager.email)
          ? fill(s.casting.manager, { name: manager.name, email: manager.email })
          : fill(s.casting.managerPage, { url: at("/contact/") }),
      }),
    ),
    item(fill(s.brief, { form: at("/contact/#brief"), api: BRIEF_API })),
    ...(offer.length ? [item(fill(s.offer, { terms: offer.join("; ") }))] : []),
    item(fill(s.languages, { ru: at(startPage("ru")), en: at(startPage("en")), de: at(startPage("de")) })),
    item(fill(s.profiles, { profiles: nets.map(([n, u]) => `${n} — ${u}`).join("; ") })),
    "",
    `## ${t.pages.title}`,
    "",
    page(t.pages.home, "/"),
    page(t.pages.content, "/content/"),
    page(t.pages.collabs, "/collabs/"),
    LANDINGS.filter((l) => l.id !== "events")
      .map((l) => `- ${base}${l.path} — ${l.title}: ${l.about}`)
      .join("\n"),
    page(t.pages.acting, "/acting/"),
    page(t.pages.backstage, "/backstage/"),
    page(t.pages.premieres, "/premieres/"),
    page(t.pages.events, "/events/"),
    page(t.pages.contact, "/contact/"),
    item(fill(t.pages.languages, { en: at(startPage("en")), de: at(startPage("de")) })),
    item(fill(t.pages.links, { url: LINKS_URL })),
    item(fill(t.pages.legal, { privacy: at("/privacy/"), terms: at("/terms/") })),
    "",
    `## ${t.machines.title}`,
    "",
    page(t.machines.truth, "/truth.json"),
    page(t.machines.mediaKit, "/media-kit/"),
    page(t.machines.mediaKitJson, "/media-kit.json"),
    item(fill(t.machines.schema, { collabs: at("/collabs/"), content: at("/content/") })),
    page(t.machines.developers, "/developers/"),
    page(t.machines.sitemap, "/sitemap.xml"),
  ];
  const text = `${lines.join("\n")}\n`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
