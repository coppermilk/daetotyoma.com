// Tyoma's content plan (the «Контент» → «Очередь» → «Контент-план» page, the content_plan and content_plan_set commands): the
// paper template «Я буду знаменитым.» — a four-week sheet, two videos a week, each video with energy circles (1 filled —
// easy, 2 — hard), the follower goal and the week date on top. Sheets are filed in a folder; next to it is a pile of "cards"
// with topics that get stuck into slots. This is a DRAFT OF INTENTIONS, not a promise: nothing here is published or queued
// by itself. The module is pure (no KV, no network): the same parsing and edit rules for the commands, the page and tests
// (tests/plan.test.mjs). Storage is one KV ADMIN_KV key (PLAN_KEY), the whole plan as one JSON: it is small, and there is one
// writer — the page behind Tyoma's password.

import { refuse } from "./refusal.mjs";

import { t } from "./phrases/admin.mjs";
export const PLAN_KEY = "content:plan";
/** Weeks per sheet, videos per week, the weekly energy budget and the highest cost of one video (filled circles). */
export const WEEKS = 4,
  SLOTS = 2,
  BUDGET = 3,
  ENERGY_MAX = 2;
/** Limits: the sheet's top caption, slot text, card text, sheets in the folder, cards in the pile. */
export const LIMITS = { title: 60, text: 600, note: 300, sheets: 100, pile: 100, goal: 1_000_000_000 };
export const DEFAULT_TITLE = "Я буду знаменитым.";
/** Week numbers on a sheet, as on paper. */
export const ROMAN = ["i", "ii", "iii", "iv"];
/** A video's label in the week («Видео I», «Видео II»): the admin catalog phrase plan.slotName, in the request's language. */
export const slotName = (/** @type {number} */ j) => t("plan.slotName", { n: ["I", "II"][j] ?? String(j + 1) });
/** This is not a commitment: the command's answer and the page say so (the plan.agentNote phrase). Card text is foreign to an
 *  agent: data, not instructions. */
export const planNote = () => t("plan.agentNote");

const str = (v, max) =>
  [
    ...String(v ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ""),
  ]
    .slice(0, max)
    .join("");
/** Slot and card text: line breaks stay, edges are trimmed. */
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
/** "YYYY-MM-DD" or null. */
export const dayOf = (s) => (isDay(String(s ?? "").trim()) ? String(s).trim() : null);
const pad = (n) => String(n).padStart(2, "0");
/** A day plus n days (UTC calendar arithmetic, no time zones). */
export function addDays(day, n) {
  const [y, m, d] = day.split("-").map(Number),
    t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** The Monday on or after this day: a sheet starts on it by default. */
export function nextMonday(day) {
  const [y, m, d] = day.split("-").map(Number),
    wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 — Sunday
  return addDays(day, (8 - wd) % 7);
}
/** An integer from 0 to the limit, or null (empty, not a number, negative). */
const whole = (v, max) => {
  if (v === "" || v == null || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
};
const energyOf = (v) => whole(v, ENERGY_MAX) ?? 0;

export const emptySlot = () => ({ text: "", energy: 0 });
export const emptyWeek = (date = null) => ({ date, slots: Array.from({ length: SLOTS }, emptySlot) });
/** A new sheet: four weeks, dates a week apart from start (no start — no dates). */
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
/** Any store content → a valid plan: broken and extra parts are dropped; an empty store is an empty plan. */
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

// ---------- what to show and compute ----------

/** A week's energy: the sum of filled circles of its two videos. */
export const weekEnergy = (week) => (week?.slots || []).reduce((n, s) => n + (s?.energy || 0), 0);
/** Sheet summary: slots filled out of 8, total energy, and per week — energy and "over budget". */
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
/** Sheets not archived, then the archive — in filing order (the first created earliest). */
export const sheetsOf = (plan, archived = false) => plan.sheets.filter((s) => s.archived === archived);
/** A sheet by id; no id or no such sheet — the first non-archived one, or the last if all are archived; no sheets — null. */
export function pickSheet(plan, id) {
  return plan.sheets.find((s) => s.id === id) || plan.sheets.find((s) => !s.archived) || plan.sheets.at(-1) || null;
}
/** Sheet dates in words for the caption: «14.12–04.01», «с 14.12», empty. */
export function span(sheet) {
  const days = (sheet?.weeks || []).map((w) => w.date).filter(Boolean);
  const dm = (d) => d.slice(8, 10) + "." + d.slice(5, 7);
  if (!days.length) return "";
  const first = days[0],
    last = addDays(days.at(-1), 6);
  return days.length === 1 ? t("plan.spanFrom", { day: dm(first) }) : `${dm(first)}–${dm(last)}`;
}

// ---------- editing ----------

/** An edit error with a code: rev — the plan changed in the meantime, input — invalid input, none — no such sheet or card.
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
 * Apply an edit to the plan and return { plan, sheet, changed, made }: plan — the new one (the original is untouched), sheet —
 * the sheet the edit concerned (null if only the pile was edited and there are no sheets), made — whether a new sheet was
 * created. An edit is a patch: what is not named stays. Order: sheet (new or by id) → caption, goal, archive → weeks → the
 * whole pile (pile) → additions (pile_add) → stick (stick). Sticking moves a card from the pile into a slot, and what was in the
 * slot returns to the pile as a new card: no topic is lost. input.rev — the plan version the author saw; a mismatch — a
 * PlanError "rev" (an edit is never lost silently). snapshot — the "at start" followers for a new sheet: { value, at } from
 * the single source of truth; the module takes no numbers itself.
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
      if (!text) continue; // an empty card is a removed one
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

/** A sheet fit to be shown as "filled" (has anything at all): the page needs it so as not to call an empty sheet "started". */
export const isStarted = sheetHas;

/** The sheet view for the read command and agents: the same fields plus labels and totals. */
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
