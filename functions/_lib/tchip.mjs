// One system for «a team member»: avatar, chip and «online» — the same on Staff, Board, Archive, Threads and Time, everywhere but
// without overload. Here only the logic: colour by department, letters, state and markup; the `.av` and `.tc` styles are in `CSS`
// (html.mjs) so they are on every admin page. Browser scripts (board.js, mention.js) do not build markup from foreign data: they take
// the ready fields `color`, `glyph`, `top`, `state`, `live` from `look()`.
//
// Rules:
//  · one shape — a circle (next to pill chips a square looked like a foreign style);
//  · sizes: xs 16 (in a text line, filters) · md 24 (cards, chips) · lg 32 (thread header, role card in staff);
//  · colour — the department, neon versions of Fragment gift backdrops (fragment.com/gifts: from the most expensive down); glow on md
//    and lg, xs is a flat tile; admin and CEO — Black for both;
//  · letters — Cyrillic, two (one on xs) from the role name; green, red and pink are not in the people palette:
//    green — «online», red — an unknown role and everything «on fire», pink — the admin accent.
import { esc } from "./html.mjs";
import { roleHref } from "./nav.mjs";
import { isLive } from "../../shared/org.mjs";
import { t, asContent } from "../../shared/phrases/admin.mjs";
import { markContent } from "../../shared/pseudo.mjs";

/** Department colour by department id (departments live in the database, `team_depts`; the list in code is only colours for known ids). */
export const DEPT_TONES = {
  hq: "#c9d1e0", // HQ — Platinum
  revenue: "#ffc933", // Revenue — Pure Gold
  audience: "#e66bff", // Audience — Electric Purple
  content: "#5b8cff", // Content — Neon Blue
  site: "#2fd0ff", // Site — Azure Blue
};
/** The same departments by name — in case the ids in the database were set differently. */
const DEPT_BY_NAME = { штаб: "hq", доход: "revenue", аудитория: "audience", контент: "content", сайт: "site" };
/** No department, a new department without a colour, a fired role, an author without a role. */
export const NEUTRAL = "#8b949e";
/** The letter on the black tile of admin and CEO (the tile itself is the Black gradient in CSS). */
export const TOP_LETTER = "#d8dde8";

// Separate letter pairs where the names of two roles give the same ones; checked by tests/tchip.test.mjs
const GLYPH_OVERRIDES = { "astro-dev": "АС", "senior-dev": "СД" };
const STOP = new Set(["по", "и", "на", "в", "с", "к", "у", "о", "а", "за", "для", "из", "от", "до"]);

/** Two Cyrillic letters of a role: the first letters of the first two words, for one word its first two. Prepositions and Latin letters are skipped. */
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

/** Admin (a human, the owner) and CEO are the «top» of staff: one black tile for both. */
export const isTop = (r) => !!r && (r.kind === "owner" || r.kind === "ceo" || r.id === "admin");

/** The role's department colour; neutral for a role without a department and a department without a colour. */
export function deptTone(r) {
  const dept = DEPT_TONES[r?.dept] || DEPT_TONES[DEPT_BY_NAME[String(r?.dept_name || "").toLowerCase()]];
  return dept || NEUTRAL;
}

/** How a role looks: ready fields for server markup and for browser scripts (they go into cfg/data-mentions). */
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
/** An author without a role: Tyoma writing from the browser is admin; a signature without a role (mail) — a grey tile with the name's letters. */
export const guestLook = (name) => ({
  id: "",
  glyph: asContent(glyphOf(name)),
  color: NEUTRAL,
  top: false,
  state: "",
  live: false,
});
/** A role is in the record but not in staff (deleted or a mistyped id): a grey tile with «?» and a red border. */
export const ghostLook = () => ({
  id: "",
  glyph: "?",
  color: NEUTRAL,
  top: false,
  state: "",
  live: false,
  ghost: true,
});

/** Avatar. Hidden from screen readers: the name is always next to it as text (or a label on the parent). */
export function av(l, size = "md") {
  const cls = ["av", size, l.top && "top", l.state, l.ghost && "ghost", l.live && "on"].filter(Boolean).join(" ");
  const g = size === "xs" ? firstOf(l.glyph) : l.glyph;
  return `<span class="${cls}" style="--c:${l.color}" aria-hidden="true">${esc(g)}</span>`;
}

/** An «avatar + name» chip: neutral border, colour only on the circle; under the cursor the chip border takes the role's department
 *  colour (--dc, like a staff node), not the admin accent: the accent is for actions, a person's colour is their department. tag —
 *  span, a or summary; attrs — a ready attribute string (already escaped). The same block wherever a role is named; a press opens the
 *  role quick view (shell script), without a script the link leads to its page. */
export function chip(l, label, { tag = "", size = "xs", cls = "", attrs = "" } = {}) {
  // data-role — the role id: the chip opens the role quick view by it (public/admin/assets/admin.js); a guest and a «ghost» have none
  const known = !!(l.id && !l.ghost && /^[a-z][a-z0-9_-]{1,31}$/.test(l.id));
  const role = known ? ` data-role="${l.id}"` : "";
  // One implementation for all pages: a role from staff is a link to its card unless the caller set its own tag (summary for changing
  // the assignee) and its own address; a guest is text
  if (!tag) tag = known ? "a" : "span";
  if (tag === "a" && known && !/\shref=/.test(attrs)) attrs = ` href="${roleHref(l.id)}"${attrs}`;
  return `<${tag} class="tc${size === "md" ? " md" : ""}${cls ? ` ${cls}` : ""}"${role}${attrs} style="--dc:${esc(l.color || NEUTRAL)}">${av(l, size)}<span class="tc-n">${esc(label)}</span>${l.live ? `<span class="sr-only"> ${t("team.liveSr")}</span>` : ""}</${tag}>`;
}

/** Look by an author record: a role from the list, a human without a role — admin, otherwise a guest; an id of a role not in staff — a ghost. */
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
