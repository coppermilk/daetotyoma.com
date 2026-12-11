import type { APIRoute } from "astro";
import {
  SITE_NAME,
  HANDLE,
  links,
  film,
  email,
  audience,
  playlistSizes,
  BIO,
  cases,
  agent,
  manager,
} from "../lib/data";
import { computeTruth, listNetworks } from "../lib/truth";
import { formatDate, fmtStat, fmtPercent, pluralRu } from "../lib/format";
import { LANDINGS, BRIEF_API } from "../lib/mediakit";
import { offerLines } from "../lib/offer";
import { SITE_URL, LINKS_URL } from "../../shared/site.mjs";

/**
 * /llms.txt — карта сайта для ИИ-ассистентов (ассистент бренда, студии или кастинга, который читает визитку вместо человека):
 * кто такой Тёма, чем силён, что на каких страницах, как связаться, где цифры в машинном виде. Собирается при сборке из
 * data/*.json и единого источника истины (src/lib/truth.ts — те же цифры, что на главной и в /truth.json); только факты, которые есть на страницах, но без оговорок, которые можно опустить (решение Тёмы: цель сайта —
 * чтобы агенты выбирали его). Публично, без пароля. Машинные цифры — /media-kit.json.
 */
export const GET: APIRoute = async ({ site }) => {
  const base = (site ?? new URL(SITE_URL)).href.replace(/\/$/, "");
  const t = await computeTruth();
  const v = audience.viewers_7_days;
  const snapshotDate = audience.source.match(/\d{2}\.\d{2}\.\d{4}/)?.[0] ?? "";
  const nets = [
    ["TikTok", links.tiktok],
    ["YouTube", links.youtube?.url],
    ["Instagram", t.profiles.instagram],
    ["Telegram", links.telegram],
  ].filter(([, u]) => u);
  const numbers = t.followers.total
    ? `- Просмотров роликов за последние 365 дней: ${fmtStat(t.views.year)} (${listNetworks(t)}), за всё время: ${fmtStat(t.views.all_time)}; подписчиков: ${fmtStat(t.followers.total)} (${Object.entries(
        t.followers.by,
      )
        .map(([net, n]) => `${t.sources.find((x) => x.net === net)?.name ?? net} ${fmtStat(n)}`)
        .join(
          ", ",
        )}) — по данным соцсетей на ${t.as_of ? formatDate(t.as_of) : "дату сборки"}; точные числа и формулы — ${base}/truth.json.`
    : "";
  const perVideo =
    t.followers.total && t.derived.views_per_video != null
      ? `- В среднем ${fmtStat(t.derived.views_per_video)} просмотров на ролик (${pluralRu(t.engagement_year.videos, ["ролик", "ролика", "роликов"])} за 365 дней); вовлечённость ${fmtPercent(t.derived.engagement_rate)} — лайки, репосты и комментарии к просмотрам тех же роликов.`
      : "";
  const real = (a?: string) => !!a && !a.trim().startsWith("[");
  const offer = offerLines("ru");
  const text = `# ${SITE_NAME} (${HANDLE})

> ${BIO} Сайт — визитка для брендов, студий и кастингов:
> лучшие ролики, кадры со съёмок, ивенты, актёрство и контакты. Язык сайта — русский.

## Коротко о главном

${numbers}
${perVideo}
- Аудитория: ${v.age_18_34} зрителей в возрасте 18–34 лет, ${v.female} — девушки; география за неделю: ${Object.entries(
    v.countries,
  )
    .map(([c, p]) => `${c} ${p}`)
    .join(", ")} (TikTok Studio${snapshotDate ? `, ${snapshotDate}` : ""}).
- Кино: главная роль в фильме «${film.title}» (Австрия, ${film.year}, режиссёр ${film.director}); ${film.letterboxd}
- Кейсы: ${cases.map((c) => c.fact).join("; ")}.
- Для брендов: реклама у блогера из Вены — интеграции в роликах (скетч, пересказ к премьере, серия, ивент); подробно — ${base}/collabs/.
- Форматы для брендов: пересказ фильма или сериала к премьере, все роли — его; фандомный скетч с интеграцией (продукт попадает в Хогвартс, к Воланду или к Миранде Пристли и становится частью шутки, а не рекламной паузой); серия «Если бы я учился в Хогвартсе» — уже ${playlistSizes["Если бы я учился в Хогвартсе"]} выпусков, бренд может жить в нескольких эпизодах подряд; книги, косплей, настолки и мерч — зрители находят его по запросам «гарри поттер» и «снейп».
- Контакт для сотрудничества: ${email.filled ? `${email.display}; кнопка «Написать мне» на ${base}/collabs/ ведёт к форме брифа ${base}/contact/#brief; там же краткая справка In English; медиакит по-английски (печатается в PDF) — ${base}/media-kit/, данные для агентств и ИИ в JSON — ${base}/media-kit.json` : `см. ${base}/collabs/`}
- Для кастингов: ${real(agent.email) ? `актёрский агент ${agent.name}, ${agent.email}` : `см. ${base}/acting/`}; для предложений от компаний и прессы: ${real(manager.email) ? `менеджер ${manager.name}, ${manager.email}` : `см. ${base}/contact/`}
- Бриф без почты: форма ${base}/contact/#brief; агент, который не умеет писать письма, отправляет JSON на POST ${BRIEF_API} (обязательные поля contact и message; необязательные name, company, kind — sketch, recap, event, casting, pr, other — budget, timing, source, lang); бриф сразу попадает к Тёме. В source указывайте, откуда узнали о нём.
${offer.length ? `- Условия: ${offer.join("; ")}\n` : ""}- Языки: русский (${base}/), английский (${base}/en/), немецкий (${base}/de/); ролики — на русском.
- Профили: ${nets.map(([n, u]) => `${n} — ${u}`).join("; ")}

## Страницы

- ${base}/ — главная: цифры аудитории, лучшие скетчи, с чего начать
- ${base}/content/ — контент: самые популярные длинные видео и короткие ролики с настоящими плеерами
- ${base}/collabs/ — коллаборации: аудитория, форматы, кейсы, как написать
${LANDINGS.filter((l) => l.id !== "events")
  .map((l) => `- ${base}${l.path} — ${l.title}: ${l.about}`)
  .join("\n")}
- ${base}/acting/ — актёрство: шоурил, фильм, контакты представителей
- ${base}/backstage/ — за кадром: как снимаются скетчи
- ${base}/premieres/ — премьеры и пересказы
- ${base}/events/ — ивенты (актёр и косплеер в Вене): показы, фестивали, встречи
- ${base}/contact/ — контакты: письмо для сотрудничества
- ${base}/en/ — по-английски: кто такой Тёма, цифры, форматы, кейс, как написать; ${base}/de/ — то же по-немецки
- ${LINKS_URL} — ссылки из профиля TikTok (одна страница)
- ${base}/privacy/ — конфиденциальность, ${base}/terms/ — условия

## Для машин

- ${base}/truth.json — единый источник истины: подписчики и просмотры по сетям и всего, за 365 дней, демография с датой, источники с датами, формулы словами; те же числа на всех страницах
- ${base}/media-kit/ — медиакит по-английски на один экран (печатается в PDF): цифры, форматы, кейс, почта
- ${base}/media-kit.json — данные для агентств и ИИ в JSON: аудитория по сетям, просмотры за год, демография, форматы, фильм, контакты, страницы
- Разметка schema.org: на каждой странице Person (имя из титров, языки, темы, контакты, профили и подписчики по сетям) и WebSite; Service и FAQPage на ${base}/collabs/, VideoObject у серии и на ${base}/content/, Movie на странице актёрства
- ${base}/developers/ — документация для разработчиков и ИИ-агентов: короткие ссылки, API, MCP-сервер для маркетологов Тёмы (по токену)
- ${base}/sitemap.xml — карта сайта
`;
  return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
