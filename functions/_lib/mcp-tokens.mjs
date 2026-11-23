// Кто стучится в MCP (решения Тёмы 21.11 и 23.11.2026). Вход один — токен роли из команды (workers/go/src/team.mjs): выдаётся при
// найме в админке («Команда» → «Нанять»), хранится в D1 хэшем, гаснет при увольнении; подпись на доске — имя роли, права — по виду
// роли (lead принимает работу, ceo ставит задачи тимлиду и т. д.); пауза роли запирает запись. Запасной вход по секрету MCP_TOKENS
// убран (решение Тёмы 23.11.2026). Один агент не подпишется другим: имя и права берутся с сервера, author / by из запроса не действуют.

/** Владелец — Тёма под паролем админки: роль без токена, может всё. */
export const OWNER = { id: "admin", name: "админ", kind: "owner", state: "active", right: "write" };

const cache = new Map(); // ключ → { at, who }; роль живёт в изоляте минуту, чтобы не ходить к воркеру на каждое сообщение
const TTL = 60_000;

/**
 * Кто за токеном: { id, name, kind, state, right } или null — роль по токену через POST /api/team/whois. callGo(path, init) — вызов
 * воркера go под паролем админки (context().callGo). Уволенная роль — null (токен погашен); пауза — right "read" (писать нельзя).
 */
export async function resolveRole(env, callGo, header) {
  const m = String(header || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  const key = m[1];
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.who;
  const role = await askRole(callGo, { token: m[1] });
  let who = role ? { ...role, right: "write" } : null;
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
