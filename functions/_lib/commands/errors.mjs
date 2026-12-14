// Ошибки команд: код и параметры — что случилось, русская фраза — как об этом сказать. Команда возвращает problem(код, параметры),
// фраза собирается здесь, на краю; когда появятся другие языки, меняется только этот словарь (docs/ARCHITECTURE.md, фазы 2 и 3).
// Отказов одной фразой в командах не осталось (шаг М4): отказ воркера приходит кодом, правило из shared/ — кодом каталога отказов.
// Код FREE_TEXT остался страховкой run() для ответа без кода; tests/errors.test.mjs не даёт вернуться фразам без кода.
import { workerProblem, workerProblemCode, GO_NAME, SOCIAL_NAME } from "../html.mjs";
import { spoken, refusalPhrase } from "../../../shared/phrases/refusals.mjs";

/** Код ошибки, у которой есть только фраза. */
export const FREE_TEXT = "message";
/** Отказ воркера его же словами: модуль воркера, ещё не переведённый на коды (шаг М4), — его текст идёт параметром. */
export const WORKER_REFUSED = "worker_refused";
const WORKER_NAMES = { go: GO_NAME, social: SOCIAL_NAME };

/** Словарь: код → фраза по параметрам. Коды причин, по которым воркер не ответил как надо (worker_auth, worker_locked,
 *  worker_rate_limited, worker_platform_limit, worker_crashed, worker_unconfigured, worker_stale, worker_unreachable), — в
 *  WORKER_PROBLEMS (../html.mjs): там же условия, поэтому фразу для них собирает workerProblem. */
export const ERRORS = {
  unknown_command: ({ name }) => `Нет команды ${name}`,
  crashed: ({ title, message }) => `${title}: ${message}`,
  no_role: () =>
    "Нужна роль из команды: пароль админки или токен роли (как нанять — docs/TEAM.md, раздел «Команда» админки)",
  review_only: () =>
    "Принимать и отклонять задачи может только тимлид (роль lead) или Тёма; задачи тимлида — ceo или поставивший их руководитель",
  archive_only: () => refusalPhrase("org.archive_denied"), // the same words as the worker's refusal
  no_storage: () => "У сайта нет привязки KV ADMIN_KV: контент-плану негде жить (docs/DEPLOY.md)",
  // the site and its workers: a route the deployed worker does not know yet, a file the build did not make
  route_unknown: ({ path }) => `Воркер go ещё не знает ${path}: дождитесь деплоя воркера`,
  build_file_missing: ({ path }) => `В сборке сайта нет ${path}`,
  social_log_missing: () => `${SOCIAL_NAME}: не ответил или ещё без /log.json`,
  social_status_missing: () => `${SOCIAL_NAME}: не ответил — состояние подключений неизвестно`,
  refresh_timeout: ({ message }) =>
    `${SOCIAL_NAME} не ответил вовремя (${message}) — синхронизация могла дойти до конца в фоне: итог через минуту в «Фиды → Журнал»`,
  refresh_timeout_offline: () =>
    `${SOCIAL_NAME} не ответил вовремя (нет связи) — синхронизация могла дойти до конца в фоне: итог через минуту в «Фиды → Журнал»`,
  youtube_not_connected: () => "YouTube ещё не подключён к воркеру фидов",
  instagram_not_connected: () => "Instagram не подключён к воркеру фидов",
  telegram_not_synced: () => "Telegram ещё не синхронизирован воркером фидов (ночью или кнопкой «Обновить»)",
  tg_comment_texts_missing: () =>
    "тексты комментариев с NAS ещё не приходили: их пишет юзербот minion2 (outbox/tg-comment-texts.json), пересылает nas-update",
  tg_drafts_missing: () =>
    "черновики @draft_tg с NAS ещё не приходили: их пишет юзербот minion2 (outbox/tg-drafts.json), пересылает nas-update",
  draft_msg_missing: ({ id }) =>
    `draft_msg_id ${id}: такого сообщения нет в последнем файле @draft_tg (команда tg_drafts)`,
  draft_msg_no_media: ({ id }) => `draft_msg_id ${id}: у сообщения нет фото или файла — id нужен только для медиа`,
  tgedit_feed_missing: () => "фид /tgedit.json сборки не прочитан",
  board_list_missing: () => "Воркер go не отдал список заметок",
  // only Тёма
  hire_owner_only: () => "Добавляет роли только Тёма",
  depts_owner_only: () => "Отделы меняет только Тёма",
  limit_owner_only: () => "Стоп запусков ставит только Тёма",
  role_card_owner_only: () => "Карточку роли меняет только Тёма",
  brief_owner_only: () => "Бриф роли правит только Тёма; предложить правку — задачей Тёме с готовым текстом",
  wake_test_owner_only: () => "Проверяет пуск только Тёма",
  tokens_owner_only: () => "Токены сессий смотрит только Тёма",
  runs_owner_only: () => "Запуски другой роли смотрит только Тёма: роль получает свои (без role)",
  catchup_owner_only: () => "catchup другой роли смотрит только Тёма: роль получает своё (без role)",
  oauth_owner_only: () => "Подключения OAuth смотрит только Тёма",
  oauth_revoke_owner_only: () => "Отключает подключения только Тёма",
  pages_owner_only: () => "Страницы сайта показывает и скрывает только Тёма",
  plan_owner_only: () => "Контент-план правит только Тёма: что снимать, решает он",
  merge_owner_only: () => "Склейку роликов правит только Тёма",
  autopost_add_owner_only: () => "Ставить ролики в автопостинг может только Тёма",
  autopost_cancel_owner_only: () => "Убирать ролики из автопостинга может только Тёма",
  autopost_check_owner_only: () => "Проверять Диск по кнопке может только Тёма; сама проверка идёт раз в час",
  autopost_settings_owner_only: () => "Менять настройки автопостинга может только Тёма",
  start_role_only: () => "start — старт запуска роли по её токену; Тёма смотрит роль командой catchup (role)",
  // what the command was given
  role_id_latin: () => "id роли — латиница",
  dept_id_latin: () => "id отдела — латиница",
  competitor_id_invalid: () => "id: латиница, цифры и дефис (список — команда competitors)",
  competitor_id_or_name: () => "Нужен id карточки или name новой",
  brief_id_required: () => "id — роль, чей бриф записать",
  skills_id_required: () => "id — роль, которой назначить скиллы",
  skills_unknown: ({ unknown, pool }) => `Нет таких скиллов роли: ${unknown}. Есть: ${pool}`,
  wake_id_required: () => "id — роль, чьё расписание или модель менять",
  wake_nothing_to_change: () => "Нечего менять: cron, model или model_ok",
  model_not_allowed: ({ model, models }) =>
    `Модель «${model}» этому агенту не разрешена: выбрать можно default или ${models}. Список меняется PR в .github/agents.json`,
  model_not_allowed_empty: ({ model }) =>
    `Модель «${model}» этому агенту не разрешена: выбрать можно default или — (список models пуст). Список меняется PR в .github/agents.json`,
  principal_invalid: () => "principal — admin или id роли",
  grant_id_invalid: () => "id подключения — из oauth_grants (g_…)",
  note_ref_required: () => "Нужен номер задачи (no) или id заметки",
  note_not_found: () => "Нет такой заметки",
  task_not_found: () => "Нет задачи с таким номером",
  sketch_not_found: ({ id }) => `Скетч «${id}» не найден`,
  link_name_invalid: () => "Имя ссылки — латиница, цифры, дефис и одна косая черта",
  link_name_or_address: () =>
    "Имя ссылки — латиница, цифры, дефис и одна косая черта; или её адрес из поста: youtube.daetotyoma.com/ajjd",
  visitor_code_invalid: () => "Код человека — от 8 до 16 шестнадцатеричных знаков",
  autopost_id_required: () => "Нужен id записи из autopost_queue",
  page_not_hideable: ({ pages }) => `Эту страницу скрыть нельзя; можно: ${pages}`,
  pages_no_storage: () => "У сайта нет привязки KV ADMIN_KV — скрывать некуда (docs/DEPLOY.md)",
  merge_no_storage: () => "У сайта нет привязки KV ADMIN_KV: решение негде сохранить",
  merge_names_required: () => "names: нужны коды коротких ссылок хотя бы двух копий (например n7su53s)",
  merge_action_invalid: () => "action: merge, split или remove (с kind: merge | split)",
  project_invalid: () => "project: буквы, цифры, точка, дефис, до 40 символов",
  project_invalid_example: () => "project: буквы, цифры, точка, дефис, до 40 символов (например minion2-nas)",
  kind_invalid: () => "kind: строчные латинские буквы, цифры и дефис, до 32 знаков",
  // the content plan in the site's storage
  plan_unreadable: ({ message }) => `Контент-план не прочитался: ${message}`,
  plan_unreadable_unsaved: ({ message }) => `Контент-план не прочитался, правка не записана: ${message}`,
  plan_unsaved: ({ message }) => `Контент-план не записался: ${message}`,
  plan_sheet_missing: ({ sheet, sheets }) => `Нет листа «${sheet}»: есть ${sheets}`,
  plan_sheet_missing_none: ({ sheet }) => `Нет листа «${sheet}»: листов пока нет`,
};

/** Отказ команды с кодом: { ok: false, code, params, error (фраза), data }. */
export const problem = (code, params = {}, data = null) => ({
  ok: false,
  code,
  params,
  error: ERRORS[code](params),
  data,
});

/** Воркер (go | social) не ответил как надо: код причины и фраза для человека; r — результат call(). */
export const workerFailed = (worker, r, data = r?.data ?? null) => ({
  ok: false,
  code: workerProblemCode(r),
  params: { worker, status: r?.status || 0 },
  error: workerProblem(r, WORKER_NAMES[worker]),
  data,
});

/** Воркер ответил отказом (правило доски, проверка входа). Отказ с кодом (refuse в shared/refusal.mjs) — код и параметры воркера, фраза из
 *  каталога (shared/phrases/refusals.mjs); отказ прежнего вида, одним текстом, — код WORKER_REFUSED, текст — параметр. */
export const workerRefused = (worker, r, data = r?.data ?? null) => {
  const said = spoken(r?.data);
  return said?.code && said.code !== said.error
    ? {
        ok: false,
        code: said.code,
        params: { ...said.params, worker, status: r?.status || 0 },
        error: said.error,
        data,
      }
    : {
        ok: false,
        code: WORKER_REFUSED,
        params: { worker, status: r?.status || 0, message: String(r?.data?.error ?? "") },
        error: r?.data?.error,
        data,
      };
};

/** The worker said no, or did not answer as it should: its refusal (workerRefused) when its answer carries an error, otherwise
 *  the reason (workerFailed). The words are the ones the commands gave before: the worker's own first. */
export const workerError = (worker, r, data = r?.data ?? null) =>
  r?.data?.error ? workerRefused(worker, r, data) : workerFailed(worker, r, data);

/** The worker did not answer as it should and said why in its own words: the code of the reason, its phrase with the worker's
 *  words after a dash (the words are a parameter too). */
export const workerFailedSaying = (worker, r) => {
  const failed = workerFailed(worker, r);
  const said = r?.data?.error;
  return said
    ? { ...failed, params: { ...failed.params, message: String(said) }, error: `${failed.error} — ${said}` }
    : failed;
};

/** A refusal of a rule of shared/ thrown as a code (Refused, PlanError): the code and parameters of the rule, its phrase from
 *  the catalog of refusals. */
export const ruleRefused = (refusal, data = null) => ({
  ok: false,
  code: refusal.error,
  params: refusal.params ?? {},
  error: refusalPhrase(refusal.error, refusal.params) ?? refusal.error,
  data,
});

/** Что получает вызвавший run(): у отказа всегда есть код и параметры. */
export const coded = (r) => (r.ok ? r : { ...r, code: r.code || FREE_TEXT, params: r.params || {} });
