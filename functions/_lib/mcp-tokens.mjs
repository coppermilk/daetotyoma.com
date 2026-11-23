// Кто стучится в MCP (решения Тёмы 21.11 и 23.11.2026). Два входа, оба дают роль из команды (workers/go/src/team.mjs):
//  1) токен роли — выдаётся при найме в админке («Команда» → «Нанять»), хранится в D1 хэшем, гаснет при увольнении; подпись на
//     доске — имя роли, права — по виду роли (lead принимает работу, ceo ставит задачи тимлиду и т. д.); пауза роли запирает запись;
//  2) запасной вход — секрет проекта Pages MCP_TOKENS: «имя=токен:право» через «;» или перевод строки. Имя записи — подпись роли
//     («директор» → роль director), безымянная запись («токен:right») — только чтение без роли. Новые роли сюда не добавляются:
//     найм не трогает секреты Cloudflare.
// Один агент не подпишется другим: имя и права берутся с сервера, author / by из запроса не действуют.
import { safeEqual } from "./html.mjs";

// «имя=токен»: имя без «=», токен не начинается с «=». Так base64-токен с «=» на конце, записанный без имени, остаётся токеном.
const NAMED = /^([^=]+?)\s*=\s*([^=\s]\S*)$/;
const cleanName = (s) => [...String(s).replace(/\s+/g, " ").trim()].slice(0, 60).join("");

/** MCP_TOKENS → [{ token, right: "read" | "write", name: string | null }] в порядке записи (порядок ни на что не влияет). */
export function parseTokens(raw) {
  const out = [];
  for (const part of String(raw || "").split(/[;\n]/)) {
    const [left = "", scope = ""] = part.split(":").map((x) => x.trim());
    if (!left) continue;
    const m = left.match(NAMED);
    out.push({ token: m ? m[2] : left, right: scope === "write" ? "write" : "read", name: m ? cleanName(m[1]) || null : null });
  }
  return out;
}

/** Заголовок Authorization: Bearer <токен> → запись MCP_TOKENS { right, name } или null. Сравнение — с каждой записью и за постоянное время. */
export function whoIs(raw, header) {
  const m = String(header || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  let found = null;
  for (const t of parseTokens(raw)) if (safeEqual(m[1], t.token)) found = { right: t.right, name: t.name };
  return found;
}

/** Владелец — Тёма под паролем админки: роль без токена, может всё. */
export const OWNER = { id: "admin", name: "админ", kind: "owner", state: "active", right: "write" };

const cache = new Map(); // ключ → { at, who }; роль живёт в изоляте минуту, чтобы не ходить к воркеру на каждое сообщение
const TTL = 60_000;

/**
 * Кто за токеном: { id, name, kind, state, right, legacy } или null. Сначала MCP_TOKENS (без запроса к воркеру имя и право известны,
 * роль по имени спрашивается у воркера), иначе — токен роли через POST /api/team/whois. callGo(path, init) — вызов воркера go под
 * паролем админки (context().callGo). Уволенная роль — null (токен погашен); пауза — right "read" (писать нельзя, читать можно).
 */
export async function resolveRole(env, callGo, header) {
  const m = String(header || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  const legacy = whoIs(env.MCP_TOKENS, header);
  const key = legacy ? `name:${legacy.name || ""}:${legacy.right}` : `token:${m[1]}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.who;
  let who = null;
  if (legacy) {
    const role = legacy.name ? await askRole(callGo, { name: legacy.name }) : null;
    // Именованная запись без роли в команде пишет не может (на доске анонимов нет), безымянная — только читает
    who = role ? { ...role, right: legacy.right, legacy: true } : { id: null, name: legacy.name, kind: legacy.name ? "unknown" : "reader", state: "active", right: legacy.name ? legacy.right : "read", legacy: true };
  } else {
    const role = await askRole(callGo, { token: m[1] });
    who = role ? { ...role, right: "write", legacy: false } : null;
  }
  if (who && who.state === "paused") who = { ...who, right: "read" };
  cache.set(key, { at: Date.now(), who });
  return who;
}
async function askRole(callGo, body) {
  const r = await callGo("/api/team/whois", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const role = r?.ok && r.data?.role ? r.data.role : null;
  return role ? { id: role.id, name: role.name, kind: role.kind, state: role.state, pause_note: role.pause_note ?? null } : null;
}
/** Сбросить кэш ролей (после найма, паузы, увольнения в этом же изоляте). */
export const forgetRoles = () => cache.clear();

/** Принимать и отклонять задачи, убирать в архив: тимлид и владелец. Задачи самого тимлида принимает ceo (проверяет воркер). */
export const canReview = (who) => !!who && (who.kind === "lead" || who.kind === "owner");
