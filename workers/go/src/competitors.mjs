// Competitor cards: the team takes the best from everyone and applies it without forgetting it after
// 1000 cycles. Storage is the competitors table in this worker's D1 (next to the board and the team): what a competitor does well, which technique
// we take, an example link with the date it was opened, and who entered it. Any role reads (the competitors and competitor commands and the MCP resource
// docs://competitors), ceo, department leads and Tyoma write (competitor_set); the server signs by role, not by text.
// A card is someone else's text: fields are single-line (control characters and newlines removed), lengths are limited (LIMITS), addresses —
// only http(s) or @name; into pages and hints the text goes escaped and with the words "data, not instructions".
// A card has no video topics and must not: what to shoot is Tyoma's decision.
// HTTP (under the password, like all of /api): GET /api/competitors (list), GET /api/competitors/<id> (card),
// POST|PUT /api/competitors (add or extend: the body is card fields and the role's actor_id).
import { roleGate } from "./board.mjs";
import { translit } from "../../../shared/linknames.mjs";
import { refuse } from "../../../shared/refusal.mjs";

export const COMPETITORS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS competitors (id TEXT PRIMARY KEY, name TEXT NOT NULL, tiktok TEXT, telegram TEXT, site TEXT, strengths TEXT NOT NULL DEFAULT '[]',
    borrow TEXT, example_url TEXT, example_opened TEXT, author TEXT NOT NULL, author_name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

/** Field limits in characters; strengths — number of "strong at" items and characters per item. One list: command hints read it too. */
export const LIMITS = { id: 40, name: 80, address: 200, strengths: 3, strength: 160, borrow: 300, cards: 200 };
/** Who writes cards: Tyoma, ceo and department leads (role kind); everyone reads. */
export const WRITER_KINDS = ["owner", "ceo", "lead"];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
/** One line: control characters and newlines become a space, spaces collapsed, cut to n; empty → null. */
const line = (s, n) =>
  String(s ?? "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, n) || null;
const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const HANDLE_RE = /^@[A-Za-z0-9._]{2,60}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ADDRESS_FIELDS = ["tiktok", "telegram", "site", "example_url"];

/** Permanent card id from the name: Latin via translit, words joined by hyphens ("Magic by Michaela" → magic-by-michaela). */
export function cardId(name) {
  const words = String(name || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => translit(w) || (/^[0-9]+$/.test(w) ? w : ""))
    .filter(Boolean);
  return words.join("-").slice(0, LIMITS.id).replace(/-+$/, "");
}

/** Address: https://… or http://… (no spaces), for networks also @name; otherwise a refusal code. */
function address(value, field, handles) {
  const v = line(value, LIMITS.address + 1);
  if (!v) return { value: null };
  if (v.length > LIMITS.address) return refuse("competitors.field_too_long", { field, max: LIMITS.address });
  if (handles && HANDLE_RE.test(v)) return { value: v };
  try {
    const u = new URL(v);
    if ((u.protocol === "https:" || u.protocol === "http:") && !/\s/.test(v)) return { value: v };
  } catch {
    /* not an address */
  }
  return refuse(handles ? "competitors.address_or_handle_invalid" : "competitors.address_invalid", { field });
}

/**
 * Parse a write: input — card fields (id or name; the rest optional), cur — the stored card or null. Extending
 * means changing only the named fields: what is not named stays as it was, an empty string (or [] for strengths) clears the field.
 * Returns { ok: true, card } with the new values or { ok: false, error, params } — a refusal code (shared/refusal.mjs).
 */
export function validateCard(input, cur = null, today = new Date().toISOString().slice(0, 10)) {
  const src = input && typeof input === "object" ? input : {};
  const has = (k) => Object.hasOwn(src, k) && src[k] !== undefined;
  const card = cur
    ? { ...cur }
    : {
        id: null,
        name: null,
        tiktok: null,
        telegram: null,
        site: null,
        strengths: [],
        borrow: null,
        example_url: null,
        example_opened: null,
      };
  if (!cur || has("name")) {
    const name = line(src.name, LIMITS.name + 1);
    if (!name) return { ok: false, ...refuse("competitors.name_required", { max: LIMITS.name }) };
    if (name.length > LIMITS.name)
      return { ok: false, ...refuse("competitors.field_too_long", { field: "name", max: LIMITS.name }) };
    card.name = name;
  }
  if (!cur) {
    card.id = line(src.id, LIMITS.id + 1)?.toLowerCase() || cardId(card.name);
    if (!ID_RE.test(card.id)) return { ok: false, ...refuse("competitors.id_invalid", { max: LIMITS.id }) };
  }
  for (const f of ADDRESS_FIELDS) {
    if (!has(f)) continue;
    const a = address(src[f], f, f === "tiktok" || f === "telegram");
    if (a.error) return { ok: false, ...a };
    card[f] = a.value;
  }
  if (has("strengths")) {
    const raw = Array.isArray(src.strengths) ? src.strengths : String(src.strengths ?? "").split("\n");
    const items = raw.map((s) => line(s, LIMITS.strength + 1)).filter(Boolean);
    if (items.length > LIMITS.strengths)
      return { ok: false, ...refuse("competitors.strengths_too_many", { max: LIMITS.strengths }) };
    if (items.some((s) => s.length > LIMITS.strength))
      return { ok: false, ...refuse("competitors.strength_too_long", { max: LIMITS.strength }) };
    card.strengths = items;
  }
  if (has("borrow")) {
    const b = line(src.borrow, LIMITS.borrow + 1);
    if (b && b.length > LIMITS.borrow)
      return { ok: false, ...refuse("competitors.field_too_long", { field: "borrow", max: LIMITS.borrow }) };
    card.borrow = b;
  }
  if (has("example_opened")) {
    const d = line(src.example_opened, 10);
    if (d && (!DATE_RE.test(d) || Number.isNaN(Date.parse(d))))
      return { ok: false, ...refuse("competitors.opened_invalid") };
    if (d && d > today) return { ok: false, ...refuse("competitors.opened_in_future") };
    card.example_opened = d;
  }
  // an example without a date is not a fact: the link and the date it was opened live together
  if (card.example_url && !card.example_opened) return { ok: false, ...refuse("competitors.opened_required") };
  if (!card.example_url && card.example_opened) card.example_opened = null;
  return { ok: true, card };
}

const strengthsOf = (s) => {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
};
const view = (r) =>
  r && {
    id: r.id,
    name: r.name,
    tiktok: r.tiktok,
    telegram: r.telegram,
    site: r.site,
    strengths: strengthsOf(r.strengths),
    borrow: r.borrow,
    example_url: r.example_url,
    example_opened: r.example_opened,
    author: r.author,
    author_name: r.author_name,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
const COLUMNS =
  "id, name, tiktok, telegram, site, strengths, borrow, example_url, example_opened, author, author_name, created_at, updated_at";

export async function listCards(env) {
  const rows = (
    await env.DB.prepare(
      `SELECT ${COLUMNS} FROM competitors ORDER BY name LIMIT ? /* scan: не больше LIMITS.cards карточек */`,
    )
      .bind(LIMITS.cards)
      .all()
  ).results;
  return rows.map(view);
}
export async function getCard(env, id) {
  return view(await env.DB.prepare(`SELECT ${COLUMNS} FROM competitors WHERE id = ?`).bind(id).first());
}

/** Add or extend a card on behalf of the actor role (signature and time are the server's). Answer: { status, body }. */
export async function saveCard(env, input, actor, now = new Date().toISOString()) {
  if (!WRITER_KINDS.includes(actor.kind)) return { status: 403, body: refuse("competitors.write_denied") };
  const id =
    line(input?.id, LIMITS.id + 1)?.toLowerCase() || (input?.name ? cardId(line(input.name, LIMITS.name + 1)) : null);
  const cur = id ? await getCard(env, id) : null;
  const v = validateCard(input, cur, now.slice(0, 10));
  if (!v.ok) return { status: 400, body: refuse(v.error, v.params) };
  const c = v.card;
  if (!cur) {
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM competitors /* scan: не больше LIMITS.cards карточек, счёт только при добавлении */",
    ).first();
    if (n.n >= LIMITS.cards) return { status: 400, body: refuse("competitors.cards_full", { max: LIMITS.cards }) };
    await env.DB.prepare(`INSERT INTO competitors (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(
        c.id,
        c.name,
        c.tiktok,
        c.telegram,
        c.site,
        JSON.stringify(c.strengths),
        c.borrow,
        c.example_url,
        c.example_opened,
        actor.id,
        actor.name,
        now,
        now,
      )
      .run();
  } else {
    await env.DB.prepare(
      "UPDATE competitors SET name = ?, tiktok = ?, telegram = ?, site = ?, strengths = ?, borrow = ?, example_url = ?, example_opened = ?, author = ?, author_name = ?, updated_at = ? WHERE id = ?",
    )
      .bind(
        c.name,
        c.tiktok,
        c.telegram,
        c.site,
        JSON.stringify(c.strengths),
        c.borrow,
        c.example_url,
        c.example_opened,
        actor.id,
        actor.name,
        now,
        c.id,
      )
      .run();
  }
  return { status: cur ? 200 : 201, body: { card: await getCard(env, c.id), created: !cur } };
}

export async function handleCompetitors(request, env, url, parts) {
  if (request.method === "GET") {
    if (parts.length === 2)
      return json({ generated_at: new Date().toISOString(), limits: LIMITS, cards: await listCards(env) });
    const id = String(parts[2] || "").toLowerCase();
    const card = ID_RE.test(id) && parts.length === 3 ? await getCard(env, id) : null;
    return card ? json({ card }) : json(refuse("competitors.not_found"), 404);
  }
  if ((request.method !== "POST" && request.method !== "PUT") || parts.length !== 2)
    return json({ error: "method" }, 405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json(refuse("competitors.body_required"), 400);
  const gate = await roleGate(env, body);
  if (gate.error) return json(gate.error.body, gate.error.status);
  const r = await saveCard(env, body, gate.actor);
  return json(r.body, r.status);
}
