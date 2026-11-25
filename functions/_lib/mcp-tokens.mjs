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
/** Токен из заголовка Authorization: «Bearer <токен>», терпимо к хвостовым пробелам и случайному второму «Bearer» (так бывает, когда
 *  в секрет окружения вписали значение вместе со словом). null — заголовка нет или он не Bearer (например Basic — пароль админки). */
export function bearerOf(header) {
  const m = String(header || "").trim().match(/^Bearer\s+(?:Bearer\s+)?(\S+)\s*$/i);
  return m ? m[1] : null;
}
/** Почему вход не удался — для текста 401. Чужому ничего лишнего: роли не называются. Облачная сессия агента подменяет Authorization
 *  секретом окружения, так что этот текст — единственное, по чему агент поймёт, что в окружении лежит не то (24.11.2026). */
export const REFUSALS = {
  not_bearer: "Нужен токен роли: заголовок Authorization: Bearer <токен>. Пришёл не Bearer (например Basic — это пароль админки, MCP его не принимает): секрет окружения для daetotyoma.com должен быть типа Bearer, значение — только токен, без слова Bearer и пробелов",
  unknown_token: "Токен роли не найден: роль уволена или ей выдан новый токен («новый токен» в «Штате» гасит старый, копировать его нужно один раз). Проверьте значение секрета окружения; в «Штате» видно, когда роль входила по токену в последний раз",
};
export const refusalOf = (header) => (bearerOf(header) ? REFUSALS.unknown_token : REFUSALS.not_bearer);

export async function resolveRole(env, callGo, header) {
  const token = bearerOf(header);
  if (!token) return null;
  const key = token;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.who;
  const role = await askRole(callGo, { token });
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

/** Флаг canReview контекста MCP: тимлид и владелец (архив — отдельное правило руководства, shared/org.mjs → mayArchive). Задачи самого тимлида принимает ceo или поставивший их руководитель (проверяет воркер). */
export const canReview = (who) => !!who && (who.kind === "lead" || who.kind === "owner");
