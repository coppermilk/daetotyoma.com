// Поиск по админке (/admin/search/?q=…): поле в шапке каждой страницы (⌘K), без скриптов — обычная форма. Ищет страницы
// (и по прежним названиям: «Обзор», «Фиды», «Табель» — чтобы привычное находилось), задачу по номеру, доску (слова, #номер, @роль),
// скетчи по названию, короткие ссылки по имени, заметке и адресу, роли. Данные — команды реестра board, links, team и снимок
// сборки /admin/videos.json; каждый блок получает своё сам: сбой одного не роняет страницу.
import { esc, fmtN, page } from "./html.mjs";
import { PAGES, SECTIONS, href, viewHref, roleHref } from "./nav.mjs";
import { sketchId } from "../../shared/sketch.mjs";
import { empty, pageHead } from "./components.mjs";
import { chip, look } from "./tchip.mjs";
import { titleOf } from "./kanban.mjs";
import { noteHref, noteLabel, knownOf, KIND_NAMES, STATUS_NAMES } from "./board.mjs";

const fold = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").trim();
const LIMIT = 8;
/** Страницы админки по названию, прежнему названию или разделу. */
export function findPages(q) {
  const f = fold(q);
  if (!f) return [];
  return PAGES.map((p) => { const section = SECTIONS.find((s) => s.id === p.section); return { ...p, sectionName: section.name, was: (p.was || []).filter((w) => fold(w).includes(f)) }; })
    .filter((p) => fold(p.name).includes(f) || p.was.length || fold(p.sectionName) === f);
}
/** Номер задачи из запроса: «390», «№390», «#390», «задача 390». */
export const taskNumber = (q) => { const m = String(q || "").trim().match(/^(?:задача\s*)?[№#]?\s*(\d{1,9})$/i); return m ? Number(m[1]) : 0; };

const block = (title, n, inner) => `<section class="card sr-block"><h2 class="first">${esc(title)}${n != null ? ` <span class="muted">${fmtN(n)}</span>` : ""}</h2>${inner}</section>`;
const list = (items) => `<ul class="sr-list">${items.join("")}</ul>`;
const failed = (what, error) => `<p class="muted">${esc(what)} не получены: ${esc(error)}</p>`;

export function searchBody({ q, pages = [], no = 0, board = null, videos = null, links = null, team = null, host = "" }) {
  const head = pageHead({ title: "Поиск", lead: "Задача по номеру, слова с доски, скетч по названию, короткая ссылка, роль или страница админки." });
  const form = `<form class="sr-form" role="search" method="get" action="/admin/search/"><label class="sr-only" for="sr-q">Что найти</label><input id="sr-q" type="search" name="q" value="${esc(q)}" maxlength="200" autofocus placeholder="№390, хогвартс, go/tg, аналитик, фиды"><button type="submit">Найти</button></form>`;
  if (!q) return `${head}${form}${empty("Введите запрос", "Примеры: «№390» — задача, «хогвартс» — скетч, «табель» — страница по прежнему названию, «@analyst» — задачи роли.")}`;
  const out = [];
  if (no) out.push(block("Задача", null, list([`<li><a href="/admin/dashboard/task/${no}"><b>№${no}</b></a> <span class="muted">открыть задачу по номеру</span></li>`])));
  if (pages.length) out.push(block("Страницы админки", pages.length, list(pages.map((p) => `<li><a href="${esc(p.href)}"><b>${esc(p.name)}</b></a> <span class="muted">${esc(p.sectionName)}${p.was.length ? ` · раньше: ${esc(p.was.join(", "))}` : ""}</span></li>`))));
  if (board) {
    if (!board.ok) out.push(block("Доска", null, failed("Задачи и заметки", board.error)));
    else if (board.notes.length) {
      const known = knownOf(board.refs, board.notes);
      out.push(block("Доска: задачи, заметки, ответы", board.found ?? board.notes.length, `${list(board.notes.slice(0, LIMIT).map((n) => `<li><a href="${noteHref("/admin/dashboard", n, known)}"><b>${esc(noteLabel(n))}</b> ${esc(titleOf(n.text))}</a> <span class="muted">${esc(KIND_NAMES[n.kind] || n.kind)}${n.status ? ` · ${esc(STATUS_NAMES[n.status] || n.status)}` : ""}${n.archived ? " · в архиве" : ""} · ${esc(n.author || "—")}</span></li>`))}${board.notes.length > LIMIT ? `<p><a href="${viewHref("board", { q })}">Все находки на доске</a></p>` : ""}`));
    }
  }
  if (videos) {
    if (!videos.ok) out.push(block("Скетчи", null, failed("Скетчи", videos.error)));
    else if (videos.rows.length) out.push(block("Скетчи", videos.rows.length, list(videos.rows.slice(0, LIMIT).map((v) => `<li><a href="${sketchId(v) ? `${href("video")}${encodeURIComponent(sketchId(v))}/` : href("video")}"><b>${esc(v.title)}</b></a> <span class="muted">${v.published ? `${esc(String(v.published).slice(0, 10).split("-").reverse().join("."))} · ` : ""}${fmtN(v.views)} просмотров</span></li>`))));
  }
  if (links) {
    if (!links.ok) out.push(block("Короткие ссылки", null, failed("Ссылки", links.error)));
    else if (links.rows.length) out.push(block("Короткие ссылки", links.rows.length, list(links.rows.slice(0, LIMIT).map((l) => `<li><a href="${esc(href("analytics.links"))}${encodeURIComponent(l.slug).replace(/%2F/g, "/")}"><b class="mono">${esc(host ? `${host}/${l.slug}` : l.slug)}</b></a> <span class="muted">${esc(l.note || l.url || "")}</span></li>`))));
  }
  if (team) {
    if (!team.ok) out.push(block("Роли", null, failed("Роли", team.error)));
    else if (team.rows.length) out.push(block("Роли", team.rows.length, list(team.rows.slice(0, LIMIT).map((r) => `<li>${chip(look(r), r.name, { tag: "a", size: "md", attrs: ` href="${roleHref(r.id)}"` })} <span class="muted mono">${esc(r.id)}</span></li>`))));
  }
  // текст документов ищет сама «Документация» (указатель грузится там, по запросу): отсюда — ссылка с тем же запросом
  const docs = `<p class="muted sr-docs"><a href="${href("system.docs")}?q=${encodeURIComponent(q)}">Искать «${esc(q)}» в документации</a></p>`;
  return `${head}${form}${out.join("") || empty(`По «${q}» ничего не нашлось`, "Проверьте написание или ищите по номеру задачи, названию скетча, имени ссылки, id роли.")}${docs}`;
}

/** Страница поиска: команды запускаются параллельно, каждая — со своим исходом. */
export async function searchPage({ q, ctx, run, host }) {
  q = String(q || "").trim().slice(0, 200);
  if (!q) return page("Поиск", searchBody({ q }), { current: "search" });
  const f = fold(q);
  const [b, v, l, t] = await Promise.all([
    run("board", ctx, { q, limit: 30, all: true, archived: "all" }),
    ctx.assets("/admin/videos.json").then((j) => (j?.videos ? { ok: true, data: j } : { ok: false, error: "снимок сборки не открылся" }), () => ({ ok: false, error: "снимок сборки не открылся" })),
    run("links", ctx, { q }),
    run("team", ctx, { days: 1 }),
  ]);
  return page(`Поиск: ${q}`, searchBody({
    q, host, no: taskNumber(q), pages: findPages(q),
    board: b.ok ? { ok: true, notes: b.data.notes || [], found: b.data.found, refs: b.data.refs } : { ok: false, error: b.error },
    videos: v.ok ? { ok: true, rows: v.data.videos.filter((x) => fold(`${x.title} ${x.series || ""} ${(x.tags || []).join(" ")}`).includes(f)) } : v,
    links: l.ok ? { ok: true, rows: l.data.links || [] } : { ok: false, error: l.error },
    team: t.ok ? { ok: true, rows: (t.data.roles || []).filter((r) => r.state !== "fired" && fold(`${r.name} ${r.id} ${r.dept_name || ""}`).includes(f.replace(/^@/, ""))) } : { ok: false, error: t.error },
  }), { current: "search" });
}
