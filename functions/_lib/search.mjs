// Поиск по админке (/admin/search/?q=…): поле в шапке каждой страницы (⌘K), без скриптов — обычная форма. Ищет страницы
// (и по прежним названиям: «Обзор», «Фиды», «Табель» — чтобы привычное находилось), задачу по номеру, доску (слова, #номер, @роль),
// скетчи по названию, короткие ссылки по имени, заметке и адресу, роли. Данные — команды реестра board, links, team и снимок
// сборки /admin/videos.json; каждый блок получает своё сам: сбой одного не роняет страницу.
import { esc, fmtN, page } from "./html.mjs";
import { PAGES, SECTIONS, href, viewHref, roleHref, taskPage } from "./nav.mjs";
import { sketchId } from "../../shared/sketch.mjs";
import { empty, pageHead } from "./components.mjs";
import { chip, look } from "./tchip.mjs";
import { titleOf } from "./kanban.mjs";
import { noteHref, noteLabel, knownOf, KIND_NAMES, STATUS_NAMES } from "./board.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const fold = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .trim();
const LIMIT = 8;
/** Страницы админки по названию, прежнему названию или разделу. */
export function findPages(q) {
  const f = fold(q);
  if (!f) return [];
  return PAGES.map((p) => {
    const section = SECTIONS.find((s) => s.id === p.section);
    return { ...p, sectionName: section.name, was: (p.was || []).filter((w) => fold(w).includes(f)) };
  }).filter((p) => fold(p.name).includes(f) || p.was.length || fold(p.sectionName) === f);
}
/** Номер задачи из запроса: «390», «№390», «#390», «задача 390». */
export const taskNumber = (q) => {
  const m = String(q || "")
    .trim()
    .match(/^(?:задача\s*)?[№#]?\s*(\d{1,9})$/i);
  return m ? Number(m[1]) : 0;
};

const block = (title, n, inner) =>
  `<section class="card sr-block"><h2 class="first">${esc(title)}${n != null ? ` <span class="muted">${fmtN(n)}</span>` : ""}</h2>${inner}</section>`;
const list = (items) => `<ul class="sr-list">${items.join("")}</ul>`;
const failed = (what, error) => `<p class="muted">${t("search.failed", { what: esc(what), error: esc(error) })}</p>`;

export function searchBody({
  q,
  pages = [],
  no = 0,
  board = null,
  videos = null,
  links = null,
  team = null,
  docs = null,
  commands = [],
}) {
  const head = pageHead({
    title: t("search.title"),
    lead: t("search.lead"),
  });
  const form = `<form class="sr-form" role="search" method="get" action="/admin/search/"><label class="sr-only" for="sr-q">${t("search.label")}</label><input id="sr-q" type="search" name="q" value="${esc(q)}" maxlength="200" autofocus placeholder="${t("search.placeholder")}"><button type="submit">${t("search.submit")}</button></form>`;
  if (!q) return `${head}${form}${empty(t("search.askTitle"), t("search.askExamples"))}`;
  const out = [];
  if (no)
    out.push(
      block(
        t("search.task"),
        null,
        list([
          `<li><a href="${taskPage(no)}"><b>№${no}</b></a> <span class="muted">${t("search.openTask")}</span></li>`,
        ]),
      ),
    );
  if (pages.length)
    out.push(
      block(
        t("search.pages"),
        pages.length,
        list(
          pages.map(
            (p) =>
              `<li><a href="${esc(p.href)}"><b>${esc(p.name)}</b></a> <span class="muted">${esc(p.sectionName)}${p.was.length ? ` · ${t("search.was", { names: esc(p.was.join(", ")) })}` : ""}</span></li>`,
          ),
        ),
      ),
    );
  if (board) {
    if (!board.ok) out.push(block(t("search.board"), null, failed(t("search.boardWhat"), board.error)));
    else if (board.notes.length) {
      const known = knownOf(board.refs, board.notes);
      out.push(
        block(
          t("search.boardFound"),
          board.found ?? board.notes.length,
          `${list(board.notes.slice(0, LIMIT).map((n) => `<li><a href="${noteHref("/admin/dashboard", n, known)}"><b>${esc(noteLabel(n))}</b> ${esc(titleOf(n.text))}</a> <span class="muted">${esc(KIND_NAMES[n.kind] || n.kind)}${n.status ? ` · ${esc(STATUS_NAMES[n.status] || n.status)}` : ""}${n.archived ? ` · ${t("board.archived")}` : ""} · ${esc(n.author || "—")}</span></li>`))}${board.notes.length > LIMIT ? `<p><a href="${viewHref("board", { q })}">${t("search.allOnBoard")}</a></p>` : ""}`,
        ),
      );
    }
  }
  if (videos) {
    if (!videos.ok) out.push(block(t("search.sketches"), null, failed(t("search.sketches"), videos.error)));
    else if (videos.rows.length)
      out.push(
        block(
          t("search.sketches"),
          videos.rows.length,
          list(
            videos.rows
              .slice(0, LIMIT)
              .map(
                (v) =>
                  `<li><a href="${sketchId(v) ? `${href("content.video")}${encodeURIComponent(sketchId(v))}/` : href("content.video")}"><b>${esc(v.title)}</b></a> <span class="muted">${v.published ? `${esc(String(v.published).slice(0, 10).split("-").reverse().join("."))} · ` : ""}${t("search.views", { views: fmtN(v.views) })}</span></li>`,
              ),
          ),
        ),
      );
  }
  if (links) {
    if (!links.ok) out.push(block(t("search.links"), null, failed(t("search.linksWhat"), links.error)));
    else if (links.rows.length)
      out.push(
        block(
          t("search.links"),
          links.rows.length,
          list(
            links.rows
              .slice(0, LIMIT)
              .map(
                (l) =>
                  `<li><a href="${esc(href("analytics.links"))}${encodeURIComponent(l.slug).replace(/%2F/g, "/")}"><b class="mono">${esc(l.slug)}</b></a> <span class="muted">${esc(l.note || l.url || "")}</span></li>`,
              ),
          ),
        ),
      );
  }
  if (team) {
    if (!team.ok) out.push(block(t("search.roles"), null, failed(t("search.roles"), team.error)));
    else if (team.rows.length)
      out.push(
        block(
          t("search.roles"),
          team.rows.length,
          list(
            team.rows
              .slice(0, LIMIT)
              .map(
                (r) =>
                  `<li>${chip(look(r), r.name, { tag: "a", size: "md", attrs: ` href="${roleHref(r.id)}"` })} <span class="muted mono">${esc(r.id)}</span></li>`,
              ),
          ),
        ),
      );
  }
  // документы — по указателю сборки (разделы всех документов текстом), команды — по реестру: имя, название, описание
  if (docs) {
    if (!docs.ok) out.push(block(t("search.docs"), null, failed(t("search.docs"), docs.error)));
    else if (docs.rows.length)
      out.push(
        block(
          t("search.docs"),
          docs.rows.length,
          `${list(docs.rows.slice(0, LIMIT).map((d) => `<li><a href="${esc(d.href)}"><b>${esc(d.doc)}</b>${d.section && d.section !== d.doc ? ` · ${esc(d.section)}` : ""}</a> <span class="muted">${esc(d.snippet)}</span></li>`))}${docs.rows.length > LIMIT ? `<p class="muted"><a href="${href("team.docs")}?q=${encodeURIComponent(q)}">${t("search.allInDocs")}</a></p>` : ""}`,
        ),
      );
  }
  if (commands.length)
    out.push(
      block(
        t("search.commands"),
        commands.length,
        list(
          commands
            .slice(0, LIMIT)
            .map(
              (c) =>
                `<li><a href="${href("team.commands")}${encodeURIComponent(c.name)}/"><b class="mono">${esc(c.name)}</b></a> <span class="muted">${esc(c.title || "")}</span></li>`,
            ),
        ),
      ),
    );
  return `${head}${form}${out.join("") || empty(t("search.nothing", { q }), t("search.nothingHint"))}`;
}

/** Страница поиска: команды запускаются параллельно, каждая — со своим исходом. */
/** Разделы документов, где встретился запрос: [{ href, doc, section, snippet }] — по указателю сборки /admin/docs-index.json. */
export function findDocs(index, q) {
  const f = fold(q);
  if (f.length < 3) return [];
  const out = [];
  for (const d of index?.docs || [])
    for (const sec of d.sections || []) {
      const text = String(sec.text || ""),
        at = fold(text).indexOf(f),
        inTitle = fold(sec.title).includes(f);
      if (at < 0 && !inTitle) continue;
      const from = Math.max(0, at - 60),
        snippet = at < 0 ? text.slice(0, 140) : `${from ? "…" : ""}${text.slice(from, at + f.length + 90)}`;
      out.push({
        href: `${href("team.docs")}${encodeURIComponent(d.key)}/${sec.id ? `#${encodeURIComponent(sec.id)}` : ""}`,
        doc: d.title,
        section: sec.title,
        snippet: snippet.replace(/\s+/g, " ").trim(),
        title: inTitle,
      });
    }
  return out.sort((a, b) => Number(b.title) - Number(a.title));
}
/** Команды реестра, у которых запрос есть в имени, названии или описании. */
export function findCommands(list, q) {
  const f = fold(q);
  if (f.length < 3) return [];
  return (list || [])
    .filter((c) => fold(`${c.name} ${c.title || ""}`).includes(f) || fold(c.description || "").includes(f))
    .sort(
      (a, b) =>
        Number(fold(`${b.name} ${b.title || ""}`).includes(f)) - Number(fold(`${a.name} ${a.title || ""}`).includes(f)),
    );
}

export async function searchPage({ q, ctx, run, commands = [] }) {
  q = String(q || "")
    .trim()
    .slice(0, 200);
  if (!q) return page(t("search.title"), searchBody({ q }), { current: "search" });
  const f = fold(q);
  const [b, v, l, tm, d] = await Promise.all([
    run("board", ctx, { q, limit: 30, all: true, archived: "all" }),
    ctx.assets("/admin/videos.json").then(
      (j) => (j?.videos ? { ok: true, data: j } : { ok: false, error: t("search.noSnapshot") }),
      () => ({ ok: false, error: t("search.noSnapshot") }),
    ),
    run("links", ctx, { q }),
    run("team", ctx, { days: 1 }),
    ctx.assets("/admin/docs-index.json").then(
      (j) => (j?.docs ? { ok: true, data: j } : { ok: false, error: t("search.noDocsIndex") }),
      () => ({ ok: false, error: t("search.noDocsIndex") }),
    ),
  ]);
  return page(
    t("search.titleQuery", { q }),
    searchBody({
      q,
      no: taskNumber(q),
      pages: findPages(q),
      board: b.ok
        ? { ok: true, notes: b.data.notes || [], found: b.data.found, refs: b.data.refs }
        : { ok: false, error: b.error },
      videos: v.ok
        ? {
            ok: true,
            rows: v.data.videos.filter((x) =>
              fold(`${x.title} ${x.series || ""} ${(x.tags || []).join(" ")}`).includes(f),
            ),
          }
        : v,
      links: l.ok ? { ok: true, rows: l.data.links || [] } : { ok: false, error: l.error },
      docs: d.ok ? { ok: true, rows: findDocs(d.data, q) } : d,
      commands: findCommands(commands, q),
      team: tm.ok
        ? {
            ok: true,
            rows: (tm.data.roles || []).filter(
              (r) =>
                r.state !== "fired" && fold(`${r.name} ${r.id} ${r.dept_name || ""}`).includes(f.replace(/^@/, "")),
            ),
          }
        : { ok: false, error: tm.error },
    }),
    { current: "search" },
  );
}
