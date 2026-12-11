// «Контент» → «Контент-план» (первая страница раздела, /admin/content/plan/): бумажный шаблон «Я буду знаменитым.» на экране — лист на
// четыре недели, по два видео на неделю, кружки энергии, цель по подписчикам, дата недели; рядом куча «бумажек» с темами, которые
// клеятся в ячейки; внизу лента листов папки. Представление команд content_plan и content_plan_set реестра (commands.mjs): страница
// и агенты читают одно и то же, пишет только Тёма (страница под паролем, форма — команда content_plan_set). Это черновик намерений:
// страница так и говорит, и ничего отсюда не публикуется. Скрипт страницы — public/admin/plan.js (перетаскивание, кружки, куча);
// без него форма работает целиком. Текст ячеек и бумажек — заметки Тёмы, везде через esc().
import { esc, fmtN, whenDay, page, back } from "./html.mjs";
import { href } from "./nav.mjs";
import { pageHead, jsonLink, empty, blockError, st } from "./components.mjs";
import {
  WEEKS,
  SLOTS,
  BUDGET,
  ROMAN,
  SLOT_NAMES,
  LIMITS,
  DEFAULT_TITLE,
  PLAN_NOTE,
  pickSheet,
  sheetsOf,
  sheetStats,
  span,
  isStarted,
} from "../../shared/plan.mjs";

const BASE = href("content.plan");
const idx = (n) => Array.from({ length: n }, (_, i) => i + 1);
const dm = (day) => (day ? `${day.slice(8, 10)}.${day.slice(5, 7)}` : "");
const where = (w, s) => `нед. ${ROMAN[w - 1]} · ${SLOT_NAMES[s - 1]}`;

/** Чип энергии недели: «энергия 3 из 3»; выше запаса — предупреждение, не ошибка (запас — привычка Тёмы, а не запрет). */
export const sumChip = (energy) => {
  const tone = energy > BUDGET ? "warn" : energy === 0 ? "off" : "ok";
  const hint =
    energy > BUDGET
      ? `Больше запаса на неделю (${BUDGET}): не запрет, просто тяжёлая неделя`
      : `Запас на неделю — ${BUDGET}: одно простое видео (1) и одно сложное (2)`;
  return `<span class="st ${tone}" data-plan-sum title="${esc(hint)}">энергия ${energy} из ${BUDGET}</span>`;
};

/** Два кружка энергии ячейки: радио 0 (пусто), 1 и 2; закрашено кружков столько, чему равна энергия. Без скрипта — обычные радио. */
function energyHtml(w, s, energy) {
  const name = `e_${w}_${s}`,
    id = (v) => `e-${w}-${s}-${v}`,
    label = `${where(w, s)} · энергия`;
  const radio = (v) =>
    `<input class="e${v}" type="radio" name="${name}" value="${v}" id="${id(v)}" data-label="${esc(label)}"${v === 0 ? ' aria-label="Без кружков"' : ""}${energy === v ? " checked" : ""}>`;
  return `<fieldset class="plan-e"><legend class="sr-only">Энергия: ${esc(where(w, s))} — закрашено кружков: 0, 1 или 2</legend>${radio(0)}${radio(1)}${radio(2)}<label class="d1" for="${id(1)}" data-k="1"><span class="sr-only">1 ед. — простое видео</span></label><label class="d2" for="${id(2)}" data-k="2"><span class="sr-only">2 ед. — сложное видео</span></label></fieldset>`;
}

function cellHtml(sheet, w, s) {
  const slot = sheet.weeks[w - 1].slots[s - 1];
  const moves = idx(WEEKS)
    .flatMap((w2) =>
      idx(SLOTS)
        .filter((s2) => w2 !== w || s2 !== s)
        .map((s2) => `<option value="${w2}-${s2}">${esc(where(w2, s2))}</option>`),
    )
    .join("");
  // ручка нужна только со скриптом (public/admin/plan.js открывает её, когда в ячейке есть тема); «отложить» и «Переложить в…» — запасной ход:
  // со скриптом их не видно (тасуем перетаскиванием), клавиатуре они открываются в фокусе, без скрипта работает форма
  return `<div class="plan-cell" data-cell="${w}-${s}"><div class="plan-cap"><span class="plan-capl"><span class="plan-cgrip" draggable="true" data-plan-cellgrip hidden aria-hidden="true" title="Перетащите тему в другую ячейку или в кучу"></span><label for="t-${w}-${s}">${esc(SLOT_NAMES[s - 1])}</label></span>${energyHtml(w, s, slot.energy)}</div><textarea class="plan-lines" id="t-${w}-${s}" name="t_${w}_${s}" rows="6" maxlength="${LIMITS.text}" placeholder="Тема ролика" data-label="${esc(where(w, s))}">${esc(slot.text)}</textarea><div class="plan-cact"><button type="button" class="light plan-unstick" data-plan-unstick hidden>отложить</button><select class="plan-mv" data-plan-moveto hidden aria-label="Переложить тему из ячейки: ${esc(where(w, s))}"><option value="">Переложить в…</option>${moves}</select></div></div>`;
}

function weekHtml(sheet, w, stats) {
  const week = sheet.weeks[w - 1];
  return `<div class="plan-week" data-week="${w}"><div class="plan-wk"><span class="plan-roman" aria-hidden="true">${ROMAN[w - 1]}</span><label class="plan-date"><span>Дата</span><input type="date" name="date_${w}" value="${esc(week.date || "")}" data-label="нед. ${ROMAN[w - 1]} · дата" aria-label="Дата недели ${ROMAN[w - 1]}"></label>${sumChip(stats.weeks[w - 1].energy)}</div>${idx(
    SLOTS,
  )
    .map((s) => cellHtml(sheet, w, s))
    .join("")}</div>`;
}

/** «Подписчики»: сколько было, когда лист завели (из единого источника истины), и сколько сейчас; рядом цель и сколько осталось. */
function metaHtml(sheet, followers) {
  const now = followers?.value ?? null,
    from = sheet.from;
  const lines = [
    from ? `на старте листа${from.at ? `, ${whenDay(`${from.at}T12:00:00Z`)}` : ""}` : "на старте листа цифры не было",
    now != null
      ? `сейчас ${fmtN(now)}${from ? ` (${now - from.value >= 0 ? "+" : "−"}${fmtN(Math.abs(now - from.value))})` : ""}`
      : "",
    sheet.goal && now != null ? (sheet.goal > now ? `до цели ${fmtN(sheet.goal - now)}` : "цель достигнута") : "",
  ].filter(Boolean);
  return `<dl><dt>Подписчики</dt><dd>${from ? fmtN(from.value) : "—"}<small>${lines.map(esc).join(" · ")}</small></dd></dl><label class="plan-goal"><span>Цель</span><input name="goal" inputmode="numeric" autocomplete="off" value="${sheet.goal ? esc(String(sheet.goal)) : ""}" placeholder="—" data-label="цель" aria-label="Цель по подписчикам"></label>`;
}

const noteHtml = (n) =>
  `<li class="plan-note" data-plan-note><span class="plan-grip" draggable="true" data-plan-grip aria-hidden="true" title="Перетащите на ячейку"></span><div class="plan-nb"><input type="hidden" name="pile_id" value="${esc(n.id)}"><textarea name="pile_text" rows="2" maxlength="${LIMITS.note}" aria-label="Бумажка с темой" data-label="бумажки">${esc(n.text)}</textarea><div class="plan-nact"><select name="pile_to" aria-label="Приклеить в ячейку" data-label="бумажки"><option value="">Приклеить в…</option>${idx(
    WEEKS,
  )
    .flatMap((w) => idx(SLOTS).map((s) => `<option value="${w}-${s}">${esc(where(w, s))}</option>`))
    .join("")}</select><button type="button" class="light" data-plan-drop hidden>убрать</button></div></div></li>`;

function pileHtml(plan) {
  return `<aside class="plan-pile card" id="pile" aria-labelledby="plan-pile-h"><h2 class="first" id="plan-pile-h">Бумажки <span class="muted" data-plan-count>${plan.pile.length}</span></h2><p class="muted">Темы роликов без места. Запишите тему и перетащите её за точки на ячейку листа. Занятая ячейка отдаст своё в кучу — тема не пропадёт. Так же и тасуется всё остальное: бумажки переставляются в куче, темы ячеек меняются местами, а перетащенная на кучу тема откладывается.</p><label class="fld plan-new" for="pile-new"><span>Новая бумажка</span><input id="pile-new" name="pile_new" maxlength="${LIMITS.note}" autocomplete="off" enterkeyhint="done" placeholder="тема ролика, Enter — в кучу" data-label="новая бумажка"></label><input type="text" name="pile_order" value="${esc(plan.pile.map((n) => n.id).join(","))}" data-label="порядок бумажек" tabindex="-1" aria-hidden="true" hidden><ul class="plan-notes" data-plan-notes>${plan.pile.map(noteHtml).join("")}</ul><p class="muted plan-none" data-plan-none${plan.pile.length ? " hidden" : ""}>Куча пуста: что придёт в голову — сюда.</p><template id="plan-note-tpl">${noteHtml({ id: "", text: "" })}</template></aside>`;
}

/** Мини-страница в ленте листов: надпись, даты, восемь ячеек (с текстом — закрашены), «заполнено из 8». */
function miniHtml(sheet, cur) {
  const stats = sheetStats(sheet),
    cells = sheet.weeks
      .flatMap((w) => w.slots)
      .map((s) => `<i${s.text ? ' class="t"' : ""}></i>`)
      .join("");
  return `<a class="plan-mini${sheet.id === cur ? " cur" : ""}${isStarted(sheet) ? "" : " fresh"}" href="${BASE}?sheet=${esc(sheet.id)}"${sheet.id === cur ? ' aria-current="page"' : ""}><b>${esc(sheet.title || DEFAULT_TITLE)}</b><span class="muted">${esc(span(sheet) || "без дат")}</span><span class="plan-grid8" aria-hidden="true">${cells}</span><span class="muted">${stats.filled} из ${stats.of} · энергия ${stats.energy}</span></a>`;
}

const post = (action, inner, cls = "") =>
  `<form method="post" action="${BASE}${action}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function stripHtml(plan, sheet) {
  const live = sheetsOf(plan),
    archived = sheetsOf(plan, true),
    at = live.findIndex((s) => s.id === sheet?.id);
  const prev = at > 0 ? live[at - 1] : null,
    next = at >= 0 && at < live.length - 1 ? live[at + 1] : null;
  const arrows = `<span class="plan-arrows">${prev ? `<a class="btn ghost" href="${BASE}?sheet=${esc(prev.id)}" rel="prev">← раньше</a>` : ""}${next ? `<a class="btn ghost" href="${BASE}?sheet=${esc(next.id)}" rel="next">позже →</a>` : ""}</span>`;
  const add = post("new", `<button type="submit" class="ghost plan-add">+ Новый лист</button>`, "plan-addf");
  const rail = `<div class="plan-rail" tabindex="0" role="region" aria-label="Листы папки, листается вбок">${live.map((s) => miniHtml(s, sheet?.id)).join("")}${add}</div>`;
  const arch = archived.length
    ? `<details class="plan-arch"><summary>В архиве: ${archived.length}</summary><ul>${archived.map((s) => `<li><a href="${BASE}?sheet=${esc(s.id)}">${esc(s.title || DEFAULT_TITLE)}</a> <span class="muted">${esc(span(s) || "без дат")}</span> ${post("archive", `<input type="hidden" name="sheet" value="${esc(s.id)}"><input type="hidden" name="archived" value="0"><button type="submit" class="light">вернуть</button>`, "plan-inl")}</li>`).join("")}</ul></details>`
    : "";
  const drop =
    sheet && !sheet.archived
      ? post(
          "archive",
          `<input type="hidden" name="sheet" value="${esc(sheet.id)}"><input type="hidden" name="archived" value="1"><button type="submit" class="light">убрать этот лист в архив</button>`,
          "plan-inl",
        )
      : "";
  return `<section class="plan-strip" aria-labelledby="plan-strip-h"><div class="plan-strip-h"><h2 id="plan-strip-h">Листы папки <span class="muted">${live.length}</span></h2>${arrows}</div>${rail}${arch}${drop ? `<div class="plan-drop">${drop}</div>` : ""}</section>`;
}

/** Страница. plan — план из хранилища (loadPlan), sheetId — ?sheet=, followers — подписчики сейчас из truth или null, error — не прочитался. */
export function planPage({ plan, sheetId = "", followers = null, msg = "", error = "" }) {
  const current = "content.plan";
  const head = pageHead({
    title: "Контент-план",
    lead: `Четыре недели по два видео. Кружки — сколько энергии съест видео: закрашен один — простое, два — сложное; на неделю хватает ${BUDGET}. Бумажки с темами лежат в куче (на компьютере справа, на телефоне под листом), оттуда — в ячейки; темы можно тасовать перетаскиванием: менять местами, откладывать обратно, переставлять в куче. Кнопки «Сохранить» нет: всё сохраняется само. Это черновик: ничего отсюда не публикуется само.`,
    dev: `Команды <code>content_plan</code> (читают все роли) и <code>content_plan_set</code> (пишет только Тёма); хранилище — KV <code>ADMIN_KV</code>, ключ <code>content:plan</code>. ${jsonLink("content_plan")}. ${esc(PLAN_NOTE)}`,
  });
  if (!plan) return page("Контент-план", `${head}${blockError("Контент-план", error, BASE)}`, { current, msg });
  const sheet = pickSheet(plan, sheetId),
    stats = sheet ? sheetStats(sheet) : null;
  const paper = sheet
    ? `<section class="plan-sheet card" aria-labelledby="plan-h"><div class="plan-top"><div><p class="plan-eyebrow" id="plan-h">Публикации</p><input class="plan-title" name="title" value="${esc(sheet.title)}" maxlength="${LIMITS.title}" placeholder="${esc(DEFAULT_TITLE)}" aria-label="Надпись вверху листа" data-label="надпись"></div><div class="plan-meta">${metaHtml(sheet, followers)}</div></div><div class="plan-sub"><span>четыре недели · два видео</span><span class="plan-legend" aria-label="Кружки энергии"><i class="plan-dot" aria-hidden="true"></i> 1 ед. <i class="plan-dot on" aria-hidden="true"></i><i class="plan-dot" aria-hidden="true"></i> 2 ед. энергии</span></div><div class="plan-weeks">${idx(
        WEEKS,
      )
        .map((w) => weekHtml(sheet, w, stats))
        .join("")}</div></section>`
    : `<section class="plan-sheet card">${empty("Листов пока нет", "Заведите первый лист: четыре недели, по два видео, даты встанут сами.", null)}${post("new", `<button type="submit">Завести первый лист</button>`)}</section>`;
  // кнопки «Сохранить» нет: скрипт страницы сохраняет сам (после паузы в правках, при уходе, при переходе по ссылке); без скрипта форма
  // отправляется кнопкой под листом. Строка состояния — «сохраняю…», «сохранено», ошибка словами
  const bar = `<p class="plan-status" role="status" aria-live="polite" data-plan-status></p><noscript><button type="submit">Сохранить</button></noscript>`;
  const form = `<form class="plan" method="post" action="${BASE}save" data-plan><input type="hidden" name="rev" value="${plan.rev}">${sheet ? `<input type="hidden" name="sheet" value="${esc(sheet.id)}">` : ""}<div class="plan-layout">${paper}${pileHtml(plan)}</div>${bar}</form>`;
  return page("Контент-план", `${head}${form}${stripHtml(plan, sheet)}`, {
    current,
    msg,
    head: `<script src="/admin/plan.js" defer></script>`,
  });
}

// ---------- запись: формы страницы → команда content_plan_set ----------

const digits = (v) => String(v ?? "").replace(/[\s ,.]/g, "");
/** Форма листа → вход команды content_plan_set: недели, куча (id, текст, куда приклеить) и новая бумажка. Чего в форме нет — не меняется. */
export function planInput(f) {
  const input = {};
  if (f.get("rev")) input.rev = Number(f.get("rev"));
  const sheet = f.get("sheet");
  if (sheet) {
    input.sheet = sheet;
    if (f.has("title")) input.title = f.get("title");
    if (f.has("goal")) input.goal = digits(f.get("goal"));
    input.weeks = idx(WEEKS).map((w) => ({
      date: f.get(`date_${w}`) ?? undefined,
      slots: idx(SLOTS).map((s) => ({
        text: f.get(`t_${w}_${s}`) ?? undefined,
        energy: f.has(`e_${w}_${s}`) ? Number(f.get(`e_${w}_${s}`)) : undefined,
      })),
    }));
  }
  const ids = f.getAll("pile_id"),
    texts = f.getAll("pile_text"),
    to = f.getAll("pile_to");
  if (texts.length) input.pile = texts.map((text, i) => ({ id: ids[i] || undefined, text }));
  const stick = texts.flatMap((_, i) => {
    const m = /^([1-9])-([1-9])$/.exec(to[i] || "");
    return ids[i] && m ? [{ note: ids[i], week: Number(m[1]), slot: Number(m[2]) }] : [];
  });
  if (stick.length && sheet) input.stick = stick;
  const add = String(f.get("pile_new") ?? "").trim();
  if (add) input.pile_add = [add];
  return input;
}

/** Ответ автосохранения (?json=1): коротко, без перехода на страницу. Версия и куча с id нужны странице, чтобы следующая правка шла от новой версии;
 *  409 — план успел измениться в другом окне (страница остановит автосохранение и скажет об этом), 422 — правка не принята (текст ошибки — слова для Тёмы). */
export function planJson(r) {
  const code = r.data?.code,
    status = r.ok ? 200 : code === "rev" ? 409 : code === "input" || code === "none" ? 422 : 502;
  const body = r.ok
    ? { ok: true, changed: r.data.changed, rev: r.data.rev, pile: r.data.pile, summary: r.summary }
    : { ok: false, error: r.error, conflict: code === "rev" };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

/** POST /admin/content/plan/<save|new|archive>: выполнить команду и вернуться на страницу с итогом словами (json — ответить коротким JSON автосохранения). */
export async function planPost({ ctx, run, form, action, json = false }) {
  const f = form || new URLSearchParams();
  if (action === "save") {
    const r = await run("content_plan_set", ctx, planInput(f));
    if (json) return planJson(r);
    return back(
      `${BASE}${f.get("sheet") ? `?sheet=${encodeURIComponent(f.get("sheet"))}` : ""}`,
      r.ok ? r.summary : r.error,
    );
  }
  if (action === "new") {
    const r = await run("content_plan_set", ctx, { sheet: "new" });
    return back(
      r.ok && r.data.sheet ? `${BASE}?sheet=${encodeURIComponent(r.data.sheet.id)}` : BASE,
      r.ok ? r.summary : r.error,
    );
  }
  if (action === "archive") {
    const id = String(f.get("sheet") || ""),
      off = f.get("archived") === "1";
    const r = await run("content_plan_set", ctx, { sheet: id, archived: off });
    return back(
      r.ok && !off ? `${BASE}?sheet=${encodeURIComponent(id)}` : BASE,
      r.ok
        ? off
          ? "Лист убран в архив: он ждёт под лентой листов, вернуть можно в одно нажатие"
          : "Лист вернулся в папку"
        : r.error,
    );
  }
  return null;
}
