// Единая система «человек команды»: аватарка, чип и «на связи» — одни на Штат, Доску, Архив, Треды и Время (решение Тёмы 26.11.2026:
// «чтобы одни чипы были абсолютно везде, но без перегруза»). Здесь — только логика: цвет по отделу, буквы, состояние и разметка;
// стили `.av` и `.tc` — в `CSS` (html.mjs), чтобы они были на каждой странице админки. Браузерные скрипты (board.js, mention.js)
// разметку из чужих данных не собирают: берут готовые поля `color`, `glyph`, `top`, `state`, `live` из `look()`.
//
// Правила:
//  · форма одна — круг (решение Тёмы 01.12.2026: «скругли аватарки» — рядом с чипами-«пилюлями» квадрат выглядел чужим стилем);
//  · размеры: xs 16 (в строке текста, фильтры) · md 24 (карточки, чипы) · lg 32 (шапка треда, карточка роли в «Штате»);
//  · цвет — отдел, неоновые версии задников подарков Fragment (fragment.com/gifts: от самых дорогих вниз; решение 26.11.2026 —
//    «новый неоновый стиль»); свечение — у md и lg, у xs плоская плитка; админ и CEO — Black у обоих;
//  · буквы — кириллица, две (на xs одна) из имени роли; зелёный, красный и розовый в палитре людей не участвуют:
//    зелёный — «на связи», красный — неизвестная роль и всё, что «горит», розовый — акцент админки.
import { esc } from "./html.mjs";
import { roleHref } from "./nav.mjs";
import { isLive } from "../../shared/org.mjs";
import { t, asContent } from "../../shared/phrases/admin.mjs";
import { markContent } from "../../shared/pseudo.mjs";

/** Цвет отдела по id отдела (отделы живут в базе, `team_depts`; список в коде — только цвета для известных id). */
export const DEPT_TONES = {
  hq: "#c9d1e0", // Штаб — Platinum
  revenue: "#ffc933", // Доход — Pure Gold
  audience: "#e66bff", // Аудитория — Electric Purple
  content: "#5b8cff", // Контент — Neon Blue
  site: "#2fd0ff", // Сайт — Azure Blue
};
/** Те же отделы по названию — на случай, если id в базе завели другими. */
const DEPT_BY_NAME = { штаб: "hq", доход: "revenue", аудитория: "audience", контент: "content", сайт: "site" };
/** Без отдела, новый отдел без цвета, уволенная роль, автор без роли. */
export const NEUTRAL = "#8b949e";
/** Буква на чёрной плитке админа и CEO (сама плитка — градиент Black в CSS). */
export const TOP_LETTER = "#d8dde8";

// Отдельные пары букв там, где имена двух ролей дают одинаковые; проверяет tests/tchip.test.mjs
const GLYPH_OVERRIDES = { "astro-dev": "АС", "senior-dev": "СД" };
const STOP = new Set(["по", "и", "на", "в", "с", "к", "у", "о", "а", "за", "для", "из", "от", "до"]);

/** Две кириллические буквы роли: первые буквы двух первых слов, у одного слова — его первые две. Предлоги и латиница пропускаются. */
export function glyphOf(name, id = "") {
  if (GLYPH_OVERRIDES[id]) return GLYPH_OVERRIDES[id];
  const words = (String(name || "").match(/\p{L}+/gu) || []).filter((w) => !STOP.has(w.toLowerCase()));
  const cyr = words.filter((w) => /^[Ѐ-ӿ]+$/.test(w));
  const pick = cyr.length ? cyr : words;
  if (!pick.length) return "?";
  const [a, b] = pick.map((w) => [...w]);
  return (b ? a[0] + b[0] : a.slice(0, 2).join("")).toUpperCase();
}

// the letters of a name are the name: on a pseudo-locale page they are content (asContent), as the name is
/** The first letter of the letters, marked as they were. */
const firstOf = (glyph) => {
  const bare = String(glyph).replace(/[\u2068\u2069]/g, "");
  return bare === glyph ? [...bare][0] : markContent([...bare][0] ?? "");
};

/** Админ (человек, владелец) и CEO — «верх» штата: одна чёрная плитка у обоих. */
export const isTop = (r) => !!r && (r.kind === "owner" || r.kind === "ceo" || r.id === "admin");

/** Цвет отдела роли; у роли без отдела и у отдела без цвета — нейтральный. */
export function deptTone(r) {
  const dept = DEPT_TONES[r?.dept] || DEPT_TONES[DEPT_BY_NAME[String(r?.dept_name || "").toLowerCase()]];
  return dept || NEUTRAL;
}

/** Как выглядит роль: готовые поля для разметки на сервере и для браузерных скриптов (уходят в cfg/data-mentions). */
export function look(role, now = Date.now()) {
  const top = isTop(role);
  const state = ["planned", "paused", "fired"].includes(role.state) ? role.state : "";
  return {
    id: role.id,
    glyph: asContent(glyphOf(role.name, role.id)),
    color: top ? TOP_LETTER : state === "fired" ? NEUTRAL : deptTone(role),
    top,
    state,
    live: isLive(role, now),
  };
}
/** Автор без роли: Тёма, написавший из браузера, — это админ; подпись без роли (письмо) — серая плитка с буквами имени. */
export const guestLook = (name) => ({
  id: "",
  glyph: asContent(glyphOf(name)),
  color: NEUTRAL,
  top: false,
  state: "",
  live: false,
});
/** Роль есть в записи, но в «Штате» её нет (удалена или id с опечаткой): серая плитка с «?» и красной рамкой. */
export const ghostLook = () => ({
  id: "",
  glyph: "?",
  color: NEUTRAL,
  top: false,
  state: "",
  live: false,
  ghost: true,
});

/** Аватарка. Скрыта от экранных читалок: рядом всегда имя текстом (или подпись у родителя). */
export function av(l, size = "md") {
  const cls = ["av", size, l.top && "top", l.state, l.ghost && "ghost", l.live && "on"].filter(Boolean).join(" ");
  const g = size === "xs" ? firstOf(l.glyph) : l.glyph;
  return `<span class="${cls}" style="--c:${l.color}" aria-hidden="true">${esc(g)}</span>`;
}

/** Чип «аватарка + имя»: нейтральная рамка, цвет — только у кружка; под курсором рамка чипа — цвет отдела роли (--dc, как у узла
 *  «Штата»), а не акцент админки: акцент — для действий, цвет человека — его отдел. tag — span, a или summary; attrs — готовая строка атрибутов (уже экранированная).
 *  Один и тот же блок везде, где названа роль; нажатие открывает быстрый просмотр роли (скрипт оболочки), без скрипта ссылка ведёт на её страницу. */
export function chip(l, label, { tag = "", size = "xs", cls = "", attrs = "" } = {}) {
  // data-role — id роли: по нему чип открывает быстрый просмотр роли (public/admin/assets/admin.js); у гостя и «призрака» его нет
  const known = !!(l.id && !l.ghost && /^[a-z][a-z0-9_-]{1,31}$/.test(l.id));
  const role = known ? ` data-role="${l.id}"` : "";
  // Одна реализация на все страницы (замечание Тёмы 02.12.2026: «чипы какие-то разные, а во „Времени“ вообще не кликабельны»): роль из
  // «Штата» — ссылка на её карточку, если вызывающий не задал свой тег (summary у смены исполнителя) и свой адрес; гость — текстом
  if (!tag) tag = known ? "a" : "span";
  if (tag === "a" && known && !/\shref=/.test(attrs)) attrs = ` href="${roleHref(l.id)}"${attrs}`;
  return `<${tag} class="tc${size === "md" ? " md" : ""}${cls ? ` ${cls}` : ""}"${role}${attrs} style="--dc:${esc(l.color || NEUTRAL)}">${av(l, size)}<span class="tc-n">${esc(label)}</span>${l.live ? `<span class="sr-only"> ${t("team.liveSr")}</span>` : ""}</${tag}>`;
}

/** Look по записи автора: роль из списка, человек без роли — админ, иначе гость; id роли, которой в «Штате» нет, — призрак. */
export function lookForAuthor(n, roles, now = Date.now()) {
  const list = roles || [];
  const r = n.role ? list.find((x) => x.id === n.role) : null;
  if (r) return look(r, now);
  if (n.role && list.length) return ghostLook();
  if (n.human) {
    const me = list.find((x) => x.id === "admin");
    return me ? look(me, now) : { ...guestLook(n.author), top: true, color: TOP_LETTER };
  }
  return guestLook(n.author);
}
