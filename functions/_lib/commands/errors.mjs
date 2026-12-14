// Ошибки команд: код и параметры — что случилось, русская фраза — как об этом сказать. Команда возвращает problem(код, параметры),
// фраза собирается здесь, на краю; когда появятся другие языки, меняется только этот словарь (docs/ARCHITECTURE.md, фазы 2 и 3).
// Ошибка, у которой пока есть только фраза (fail("…") в командах, текст отказа воркера), получает код FREE_TEXT: её переводят на код
// по мере правок, а tests/errors.test.mjs не даёт числу таких мест расти.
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

/** Что получает вызвавший run(): у отказа всегда есть код и параметры. */
export const coded = (r) => (r.ok ? r : { ...r, code: r.code || FREE_TEXT, params: r.params || {} });
