// Входящие с машин (просьба Тёмы 26.11.2026, №170): общий канал NAS → сайт. Раньше каждый новый вид данных с NAS (итог
// редактора канала, каталог эмодзи) требовал новых строк в minion2.conf и закрепления нового коммита nas-update руками Тёмы.
// Теперь контейнер кладёт <вид>.json в свою папку outbox, nas-update (root, ключ сайта у него) пересылает файл, когда меняется
// его смысл, на PUT /admin/versions/<project>/<вид>, а здесь сообщение ложится по виду: последнее плюс короткая история.
// Новый вид сообщения = строка в INBOX_KINDS (PR в этот репозиторий) и запись файла в контейнере (PR в minion2) — без правки
// conf и nas-update. Неизвестный вид — 422 и строка в журнал воркера: отправитель видит отказ в своём логе, мы — в Workers Logs.

/** Разрешённые виды: о чём сообщение и сколько последних хранить. Имя вида — ^[a-z0-9-]{1,32}$, как файл <вид>.json в outbox. */
export const INBOX_KINDS = {
  "tgedit-report": {
    about: "итог редактора канала minion2 (tgedit_report.json): какие пакеты /tgedit.json движок прошёл и что в них применено, пропущено, упало",
    history: 50,
  },
};
export const KIND_RE = /^[a-z0-9-]{1,32}$/;
const PROJECT_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
/** Предел тела в знаках JSON.stringify (единицы UTF-16) — столько же проверяет nas-update до отправки (report.py, OUTBOX_LIMIT). */
export const BODY_LIMIT = 16000;
export const BODY_VERSION = 1;

export const INBOX_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, project TEXT NOT NULL, host TEXT,
    body TEXT NOT NULL, sent_at TEXT, received_at TEXT NOT NULL, client_ip TEXT)`,
  "CREATE INDEX IF NOT EXISTS inbox_kind ON inbox (kind, id)",
];

const json = (data, status = 200) => new Response(JSON.stringify(data, null, 1), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const line = (s, n) => String(s ?? "").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim().slice(0, n) || null;
const isoOrNull = (v) => { const t = Date.parse(v ?? ""); return Number.isNaN(t) ? null : new Date(t).toISOString(); };
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Разбор входящего { host, sent_at, body }: { ok: true, message } или { ok: false, status, error } (422 — вид не разрешён). */
export function validateMessage(input, project, kind) {
  const p = String(project ?? "").toLowerCase();
  if (!PROJECT_RE.test(p)) return { ok: false, status: 400, error: "project: буквы, цифры, точка, дефис, подчёркивание, до 40 символов" };
  if (!KIND_RE.test(String(kind ?? ""))) return { ok: false, status: 400, error: "вид: строчные латинские буквы, цифры и дефис, до 32 знаков" };
  if (!Object.hasOwn(INBOX_KINDS, kind)) return { ok: false, status: 422, error: `вид ${kind} сайт не принимает: разрешены ${Object.keys(INBOX_KINDS).join(", ")} (новый вид — PR в сайт, INBOX_KINDS)` };
  const src = isPlainObject(input) ? input : {};
  if (!isPlainObject(src.body)) return { ok: false, status: 400, error: "body: объект JSON — содержимое файла <вид>.json" };
  if (src.body.v !== BODY_VERSION) return { ok: false, status: 400, error: `body.v: ${BODY_VERSION}` };
  const body = JSON.stringify(src.body);
  if (body.length > BODY_LIMIT) return { ok: false, status: 413, error: `body: ${body.length} знаков, можно до ${BODY_LIMIT}` };
  return { ok: true, message: { kind, project: p, host: line(src.host, 60), body, sent_at: isoOrNull(src.sent_at) } };
}

const row = (r) => r && ({ id: r.id, kind: r.kind, project: r.project, host: r.host, body: JSON.parse(r.body), sent_at: r.sent_at, received_at: r.received_at });

/** Запись сообщения и обрезка истории вида до INBOX_KINDS[kind].history (по kind — индекс inbox_kind). */
export async function recordMessage(env, m, clientIp = null) {
  const received_at = new Date().toISOString();
  const saved = await env.DB.prepare(
    "INSERT INTO inbox (kind, project, host, body, sent_at, received_at, client_ip) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING id",
  ).bind(m.kind, m.project, m.host, m.body, m.sent_at, received_at, clientIp).first();
  const keep = INBOX_KINDS[m.kind].history;
  await env.DB.prepare(`DELETE FROM inbox WHERE kind = ?1 AND id <= (SELECT id FROM inbox WHERE kind = ?1 ORDER BY id DESC LIMIT 1 OFFSET ${keep})`).bind(m.kind).run();
  return { id: saved.id, kind: m.kind, project: m.project, host: m.host, sent_at: m.sent_at, received_at, size: m.body.length };
}

export async function messageHistory(env, kind, limit) {
  const n = Math.min(Math.max(Number(limit) || 20, 1), INBOX_KINDS[kind].history);
  return (await env.DB.prepare("SELECT * FROM inbox WHERE kind = ?1 ORDER BY id DESC LIMIT ?2").bind(kind, n).all()).results.map(row);
}

/** Все разрешённые виды с последним сообщением каждого (виды из кода, поэтому запросов столько, сколько видов, и каждый по индексу). */
export async function latestMessages(env) {
  return Promise.all(Object.entries(INBOX_KINDS).map(async ([kind, k]) => ({ kind, about: k.about, history: k.history, latest: (await messageHistory(env, kind, 1))[0] ?? null })));
}

/** Маршруты /api/inbox*: GET /api/inbox — виды и последнее; GET /api/inbox/<вид>?limit= — история; PUT|POST /api/inbox/<project>/<вид> — запись.
 *  Доступ проверил вызывающий (api() воркера). */
export async function handleInbox(request, env, url, parts) {
  if (request.method === "GET") {
    if (parts.length === 2) return json({ generated_at: new Date().toISOString(), body_limit: BODY_LIMIT, kinds: await latestMessages(env) });
    const kind = parts[2];
    if (parts.length !== 3 || !Object.hasOwn(INBOX_KINDS, kind)) return json({ error: `вид: один из ${Object.keys(INBOX_KINDS).join(", ")}` }, 404);
    return json({ kind, history: await messageHistory(env, kind, url.searchParams.get("limit")) });
  }
  if (request.method !== "PUT" && request.method !== "POST") return json({ error: "method" }, 405);
  if (parts.length !== 4) return json({ error: "PUT /api/inbox/<project>/<вид>" }, 400);
  const v = validateMessage(await request.json().catch(() => null), parts[2], parts[3]);
  if (!v.ok) {
    if (v.status === 422) console.warn(`go: inbox: отвергнут неизвестный вид ${parts[3]} от ${String(parts[2]).slice(0, 40)}`);
    return json({ error: v.error }, v.status);
  }
  return json({ ok: true, message: await recordMessage(env, v.message, request.headers.get("cf-connecting-ip")) }, 201);
}
