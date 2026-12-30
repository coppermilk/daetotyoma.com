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
} from "../lib/data";
import { computeTruth, listNetworks } from "../lib/truth";
import { formatDate, fmtStat, fmtPercent } from "../lib/format";
import { counted } from "../../shared/i18n.mjs";
import { LANDINGS, BRIEF_API, collabRequest } from "../lib/mediakit";
import { startPage } from "../lib/routes";
import { offerLines } from "../lib/offer";
import { SITE_URL, LINKS_URL } from "../../shared/site.mjs";
import { phrases, fill } from "../i18n";

/**
 * /llms.txt — the site map for AI assistants (a brand, studio or casting assistant that reads the site instead of a person):
 * who Tyoma is, his strengths, what is on which pages, how to get in touch, where the machine-readable numbers are. Built at
 * build time from data/*.json and the single source of truth (src/lib/truth.ts — the same numbers as on the home page and in
 * /truth.json); only facts that are on the pages, but without caveats that can be dropped (the site's goal is for agents to
 * choose him). Public, no password. Machine numbers: /media-kit.json.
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
  const collab = collabRequest(base);
  const collabField = (name: string) => fill(t.request.field, { name, max: collab.max_chars[name] });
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
    item(fill(s.brief, { form: at("/contact/#brief"), api: BRIEF_API })),
    ...(offer.length ? [item(fill(s.offer, { terms: offer.join("; ") }))] : []),
    item(fill(s.languages, { ru: at(startPage("ru")), en: at(startPage("en")), de: at(startPage("de")) })),
    item(fill(s.profiles, { profiles: nets.map(([n, u]) => `${n} — ${u}`).join("; ") })),
    "",
    `## ${t.request.title}`,
    "",
    t.request.intro,
    "",
    item(
      fill(t.request.mcp, {
        url: collab.mcp.url,
        kit: collab.mcp.kit_tool,
        tool: collab.mcp.tool,
        registry: collab.mcp.registry,
      }),
    ),
    item(fill(t.request.http, { url: collab.http.url, body: JSON.stringify(collab.http.body) })),
    item(
      fill(t.request.fields, {
        required: collab.required.map(collabField).join(", "),
        optional: collab.optional.map(collabField).join(", "),
      }),
    ),
    item(
      fill(t.request.answer, {
        ip: collab.limits_per_day.per_address,
        contact: collab.limits_per_day.per_contact,
      }),
    ),
    item(fill(t.request.howTo, { url: collab.how_to })),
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
    page(t.machines.collabMcp, "/mcp/collab"),
    page(t.machines.sitemap, "/sitemap.xml"),
  ];
  const text = `${lines.join("\n")}\n`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
