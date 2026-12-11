// «Подключение» роли к будильнику — вкладка «Запуск и доступ» страницы роли (/admin/team/staff/<id>/, role.mjs) и команда реестра wake.
// Для роли: ссылка прямо на её запланированную задачу в Claude Code, имя окружения, имя секрета Cloudflare и четыре признака
// подключения (адрес запуска · токен запуска · последний настоящий запуск · вход роли на сайт по её токену) с одной фразой
// «что делать дальше» и шагами подключения. Токенов здесь нет вообще: ни ввода, ни хранения, ни в ответе команды (правило 9:
// секреты только в Cloudflare). Адреса задач — shared/wake.mjs, токены и журнал запусков — воркер go (GET /api/wake), роли — команда team.
// Чистые функции без сети (wakeRows, nextStep, steps) — для тестов; запросы к воркеру делает команда в commands.mjs.
import { esc, ARROW } from "./html.mjs";
import { agentActions } from "../../shared/agent-registry.mjs";
import { routineFor, routinePage, envName, TOKENS_VAR, FIRE_TOKEN_PREFIX } from "../../shared/wake.mjs";

const isAgent = (r) => r.kind !== "human" && r.kind !== "owner" && r.mode !== "human";
const isHired = (r) => r.state === "active";

/** Одна фраза «что делать дальше» по состоянию роли и признакам. */
export function nextStep(row) {
  const { state, lamps: l } = row;
  if (state === "planned") return "Не нанята — подключать рано. Нанять: «Штат» → карточка роли → «Нанять».";
  if (state === "paused") return "На паузе — будильник её не будит. Снять паузу: «Штат» → карточка роли.";
  if (!row.has_token) return "У роли нет ключа для сайта (MCP): «Штат» → карточка роли → «Выдать ключ».";
  if (row.via === "actions") {
    // агент Actions: будится запуском workflow `agent` по токену GitHub воркера go, рутины и адреса у него нет
    if (l.token === "unknown") return "Воркер go не ответил: есть ли у него токен GitHub, сейчас неизвестно.";
    if (l.token === "none")
      return "Нет токена GitHub: создать Fine-grained токен на репозиторий сайта (право Actions: Read and write) и записать его секретом GITHUB_TOKEN воркера go (`wrangler secret put GITHUB_TOKEN`), затем деплой воркера.";
    if (l.fire === "bad")
      return `GitHub не принял последний запуск (HTTP ${row.fire?.http ?? "—"}): токен отозван, истёк или без права Actions: Read and write на репозиторий сайта. Выпустить токен заново и заменить его секретом GITHUB_TOKEN воркера go.`;
    if (l.fire === "none")
      return "Всё на месте. Осталось проверить пуск (кнопка ниже): он запустит workflow agent — один настоящий запуск агента.";
    return l.mcp === "none"
      ? "Запуск проходит, но агент ещё ни разу не вошёл на сайт по ключу роли: проверьте ключ роли в секрете AGENT_SECRETS репозитория."
      : "Подключена: запуск проходит, агент входит на сайт.";
  }
  if (l.address === "none")
    return "Нет адреса рутины: создать задачу site:<id> с триггером API (Generate token) и вписать её адрес в поле «Адрес рутины» ниже.";
  if (l.token === "unknown") return "Воркер go не ответил: какие токены запуска у него есть, сейчас неизвестно.";
  if (l.token === "broken")
    return `Файл токенов (секрет ${row.token_secret} воркера go) не разобран: ${row.file_error}`;
  if (l.token === "none")
    return `Нет токена запуска: выпустить его в рутине (триггер API → Generate token) и дописать в файл токенов — секрет ${row.token_secret} воркера go, строка "${row.token_key}": "токен".`;
  if (l.token === "odd")
    return `Токен запуска не похож на токен платформы (он начинается с ${FIRE_TOKEN_PREFIX}) — скорее всего вставлен не тот: ключ роли или адрес. Выпустить новый в рутине и заменить строку "${row.token_key}" в файле токенов (секрет ${row.token_secret}).`;
  if (l.fire === "bad")
    return `Платформа не приняла последний запуск (HTTP ${row.fire?.http ?? "—"}): токен отозван или выпущен для другой рутины. Выпустить токен заново и заменить строку "${row.token_key}" в файле токенов (секрет ${row.token_secret}).`;
  if (l.fire === "none")
    return "Всё на месте. Осталось проверить пуск (кнопка ниже): он создаст одну настоящую сессию роли.";
  if (l.mcp === "none")
    return "Запуск проходит, но роль ещё ни разу не вошла на сайт по ключу роли: проверьте секрет окружения (Authorization, Bearer) и доступ окружения к daetotyoma.com.";
  return "Подключена: запуск проходит, роль входит на сайт.";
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
<li><b>Ключ роли для сайта.</b> Блок «Ключ роли» на этой вкладке: «Выдать ключ»; сам ключ кладётся в секрет репозитория <code>AGENT_SECRETS</code> (<code>tokens</code> → id агента).</li>
<li><b>Токен GitHub.</b> Fine-grained токен на репозиторий сайта, право Actions: Read and write, больше ничего → секрет <code>GITHUB_TOKEN</code> воркера go (<code>wrangler secret put GITHUB_TOKEN</code>) → деплой воркера.</li>
<li><b>Проверка:</b> открыть эту вкладку снова и нажать «Проверить пуск»: воркер запустит workflow <code>agent</code>, запуск виден во вкладке Actions репозитория.</li>
</ol>`;
  const link = row.routine_url
    ? `<a href="${esc(row.routine_url)}" target="_blank" rel="noopener noreferrer">рутина site:${esc(row.id)} ${ARROW}</a>`
    : "рутина роли";
  return `<ol>
<li><b>Ключ роли для сайта.</b> На этой вкладке, блок «Ключ роли»: «Выдать ключ» или «Выпустить новый ключ» — сайт покажет ключ один раз и готовый промпт. «Выпустить новый ключ» не нажимать дважды: второй гасит первый.</li>
<li><b>Окружение <code>${esc(row.env)}</code></b> (Claude Code → выбор окружения → шестерёнка): доступ в сеть — добавить <code>daetotyoma.com</code>; сетевой секрет для daetotyoma.com — заголовок Authorization, тип Bearer, значение — ключ роли из шага 1 (только ключ, без слова Bearer).</li>
<li><b>Рутина:</b> ${link} → Edit: вставить промпт из шага 1 и вписать зону, метрику и расписание; в триггерах оставить или добавить API (расписание задаётся в поле «Расписание в виде cron» выше: Schedule-триггер у рутины тогда убрать, иначе запуск двойной) → «Generate token». Токен запуска виден один раз — скопируйте его сразу. Если рутину завели заново, её новый адрес (ссылка или <code>trig_…</code>) вписывается в поле «Адрес рутины» выше.</li>
<li><b>Файл токенов воркера go</b> (Cloudflare → Workers → daetotyoma-go → Settings → Variables and secrets, секрет <code>${esc(row.token_secret)}</code>): в JSON-объект дописать строку <code>"${esc(row.token_key)}": "токен запуска из шага 3"</code> → Deploy. Образец файла — <code>wake-tokens.example.json</code> в репозитории, проверка — <code>npm run wake:tokens</code>. Адрес запуска вписывать не надо: он берётся из поля «Адрес рутины».</li>
<li><b>Проверка:</b> открыть эту вкладку снова и нажать «Проверить пуск». Пункты «Токен запуска на месте» и «Пуск проходит» отметятся; «Роль входит на сайт» — когда роль первый раз выполнится и зайдёт по своему токену.</li>
</ol>`;
}
