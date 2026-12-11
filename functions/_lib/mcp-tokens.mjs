// Кто стучится в MCP (решения Тёмы 21.11 и 23.11.2026). Вход один — токен роли из команды (workers/go/src/team.mjs): выдаётся при
// найме в админке («Команда» → «Нанять»), хранится в D1 хэшем, гаснет при увольнении; подпись на доске — имя роли, права — по виду
// роли (lead принимает работу, ceo ставит задачи тимлиду и т. д.); пауза роли запирает запись. Запасной вход по секрету MCP_TOKENS
// убран (решение Тёмы 23.11.2026). Один агент не подпишется другим: имя и права берутся с сервера, author / by из запроса не действуют.
// Второй вход — OAuth (решение Тёмы 28.11.2026): клиенты вроде claude.ai получают токен dto_… на экране входа паролем админки
// (functions/_lib/oauth.mjs); за токеном — владелец (все команды, включая scope admin) или роль (её права). Кто за токеном —
// POST /api/oauth/whois воркера go (workers/go/src/oauth.mjs).

import { epochHeaders } from "../../shared/oauth.mjs";

/** Владелец — Тёма под паролем админки: роль без токена, может всё. */
export const OWNER = { id: "admin", name: "админ", kind: "owner", state: "active", right: "write" };
/** Право роли на входе по токену или OAuth: пауза запирает запись. Его же показывает «Команды» → «Матрица прав» (access.mjs). */
export const rightOf = (role) => (role?.state === "paused" ? "read" : "write");

const cache = new Map(); // ключ → { until, who }; роль живёт в изоляте минуту, чтобы не ходить к воркеру на каждое сообщение
const TTL = 60_000;

/**
 * Кто за токеном: { id, name, kind, state, right } или null — роль по токену через POST /api/team/whois. callGo(path, init) — вызов
 * воркера go под паролем админки (context().callGo). Уволенная роль — null (токен погашен); пауза — right "read" (писать нельзя).
 */
/** Токен из заголовка Authorization: «Bearer <токен>», терпимо к хвостовым пробелам и случайному второму «Bearer» (так бывает, когда
 *  в секрет окружения вписали значение вместе со словом). null — заголовка нет или он не Bearer (например Basic — пароль админки). */
export function bearerOf(header) {
  const m = String(header || "")
    .trim()
    .match(/^Bearer\s+(?:Bearer\s+)?(\S+)\s*$/i);
  return m ? m[1] : null;
}
/** Почему вход не удался — для текста 401. Чужому ничего лишнего: роли не называются. Облачная сессия агента подменяет Authorization
 *  секретом окружения, так что этот текст — единственное, по чему агент поймёт, что в окружении лежит не то (24.11.2026). */
export const REFUSALS = {
  not_bearer:
    "Нужен токен роли: заголовок Authorization: Bearer <токен>. Пришёл не Bearer (например Basic — это пароль админки, MCP его не принимает): секрет окружения для daetotyoma.com должен быть типа Bearer, значение — только токен, без слова Bearer и пробелов",
  unknown_token:
    "Токен роли не найден: роль уволена или ей выдан новый токен («новый токен» в «Штате» гасит старый, копировать его нужно один раз). Проверьте значение секрета окружения; в «Штате» видно, когда роль входила по токену в последний раз",
  oauth_unknown:
    "Токен OAuth не найден: подключение отключено в «Штате», роль уволена или сменился пароль админки — подключите приложение заново",
  oauth_expired:
    "Токен OAuth просрочен (живёт час): приложение обновит его само по refresh_token, иначе — подключите заново",
};
export const refusalOf = (header, who = null) => {
  const token = bearerOf(header);
  if (!token) return REFUSALS.not_bearer;
  if (isOAuthToken(token))
    return who?.expired && who.reason === "expired" ? REFUSALS.oauth_expired : REFUSALS.oauth_unknown;
  return REFUSALS.unknown_token;
};

/** Токен OAuth (выдан на экране входа), а не токен роли. */
export const isOAuthToken = (token) => /^dto_/.test(String(token || ""));

/**
 * resource — адрес MCP, куда пришёл запрос (токен OAuth привязан к нему). Ответ: роль { id, name, kind, state, right, admin? }, null
 * (токен не наш) или { expired: true, right: null } — токен OAuth наш, но просрочен или его подключение погашено: такой отказ не
 * считается перебором (клиент сам обновит токен или позовёт войти заново), иначе общие адреса claude.ai запирали бы коннектор на час.
 */
export async function resolveRole(env, callGo, header, { resource = null } = {}) {
  const token = bearerOf(header);
  if (!token) return null;
  const key = token;
  const hit = cache.get(key);
  if (hit && Date.now() < hit.until) return hit.who;
  if (isOAuthToken(token)) {
    const r = await callGo("/api/oauth/whois", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await epochHeaders(env?.DASHBOARD_PASSWORD)) },
      body: JSON.stringify({ token, resource }),
    });
    if (r?.status === 401 && r.data?.error) return { expired: true, right: null, reason: r.data.error };
    const who = r?.ok ? oauthWho(r.data) : null;
    // кэш — минута, но не дольше жизни токена: просроченный токен не пройдёт по кэшу
    if (r?.ok || r?.status === 404)
      cache.set(key, { until: Math.min(Date.now() + TTL, r.data?.grant?.expires_at || Infinity), who });
    return who;
  }
  const role = await askRole(callGo, { token });
  const who = role ? { ...role, right: rightOf(role) } : null;
  cache.set(key, { until: Date.now() + TTL, who });
  return who;
}
/** Ответ /api/oauth/whois → кто: владелец (все команды, флаг admin) или роль по тем же правилам, что токен роли. */
function oauthWho(data) {
  const via = data?.grant ? { id: data.grant.id, client: data.grant.client_name } : null;
  if (data?.owner) return { ...OWNER, right: "write", admin: true, oauth: via };
  const role = data?.role;
  if (!role) return null;
  return {
    id: role.id,
    name: role.name,
    kind: role.kind,
    state: role.state,
    pause_note: role.pause_note ?? null,
    skills: skillNames(role.skills),
    grants: grantList(role.grants),
    right: rightOf(role),
    oauth: via,
  };
}
async function askRole(callGo, body) {
  const r = await callGo("/api/team/whois", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const role = r?.ok && r.data?.role ? r.data.role : null;
  return role
    ? {
        id: role.id,
        name: role.name,
        kind: role.kind,
        state: role.state,
        pause_note: role.pause_note ?? null,
        skills: skillNames(role.skills),
        grants: grantList(role.grants),
      }
    : null;
}
/** Разрешения роли из ответа whois (эпик №496): живые grants { action, scope, expires }; кэш роли держит их до минуты, а точка исполнения в go читает базу сама. */
const grantList = (list) =>
  Array.isArray(list)
    ? list
        .filter((g) => g && typeof g.action === "string" && typeof g.scope === "string")
        .map((g) => ({ action: g.action, scope: g.scope, expires_at: g.expires || null }))
    : [];
/** Скиллы роли из её карточки (команда team_skills): какие скиллы ролей из skills/ ей видны. Владельцу видны все и без списка. */
const skillNames = (list) => (Array.isArray(list) ? list.filter((s) => typeof s === "string") : []);
/** Сбросить кэш ролей (после найма, паузы, увольнения в этом же изоляте). */
export const forgetRoles = () => cache.clear();

/** Флаг canReview контекста MCP: тимлид и владелец (архив — отдельное правило руководства, shared/org.mjs → mayArchive). Задачи самого тимлида принимает ceo или поставивший их руководитель (проверяет воркер). */
export const canReview = (who) => !!who && (who.kind === "lead" || who.kind === "owner");
