// Агенты в GitHub Actions для сайта: те же описания, что читает раннер (.github/agents.json, scripts/agents.mjs; на сайт они попадают через
// shared/agents.gen.mjs, npm run agents:gen), но только то, что
// нужно карточке роли и команде team_wake: какая роль — агент Actions, какая у неё модель по умолчанию и из каких моделей руководитель
// может выбирать (models). Второго списка нет: файл правит только PR, поэтому руководитель не расширит его себе.
import generated from "./agents.gen.mjs";

/** Агент Actions по id роли на доске или null (роль работает в рутине Claude Code, а не в Actions). */
export function agentForRole(roleId, agents = generated) {
  const id = String(roleId || "").toLowerCase();
  const a = (agents || []).find((x) => String(x.role || x.id).toLowerCase() === id);
  return a ? { id: a.id, role: a.role || a.id, model: a.model, models: Array.isArray(a.models) ? a.models : [] } : null;
}

/** Выбор для роли-агента: [значение, подпись]. Пустое значение — «default»: работа по подписке Anthropic (рутина Claude Code), без оплаты за токены.
 *  Остальное — подключённые модели (маршруты шлюза). Текущее значение, которого нет в списке, остаётся видимым. */
export function modelOptions(agent, current = "", words = MODEL_WORDS) {
  if (!agent) return [];
  const opts = [["", words.byDefault()], ...agent.models.map((m) => [m, m])];
  if (current && !opts.some(([v]) => v === current)) opts.push([current, words.outside(current)]);
  return opts;
}
/** The words of the choice by default: the ids as they are; the admin's page gives its own (phrases of its catalog). */
const MODEL_WORDS = { byDefault: () => "default", outside: (/** @type {string} */ model) => model };

/** Можно ли роли-агенту поставить эту модель: пусто (default) или из списка models. */
export const modelAllowed = (agent, model) => !agent || !model || agent.models.includes(String(model));

/** Запуск агента Actions по сигналу будильника: workflow `agent` (.github/workflows/agent.yml) в репозитории сайта, ветка main.
 *  Токен GitHub (секрет воркера go GITHUB_TOKEN, права Actions: write) открывает только запуск workflow этого репозитория. */
export const AGENT_RUN = { repo: "coppermilk/daetotyoma.com", workflow: "agent.yml", ref: "main" };
export const agentRunUrl = (run = AGENT_RUN) =>
  `https://api.github.com/repos/${run.repo}/actions/workflows/${run.workflow}/dispatches`;
/** Похоже ли значение на токен GitHub (классический или тонкий): пустое и короткое не принимается. */
export const githubToken = (v) => {
  const t = String(v ?? "").trim();
  return t.length >= 20 ? t : "";
};

/** Куда уходит запуск роли-агента. `default` (модель в карточке пусто) — работа по подписке Anthropic: рутина Claude Code, токены не оплачиваются.
 *  Выбранная в карточке модель из списка агента — запуск в Actions на эту модель через шлюз, оплата за токены. Модели вне списка — как `default`. */
export function agentActions(role, agents = generated) {
  const a = agentForRole(role?.id, agents),
    m = String(role?.model ?? "").trim();
  return a && m && a.models.includes(m) ? a : null;
}
