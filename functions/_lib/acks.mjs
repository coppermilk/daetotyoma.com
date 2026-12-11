// Отметки Тёмы «принято» и «закрыто» у тревог «Сегодня» и ошибок «Очереди» (KV сайта, один ключ). Отметка — число (принято до
// этого времени: прежнее «принять к сведению на сутки») или { closed, sig } — закрыто: строка не показывается, пока причина та же
// (sig — её отпечаток: время ошибки, коммит, состояние). Изменилась причина — тревога загорается снова сама. План упрощения
// админки, шаг 7: «тревога и ошибка Очереди — кнопка „закрыть“»; раньше ошибка от 26.11 висела как «Ошибки 1» без единой кнопки.
export const ACKS_KEY = "today:acks";
export const ACK_MS = 24 * 3_600_000;
/** Закрытое держится не дольше этого срока: забытая отметка не прячет поломку навсегда. */
export const CLOSE_MS = 90 * 86_400_000;
const KEY_RE = /^[a-z]+:[\w.:-]{1,120}$/i;
const sigOf = (sig) => String(sig ?? "").slice(0, 160);

/** Спрятана ли строка с такой отметкой и таким отпечатком причины. */
export function isHidden(mark, sig = "", now = Date.now()) {
  if (typeof mark === "number") return mark > now;
  return (
    !!mark && typeof mark === "object" && Number(mark.closed) + CLOSE_MS > now && String(mark.sig ?? "") === sigOf(sig)
  );
}
/** Отметки без просроченных: хранилище не копит хвост. */
export const pruneAcks = (acks = {}, now = Date.now()) =>
  Object.fromEntries(
    Object.entries(acks || {}).filter(
      ([k, m]) =>
        KEY_RE.test(k) &&
        (typeof m === "number" ? m > now : !!m && typeof m === "object" && Number(m.closed) + CLOSE_MS > now),
    ),
  );
export async function readAcks(env) {
  try {
    return pruneAcks((await env?.ADMIN_KV?.get(ACKS_KEY, "json")) || {});
  } catch {
    return {};
  }
}
/**
 * Поставить или снять отметку: mode — "ack" (принять на сутки) · "close" (закрыть, пока причина sig та же) · "open" (вернуть).
 * Итог — фраза для сообщения.
 */
export async function setMark(env, key, mode, { sig = "", now = Date.now() } = {}) {
  if (!env?.ADMIN_KV) return "Хранилище настроек сайта не подключено: отметку негде сохранить";
  if (!KEY_RE.test(String(key || ""))) return "Нет такой строки";
  const acks = await readAcks(env);
  if (mode === "ack") acks[key] = now + ACK_MS;
  else if (mode === "close") acks[key] = { closed: now, sig: sigOf(sig) };
  else delete acks[key];
  await env.ADMIN_KV.put(ACKS_KEY, JSON.stringify(acks), { expirationTtl: Math.round(CLOSE_MS / 1000) });
  return mode === "ack"
    ? "Принято к сведению на сутки: если причина останется, тревога загорится снова"
    : mode === "close"
      ? "Закрыто: строка вернётся сама, если причина изменится"
      : "Возвращено";
}
