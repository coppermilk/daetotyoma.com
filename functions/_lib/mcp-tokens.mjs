// Токены MCP — секрет проекта Pages MCP_TOKENS. Решение Тёмы 21.11.2026: у каждого токена своё имя, токены не зависят от порядка в
// записи, и один агент не может подписаться другим. Запись — «имя=токен:право» через «;» или перевод строки, например
// «маркетолог=…:write; директор=…:write». Порядок записей ничего не значит. Имя — подпись агента на доске команды: сервер ставит её
// сам, author и by из запроса у именованного токена не действуют. Принимать и отклонять задачи (approved / rejected) могут только
// имена из REVIEWERS. Старая запись без имени («токен:право», голый токен = read) работает как раньше: подпись — та, что прислал
// агент, а принимать задачи безымянный токен может, только пока в записи нет ни одного имени.
import { safeEqual } from "./html.mjs";

/** Кто принимает и отклоняет задачи доски: токен с этим именем (без учёта регистра) или пароль админки. */
export const REVIEWERS = ["директор"];

// «имя=токен»: имя без «=», токен не начинается с «=». Так base64-токен с «=» на конце, записанный без имени, остаётся безымянным.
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

/** Заголовок Authorization: Bearer <токен> → { right, name } или null. Сравнение — с каждой записью и за постоянное время. */
export function whoIs(raw, header) {
  const m = String(header || "").match(/^Bearer\s+(\S+)$/i);
  if (!m) return null;
  let found = null;
  for (const t of parseTokens(raw)) if (safeEqual(m[1], t.token)) found = { right: t.right, name: t.name };
  return found;
}

/** Может ли владелец токена принимать и отклонять задачи: имя из REVIEWERS; безымянный — только пока в записи нет имён. */
export function canReview(raw, who) {
  if (!who) return false;
  if (who.name) return REVIEWERS.includes(who.name.toLowerCase());
  return !parseTokens(raw).some((t) => t.name);
}
