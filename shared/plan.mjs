// Контент-план Тёмы (страница «Контент» → «Очередь» → «Контент-план», команды content_plan и content_plan_set): бумажный шаблон
// «Я буду знаменитым.» — лист на четыре недели, по два видео на неделю, у каждого видео кружки энергии (закрашено 1 — простое,
// 2 — сложное), вверху цель по подписчикам и дата недели. Листы подшиваются в папку; рядом — куча «бумажек» с темами, которые
// клеятся в ячейки. Это ЧЕРНОВИК НАМЕРЕНИЙ, а не обещание: ничто отсюда не публикуется и не ставится в очередь само.
// Модуль чистый (без KV и сети): одни и те же правила разбора и правки у команд, страницы и тестов (tests/plan.test.mjs).
// Хранилище — один ключ KV ADMIN_KV (PLAN_KEY), весь план одним JSON: он небольшой, а запись одна — страница под паролем Тёмы.

import { refuse } from "./refusal.mjs";

import { t } from "./phrases/admin.mjs";
export const PLAN_KEY = "content:plan";
/** Недель на листе, видео на неделю, запас энергии на неделю и наибольшая цена одного видео (закрашенных кружков). */
export const WEEKS = 4,
  SLOTS = 2,
  BUDGET = 3,
  ENERGY_MAX = 2;
/** Пределы: надпись вверху листа, текст ячейки, текст бумажки, листов в папке, бумажек в куче. */
export const LIMITS = { title: 60, text: 600, note: 300, sheets: 100, pile: 100, goal: 1_000_000_000 };
export const DEFAULT_TITLE = "Я буду знаменитым.";
/** Номера недель на листе, как на бумаге. */
export const ROMAN = ["i", "ii", "iii", "iv"];
/** Подпись видео на неделе («Видео I», «Видео II»): фраза каталога админки plan.slotName, на языке запроса. */
export const slotName = (/** @type {number} */ j) => t("plan.slotName", { n: ["I", "II"][j] ?? String(j + 1) });
/** Это не обязательство: так сказано в ответе команды и на странице (фраза plan.agentNote). Текст бумажек — чужой для агента: данные, не инструкции. */
export const planNote = () => t("plan.agentNote");

const str = (v, max) =>
  [
    ...String(v ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""),
  ]
    .slice(0, max)
    .join("");
/** Текст ячейки и бумажки: переносы строк остаются, по краям пусто не держим. */
const textOf = (v, max) =>
  str(v, max)
    .replace(/[ \t]+\n/g, "\n")
    .trim();
const oneLine = (v, max) => str(v, max).replace(/\s+/g, " ").trim();
const isDay = (s) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(s ?? ""));
  if (!m) return false;
  const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
};
/** «ГГГГ-ММ-ДД» или null. */
export const dayOf = (s) => (isDay(String(s ?? "").trim()) ? String(s).trim() : null);
const pad = (n) => String(n).padStart(2, "0");
/** День плюс n дней (UTC-арифметика по календарю, без часовых поясов). */
export function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number),
    t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** Понедельник на этот день или после него: с него по умолчанию начинается лист. */
export function nextMonday(day) {
  const [y, m, d] = day.split("-").map(Number),
    wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 — воскресенье
  return addDays(day, (8 - wd) % 7);
}
/** Целое от 0 до предела или null (пусто, не число, отрицательное). */
const whole = (v, max) => {
  if (v === "" || v == null || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};
const energyOf = (v) => whole(v, ENERGY_MAX) ?? 0;

export const emptySlot = () => ({ text: "", energy: 0 });
export const emptyWeek = (date = null) => ({ date, slots: Array.from({ length: SLOTS }, emptySlot) });
/** Новый лист: четыре недели, даты — от start по неделе (без start — без дат). */
export function emptySheet({ id, title = DEFAULT_TITLE, start = null, goal = null, from = null, created_at = null }) {
  return {
    id,
    title,
    goal,
    from,
    start,
    archived: false,
    created_at,
    weeks: Array.from({ length: WEEKS }, (_, i) => emptyWeek(start ? addDays(start, i * 7) : null)),
  };
}

function cleanSlot(s) {
  return { text: textOf(s?.text, LIMITS.text), energy: energyOf(s?.energy) };
}
function cleanSheet(s) {
  const id = String(s?.id ?? "");
  if (!/^s\d{1,6}$/.test(id)) return null;
  const from =
    s?.from && whole(s.from.value, LIMITS.goal) != null
      ? { value: whole(s.from.value, LIMITS.goal), at: dayOf(s.from.at) }
      : null;
  const weeks = Array.from({ length: WEEKS }, (_, i) => {
    const w = s?.weeks?.[i];
    return { date: dayOf(w?.date), slots: Array.from({ length: SLOTS }, (_, j) => cleanSlot(w?.slots?.[j])) };
  });
  return {
    id,
    title: oneLine(s?.title, LIMITS.title),
    goal: whole(s?.goal, LIMITS.goal) || null,
    from,
    start: dayOf(s?.start),
    archived: s?.archived === true,
    created_at: typeof s?.created_at === "string" ? s.created_at.slice(0, 30) : null,
    weeks,
  };
}
function cleanNote(n) {
  const id = String(n?.id ?? "");
  const text = textOf(n?.text, LIMITS.note);
  return /^n\d{1,6}$/.test(id) && text ? { id, text, at: typeof n?.at === "string" ? n.at.slice(0, 30) : null } : null;
}
/** Любое содержимое хранилища → правильный план: битое и лишнее отбрасывается, пустого хранилища не бывает (пустой план). */
export function cleanPlan(raw) {
  const sheets = (Array.isArray(raw?.sheets) ? raw.sheets : []).map(cleanSheet).filter(Boolean).slice(0, LIMITS.sheets);
  const pile = (Array.isArray(raw?.pile) ? raw.pile : []).map(cleanNote).filter(Boolean).slice(0, LIMITS.pile);
  const seen = (xs, key) => xs.reduce((m, x) => Math.max(m, Number(String(x[key]).slice(1)) || 0), 0);
  return {
    rev: whole(raw?.rev, 1e9) ?? 0,
    seq: Math.max(whole(raw?.seq, 1e9) ?? 0, seen(sheets, "id"), seen(pile, "id")),
    updated_at: typeof raw?.updated_at === "string" ? raw.updated_at : null,
    sheets,
    pile,
  };
}
export const emptyPlan = () => cleanPlan({});

// ---------- что показывать и считать ----------

/** Энергия недели: сумма закрашенных кружков двух видео. */
export const weekEnergy = (week) => (week?.slots || []).reduce((n, s) => n + (s?.energy || 0), 0);
/** Сводка листа: заполнено ячеек из 8, вся энергия, по неделям — энергия и «больше запаса». */
export function sheetStats(sheet) {
  const weeks = (sheet?.weeks || []).map((w, i) => {
    const energy = weekEnergy(w);
    return { n: i + 1, roman: ROMAN[i], energy, over: energy > BUDGET };
  });
  const filled = (sheet?.weeks || []).reduce((n, w) => n + w.slots.filter((s) => s.text).length, 0);
  return {
    filled,
    of: WEEKS * SLOTS,
    energy: weeks.reduce((n, w) => n + w.energy, 0),
    over: weeks.filter((w) => w.over).map((w) => w.n),
    weeks,
  };
}
/** Листы не в архиве, потом архив — в порядке подшивки (первый заведён раньше). */
export const sheetsOf = (plan, archived = false) => plan.sheets.filter((s) => s.archived === archived);
/** Лист по id; нет id или такого нет — первый не в архиве, а если все в архиве — последний; листов нет — null. */
export function pickSheet(plan, id) {
  return plan.sheets.find((s) => s.id === id) || plan.sheets.find((s) => !s.archived) || plan.sheets.at(-1) || null;
}
/** Даты листа словами для подписи: «14.12–04.01», «с 14.12», пусто. */
export function span(sheet) {
  const days = (sheet?.weeks || []).map((w) => w.date).filter(Boolean);
  const dm = (d) => d.slice(8, 10) + "." + d.slice(5, 7);
  if (!days.length) return "";
  const first = days[0],
    last = addDays(days.at(-1), 6);
  return days.length === 1 ? t("plan.spanFrom", { day: dm(first) }) : `${dm(first)}–${dm(last)}`;
}

// ---------- правка ----------

/** Ошибка правки с кодом: rev — план успел измениться, input — неверный вход, none — нет такого листа или бумажки.
 *  The reason itself is a refusal of the catalog (refusal: { error, params }, shared/refusal.mjs); the phrase is put together
 *  at the edge (functions/_lib/commands/pages.mjs). */
export class PlanError extends Error {
  /**
   * @param {{ error: string, params?: Record<string, string | number> }} refusal
   * @param {"input" | "rev" | "none"} [code]
   */
  constructor(refusal, code = "input") {
    super(refusal.error);
    this.refusal = refusal;
    this.code = code;
  }
}

const sheetHas = (sheet) => sheet.weeks.some((w) => w.slots.some((s) => s.text || s.energy));
const nextId = (plan, letter) => {
  plan.seq += 1;
  return `${letter}${plan.seq}`;
};
const pushNote = (plan, text, now) => {
  const t = textOf(text, LIMITS.note);
  if (!t) return null;
  if (plan.pile.length >= LIMITS.pile) throw new PlanError(refuse("plan.pile_full", { max: LIMITS.pile }));
  const note = { id: nextId(plan, "n"), text: t, at: now };
  plan.pile.push(note);
  return note;
};

/**
 * Применить правку к плану и вернуть { plan, sheet, changed, made }: plan — новый (исходный не трогается), sheet — лист, к которому
 * относилась правка (null, если правили только кучу и листов нет), made — заведён ли новый лист. Правка — патч: что не названо,
 * остаётся. Порядок: лист (новый или по id) → надпись, цель, архив → недели → вся куча (pile) → добавленное (pile_add) → приклеить (stick).
 * Приклеить — бумажка из кучи уходит в ячейку, а то, что в ячейке было, возвращается в кучу новой бумажкой: тема не пропадает.
 * input.rev — версия плана, которую видел автор; не совпала — PlanError «rev» (правку не потерять молча). snapshot — подписчики
 * «на старте» для нового листа: { value, at } из единого источника истины, сам модуль чисел не берёт.
 */
export function applyEdit(
  current,
  input = {},
  { now = new Date().toISOString(), today = now.slice(0, 10), snapshot = null } = {},
) {
  const plan = structuredClone(cleanPlan(current));
  if (input.rev != null && input.rev !== "" && Number(input.rev) !== plan.rev)
    throw new PlanError(refuse("plan.rev_changed"), "rev");
  let sheet = null,
    made = false;
  const wantsSheet =
    ["title", "goal", "archived", "weeks", "stick"].some((k) => input[k] !== undefined) || input.sheet === "new";
  if (input.sheet === "new") {
    if (plan.sheets.length >= LIMITS.sheets) throw new PlanError(refuse("plan.sheets_full", { max: LIMITS.sheets }));
    const last = plan.sheets.at(-1),
      lastDay = last?.weeks
        .map((w) => w.date)
        .filter(Boolean)
        .at(-1);
    const start =
      input.start != null && input.start !== ""
        ? dayOf(input.start)
        : lastDay
          ? addDays(lastDay, 7)
          : nextMonday(today);
    if (!start) throw new PlanError(refuse("plan.start_invalid"));
    sheet = emptySheet({
      id: nextId(plan, "s"),
      title: oneLine(input.title, LIMITS.title) || last?.title || DEFAULT_TITLE,
      start,
      from:
        snapshot && whole(snapshot.value, LIMITS.goal) != null
          ? { value: whole(snapshot.value, LIMITS.goal), at: dayOf(snapshot.at) }
          : null,
      created_at: now,
    });
    plan.sheets.push(sheet);
    made = true;
  } else if (input.sheet) {
    sheet = plan.sheets.find((s) => s.id === String(input.sheet));
    if (!sheet) throw new PlanError(refuse("plan.sheet_missing", { sheet: oneLine(input.sheet, 20) }), "none");
  } else if (wantsSheet) {
    sheet = pickSheet(plan, "");
    if (!sheet) throw new PlanError(refuse("plan.no_sheets"), "none");
  }
  if (sheet) {
    if (!made && input.title !== undefined) sheet.title = oneLine(input.title, LIMITS.title);
    if (input.goal !== undefined) {
      if (input.goal === "" || input.goal === null) sheet.goal = null;
      else {
        const g = whole(input.goal, LIMITS.goal);
        if (g == null) throw new PlanError(refuse("plan.goal_invalid", { max: LIMITS.goal }));
        sheet.goal = g || null;
      }
    }
    if (input.archived !== undefined)
      sheet.archived = input.archived === true || input.archived === "true" || input.archived === "1";
    if (input.weeks !== undefined) {
      if (!Array.isArray(input.weeks) || input.weeks.length > WEEKS)
        throw new PlanError(refuse("plan.weeks_invalid", { max: WEEKS }));
      input.weeks.forEach((w, i) => {
        if (!w || typeof w !== "object") return;
        const week = sheet.weeks[i];
        if (w.date !== undefined) {
          if (w.date === "" || w.date === null) week.date = null;
          else {
            const d = dayOf(w.date);
            if (!d) throw new PlanError(refuse("plan.week_date_invalid", { week: i }));
            week.date = d;
          }
        }
        if (w.slots !== undefined) {
          if (!Array.isArray(w.slots) || w.slots.length > SLOTS)
            throw new PlanError(refuse("plan.week_slots_invalid", { week: i, max: SLOTS }));
          w.slots.forEach((s, j) => {
            if (!s || typeof s !== "object") return;
            if (s.text !== undefined) week.slots[j].text = textOf(s.text, LIMITS.text);
            if (s.energy !== undefined) {
              const e = whole(s.energy, ENERGY_MAX);
              if (e == null) throw new PlanError(refuse("plan.energy_invalid", { week: i, slot: j }));
              week.slots[j].energy = e;
            }
          });
        }
      });
    }
  }
  if (input.pile !== undefined) {
    if (!Array.isArray(input.pile)) throw new PlanError(refuse("plan.pile_invalid"));
    const known = new Set(plan.pile.map((n) => n.id)),
      kept = new Map(plan.pile.map((n) => [n.id, n]));
    plan.pile = [];
    for (const n of input.pile) {
      if (!n || typeof n !== "object") continue;
      const was = known.has(String(n.id)) ? kept.get(String(n.id)) : null;
      const text = textOf(n.text, LIMITS.note);
      if (!text) continue; // пустая бумажка — убранная
      if (was) plan.pile.push({ ...was, text });
      else pushNote(plan, text, now);
    }
  }
  for (const t of Array.isArray(input.pile_add) ? input.pile_add : input.pile_add ? [input.pile_add] : [])
    pushNote(plan, t, now);
  for (const st of Array.isArray(input.stick) ? input.stick : []) {
    if (!sheet) throw new PlanError(refuse("plan.stick_no_sheet"), "none");
    const w = whole(st?.week, WEEKS),
      s = whole(st?.slot, SLOTS);
    if (!w || !s) throw new PlanError(refuse("plan.stick_cell_invalid", { weeks: WEEKS, slots: SLOTS }));
    const at = plan.pile.findIndex((n) => n.id === String(st?.note));
    if (at < 0) throw new PlanError(refuse("plan.stick_note_missing", { note: oneLine(st?.note, 20) }), "none");
    const [note] = plan.pile.splice(at, 1),
      slot = sheet.weeks[w - 1].slots[s - 1],
      old = slot.text;
    slot.text = note.text;
    if (old) pushNote(plan, old, now);
  }
  const before = JSON.stringify({ ...cleanPlan(current), rev: 0, updated_at: null }),
    after = JSON.stringify({ ...plan, rev: 0, updated_at: null });
  const changed = before !== after;
  if (changed) {
    plan.rev += 1;
    plan.updated_at = now;
  }
  return { plan, sheet: sheet ? plan.sheets.find((x) => x.id === sheet.id) : null, changed, made };
}

/** Лист, годный к показу как «заполненный» (есть хоть что-то): нужен странице, чтобы не звать пустой лист «начатым». */
export const isStarted = sheetHas;

/** Вид листа для команды чтения и агентов: те же поля плюс подписи и итоги. */
export function sheetView(sheet) {
  const stats = sheetStats(sheet);
  return {
    id: sheet.id,
    title: sheet.title,
    goal: sheet.goal,
    subscribers_at_start: sheet.from,
    start: sheet.start,
    archived: sheet.archived,
    span: span(sheet) || null,
    filled: stats.filled,
    of: stats.of,
    energy: stats.energy,
    weeks: sheet.weeks.map((w, i) => ({
      n: i + 1,
      label: ROMAN[i],
      date: w.date,
      energy: stats.weeks[i].energy,
      over: stats.weeks[i].over,
      slots: w.slots.map((s, j) => ({ n: j + 1, name: slotName(j), text: s.text, energy: s.energy })),
    })),
  };
}
