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

/** Токен из заголовка Authorization: «Bearer <токен>», терпимо к хвостовым пробелам и случайному второму «Bearer» (так бывает, когда
 *  в секрет окружения вписали значение вместе со словом). null — заголовка нет или он не Bearer (например Basic — пароль админки). */
export function bearerOf(header) {
  const m = String(header || "").trim().match(/^Bearer\s+(?:Bearer\s+)?(\S+)\s*$/i);
  return m ? m[1] : null;
}
/** Заголовок Authorization: Bearer <токен> → запись MCP_TOKENS { right, name } или null. Сравнение — с каждой записью и за постоянное время. */
export function whoIs(raw, header) {
  const token = bearerOf(header);
  if (!token) return null;
  let found = null;
  for (const t of parseTokens(raw)) if (safeEqual(token, t.token)) found = { right: t.right, name: t.name };
  return found;
}
/** Почему вход не удался — для текста 401 (чужому ничего лишнего: роли не называются). */
export const REFUSALS = {
  not_bearer: "Нужен токен роли: заголовок Authorization: Bearer <токен>. Пришёл не Bearer (например Basic — это пароль админки, MCP его не принимает): секрет окружения для daetotyoma.com должен быть типа Bearer, значение — только токен, без слова Bearer и пробелов",
  unknown_token: "Токен роли не найден: роль уволена или ей выдан новый токен («новый токен» в «Штате» гасит старый, копировать его нужно один раз). Проверьте значение секрета окружения; в «Штате» видно, когда роль входила по токену в последний раз",
  legacy_no_role: "Запись MCP_TOKENS с таким именем есть, но роли с такой подписью нет в команде — нанять роль в «Штате» или поправить имя записи",
};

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
  const token = bearerOf(header);
  if (!token) return null;
  const legacy = whoIs(env.MCP_TOKENS, header);
  const key = legacy ? `name:${legacy.name || ""}:${legacy.right}` : `token:${token}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.who;
  let who = null;
  if (legacy) {
    const role = legacy.name ? await askRole(callGo, { name: legacy.name }) : null;
    // Именованная запись без роли в команде пишет не может (на доске анонимов нет), безымянная — только читает
    who = role ? { ...role, right: legacy.right, legacy: true } : { id: null, name: legacy.name, kind: legacy.name ? "unknown" : "reader", state: "active", right: legacy.name ? legacy.right : "read", legacy: true };
  } else {
    const role = await askRole(callGo, { token });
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
/** Причина отказа по заголовку и результату resolveRole: что сказать в 401. */
export function refusalOf(env, header, who) {
  if (!bearerOf(header)) return REFUSALS.not_bearer;
  if (who && who.kind === "unknown") return REFUSALS.legacy_no_role;
  return REFUSALS.unknown_token;
}

/** Принимать и отклонять задачи, убирать в архив: тимлид и владелец. Задачи самого тимлида принимает ceo (проверяет воркер). */
export const canReview = (who) => !!who && (who.kind === "lead" || who.kind === "owner");
