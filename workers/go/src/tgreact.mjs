// Правило канала «пост оценивается по реакциям через 24 ч: 0 реакций — плохой пост» (регламент, раздел «Сайт и Telegram») — проверяет код,
// а не память ролей. Раз в час (крон будильника воркера go, отдельного крона нет) воркер читает фид канала у воркера social
// (/telegram/feed.json: посты с просмотрами и реакциями) и на каждый новый пост, которому в момент снимка фида не меньше 24 ч, а реакций
// 0, кладёт на доску команды заметку kind=note с тегом «для-audience-head»: номер поста, ссылка, просмотры, реакции. Тег будит адресата
// (wake.mjs → request). Один раз на пост: ref заметки «tg-zero-reactions:<id поста>» под уникальным индексом board_notes_ref.
// Посты без числа просмотров (части альбома: реакции у первого сообщения) не проверяются; старше MAX_AGE_MS на момент снимка —
// тоже (это не «новый пост»: первый запуск не засыпает доску старыми постами).
import { SOCIAL_URL } from "../../../shared/site.mjs";
import { dispatch } from "./wake.mjs";
import { insertSystemNote } from "./board.mjs";
import { say } from "../../../shared/phrases/refusals.mjs";

export const TG_REACT = {
  minAgeMs: 24 * 3_600_000, // через 24 ч после поста
  maxAgeMs: 72 * 3_600_000, // фид канала обновляется ночью: окно в трое суток ловит каждый пост хотя бы одним снимком старше суток
  addressee: "audience-head",
  refPrefix: "tg-zero-reactions:",
  voter: "system:board",
  author: say("tgreact.note_author"),
};

/** Посты фида, которым нужна заметка: в момент снимка (fetched_at) им от суток до трёх, есть просмотры, реакций 0. Чистая функция. */
export function zeroReactionPosts(feed, o = TG_REACT) {
  const at = Date.parse(feed?.fetched_at ?? "");
  if (!Number.isFinite(at)) return [];
  const out = [];
  for (const p of feed?.posts || []) {
    const t = Date.parse(p?.date ?? ""),
      age = at - t;
    if (!Number.isInteger(p?.id) || !Number.isFinite(t) || age < o.minAgeMs || age > o.maxAgeMs) continue;
    if (p.views == null || !p.reactions || typeof p.reactions.total !== "number") continue;
    if (p.reactions.total === 0) out.push(p);
  }
  return out;
}

/** Текст заметки: номер поста, ссылка, просмотры и реакции с моментом снимка — числа из фида, без оценок сверх правила. */
export function zeroReactionText(p, fetchedAt) {
  // a note the worker posts on the board itself (the board speaks Russian): it says the phrase
  return say("tgreact.note_zero_reactions", {
    id: p.id,
    url: p.url || "",
    date: p.date,
    views: p.views,
    fetched_at: fetchedAt,
  });
}

/** Обход: фид → заметки (INSERT OR IGNORE по ref) → сигнал адресату по каждой новой. Возвращает id созданных заметок. Никогда не бросает. */
export async function checkTelegramReactions(env, o = {}) {
  try {
    const fetchFn = o.fetchFn || fetch,
      now = o.now ?? Date.now();
    const res = await fetchFn(`${SOCIAL_URL}/telegram/feed.json`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) {
      console.error(`go: реакции канала: фид ${res.status}`);
      return [];
    }
    const feed = await res.json();
    const created = [];
    for (const p of zeroReactionPosts(feed)) {
      const at = new Date(now).toISOString();
      const id = await insertSystemNote(env, {
        author: TG_REACT.author,
        text: zeroReactionText(p, feed.fetched_at),
        tags: `для-${TG_REACT.addressee},telegram`,
        voter: TG_REACT.voter,
        ref: `${TG_REACT.refPrefix}${p.id}`,
        at,
      });
      if (id) created.push(id);
    }
    if (created.length)
      await dispatch(
        env,
        created.map((id) => ({ role: TG_REACT.addressee, event: "request", note: id, from: null, urgent: false })),
        o.wake || {},
      );
    return created;
  } catch (err) {
    console.error(`go: реакции канала: ${err?.message || err}`);
    return [];
  }
}
