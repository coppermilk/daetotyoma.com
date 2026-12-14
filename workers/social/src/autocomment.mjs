// Автокомментарий канала под новым роликом (#110/#111): проверка свежих роликов нашла ролик → один комментарий от аккаунта
// канала из утверждённого банка (data/comment-bank.json) → закреп руками Тёмы (у API YouTube и Instagram закрепа нет).
// Здесь только чистые решения — что писать, писать ли вообще и почему нет; запросы к сетям и KV — в index.mjs.
// Публикует только при трёх условиях сразу: в банке enabled.<сеть> = true, банк не пуст, у токена есть право на комментарий.
// Иначе — пробный режим (dry-run): решение и текст в журнал feeds_log, в сеть ничего не уходит.
// The reason of a decision is a code with parameters (shared/refusal.mjs, area socialcomment: "autocomment.json" is an address
// of the worker); the line of the journal is written here, for a person, with the phrase from the catalog.
import { refuse } from "../../../shared/refusal.mjs";
import { phraseOf as said, say } from "../../../shared/phrases/refusals.mjs";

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
 * The reason is a code with parameters: { error, params } (the phrase is in the catalog).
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
  if (!AUTOCOMMENT_NETWORKS.includes(network))
    return { action: "skip", reason: refuse("socialcomment.network_unsupported", { network }) };
  if (!video?.id) return { action: "skip", reason: refuse("socialcomment.no_video_id") };
  if (state.done?.[video.id])
    return { action: "skip", reason: refuse("socialcomment.already_commented", { at: state.done[video.id].at }) };
  const published = Date.parse(video.published_at || "");
  if (!Number.isFinite(published))
    return {
      action: "skip",
      reason: refuse("socialcomment.no_published_at", { published_at: JSON.stringify(video.published_at ?? null) }),
    };
  if (now - published > maxAgeHours * 3600_000)
    return { action: "skip", reason: refuse("socialcomment.too_old", { hours: maxAgeHours }) };
  if (!questionsOf(bank).length) return { action: "skip", reason: refuse("socialcomment.bank_empty") };
  const question = pickQuestion(bank, state.used || {}, now);
  if (!question)
    return { action: "skip", reason: refuse("socialcomment.questions_used", { days: bank.repeat_days || 30 }) };
  const text = commentText(bank, question);
  if (bank?.enabled?.[network] !== true)
    return { action: "dry-run", reason: refuse("socialcomment.disabled", { network }), question, text };
  if (!canComment)
    return {
      action: "dry-run",
      reason: refuse("socialcomment.no_scope", {
        scope: COMMENT_SCOPES[network],
        login: `/login/${network}${network === "youtube" ? "?comments=1" : ""}`,
      }),
      question,
      text,
    };
  return { action: "post", reason: refuse("socialcomment.post_ready"), question, text };
}

/** Память после опубликованного комментария: ролик помечен, вопрос — со временем. Пробный режим память не трогает. */
export function remember(state = {}, videoId, question, at, extra = {}) {
  return {
    done: { ...(state.done || {}), [videoId]: { at, n: question.n, ...extra } },
    used: { ...(state.used || {}), [question.n]: at },
  };
}

/** Строка журнала feeds_log (platform: autocomment) по решению. error: the network's words or our refusal ({ error, params }). */
export function logEntry({ network, video, decision, at, error = null, source = "fresh" }) {
  // the line is put together here from phrases of the catalog: the mode, the text with its question, the reason
  const mode = error
    ? say("socialcomment.mode_error")
    : decision.action === "post"
      ? say("socialcomment.mode_posted")
      : decision.action === "dry-run"
        ? say("socialcomment.mode_dry_run")
        : say("socialcomment.mode_skipped");
  const where = video?.url || video?.id || "?";
  const question = decision.text
    ? ` · ${say("socialcomment.note_question", { text: decision.text, question: decision.question.n })}`
    : "";
  const note = `${network} · ${where} · ${mode}${question} · ${said(decision.reason)}`;
  return {
    at,
    platform: "autocomment",
    source,
    ok: !error,
    items: decision.action === "post" && !error ? 1 : 0,
    note,
    ...(error ? (typeof error === "object" ? error : { error }) : {}),
  };
}
