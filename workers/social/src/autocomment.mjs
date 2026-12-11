// Автокомментарий канала под новым роликом (#110/#111): проверка свежих роликов нашла ролик → один комментарий от аккаунта
// канала из утверждённого банка (data/comment-bank.json) → закреп руками Тёмы (у API YouTube и Instagram закрепа нет).
// Здесь только чистые решения — что писать, писать ли вообще и почему нет; запросы к сетям и KV — в index.mjs.
// Публикует только при трёх условиях сразу: в банке enabled.<сеть> = true, банк не пуст, у токена есть право на комментарий.
// Иначе — пробный режим (dry-run): решение и текст в журнал feeds_log, в сеть ничего не уходит.

export const AUTOCOMMENT_NETWORKS = ["youtube", "instagram"];
/** Права на комментарий от владельца: у фида они не спрашиваются, чтобы не ломать его проверку прав (scopeOk). */
export const COMMENT_SCOPES = {
  youtube: "https://www.googleapis.com/auth/youtube.force-ssl",
  instagram: "instagram_manage_comments",
};
/** Ролик старше этого не комментируем: включили флаг — под старыми роликами ничего не появится. */
export const FRESH_MAX_HOURS = 72;
const DAY = 86_400_000;

/** Текст комментария: рамка банка с вопросом на месте {q}. */
export const commentText = (bank, question) => String(bank?.frame || "{q}").replace("{q}", question.q);

/** Вопросы банка, годные к выдаче: непустые, с номером. */
const questionsOf = (bank) =>
  (Array.isArray(bank?.questions) ? bank.questions : []).filter(
    (x) => x && Number.isInteger(x.n) && typeof x.q === "string" && x.q.trim(),
  );

/**
 * Выбор вопроса для сети: ни один вопрос не повторяется чаще раза в repeat_days дней (на сеть — у каждой своя память used).
 * Сначала ни разу не использованные по порядку банка, потом давно использованные (самый старый первым). Нет годного → null.
 * used — { [n]: ISO-время последнего комментария }.
 */
export function pickQuestion(bank, used = {}, now = Date.now()) {
  const days = Number(bank?.repeat_days) > 0 ? Number(bank.repeat_days) : 30;
  const free = questionsOf(bank).filter((x) => !used[x.n] || now - Date.parse(used[x.n]) >= days * DAY);
  if (!free.length) return null;
  const fresh = free.filter((x) => !used[x.n]);
  if (fresh.length) return fresh[0];
  return free.sort((a, b) => Date.parse(used[a.n]) - Date.parse(used[b.n]))[0];
}

/**
 * Решение по одному ролику. state — память сети в KV: { done: { [videoId]: { at, n, mode } }, used: { [n]: at } }.
 * canComment — есть ли у токена право на комментарий (null — не знаем: значит, нет). maxAgeHours — возраст ролика, старше — пропуск;
 * дата публикации не разобралась — тоже пропуск: публикуем только под заведомо свежим роликом.
 * Возвращает { action: "post" | "dry-run" | "skip", reason, question?, text? } — «post» только при включённом флаге и праве.
 */
export function decide({
  network,
  bank,
  state = {},
  video,
  canComment,
  now = Date.now(),
  maxAgeHours = FRESH_MAX_HOURS,
}) {
  if (!AUTOCOMMENT_NETWORKS.includes(network)) return { action: "skip", reason: `сеть ${network} без автокомментария` };
  if (!video?.id) return { action: "skip", reason: "нет id ролика" };
  if (state.done?.[video.id])
    return { action: "skip", reason: `уже был комментарий ${state.done[video.id].at} (один на ролик)` };
  const published = Date.parse(video.published_at || "");
  if (!Number.isFinite(published))
    return {
      action: "skip",
      reason: `нет даты публикации (published_at: ${JSON.stringify(video.published_at ?? null)}) — возраст не проверить`,
    };
  if (now - published > maxAgeHours * 3600_000) return { action: "skip", reason: `ролик старше ${maxAgeHours} ч` };
  if (!questionsOf(bank).length) return { action: "skip", reason: "банк пуст (data/comment-bank.json)" };
  const question = pickQuestion(bank, state.used || {}, now);
  if (!question)
    return { action: "skip", reason: `все вопросы банка были за последние ${bank.repeat_days || 30} дней` };
  const text = commentText(bank, question);
  if (bank?.enabled?.[network] !== true)
    return {
      action: "dry-run",
      reason: `выключено: enabled.${network} = false в data/comment-bank.json`,
      question,
      text,
    };
  if (!canComment)
    return {
      action: "dry-run",
      reason: `нет права ${COMMENT_SCOPES[network]}: вход заново /login/${network}${network === "youtube" ? "?comments=1" : ""}`,
      question,
      text,
    };
  return { action: "post", reason: "включено, право есть", question, text };
}

/** Память после опубликованного комментария: ролик помечен, вопрос — со временем. Пробный режим память не трогает. */
export function remember(state = {}, videoId, question, at, extra = {}) {
  return {
    done: { ...(state.done || {}), [videoId]: { at, n: question.n, ...extra } },
    used: { ...(state.used || {}), [question.n]: at },
  };
}

/** Строка журнала feeds_log (platform: autocomment) по решению. */
export function logEntry({ network, video, decision, at, error = null, source = "fresh" }) {
  const mode = error
    ? "ошибка"
    : decision.action === "post"
      ? "опубликовано"
      : decision.action === "dry-run"
        ? "пробный режим"
        : "пропуск";
  const where = video?.url || video?.id || "?";
  const note = `${network} · ${where} · ${mode}${decision.text ? ` · «${decision.text}» (вопрос ${decision.question.n})` : ""} · ${decision.reason}`;
  return {
    at,
    platform: "autocomment",
    source,
    ok: !error,
    items: decision.action === "post" && !error ? 1 : 0,
    note,
    ...(error ? { error } : {}),
  };
}
