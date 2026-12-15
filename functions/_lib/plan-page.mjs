// Content → content plan (the first page of the section, /admin/content/plan/): the paper template «I will be famous.» on screen —
// a sheet of four weeks, two videos per week, energy circles, a follower goal, the week's date; next to it a pile of cards with
// topics that stick into slots; at the bottom a strip of the folder's sheets. A view of the registry commands content_plan and
// content_plan_set (commands.mjs): the page and the agents read the same thing, only Tyoma writes (the page is under the password,
// the form is the content_plan_set command). This is a draft of intentions: the page says so, and nothing is published from here.
// The page script is public/admin/plan.js (drag and drop, circles, pile); without it the form works fully. Slot and card texts are
// Tyoma's notes, always through esc().
import { esc, fmtN, whenDay, page, back } from "./html.mjs";
import { href } from "./nav.mjs";
import { pageHead, jsonLink, empty, blockError, st } from "./components.mjs";
import {
  WEEKS,
  SLOTS,
  BUDGET,
  ROMAN,
  slotName,
  LIMITS,
  DEFAULT_TITLE,
  planNote,
  pickSheet,
  sheetsOf,
  sheetStats,
  span,
  isStarted,
} from "../../shared/plan.mjs";
import { t, asContent } from "../../shared/phrases/admin.mjs";

const BASE = href("content.plan");
const idx = (n) => Array.from({ length: n }, (_, i) => i + 1);
const dm = (day) => (day ? `${day.slice(8, 10)}.${day.slice(5, 7)}` : "");
const where = (w, s) => t("plan.where", { week: ROMAN[w - 1], slot: slotName(s - 1) });

/** The week energy chip: «energy 3 of 3»; above the reserve — a warning, not an error (the reserve is Tyoma's habit, not a ban). */
export const sumChip = (energy) => {
  const tone = energy > BUDGET ? "warn" : energy === 0 ? "off" : "ok";
  const hint = energy > BUDGET ? t("plan.overBudget", { budget: BUDGET }) : t("plan.budget", { budget: BUDGET });
  return `<span class="st ${tone}" data-plan-sum title="${esc(hint)}">${t("plan.energyOf", { energy, budget: BUDGET })}</span>`;
};

/** Two energy circles of a slot: radio 0 (empty), 1 and 2; as many circles are filled as the energy. Without a script — plain radios. */
function energyHtml(w, s, energy) {
  const name = `e_${w}_${s}`,
    id = (v) => `e-${w}-${s}-${v}`,
    label = t("plan.energyField", { where: where(w, s) });
  const radio = (v) =>
    `<input class="e${v}" type="radio" name="${name}" value="${v}" id="${id(v)}" data-label="${esc(label)}"${v === 0 ? ` aria-label="${t("plan.noDots")}"` : ""}${energy === v ? " checked" : ""}>`;
  return `<fieldset class="plan-e"><legend class="sr-only">${t("plan.energyLegend", { where: esc(where(w, s)) })}</legend>${radio(0)}${radio(1)}${radio(2)}<label class="d1" for="${id(1)}" data-k="1"><span class="sr-only">${t("plan.oneUnit")}</span></label><label class="d2" for="${id(2)}" data-k="2"><span class="sr-only">${t("plan.twoUnits")}</span></label></fieldset>`;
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
  // the handle is needed only with the script (public/admin/plan.js shows it when the slot has a topic); «postpone» and «Move to…»
  // are the fallback: with the script they are hidden (shuffling is by drag), they open on keyboard focus, without the script the form works
  return `<div class="plan-cell" data-cell="${w}-${s}"><div class="plan-cap"><span class="plan-capl"><span class="plan-cgrip" draggable="true" data-plan-cellgrip hidden aria-hidden="true" title="${t("plan.dragCell")}"></span><label for="t-${w}-${s}">${esc(slotName(s - 1))}</label></span>${energyHtml(w, s, slot.energy)}</div><textarea class="plan-lines" id="t-${w}-${s}" name="t_${w}_${s}" rows="6" maxlength="${LIMITS.text}" placeholder="${t("plan.topic")}" data-label="${esc(where(w, s))}">${esc(slot.text)}</textarea><div class="plan-cact"><button type="button" class="light plan-unstick" data-plan-unstick hidden>${t("plan.unstick")}</button><select class="plan-mv" data-plan-moveto hidden aria-label="${t("plan.moveFrom", { where: esc(where(w, s)) })}"><option value="">${t("plan.moveTo")}</option>${moves}</select></div></div>`;
}

function weekHtml(sheet, w, stats) {
  const week = sheet.weeks[w - 1];
  return `<div class="plan-week" data-week="${w}"><div class="plan-wk"><span class="plan-roman" aria-hidden="true">${ROMAN[w - 1]}</span><label class="plan-date"><span>${t("plan.date")}</span><input type="date" name="date_${w}" value="${esc(week.date || "")}" data-label="${t("plan.dateField", { week: ROMAN[w - 1] })}" aria-label="${t("plan.dateLabel", { week: ROMAN[w - 1] })}"></label>${sumChip(stats.weeks[w - 1].energy)}</div>${idx(
    SLOTS,
  )
    .map((s) => cellHtml(sheet, w, s))
    .join("")}</div>`;
}

/** «Followers»: how many there were when the sheet was created (from the single source of truth) and how many now; next to it the goal and how many are left. */
function metaHtml(sheet, followers) {
  const now = followers?.value ?? null,
    from = sheet.from;
  const lines = [
    from
      ? from.at
        ? t("plan.atStartOn", { date: whenDay(`${from.at}T12:00:00Z`) })
        : t("plan.atStart")
      : t("plan.atStartNone"),
    now != null
      ? `${t("plan.now", { count: fmtN(now) })}${from ? ` (${now - from.value >= 0 ? "+" : "−"}${fmtN(Math.abs(now - from.value))})` : ""}`
      : "",
    sheet.goal && now != null
      ? sheet.goal > now
        ? t("plan.toGoal", { count: fmtN(sheet.goal - now) })
        : t("plan.goalReached")
      : "",
  ].filter(Boolean);
  return `<dl><dt>${t("plan.followers")}</dt><dd>${from ? fmtN(from.value) : "—"}<small>${lines.map(esc).join(" · ")}</small></dd></dl><label class="plan-goal"><span>${t("plan.goal")}</span><input name="goal" inputmode="numeric" autocomplete="off" value="${sheet.goal ? esc(String(sheet.goal)) : ""}" placeholder="—" data-label="${t("plan.goalField")}" aria-label="${t("plan.goalLabel")}"></label>`;
}

const noteHtml = (n) =>
  `<li class="plan-note" data-plan-note><span class="plan-grip" draggable="true" data-plan-grip aria-hidden="true" title="${t("plan.dragNote")}"></span><div class="plan-nb"><input type="hidden" name="pile_id" value="${esc(n.id)}"><textarea name="pile_text" rows="2" maxlength="${LIMITS.note}" aria-label="${t("plan.noteLabel")}" data-label="${t("plan.notesField")}">${esc(n.text)}</textarea><div class="plan-nact"><select name="pile_to" aria-label="${t("plan.stickLabel")}" data-label="${t("plan.notesField")}"><option value="">${t("plan.stickTo")}</option>${idx(
    WEEKS,
  )
    .flatMap((w) => idx(SLOTS).map((s) => `<option value="${w}-${s}">${esc(where(w, s))}</option>`))
    .join(
      "",
    )}</select><button type="button" class="light" data-plan-drop hidden>${t("plan.drop")}</button></div></div></li>`;

function pileHtml(plan) {
  return `<aside class="plan-pile card" id="pile" aria-labelledby="plan-pile-h"><h2 class="first" id="plan-pile-h">${t("plan.pile")} <span class="muted" data-plan-count>${plan.pile.length}</span></h2><p class="muted">${t("plan.pileNote")}</p><label class="fld plan-new" for="pile-new"><span>${t("plan.newNote")}</span><input id="pile-new" name="pile_new" maxlength="${LIMITS.note}" autocomplete="off" enterkeyhint="done" placeholder="${t("plan.newNotePlaceholder")}" data-label="${t("plan.newNoteField")}"></label><input type="text" name="pile_order" value="${esc(plan.pile.map((n) => n.id).join(","))}" data-label="${t("plan.orderField")}" tabindex="-1" aria-hidden="true" hidden><ul class="plan-notes" data-plan-notes>${plan.pile.map(noteHtml).join("")}</ul><p class="muted plan-none" data-plan-none${plan.pile.length ? " hidden" : ""}>${t("plan.pileEmpty")}</p><template id="plan-note-tpl">${noteHtml({ id: "", text: "" })}</template></aside>`;
}

/** A mini page in the sheets strip: caption, dates, eight slots (filled ones are shaded), «filled of 8». */
function miniHtml(sheet, cur) {
  const stats = sheetStats(sheet),
    cells = sheet.weeks
      .flatMap((w) => w.slots)
      .map((s) => `<i${s.text ? ' class="t"' : ""}></i>`)
      .join("");
  return `<a class="plan-mini${sheet.id === cur ? " cur" : ""}${isStarted(sheet) ? "" : " fresh"}" href="${BASE}?sheet=${esc(sheet.id)}"${sheet.id === cur ? ' aria-current="page"' : ""}><b>${esc(sheet.title || asContent(DEFAULT_TITLE))}</b><span class="muted">${esc(span(sheet) || t("plan.noDates"))}</span><span class="plan-grid8" aria-hidden="true">${cells}</span><span class="muted">${t("plan.miniStats", { filled: stats.filled, of: stats.of, energy: stats.energy })}</span></a>`;
}

const post = (action, inner, cls = "") =>
  `<form method="post" action="${BASE}${action}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;

function stripHtml(plan, sheet) {
  const live = sheetsOf(plan),
    archived = sheetsOf(plan, true),
    at = live.findIndex((s) => s.id === sheet?.id);
  const prev = at > 0 ? live[at - 1] : null,
    next = at >= 0 && at < live.length - 1 ? live[at + 1] : null;
  const arrows = `<span class="plan-arrows">${prev ? `<a class="btn ghost" href="${BASE}?sheet=${esc(prev.id)}" rel="prev">${t("plan.earlier")}</a>` : ""}${next ? `<a class="btn ghost" href="${BASE}?sheet=${esc(next.id)}" rel="next">${t("plan.later")}</a>` : ""}</span>`;
  const add = post("new", `<button type="submit" class="ghost plan-add">${t("plan.newSheet")}</button>`, "plan-addf");
  const rail = `<div class="plan-rail" tabindex="0" role="region" aria-label="${t("plan.railLabel")}">${live.map((s) => miniHtml(s, sheet?.id)).join("")}${add}</div>`;
  const arch = archived.length
    ? `<details class="plan-arch"><summary>${t("plan.archivedN", { count: archived.length })}</summary><ul>${archived.map((s) => `<li><a href="${BASE}?sheet=${esc(s.id)}">${esc(s.title || asContent(DEFAULT_TITLE))}</a> <span class="muted">${esc(span(s) || t("plan.noDates"))}</span> ${post("archive", `<input type="hidden" name="sheet" value="${esc(s.id)}"><input type="hidden" name="archived" value="0"><button type="submit" class="light">${t("plan.unarchive")}</button>`, "plan-inl")}</li>`).join("")}</ul></details>`
    : "";
  const drop =
    sheet && !sheet.archived
      ? post(
          "archive",
          `<input type="hidden" name="sheet" value="${esc(sheet.id)}"><input type="hidden" name="archived" value="1"><button type="submit" class="light">${t("plan.archive")}</button>`,
          "plan-inl",
        )
      : "";
  return `<section class="plan-strip" aria-labelledby="plan-strip-h"><div class="plan-strip-h"><h2 id="plan-strip-h">${t("plan.sheets")} <span class="muted">${live.length}</span></h2>${arrows}</div>${rail}${arch}${drop ? `<div class="plan-drop">${drop}</div>` : ""}</section>`;
}

/** The page. plan — the plan from the store (loadPlan), sheetId — ?sheet=, followers — followers now from truth or null, error — not read. */
export function planPage({ plan, sheetId = "", followers = null, msg = "", error = "" }) {
  const current = "content.plan";
  const head = pageHead({
    title: t("plan.title"),
    lead: t("plan.lead", { budget: BUDGET }),
    dev: t("plan.devHtml", { json: jsonLink("content_plan"), note: esc(planNote()) }),
  });
  if (!plan) return page(t("plan.title"), `${head}${blockError(t("plan.title"), error, BASE)}`, { current, msg });
  const sheet = pickSheet(plan, sheetId),
    stats = sheet ? sheetStats(sheet) : null;
  const paper = sheet
    ? `<section class="plan-sheet card" aria-labelledby="plan-h"><div class="plan-top"><div><p class="plan-eyebrow" id="plan-h">${t("plan.eyebrow")}</p><input class="plan-title" name="title" value="${esc(sheet.title)}" maxlength="${LIMITS.title}" placeholder="${esc(asContent(DEFAULT_TITLE))}" aria-label="${t("plan.titleLabel")}" data-label="${t("plan.titleField")}"></div><div class="plan-meta">${metaHtml(sheet, followers)}</div></div><div class="plan-sub"><span>${t("plan.sub")}</span><span class="plan-legend" aria-label="${t("plan.legendLabel")}"><i class="plan-dot" aria-hidden="true"></i> ${t("plan.legendOne")} <i class="plan-dot on" aria-hidden="true"></i><i class="plan-dot" aria-hidden="true"></i> ${t("plan.legendTwo")}</span></div><div class="plan-weeks">${idx(
        WEEKS,
      )
        .map((w) => weekHtml(sheet, w, stats))
        .join("")}</div></section>`
    : `<section class="plan-sheet card">${empty(t("plan.noSheets"), t("plan.noSheetsText"), null)}${post("new", `<button type="submit">${t("plan.firstSheet")}</button>`)}</section>`;
  // there is no «Save» button: the page script saves by itself (after a pause in editing, on leaving, on following a link); without
  // the script the form is sent by a button under the sheet. The state line — «saving…», «saved», an error in words
  const bar = `<p class="plan-status" role="status" aria-live="polite" data-plan-status></p><noscript><button type="submit">${t("plan.save")}</button></noscript>`;
  const form = `<form class="plan" method="post" action="${BASE}save" data-plan><input type="hidden" name="rev" value="${plan.rev}">${sheet ? `<input type="hidden" name="sheet" value="${esc(sheet.id)}">` : ""}<div class="plan-layout">${paper}${pileHtml(plan)}</div>${bar}</form>`;
  return page(t("plan.title"), `${head}${form}${stripHtml(plan, sheet)}`, {
    current,
    msg,
    head: `<script src="/admin/plan.js" defer></script>`,
  });
}

// ---------- writing: page forms → command content_plan_set ----------

const digits = (v) => String(v ?? "").replace(/[\s ,.]/g, "");
/** The sheet form → input of content_plan_set: weeks, pile (id, text, where to stick) and a new card. What the form lacks does not change. */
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

/** The autosave answer (?json=1): short, without going to the page. The version and the pile with ids are needed by the page so the next
 *  edit starts from the new version; 409 — the plan changed in another window (the page stops autosave and says so), 422 — the edit
 *  was not accepted (the error text is words for Tyoma). */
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

/** POST /admin/content/plan/<save|new|archive>: run the command and return to the page with the result in words (json — answer with the short autosave JSON). */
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
      r.ok ? (off ? t("plan.archived") : t("plan.unarchived")) : r.error,
    );
  }
  return null;
}
