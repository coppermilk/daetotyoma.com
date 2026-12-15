// «Подключение» роли к будильнику — вкладка «Запуск и доступ» страницы роли (/admin/team/staff/<id>/, role.mjs) и команда реестра wake.
// Для роли: ссылка прямо на её запланированную задачу в Claude Code, имя окружения, имя секрета Cloudflare и четыре признака
// подключения (адрес запуска · токен запуска · последний настоящий запуск · вход роли на сайт по её токену) с одной фразой
// «что делать дальше» и шагами подключения. Токенов здесь нет вообще: ни ввода, ни хранения, ни в ответе команды (правило 9:
// секреты только в Cloudflare). Адреса задач — shared/wake.mjs, токены и журнал запусков — воркер go (GET /api/wake), роли — команда team.
// Чистые функции без сети (wakeRows, nextStep, steps) — для тестов; запросы к воркеру делает команда в commands.mjs.
import { esc, ARROW } from "./html.mjs";
import { agentActions } from "../../shared/agent-registry.mjs";
import { routineFor, routinePage, envName, TOKENS_VAR, FIRE_TOKEN_PREFIX } from "../../shared/wake.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const isAgent = (r) => r.kind !== "human" && r.kind !== "owner" && r.mode !== "human";
const isHired = (r) => r.state === "active";

/** Одна фраза «что делать дальше» по состоянию роли и признакам. */
export function nextStep(row) {
  const { state, lamps: l } = row;
  if (state === "planned") return t("wake.planned");
  if (state === "paused") return t("wake.paused");
  if (!row.has_token) return t("wake.noKey");
  if (row.via === "actions") {
    // агент Actions: будится запуском workflow `agent` по токену GitHub воркера go, рутины и адреса у него нет
    if (l.token === "unknown") return t("wake.actionsUnknown");
    if (l.token === "none") return t("wake.actionsNoToken");
    if (l.fire === "bad") return t("wake.actionsRefused", { http: row.fire?.http ?? "—" });
    if (l.fire === "none") return t("wake.actionsTest");
    return l.mcp === "none" ? t("wake.actionsNoLogin") : t("wake.actionsReady");
  }
  // the routine's name and the line of the tokens file are written as they are typed: site:<id>, "key": "value"
  if (l.address === "none") return t("wake.noAddress", { task: "site:<id>" });
  if (l.token === "unknown") return t("wake.tokensUnknown");
  if (l.token === "broken") return t("wake.fileBroken", { secret: row.token_secret, error: row.file_error });
  if (l.token === "none")
    return t("wake.noFireToken", {
      secret: row.token_secret,
      line: `"${row.token_key}": "${t("wake.tokenValue")}"`,
    });
  if (l.token === "odd")
    return t("wake.oddToken", { prefix: FIRE_TOKEN_PREFIX, key: `"${row.token_key}"`, secret: row.token_secret });
  if (l.fire === "bad")
    return t("wake.refused", { http: row.fire?.http ?? "—", key: `"${row.token_key}"`, secret: row.token_secret });
  if (l.fire === "none") return t("wake.test");
  if (l.mcp === "none") return t("wake.noLogin");
  return t("wake.ready");
}

/** Строки страницы и команды wake. roles — из команды team; wake — ответ воркера GET /api/wake (null — не ответил). */
export function wakeRows({ roles = [], wake = null }) {
  const tokens = wake?.tokens || null; // воркер не ответил или старый, без поля tokens, — признаки токена и пуска «неизвестно»
  const last = wake?.last_fire || {};
  const fileError = wake?.file?.error || null; // файл токенов не разобрался: у всех ролей токен «ошибка», а не «нет»
  return roles
    .filter((r) => r.state !== "fired" && isAgent(r))
    .map((r) => {
      const rf = routineFor(r),
        trig = rf.trig,
        tk = tokens?.[r.id] || null,
        lf = last[r.id] || null; // адрес: из карточки (база), иначе стартовый
      const agent = !!agentActions(r); // роль-агент с выбранной моделью: вместо рутины — workflow `agent` и токен GitHub (GITHUB_TOKEN воркера go); `default` — рутина, подписка
      const lamps = {
        address: agent || trig ? "ok" : "none",
        token: !tokens
          ? "unknown"
          : agent
            ? tk?.via === "actions"
              ? "ok"
              : "none"
            : fileError
              ? "broken"
              : !tk
                ? "none"
                : tk.shape === "ok"
                  ? "ok"
                  : "odd",
        fire: !tokens ? "unknown" : !lf ? "none" : lf.state === "sent" ? "ok" : "bad",
        mcp: r.last_seen_at ? "ok" : "none",
      };
      const row = {
        id: r.id,
        name: r.name,
        dept: r.dept || null,
        dept_name: r.dept_name || null,
        state: r.state,
        hired: isHired(r),
        has_token: !!r.has_token,
        via: agent ? "actions" : "routine",
        routine: agent ? null : trig,
        routine_source: rf.source,
        routine_card: r.routine || null,
        routine_url: !agent && trig ? routinePage(trig) : null,
        env: envName(r.id),
        token_secret: agent ? "GITHUB_TOKEN" : TOKENS_VAR,
        token_key: agent ? null : r.id,
        file_error: fileError,
        token: tk ? { shape: tk.shape } : null,
        fire: lf,
        seen_at: r.last_seen_at || null,
        lamps,
        wake_cron: r.wake_cron || null,
        model: r.model || null,
        model_waits: !!r.model_waits,
      };
      row.ready = row.hired && row.has_token && Object.values(lamps).every((v) => v === "ok");
      row.next = nextStep(row);
      return row;
    });
}

// ---------- шаги подключения ----------

/** Пять шагов подключения роли к будильнику — для «Технических деталей» страницы роли (role.mjs). */
export function steps(row) {
  if (row.via === "actions")
    return `<ol>
<li>${t("wake.stepActionsKeyHtml")}</li>
<li>${t("wake.stepActionsGithubHtml")}</li>
<li>${t("wake.stepActionsCheckHtml")}</li>
</ol>`;
  const link = row.routine_url
    ? `<a href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">${t("wake.routineLink", { id: esc(row.id) })} ${ARROW}</a>`
    : t("wake.routineOfRole");
  return `<ol>
<li>${t("wake.stepKeyHtml")}</li>
<li>${t("wake.stepEnvHtml", { env: esc(row.env) })}</li>
<li>${t("wake.stepRoutineHtml", { link })}</li>
<li>${t("wake.stepFileHtml", { secret: esc(row.token_secret), key: esc(row.token_key) })}</li>
<li>${t("wake.stepCheckHtml")}</li>
</ol>`;
}
