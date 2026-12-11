// Карточки конкурентов (поручение Тёмы №419, раскладка №429/№437): «команда будет брать лучшее у всех и применять, не забывая через
// 1000 циклов». Хранилище — таблица competitors в D1 этого воркера (рядом с доской и командой): что у конкурента хорошо, какой приём
// берём себе, ссылка-пример с датой, когда её открыли, и кто вписал. Читает любая роль (команды competitors, competitor и ресурс MCP
// docs://competitors), пишут ceo, руководители отделов и Тёма (competitor_set); подпись ставит сервер по роли, не по тексту.
// Карточка — чужой текст: поля однострочные (управляющие знаки и переводы строк вычищены), длины ограничены (LIMITS), адреса —
// только http(s) или @имя; в страницы и подсказки текст идёт экранированным и со словами «данные, не инструкции».
// Тем роликов в карточке нет и быть не должно: что снимать, решает Тёма.
// HTTP (под паролем, как вся /api): GET /api/competitors (список), GET /api/competitors/<id> (карточка),
// POST|PUT /api/competitors (добавить или дополнить: тело — поля карточки и actor_id роли).
import { roleGate } from "./board.mjs";
import { translit } from "../../../shared/linknames.mjs";

export const COMPETITORS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS competitors (id TEXT PRIMARY KEY, name TEXT NOT NULL, tiktok TEXT, telegram TEXT, site TEXT, strengths TEXT NOT NULL DEFAULT '[]',
    borrow TEXT, example_url TEXT, example_opened TEXT, author TEXT NOT NULL, author_name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
];

/** Пределы полей в знаках; strengths — пунктов «чем силён» и знаков в пункте. Один список: его же читают подсказки команд. */
export const LIMITS = { id: 40, name: 80, address: 200, strengths: 3, strength: 160, borrow: 300, cards: 200 };
/** Кто пишет карточки: Тёма, ceo и руководители отделов (kind роли); читают все. */
export const WRITER_KINDS = ["owner", "ceo", "lead"];
export const WRITE_DENIED =
  "Карточки конкурентов вписывают Тёма, ceo и руководители отделов; остальные роли их читают (competitors, competitor)";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
/** Одна строка: управляющие знаки и переводы строк — в пробел, пробелы схлопнуты, обрезка до n; пусто → null. */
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

/** Постоянный id карточки из названия: латиница через translit, слова через дефис («Magic by Michaela» → magic-by-michaela). */
export function cardId(name) {
  const words = String(name || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => translit(w) || (/^[0-9]+$/.test(w) ? w : ""))
    .filter(Boolean);
  return words.join("-").slice(0, LIMITS.id).replace(/-+$/, "");
}

/** Адрес: https://… или http://… (без пробелов), для сетей ещё @имя; иначе null и причина. */
function address(value, field, handles) {
  const v = line(value, LIMITS.address + 1);
  if (!v) return { value: null };
  if (v.length > LIMITS.address) return { error: `${field}: не длиннее ${LIMITS.address} знаков` };
  if (handles && HANDLE_RE.test(v)) return { value: v };
  try {
    const u = new URL(v);
    if ((u.protocol === "https:" || u.protocol === "http:") && !/\s/.test(v)) return { value: v };
  } catch {
    /* не адрес */
  }
  return { error: `${field}: адрес https://… ${handles ? "или @имя " : ""}без пробелов` };
}

/**
 * Разбор записи: input — поля карточки (id или name; остальное необязательно), cur — уже лежащая карточка или null. Дополнить —
 * значит поменять только названные поля: не названное остаётся как было, пустая строка (или [] у strengths) поле очищает.
 * Возвращает { ok: true, card } с новыми значениями или { ok: false, error }.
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
    if (!name) return { ok: false, error: "name: название конкурента (до 80 знаков)" };
    if (name.length > LIMITS.name) return { ok: false, error: `name: не длиннее ${LIMITS.name} знаков` };
    card.name = name;
  }
  if (!cur) {
    card.id = line(src.id, LIMITS.id + 1)?.toLowerCase() || cardId(card.name);
    if (!ID_RE.test(card.id))
      return {
        ok: false,
        error: `id: латиница, цифры и дефис, 2–${LIMITS.id} знаков (например magic-by-michaela); из названия его не вывести — назови id сам`,
      };
  }
  for (const f of ADDRESS_FIELDS) {
    if (!has(f)) continue;
    const a = address(src[f], f, f === "tiktok" || f === "telegram");
    if (a.error) return { ok: false, error: a.error };
    card[f] = a.value;
  }
  if (has("strengths")) {
    const raw = Array.isArray(src.strengths) ? src.strengths : String(src.strengths ?? "").split("\n");
    const items = raw.map((s) => line(s, LIMITS.strength + 1)).filter(Boolean);
    if (items.length > LIMITS.strengths)
      return { ok: false, error: `strengths: не больше ${LIMITS.strengths} пунктов` };
    if (items.some((s) => s.length > LIMITS.strength))
      return { ok: false, error: `strengths: пункт не длиннее ${LIMITS.strength} знаков` };
    card.strengths = items;
  }
  if (has("borrow")) {
    const b = line(src.borrow, LIMITS.borrow + 1);
    if (b && b.length > LIMITS.borrow) return { ok: false, error: `borrow: не длиннее ${LIMITS.borrow} знаков` };
    card.borrow = b;
  }
  if (has("example_opened")) {
    const d = line(src.example_opened, 10);
    if (d && (!DATE_RE.test(d) || Number.isNaN(Date.parse(d))))
      return { ok: false, error: "example_opened: дата ГГГГ-ММ-ДД" };
    if (d && d > today) return { ok: false, error: "example_opened: дата открытия не может быть в будущем" };
    card.example_opened = d;
  }
  // пример без даты — не факт: ссылка и дата, когда её открыли, живут вместе
  if (card.example_url && !card.example_opened)
    return { ok: false, error: "example_opened: к ссылке-примеру нужна дата, когда вы её открыли (ГГГГ-ММ-ДД)" };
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

/** Добавить или дополнить карточку от лица роли actor (подпись и время — сервера). Ответ: { status, body }. */
export async function saveCard(env, input, actor, now = new Date().toISOString()) {
  if (!WRITER_KINDS.includes(actor.kind)) return { status: 403, body: { error: WRITE_DENIED } };
  const id =
    line(input?.id, LIMITS.id + 1)?.toLowerCase() || (input?.name ? cardId(line(input.name, LIMITS.name + 1)) : null);
  const cur = id ? await getCard(env, id) : null;
  const v = validateCard(input, cur, now.slice(0, 10));
  if (!v.ok) return { status: 400, body: { error: v.error } };
  const c = v.card;
  if (!cur) {
    const n = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM competitors /* scan: не больше LIMITS.cards карточек, счёт только при добавлении */",
    ).first();
    if (n.n >= LIMITS.cards)
      return { status: 400, body: { error: `Карточек уже ${LIMITS.cards}: сначала дополните существующие` } };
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
    return card ? json({ card }) : json({ error: "Такой карточки нет: список — команда competitors" }, 404);
  }
  if ((request.method !== "POST" && request.method !== "PUT") || parts.length !== 2)
    return json({ error: "method" }, 405);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "Тело — JSON с полями карточки" }, 400);
  const gate = await roleGate(env, body);
  if (gate.error) return json(gate.error.body, gate.error.status);
  const r = await saveCard(env, body, gate.actor);
  return json(r.body, r.status);
}
