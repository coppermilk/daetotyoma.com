// Общие кусочки админки daetotyoma.com/admin (Cloudflare Pages Functions, см. functions/admin/[[path]].js):
// оболочка страницы с разделами, экранирование, форматы дат и чисел, вызовы воркеров под паролем админки.

import { SOCIAL_URL, GO_URL } from "../../shared/site.mjs";
import { readSession, googleReady } from "./session.mjs";
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const fmtN = (n) => (n == null || n === "" || Number.isNaN(+n) ? "—" : new Intl.NumberFormat("ru-RU").format(Math.round(+n)));
export const fmtPct = (x) => (x == null || Number.isNaN(+x) ? "—" : `${(+x).toFixed(1).replace(".", ",")}%`);
export const fmtDur = (s) => {
  if (s == null || Number.isNaN(+s)) return "—";
  const t = Math.round(+s);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), r = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
export const TZ = "Europe/Vienna";
export const when = (iso, opts = { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) =>
  iso ? new Intl.DateTimeFormat("ru-RU", { ...opts, timeZone: TZ }).format(new Date(iso)) : "—";
export const plural = (k, one, few, many) => {
  const m10 = k % 10, m100 = k % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
export const countryName = (code) => {
  if (!code) return "неизвестно";
  try { return new Intl.DisplayNames(["ru"], { type: "region" }).of(code) || code; } catch { return code; }
};

// Разделы админки в два уровня: раздел → подразделы. Шапка (header) и стили (CSS) одни на всё: функции рисуют их при запросе,
// страницы сборки (src/pages/admin/**/*.astro, src/pages/developers.astro) импортируют их отсюда — меню и вид везде одинаковые.
export const SECTIONS = [
  // «Автопостинг» — первая вкладка и открывается по умолчанию (слова Тёмы 29.11.2026, №273), «Команда» — за ней
  { href: "/admin/autopost/", name: "Автопостинг" },
  { href: "/admin/dashboard/", name: "Команда" },
  { href: "/admin/overview/", name: "Обзор" },
  { href: "/admin/feeds/", name: "Фиды", sub: [["/admin/feeds/", "Все фиды"], ["/admin/feeds/posts/", "Посты"], ["/admin/feeds/log/", "Журнал"], ["/admin/feeds/connections/", "Подключения"]] },
  { href: "/admin/analytics/", name: "Аналитика", sub: [["/admin/analytics/", "Рост"], ["/admin/analytics/audience/", "Аудитория"], ["/admin/analytics/videos/", "Ролики"], ["/admin/analytics/site/", "Сайт"], ["/admin/analytics/links/", "Ссылки"]] },
  { href: "/admin/versions/", name: "Версии", sub: [["/admin/versions/", "Проекты"], ["/admin/pages/", "Страницы сайта"]] },
  // «Все документы» — каждый markdown репозитория под паролем, «Для машин» — открытая /developers/ (решение 24.11.2026: все документы зеркалом на сайте)
  { href: "/admin/docs/", name: "Документация", sub: [["/admin/docs/", "Все документы"], ["/developers/", "Для машин"]] },
];
const norm = (p) => (String(p || "").replace(/\/+$/, "") || "/") + "/";
/** Раздел и подраздел по адресу: раздел — по префиксу своего адреса или подраздела (/developers/ — подраздел «Документации»; что не узнали —
 *  первый, главный раздел), подраздел — самый длинный подходящий префикс. */
export function sectionOf(current) {
  const cur = norm(current);
  const section = SECTIONS.find((s) => [s.href, ...(s.sub || []).map(([h]) => h)].some((h) => cur.startsWith(h))) || SECTIONS[0];
  const sub = (section.sub || []).filter(([href]) => cur.startsWith(href)).sort((a, b) => b[0].length - a[0].length)[0] || null;
  return { section, sub };
}
/** Стрелка «наружу» инлайновым SVG, а не символом ↗ (телефоны рисуют символ эмодзи-картинкой; решение Тёмы «без эмодзи»). */
export const ARROW = '<svg class="arrow" width="0.78em" height="0.78em" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 12.5 12.5 3.5M5.5 3.5h7v7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
/** Шапка админки: логотип-ссылка, разделы (текущий подчёркнут), ссылка на сайт, второй строкой — подразделы текущего раздела.
 *  На телефоне «на сайт» остаётся в строке логотипа, обе строки меню переносятся ниже с высотой под палец (44px). */
export function header(current = "/admin/") {
  const { section, sub } = sectionOf(current);
  const nav = SECTIONS.map((s) => `<a href="${s.href}"${s === section ? ' class="cur" aria-current="page"' : ""}>${s.name}</a>`).join("");
  const subNav = section.sub ? `<nav class="sub" aria-label="Подразделы">${section.sub.map(([href, name]) => `<a href="${href}"${sub && href === sub[0] ? ' class="cur" aria-current="page"' : ""}>${name}</a>`).join("")}</nav>` : "";
  return `<header class="top"><a class="brand" href="${SECTIONS[0].href}">да это Тёма · админка<i>_</i></a><nav aria-label="Разделы админки">${nav}</nav><a class="site" href="/">на сайт ${ARROW}</a><form class="out" method="post" action="/admin/auth/logout"><button class="light" type="submit">выйти</button></form>${subNav}</header>`;
}

/** Шапка публичной доски агентов (daetotyoma.com/dashboard): без админского меню, с форматами и ссылкой на сайт. */

export const CSS = `
:root{color-scheme:dark;--bg:#0b0d12;--panel:#12151b;--panel2:#1a1f27;--text:#e6e8ec;--mute:#8b949e;--line:#262c36;--line2:#3a4250;--accent:#d97236;--accent2:#e8823f;--ok:#3fb950;--bad:#ff6b6b;--warn:#e3b341;--info:#58a6ff;--col:#0f1217;--field:#0d1117;--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;--cream:var(--bg);--white:var(--panel);--slot:var(--line);--ink:var(--text);--muted:var(--mute);--body:var(--text);--good:var(--ok);--red:var(--accent)}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--body);font:14px/1.5 var(--mono)}
header.top{display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:12px 24px;border-bottom:1px solid var(--line);background:var(--bg)}
header.top .brand{font-weight:700;font-size:17px;color:var(--text);text-decoration:none;margin-right:10px}header.top .brand i{font-style:normal;color:var(--accent)}header.top nav{display:flex;flex-wrap:wrap;gap:4px 14px}header.top .site{margin-left:auto}header.top form.out{margin:0}
header.top nav a{color:var(--mute);text-decoration:none;font-weight:600;padding:4px 0;border-bottom:2px solid transparent}header.top nav a.cur{color:var(--accent);border-color:var(--accent)}header.top nav a:hover{color:var(--text)}
header.top nav.sub{flex-basis:100%;order:3;gap:4px 14px;margin-top:2px;padding-top:6px;border-top:1px solid var(--line)}header.top nav.sub a{font-weight:500;font-size:13px;color:var(--mute)}header.top nav.sub a.cur{color:var(--accent)}
main{max-width:1180px;margin:0 auto;padding:22px 24px 60px}main.wide{max-width:1500px}h1{font-size:22px;margin:0 0 6px;color:var(--text)}h2{font-size:16px;margin:26px 0 10px;color:var(--text)}h2.first,.card h2:first-child{margin-top:0}
a{color:var(--accent)}a:hover{color:var(--accent2)}.muted{color:var(--mute);font-size:12px}.card{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:16px 18px;margin:14px 0}
table{width:100%;border-collapse:collapse;font-size:13px}table.md{font-size:12px;margin:6px 0}table.md th{white-space:nowrap}th,td{padding:7px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute)}.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
form.row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr auto;align-items:end}form.row label{display:grid;gap:4px;font-size:12px;color:var(--mute)}
input,select,textarea{font:inherit;padding:8px 10px;border:1px solid var(--line2);border-radius:6px;background:var(--field);color:var(--text);min-width:0;width:100%}input:focus,select:focus,textarea:focus{outline:1px solid var(--accent);border-color:var(--accent)}textarea{resize:vertical}
button{font:inherit;font-weight:700;font-size:13px;padding:8px 14px;border:1px solid var(--accent);border-radius:6px;background:var(--accent);color:#14100c;cursor:pointer}button:hover{background:var(--accent2);border-color:var(--accent2)}button:disabled{opacity:.5;cursor:default}
button.light{background:transparent;border:0;color:var(--mute);padding:2px 4px;font-weight:600;font-size:12px;text-decoration:underline}button.light:hover{color:var(--text);background:transparent}
code{background:var(--panel2);padding:1px 6px;font-size:12px;border-radius:4px}pre{white-space:pre-wrap;word-break:break-all;background:var(--panel2);border:1px solid var(--line);border-radius:6px;padding:10px 12px;font-size:12px;margin:8px 0}
.short{font-weight:700;color:var(--text);white-space:nowrap}.msg{border:1px solid var(--accent);border-radius:6px;padding:10px 14px;font-weight:600;margin:12px 0;color:var(--text);background:var(--panel)}
.grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(250px,1fr))}.kpi b{display:block;font-size:26px;color:var(--text);line-height:1.1}.kpi>span{display:block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--mute)}
.kpi small{color:var(--mute)}.up{color:var(--ok)}.down{color:var(--bad)}.warn{color:var(--warn)}
.chart{width:100%;height:auto;display:block}.chart.line path{fill:none;stroke:var(--accent);stroke-width:2}.chart.line circle{fill:var(--accent)}.bar{fill:var(--accent)}.tick{font-size:11px;fill:var(--mute)}.val{font-size:11px;fill:var(--text);font-weight:700}.axis{stroke:var(--line2)}
.bars{width:100%;height:140px;display:block}.spark{width:100%;height:90px;display:block}.spark path{fill:none;stroke:var(--accent);stroke-width:2}.spark .ref{stroke:var(--line2)}
.share td:first-child{min-width:150px}.share .fill{width:32%}.share .fill span{display:block;height:8px;border-radius:4px;background:var(--accent);margin-top:7px}
.thumb img{width:96px;height:54px;object-fit:cover;display:block;border-radius:4px}.tag{font-size:11px;border:1px solid var(--line2);border-radius:4px;padding:0 5px}.scroll{overflow-x:auto}
.ret{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.ret p{margin:0 0 6px;font-size:13px}.err{font-size:13px;color:var(--mute)}
.nets{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}.net h3{margin:0 0 4px;font-size:16px;color:var(--text)}.net .actions{display:flex;gap:12px;align-items:center;margin-top:10px;flex-wrap:wrap}
ol.top{padding-left:1.4em;margin:0}ol.top li{margin:4px 0}
.periods{display:flex;gap:8px 10px;flex-wrap:wrap;align-items:center;margin:10px 0 4px}.periods a,.pager a,.filters a{font-weight:600;text-decoration:none;padding:4px 10px;border:1px solid var(--line);border-radius:6px;background:var(--panel);color:var(--text);font-size:13px}.periods a:hover,.pager a:hover,.filters a:hover{border-color:#566074;color:var(--text)}.periods a.cur,.filters a.cur{border-color:var(--accent);background:rgba(217,114,54,.14)}
.cols{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}.cols .card{margin:0}
.heat{table-layout:fixed;font-size:11px}.heat th{padding:2px;font-size:10px;letter-spacing:0;text-transform:none;text-align:center}.heat th:first-child{width:2.2em;text-align:left}.heat td{height:16px;padding:0;border:1px solid var(--bg);background:transparent}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
table.clicks{font-size:12px}table.clicks td{line-height:1.4}
h1,.wrap,.share th:first-child,.share td:first-child{overflow-wrap:anywhere}main p,main li,main small,main summary{overflow-wrap:break-word}@media(max-width:520px){.share td:first-child{min-width:90px}.share .fill{width:18%}}.bar.none{fill:var(--line)}summary{cursor:pointer;font-weight:600;color:var(--text)}
.arrow{display:inline-block;vertical-align:-0.02em}
.scroll{position:relative}form.act{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.chart-m{display:none}.m-only{display:none}
.pager{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:center;margin:12px 0 0;font-size:13px;color:var(--mute)}.pager b{color:var(--text)}
.note{padding:12px 16px}.note.reply{margin-left:22px}.note{scroll-margin-top:12px}.note:target{outline:2px solid var(--accent);outline-offset:2px;background:var(--panel2)}.note-head{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;font-size:12px}.note-text{margin:8px 0 0;overflow-wrap:anywhere}
.vote{display:inline}.vote button,.note .act button{min-height:0;padding:0 4px;font-size:14px;text-decoration:none}.score{min-width:2.2em;text-align:center;color:var(--ok)}.score.neg{color:var(--bad)}.chip{font-size:11px;border:1px solid var(--line2);border-radius:4px;padding:0 6px}a.chip{color:inherit;text-decoration:none}a.chip:hover{border-color:var(--accent);color:var(--accent)}.note.st-open{border-left:3px solid var(--line2)}.note.st-doing{border-left:3px solid var(--warn)}.note.st-done{border-left:3px solid var(--info)}.note.st-approved{border-left:3px solid var(--ok)}.note.st-rejected{border-left:3px solid var(--bad)}.stt-doing{color:var(--warn)}.stt-done{color:var(--info)}.stt-approved{color:var(--ok)}.stt-rejected{color:var(--bad)}.note.archived{border-left:3px solid var(--line);background:var(--col)}.note.archived .note-text{color:var(--mute)}.arch{font-style:italic}.arch-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}.arch-form select,.arch-form input{min-height:0;padding:4px 6px;font-size:13px;width:auto}.arch-form input{flex:1 1 160px;min-width:0}
.filters{display:flex;flex-wrap:wrap;gap:6px 8px;margin:10px 0;font-size:13px;align-items:center}
.thread{max-width:940px}.note-head{flex-wrap:nowrap;align-items:flex-start;gap:10px}.note-meta{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px;overflow-wrap:anywhere}.note-facts{line-height:1.7}.chip.type-epic{color:var(--accent);border-color:var(--accent)}.chip.type-defect{color:var(--bad);border-color:currentColor}.tree-list{list-style:none;margin:0;padding:0}.tree-list li{padding:6px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}.tree-list li:first-child{border-top:0}.tree-list li.archived{opacity:.6;border-left:0;background:none}
.note-text a:not(.tc),.note-title a{padding:5px 1px}.note-text{line-height:1.65;margin:10px 0 0}.note-text+.note-text,.note-text+.plan{margin-top:.9em}.note-text .fld{color:var(--text);letter-spacing:.02em}.note-title{margin:8px 0 0;font-weight:700;color:var(--text);overflow-wrap:anywhere}
.note>div.act{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.note>div.act button{border:1px solid var(--line2);border-radius:6px;padding:6px 12px;min-height:34px;font-size:12px;color:var(--text)}.note>div.act button:hover{border-color:var(--accent);color:var(--accent)}
.note-more,.note-edit{margin-top:8px}.note-more>summary,.note-edit>summary,.outline>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--mute)}.note-edit{border-top:1px dashed var(--line);padding-top:8px;margin-top:12px}.note-edit>form{margin-top:10px}
.note-foot{display:flex;justify-content:flex-end;align-items:center;gap:4px;margin-top:6px;opacity:.6}.note-foot:hover{opacity:1}
.outline{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:10px 14px;margin:0 0 14px}.outline>summary{color:var(--text)}.outline ol{margin:8px 0;padding-left:24px;font-size:12px}.outline li{margin:4px 0;overflow-wrap:anywhere}.outline li>a{text-decoration:none;color:var(--text)}.outline li>a:hover{color:var(--accent)}
/* тред с объёмом: корень приподнят, ответы — на «рельсе» с точками и перемычками, разделители дней, акцент по виду ответа, композер; чип роли и подсказка «@» */
.thread .card.note{border-radius:10px;padding:16px 20px;box-shadow:inset 0 1px 0 rgba(255,255,255,.04),0 8px 22px -12px rgba(0,0,0,.7);transition:box-shadow .15s}.thread .card.note:hover{box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 12px 30px -12px rgba(0,0,0,.85)}
.thread>.note{background:linear-gradient(180deg,var(--panel2),var(--panel) 70%);border-color:var(--line2);padding:20px 24px;box-shadow:inset 0 1px 0 rgba(255,255,255,.06),0 18px 40px -16px rgba(0,0,0,.9)}
.replies{position:relative;margin:8px 0 22px;padding-left:34px}.replies::before{content:"";position:absolute;left:13px;top:0;bottom:12px;width:2px;border-radius:2px;background:linear-gradient(var(--line2),var(--line))}
.replies>.note{--k:var(--line2);position:relative;margin:0 0 14px}.replies>.note.reply{margin-left:0}.replies>.note[data-kind=report]{--k:var(--ok)}.replies>.note[data-kind=question]{--k:var(--warn)}.replies>.note[data-kind=idea]{--k:var(--info)}.replies>.note[data-kind=task]{--k:var(--info)}.replies>.note.by-human{--k:var(--accent);background:linear-gradient(90deg,rgba(217,114,54,.10),var(--panel) 55%)}.replies>.note:not([data-kind=task]){border-left:3px solid var(--k)}
.replies>.note::before{content:"";position:absolute;left:-27px;top:20px;width:12px;height:12px;border-radius:50%;background:var(--k);border:3px solid var(--bg);box-sizing:border-box}.replies>.note::after{content:"";position:absolute;left:-15px;top:25px;width:15px;height:2px;background:var(--line2)}
.day-sep{margin:18px 0 12px -34px}.day-sep span{display:inline-block;position:relative;z-index:1;background:var(--bg);border:1px solid var(--line2);border-radius:999px;padding:2px 12px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute)}.replies>.day-sep:first-child{margin-top:0}
#reply.write{border-radius:10px;padding:18px 22px;margin-top:8px;background:linear-gradient(180deg,var(--panel2),var(--panel));border-color:var(--line2);box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 18px 40px -18px rgba(0,0,0,.9)}.composer-head{display:flex;align-items:center;gap:10px;margin-bottom:4px}.composer-head h2{margin:0}#reply.write textarea{width:100%;box-sizing:border-box;min-height:120px;line-height:1.6}

.mention-pop{position:fixed;z-index:100;margin:0;padding:4px;list-style:none;max-height:264px;overflow:auto;background:var(--panel2);border:1px solid var(--line2);border-radius:10px;box-shadow:0 16px 40px rgba(0,0,0,.65)}.mn-item{display:flex;align-items:center;gap:8px;min-height:40px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:13px}.mn-item.on,.mn-item:hover{background:rgba(217,114,54,.2)}.mn-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--text)}.mn-id{color:var(--mute);font-size:11px}.mn-kind{color:var(--mute);font-size:10px;border:1px solid var(--line2);border-radius:4px;padding:0 5px}
.write label{display:grid;gap:4px;font-size:12px;color:var(--mute);margin:8px 0}.write .row{display:grid;gap:10px;grid-template-columns:2fr 1fr 1.4fr}.note .act form{display:inline}.help pre{font-size:12px;word-break:break-word}
.chip.human{background:rgba(63,185,80,.12);color:var(--ok);border-color:rgba(63,185,80,.5)}.chip.agent{background:var(--panel2);color:var(--mute)}
.tasks{list-style:none;margin:0 0 10px;padding:0}.tasks .task b,.tasks .task .muted,.note-text,.role .note-text{overflow-wrap:anywhere}.tasks .task{padding:8px 0;border-bottom:1px solid var(--line)}.tasks .task:last-child{border-bottom:0}.tasks .task.stale b{color:var(--bad)}
.plan-form{flex-wrap:wrap;gap:8px}.plan-form label{display:flex;flex-direction:column;font-size:12px;color:var(--mute)}.plan-form input,.plan-form select{min-width:0}
.task-fields{margin:8px 0}.task-fields summary{cursor:pointer;color:var(--mute)}
@media(max-width:760px){form.row{grid-template-columns:1fr}.write .row{grid-template-columns:1fr}.plan-form label{flex-basis:100%}}
/* единая аватарка и чип команды (логика и правила — tchip.mjs): квадрат с радиусом 28%, цвет отдела тонирует плитку, зелёный круг — «на связи» */
.av{--c:#8b949e;position:relative;display:inline-grid;place-items:center;flex:none;box-sizing:border-box;width:24px;height:24px;border-radius:7px;border:1px solid color-mix(in srgb,var(--c) 70%,transparent);background:color-mix(in srgb,var(--c) 16%,#0a0c12);color:var(--c);font:800 11px/1 var(--mono);letter-spacing:-.02em;user-select:none;box-shadow:0 0 10px color-mix(in srgb,var(--c) 40%,transparent),inset 0 0 6px color-mix(in srgb,var(--c) 22%,transparent)}
.av.xs{width:16px;height:16px;border-radius:4.5px;font-size:9px;letter-spacing:0;box-shadow:none}.av.lg{width:32px;height:32px;border-radius:9px;font-size:13px}
.av.top{border-color:#6b7280;background:linear-gradient(135deg,#2a2c33,#0b0c10)}
.av.planned{opacity:.55;border-style:dashed}.av.paused{opacity:.55}.av.fired{opacity:.5;box-shadow:none;filter:grayscale(1)}.av.ghost{border-color:#ff4d6d;box-shadow:0 0 9px rgba(255,77,109,.35)}.av.xs.ghost{box-shadow:none}
.av.on::after{content:"";position:absolute;right:-3px;bottom:-3px;width:9px;height:9px;border-radius:50%;background:#39ff88;box-shadow:0 0 0 2px var(--ring,var(--panel)),0 0 8px #39ff88}.av.xs.on::after{width:7px;height:7px;box-shadow:0 0 0 2px var(--ring,var(--panel))}.av.lg.on::after{width:10px;height:10px}
.tc{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-width:0;padding:2px 9px 2px 2px;border:1px solid var(--line2);border-radius:8px;background:var(--panel2);color:var(--text);font-family:inherit;font-size:12px;font-weight:600;line-height:1.4;text-decoration:none;vertical-align:baseline}.tc.md{padding-right:10px;font-size:13px}.tc-n{min-width:0;overflow-wrap:anywhere}
a.tc:hover,summary.tc:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}.tc.bad{padding-left:9px;border-style:dashed;border-color:color-mix(in srgb,var(--bad) 55%,transparent);color:var(--bad)}
@media(max-width:600px){
header.top{gap:2px 8px;padding:6px 16px}header.top .brand{margin-right:0;padding:8px 0}header.top .site{order:1;padding:8px 0}header.top form.out{order:1}
header.top nav{order:2;flex-basis:100%;gap:0 2px;margin:0 -8px}header.top nav a{display:inline-flex;align-items:center;min-height:44px;padding:8px}header.top nav.sub{order:3;margin-top:0;padding-top:0;border-top:0}
main{padding:18px 16px 48px}h1{font-size:20px}.card{padding:14px}
.grid:has(>.kpi){grid-template-columns:1fr 1fr;gap:10px}.kpi b{font-size:22px}.kpi>span{font-size:10px;letter-spacing:.04em}.kpi small{display:block;font-size:12px;line-height:1.35;margin-top:2px}
input,select,textarea{font-size:16px}button{padding:12px 16px}button.light{padding:8px 0;min-height:36px}.periods a{padding:9px 12px}.vote button,.note .act button{min-height:0;padding:4px 6px}.note.reply{margin-left:10px}.note-head{gap:8px}.thread .card.note{padding:14px 14px}.thread>.note{padding:16px 16px}.replies{padding-left:22px}.replies::before{left:7px}.replies>.note::before{left:-20px;top:17px;width:11px;height:11px}.replies>.note::after{left:-10px;top:21px;width:10px}.day-sep{margin-left:-22px}#reply.write{padding:16px 14px}
form.act button,form.row button{width:100%}form.act span{flex-basis:100%}
th,td{padding:7px 6px}th.num{white-space:normal}.m-hide{display:none}.m-only{display:block}.scroll.wide td.wrap{min-width:200px}
.chart-d{display:none}.chart-m{display:block}
.scroll.wide::before{content:"таблица листается вбок →";display:block;font-size:12px;color:var(--mute);margin:0 0 6px}
.nets .actions a{padding:10px 0}.thumb img{width:64px;height:36px}
}`;

const HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; base-uri 'none'" };
/** CSP для статических страниц админки из сборки (их отдаёт роутер через ASSETS): скрипт фильтров внешним файлом, картинки
 *  с любых https (обложки роликов живут на CDN сетей), стили инлайном из shell(). */
export const STATIC_ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src https: data:; font-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** Целый документ (строка): заголовок, тело main, текущий раздел, сообщение (?msg=…); chrome — admin (меню админки) или board
 *  (публичная доска агентов: своя шапка без разделов админки); head — дополнительные теги в <head> (например, ссылка на Atom). */
export function shell({ title, body, current = "/admin/", msg = "", chrome = "admin", head = "", wide = false }) {
  const suffix = "админка daetotyoma.com";
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} — ${suffix}</title>${head}<style>${CSS}</style></head>
<body>${header(current)}<main${wide ? ' class="wide"' : ""}>${msg ? `<p class="msg">${esc(msg)}</p>` : ""}${body}</main></body></html>`;
}
/** Страница админки как ответ функции. */
export function page(title, body, opts = {}) {
  return new Response(shell({ title, body, ...opts }), { status: opts.status || 200, headers: HEADERS });
}
/**
 * Форма со своей страницы? Fetch Metadata (Sec-Fetch-Site) — главный признак: same-origin или none (адрес набран руками).
 * Origin — лишь запасной признак для браузеров без Sec-Fetch-*: при Referrer-Policy: no-referrer браузеры по спецификации Fetch
 * шлют Origin: null даже на свою же форму (23.11.2026 так «Обновить» отвечало голым словом «origin»), поэтому у страниц админки
 * политика same-origin. Возвращает null, если форму можно принять, иначе причину словами.
 */
export function foreignForm(request, url) {
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none" ? null : `форма пришла с другого сайта (Sec-Fetch-Site: ${site})`;
  const origin = request.headers.get("origin");
  if (!origin || origin === url.origin) return null;
  return `форма пришла с другого адреса (Origin: ${origin}, ожидался ${url.origin})`;
}
export const redirect = (to) => new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
export const back = (section, msg) => redirect(`${section}?msg=${encodeURIComponent(msg)}`);
export const text = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers } });

// ---------- пароль ----------

export const safeEqual = (a, b) => {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
};
/** Вход в админку: пароль (Basic) или cookie сессии Google (functions/_lib/google-login.mjs) — один вход для /admin, /admin/api и /oauth. */
export async function authorized(env, request) {
  return passwordOk(env, request) || !!(await readSession(env, request));
}
function passwordOk(env, request) {
  if (!env.DASHBOARD_PASSWORD) return false;
  const m = (request.headers.get("authorization") || "").match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return false;
  try {
    const raw = Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0));
    const given = new TextDecoder().decode(raw.slice(raw.indexOf(58) + 1)); // всё после первого «:» — пароль, имя любое
    return safeEqual(given, env.DASHBOARD_PASSWORD);
  } catch { return false; }
}
// Перебор пароля: после FAIL_LIMIT неверных попыток с одного IP — 429 на LOCK_SECONDS. Счётчик — в KV, если к проекту Pages
// привязано пространство ADMIN_KV (глобально), иначе в кэше Cloudflare этого дата-центра (без настройки, но счётчик свой у
// каждого дата-центра). Считаются только запросы с заголовком Authorization: первый ответ 401 браузеру попыткой не является.
const FAIL_LIMIT = 10, LOCK_SECONDS = 3600;
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
const cacheKey = (ip) => new Request(`https://admin-throttle.invalid/${encodeURIComponent(ip)}`);
async function readFails(env, ip) {
  if (env.ADMIN_KV) return (await env.ADMIN_KV.get(`auth:${ip}`, "json")) || { n: 0, until: 0 };
  const hit = await caches.default.match(cacheKey(ip)).catch(() => null);
  return hit ? await hit.json().catch(() => ({ n: 0, until: 0 })) : { n: 0, until: 0 };
}
async function writeFails(env, ip, rec) {
  if (env.ADMIN_KV) return env.ADMIN_KV.put(`auth:${ip}`, JSON.stringify(rec), { expirationTtl: LOCK_SECONDS });
  await caches.default.put(cacheKey(ip), new Response(JSON.stringify(rec), { headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${LOCK_SECONDS}` } })).catch(() => {});
}
/** Общий ограничитель перебора для любой схемы входа (пароль админки, токены MCP в functions/mcp.js): check() → есть ли доступ,
 *  deny() → ответ при отказе. null — можно работать; иначе готовый ответ (отказ или 429). Счётчик неверных попыток один на IP. */
export async function throttle(env, request, check, deny, attempted = () => !!request.headers.get("authorization")) {
  const ip = clientIp(request);
  const rec = await readFails(env, ip);
  if (rec.until > Date.now()) return text("Слишком много неверных попыток, попробуйте через час", 429, { "Retry-After": String(LOCK_SECONDS) });
  if (await check()) return null;
  if (attempted()) {
    rec.n += 1;
    if (rec.n >= FAIL_LIMIT) { rec.until = Date.now() + LOCK_SECONDS * 1000; rec.n = 0; }
    await writeFails(env, ip, rec);
  }
  return deny();
}
/** Пароль админки: null — можно работать; иначе готовый ответ (401 или 429). */
export const gate = (env, request) => throttle(env, request, () => authorized(env, request), () => denied(env));

const BASIC = { "WWW-Authenticate": 'Basic realm="daetotyoma", charset="UTF-8"' };
// Браузер сначала спрашивает пароль; «Отмена» показывает тело ответа — там кнопка входа через Google, если он настроен.
const LOGIN_CSS = "main.login{max-width:520px;padding:32px 16px}.login .google{display:inline-flex;align-items:center;gap:8px;min-height:48px;padding:0 22px;border-radius:6px;background:var(--accent);color:#14100c;font-weight:700;text-decoration:none}";
const loginPage = () => new Response(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Вход — админка daetotyoma.com</title><style>${CSS}${LOGIN_CSS}</style></head>
<body><header class="top"><span class="brand">да это Тёма · админка<i>_</i></span></header><main class="login"><h1>Вход в админку</h1><p><a class="google" href="/admin/auth/google">Войти через Google ${ARROW}</a></p><p class="muted">Или обновите страницу и введите пароль админки (имя пользователя любое).</p></main></body></html>`, { status: 401, headers: { ...HEADERS, ...BASIC } });
export const denied = (env) => env.DASHBOARD_PASSWORD || googleReady(env)
  ? (googleReady(env) ? loginPage() : text("Нужен пароль админки (имя пользователя любое)", 401, BASIC))
  : text("Пароль админки не задан. Cloudflare → Workers & Pages → проект сайта → Settings → Variables and Secrets → Production: переменная DASHBOARD_PASSWORD (тот же пароль, что у воркеров). Pages применяет переменные только к новому деплою: после добавления нажмите Deployments → последний деплой → Retry deployment (или дождитесь следующей сборки).", 503);

// ---------- воркеры ----------

// Адреса воркеров — из shared/site.mjs (data/links.json). SOCIAL_URL и GO_URL в .dev.vars — только чтобы локальная админка ходила в локальные воркеры
export const socialUrl = (env) => (env?.SOCIAL_URL || SOCIAL_URL).replace(/\/$/, "");
export const goUrl = (env) => (env?.GO_URL || GO_URL).replace(/\/$/, "");
const b64 = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
export const basicAuth = (env) => `Basic ${b64(`admin:${env.DASHBOARD_PASSWORD}`)}`;

/** Тело ответа замка перебора у воркера go (tooMany() в workers/go/src/index.mjs). */
export const LOCK_ERROR = "too many attempts";
const D1_ERROR_RE = /\bD1\b|D1_|SQLITE_|exceeded|limit/i;
/** Ответ — лимит платформы, а не замок: 429 без тела замка или ошибка базы D1 в тексте ответа. */
export const platformLimit = (r) => (r.status === 429 && r.data?.error !== LOCK_ERROR) || (r.status >= 500 && D1_ERROR_RE.test(String(r.data?.error || "")));
/** Почему воркер не ответил как надо — человеческим языком, для сообщений админки. r — результат call(). */
export function workerProblem(r, worker) {
  const why = problemText(r, worker);
  return r?.raw ? why.replace(/\.?$/, (m) => `${rawHint(r)}${m}`) : why;
}
function problemText(r, worker) {
  if (r.status === 401) return `${worker} не принял пароль сайта: секрет DASHBOARD_PASSWORD у этого воркера не задан или отличается от пароля проекта Pages. Cloudflare → Workers & Pages → воркер → Settings → Variables and Secrets → DASHBOARD_PASSWORD (Secret) — то же значение, что у сайта; затем Deploy.`;
  // Замок перебора — только 429 с телом tooMany() воркера go ({ error: "too many attempts" }). Остальное 429 и ошибки базы — лимиты
  // Cloudflare (запросы воркера за сутки, чтение D1): пароль тут ни при чём, и советовать его менять — уводить не туда (#262, #266).
  if (r.status === 429 && r.data?.error === LOCK_ERROR) return `${worker} временно не пускает этот адрес после неверных попыток входа (обычно это и есть несовпавший пароль DASHBOARD_PASSWORD). Исправьте секрет и подождите час.`;
  // Код 1015 в теле — правило WAF Rate limiting: отпускает через retry-after секунд, а не в 00:00 UTC, и D1 тут ни при чём (#315).
  if (r.raw?.code === "1015") return `${worker}: ответило правило Rate limiting Cloudflare (код 1015), это не пароль — повтор через ${r.raw.retryAfter ? `${r.raw.retryAfter} с` : "несколько секунд"}; пароль и секреты не трогать.`;
  if (platformLimit(r)) return `${worker}: упёрлись в лимит Cloudflare (запросы или чтение D1), это не пароль — ответ ${r.status}${r.data?.error ? `: ${String(r.data.error).slice(0, 200)}` : ""}. Лимит сбрасывается в 00:00 UTC; пароль и секреты не трогать.`;
  if (r.status >= 500 && !r.data) return `${worker} упал с ошибкой ${r.status}: обычно это сбой базы D1, в том числе исчерпанный лимит чтения, — это не пароль. Журнал — Cloudflare → Workers & Pages → воркер → Logs.`;
  if (r.status === 503) return `${worker}: ${r.data?.error || "не настроен"}`;
  if (r.status === 404) return `${worker} отвечает, но такого пути у него нет: развёрнут старый код, нужен деплой из ветки main.`;
  return `${worker} не ответил (${r.status || r.error || "нет связи"})${r.status ? "" : ": воркер не развёрнут или к нему не подключён домен, см. README рядом с его кодом"}.`;
}
export const GO_NAME = "Сокращатель go.daetotyoma.com (воркер daetotyoma-go)";
export const SOCIAL_NAME = "Воркер фидов social.daetotyoma.com (daetotyoma-social)";

/** Кто ответил не-JSON (#285): воркер go/social всегда отвечает JSON, значит, не JSON — это Cloudflare (WAF, лимит, платформа) или прокси.
 *  Только безопасные приметы, проверенные по форме: тип тела, cf-mitigated, retry-after, номер ошибки Cloudflare из тела («error code: 1015»).
 *  Сырой HTML, адреса, IP и cf-ray сюда не попадают. */
export function rawInfo(res, body = "") {
  const h = (k) => String(res.headers?.get?.(k) || "").trim();
  const type = (h("content-type").match(/^[\w.+-]+\/[\w.+-]+/) || [""])[0].toLowerCase();
  const mitigated = /^[a-z_-]{1,30}$/i.test(h("cf-mitigated")) ? h("cf-mitigated").toLowerCase() : "";
  const retryAfter = /^\d{1,6}$/.test(h("retry-after")) ? h("retry-after") : "";
  const code = (String(body).match(/error code:?\s*(\d{3,5})\b/i) || [])[1] || "";
  return { type, mitigated, retryAfter, code, empty: !String(body).trim() };
}
/** Хвост к тексту ошибки одной скобкой: «(не JSON, text/html, cf-mitigated: challenge, код 1015)»; у JSON-ответа — пусто. */
export function rawHint(r) {
  const x = r?.raw;
  if (!x || !r.status) return "";
  const parts = ["не JSON", x.type || null, x.empty ? "тело пустое" : null, x.mitigated ? `cf-mitigated: ${x.mitigated}` : null, x.retryAfter ? `retry-after: ${x.retryAfter} с` : null, x.code ? `код ${x.code}` : null];
  return ` (${parts.filter(Boolean).join(", ")})`;
}

/** Запрос к воркеру под паролем админки; { ok, status, data } — data разобранный JSON или null. */
export async function call(env, url, init = {}) {
  const { timeoutMs = 25_000, ...rest } = init; // долгие команды (синхронизация сети) просят больше
  try {
    const res = await fetch(url, { ...rest, headers: { Authorization: basicAuth(env), ...(rest.headers || {}) }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text().catch(() => "");
    let data = null;
    try { data = JSON.parse(body); } catch { data = null; }
    return data === null ? { ok: res.ok, status: res.status, data, raw: rawInfo(res, body) } : { ok: res.ok, status: res.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err.message };
  }
}
